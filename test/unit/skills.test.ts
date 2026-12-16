import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import minecraftData from 'minecraft-data';
import { deepInRock, describeMissing, freshDirection, undergroundIn, underRock, type RecipeLike } from '../../src/skills/base.js';
import type { SkillContext } from '../../src/skills/types.js';

const require = createRequire(import.meta.url);
const VERSION = '26.1';
const mcData = minecraftData(VERSION);
const { Recipe } = require('prismarine-recipe')(VERSION);

function ctxWith(items: Record<string, number>): SkillContext {
  const list = Object.entries(items).map(([name, count]) => ({ type: mcData.itemsByName[name]!.id, name, count }));
  return { bot: { inventory: { items: () => list } }, mcData } as unknown as SkillContext;
}

function recipes(name: string): RecipeLike[] {
  return Recipe.find(mcData.itemsByName[name]!.id, null) as RecipeLike[];
}

test('missing stone for a stone pickaxe names every stone the recipe accepts', () => {
  const msg = describeMissing(ctxWith({ stick: 2 }), recipes('stone_pickaxe'), 1);
  assert.match(msg, /^3 more /);
  assert.match(msg, /cobblestone/);
  assert.match(msg, /cobbled_deepslate/);
  assert.doesNotMatch(msg, /stick/);
});

test('missing sticks are reported on their own, not merged with the stone', () => {
  const msg = describeMissing(ctxWith({ cobblestone: 3 }), recipes('stone_pickaxe'), 1);
  assert.equal(msg, '2 more stick (need 2, have 0)');
});

test('plank variants collapse to "planks (any type)"', () => {
  const msg = describeMissing(ctxWith({}), recipes('crafting_table'), 1);
  assert.equal(msg, '4 more planks (any type) (need 4, have 0)');
});

test('with wool and logs in hand, a bed is 3 planks short, not a dye and another bed', () => {
  const msg = describeMissing(ctxWith({ brown_wool: 3, oak_log: 2 }), recipes('brown_bed'), 1);
  assert.match(msg, /planks/);
  assert.doesNotMatch(msg, /dye/);
  // With no wood at all it is still the planks that are missing: dyeing needs a bed to begin with.
  assert.match(describeMissing(ctxWith({ white_wool: 3 }), recipes('white_bed'), 1), /^3 more planks/);
});

test('flowers and torches block placement; grass and air do not', async () => {
  const { isPlaceableAt } = await import('../../src/skills/helpers.js');
  const block = (name: string) => ({ name, boundingBox: mcData.blocksByName[name]!.boundingBox }) as never;
  for (const name of ['air', 'short_grass', 'tall_grass', 'snow', 'water']) assert.equal(isPlaceableAt(block(name)), true, name);
  for (const name of ['dandelion', 'poppy', 'oak_sapling', 'torch', 'stone', 'lava']) assert.equal(isPlaceableAt(block(name)), false, name);
  assert.equal(isPlaceableAt(null), false);
});

// A walk as the pathfinder runs it: setGoal starts it, and `drive` sends what the pathfinder would
// (plans on path_update, goal_reached). An empty path (boxed in) used to end goto as if arrived.
function walkingBot(at: [number, number, number], drive: (bot: NodeJS.EventEmitter) => void) {
  const { EventEmitter } = require('node:events') as typeof import('node:events');
  const { Vec3 } = require('vec3') as typeof import('vec3');
  const bot = new EventEmitter() as NodeJS.EventEmitter & Record<string, unknown>;
  Object.assign(bot, {
    entity: { position: new Vec3(...at), onGround: true },
    oxygenLevel: 20,
    blockAt: () => null,
    stopDigging: () => {},
    clearControlStates: () => {},
    pathfinder: { stop: () => {}, setGoal: (g: unknown) => g && drive(bot), isMining: () => false, isBuilding: () => false },
  });
  return { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 60_000, log: () => {} } as unknown as SkillContext;
}

test('gotoGoal fails when the pathfinder "arrives" without moving (empty path)', async () => {
  const { gotoGoal } = await import('../../src/skills/helpers.js');
  const { goals } = (await import('mineflayer-pathfinder')).default;
  const ctx = walkingBot([0, 64, 0], (bot) => bot.emit('path_update', { status: 'noPath', path: [] }));
  await assert.rejects(gotoGoal(ctx, new goals.GoalNear(0, 77, 0, 2)), /Found no way there/);
});

test('gotoGoal waits out a search cut short with no move found yet (recording 69)', async () => {
  const { gotoGoal } = await import('../../src/skills/helpers.js');
  const { goals } = (await import('mineflayer-pathfinder')).default;
  // The first tick's search ran out of time with no move found: the pathfinder goes on with it.
  const partialThenThere = walkingBot([0, 64, 0], (bot) => {
    bot.emit('path_update', { status: 'partial', path: [] });
    setTimeout(() => bot.emit('goal_reached'), 300);
  });
  await gotoGoal(partialThenThere, new goals.GoalNear(0, 77, 0, 2));
  // And when the search runs out of time altogether, there is no way.
  const partialThenNothing = walkingBot([0, 64, 0], (bot) => {
    bot.emit('path_update', { status: 'partial', path: [] });
    setTimeout(() => bot.emit('path_update', { status: 'timeout', path: [] }), 300);
  });
  await assert.rejects(gotoGoal(partialThenNothing, new goals.GoalNear(0, 77, 0, 2)), /Found no way there/);
});

test('gotoGoal succeeds on goal_reached, or when already at the goal', async () => {
  const { gotoGoal } = await import('../../src/skills/helpers.js');
  const { goals } = (await import('mineflayer-pathfinder')).default;
  const reached = walkingBot([0, 64, 0], (bot) => bot.emit('goal_reached'));
  await gotoGoal(reached, new goals.GoalNear(0, 77, 0, 2));
  const there = walkingBot([0.5, 64, 0.5], (bot) => bot.emit('path_update', { status: 'success', path: [] }));
  await gotoGoal(there, new goals.GoalNear(1, 64, 0, 2));
});

test('gotoGoal: "reached" mid-jump out of a hole, back down in it: walks again (bridge-up)', async () => {
  const { gotoGoal, atGoal } = await import('../../src/skills/helpers.js');
  const { goals } = (await import('mineflayer-pathfinder')).default;
  const { Vec3 } = require('vec3') as typeof import('vec3');
  let walks = 0;
  const ctx = walkingBot([0.5, 64, 0.5], (b) => {
    const e = (b as unknown as { entity: { position: InstanceType<typeof Vec3>; onGround: boolean } }).entity;
    walks++;
    if (walks === 1) {
      // Up out of the hole: the feet's block is the goal's, in the air.
      e.position = new Vec3(0.5, 65.3, 0.5);
      e.onGround = false;
      b.emit('goal_reached');
      // The keys let go, it drops back in.
      setTimeout(() => ((e.position = new Vec3(0.5, 64, 0.5)), (e.onGround = true)), 200);
    } else {
      e.position = new Vec3(0.5, 65, 0.5);
      e.onGround = true;
      b.emit('goal_reached');
    }
  });
  const goal = new goals.GoalBlock(0, 65, 0);
  // In the hole, a block under the goal, is not at it.
  assert.equal(atGoal(ctx.bot, goal), false);
  await gotoGoal(ctx, goal);
  assert.equal(walks, 2);
  assert.equal(ctx.bot.entity.position.y, 65);
});

test('grounded: the cell the bot is in mid-jump is not the end, the deck beside it is (bridge-up)', async () => {
  const { grounded } = await import('../../src/skills/helpers.js');
  const { goals } = (await import('mineflayer-pathfinder')).default;
  const { Vec3 } = require('vec3') as typeof import('vec3');
  const entity = { position: new Vec3(0.5, 65.3, 0.5), onGround: false };
  const bot = { entity, blockAt: () => null } as unknown as SkillContext['bot'];
  const goal = grounded(bot, new goals.GoalNear(0, 65, 0, 2)) as unknown as { isEnd: (p: InstanceType<typeof Vec3>) => boolean };
  assert.equal(goal.isEnd(new Vec3(0, 65, 0)), false, 'over the hole, in the air');
  assert.equal(goal.isEnd(new Vec3(1, 65, 0)), true, 'on the deck beside it');
  assert.equal(goal.isEnd(new Vec3(5, 65, 0)), false, 'out of range');
  entity.onGround = true;
  assert.equal(goal.isEnd(new Vec3(0, 65, 0)), true, 'standing there');
});

test('grounded: a cell the bot is dropping into, with a block under it, is the end (side run 13)', async () => {
  const { grounded } = await import('../../src/skills/helpers.js');
  const { goals } = (await import('mineflayer-pathfinder')).default;
  const { Vec3 } = require('vec3') as typeof import('vec3');
  // The bot dug the dirt from under its feet at y 63 and is dropping into the hole; stone at y 62.
  const entity = { position: new Vec3(0.5, 63.92, 0.5), onGround: false, velocity: new Vec3(0, -0.08, 0) };
  const solid = (p: InstanceType<typeof Vec3>) => (p.y <= 62 ? { boundingBox: 'block' } : { boundingBox: 'empty' });
  const bot = { entity, blockAt: solid } as unknown as SkillContext['bot'];
  const goal = grounded(bot, new goals.GoalNear(1, 63, 0, 1)) as unknown as { isEnd: (p: InstanceType<typeof Vec3>) => boolean };
  assert.equal(goal.isEnd(new Vec3(0, 63, 0)), true, 'dropping onto the stone');
  entity.velocity = new Vec3(0, 0.3, 0);
  assert.equal(goal.isEnd(new Vec3(0, 63, 0)), false, 'on the way up (a jump)');
  entity.velocity = new Vec3(0, -0.08, 0);
  entity.position = new Vec3(0.5, 64.5, 0.5);
  const air = () => ({ boundingBox: 'empty' });
  const over = grounded({ entity, blockAt: air } as unknown as SkillContext['bot'], new goals.GoalNear(1, 64, 0, 1)) as unknown as { isEnd: (p: InstanceType<typeof Vec3>) => boolean };
  assert.equal(over.isEnd(new Vec3(0, 64, 0)), false, 'over a hole: still falling through');
});

test('gotoGoal gives up on one block put down or dug far past its time (recording 65)', async () => {
  const { gotoGoal } = await import('../../src/skills/helpers.js');
  const { goals } = (await import('mineflayer-pathfinder')).default;
  const { Vec3 } = require('vec3') as typeof import('vec3');
  // Recording 65: 24 s at a time "placing" on a pillar it could not jump up.
  const placing = walkingBot([0, 64, 0], () => {});
  const pf = (placing.bot as unknown as { pathfinder: Record<string, unknown> }).pathfinder;
  pf.isBuilding = () => true;
  let t0 = Date.now();
  await assert.rejects(gotoGoal(placing, new goals.GoalNear(20, 64, 0, 1)), /Stuck: placing/);
  const tookPlacing = Date.now() - t0;
  assert.ok(tookPlacing >= 7500 && tookPlacing < 12_000, `placing gave up after ${tookPlacing} ms`);
  // And 24 s "digging" a cobbled deepslate block a diamond pickaxe breaks in half a second.
  const digging = walkingBot([0, 64, 0], () => {});
  const block = { name: 'cobbled_deepslate', position: new Vec3(0, 65, 1) };
  Object.assign(digging.bot as object, { targetDigBlock: block, digTime: () => 450 });
  const pf2 = (digging.bot as unknown as { pathfinder: Record<string, unknown> }).pathfinder;
  pf2.isMining = () => true;
  t0 = Date.now();
  await assert.rejects(gotoGoal(digging, new goals.GoalNear(20, 64, 0, 1)), /Stuck: digging cobbled_deepslate/);
  const tookDigging = Date.now() - t0;
  assert.ok(tookDigging >= 5500 && tookDigging < 10_000, `digging gave up after ${tookDigging} ms`);
});

test('perched: on the lowest block of a pillar over open air, not with a floor or more pillar near below (recording 69)', async () => {
  const { perched } = await import('../../src/skills/helpers.js');
  const { Vec3 } = require('vec3') as typeof import('vec3');
  const at = (solid: (x: number, y: number, z: number) => boolean) =>
    ({
      entity: { onGround: true, position: new Vec3(0.5, 94, 0.5) },
      blockAt: (p: { x: number; y: number; z: number }) =>
        solid(p.x, p.y, p.z) ? { name: 'cobbled_deepslate', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' },
    }) as never;
  // Recording 69: the pillar's lowest block at y 93, air under it and round it down to the bricks at 83.
  const pillar = (x: number, y: number, z: number) => (x === 0 && z === 0 && y === 93) || y <= 83;
  assert.equal(perched(at(pillar)), true);
  // A stair rail 3 blocks down beside it: a step down the pathfinder takes.
  assert.equal(perched(at((x, y, z) => pillar(x, y, z) || (x === -1 && z === 0 && y === 90))), false);
  // More pillar under it: dug down, no drop.
  assert.equal(perched(at((x, y, z) => pillar(x, y, z) || (x === 0 && z === 0 && y >= 88))), false);
});

test('waterAbove sees through a wreck deck and the air pocket under it', async () => {
  const { waterAbove } = await import('../../src/skills/base.js');
  const { Vec3 } = require('vec3') as typeof import('vec3');
  // A log at y 54 in a wreck: air pocket at 55, deck at 56, sea from 57 to 62, air from 63.
  const column = (y: number) => (y === 55 ? 'air' : y === 56 ? 'spruce_planks' : y >= 57 && y <= 62 ? 'water' : y >= 63 ? 'air' : 'spruce_log');
  const ctx = { bot: { blockAt: (p: { y: number }) => ({ name: column(p.y) }) } } as unknown as SkillContext;
  assert.equal(waterAbove(ctx, new Vec3(0, 54, 0)), 8);
  // A tree trunk on land: no water over it.
  const land = { bot: { blockAt: (p: { y: number }) => ({ name: p.y < 70 ? 'oak_log' : 'air' }) } } as unknown as SkillContext;
  assert.equal(waterAbove(land, new Vec3(0, 64, 0)), 0);
  // Iron 20 blocks under the bed of a lake 10 deep: deep, though the water is out of a 16-block look.
  const lake = { bot: { blockAt: (p: { y: number }) => ({ name: p.y >= 53 && p.y <= 62 ? 'water' : p.y >= 63 ? 'air' : 'stone' }) } } as unknown as SkillContext;
  assert.equal(waterAbove(lake, new Vec3(0, 33, 0)), 10);
  // A stream 2 deep, 25 blocks up: no dive.
  const stream = { bot: { blockAt: (p: { y: number }) => ({ name: p.y >= 61 && p.y <= 62 ? 'water' : p.y >= 63 ? 'air' : 'stone' }) } } as unknown as SkillContext;
  assert.equal(waterAbove(stream, new Vec3(0, 36, 0)), 2);
});

test('ores and obsidian dig at pickaxe speed once the 26.1 tool data is fixed', async () => {
  const { fixToolData } = await import('../../src/bot/createBot.js');
  const Block = require('prismarine-block')(VERSION);
  fixToolData(mcData);
  const dig = (block: string, tool: string) =>
    Block.fromStateId(mcData.blocksByName[block]!.defaultState, 0).digTime(mcData.itemsByName[tool]!.id, false, false, false, [], {});
  assert.ok(dig('obsidian', 'diamond_pickaxe') < 10_000, 'obsidian with a diamond pickaxe');
  assert.ok(dig('iron_ore', 'stone_pickaxe') < 1500, 'iron ore with a stone pickaxe');
  assert.ok(dig('obsidian', 'iron_pickaxe') > 30_000, 'obsidian is still slow without diamond');
});

test('exploring heads for new ground and keeps its heading unless it got stuck', () => {
  const still = () => 0;
  // Came up from the south: everything behind it has been seen.
  const trail = [0, 8, 16, 24, 32, 40].map((z) => ({ x: 0, z }));
  assert.match(freshDirection(trail, { x: 0, z: 0 }, 40, undefined, false, still), /^north/);
  // No trail: carries on the way it was going.
  assert.equal(freshDirection([], { x: 0, z: 0 }, 40, 'east', false, still), 'east');
  // ... but not into the wall it just got stuck on.
  assert.notEqual(freshDirection([], { x: 0, z: 0 }, 40, 'east', true, still), 'east');
  // On a coast with the sea to the north: not out over the water, even with the trail behind it.
  const sea = (dx: number, dz: number) => (dz < 0 ? 1 : 0);
  assert.doesNotMatch(freshDirection(trail, { x: 0, z: 0 }, 40, 'north', false, still, sea), /^north/);
  // Out at sea, having swum north from the shore (explore passes no trail at sea, and weighs water
  // fourfold): back towards the shore, not on out because that is new ground.
  const out = (dx: number, dz: number) => 4 * (dz > 0 ? 0.6 : 1);
  assert.match(freshDirection([], { x: 0, z: -48 }, 48, 'north', false, () => 0.5, out), /^south/);
  // With the trail counted, as before, it swam on out.
  assert.doesNotMatch(freshDirection(trail, { x: 0, z: -48 }, 48, 'north', false, () => 0.5, (dx, dz) => (dz > 0 ? 0.6 : 1)), /^south/);
});

test('fuel: the cheapest kind with enough in one stack for the batch', async () => {
  const { pickFuel } = await import('../../src/skills/base.js');
  const ctxWith = (items: Array<[string, number]>) =>
    ({ bot: { inventory: { slots: [], items: () => items.map(([name, count], i) => ({ name, count, type: i })) } } }) as unknown as SkillContext;
  // One plank cooks 1.5 items: enough for one, not for two (logs then).
  assert.equal(pickFuel(ctxWith([['oak_planks', 1], ['oak_log', 3]]), 1)?.name, 'oak_planks');
  assert.equal(pickFuel(ctxWith([['oak_planks', 1], ['oak_log', 3]]), 2)?.name, 'oak_log');
  // Coal first when it covers; a lava bucket only with 10 obsidian, and last.
  assert.equal(pickFuel(ctxWith([['oak_log', 3], ['coal', 1]]), 4)?.name, 'coal');
  assert.equal(pickFuel(ctxWith([['lava_bucket', 1]]), 2), undefined);
  assert.equal(pickFuel(ctxWith([['lava_bucket', 1], ['obsidian', 10], ['oak_log', 3]]), 2)?.name, 'oak_log');
  assert.equal(pickFuel(ctxWith([['lava_bucket', 1], ['obsidian', 10], ['oak_log', 3]]), 8)?.name, 'lava_bucket');
  // Nothing covers it all: still the cheapest kind, topped up as it burns.
  assert.equal(pickFuel(ctxWith([['oak_planks', 2], ['oak_log', 1]]), 8)?.name, 'oak_planks');
  // The only crafting table is kept (sticks burn first, past the two sticks' makings kept back); a second one may go.
  assert.equal(pickFuel(ctxWith([['crafting_table', 1], ['stick', 5]]), 1)?.name, 'stick');
  assert.equal(pickFuel(ctxWith([['crafting_table', 1], ['stick', 4]]), 1), undefined);
  assert.equal(pickFuel(ctxWith([['crafting_table', 1]]), 1), undefined);
  assert.equal(pickFuel(ctxWith([['crafting_table', 2]]), 1)?.name, 'crafting_table');
  // Blaze rods make the eyes of ender: never burnt on 'auto', even where nothing else covers the batch.
  assert.equal(pickFuel(ctxWith([['blaze_rod', 2], ['oak_planks', 4]]), 4)?.name, 'oak_planks');
  assert.equal(pickFuel(ctxWith([['blaze_rod', 2]]), 1), undefined);
});

test('fuel: two planks of wood kept back for sticks', async () => {
  const { pickFuel, burnableCount } = await import('../../src/skills/base.js');
  const items = (list: Array<[string, number]>) => list.map(([name, count]) => ({ name, count }));
  // The last two planks stay, whatever else there is to burn but wood.
  let inv = items([['oak_planks', 3]]);
  assert.equal(burnableCount(inv[0]!, inv), 1);
  inv = items([['oak_planks', 2], ['coal', 1]]);
  assert.equal(burnableCount(inv[0]!, inv), 0);
  assert.equal(burnableCount(inv[1]!, inv), 1);
  // A log carried keeps them: the planks may all go then.
  inv = items([['oak_planks', 3], ['oak_log', 1]]);
  assert.equal(burnableCount(inv[0]!, inv), 3);
  assert.equal(burnableCount(inv[1]!, inv), 1);
  // Sticks count, two to a plank.
  inv = items([['birch_planks', 2], ['stick', 4]]);
  assert.equal(burnableCount(inv[0]!, inv), 2);
  // Nothing but the reserve: no fuel (the bot goes for coal or logs, and still has its sticks).
  const ctxWith = (list: Array<[string, number]>) =>
    ({ bot: { inventory: { slots: [], items: () => list.map(([name, count], i) => ({ name, count, type: i })) } } }) as unknown as SkillContext;
  assert.equal(pickFuel(ctxWith([['spruce_planks', 2]]), 1), undefined);
  assert.equal(pickFuel(ctxWith([['spruce_planks', 2], ['coal', 1]]), 1)?.name, 'coal');
});

test('fuel: logs cut into planks first, only as many as the batch needs', async () => {
  const { logsForFuel } = await import('../../src/skills/base.js');
  // Two mutton, two logs and nothing else: one log makes 4 planks, enough for 6.
  assert.equal(logsForFuel([{ name: 'oak_log', count: 2 }], 2), 1);
  // Eight raw iron: two logs (12 items' worth).
  assert.equal(logsForFuel([{ name: 'spruce_log', count: 5 }], 8), 2);
  // Coal or planks that cover it: none cut.
  assert.equal(logsForFuel([{ name: 'oak_log', count: 2 }, { name: 'coal', count: 1 }], 8), 0);
  assert.equal(logsForFuel([{ name: 'oak_log', count: 2 }, { name: 'oak_planks', count: 2 }], 3), 0);
  // Planks a little short: the rest from one log.
  assert.equal(logsForFuel([{ name: 'oak_log', count: 2 }, { name: 'oak_planks', count: 1 }], 3), 1);
  // No logs: nothing to cut.
  assert.equal(logsForFuel([{ name: 'stick', count: 4 }], 2), 0);
});

test('smelting: a big batch shared among furnaces, as the spare furnaces and the fuel allow', async () => {
  const { furnaceShares } = await import('../../src/skills/base.js');
  // Recording 59's 11 raw iron with 5 coal and furnaces to spare: three furnaces, the largest share first.
  assert.deepEqual(furnaceShares(11, 2, 8, 5), [4, 4, 3]);
  // Only 2 coal: three shares would need 3, so two furnaces (6 and 5, a coal each).
  assert.deepEqual(furnaceShares(11, 2, 8, 2), [6, 5]);
  // One coal: one furnace.
  assert.deepEqual(furnaceShares(11, 2, 8, 1), [11]);
  // One spare furnace: two.
  assert.deepEqual(furnaceShares(11, 1, 8, 5), [6, 5]);
  // None to spare, or a small batch: one.
  assert.deepEqual(furnaceShares(11, 0, 8, 5), [11]);
  assert.deepEqual(furnaceShares(4, 2, 8, 5), [4]);
  // Five to eight: two.
  assert.deepEqual(furnaceShares(5, 2, 8, 5), [3, 2]);
  assert.deepEqual(furnaceShares(8, 2, 8, 5), [4, 4]);
  // Planks (1.5 each): 4, 4 and 3 take 3, 3 and 2, the same 8 as one furnace for 11.
  assert.deepEqual(furnaceShares(11, 2, 1.5, 8), [4, 4, 3]);
  assert.deepEqual(furnaceShares(11, 2, 1.5, 7), [11]);
  // Nothing that burns: one (the furnace itself says what it lacks).
  assert.deepEqual(furnaceShares(11, 2, 0, 5), [11]);
});

test('drowned at the bottom of a lake: the drops are fetched from the surface above', async () => {
  const { waterSurfaceAbove } = await import('../../src/bot/deathSpot.js');
  const { Vec3 } = require('vec3') as typeof import('vec3');
  const lake = { blockAt: (p: { y: number }) => ({ name: p.y >= 53 && p.y <= 62 ? 'water' : p.y >= 63 ? 'air' : 'stone' }) } as never;
  assert.equal(waterSurfaceAbove(lake, new Vec3(4.5, 56, 2.5))?.toString(), new Vec3(4, 62, 2).toString());
  // On dry ground: none.
  assert.equal(waterSurfaceAbove(lake, new Vec3(4.5, 64, 2.5)), undefined);
});

test('drowned in a flooded cave: water up to a roof of rock is not worth going back into', async () => {
  const { underRock, waterSurfaceAbove } = await import('../../src/bot/deathSpot.js');
  const { Vec3 } = require('vec3') as typeof import('vec3');
  const block = (name: string) => ({ name, boundingBox: name === 'water' || name === 'air' ? 'empty' : 'block' });
  const cave = { blockAt: (p: { y: number }) => block(p.y >= 40 && p.y <= 47 ? 'water' : 'stone') } as never;
  const top = waterSurfaceAbove(cave, new Vec3(4.5, 44, 2.5))!;
  assert.equal(top.y, 47);
  assert.equal(underRock(cave, top), true);
  const lake = { blockAt: (p: { y: number }) => block(p.y >= 53 && p.y <= 62 ? 'water' : p.y >= 63 ? 'air' : 'stone') } as never;
  assert.equal(underRock(lake, waterSurfaceAbove(lake, new Vec3(4.5, 56, 2.5))!), false);
});

test('undergroundIn: under rock in the overworld, not on the surface, in a ravine or in the Nether', async () => {
  const { Vec3 } = await import('vec3');
  const at = (y: number, skyLight: number, dimension = 'overworld') =>
    ({ game: { dimension }, entity: { position: new Vec3(0.5, y, 0.5) }, blockAt: () => ({ skyLight }) }) as never;
  assert.equal(undergroundIn(at(42, 0)), true, 'a mine at y 42');
  assert.equal(undergroundIn(at(42, 15)), false, 'open to the sky (a ravine)');
  assert.equal(undergroundIn(at(70, 0)), false, 'above y 56 (under trees or a roof)');
  assert.equal(undergroundIn(at(42, 0, 'the_nether')), false);
});

test('deepInRock: a dark cave under a mountain above y 56, not under a roof, trees or the sky', async () => {
  const { Vec3 } = await import('vec3');
  // Rock from `from` up to `to` over a bot standing at y 58, sky light `light` where it stands.
  const at = (from: number, to: number, light: number, name = 'stone', dimension = 'overworld') =>
    ({
      game: { dimension },
      entity: { position: new Vec3(0.5, 58, 0.5) },
      blockAt: (p: { y: number }) =>
        p.y >= from && p.y <= to ? { name, boundingBox: 'block', skyLight: 0 } : { name: 'air', boundingBox: 'empty', skyLight: p.y === 59 ? light : 15 },
    }) as never;
  assert.equal(deepInRock(at(60, 100, 0)), true, 'recording 83: y 58, 40 blocks of rock over it');
  assert.equal(undergroundIn(at(60, 100, 0)), false, 'which undergroundIn leaves out');
  assert.equal(deepInRock(at(60, 62, 0)), false, 'a roof 3 thick');
  assert.equal(deepInRock(at(60, 100, 0, 'oak_leaves')), false, 'under trees');
  assert.equal(deepInRock(at(60, 100, 12)), false, 'in sky light (an overhang)');
  assert.equal(deepInRock(at(60, 100, 0, 'stone', 'the_nether')), false, 'in the Nether');
});

test('the bot does not dig out the block under its feet over a long drop', async () => {
  const { Vec3 } = await import('vec3');
  const { dropIfDug } = await import('../../src/bot/digGuard.js');
  const solid = { name: 'stone', boundingBox: 'block' };
  const air = { name: 'air', boundingBox: 'empty' };
  const world = (blocks: Record<string, { name: string; boundingBox: string }>) => (p: InstanceType<typeof Vec3>) =>
    blocks[`${p.x},${p.y},${p.z}`] ?? (p.y < -100 ? null : air);
  // Standing on an ore in the middle of a cave with the floor 24 below.
  const cave = world({ '10,33,10': { name: 'iron_ore', boundingBox: 'block' }, '10,9,10': solid });
  assert.equal(dropIfDug(cave, new Vec3(10.5, 34, 10.5), new Vec3(10, 33, 10)), 24);
  // The block next to it: not the one it stands on.
  assert.equal(dropIfDug(cave, new Vec3(10.5, 34, 10.5), new Vec3(11, 33, 10)), 0);
  // A block at head height.
  assert.equal(dropIfDug(cave, new Vec3(10.5, 34, 10.5), new Vec3(10, 34, 10)), 0);
  // Straddling two blocks: the other one still holds it up.
  const ledge = world({ '10,33,10': solid, '11,33,10': solid, '10,9,10': solid });
  assert.equal(dropIfDug(ledge, new Vec3(10.95, 34, 10.5), new Vec3(10, 33, 10)), 0);
  // A short drop of 2 is fine to take.
  const step = world({ '10,33,10': solid, '10,31,10': solid });
  assert.equal(dropIfDug(step, new Vec3(10.5, 34, 10.5), new Vec3(10, 33, 10)), 2);
  // Water below breaks the fall; lava doesn't.
  const pool = world({ '10,33,10': solid, '10,20,10': { name: 'water', boundingBox: 'empty' } });
  assert.equal(dropIfDug(pool, new Vec3(10.5, 34, 10.5), new Vec3(10, 33, 10)), 0);
  const lava = world({ '10,33,10': solid, '10,31,10': { name: 'lava', boundingBox: 'empty' } });
  assert.equal(dropIfDug(lava, new Vec3(10.5, 34, 10.5), new Vec3(10, 33, 10)), 99);
});

test('mining goal: a tunnel beside an ore shut in rock is the end, not only a spot that sees it now', async () => {
  const { GoalMineAt } = await import('../../src/skills/base.js');
  const { Vec3 } = await import('vec3');
  const ore = new Vec3(10, 64, 10);
  // All rock: no ray from any cell reaches the ore yet.
  const rock = new GoalMineAt(ore, { raycast: () => null } as never);
  const at = (x: number, y: number, z: number) => rock.isEnd(new Vec3(x, y, z) as never);
  assert.equal(at(9, 64, 10), true, 'beside it at the feet');
  assert.equal(at(10, 64, 11), true, 'beside it at the feet, the other way');
  assert.equal(at(9, 63, 10), true, 'beside it at the head');
  assert.equal(at(10, 62, 10), true, 'under it');
  assert.equal(at(8, 64, 10), false, 'two blocks off');
  assert.equal(at(9, 64, 11), false, 'corner to corner');
  assert.equal(at(9, 65, 10), false, 'beside it, a block up');
  // In sight from further off, as GoalLookAtBlock.
  const seen = new GoalMineAt(ore, { raycast: () => ({ position: ore }) } as never);
  assert.equal(seen.isEnd(new Vec3(7, 64, 10) as never), true);
});

test('vein: past the count, only ore touching one just mined and close to the bot', async () => {
  const { veinNext } = await import('../../src/skills/base.js');
  const { Vec3 } = await import('vec3');
  const mined = [new Vec3(10, 42, 10)];
  const found = [
    new Vec3(10, 41, 10), // under it
    new Vec3(11, 42, 11), // edge to edge
    new Vec3(11, 43, 11), // corner to corner
    new Vec3(12, 42, 10), // two blocks off: another vein
    new Vec3(30, 42, 10), // far
  ];
  const at = new Vec3(9.5, 42, 10.5);
  assert.deepEqual(veinNext(found, mined, at).map(String), ['(10, 41, 10)', '(11, 42, 11)', '(11, 43, 11)']);
  // Touching, but more than 5 blocks from where the bot stands now.
  assert.deepEqual(veinNext([new Vec3(10, 41, 10)], mined, new Vec3(17, 42, 10)), []);
  assert.deepEqual(veinNext(found, [], at), []);
});

test('the crafting table comes along down a mine or in the Nether, wood or no wood', async () => {
  const { tableComesAlong } = await import('../../src/skills/base.js');
  const { Vec3 } = await import('vec3');
  const bot = (y: number, items: Array<[string, number]>, dimension = 'overworld') => ({
    game: { dimension },
    entity: { position: new Vec3(0, y, 0) },
    inventory: { items: () => items.map(([name, count]) => ({ name, count })), slots: [] },
  });
  // On the surface with wood to spare: left where it stands, as before.
  assert.equal(tableComesAlong(bot(70, [['oak_log', 4]]) as never), false);
  assert.equal(tableComesAlong(bot(70, [['oak_planks', 4]]) as never), true, 'short of wood');
  assert.equal(tableComesAlong(bot(70, [['oak_log', 8], ['iron_axe', 1]]) as never), true, 'an axe takes it up in a moment');
  // Recording 42: by the lava at y -50 with wood to spare, it left the table and later had none.
  assert.equal(tableComesAlong(bot(-50, [['oak_log', 4]]) as never), true);
  assert.equal(tableComesAlong(bot(70, [['oak_log', 4]], 'minecraft:the_nether') as never), true);
});

test('under rock: a trunk and leaves overhead are not rock (recording 47)', async () => {
  const { Vec3 } = await import('vec3');
  // The bot at y 63 by the trunk it cut: logs 66 to 67, leaves 68 to 70; or the same height of stone.
  const botWith = (top: (y: number) => string) =>
    ({
      entity: { position: new Vec3(0.5, 63, 0.5) },
      blockAt: (p: InstanceType<typeof Vec3>) => {
        const name = p.y < 63 ? 'dirt' : top(p.y);
        return { name, boundingBox: name === 'air' ? 'empty' : 'block', position: p };
      },
    }) as never;
  const tree = botWith((y) => (y >= 66 && y <= 67 ? 'oak_log' : y >= 68 && y <= 70 ? 'oak_leaves' : 'air'));
  const rock = botWith((y) => (y >= 66 && y <= 70 ? 'stone' : 'air'));
  const both = botWith((y) => (y >= 66 && y <= 67 ? 'oak_log' : y >= 68 && y <= 72 ? 'stone' : 'air'));
  assert.equal(underRock(tree), false, 'a tree');
  assert.equal(underRock(rock), true, 'rock');
  assert.equal(underRock(both), true, 'a tree under an overhang of rock');
});
