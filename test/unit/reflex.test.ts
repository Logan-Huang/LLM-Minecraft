import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Bot } from 'mineflayer';
import { ControlLock } from '../../src/agent/control.js';
import { buildSystemPrompt, buildTurnPrompt } from '../../src/agent/prompts.js';
import { loadConfig } from '../../src/config.js';
import { CURRICULUM } from '../../src/goals/curriculum.js';
import { Vec3 } from 'vec3';
import { aimedAt, classify, threatWeight } from '../../src/reflex/senses.js';
import { BASE_SKILLS } from '../../src/skills/base.js';

test('control lock hands over in request order and reports its owner', async () => {
  const lock = new ControlLock();
  const order: string[] = [];
  const releaseAction = await lock.acquire('action');
  assert.equal(lock.isFree(), false);
  assert.equal(lock.owner, 'action');
  const reflex = lock.acquire('reflex:fight').then((r) => {
    order.push('reflex');
    return r;
  });
  const observe = lock.acquire('observe').then((r) => {
    order.push('observe');
    return r;
  });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(order, []);
  releaseAction();
  releaseAction(); // a second release is a no-op, not a double hand-over
  const releaseReflex = await reflex;
  assert.equal(lock.owner, 'reflex:fight');
  assert.deepEqual(order, ['reflex']);
  releaseReflex();
  (await observe)();
  assert.deepEqual(order, ['reflex', 'observe']);
  assert.equal(lock.isFree(), true);
  assert.equal(lock.owner, '');
});

test('an action stopped by a reflex shows as INTERRUPTED, without the failure details', () => {
  const prompt = buildTurnPrompt({
    milestone: CURRICULUM[0]!,
    milestoneNumber: 1,
    milestoneTotal: 4,
    snapshot: 'Position: x=0 y=64 z=0',
    recent: [
      {
        turn: 3,
        subgoal: 'collect logs',
        ok: false,
        interrupted: true,
        durationMs: 4200,
        error: 'ActionAbortedError: Interrupted by reflex: zombie 4 blocks away',
        inventoryDelta: '+1 oak_log',
      },
    ],
    skills: BASE_SKILLS,
    events: ['Reflex: Fought a zombie with stone_sword: killed a zombie (lost 2 health, health 18/20).'],
  });
  assert.ok(prompt.includes('INTERRUPTED after 4.2s → Interrupted by reflex: zombie 4 blocks away'));
  assert.ok(!prompt.includes('LAST ACTION FAILED'));
  assert.ok(prompt.includes('Reflex: Fought a zombie'));
  assert.ok(buildSystemPrompt({ mcVersion: '26.1', actionTimeoutSec: 60 }).includes('# Reflexes'));
});

test('--no-reflexes turns the reflexes off; they are on by default', () => {
  assert.equal(loadConfig([], {}).reflexes, true);
  assert.equal(loadConfig(['--no-reflexes'], {}).reflexes, false);
});

test('an arrow counts as shot at the bot when it heads its way, hit or miss', () => {
  const bot = new Vec3(0, 64, 0);
  // From a skeleton 10 blocks east, flying west (towards the bot), a little off line: aimed.
  assert.equal(aimedAt(new Vec3(10, 65.5, 1), new Vec3(-1.5, 0.2, -0.1), bot), true);
  // Flying north, past the bot: at something else.
  assert.equal(aimedAt(new Vec3(10, 65.5, 1), new Vec3(0, 0.2, -1.5), bot), false);
  // Too far off to matter.
  assert.equal(aimedAt(new Vec3(30, 65.5, 0), new Vec3(-1.5, 0.2, 0), bot), false);
  // No speed sent yet, close by: counts.
  assert.equal(aimedAt(new Vec3(8, 65.5, 0), new Vec3(0, 0, 0), bot), true);
});

test('threat classes', () => {
  assert.equal(classify('zombie'), 'melee');
  assert.equal(classify('skeleton'), 'ranged');
  assert.equal(classify('creeper'), 'explosive');
  assert.equal(classify('warden'), 'avoid');
});

test('a skill that claims a mob (killBlazes) keeps the fight and flee reflexes off it while health holds', async () => {
  const { Reflexes } = await import('../../src/reflex/index.js');
  const { claim } = await import('../../src/bot/claims.js');
  const mcData = (await import('minecraft-data')).default('1.21.4');
  const noop = () => {};
  const bot = {
    registry: mcData,
    pathfinder: { movements: {} },
    on: noop,
    _client: { on: noop },
    game: { dimension: 'the_nether' },
    // Iron all over (slots 5 to 8): the pair rules are set for it.
    inventory: { items: () => [{ name: 'iron_sword' }, { name: 'shield' }], slots: [null, null, null, null, null, { name: 'iron_helmet' }, { name: 'iron_chestplate' }, { name: 'iron_leggings' }, { name: 'iron_boots' }] },
  };
  const host = { control: new ControlLock(), isActing: () => true, isPaused: () => false, interruptAction: noop, note: noop, turnNumber: () => 1, recordDeath: noop };
  const reflexes = new Reflexes(bot as never, mcData as never, host as never);
  const choose = (s: object) => (reflexes as unknown as { combatChoice(s: object): { action: string } | undefined }).combatChoice(s);
  const blaze = (id: number, dist: number) => ({ entity: { id }, name: 'blaze', kind: 'ranged', dist, visible: true, attackedUs: false, engage: true });
  const sense = (over: object = {}) => ({ now: Date.now(), health: 18, withering: 0, onFire: false, inWater: false, acting: true, engaged: [blaze(1, 4), blaze(2, 6), blaze(3, 7)], ...over });
  // Three blazes are too many to take on unasked: run.
  assert.equal(choose(sense())?.action, 'flee');
  const release = claim(bot, 'mob:blaze');
  try {
    assert.equal(choose(sense())?.action, 'flee', 'three are still too many');
    assert.equal(choose(sense({ engaged: [blaze(1, 4), blaze(2, 6)] })), undefined, 'the skill fights them');
    assert.equal(choose(sense({ engaged: [blaze(1, 4)] })), undefined);
    assert.equal(choose(sense({ health: 7, engaged: [blaze(1, 4)] }))?.action, 'flee', 'low health still runs');
    assert.equal(choose(sense({ acting: false, engaged: [blaze(1, 4)] }))?.action, 'fight', 'only while the skill runs');
    const skeleton = { entity: { id: 9 }, name: 'wither_skeleton', kind: 'melee', dist: 3, visible: true, attackedUs: true, engage: true };
    assert.equal(choose(sense({ engaged: [skeleton, blaze(1, 4)] }))?.action, 'fight', 'another mob is the reflexes’ business');
    assert.equal(choose(sense({ engaged: [skeleton, blaze(1, 4), blaze(2, 5)] }))?.action, 'flee');
    assert.equal(choose(sense({ engaged: [skeleton] }))?.action, 'fight');
    // Withering counts against health for running, but a wither skeleton close by is fought, not run from.
    assert.equal(choose(sense({ engaged: [skeleton], health: 12, withering: 5 }))?.action, 'fight');
    assert.equal(choose(sense({ engaged: [skeleton], health: 6, withering: 5 }))?.action, 'flee');
    // A swarm of split magma cubes, small and tiny, is a fight; four big ones are not.
    const cube = (id: number, size: number) => ({ entity: { id, metadata: Object.assign([], { 16: size }) }, name: 'magma_cube', kind: 'melee', dist: 2, visible: true, attackedUs: true, engage: true });
    assert.equal(choose(sense({ engaged: [cube(20, 2), cube(21, 2), cube(22, 1), cube(23, 1), cube(24, 1), cube(25, 2), cube(26, 1)] }))?.action, 'fight');
    assert.equal(choose(sense({ engaged: [cube(20, 4), cube(21, 4), cube(22, 4), cube(23, 4), cube(24, 4)] }))?.action, 'flee');
    // Two at once only with health to spare: they come from two sides and the shield takes one.
    const skeleton2 = { ...skeleton, entity: { id: 10 }, dist: 4 };
    assert.equal(choose(sense({ engaged: [skeleton, skeleton2], health: 18 }))?.action, 'fight');
    assert.equal(choose(sense({ engaged: [skeleton, skeleton2], health: 11 }))?.action, 'flee', 'a pair at 11 health is not a fight');
    assert.equal(choose(sense({ engaged: [skeleton, skeleton2], health: 16, withering: 4 }))?.action, 'flee', 'withering counts');
    // In a chestplate and boots only (side run 13), a hit takes 3.9: a pair at full health is not a fight.
    const slots = bot.inventory.slots;
    bot.inventory.slots = [null, null, null, null, null, null, { name: 'iron_chestplate' }, null, { name: 'iron_boots' }];
    try {
      assert.equal(choose(sense({ engaged: [skeleton, skeleton2], health: 20 }))?.action, 'flee', 'a pair in light armour');
      assert.equal(choose(sense({ engaged: [skeleton], health: 20 }))?.action, 'fight', 'one is still a fight');
    } finally {
      bot.inventory.slots = slots;
    }
  } finally {
    release();
  }
  assert.equal(choose(sense({ engaged: [blaze(1, 4)] }))?.action, 'fight');
});

test('a blaze over the lava off a one-wide bridge, with only a sword: no fight to stand in its fire; one over the bridge, or with snowballs, is fought', async () => {
  const { Reflexes } = await import('../../src/reflex/index.js');
  const mcData = (await import('minecraft-data')).default('1.21.4');
  const noop = () => {};
  // A netherrack bridge along x at y 40, three wide from x 4 to 9, lava at y 30 and below, air elsewhere.
  const blockAt = (p: Vec3) => {
    if (p.y === 40 && (p.z === 0 || (p.x >= 4 && p.x <= 9 && Math.abs(p.z) <= 1))) return { name: 'netherrack', boundingBox: 'block' };
    if (p.y <= 30) return { name: 'lava', boundingBox: 'empty' };
    return { name: 'air', boundingBox: 'empty' };
  };
  let items: Array<{ name: string }> = [{ name: 'iron_sword' }];
  const bot = {
    registry: mcData,
    pathfinder: { movements: {} },
    on: noop,
    _client: { on: noop },
    game: { dimension: 'the_nether' },
    entity: { position: new Vec3(0.5, 41, 0.5) },
    blockAt,
    inventory: { items: () => items, slots: [] },
  };
  const host = { control: new ControlLock(), isActing: () => true, isPaused: () => false, interruptAction: noop, note: noop, turnNumber: () => 1, recordDeath: noop };
  const reflexes = new Reflexes(bot as never, mcData as never, host as never);
  const choose = (s: object) => (reflexes as unknown as { combatChoice(s: object): { action: string } | undefined }).combatChoice(s);
  let id = 1;
  const blaze = (x: number, y: number, z: number) => {
    const position = new Vec3(x, y, z);
    return { entity: { id: id++, position, height: 1.8 }, name: 'blaze', kind: 'ranged', dist: position.distanceTo(bot.entity.position), visible: true, attackedUs: true, engage: true };
  };
  const sense = (engaged: object[]) => ({ now: Date.now(), health: 20, withering: 0, onFire: false, inWater: false, acting: true, engaged });
  // Off the side over the lava, 5 blocks off: nowhere to stand within sword reach of it.
  assert.equal(choose(sense([blaze(2.5, 42, 5.5)])), undefined);
  // Two of them, as many as the bot runs from with only a sword: no run back along the bridge either.
  assert.equal(choose(sense([blaze(2.5, 41, 5.5), blaze(-3.5, 43, -6.5)])), undefined, 'two of them');
  // One of them over the bridge where it is wide enough to stand under it: run, as before.
  assert.equal(choose(sense([blaze(2.5, 41, 5.5), blaze(6.5, 41.5, 0.5)]))?.action, 'flee');
  // Over the bridge ahead where it is three wide: a safe spot under it, on the bridge.
  assert.equal(choose(sense([blaze(6.5, 41.5, 0.5)]))?.action, 'fight');
  // At arm's length: fought as before.
  assert.equal(choose(sense([blaze(0.5, 41, 3.3)]))?.action, 'fight');
  // Something to shoot it with: the fight shoots.
  items = [{ name: 'iron_sword' }, { name: 'snowball' }];
  assert.equal(choose(sense([blaze(2.5, 42, 5.5)]))?.action, 'fight');
  items = [{ name: 'iron_sword' }, { name: 'bow' }, { name: 'arrow' }];
  assert.equal(choose(sense([blaze(2.5, 42, 5.5)]))?.action, 'fight');
  // Low health still runs.
  items = [{ name: 'iron_sword' }];
  assert.equal(choose({ ...sense([blaze(2.5, 42, 5.5)]), health: 6 })?.action, 'flee');
});

test('running from a creeper with a zombie that keeps up: turn on the zombie while the creeper is over 3 blocks off (recording 48)', async () => {
  const { Reflexes } = await import('../../src/reflex/index.js');
  const mcData = (await import('minecraft-data')).default('1.21.4');
  const noop = () => {};
  const bot = {
    registry: mcData,
    pathfinder: { movements: {} },
    on: noop,
    _client: { on: noop },
    game: { dimension: 'overworld' },
    inventory: { items: () => [{ name: 'stone_sword' }], slots: [] },
  };
  const host = { control: new ControlLock(), isActing: () => true, isPaused: () => false, interruptAction: noop, note: noop, turnNumber: () => 1, recordDeath: noop };
  const reflexes = new Reflexes(bot as never, mcData as never, host as never);
  const choose = (s: object) => (reflexes as unknown as { combatChoice(s: object): { action: string; target: { name: string } } | undefined }).combatChoice(s);
  const zombie = { entity: { id: 1 }, name: 'zombie', kind: 'melee', dist: 2, visible: true, attackedUs: true, engage: true };
  const creeper = (dist: number) => ({ entity: { id: 2, metadata: [] }, name: 'creeper', kind: 'explosive', dist, visible: true, attackedUs: false, engage: true });
  const sense = (over: object = {}) => ({ now: Date.now(), health: 18, withering: 0, onFire: false, inWater: false, acting: false, engaged: [zombie, creeper(4.5)], ...over });
  // Before any run: away from the creeper.
  assert.equal(choose(sense())?.action, 'flee');
  // The run ended with the zombie still on the bot ("still cornered by zombie"): kill the zombie.
  (reflexes as unknown as { corneredAt: number }).corneredAt = Date.now();
  const r = choose(sense());
  assert.equal(r?.action, 'fight');
  assert.equal(r?.target.name, 'zombie');
  // The creeper close enough to go off: away from it first.
  assert.equal(choose(sense({ engaged: [zombie, creeper(2.8)] }))?.action, 'flee');
  // The zombie fell behind: run on.
  assert.equal(choose(sense({ engaged: [creeper(4.5), { ...zombie, dist: 5 }] }))?.action, 'flee');
});

test('alight in the Nether and losing health with nothing in view: hide out of sight', async (t) => {
  const { Reflexes } = await import('../../src/reflex/index.js');
  const mcData = (await import('minecraft-data')).default('1.21.4');
  const noop = () => {};
  const bot = {
    registry: mcData,
    pathfinder: { movements: {} },
    on: noop,
    _client: { on: noop },
    game: { dimension: 'the_nether' },
    inventory: { items: () => [], slots: [] },
    // Alight, but not standing in a fire block (putting that out is leave-fire's, first).
    entity: { position: new Vec3(0.5, 64, 0.5) },
    blockAt: () => null,
  };
  const host = { control: new ControlLock(), isActing: () => true, isPaused: () => false, interruptAction: noop, note: noop, turnNumber: () => 1, recordDeath: noop };
  const reflexes = new Reflexes(bot as never, mcData as never, host as never);
  (reflexes as unknown as { hidePlan: () => object }).hidePlan = () => ({ type: 'box' });
  const hide = (reflexes as unknown as { list: Array<{ name: string; check: (s: object) => string | undefined }> }).list.find((r) => r.name === 'hide')!;
  t.mock.timers.enable({ apis: ['Date'], now: 5_000_000 });
  const sense = (health: number, over: object = {}) => ({
    now: Date.now(), health, withering: 0, onFire: true, inWater: false, inLava: false, onGround: true, acting: true, threats: [], engaged: [], ...over,
  });
  assert.equal(hide.check(sense(10)), undefined);
  t.mock.timers.tick(2000);
  assert.equal(hide.check(sense(9)), undefined, 'one health lost');
  t.mock.timers.tick(2000);
  assert.match(hide.check(sense(7)) ?? '', /^burning \(health 7\/20, 3 lost in 6 s\) with nothing in view: walling in/);
  // Not alight, or in the Overworld (water puts it out there): no.
  assert.equal(hide.check(sense(7, { onFire: false })), undefined);
  bot.game.dimension = 'overworld';
  assert.equal(hide.check(sense(7)), undefined);
});

test('threat weight: blazes and wither skeletons count double, small slimes and magma cubes less', () => {
  const m = (name: string, size?: number) => ({ name, entity: { metadata: size === undefined ? [] : Object.assign([], { 16: size }) } });
  assert.equal(threatWeight(m('zombie')), 1);
  assert.equal(threatWeight(m('blaze')), 2);
  assert.equal(threatWeight(m('wither_skeleton')), 2);
  assert.equal(threatWeight(m('magma_cube', 4)), 1);
  assert.equal(threatWeight(m('magma_cube', 2)), 0.25);
  assert.equal(threatWeight(m('slime', 1)), 0.1);
  assert.equal(threatWeight(m('magma_cube')), 0.1, 'no size sent: the default, a tiny one');
});

test('small cube: a tiny or small magma cube or slime, struck through a window rather than waited out', async () => {
  const { smallCube } = await import('../../src/reflex/senses.js');
  const m = (name: string, size?: number) => ({ name, metadata: size === undefined ? [] : Object.assign([], { 16: size }) });
  assert.equal(smallCube(m('magma_cube')), true, 'no size sent: a tiny one');
  assert.equal(smallCube(m('magma_cube', 2)), true);
  assert.equal(smallCube(m('slime', 1)), true);
  assert.equal(smallCube(m('magma_cube', 4)), false, 'a big one: 16 health, and it splits');
  assert.equal(smallCube(m('wither_skeleton')), false);
  assert.equal(smallCube(m('blaze')), false);
});

test('lava beside the bot counts once the edge of its body box is in it', async () => {
  const { touchingLava } = await import('../../src/reflex/senses.js');
  // Water under the bot's centre at x 58; lava in the next column west, at feet height.
  const lava = new Set(['57,63,-61']);
  const bot = {
    entity: { position: new Vec3(58.3, 63, -60.7) },
    blockAt: (p: Vec3) => ({ name: lava.has(`${p.x},${p.y},${p.z}`) ? 'lava' : p.y <= 62 ? 'water' : 'air' }),
  } as unknown as Parameters<typeof touchingLava>[0];
  // Centre at 58.3: the box reaches 58.001, so it stays out of the lava column.
  assert.equal(touchingLava(bot), false);
  // Centre at 58.29: the box reaches 57.991, into it (as the server counts it).
  assert.equal(touchingLava(bot, new Vec3(58.29, 63, -60.7)), true);
  // Lava over the head (y 64.8 is still in the box), not beside it.
  lava.clear();
  lava.add('58,64,-61');
  assert.equal(touchingLava(bot), true);
  lava.clear();
  lava.add('58,65,-61');
  assert.equal(touchingLava(bot), false);
});

test('hot floor: a burn that lifts the bot off the magma for a tick does not start the count again', async () => {
  const { Reflexes } = await import('../../src/reflex/index.js');
  const mcData = (await import('minecraft-data')).default('1.21.4');
  const { Vec3 } = await import('vec3');
  const noop = () => {};
  const magma = { name: 'magma_block', boundingBox: 'block' };
  const bot = {
    registry: mcData,
    pathfinder: { movements: {}, isMoving: () => false },
    on: noop,
    _client: { on: noop },
    game: { dimension: 'overworld' },
    inventory: { items: () => [], slots: [] },
    entity: { position: new Vec3(0.5, 5, 0.5) },
    getControlState: () => false,
    blockAt: (p: { y: number }) => (p.y === 4 ? magma : { name: 'air', boundingBox: 'empty' }),
  };
  const host = { control: new ControlLock(), isActing: () => false, isPaused: () => false, interruptAction: noop, note: noop, turnNumber: () => 1, recordDeath: noop };
  const reflexes = new Reflexes(bot as never, mcData as never, host as never);
  const hot = (reflexes as unknown as { list: Array<{ name: string; check: (s: object) => string | undefined }> }).list.find((r) => r.name === 'hot-floor')!;
  const t0 = 9_000_000;
  const sense = (now: number, onGround: boolean, health = 10) => ({ now, health, withering: 0, onFire: false, inWater: false, inLava: false, onGround, acting: false, threats: [], engaged: [] });
  // Run 125/126: on the ground at every other 250 ms tick, the burn's lift in between.
  for (let i = 0; i < 5; i++) assert.equal(hot.check(sense(t0 + i * 250, i % 2 === 0)), undefined, `tick ${i}`);
  assert.match(hot.check(sense(t0 + 1250, true)) ?? '', /standing on magma block/, 'over 1.2 s on it, give or take a lift');
  // Off it for good (2 s): the count starts again.
  const t1 = t0 + 10_000;
  hot.check(sense(t1, false));
  assert.equal(hot.check(sense(t1 + 2000, true)), undefined);
});

test('a blaze at arm\'s length is fought, not walled in with; one shooting from further off is hidden from', async (t) => {
  const { Reflexes } = await import('../../src/reflex/index.js');
  const mcData = (await import('minecraft-data')).default('1.21.4');
  const noop = () => {};
  const bot = {
    registry: mcData,
    pathfinder: { movements: {} },
    on: noop,
    _client: { on: noop },
    game: { dimension: 'the_nether' },
    inventory: { items: () => [], slots: [] },
  };
  const host = { control: new ControlLock(), isActing: () => true, isPaused: () => false, interruptAction: noop, note: noop, turnNumber: () => 1, recordDeath: noop };
  const reflexes = new Reflexes(bot as never, mcData as never, host as never);
  (reflexes as unknown as { hidePlan: () => object }).hidePlan = () => ({ type: 'box' });
  const hide = (reflexes as unknown as { list: Array<{ name: string; check: (s: object) => string | undefined }> }).list.find((r) => r.name === 'hide')!;
  t.mock.timers.enable({ apis: ['Date'], now: 5_000_000 });
  const blaze = (dist: number) => ({ name: 'blaze', kind: 'ranged', engage: true, visible: true, dist, entity: {} });
  const sense = (health: number, threats: object[]) => ({
    now: Date.now(), health, withering: 0, onFire: false, inWater: false, inLava: false, onGround: true, acting: true, threats, engaged: threats,
  });
  // The death: one blaze 0.4 blocks off at 11 health. The box would have shut it in.
  assert.equal(hide.check(sense(11, [blaze(0.4)])), undefined);
  assert.equal(hide.check(sense(11, [blaze(0.4), blaze(12)])), undefined, 'the near one first');
  // From further off, or three of them, or at 4 health: out of their sight.
  assert.match(hide.check(sense(11, [blaze(9)])) ?? '', /^1 blaze shooting \(health 11\/20\): walling in/);
  assert.match(hide.check(sense(11, [blaze(1), blaze(8), blaze(12)])) ?? '', /^3 blazes shooting/);
  assert.match(hide.check(sense(4, [blaze(1)])) ?? '', /^1 blaze shooting \(health 4\/20\)/);
});

test('running failed with mobs still on it: take cover at 10 health, not wait for 6', async (t) => {
  const { Reflexes } = await import('../../src/reflex/index.js');
  const mcData = (await import('minecraft-data')).default('1.21.4');
  const noop = () => {};
  const bot = {
    registry: mcData,
    pathfinder: { movements: {} },
    on: noop,
    _client: { on: noop },
    game: { dimension: 'overworld' },
    inventory: { items: () => [], slots: [] },
  };
  const host = { control: new ControlLock(), isActing: () => true, isPaused: () => false, interruptAction: noop, note: noop, turnNumber: () => 1, recordDeath: noop };
  const reflexes = new Reflexes(bot as never, mcData as never, host as never);
  (reflexes as unknown as { hidePlan: () => object }).hidePlan = () => ({ type: 'box' });
  const hide = (reflexes as unknown as { list: Array<{ name: string; check: (s: object) => string | undefined }> }).list.find((r) => r.name === 'hide')!;
  t.mock.timers.enable({ apis: ['Date'], now: 5_000_000 });
  const mob = (name: string, kind: string, dist: number) => ({ name, kind, engage: true, visible: true, dist, entity: {} });
  // The death: three skeletons and a zombie, 4 to 10 blocks off, at 8.5 health.
  const mobs = [mob('zombie', 'melee', 5.6), mob('skeleton', 'ranged', 6.4), mob('skeleton', 'ranged', 7.6), mob('skeleton', 'ranged', 13.8)];
  const sense = (health: number, engaged: object[]) => ({
    now: Date.now(), health, withering: 0, onFire: false, inWater: false, inLava: false, onGround: true, acting: true, threats: engaged, engaged,
  });
  assert.equal(hide.check(sense(8.5, mobs)), undefined, 'not before running has been tried');
  (reflexes as unknown as { lastFlee: object }).lastFlee = { at: Date.now(), safe: false };
  assert.match(hide.check(sense(8.5, mobs)) ?? '', /^cornered at low health \(9\/20\): walling in/);
  assert.equal(hide.check(sense(12, mobs)), undefined, 'with health to spare, the fight or the flee');
  assert.equal(hide.check(sense(8.5, [])), undefined, 'nothing on it any more');
  t.mock.timers.tick(21_000);
  assert.equal(hide.check(sense(8.5, mobs)), undefined, 'a failed run long ago');
});

test('the code digging out of its walls still takes them down after a death: the dig listener is back at each spawn', async () => {
  const { Reflexes } = await import('../../src/reflex/index.js');
  const { EventEmitter } = await import('node:events');
  const mcData = (await import('minecraft-data')).default('1.21.4');
  const noop = () => {};
  const bot = Object.assign(new EventEmitter(), {
    registry: mcData,
    pathfinder: { movements: {} },
    _client: { on: noop },
    game: { dimension: 'the_nether' },
    entity: { position: new Vec3(0.5, 64, 0.5), metadata: [] },
    inventory: { items: () => [], slots: [] },
    blockAt: () => null,
  });
  bot.setMaxListeners(0);
  const host = { control: new ControlLock(), isActing: () => true, isPaused: () => false, interruptAction: noop, note: noop, turnNumber: () => 1, recordDeath: noop };
  const reflexes = new Reflexes(bot as never, mcData as never, host as never);
  const walls = () => ({ type: 'box', origin: new Vec3(0, 64, 0), cover: new Vec3(0, 66, 0), kind: 'emergency', since: Date.now(), placed: 9 });
  const r = reflexes as unknown as { shelter: unknown };
  r.shelter = walls();
  bot.emit('diggingCompleted', { position: new Vec3(0, 65, -1) });
  assert.equal(r.shelter, undefined, 'a wall block dug by the code: its to open');
  // A death: mineflayer's digging plugin removes every listener of the event (lib/plugins/digging.js).
  bot.emit('death');
  bot.removeAllListeners('diggingCompleted');
  bot.emit('spawn');
  bot.emit('spawn');
  assert.equal(bot.listenerCount('diggingCompleted'), 1, 'back, once');
  r.shelter = walls();
  bot.emit('diggingCompleted', { position: new Vec3(1, 64, 0) });
  assert.equal(r.shelter, undefined, 'after the death too');
});

test('the code digging out of its walls is seen after mineflayer-pathfinder drops the dig listeners', async () => {
  const { Reflexes } = await import('../../src/reflex/index.js');
  const { EventEmitter } = await import('node:events');
  const mcData = (await import('minecraft-data')).default('1.21.4');
  const noop = () => {};
  const bot = Object.assign(new EventEmitter(), {
    registry: mcData,
    pathfinder: { movements: {} },
    _client: { on: noop },
    game: { dimension: 'the_nether' },
    entity: { position: new Vec3(0.5, 64, 0.5), metadata: [] },
    inventory: { items: () => [], slots: [] },
    blockAt: () => null,
    targetDigBlock: null as { position: Vec3 } | null,
    lastDigTime: 0,
  });
  bot.setMaxListeners(0);
  let acting = true;
  const host = { control: new ControlLock(), isActing: () => acting, isPaused: () => false, interruptAction: noop, note: noop, turnNumber: () => 1, recordDeath: noop };
  const reflexes = new Reflexes(bot as never, mcData as never, host as never);
  const walls = () => ({ type: 'box', origin: new Vec3(0, 64, 0), cover: new Vec3(0, 66, 0), kind: 'emergency', since: Date.now(), placed: 9 });
  const r = reflexes as unknown as { shelter: unknown; keepDigListener: () => void };
  // mineflayer-pathfinder, giving up a path mid-dig: removeAllListeners('diggingCompleted', fn)
  // takes every listener away (index.js detectDiggingStopped).
  bot.removeAllListeners('diggingCompleted');
  const stone = (p: Vec3) => ({ position: p, type: 1, boundingBox: 'block' });
  const air = (p: Vec3) => ({ position: p, type: 0, boundingBox: 'empty' });
  // The server takes the block away while the bot is still digging it.
  r.shelter = walls();
  const east = new Vec3(1, 64, 0);
  bot.targetDigBlock = { position: east };
  bot.emit('blockUpdate', stone(east), air(east));
  assert.equal(r.shelter, undefined, 'seen with no dig listener at all');
  // The bot ends the dig itself: targetDigBlock is cleared first, then lastDigTime set, then the block.
  r.shelter = walls();
  bot.targetDigBlock = null;
  bot.lastDigTime = performance.now();
  const top = new Vec3(0, 66, 0);
  bot.emit('blockUpdate', stone(top), air(top));
  assert.equal(r.shelter, undefined, 'a dig the bot ended itself');
  // Not the code's: a wall block gone with no dig (a ghast's blast, say), a dig long ago, no action.
  r.shelter = walls();
  bot.lastDigTime = performance.now() - 5000;
  bot.emit('blockUpdate', stone(east), air(east));
  assert.ok(r.shelter, 'a block gone with no dig: the walls are still the reflex layer\'s');
  acting = false;
  bot.targetDigBlock = { position: east };
  bot.emit('blockUpdate', stone(east), air(east));
  assert.ok(r.shelter, 'no code running');
  acting = true;
  const far = new Vec3(3, 64, 0);
  bot.targetDigBlock = { position: far };
  bot.emit('blockUpdate', stone(far), air(far));
  assert.ok(r.shelter, 'a block away from the walls');
  // And the listener itself comes back at the next tick.
  r.keepDigListener();
  r.keepDigListener();
  assert.equal(bot.listenerCount('diggingCompleted'), 1, 'back, once');
  bot.targetDigBlock = null;
  bot.emit('diggingCompleted', { position: new Vec3(-1, 65, 0) });
  assert.equal(r.shelter, undefined, 'the dig listener works again');
});

test('stallLeaveMs: a mob out of reach both ways is left alone longer each time a fight with it gets nowhere', async () => {
  const { stallLeaveMs } = await import('../../src/reflex/index.js');
  assert.equal(stallLeaveMs(1), 20_000, 'the first time, as before');
  assert.equal(stallLeaveMs(2), 60_000, 'a minute the second time');
  assert.equal(stallLeaveMs(3), 120_000, 'two the third');
  assert.equal(stallLeaveMs(7), 120_000, 'and no longer after that');
});

test('perchDrop: no perch walls for a fall onto firm ground it lands from, with only blazes shooting', async () => {
  const { perchDrop, safePerchFall } = await import('../../src/reflex/index.js');
  // A bridge one wide along x at y 66 (the bot's feet at 67), open on both sides (z 1 and -1), the
  // floor's top `depth` blocks under the bridge's top (of `floor`), lava from `lavaAt` down to it.
  const perch = (depth: number, floor = 'netherrack', lavaAt?: number, oneSide = false) => {
    const top = 66 - depth;
    const blockAt = (p: Vec3) => {
      if (p.y === 66 && p.z === 0) return { name: 'netherrack', boundingBox: 'block' };
      if (oneSide && p.z === -1 && p.y >= 66) return { name: 'netherrack', boundingBox: 'block' };
      if (p.y === top) return { name: floor, boundingBox: 'block' };
      if (p.y < top) return { name: 'netherrack', boundingBox: 'block' };
      if (lavaAt !== undefined && p.y <= lavaAt) return { name: 'lava', boundingBox: 'empty' };
      return { name: 'air', boundingBox: 'empty' };
    };
    return { entity: { position: new Vec3(0.5, 67, 0.5) }, blockAt } as unknown as Bot;
  };
  // The stage bot's bridge: 7 to 9 blocks over a fortress floor.
  assert.equal(perchDrop(perch(7)), 7, 'a perch all the same');
  assert.equal(perchDrop(perch(7), safePerchFall(20)), 0, 'at full health, a 7-block fall onto netherrack is none');
  assert.equal(perchDrop(perch(9), safePerchFall(20)), 0, '9 blocks at full health');
  assert.equal(perchDrop(perch(7), safePerchFall(13)), 7, 'at 13 health it would leave under 10');
  assert.equal(perchDrop(perch(7), safePerchFall(11)), 7, 'nor at 11');
  assert.equal(perchDrop(perch(13), safePerchFall(20)), 13, 'a 13-block fall is too far at any health');
  assert.equal(perchDrop(perch(7, 'magma_block'), safePerchFall(20)), 7, 'onto magma');
  assert.equal(perchDrop(perch(7, 'netherrack', 61), safePerchFall(20)), 7, 'lava on the floor: the fall goes into it');
  assert.equal(perchDrop(perch(7, 'netherrack', undefined, true), safePerchFall(20)), 0, 'one side open is a ledge, not a perch');
  assert.equal(perchDrop(perch(7, 'netherrack', undefined, true)), 0, 'nor without safeFall');
  assert.equal(safePerchFall(20), 10);
  assert.equal(safePerchFall(9), 2);
  assert.equal(safePerchFall(3), 0);
});
