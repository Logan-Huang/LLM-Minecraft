import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { dangerAt, dangerStepCost, describeDanger, geared, markAvoid, markDanger, noteMobDeath, zonesToAvoid, DANGER_MS } from '../../src/bot/danger.js';
import { senseThreats } from '../../src/reflex/senses.js';
import { junk, mobDeath } from '../../src/reflex/deaths.js';
import { segmentNear } from '../../src/skills/base.js';

function fakeBot(items: string[] = [], worn: Record<number, string> = {}) {
  const slots: Array<{ name: string } | null> = Array(46).fill(null);
  for (const [s, name] of Object.entries(worn)) slots[Number(s)] = { name };
  return {
    game: { dimension: 'minecraft:overworld' },
    entity: { position: new Vec3(0, 64, 0) },
    inventory: { items: () => items.map((name) => ({ name })), slots },
  } as never;
}

test('two mob deaths near each other make a dangerous place; one does not', () => {
  const bot = fakeBot();
  const t = 1_000_000;
  assert.equal(noteMobDeath(bot, new Vec3(100, 53, 100), 'shot by Skeleton', 'overworld', t), undefined);
  assert.equal(dangerAt(bot, new Vec3(100, 53, 100), 'overworld', t), undefined);
  // Far away: still bad luck.
  assert.equal(noteMobDeath(bot, new Vec3(300, 64, 300), 'slain by Zombie', 'overworld', t + 1000), undefined);
  const z = noteMobDeath(bot, new Vec3(110, 52, 104), 'blown up by Creeper', 'overworld', t + 60_000);
  assert.ok(z);
  assert.match(z.why, /died there twice/);
  assert.ok(dangerAt(bot, new Vec3(104, 53, 102), 'overworld', t + 60_000));
  // Not in another dimension, and forgotten after 15 minutes.
  assert.equal(dangerAt(bot, new Vec3(104, 53, 102), 'the_nether', t + 60_000), undefined);
  assert.equal(dangerAt(bot, new Vec3(104, 53, 102), 'overworld', t + 60_000 + DANGER_MS + 1), undefined);
});

test('a swarm marks the place at once, and marking again renews it', () => {
  const bot = fakeBot();
  const a = markDanger(bot, new Vec3(0, 60, 30), 'swarmed by 3 skeletons', 'overworld', 5000);
  const b = markDanger(bot, new Vec3(5, 60, 35), 'swarmed by 2 zombies and a creeper', 'overworld', 9000);
  assert.equal(a, b);
  assert.equal(b.count, 2);
  assert.equal(b.at, 9000);
  assert.match(describeDanger(bot, 9000) ?? '', /Dangerous places: \(0, 60, 30\) within 20, 30 blocks away: swarmed by 2 zombies and a creeper.*until you have a sword and armour/);
});

test('geared means a real weapon and two pieces of armour', () => {
  assert.equal(geared(fakeBot(['stone_sword'])), false);
  assert.equal(geared(fakeBot(['wooden_sword', 'iron_helmet'], { 6: 'iron_chestplate' })), false);
  assert.equal(geared(fakeBot(['stone_sword', 'iron_helmet'], { 6: 'iron_chestplate' })), true);
  assert.equal(geared(fakeBot(['iron_axe'], { 6: 'iron_chestplate', 8: 'iron_boots' })), true);
});

test('the pathfinder pays extra to step inside a dangerous place until geared', () => {
  const bot = fakeBot();
  const cost = dangerStepCost(bot);
  assert.equal(cost({ position: new Vec3(0, 60, 30) }), 0);
  markDanger(bot, new Vec3(0, 60, 30), 'swarmed by 3 skeletons');
  assert.equal(cost({ position: new Vec3(0, 60, 30) }), 8);
  assert.equal(cost({ position: new Vec3(0, 60, 80) }), 0);
  const armed = fakeBot(['iron_sword'], { 6: 'iron_chestplate', 7: 'iron_leggings' });
  markDanger(armed, new Vec3(0, 60, 30), 'swarmed by 3 skeletons');
  assert.equal(dangerStepCost(armed)({ position: new Vec3(0, 60, 30) }), 0);
});

test('explore steers clear of a direction that runs through a dangerous place', () => {
  // From the origin, 48 east passes (30, 5): within 20.
  assert.equal(segmentNear({ x: 0, z: 0 }, 1, 0, 48, { x: 30, z: 5 }, 20), true);
  assert.equal(segmentNear({ x: 0, z: 0 }, -1, 0, 48, { x: 30, z: 5 }, 20), false);
  assert.equal(segmentNear({ x: 0, z: 0 }, 0, 1, 48, { x: 30, z: 5 }, 20), false);
});

test('mob deaths and junk', () => {
  assert.equal(mobDeath('was shot by Skeleton'), true);
  assert.equal(mobDeath('was blown up by Creeper'), true);
  assert.equal(mobDeath('fell from a high place'), false);
  assert.equal(mobDeath('fell from a high place', 'last hit by skeleton'), true);
  assert.equal(mobDeath('drowned'), false);
  for (const n of ['dirt', 'cobblestone', 'leaf_litter', 'oak_leaves', 'wheat_seeds', 'rotten_flesh']) assert.equal(junk(n), true, n);
  for (const n of ['iron_pickaxe', 'raw_iron', 'oak_log', 'cooked_beef', 'torch', 'wooden_pickaxe']) assert.equal(junk(n), false, n);
});

test('with a stone pickaxe at hand, plain rock is dug with it and the iron one kept for ore', async () => {
  const { wearPenalty, installToolEconomy } = await import('../../src/bot/toolEconomy.js');
  const iron = { name: 'iron_pickaxe', type: 1 };
  const stone = { name: 'stone_pickaxe', type: 2 };
  assert.equal(wearPenalty('granite', iron, true), 3);
  assert.equal(wearPenalty('deepslate', iron, true), 3);
  assert.equal(wearPenalty('iron_ore', iron, true), 1);
  assert.equal(wearPenalty('granite', iron, false), 1);
  assert.equal(wearPenalty('granite', stone, true), 1);
  // Seconds to dig granite: iron 0.4, stone 0.6. With both carried the stone one wins, in both choosers.
  const times: Record<string, number> = { iron_pickaxe: 0.4, stone_pickaxe: 0.6 };
  const granite = { name: 'granite', digTime: (type: number) => (type === 1 ? 0.4 : 0.6) };
  const items = [iron, stone];
  const zombie = { type: 'hostile', position: new Vec3(5, 64, 0) };
  const entities: Record<number, unknown> = {};
  const bot = {
    entity: { position: new Vec3(0, 64, 0) },
    entities,
    inventory: { items: () => items },
    tool: { getDigTime: (_b: unknown, i: { name: string }) => times[i.name]! },
    pathfinder: { bestHarvestTool: (_b: unknown): { name: string; type: number } | null => iron },
  };
  installToolEconomy(bot as never);
  assert.equal(bot.pathfinder.bestHarvestTool(granite as never), stone);
  assert.ok(bot.tool.getDigTime(granite as never, stone) < bot.tool.getDigTime(granite as never, iron));
  // Iron ore: the iron pickaxe, the faster one, as before.
  const ore = { name: 'iron_ore', digTime: (type: number) => (type === 1 ? 0.75 : 1.15) };
  assert.equal(bot.pathfinder.bestHarvestTool(ore as never), iron);
  // A zombie 5 blocks off: digging in, the fastest pickaxe (the calm check is redone every 0.5 s).
  entities[1] = zombie;
  await new Promise((r) => setTimeout(r, 550));
  assert.equal(bot.pathfinder.bestHarvestTool(granite as never), iron);
  delete entities[1];
  await new Promise((r) => setTimeout(r, 550));
  assert.equal(bot.pathfinder.bestHarvestTool(granite as never), stone);
  // A diamond pickaxe in the bag: it digs everything, as a player's does.
  const diamond = { name: 'diamond_pickaxe', type: 3 };
  times.diamond_pickaxe = 0.3;
  const graniteD = { name: 'granite', digTime: (type: number) => (type === 3 ? 0.3 : type === 1 ? 0.4 : 0.6) };
  items.push(diamond);
  await new Promise((r) => setTimeout(r, 550));
  assert.equal(bot.pathfinder.bestHarvestTool(graniteD as never), diamond);
  assert.ok(bot.tool.getDigTime(graniteD as never, diamond) < bot.tool.getDigTime(graniteD as never, stone));
  // Netherrack all the same goes to the stone one (recording 50 wore its diamond pickaxe out on it).
  times.diamond_pickaxe = 0.1;
  times.stone_pickaxe = 0.15;
  const rack = { name: 'netherrack', digTime: (type: number) => (type === 3 ? 0.1 : type === 1 ? 0.1 : 0.15) };
  assert.equal(bot.pathfinder.bestHarvestTool(rack as never), stone);
  assert.ok(bot.tool.getDigTime(rack as never, stone) < bot.tool.getDigTime(rack as never, diamond));
  assert.equal(wearPenalty('netherrack', diamond, true, true), 3);
  assert.equal(wearPenalty('obsidian', diamond, true, true), 1);
  assert.equal(wearPenalty('blackstone', diamond, true, true), 1);
  times.stone_pickaxe = 0.6;
  items.pop();
  // No stone pickaxe left: back to the fastest.
  items.pop();
  assert.equal(bot.pathfinder.bestHarvestTool(granite as never), iron);
});

test('a tool that digs a block no faster than a bare hand is not used on it (recording 87 sword)', async () => {
  const { installToolEconomy, offToolPenalty } = await import('../../src/bot/toolEconomy.js');
  // Soul soil: a bare hand, a block of cobblestone and a sword all take 0.75 s; a shovel 0.4 s.
  const sword = { name: 'iron_sword', type: 10, maxDurability: 250 };
  const pick = { name: 'stone_pickaxe', type: 11, maxDurability: 131 };
  const cobble = { name: 'cobblestone', type: 12 };
  const shovel = { name: 'stone_shovel', type: 13, maxDurability: 131 };
  const soil = { name: 'soul_soil', digTime: (type: number | null) => (type === 13 ? 0.4 : 0.75) };
  const items: Array<{ name: string; type: number; maxDurability?: number }> = [sword, pick, cobble];
  const t = (i: { type: number } | null) => soil.digTime(i ? i.type : null);
  const bot = {
    entity: { position: new Vec3(0, 64, 0) },
    entities: {},
    inventory: { items: () => items },
    tool: { getDigTime: (_b: unknown, i: { type: number } | null) => t(i) },
    pathfinder: { bestHarvestTool: (_b: unknown): { name: string; type: number } | null => sword },
  };
  installToolEconomy(bot as never);
  assert.equal(bot.pathfinder.bestHarvestTool(soil as never), cobble);
  assert.ok(bot.tool.getDigTime(soil as never, sword) > bot.tool.getDigTime(soil as never, cobble));
  assert.ok(bot.tool.getDigTime(soil as never, pick) > bot.tool.getDigTime(soil as never, null));
  // A shovel speeds it up: the shovel.
  items.push(shovel);
  assert.equal(bot.pathfinder.bestHarvestTool(soil as never), shovel);
  // Cobwebs: the sword cuts them faster than a hand, so the sword.
  assert.equal(offToolPenalty(sword, 0.4, 20), 1);
  assert.equal(offToolPenalty(sword, 0.75, 0.75), 1.5);
  assert.equal(offToolPenalty(cobble, 0.75, 0.75), 1);
});

test("a warden's ground is kept away from even in full iron", () => {
  const armed = fakeBot(['iron_sword'], { 5: 'iron_helmet', 6: 'iron_chestplate', 7: 'iron_leggings', 8: 'iron_boots' });
  markDanger(armed, new Vec3(0, 60, 30), 'swarmed by 3 skeletons');
  const z = markAvoid(armed, new Vec3(200, -51, 0), 'a warden (the deep dark)');
  assert.equal(z.radius, 48);
  // Geared: the swarm no longer counts, the warden does.
  assert.deepEqual(zonesToAvoid(armed).map((x) => x.why), ['a warden (the deep dark)']);
  assert.equal(dangerStepCost(armed)({ position: new Vec3(0, 60, 30) }), 0);
  assert.equal(dangerStepCost(armed)({ position: new Vec3(230, -50, 10) }), 8);
  assert.match(describeDanger(armed) ?? '', /Places to keep away from: \(200, -51, 0\) within 48.*Nothing a player makes/);
  // Marking it again near by renews the same zone.
  assert.equal(markAvoid(armed, new Vec3(210, -50, 5), 'a warden (the deep dark)'), z);
  assert.equal(z.count, 2);
});

test('a warden anywhere in sensing range is a threat to run from, seen or not', () => {
  const me = new Vec3(0, -50, 0);
  const warden = { id: 7, name: 'warden', position: new Vec3(20, -50, 0), height: 2.9, metadata: [] };
  const bot = {
    entity: { position: me, height: 1.8 },
    entities: { 7: warden },
    world: { raycast: () => ({ position: new Vec3(5, -49, 0) }) },
    blockAt: () => ({ name: 'deepslate', boundingBox: 'block' }),
  } as never;
  const mcData = { entitiesByName: { warden: { type: 'hostile' } } } as never;
  const t = senseThreats(bot, mcData, new Map(), Date.now());
  assert.equal(t.length, 1);
  assert.equal(t[0]!.name, 'warden');
  assert.equal(t[0]!.kind, 'avoid');
  assert.equal(t[0]!.engage, true);
});

test('a piglin is a threat to a bot with no gold on, and left alone by one wearing gold', () => {
  const me = new Vec3(0, 40, 0);
  const piglin = { id: 9, name: 'piglin', position: new Vec3(5, 40, 0), height: 1.95, metadata: [] };
  const zpig = { id: 10, name: 'zombified_piglin', position: new Vec3(0, 40, 5), height: 1.95, metadata: [] };
  const slots: Array<{ name: string } | null> = Array(46).fill(null);
  const bot = {
    entity: { position: me, height: 1.8 },
    entities: { 9: piglin, 10: zpig },
    inventory: { items: () => [], slots },
    world: { raycast: () => null },
    blockAt: () => ({ name: 'netherrack', boundingBox: 'block' }),
    time: { isDay: true },
  } as never;
  const mcData = { entitiesByName: { piglin: { type: 'hostile' }, zombified_piglin: { type: 'hostile' } } } as never;
  const bare = senseThreats(bot, mcData, new Map(), Date.now());
  assert.deepEqual(bare.map((t) => t.name), ['piglin']);
  assert.equal(bare[0]!.kind, 'melee');
  assert.equal(bare[0]!.engage, true);
  slots[5] = { name: 'golden_helmet' };
  assert.deepEqual(senseThreats(bot, mcData, new Map(), Date.now()), []);
  // One that hit the bot is a threat all the same.
  assert.deepEqual(senseThreats(bot, mcData, new Map([[9, Date.now()]]), Date.now()).map((t) => t.name), ['piglin']);
});

test('a drowned with a trident is an archer: it hit the bot from 12 blocks and is engaged', () => {
  const me = new Vec3(0, 64, 0);
  const thrower = { id: 21, name: 'drowned', position: new Vec3(12, 62, 0), height: 1.95, metadata: [], heldItem: { name: 'trident' } };
  const bare = { id: 22, name: 'drowned', position: new Vec3(0, 62, 12), height: 1.95, metadata: [], heldItem: null };
  const bot = {
    entity: { position: me, height: 1.8 },
    entities: { 21: thrower, 22: bare },
    inventory: { items: () => [], slots: Array(46).fill(null) },
    world: { raycast: () => null },
    blockAt: () => ({ name: 'water', boundingBox: 'empty' }),
    time: { isDay: false },
  } as never;
  const mcData = { entitiesByName: { drowned: { type: 'hostile' } } } as never;
  const now = Date.now();
  const t = senseThreats(bot, mcData, new Map([[21, now], [22, now]]), now);
  const by = Object.fromEntries(t.map((x) => [x.entity.id, x]));
  assert.equal(by[21]!.kind, 'ranged');
  assert.equal(by[21]!.engage, true);
  // One with nothing in its hands that hit the bot 12 blocks off walks up: not engaged from there.
  assert.equal(by[22]!.kind, 'melee');
  assert.equal(by[22]!.engage, false);
});

test("sculk in range stops a dig and marks the deep dark to keep off", async () => {
  const { sculkNear } = await import('../../src/skills/progression.js');
  const bot = fakeBot(['iron_sword'], { 6: 'iron_chestplate', 7: 'iron_leggings' }) as unknown as Record<string, unknown>;
  let asked: number[] = [];
  bot.findBlock = ({ matching }: { matching: number[] }) => {
    asked = matching;
    return { position: new Vec3(10, -50, 4) };
  };
  const ctx = { bot, mcData: { blocksByName: { sculk_shrieker: { id: 5 }, sculk_sensor: { id: 6 } } } } as never;
  assert.deepEqual(sculkNear(ctx), new Vec3(10, -50, 4));
  assert.deepEqual(asked, [5, 6]);
  const z = zonesToAvoid(bot as never);
  assert.equal(z.length, 1);
  assert.equal(z[0]!.radius, 24);
  assert.match(z[0]!.why, /deep dark/);
  bot.findBlock = () => null;
  assert.equal(sculkNear(ctx), undefined);
});
