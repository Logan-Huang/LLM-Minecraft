import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { PvpWatch, staleChase } from '../../src/bot/combat.js';
import { clearStuckDig } from '../../src/bot/digWatch.js';
import { belowPillarWalls, dragonFirst, enderUpon, pairHealth } from '../../src/reflex/index.js';
import { hitThroughArmour } from '../../src/bot/gear.js';
import type { Shelter } from '../../src/reflex/behaviours.js';

function fakeBot(targetAt: Vec3) {
  const bot = new EventEmitter() as EventEmitter & Record<string, unknown>;
  const target = { position: targetAt, height: 2.4 };
  const hits: unknown[] = [];
  bot.entity = { position: new Vec3(0, 64, 0) };
  bot.pvp = { target, timeToNextAttack: -7 };
  bot.lookAt = async () => {};
  bot.attack = (e: unknown) => hits.push(e);
  return { bot: bot as unknown as Bot, target, hits, pvp: bot.pvp as { timeToNextAttack: number } };
}

test('staleChase: a chase goal met where the mob stood before a hit knocked it 2 blocks back', () => {
  const drowned = { position: new Vec3(3.8, 64, 0.5) };
  let moving = false;
  // A GoalFollow as mineflayer-pathfinder keeps it: the cell the mob was in when last aimed at.
  const goal = { entity: drowned, x: 2, y: 64, z: 0, rangeSq: 4 };
  const bot = { entity: { position: new Vec3(0, 64, 0.5) }, pathfinder: { goal, isMoving: () => moving } } as unknown as Bot;
  assert.equal(staleChase(bot, drowned as never), true, 'standing 3.8 off with the goal at 2');
  assert.equal(staleChase(bot, drowned as never, 4), false, 'in reach');
  moving = true;
  assert.equal(staleChase(bot, drowned as never), false, 'still walking');
  moving = false;
  goal.x = 3;
  assert.equal(staleChase(bot, drowned as never), false, 'the goal is on the mob');
  goal.x = 2;
  assert.equal(staleChase(bot, { position: new Vec3(3.8, 64, 0.5) } as never), false, 'a goal after another mob');
  (bot as unknown as { pathfinder: { goal: unknown } }).pathfinder.goal = { x: 2, y: 64, z: 0 };
  assert.equal(staleChase(bot, drowned as never), false, 'not a chase goal');
});

test('a stalled mineflayer-pvp gets a hand swing and its timer restarted, a working one is left alone', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  const { bot, target, hits, pvp } = fakeBot(new Vec3(1.5, 64, 0));
  const watch = new PvpWatch(bot);
  watch.started();
  assert.equal(await watch.check(target), false, 'too soon to call it stalled');
  t.mock.timers.tick(1000);
  (bot as unknown as EventEmitter).emit('attackedTarget');
  t.mock.timers.tick(1000);
  assert.equal(await watch.check(target), false, 'it swung 1 s ago');
  t.mock.timers.tick(1000);
  assert.equal(await watch.check(target), true);
  assert.equal(hits.length, 1);
  assert.equal(pvp.timeToNextAttack, 12);
  assert.equal(watch.stalls, 1);
  watch.dispose();
  assert.equal((bot as unknown as EventEmitter).listenerCount('attackedTarget'), 0);
});

test('no hand swing the moment a chase ends: mineflayer-pvp swings on the next tick', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const { bot, target, hits } = fakeBot(new Vec3(6, 64, 0));
  const watch = new PvpWatch(bot);
  t.mock.timers.tick(5000);
  assert.equal(await watch.check(target), false, 'out of reach');
  target.position = new Vec3(1.5, 64, 0);
  assert.equal(await watch.check(target), false, 'just came into reach');
  t.mock.timers.tick(1100);
  assert.equal(await watch.check(target), true, 'in reach for a second, no swing');
  assert.equal(hits.length, 1);
  watch.dispose();
});

test('no hand swing at a mob out of reach', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  const { bot, target, hits } = fakeBot(new Vec3(5, 64, 0));
  const watch = new PvpWatch(bot);
  t.mock.timers.tick(5000);
  assert.equal(await watch.check(target), false);
  assert.equal(hits.length, 0);
  watch.dispose();
});

test('a hand swing when mineflayer-pvp has no target at all, and none just after a hand swing', async (t) => {
  // One wither skeleton killed a bot while mineflayer-pvp sat idle and the watch waited for it.
  t.mock.timers.enable({ apis: ['Date'], now: 2_000_000 });
  const { bot, target, hits, pvp } = fakeBot(new Vec3(1.5, 64, 0));
  (bot as unknown as { pvp: { target?: unknown } }).pvp.target = undefined;
  const watch = new PvpWatch(bot);
  assert.equal(await watch.check(target), false, 'just came into reach');
  t.mock.timers.tick(1000);
  watch.swung();
  t.mock.timers.tick(1000);
  assert.equal(await watch.check(target), false, 'swung by hand 1 s ago');
  t.mock.timers.tick(600);
  assert.equal(await watch.check(target), true);
  assert.deepEqual(hits, [target]);
  assert.equal(pvp.timeToNextAttack, -7, 'no timer to restart');
  assert.match(watch.state(), /pvp idle, 0 pvp swings/);
  watch.dispose();
});

test('a pathfinder dig that will never end is cleared without changing the goal', () => {
  // Stand-in for mineflayer-pathfinder's own handling: a path reset while its dig flag is set
  // listens for 'diggingAborted' and clears the flag when it comes.
  const bot = new EventEmitter() as EventEmitter & Record<string, unknown>;
  let digging = true;
  let goalChanges = 0;
  const movements = {};
  bot.pathfinder = {
    movements,
    isMining: () => digging,
    setMovements: (m: unknown) => {
      assert.equal(m, movements);
      if (digging) bot.once('diggingAborted', () => (digging = false));
    },
    setGoal: () => goalChanges++,
  };
  assert.equal(clearStuckDig(bot as unknown as Bot), true);
  assert.equal(digging, false);
  assert.equal(goalChanges, 0);
  assert.equal(clearStuckDig(bot as unknown as Bot), false, 'nothing to clear');
});

test('the pathfinder may fill a shallow hole but not bridge a chasm, the void or lava', async () => {
  const { bridgeOverDrop } = await import('../../src/bot/createBot.js');
  const column = (names: string[]) => (p: Vec3) => {
    const name = names[64 - p.y - 1] ?? 'air';
    return { name, boundingBox: name === 'air' || name === 'lava' || name === 'water' ? 'empty' : 'block' };
  };
  const spot = new Vec3(0, 64, 0);
  assert.equal(bridgeOverDrop(column(['stone']), spot), false, 'floor right under it');
  assert.equal(bridgeOverDrop(column(['air', 'air', 'netherrack']), spot), false, 'floor 3 down');
  assert.equal(bridgeOverDrop(column(['air', 'water']), spot), false, 'water to land in');
  assert.equal(bridgeOverDrop(column(['air', 'air', 'air', 'stone']), spot), true, 'a 4-block drop');
  assert.equal(bridgeOverDrop(column(['air', 'lava']), spot), true, 'lava under it');
  assert.equal(bridgeOverDrop(() => null, spot), true, 'nothing loaded (the void)');
});

test('bridgeCost: a dip with safe ground up to 6 down costs a little more, not with low health or bad ground (rod-walk)', async () => {
  const { bridgeCost, HIGH_BRIDGE_COST } = await import('../../src/bot/createBot.js');
  const column = (names: string[]) => (p: Vec3) => {
    const name = names[64 - p.y - 1] ?? 'air';
    return { name, boundingBox: /^(air|lava|water|fire|sweet_berry_bush|powder_snow)$/.test(name) ? 'empty' : 'block' };
  };
  const spot = new Vec3(0, 64, 0);
  const air = (n: number) => Array<string>(n).fill('air');
  assert.equal(bridgeCost(column(['air', 'air', 'netherrack']), spot, 20), 0, 'floor 3 down');
  assert.equal(bridgeCost(column([...air(4), 'soul_sand']), spot, 20), HIGH_BRIDGE_COST, 'soul sand 5 down (the rod-walk perch)');
  assert.equal(bridgeCost(column([...air(5), 'water']), spot, 20), HIGH_BRIDGE_COST, 'water 6 down');
  assert.equal(bridgeCost(column([...air(4), 'soul_sand']), spot, 12), 101, 'at 12 health');
  assert.equal(bridgeCost(column([...air(4), 'magma_block']), spot, 20), 101, 'magma to land on');
  assert.equal(bridgeCost(column([...air(4), 'pointed_dripstone']), spot, 20), 101, 'dripstone to land on');
  assert.equal(bridgeCost(column([...air(3), 'lava']), spot, 20), 101, 'lava 4 down');
  assert.equal(bridgeCost(column([...air(6), 'stone']), spot, 20), 101, 'a 7-block drop');
  assert.equal(bridgeCost(() => null, spot, 20), 101, 'nothing loaded (the void)');
});

test('withering counts the health the effect will still take', async () => {
  const { witherLeft } = await import('../../src/reflex/senses.js');
  const mcData = (await import('minecraft-data')).default('1.21.4');
  const id = mcData.effectsByName.Wither!.id;
  const bot = (effects: Record<string, unknown>) => ({ entity: { effects } }) as unknown as Bot;
  assert.equal(witherLeft(bot({}), mcData), 0);
  assert.equal(witherLeft(bot({ [id]: { id, amplifier: 0, duration: 200 } }), mcData), 5, 'level I for 10 s: 5 points');
  assert.equal(witherLeft(bot({ [id]: { id, amplifier: 1, duration: 200 } }), mcData), 10, 'level II: twice as fast');
  assert.equal(witherLeft(bot({ 1: { id: 1, amplifier: 0, duration: 200 } }), mcData), 0, 'another effect');
});

test('a flee does not run at another hostile mob it was not fleeing yet', async () => {
  const { escapePoint } = await import('../../src/reflex/behaviours.js');
  // Flat ground at y 64, open sky.
  const blockAt = (p: Vec3) => (p.y < 64 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' });
  const bot = { entity: { position: new Vec3(0.5, 64, 0.5), yaw: 0 }, blockAt } as unknown as Bot;
  const mob = (name: string, x: number, z: number) => {
    const position = new Vec3(x, 64, z);
    return { name, entity: { position }, dist: position.distanceTo(bot.entity.position) } as never;
  };
  const cubes = [mob('magma_cube', -3, 0), mob('magma_cube', -3, 2)];
  const straight = escapePoint(bot, cubes)!;
  assert.ok(straight.x > 5, `straight away from the cubes: ${straight}`);
  const skeleton = mob('wither_skeleton', 14, 0);
  const round = escapePoint(bot, cubes, [...cubes, skeleton])!;
  assert.ok(round, 'somewhere to go');
  assert.ok(round.distanceTo(new Vec3(14, 64, 0)) >= 8, `not toward the wither skeleton: ${round}`);
  for (const c of cubes) assert.ok((c as { entity: { position: Vec3 } }).entity.position.distanceTo(round) > 4, `still away from the cubes: ${round}`);
});

test('a flee on a beach looks along the shore and never runs into the sea', async () => {
  const { escapePoint, wetColumn } = await import('../../src/reflex/behaviours.js');
  // Land at x 4 and less (stone to y 63), sea from x 5 (water to y 63 over stone at y 58).
  const blockAt = (p: Vec3) =>
    p.y >= 64 ? { name: 'air', boundingBox: 'empty' } : p.x >= 5 && p.y >= 59 ? { name: 'water', boundingBox: 'empty' } : { name: 'stone', boundingBox: 'block' };
  const bot = { entity: { position: new Vec3(3.5, 64, 0.5), yaw: 0 }, blockAt } as unknown as Bot;
  const mob = (name: string, x: number, z: number) => {
    const position = new Vec3(x, x >= 5 ? 62 : 64, z);
    return { name, entity: { position }, dist: position.distanceTo(bot.entity.position) } as never;
  };
  assert.equal(wetColumn(bot, new Vec3(12, 64, 0)), true, 'the sea');
  assert.equal(wetColumn(bot, new Vec3(-6, 64, 0)), false, 'the land');
  // One come ashore 2 blocks inland, two in the water: straight away from them is the sea.
  const drowned = [mob('drowned', 1.5, 0.5), mob('drowned', 8, -3), mob('drowned', 8, 4)];
  const spot = escapePoint(bot, drowned, drowned, 0);
  assert.ok(spot, 'somewhere dry to go');
  assert.ok(spot.x <= 4, `on the land: ${spot}`);
  for (const d of drowned) {
    const at = (d as { entity: { position: Vec3 } }).entity.position;
    assert.ok(at.distanceTo(spot) >= at.distanceTo(bot.entity.position), `no nearer to any of them: ${spot}`);
  }
});

test('bankToClimb: out of the sea onto the beach beside it, not past a drowned, not up a high bank', async () => {
  const { bankToClimb } = await import('../../src/reflex/behaviours.js');
  // Land at x 4 and less, its top at `land` (feet a block over it); sea from x 5, water to y 63.
  const beach = (land: number) => (p: Vec3) =>
    p.x <= 4 ? (p.y <= land ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' }) : p.y >= 64 ? { name: 'air', boundingBox: 'empty' } : p.y >= 59 ? { name: 'water', boundingBox: 'empty' } : { name: 'stone', boundingBox: 'block' };
  // Knocked into the sea at its edge and sunk a block: the beach a block over the water.
  const bot = { entity: { position: new Vec3(5.5, 62, 0.5) }, blockAt: beach(63) } as unknown as Bot;
  const sea = { position: new Vec3(9.5, 62, 0.5) } as never;
  const bank = bankToClimb(bot, [sea]);
  assert.ok(bank, 'a bank to climb onto');
  assert.equal(bank.x, 4);
  assert.equal(bank.y, 64);
  // One come ashore just there: not onto the beach beside it.
  const ashore = { position: new Vec3(3.5, 64, 0.5) } as never;
  const away = bankToClimb(bot, [sea, ashore]);
  assert.ok(!away || Math.abs(away.z) >= 2, `not beside the one ashore: ${away}`);
  // A bank 3 over the water: steps to dig, not a climb.
  const high = { entity: { position: new Vec3(5.5, 62, 0.5) }, blockAt: beach(65) } as unknown as Bot;
  assert.equal(bankToClimb(high, [sea]), undefined);
});

test('putOutFire punches out fire within reach and leaves the rest', async () => {
  const { putOutFire } = await import('../../src/skills/helpers.js');
  const fires = new Map([
    ['1,64,2', true],
    ['9,64,0', true],
  ]);
  const dug: string[] = [];
  const bot = {
    entity: { position: new Vec3(0.5, 64, 0.5) },
    findBlocks: () => [...fires.keys()].map((k) => new Vec3(...(k.split(',').map(Number) as [number, number, number]))),
    blockAt: (p: Vec3) => (fires.get(`${p.x},${p.y},${p.z}`) ? { type: 7, name: 'fire', position: p } : { type: 0, name: 'air', position: p }),
    canDigBlock: () => true,
    dig: async (b: { position: Vec3 }) => {
      dug.push(b.position.toString());
      fires.delete(`${b.position.x},${b.position.y},${b.position.z}`);
    },
    stopDigging: () => {},
  };
  const ctx = { bot, mcData: { blocksByName: { fire: { id: 7 }, soul_fire: { id: 8 } } }, signal: new AbortController().signal, deadline: Date.now() + 60_000, log: () => {} };
  assert.equal(await putOutFire(ctx as never), 1);
  assert.deepEqual(dug, ['(1, 64, 2)'], 'only the one in reach');
});

test('fireAround finds fire at the feet or head, across the bot\'s width', async () => {
  const { fireAround } = await import('../../src/reflex/behaviours.js');
  const fires = new Set(['11,64,10', '10,65,10']);
  const bot = (x: number) => ({
    entity: { position: new Vec3(x, 64, 10.5) },
    blockAt: (p: Vec3) => ({ name: fires.has(`${p.x},${p.y},${p.z}`) ? 'fire' : 'air', position: p }),
  });
  // At x 10.8 the box (10.5 to 11.1) touches column 11 and the head is in column 10.
  assert.equal(fireAround(bot(10.8) as never).length, 2);
  assert.equal(fireAround(bot(12.5) as never).length, 0);
});

test('parkour jumps only over gaps with a floor close below', async () => {
  const { parkourOverDrop } = await import('../../src/bot/createBot.js');
  // Standing at x 0 on y 64, jumping 3 blocks along +x to x 3 over columns 1 and 2.
  const world = (gapFloor: number | undefined, fill = 'stone') => (p: Vec3) => {
    const solid = ((p.x === 0 || p.x === 3) && p.y <= 64) || (gapFloor !== undefined && (p.x === 1 || p.x === 2) && p.y <= gapFloor);
    const name = solid ? ((p.x === 1 || p.x === 2) ? fill : 'stone') : 'air';
    return { name, boundingBox: name === 'air' || name === 'lava' ? 'empty' : 'block' };
  };
  const from = new Vec3(0, 65, 0);
  const dir = { x: 1, z: 0 };
  assert.equal(parkourOverDrop(world(62), from, dir, 3), false, 'a hole 2 deep');
  assert.equal(parkourOverDrop(world(61), from, dir, 3), false, 'floor 3 under the gap');
  assert.equal(parkourOverDrop(world(60), from, dir, 3), true, 'a 4-block drop');
  assert.equal(parkourOverDrop(world(undefined), from, dir, 3), true, 'a cliff or ravine');
  assert.equal(parkourOverDrop(world(62, 'lava'), from, dir, 3), true, 'lava in the gap');
  assert.equal(parkourOverDrop(world(undefined), from, dir, 1), false, 'no gap to cross');
});

test('a cliff edge is a drop under the feet or beside them, not one behind a wall', async () => {
  const { cliffEdge, riskyAt } = await import('../../src/bot/combat.js');
  // Ground at y 63 for x <= 0; a 50-block drop for x >= 1, except where a wall stands at x 1.
  const world = (wall: boolean) => ({
    blockAt: (p: Vec3) => {
      const solid = (p.x <= 0 && p.y <= 63) || (p.x >= 1 && p.y <= 13) || (wall && p.x === 1 && p.y <= 66);
      return { name: solid ? 'netherrack' : 'air', boundingBox: solid ? 'block' : 'empty' };
    },
  });
  assert.equal(cliffEdge(world(false) as never, new Vec3(0, 64, 0)), true, 'on the edge');
  assert.equal(cliffEdge(world(false) as never, new Vec3(-2, 64, 0)), false, 'two blocks back');
  assert.equal(cliffEdge(world(true) as never, new Vec3(0, 64, 0)), false, 'a wall along the edge');
  assert.equal(riskyAt(world(false) as never, new Vec3(0, 64, 0)), true);
  // Too near to jump for a critical hit: within 3 blocks of the drop, not 4 back or behind the wall.
  const { dropNear } = await import('../../src/bot/combat.js');
  assert.equal(dropNear(world(false) as never, new Vec3(-2, 64, 0)), true, 'three blocks from the drop');
  assert.equal(dropNear(world(false) as never, new Vec3(-3, 64, 0)), false, 'four blocks from it');
  assert.equal(dropNear(world(true) as never, new Vec3(-2, 64, 0)), false, 'a wall along the edge');
});

test('a lava drop edge: open air down to lava, under the feet or beside them; not a drop onto rock', async () => {
  const { lavaDropEdge } = await import('../../src/bot/combat.js');
  // A fungus cap at y 53 for x <= 0; for x >= 1 air (and vines) down to `below` at y 31.
  const world = (below: string) => ({
    blockAt: (p: Vec3) => {
      if (p.x <= 0 && p.y === 53) return { name: 'warped_wart_block', boundingBox: 'block' };
      if (p.x >= 1 && p.y === 40) return { name: 'weeping_vines', boundingBox: 'empty' };
      if (p.y <= 31) return { name: below, boundingBox: below === 'lava' ? 'empty' : 'block' };
      return { name: 'air', boundingBox: 'empty' };
    },
  });
  assert.equal(lavaDropEdge(world('lava') as never, new Vec3(0, 54, 0)), true, 'beside a drop into lava');
  assert.equal(lavaDropEdge(world('lava') as never, new Vec3(1, 54, 0)), true, 'over the drop, on vines or nothing');
  assert.equal(lavaDropEdge(world('lava') as never, new Vec3(-2, 54, 0)), false, 'two blocks back on the cap');
  assert.equal(lavaDropEdge(world('netherrack') as never, new Vec3(0, 54, 0)), false, 'a drop onto rock');
});

test('attack: a cow a fight could not get to is passed over for another, and said so when none is left', async () => {
  const { attack, passOver, passedOver } = await import('../../src/skills/base.js');
  const { Vec3 } = await import('vec3');
  const me = { position: new Vec3(0, 64, 0) };
  const penned = { id: 7, name: 'cow', position: new Vec3(10, 64, 0), isValid: true };
  const bot = { entity: me, entities: { 1: me, 7: penned } } as unknown as import('mineflayer').Bot;
  const ctx = { bot, mcData: {}, signal: new AbortController().signal, deadline: Date.now() + 60_000, log: () => {} } as never;
  const t0 = Date.now();
  passOver(bot, 7, 120_000, t0);
  assert.ok(passedOver(bot, 7, t0 + 1000));
  assert.ok(!passedOver(bot, 7, t0 + 121_000), 'tried again after 2 minutes');
  await assert.rejects(attack(ctx, 'cow', 5), /that the bot can get to \(1 passed over/);
  // Come close since: fought after all (fails further on, on this bare fake, which is fine).
  penned.position = new Vec3(3, 64, 0);
  await assert.rejects(attack(ctx, 'cow', 5), (err: Error) => !/passed over/.test(err.message));
});

test('mineBlock memory: a block a walk never got to is left be for 5 minutes, unless the bot is next to it', async () => {
  const { markUnreachable, leftBe } = await import('../../src/skills/base.js');
  const { Vec3 } = await import('vec3');
  const me = { position: new Vec3(0, 64, 0) };
  const bot = { entity: me } as unknown as import('mineflayer').Bot;
  const t0 = Date.now();
  markUnreachable(bot, [new Vec3(10, 3, 0), new Vec3(11, 3, 0)], 300_000, t0);
  assert.deepEqual([...leftBe(bot, t0 + 1000)].sort(), ['(10, 3, 0)', '(11, 3, 0)']);
  assert.equal(leftBe(bot, t0 + 301_000).size, 0, 'tried again after 5 minutes');
  me.position = new Vec3(10, 2, 2); // dug down beside them since
  assert.equal(leftBe(bot, t0 + 1000).size, 0, 'within reach now: worth a try');
});

test('towardsGrass: the way the grass leans, or random where it is all round or scarce', async () => {
  const { towardsGrass } = await import('../../src/skills/ranged.js');
  const { Vec3 } = await import('vec3');
  const bot = (cells: Array<[number, number]>) =>
    ({ entity: { position: new Vec3(0, 64, 0) }, findBlocks: () => cells.map(([x, z]) => new Vec3(x, 63, z)) }) as unknown as import('mineflayer').Bot;
  const patch = (cx: number, cz: number) => Array.from({ length: 30 }, (_, i) => [cx + (i % 6), cz + Math.floor(i / 6)] as [number, number]);
  assert.equal(towardsGrass(bot(patch(30, -3)), [1]), 'east');
  assert.equal(towardsGrass(bot(patch(-30, 25)), [1]), 'southwest');
  assert.equal(towardsGrass(bot(patch(-3, -40)), [1]), 'north');
  assert.equal(towardsGrass(bot([...patch(30, -3), ...patch(-35, -3)]), [1]), 'random', 'all round');
  assert.equal(towardsGrass(bot(patch(30, 0).slice(0, 10)), [1]), 'random', 'scarce');
});

test('nookSpot: on a thin floor over a cave, the nearest solid ground with room for a nook', async () => {
  const { nookPlan, nookSpot } = await import('../../src/skills/endgame.js');
  // Netherrack up to y 63; a cave from y 58 to 62 under x < 3, so the floor there is one block thick.
  const blockAt = (p: Vec3) => {
    const cave = p.x < 3 && p.y >= 58 && p.y <= 62;
    return p.y <= 63 && !cave ? { name: 'netherrack', boundingBox: 'block', position: p } : { name: 'air', boundingBox: 'empty', position: p };
  };
  const bot = { entity: { position: new Vec3(0.5, 64, 0.5) }, blockAt } as unknown as Bot;
  assert.equal(nookPlan(bot, new Vec3(0, 64, 0)).ok, false);
  const spot = nookSpot(bot, 6);
  assert.ok(spot, 'a spot was found');
  assert.equal(spot.y, 64);
  assert.ok(spot.x >= 3, `on solid ground (x ${spot.x})`);
  assert.ok(nookPlan(bot, spot).ok);
  // Nothing within 2 blocks: none.
  assert.equal(nookSpot(bot, 2), undefined);
});

test('spotBeside: not the cell the bot itself reaches into when off-centre, nor one marked refused', async () => {
  const { spotBeside, occupied, markRefused } = await import('../../src/skills/progression.js');
  const blockAt = (p: Vec3) => (p.y < 64 ? { name: 'stone', boundingBox: 'block', position: p } : { name: 'air', boundingBox: 'empty', position: p });
  // At x 0.75 the bot's box (0.6 wide) runs to x 1.05: into the cell east of it.
  const self = { position: new Vec3(0.75, 64, 0.5), width: 0.6, height: 1.8 };
  const bot = { entity: self, entities: { 1: self }, blockAt } as unknown as Bot;
  assert.equal(occupied(bot, new Vec3(1, 64, 0)), true);
  assert.equal(occupied(bot, new Vec3(-1, 64, 0)), false);
  const first = spotBeside(bot);
  assert.ok(first);
  assert.ok(!first.equals(new Vec3(1, 64, 0)), `not the occupied cell (got ${first})`);
  markRefused(bot, first);
  const second = spotBeside(bot);
  assert.ok(second && !second.equals(first) && !second.equals(new Vec3(1, 64, 0)));
});

test('safeDrop: as far as leaves the bot at 14 health or more, 8 blocks at most, none under 5', async () => {
  const { safeDrop } = await import('../../src/skills/endgame.js');
  const at = (health: number) => safeDrop({ health } as unknown as Bot);
  assert.equal(at(20), 8);
  assert.equal(at(19), 8);
  assert.equal(at(17), 6);
  assert.equal(at(16), 5);
  assert.equal(at(15), 0);
  assert.equal(at(8), 0);
});

test('nookPlan: into a hillside at the bot\'s own level; a pit only on flat ground', async () => {
  const { nookPlan } = await import('../../src/skills/endgame.js');
  // Netherrack up to y 63 everywhere, and a hill rising from x 1 up to y 70; the bot stands at its foot.
  const world = (hill: boolean) => (p: Vec3) => {
    const rock = p.y <= 63 || (hill && p.x >= 1 && p.y <= 70);
    return rock ? { name: 'netherrack', boundingBox: 'block', position: p } : { name: 'air', boundingBox: 'empty', position: p };
  };
  const feet = new Vec3(0, 64, 0);
  const hillBot = { entity: { position: new Vec3(0.5, 64, 0.5) }, blockAt: world(true) } as unknown as Bot;
  const wall = nookPlan(hillBot, feet);
  assert.ok(wall.ok, JSON.stringify(wall));
  assert.ok(wall.nook.pit.equals(feet), 'the bot stands in the mouth');
  assert.ok(wall.nook.end.equals(new Vec3(2, 64, 0)), `two blocks into the hill: ${wall.nook.end}`);
  assert.equal(wall.dig.length, 4, 'no shaft');
  const flatBot = { entity: { position: new Vec3(0.5, 64, 0.5) }, blockAt: world(false) } as unknown as Bot;
  const pit = nookPlan(flatBot, feet);
  assert.ok(pit.ok && pit.nook.pit.equals(new Vec3(0, 61, 0)) && pit.dig.length === 7, JSON.stringify(pit));
});

test('nookPlan: no pit at the top of a slope, where an enderman on the lower ground reaches into the shaft', async () => {
  const { nookPlan } = await import('../../src/skills/endgame.js');
  // Netherrack up to y 63 for x <= 0; to the east the ground is two blocks lower (up to y 61).
  const blockAt = (p: Vec3) =>
    p.y <= (p.x >= 1 ? 61 : 63) ? { name: 'netherrack', boundingBox: 'block', position: p } : { name: 'air', boundingBox: 'empty', position: p };
  const bot = { entity: { position: new Vec3(0.5, 64, 0.5) }, blockAt } as unknown as Bot;
  const edge = nookPlan(bot, new Vec3(0, 64, 0));
  assert.ok(!edge.ok && /open beside the shaft/.test(edge.why), JSON.stringify(edge));
  // A step back from the edge the shaft is shut in all round.
  const back = nookPlan(bot, new Vec3(-1, 64, 0));
  assert.ok(back.ok, JSON.stringify(back));
});

test('enderUpon: too close to dig in from, closer the lower the health', () => {
  // At 8 health, 4 blocks off is no time for the nook (the enderman-close scenario: two hits while
  // digging took a bot to 0.35); 7 blocks is.
  assert.equal(enderUpon(8, 4.2), true);
  assert.equal(enderUpon(8, 5.9), true);
  assert.equal(enderUpon(8, 7), false);
  // At 9, only within arm's reach.
  assert.equal(enderUpon(9, 4.2), false);
  assert.equal(enderUpon(9, 3.4), true);
  // At 6, further still.
  assert.equal(enderUpon(6, 7.5), true);
  assert.equal(enderUpon(6, 8.5), false);
});

test('from the top of a pillar, a spider that climbed up to the bot is in reach as well as the mobs below', async () => {
  const { inReachBelow } = await import('../../src/reflex/behaviours.js');
  const bot = { entity: { position: new Vec3(0.5, 67, 0.5) }, getControlState: () => true } as unknown as Bot;
  const threat = (name: string, at: Vec3, height: number) => ({ name, kind: 'melee', dist: at.distanceTo(new Vec3(0.5, 67, 0.5)), entity: { position: at, height, width: name === 'spider' ? 1.4 : 0.6 } });
  const zombie = threat('zombie', new Vec3(1.8, 64, 0.5), 1.95);
  const spider = threat('spider', new Vec3(1.9, 66.6, 0.5), 0.9);
  const threats = [zombie, spider] as never;
  assert.deepEqual(inReachBelow(bot, threats, 2.9).map((t) => t.name), ['zombie']);
  assert.deepEqual(inReachBelow(bot, threats, 2.9, true).map((t) => t.name), ['zombie', 'spider']);
});

test('four blocks over a wither skeleton, the bot reaches it only from the edge of the top, crouched', async () => {
  const { inReachBelow, leanSpot, standMid } = await import('../../src/reflex/behaviours.js');
  // Feet 4 over the ground at 64, on a pillar at x 0, z 0; the skeleton (2.4 tall) against the
  // pillar's east side, and one a block further off, diagonally.
  const pillar = (at: Vec3) => (at.x === 0 && at.z === 0 && at.y <= 67 ? { name: 'netherrack', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' });
  const bot = { entity: { position: new Vec3(0.5, 68, 0.5) }, getControlState: () => true, blockAt: pillar } as unknown as Bot;
  const threat = (at: Vec3) => ({ name: 'wither_skeleton', kind: 'melee', dist: at.distanceTo(new Vec3(0.5, 68, 0.5)), entity: { position: at, height: 2.4, width: 0.7 } });
  const close = threat(new Vec3(1.4, 64, 0.5));
  const far = threat(new Vec3(2.9, 64, 2.9));
  const threats = [close, far] as never;
  assert.deepEqual(inReachBelow(bot, threats, 2.9), []);
  assert.deepEqual(inReachBelow(bot, threats, 2.9, false, true).map((t) => t.entity.position.x), [1.4]);
  // The spot leaned out to: east, as far as the edge allows, not off the block.
  const spot = leanSpot(bot, close.entity);
  assert.ok(Math.abs(spot.x - 1.05) < 1e-9 && Math.abs(spot.z - 0.5) < 1e-9, spot.toString());
  const corner = leanSpot(bot, far.entity);
  assert.ok(Math.abs(corner.x - 1.25) < 1e-9 && Math.abs(corner.z - 1.25) < 1e-9, corner.toString());
  // Leaning out east already, its feet over the next column: still the pillar's edge, not past it.
  bot.entity.position = new Vec3(1.2, 68, 0.5);
  assert.equal(standMid(bot).x, 0.5);
  const again = leanSpot(bot, far.entity);
  assert.ok(Math.abs(again.x - 1.25) < 1e-9 && Math.abs(again.z - 1.25) < 1e-9, again.toString());
});

test('the spot to shoot from is not the one the bot stands on when its own eye sees nothing from there', async () => {
  const { vantage, shotInSight } = await import('../../src/bot/combat.js');
  // Flat stone floor at y 63, air above; the blaze 3 blocks east, a block up. A ray from the bot's own
  // eye (it stands off the middle of its block) is blocked; from the middle of any block it is clear.
  const own = new Vec3(5.1, 65.62, 5.9);
  const bot = {
    entity: { position: new Vec3(5.1, 64, 5.9) },
    blockAt: (p: Vec3) => (p.y < 64 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' }),
    world: { raycast: (from: Vec3) => (from.equals(own) ? { name: 'nether_bricks' } : null) },
  } as unknown as Bot;
  const blaze = { position: new Vec3(8.5, 65, 5.5), height: 1.8 };
  assert.equal(shotInSight(bot, own, blaze), false);
  const spot = vantage(bot, blaze, 6);
  assert.ok(spot, 'a spot to step to');
  assert.ok(!spot!.equals(new Vec3(5, 64, 5)), `not the block it stands on (${spot})`);
  assert.equal(spot!.distanceTo(new Vec3(5, 64, 5)), 1, 'the next block over');
});

test('spiderToHunt: not one down in a cave under a bot on the surface; one behind a hill, yes (recording 55)', async () => {
  const { spiderToHunt } = await import('../../src/skills/ranged.js');
  // Ground up to y 63; a cave at y 40 to 42 under it. The view to every spider is blocked.
  const blockAt = (p: Vec3) =>
    p.y <= 63 && !(p.y >= 40 && p.y <= 42) ? { name: 'stone', boundingBox: 'block', position: p } : { name: 'air', boundingBox: 'empty', position: p };
  const bot = (at: Vec3) => ({ entity: { position: at }, blockAt, world: { raycast: () => ({ name: 'stone' }) } }) as unknown as Bot;
  const spider = (p: Vec3) => ({ name: 'spider', position: p, height: 0.9 }) as never;
  const onTop = bot(new Vec3(0.5, 64, 0.5));
  assert.equal(spiderToHunt(onTop, spider(new Vec3(8, 40, 8))), false, 'in the cave under the bot');
  assert.equal(spiderToHunt(onTop, spider(new Vec3(20, 64, 20))), true, 'out on the ground, out of view');
  // Down in the cave itself: the cave's spiders are fair game.
  assert.equal(spiderToHunt(bot(new Vec3(0.5, 40, 0.5)), spider(new Vec3(8, 40, 8))), true);
});

test('netherCrowd: wither skeletons count with blazes (recording 55: 2 of each outside its walls)', async () => {
  const { netherCrowd } = await import('../../src/reflex/senses.js');
  const me = { position: new Vec3(0, 64, 0) };
  const mob = (name: string, x: number) => ({ name, position: new Vec3(x, 64, 0) });
  const bot = (mobs: Array<{ name: string; position: Vec3 }>) => ({ entity: me, entities: Object.fromEntries(mobs.map((m, i) => [i + 1, m])) }) as unknown as Bot;
  assert.equal(netherCrowd(bot([mob('blaze', 4), mob('blaze', 6), mob('wither_skeleton', 3), mob('wither_skeleton', 7)])), 4);
  assert.equal(netherCrowd(bot([mob('blaze', 4), mob('blaze', 6), mob('skeleton', 3), mob('magma_cube', 2)])), 2, 'skeletons and magma cubes are not counted');
  assert.equal(netherCrowd(bot([mob('blaze', 4), mob('wither_skeleton', 25)])), 1, 'not past 20 blocks');
});

test('netherCrowd: in the Nether, the other mobs after the bot count too (side run 10)', async () => {
  const { netherCrowd, describeCrowd, noteHitBy } = await import('../../src/reflex/senses.js');
  const me = { position: new Vec3(0, 64, 0) };
  const mob = (id: number, name: string, x: number, size?: number) => ({ id, name, position: new Vec3(x, 64, 0), metadata: size === undefined ? [] : Object.assign([], { 16: size }) });
  const bot = (mobs: Array<ReturnType<typeof mob>>) => ({ entity: me, game: { dimension: 'the_nether' }, entities: Object.fromEntries(mobs.map((m) => [m.id, m])) }) as unknown as Bot;
  // Side run 10's walls: 2 blazes, a skeleton, a zombified piglin that had hit it, a magma cube.
  const outside = [mob(1, 'blaze', 4), mob(2, 'blaze', 6), mob(3, 'skeleton', 3), mob(4, 'zombified_piglin', 2), mob(5, 'magma_cube', 5, 4)];
  const calm = bot(outside);
  assert.equal(netherCrowd(calm), 4, 'the zombified piglin is not after it');
  const angry = bot(outside);
  noteHitBy(angry, { id: 4, name: 'zombified_piglin' });
  assert.equal(netherCrowd(angry), 5);
  assert.equal(describeCrowd(angry), '2 blazes, a skeleton, a zombified piglin and a magma cube');
  // Small magma cubes count half, tiny ones not at all.
  assert.equal(netherCrowd(bot([mob(1, 'blaze', 4), mob(2, 'magma_cube', 3, 2), mob(3, 'magma_cube', 3)])), 1.5);
  // Out of the Nether, only blazes and wither skeletons, as before.
  const over = { ...bot(outside), game: { dimension: 'overworld' } } as unknown as Bot;
  assert.equal(netherCrowd(over), 2);
});

test('angryPiglins: all those about once one hit the bot in the last minute (side run 5)', async () => {
  const { angryPiglins, noteHitBy } = await import('../../src/reflex/senses.js');
  const me = { position: new Vec3(0, 64, 0) };
  const mobs = [
    { id: 1, name: 'zombified_piglin', position: new Vec3(3, 64, 0) },
    { id: 2, name: 'zombified_piglin', position: new Vec3(10, 64, 0) },
    { id: 3, name: 'zombified_piglin', position: new Vec3(30, 64, 0) },
    { id: 4, name: 'blaze', position: new Vec3(5, 66, 0) },
  ];
  const bot = { entity: me, entities: Object.fromEntries(mobs.map((m) => [m.id, m])) } as unknown as Bot;
  assert.deepEqual(angryPiglins(bot), [], 'none hit it');
  noteHitBy(bot, { id: 4, name: 'blaze' }, 1000);
  assert.deepEqual(angryPiglins(bot, 24, 60_000, 2000), [], 'a blaze hit it, no piglin');
  noteHitBy(bot, { id: 1, name: 'zombified_piglin' }, 1000);
  assert.deepEqual(angryPiglins(bot, 24, 60_000, 35_000).map((e) => e.id), [1, 2], 'the one that hit and the other within 24 blocks');
  assert.deepEqual(angryPiglins(bot, 24, 60_000, 62_000), [], 'over a minute since');
});

// Side run 10: walling in by a fortress, the bot knocked a zombified piglin out of a wall cell; they
// turned on it and killed it. One is waited out unless they are after the bot already.
test('spareMob: a zombified piglin or piglin is not hit out of a cell while none is after the bot', async () => {
  const { spareMob } = await import('../../src/reflex/behaviours.js');
  const { noteHitBy } = await import('../../src/reflex/senses.js');
  const me = { position: new Vec3(0, 64, 0) };
  const mobs = [
    { id: 1, name: 'zombified_piglin', position: new Vec3(1, 64, 0) },
    { id: 2, name: 'piglin', position: new Vec3(0, 64, 1) },
    { id: 3, name: 'blaze', position: new Vec3(-1, 65, 0) },
  ];
  const bot = { entity: me, entities: Object.fromEntries(mobs.map((m) => [m.id, m])) } as unknown as Bot;
  assert.equal(spareMob(bot, mobs[0] as never), true, 'a zombified piglin minding its own business');
  assert.equal(spareMob(bot, mobs[1] as never), true, 'a piglin');
  assert.equal(spareMob(bot, mobs[2] as never), false, 'a blaze');
  noteHitBy(bot, { id: 1, name: 'zombified_piglin' });
  assert.equal(spareMob(bot, mobs[0] as never), false, 'one that is after the bot');
});

// A fight's chase walks with no digging, towers or blocks put down (each would take the sword out
// of the hand), and puts the walk's ways back after: only those still as it set them, and only when
// the last fight holding them ends.
test('holdChaseMoves: no digging or building while a fight chases, put back after', async () => {
  const { holdChaseMoves } = await import('../../src/bot/combat.js');
  const blocks = [1, 2, 3];
  const m = { canDig: true, allow1by1towers: true, scafoldingBlocks: blocks };
  const bot = { pathfinder: { movements: m } } as never;
  const a = holdChaseMoves(bot);
  assert.equal(m.canDig, false);
  assert.equal(m.allow1by1towers, false);
  assert.deepEqual(m.scafoldingBlocks, []);
  // A fight that starts inside another (one preempted by the next): held until both end.
  const b = holdChaseMoves(bot);
  a();
  a();
  assert.equal(m.canDig, false);
  b();
  assert.equal(m.canDig, true);
  assert.equal(m.allow1by1towers, true);
  assert.equal(m.scafoldingBlocks, blocks);
  // A walk cut off by the fight puts back its own blocks and towers: those are left as it put them.
  const c = holdChaseMoves(bot);
  const fresh = [4, 5];
  m.scafoldingBlocks = fresh;
  m.allow1by1towers = true;
  c();
  assert.equal(m.scafoldingBlocks, fresh);
  assert.equal(m.allow1by1towers, true);
  assert.equal(m.canDig, true);
  // No pathfinder: nothing to hold.
  holdChaseMoves({} as never)();
});

test('dragonFirst: no digging in from a far enderman with the dragon close', () => {
  // The late-chain bot: the dragon sat 5.4 blocks off, the enderman 13 off.
  assert.equal(dragonFirst(5.4, 13), true);
  assert.equal(dragonFirst(10, 9), true);
  // The enderman upon the bot, the dragon far off or not about: the nook as before.
  assert.equal(dragonFirst(5.4, 7), false);
  assert.equal(dragonFirst(30, 13), false);
  assert.equal(dragonFirst(undefined, 13), false);
});

test('belowPillarWalls: a mob on foot under walls on a pillar keeps no window shut', () => {
  // Walls on top of a 4-block pillar: the bot's feet at 229, the mobs at the pillar's foot at 225.
  const bot = { entity: { position: new Vec3(5030.5, 229, 5031.5) } } as unknown as Bot;
  const pillar = { type: 'pillar' } as Shelter;
  const walls = { type: 'box', pillar } as Shelter;
  const mob = (name: string, kind: string, y = 225, height = 2.4) => ({ name, kind, entity: { position: new Vec3(5031, y, 5032), height } as never });
  assert.equal(belowPillarWalls(bot, walls, mob('wither_skeleton', 'melee')), true);
  assert.equal(belowPillarWalls(bot, walls, mob('zombie', 'melee', 225, 1.95)), true);
  // Walls on the ground: as before, it keeps the window shut.
  assert.equal(belowPillarWalls(bot, { type: 'box' } as Shelter, mob('wither_skeleton', 'melee')), false);
  // Up beside the walls, its head over the bot's feet: it reaches the window.
  assert.equal(belowPillarWalls(bot, walls, mob('wither_skeleton', 'melee', 227)), false);
  // Ones that climb or shoot reach it from below.
  assert.equal(belowPillarWalls(bot, walls, mob('spider', 'melee')), false);
  assert.equal(belowPillarWalls(bot, walls, mob('skeleton', 'ranged', 225, 1.99)), false);
  assert.equal(belowPillarWalls(bot, walls, mob('piglin', 'melee', 225, 1.95)), false);
  assert.equal(belowPillarWalls(bot, walls, mob('creeper', 'explosive', 225, 1.7)), false);
});

test('pairHealth: two wither skeletons counted in hits through the armour worn', () => {
  const worn = (pieces: string[], difficulty = 'easy') => {
    const slots: Array<{ name: string } | null> = new Array(46).fill(null);
    pieces.forEach((name, i) => (slots[5 + i] = name ? { name } : null));
    return { inventory: { slots }, game: { difficulty } } as unknown as Bot;
  };
  const iron = worn(['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots']);
  assert.equal(hitThroughArmour(iron, 5), 2.5);
  assert.equal(pairHealth(iron, 16), 16);
  // Recording 86's gold helmet counts as much as iron's.
  assert.equal(pairHealth(worn(['golden_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots']), 20), 20);
  // Side run 13's chestplate and boots: 3.9 a hit, so full health is under the pair's 16.
  const light = worn(['', 'iron_chestplate', '', 'iron_boots']);
  assert.ok(Math.abs(hitThroughArmour(light, 5) - 3.9) < 0.01);
  assert.ok(pairHealth(light, 20) < 16);
  // No helmet (recording 86's later kit): still a fight at full health.
  assert.ok(pairHealth(worn(['', 'iron_chestplate', 'iron_leggings', 'iron_boots']), 20) >= 16);
  // Diamond counts no higher than iron; iron on Normal is fewer hits.
  assert.equal(pairHealth(worn(['diamond_helmet', 'diamond_chestplate', 'diamond_leggings', 'diamond_boots']), 10), 10);
  assert.ok(pairHealth(worn(['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'], 'normal'), 20) < 16);
});
