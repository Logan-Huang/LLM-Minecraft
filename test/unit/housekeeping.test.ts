import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Bot } from 'mineflayer';
import { armourUpgrades, dropJunk, edgeRun, junk, lavaToToss, nearPile, notePile, pileStepCost, tossLanding, tossPitch } from '../../src/bot/housekeeping.js';
import { Vec3 } from 'vec3';
import { saplingFor } from '../../src/skills/base.js';

/** A bot with these inventory stacks, wearing `worn` (armour slot number → item name). */
function botWith(stacks: Array<[string, number]>, worn: Record<number, string> = {}): Bot {
  const items = stacks.map(([name, count], i) => ({ name, count, type: 1000 + i }));
  const slots: Array<{ name: string } | null> = new Array(46).fill(null);
  for (const [slot, name] of Object.entries(worn)) slots[Number(slot)] = { name };
  return { inventory: { items: () => items, slots } } as unknown as Bot;
}

test('armour: a better piece in the bag is an upgrade, a worse one is not', () => {
  const bot = botWith(
    [
      ['iron_helmet', 1],
      ['iron_chestplate', 1],
      ['leather_boots', 1],
    ],
    { 5: 'leather_helmet', 6: 'diamond_chestplate' },
  );
  const ups = armourUpgrades(bot).map((u) => `${u.item.name}->${u.dest}`);
  assert.deepEqual(ups.sort(), ['iron_helmet->head', 'leather_boots->feet']);
});

test('armour: a golden helmet worn for the piglins stays on for an iron one, and goes on over nothing', () => {
  const kept = botWith([['iron_helmet', 1]], { 5: 'golden_helmet', 6: 'iron_chestplate' });
  assert.deepEqual(armourUpgrades(kept).map((u) => u.item.name), []);
  const bare = botWith([['golden_helmet', 1]], { 6: 'iron_chestplate' });
  assert.deepEqual(armourUpgrades(bare).map((u) => `${u.item.name}->${u.dest}`), ['golden_helmet->head']);
  const better = botWith([['diamond_helmet', 1]], { 5: 'golden_helmet' });
  assert.deepEqual(armourUpgrades(better).map((u) => u.item.name), ['diamond_helmet']);
});

test('junk: keeps useful amounts and drops the rest, never valuables', () => {
  const bot = botWith([
    ['dirt', 40],
    ['andesite', 5],
    ['poisonous_potato', 3],
    ['oak_sapling', 10],
    ['diamond', 20],
    ['cobblestone', 64],
  ]);
  const out = Object.fromEntries(junk(bot).map((j) => [j.name, j.count]));
  assert.deepEqual(out, { dirt: 8, andesite: 5, poisonous_potato: 3, oak_sapling: 6 });
});

test('junk, tight: a bag full of what is kept gives up a stack of the bulk, never tools or food (recording 46)', () => {
  // Recording 46's bag at the gravel, no slot free: all of it within what is kept but a little.
  const bag: Array<[string, number]> = [
    ['cobblestone', 64], ['cobblestone', 64], ['cobblestone', 48], ['cobbled_deepslate', 63], ['gravel', 18], ['coal', 10],
    ['dirt', 9], ['flint', 9], ['arrow', 8], ['torch', 6], ['raw_copper', 5], ['cooked_mutton', 5], ['rotten_flesh', 4],
    ['diamond', 3], ['raw_gold', 3], ['cooked_chicken', 2], ['bone', 2], ['oak_log', 2], ['stone_sword', 1], ['iron_sword', 1],
    ['stone_pickaxe', 1], ['iron_pickaxe', 1], ['diamond_pickaxe', 1], ['white_bed', 1],
  ];
  const usual = Object.fromEntries(junk(botWith(bag)).map((j) => [j.name, j.count]));
  assert.deepEqual(usual, { cobblestone: 48, gravel: 2, flint: 1 });
  const tight = Object.fromEntries(junk(botWith(bag), true).map((j) => [j.name, j.count]));
  assert.deepEqual(tight, { cobblestone: 128, cobbled_deepslate: 31, gravel: 10, dirt: 9, raw_copper: 5, bone: 2, flint: 1, stone_sword: 1 });
});

test('junk: what a fortress and a mine leave in the bag, with nothing the agent makes using it (recording 69)', () => {
  // Recording 69's bag back at the surface after the Nether, no slot free, as 30 animals were killed for no meat.
  const bag: Array<[string, number]> = [
    ['nether_brick_fence', 15], ['redstone', 13], ['torch', 8], ['arrow', 7], ['gold_nugget', 7], ['lapis_lazuli', 7], ['black_wool', 7], ['cobblestone', 7],
    ['coal', 5], ['rotten_flesh', 5], ['warped_stem', 4], ['gravel', 4], ['bone', 4], ['stick', 4], ['cooked_mutton', 3], ['raw_copper', 3], ['raw_iron', 3],
    ['blaze_rod', 3], ['diamond', 2], ['stone_pickaxe', 1], ['stone_pickaxe', 1], ['furnace', 2], ['cobbled_deepslate', 2], ['bucket', 1], ['crafting_table', 1],
    ['spruce_sapling', 1], ['warped_planks', 1], ['bow', 1], ['carrot', 1], ['water_bucket', 1], ['flint_and_steel', 1], ['white_bed', 1], ['stone_shovel', 1],
    ['iron_sword', 1], ['stone_axe', 1], ['stone_sword', 1],
  ];
  const usual = Object.fromEntries(junk(botWith(bag)).map((j) => [j.name, j.count]));
  assert.deepEqual(usual, { nether_brick_fence: 15, redstone: 13, lapis_lazuli: 7 });
  const tight = Object.fromEntries(junk(botWith(bag), true).map((j) => [j.name, j.count]));
  // No golden helmet in this bag: the nuggets are kept toward one (see the test below).
  assert.deepEqual(tight, { nether_brick_fence: 15, redstone: 13, lapis_lazuli: 7, black_wool: 7, bone: 4, raw_copper: 3, rotten_flesh: 1, stone_sword: 1 });
  const helmeted = Object.fromEntries(junk(botWith(bag, { 5: 'golden_helmet' }), true).map((j) => [j.name, j.count]));
  assert.equal(helmeted.gold_nugget, 7, 'a golden helmet worn: the nuggets are junk when the bag is tight');
});

test('junk: gold nuggets kept toward a golden helmet while none is had, up to 45 (recording 88)', () => {
  // Recording 88's bot picked up 23 nuggets from the Nether's gold ore and went back in with no helmet.
  const tight = (stacks: Array<[string, number]>, worn: Record<number, string> = {}) =>
    Object.fromEntries(junk(botWith(stacks, worn), true).map((j) => [j.name, j.count]));
  assert.equal(tight([['gold_nugget', 23]]).gold_nugget, undefined, 'none junk with no helmet');
  assert.equal(tight([['gold_nugget', 50]]).gold_nugget, 5, 'over 45: the rest is junk');
  assert.equal(tight([['gold_nugget', 23], ['golden_helmet', 1]]).gold_nugget, 23, 'a helmet carried');
  assert.equal(tight([['gold_nugget', 23]], { 5: 'golden_helmet' }).gold_nugget, 23, 'a helmet worn');
  assert.equal(Object.fromEntries(junk(botWith([['gold_nugget', 23]])).map((j) => [j.name, j.count])).gold_nugget, undefined, 'not junk when the bag has room');
});

test('junk: snowballs over four stacks, two when tight; snow blocks and mushrooms (recording 85)', () => {
  // Recording 85's bag on a snowy peak, mining stone for the Nether, no slot free: 84 snowballs in 6 slots.
  const bag: Array<[string, number]> = [
    ['furnace', 1], ['stone_pickaxe', 1], ['oak_planks', 1], ['snowball', 16], ['crafting_table', 1], ['brown_mushroom', 1], ['coal', 6], ['oak_log', 6],
    ['chicken', 1], ['flint', 7], ['snowball', 16], ['snowball', 16], ['snowball', 4], ['cooked_beef', 2], ['snow_block', 3], ['snowball', 16],
    ['cooked_porkchop', 2], ['cooked_mutton', 5], ['gravel', 1], ['stick', 1], ['bow', 1], ['ladder', 1], ['string', 1], ['oak_sapling', 1],
    ['obsidian', 7], ['cobblestone', 2], ['arrow', 12], ['iron_sword', 1], ['cooked_chicken', 2], ['iron_pickaxe', 1], ['cobbled_deepslate', 34],
    ['cobblestone', 37], ['snowball', 16], ['iron_shovel', 1], ['porkchop', 1], ['raw_gold', 3],
  ];
  const usual = Object.fromEntries(junk(botWith(bag)).map((j) => [j.name, j.count]));
  assert.deepEqual(usual, { snowball: 20, snow_block: 3, brown_mushroom: 1 });
  const tight = Object.fromEntries(junk(botWith(bag), true).map((j) => [j.name, j.count]));
  assert.deepEqual(tight, { snowball: 52, snow_block: 3, cobbled_deepslate: 2, brown_mushroom: 1 });
});

test('junk, tight: wool beside its bed, eggs beside a bow, hides, and a worn-out stone pickaxe beside a better one (recording 62)', () => {
  // Recording 62's bag in a mine, no slot free (in part).
  const bag: Array<[string, number]> = [
    ['cobblestone', 61], ['arrow', 32], ['cobbled_deepslate', 21], ['gravel', 11], ['raw_iron', 7], ['torch', 7], ['chicken', 5], ['rotten_flesh', 4],
    ['flint', 4], ['diorite', 3], ['gray_wool', 2], ['oak_log', 2], ['leather', 2], ['white_bed', 1], ['diamond', 1], ['rabbit_hide', 1], ['white_wool', 1],
    ['egg', 1], ['bow', 1], ['string', 1], ['stick', 1], ['stone_shovel', 1], ['iron_sword', 1], ['stone_pickaxe', 1], ['stone_axe', 1], ['iron_pickaxe', 1], ['diamond_pickaxe', 1],
  ];
  const worn = (left: number) => {
    const bot = botWith(bag);
    const pick = bot.inventory.items().find((i) => i.name === 'stone_pickaxe') as unknown as { maxDurability: number; durabilityUsed: number };
    pick.maxDurability = 131;
    pick.durabilityUsed = 131 - left;
    return Object.fromEntries(junk(bot, true).map((j) => [j.name, j.count]));
  };
  assert.deepEqual(worn(6), { cobblestone: 13, gravel: 3, diorite: 3, gray_wool: 2, leather: 2, rabbit_hide: 1, white_wool: 1, egg: 1, stone_pickaxe: 1 });
  // With uses left it stays (for the plain rock, so the iron one lasts for the ore); so does it all in a bag with room.
  assert.equal(worn(60).stone_pickaxe, undefined);
  assert.deepEqual(Object.fromEntries(junk(botWith(bag)).map((j) => [j.name, j.count])), { diorite: 3 });
  // No bed: the wool is for one.
  assert.equal(Object.fromEntries(junk(botWith(bag.filter(([n]) => n !== 'white_bed')), true).map((j) => [j.name, j.count])).gray_wool, undefined);
});

test('dropJunk: the smallest stacks go first and whole, so a slot comes free (recording 62)', async () => {
  // 64 and 1 cobblestone, 48 kept when tight: the 1 goes whole, then 16 off the 64.
  const entity = { position: new Vec3(0.5, 64, 0.5), yaw: 0 };
  let items = [
    { name: 'cobblestone', count: 64, type: 1, slot: 9 },
    { name: 'cobblestone', count: 1, type: 1, slot: 30 },
  ];
  const calls: string[] = [];
  const bot = {
    entity,
    inventory: { items: () => items, slots: new Array(46).fill(null), inventoryStart: 9, inventoryEnd: 45 },
    look: async (yaw: number) => {
      entity.yaw = yaw;
    },
    tossStack: async (it: { slot: number; count: number }) => {
      calls.push(`stack ${it.count}`);
      items = items.filter((i) => i.slot !== it.slot);
    },
    toss: async (_type: number, _meta: null, count: number) => {
      calls.push(`toss ${count}`);
      items[0].count -= count;
    },
  } as unknown as Bot;
  assert.deepEqual(await dropJunk(bot, 2, { tight: true }), ['17 cobblestone']);
  assert.deepEqual(calls, ['stack 1', 'toss 16']);
  assert.deepEqual(items.map((i) => i.count), [48]);
});

test('junk in the Nether: forest litter and bastion bricks go before the netherrack kept for bridging (recording 50)', () => {
  // Recording 50's bag at 11:19:35, 3 slots free, netherrack at its 64.
  const bag: Array<[string, number]> = [
    ['cobblestone', 64], ['cobblestone', 10], ['netherrack', 64], ['netherrack', 1], ['cobbled_deepslate', 48], ['gravel', 16], ['raw_copper', 7],
    ['crimson_roots', 6], ['sand', 5], ['mutton', 5], ['oak_log', 4], ['redstone', 4], ['magma_block', 4], ['raw_iron', 3], ['coal', 2],
    ['nether_wart_block', 2], ['diamond', 2], ['crimson_stem', 1], ['polished_blackstone_bricks', 5], ['quartz', 3], ['iron_sword', 1], ['diamond_pickaxe', 1],
  ];
  const out = Object.fromEntries(junk(botWith(bag)).map((j) => [j.name, j.count]));
  assert.deepEqual(out, { crimson_roots: 6, polished_blackstone_bricks: 5, redstone: 4, magma_block: 4, quartz: 3, netherrack: 1 });
  // Full, the wart blocks go too beside 64 netherrack; with little netherrack they are kept to build with.
  assert.equal(junk(botWith(bag), true).find((j) => j.name === 'nether_wart_block')?.count, 2);
  const r62: Array<[string, number]> = [['nether_wart_block', 18], ['crimson_roots', 1], ['netherrack', 3]];
  assert.deepEqual(Object.fromEntries(junk(botWith(r62)).map((j) => [j.name, j.count])), { crimson_roots: 1 });
  assert.deepEqual(Object.fromEntries(junk(botWith(r62), true).map((j) => [j.name, j.count])), { crimson_roots: 1, nether_wart_block: 2 });
});

test('saplings: each log names the sapling that grows it', () => {
  assert.equal(saplingFor('oak_log'), 'oak_sapling');
  assert.equal(saplingFor('dark_oak_log'), 'dark_oak_sapling');
  assert.equal(saplingFor('mangrove_log'), 'mangrove_propagule');
  assert.equal(saplingFor('stripped_oak_log'), undefined);
  assert.equal(saplingFor('crimson_stem'), undefined);
});

test('junk tossed into lava: aimed to land on it, near or far, level or below; not past a toss', () => {
  // Thrown level from the eyes it lands a little under 3 blocks off.
  assert.ok(tossLanding(0, 1.6) > 2.5 && tossLanding(0, 1.6) < 3.2);
  for (const drop of [1.6, 2.6, 4.6]) {
    for (const dist of [1.5, 2.5, 3.4]) {
      const t = tossPitch(dist, drop);
      assert.ok(t.miss < 0.2, `dist ${dist} drop ${drop}: misses by ${t.miss.toFixed(2)}`);
      assert.ok(Math.abs(tossLanding(t.pitch, drop) - dist) < 0.2);
    }
  }
  // Further off needs a higher throw, and 6 blocks is past any toss from level ground.
  assert.ok(tossPitch(3.4, 1.6).pitch > tossPitch(2, 1.6).pitch);
  assert.ok(tossPitch(6, 1.6).miss > 1);
});

test('lava to toss into: 1.5 to 4 blocks off, not above the feet, in sight', () => {
  const lava = new Map<string, boolean>([
    ['1,63,0', true], // under the bot's toes: too close
    ['3,63,0', true], // fine, but out of sight
    ['0,63,3', true], // fine
    ['3,65,0', true], // above the feet
  ]);
  const bot = {
    registry: { blocksByName: { lava: { id: 9 } } },
    entity: { position: new Vec3(0.5, 64, 0.5) },
    findBlocks: () => [...lava.keys()].map((k) => new Vec3(...(k.split(',').map(Number) as [number, number, number]))),
    blockAt: (p: Vec3) => ({ position: p }),
    canSeeBlock: (b: { position: Vec3 }) => !(b.position.x === 3 && b.position.y === 63),
  } as unknown as Bot;
  assert.deepEqual(lavaToToss(bot), new Vec3(0, 63, 3));
  lava.delete('0,63,3');
  assert.equal(lavaToToss(bot), undefined);
});

test('junk piles: kept off for 5 minutes, within the pickup reach only', () => {
  const bot = {} as Bot;
  const t0 = 1_000_000;
  notePile(bot, new Vec3(10.5, 64, 10.5), t0);
  assert.equal(nearPile(bot, { x: 10, y: 64, z: 10 }, t0 + 1000), true, 'on it');
  assert.equal(nearPile(bot, { x: 12, y: 64, z: 10 }, t0 + 1000), true, 'two blocks off');
  assert.equal(nearPile(bot, { x: 14, y: 64, z: 10 }, t0 + 1000), false, 'four blocks off');
  assert.equal(nearPile(bot, { x: 10, y: 68, z: 10 }, t0 + 1000), false, 'four blocks up');
  assert.equal(nearPile(bot, { x: 10, y: 64, z: 10 }, t0 + 5 * 60_000 + 1), false, 'despawned');
  assert.equal(nearPile({} as Bot, { x: 10, y: 64, z: 10 }, t0), false, 'another bot');
});

test('dropJunk: on the ground, tossed behind the bot, and the pile noted for the pathfinder', async () => {
  // Facing -z (yaw 0 in mineflayer): the bot turns round to toss, so the pile lands behind it, towards +z.
  const entity = { position: new Vec3(0.5, 64, 0.5), yaw: 0 };
  const items = [{ name: 'cobblestone', count: 64 * 4, type: 1 }];
  const tossed: number[] = [];
  const bot = {
    entity,
    inventory: { items: () => items, slots: new Array(46).fill(null), inventoryStart: 9, inventoryEnd: 45 },
    look: async (yaw: number) => {
      entity.yaw = yaw;
    },
    toss: async (_type: number, _meta: null, count: number) => {
      tossed.push(count);
    },
  } as unknown as Bot;
  const dropped = await dropJunk(bot);
  assert.deepEqual(tossed, [128]);
  assert.deepEqual(dropped, ['128 cobblestone']);
  // Yaw PI looks towards +z: the pile is about 3 blocks that way, and the step cost is paid there only.
  const cost = pileStepCost(bot);
  assert.equal(cost({ position: new Vec3(0, 64, 3) }), 8);
  assert.equal(cost({ position: new Vec3(0, 64, -3) }), 0);
});

test('junk: wooden and golden tools once a better one of the kind is in the bag; the new ground cover', () => {
  const bot = botWith([
    ['wooden_pickaxe', 1],
    ['stone_pickaxe', 1],
    ['iron_pickaxe', 1],
    ['wooden_sword', 1],
    ['golden_axe', 1],
    ['iron_axe', 1],
    ['wooden_shovel', 1],
    ['leaf_litter', 3],
    ['wildflowers', 2],
    ['soul_sand', 20],
    ['basalt', 40],
  ]);
  const out = Object.fromEntries(junk(bot).map((j) => [j.name, j.count]));
  // The stone pickaxe stays (the spare for plain rock); the wooden sword and shovel have nothing better.
  assert.deepEqual(out, { soul_sand: 20, basalt: 8, wooden_pickaxe: 1, golden_axe: 1, leaf_litter: 3, wildflowers: 2 });
});

test('dropJunk in a dead-end tunnel: kept with no room to throw, dropped on the floor behind with pile', async () => {
  // A dead end: the bot's own cells and two cells behind it (+z) open, rock all round and above.
  const open = new Set(['0,64,0', '0,65,0', '0,64,1', '0,65,1', '0,64,2', '0,65,2']);
  const make = () => {
    const entity = { position: new Vec3(0.5, 64, 0.5), yaw: 0 };
    const items = [{ name: 'cobbled_deepslate', count: 64 * 3, type: 1 }];
    const tossed: number[] = [];
    const bot = {
      entity,
      inventory: { items: () => items, slots: new Array(46).fill(null), inventoryStart: 9, inventoryEnd: 45 },
      blockAt: (p: Vec3) => (open.has(`${p.x},${p.y},${p.z}`) ? { name: 'air', boundingBox: 'empty' } : { name: 'deepslate', boundingBox: 'block' }),
      look: async (yaw: number) => {
        entity.yaw = yaw;
      },
      toss: async (_type: number, _meta: null, count: number) => {
        tossed.push(count);
      },
    } as unknown as Bot;
    return { bot, tossed };
  };
  const a = make();
  assert.deepEqual(await dropJunk(a.bot), []);
  assert.deepEqual(a.tossed, []);
  const b = make();
  assert.deepEqual(await dropJunk(b.bot, 4, { pile: true }), ['64 cobbled_deepslate on the floor']);
  assert.equal(Math.abs(Math.cos(b.bot.entity.yaw) + 1) < 1e-9, true, 'thrown along the open way behind (+z)');
  // One cell open behind: a pile there would be in reach, picked straight back up. Kept.
  open.delete('0,64,2');
  open.delete('0,65,2');
  const c = make();
  assert.deepEqual(await dropJunk(c.bot, 4, { pile: true }), []);
});

test('dropJunk on a perch: over the edge, not along the floor it walks next', async () => {
  // Recording 62: a walk one block wide running north (-z) from the bot, open air on both sides of
  // it and 19 blocks down; netherrack under the walk, a wall of it to the south (+z).
  const solid = (p: Vec3) => (p.x === 0 && p.y === 63 && p.z <= 1 && p.z >= -8) || (p.z === 1 && p.y >= 64 && p.y <= 66) || p.y <= 44;
  const make = () => {
    const entity = { position: new Vec3(0.5, 64, 0.5), yaw: 0 };
    const items = [{ name: 'crimson_roots', count: 18, type: 1 }];
    const tossed: number[] = [];
    const bot = {
      entity,
      inventory: { items: () => items, slots: new Array(46).fill(null), inventoryStart: 9, inventoryEnd: 45 },
      blockAt: (p: Vec3) => (solid(p) ? { name: 'netherrack', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' }),
      look: async (yaw: number) => {
        entity.yaw = yaw;
      },
      toss: async (_type: number, _meta: null, count: number) => {
        tossed.push(count);
      },
    } as unknown as Bot;
    return { bot, tossed };
  };
  const a = make();
  assert.deepEqual(await dropJunk(a.bot, 4, { tight: true }), ['18 crimson_roots over the edge']);
  const dir = new Vec3(-Math.sin(a.bot.entity.yaw), 0, -Math.cos(a.bot.entity.yaw));
  assert.ok(Math.abs(dir.x) > 0.7, `thrown off to a side of the walk (x ${dir.x.toFixed(2)}, z ${dir.z.toFixed(2)})`);
  assert.equal(edgeRun(a.bot, Math.PI / 2), 1, 'west: the next cell out is over the drop');
  assert.equal(edgeRun(a.bot, 0), undefined, 'north: the walk goes on');
  assert.equal(edgeRun(a.bot, Math.PI), undefined, 'south: the wall');
  // Water under it is no drop.
  const wet = make();
  (wet.bot as unknown as { blockAt: (p: Vec3) => unknown }).blockAt = (p: Vec3) =>
    solid(p) ? { name: 'netherrack', boundingBox: 'block' } : p.y === 62 ? { name: 'water', boundingBox: 'empty' } : { name: 'air', boundingBox: 'empty' };
  assert.equal(edgeRun(wet.bot, Math.PI / 2), undefined);
});
