import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Bot } from 'mineflayer';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { headUnderWater, isWaterBlock, readAir, sunkWater, trackAir, waterHeight } from '../../src/bot/water.js';
import { rankSources, scoopAim } from '../../src/skills/advanced.js';
import { Vec3 } from 'vec3';

const require = createRequire(import.meta.url);
const Block = require('prismarine-block')('1.21.4');

test('water, water plants and waterlogged blocks hold water; dry blocks do not', () => {
  assert.ok(isWaterBlock(Block.fromProperties('water', { level: 0 }, 0)));
  assert.ok(isWaterBlock(Block.fromProperties('seagrass', {}, 0)));
  // Lush caves: a big dripleaf standing in a pool.
  assert.ok(isWaterBlock(Block.fromProperties('big_dripleaf', { waterlogged: true, facing: 'north', tilt: 'none' }, 0)));
  assert.ok(isWaterBlock(Block.fromProperties('oak_slab', { type: 'bottom', waterlogged: true }, 0)));
  assert.ok(!isWaterBlock(Block.fromProperties('oak_slab', { type: 'bottom', waterlogged: false }, 0)));
  assert.ok(!isWaterBlock(Block.fromProperties('stone', {}, 0)));
  assert.ok(!isWaterBlock(null));
});

test('impossible air readings count as full air', () => {
  const bot = (oxygenLevel: number | undefined) => ({ oxygenLevel }) as unknown as Bot;
  assert.equal(readAir(bot(7)), 7);
  assert.equal(readAir(bot(400)), 20);
  assert.equal(readAir(bot(undefined)), 20);
});

test("the bot's air is its own, not a nearby dolphin's", () => {
  const client = new EventEmitter();
  const bot = Object.assign(new EventEmitter(), {
    _client: client,
    entity: { id: 7 },
    registry: { entitiesByName: { player: { metadataKeys: ['shared_flags', 'air_supply'] } } },
    oxygenLevel: 20,
  }) as unknown as Bot;
  trackAir(bot);
  const meta = (entityId: number, value: number) => client.emit('entity_metadata', { entityId, metadata: [{ key: 1, value }] });
  meta(12, 4290); // a dolphin under water
  (bot as unknown as { oxygenLevel: number }).oxygenLevel = 286; // mineflayer copies it over
  assert.equal(readAir(bot), 20);
  assert.equal(bot.oxygenLevel, 20);
  meta(7, 60); // the bot itself, four seconds of air left
  assert.equal(readAir(bot), 4);
  meta(12, -20); // a mob drowning next to it
  assert.equal(bot.oxygenLevel, 4);
  meta(7, -10);
  assert.equal(readAir(bot), 0);
  bot.emit('respawn');
  assert.equal(readAir(bot), 20);
});

test('rankSources: a pond 25 blocks off beats cave water 18 blocks down, and buried water goes last', () => {
  const here = new Vec3(0.5, 64, 0.5);
  const pond = { p: new Vec3(25, 62, 0), open: true };
  const aquifer = { p: new Vec3(2, 50, 8), open: true }; // 16 blocks off in a straight line, the pond 25
  const cave = { p: new Vec3(4, 46, 19), open: true };
  const buried = { p: new Vec3(3, 63, 3), open: false };
  const bank = { p: new Vec3(6, 63, 0), open: true };
  const order = rankSources(here, [cave, aquifer, buried, pond]).map((s) => s.p.toString());
  assert.deepEqual(order, [pond.p, aquifer.p, cave.p, buried.p].map(String));
  assert.equal(rankSources(here, [pond, bank])[0], bank, 'the nearer pond, a block below the bank');
});

test('longestUnderwater: counts steps in a row with the head in water, not the ones at the surface', async () => {
  const { longestUnderwater } = await import('../../src/skills/helpers.js');
  // Water from x 3 to x 14 from head height (y 65) up to y 70; the path walks along y 64.
  const blockAt = (p: Vec3) => ({ name: p.y >= 65 && p.y <= 70 && p.x >= 3 && p.x <= 14 ? 'water' : 'air', position: p });
  const bot = { blockAt } as never;
  const path = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => ({ x: from + i + 0.5, y: 64, z: 0.5 }));
  assert.equal(longestUnderwater(bot, path(0, 20)), 12);
  assert.equal(longestUnderwater(bot, path(0, 8)), 6);
  assert.equal(longestUnderwater(bot, path(15, 20)), 0);
  // Up for air half way (a step at y 66, head in the air at 67): two short swims.
  const p = path(0, 20).map((n) => (n.x === 9.5 ? { ...n, y: 69 } : n));
  assert.equal(longestUnderwater(bot, p), 6);
  // Swimming at the surface of the sea: the feet in the top water block (y 62), air over it.
  const sea = { blockAt: (q: Vec3) => ({ name: q.y <= 62 ? 'water' : 'air', position: q }) } as never;
  const swim = Array.from({ length: 30 }, (_, i) => ({ x: i + 0.5, y: 61, z: 0.5 }));
  assert.equal(longestUnderwater(sea, swim), 0);
  // Along the bottom of it, 5 down: under water all the way.
  assert.equal(longestUnderwater(sea, swim.map((n) => ({ ...n, y: 57 }))), 30);
  // Under a rock roof right over the head: under water too.
  const sump = { blockAt: (q: Vec3) => ({ name: q.y === 66 ? 'stone' : q.y <= 65 ? 'water' : 'air', position: q }) } as never;
  assert.equal(longestUnderwater(sump, path(0, 20)), 21);
});

test('roofedOver: rock over the water above the head, before any air', async () => {
  const { roofedOver } = await import('../../src/reflex/behaviours.js');
  // The bot's eyes at y 65.6 (cell 65); water from y 64 up to `top`, then `cap` over it.
  const botIn = (top: number, cap: string) =>
    ({
      entity: { position: new Vec3(0.5, 64, 0.5) },
      blockAt: (p: Vec3) => {
        const name = p.y <= top ? 'water' : p.y === top + 1 ? cap : 'air';
        return { name, type: 0, boundingBox: name === 'stone' ? 'block' : 'empty', position: p, getProperties: () => ({}) };
      },
    }) as never;
  assert.equal(roofedOver(botIn(67, 'stone')), true, 'a cave roof 3 up');
  assert.equal(roofedOver(botIn(67, 'air')), false, 'open water, surface 3 up');
  assert.equal(roofedOver(botIn(79, 'stone')), true, 'a flooded shaft under an aquifer capped with rock 14 up (side run 11)');
  assert.equal(roofedOver(botIn(100, 'stone')), false, 'deep water: no roof in sight');
});

test('plugOverHead: water falling down a shaft onto the head is plugged over it; a lake or a river is not', async () => {
  const { plugOverHead } = await import('../../src/reflex/behaviours.js');
  // Side run 11: a 1-wide shaft (x 0, z 0) from y 19 up into an aquifer of source water from y 24;
  // the water falls down the shaft (level 8) onto the bot standing at its foot.
  const world = (over: Record<string, ReturnType<typeof Block.fromProperties>> = {}) => (p: Vec3) => {
    const key = `${p.x},${p.y},${p.z}`;
    if (key in over) return over[key];
    if (p.y >= 24 && p.y <= 33) return Block.fromProperties('water', { level: 0 }, 0);
    if (p.x === 0 && p.z === 0 && p.y >= 19 && p.y <= 23) return Block.fromProperties('water', { level: 8 }, 0);
    return Block.fromProperties('stone', {}, 0);
  };
  const bot = (y: number, blockAt: (p: Vec3) => unknown) => ({ entity: { position: new Vec3(0.5, y, 0.5) }, blockAt }) as never;
  assert.deepEqual(plugOverHead(bot(19, world())), new Vec3(0, 21, 0), 'standing at the foot: the cell over the head');
  // Bobbing up, the top of the body is in y 21: the block goes in the one above that.
  assert.deepEqual(plugOverHead(bot(19.4, world())), new Vec3(0, 22, 0));
  // The head in still (source) water: a block overhead stops nothing.
  const pool = (p: Vec3) => (p.y >= 19 && p.y <= 30 ? Block.fromProperties('water', { level: 0 }, 0) : Block.fromProperties('stone', {}, 0));
  assert.equal(plugOverHead(bot(19, pool)), undefined, 'a flooded cave of source water');
  // Water running in beside the head (a river flowing over a drop): it would go on coming in.
  const side = world({ '1,20,0': Block.fromProperties('water', { level: 1 }, 0) });
  assert.equal(plugOverHead(bot(19, side)), undefined, 'water beside the head');
  // Nothing solid round the cell over the head to put a block against.
  const air = Block.fromProperties('air', {}, 0);
  const open = world({ '1,21,0': air, '-1,21,0': air, '0,21,1': air, '0,21,-1': air, '0,22,0': Block.fromProperties('water', { level: 8 }, 0) });
  assert.equal(plugOverHead(bot(19, open)), undefined, 'nothing to put it against');
  // Head out of the water: nothing to do.
  const dry = world({ '0,20,0': air, '0,19,0': air });
  assert.equal(plugOverHead(bot(19, dry)), undefined, 'head in the air');
});

test("swimRoute: out from under a lake's rock roof, round the ledge, to the open water", async () => {
  const { swimRoute } = await import('../../src/reflex/senses.js');
  // Recording 28: water 4 deep (y 1-4) from x 0 to 9; a rock roof over x 0-5 leaves it 2 deep there,
  // with a ledge hanging into the way out at x 5 (y 2, z 0 and 1); open sky over x 6-9.
  const kind = (p: Vec3) => {
    if (p.x < 0 || p.x > 9 || p.z < -2 || p.z > 2 || p.y < 1) return 'stone';
    if (p.x <= 5 && p.y >= 3) return 'stone';
    if (p.x === 5 && p.y === 2 && (p.z === 0 || p.z === 1)) return 'stone';
    return p.y <= 4 ? 'water' : 'air';
  };
  const bot = {
    entity: { position: new Vec3(1.5, 1, 0.5) },
    blockAt: (p: Vec3) => {
      const name = kind(p);
      return { name, type: 0, boundingBox: name === 'stone' ? 'block' : 'empty', position: p, getProperties: () => ({}) };
    },
  } as never;
  const route = swimRoute(bot, 16);
  assert.ok(route, 'a way out');
  const last = route.at(-1)!;
  assert.equal(kind(last.offset(0, 1, 0)), 'air', 'ends with air at head height');
  assert.ok(last.x >= 6 && last.y === 4, `at the open surface, not ${last}`);
  for (let i = 1; i < route.length; i++) {
    assert.equal(route[i].distanceTo(route[i - 1]), 1, 'one block at a time');
    assert.notEqual(kind(route[i]), 'stone');
    assert.notEqual(kind(route[i].offset(0, 1, 0)), 'stone', `room for the head at ${route[i]}`);
  }
  assert.equal(route.length - 1, 4 + 1 + 3 + 1, 'the shortest way: 5 across, 3 up and 1 round the ledge');
  // Sealed in: no way.
  const sealed = { entity: { position: new Vec3(1.5, 1, 0.5) }, blockAt: (p: Vec3) => ({ name: p.y >= 3 ? 'stone' : 'water', type: 0, boundingBox: p.y >= 3 ? 'block' : 'empty', position: p, getProperties: () => ({}) }) } as never;
  assert.equal(swimRoute(sealed, 6), undefined);
});

test('scoopAim: a bucket aims only along a clear line, so not into a covered pocket through rock', () => {
  // Stone everywhere, a pocket of water at x 3..4, y 64..65, z 0; the bot's eye in a tunnel at x 0.
  const water = new Set(['3,64,0', '4,64,0', '3,65,0', '4,65,0']);
  const dug = new Set(['0,64,0', '0,65,0']);
  const world = (extra: string[] = []) => (q: Vec3) => {
    const k = `${q.x},${q.y},${q.z}`;
    return { name: water.has(k) ? 'water' : dug.has(k) || extra.includes(k) ? 'air' : 'stone' };
  };
  const eye = new Vec3(0.5, 65.62, 0.5);
  const src = new Vec3(3, 64, 0);
  assert.equal(scoopAim(world(), eye, src), undefined, 'two blocks of stone between');
  // The tunnel dug on to the pocket's wall: it opens on the bot's side, in reach.
  const open = world(['1,64,0', '1,65,0', '2,64,0', '2,65,0']);
  const aim = scoopAim(open, eye, src);
  assert.ok(aim, 'seen down the tunnel');
  assert.ok(aim!.x > 3 && aim!.x < 3.2, `aims at the near face (${aim})`);
  // Out of reach down a long tunnel.
  assert.equal(scoopAim(open, new Vec3(-2.5, 65.62, 0.5), src), undefined);
});

test('rankSources: a source with air beside it before one inside a covered pocket', () => {
  const here = new Vec3(0.5, 40, 0.5);
  const inside = { p: new Vec3(2, 40, 0), open: false, side: false };
  const wall = { p: new Vec3(6, 40, 0), open: false, side: true };
  assert.deepEqual(rankSources(here, [inside, wall]), [wall, inside]);
});

test('a lake on the way: where its surface starts and a bank to climb out on (recording 47)', async () => {
  const { lakeCrossing } = await import('../../src/skills/helpers.js');
  // Grass at y 62 and stone under it; a lake x 0..23, z 0..11, water y 57..62 (surface level with
  // the grass). `bank` raises the east bank (x 24 on) by that many blocks.
  const world = (bank: number) => (p: Vec3) => {
    const lake = p.x >= 0 && p.x <= 23 && p.z >= 0 && p.z <= 11;
    const top = p.x >= 24 ? 62 + bank : 62;
    let name = 'air';
    if (lake && p.y >= 57 && p.y <= 62) name = 'water';
    else if (p.y <= top && !(lake && p.y > 56)) name = p.y === top ? 'grass_block' : 'stone';
    return Block.fromProperties(name, name === 'water' ? { level: 0 } : name === 'grass_block' ? { snowy: false } : {}, 0);
  };
  const bot = (bank: number, at: Vec3) => ({ entity: { position: at }, blockAt: world(bank) }) as never;
  const west = new Vec3(-3.5, 63, 6.5);
  const east = new Vec3(28, 63, 6);
  const level = lakeCrossing(bot(0, west), east);
  assert.ok(level, 'banks level with the water');
  assert.equal(level.surfaceY, 62);
  assert.equal(level.width, 24);
  assert.deepEqual([level.exit.x, level.exit.y], [24, 63]);
  // A bank one block over the water: still out of it, onto the top.
  assert.deepEqual([lakeCrossing(bot(1, west), east)!.exit.x, lakeCrossing(bot(1, west), east)!.exit.y], [24, 64]);
  // Three over: no way out there.
  assert.equal(lakeCrossing(bot(3, west), east), undefined);
  // Already swimming in it, half way: the rest of the way.
  const mid = lakeCrossing(bot(0, new Vec3(12.5, 62.2, 6.5)), east);
  assert.equal(mid?.start, 0);
  // Gone down into it, two blocks under the surface (a stronghold run, ten calls running): up and
  // across all the same.
  const under = lakeCrossing(bot(0, new Vec3(3.5, 60, 6.5)), east);
  assert.deepEqual([under?.start, under?.surfaceY, under?.exit.x], [0, 62, 24]);
  // In a dry tunnel under the west bank, as deep: the lake's surface is not over the bot.
  assert.equal(lakeCrossing(bot(0, new Vec3(-3.5, 59, 6.5)), east), undefined);
  // No water on the way (going north along the west bank).
  assert.equal(lakeCrossing(bot(0, west), new Vec3(-3.5, 63, -30)), undefined);
  // Water only far ahead (more than 6 blocks): not this walk's business yet.
  assert.equal(lakeCrossing(bot(0, new Vec3(-12.5, 63, 6.5)), east), undefined);
});

test('water under rock is sunk; water with air over it, or no water, is not (recording 70)', () => {
  // A column at x 0, z 0: stone at y 34, water from 32 to 33 (a flooded cave's last two blocks), and
  // a lake at x 1: water from 60 to 62, air from 63.
  const cell = (x: number, y: number, z: number): 'water' | 'air' | 'solid' => {
    if (z !== 0) return 'air';
    if (x === 0) return y === 34 ? 'solid' : y >= 32 && y <= 33 ? 'water' : y < 32 ? 'solid' : 'air';
    if (x === 1) return y >= 60 && y <= 62 ? 'water' : y < 60 ? 'solid' : 'air';
    if (x === 2) return y >= 0 && y <= 40 ? 'water' : 'air'; // deeper than the reach: no air to come up to
    return 'air';
  };
  assert.equal(sunkWater(cell, new Vec3(0, 32, 0)), true);
  assert.equal(sunkWater(cell, new Vec3(0, 33, 0)), true);
  assert.equal(sunkWater(cell, new Vec3(1, 60, 0)), false);
  assert.equal(sunkWater(cell, new Vec3(1, 62, 0)), false);
  assert.equal(sunkWater(cell, new Vec3(0, 31, 0)), false, 'not water');
  assert.equal(sunkWater(cell, new Vec3(2, 10, 0)), true);
  assert.equal(sunkWater(cell, new Vec3(2, 30, 0)), false);
});

test('eyes under water as the game counts it: by how high the water stands at them', () => {
  const water = (level: number) => Block.fromProperties('water', { level }, 0);
  const air = Block.fromProperties('air', {}, 0);
  // A bot standing on y 58: eyes at 59.62, the game's check a ninth of a block lower.
  const botIn = (cells: Record<number, unknown>, y = 58) =>
    ({ entity: { position: new Vec3(0.5, y, 0.5) }, blockAt: (p: Vec3) => (cells[p.y] ?? air) as never }) as unknown as Bot;
  // Side run 19: water run in from the side, level 5 (3/9 high) at its head, air over it: its air
  // stayed full, so its eyes were out.
  assert.equal(headUnderWater(botIn({ 58: water(5), 59: water(5) })), false);
  // Still water (a source) at the head, air over it: 8/9 high, over the eyes.
  assert.equal(headUnderWater(botIn({ 58: water(0), 59: water(0) })), true);
  // Water just off a source, level 1: 7/9 high, still over the eyes.
  assert.equal(headUnderWater(botIn({ 59: water(1) })), true);
  // Thin water with more water over it is a full block.
  assert.equal(headUnderWater(botIn({ 59: water(6), 60: water(0) })), true);
  // Swimming at the top of still water: under at y 58.3, its eyes out at y 58.4.
  assert.equal(headUnderWater(botIn({ 58: water(0), 59: water(0) }, 58.3)), true);
  assert.equal(headUnderWater(botIn({ 58: water(0), 59: water(0) }, 58.4)), false);
  // Seagrass holds still water.
  assert.ok(Math.abs(waterHeight(Block.fromProperties('seagrass', {}, 0), air) - 8 / 9) < 1e-9);
  assert.equal(headUnderWater(botIn({})), false);
});

test('water running in over the head from beside it: the gap to block (recording 90)', async () => {
  const { plugBeside } = await import('../../src/reflex/behaviours.js');
  const water = (level: number) => Block.fromProperties('water', { level }, 0);
  const stone = Block.fromProperties('stone', {}, 0);
  // Recording 90's pocket, the bot's feet at (0, 18, 0): falling water there, level 2 at its head, fed
  // through a one-wide gap to the south (level 1) from the pool behind it (a source); rock all round,
  // the way out east one block high.
  const pocket = (): Map<string, unknown> =>
    new Map<string, unknown>([
      ['0,18,0', water(8)],
      ['0,19,0', water(2)],
      ['0,19,1', water(1)],
      ['0,19,2', water(0)],
      ['1,18,0', water(1)],
    ]);
  const botIn = (cells: Map<string, unknown>) =>
    ({
      entity: { position: new Vec3(0.5, 18, 0.5) },
      blockAt: (p: Vec3) => (cells.get(`${p.x},${p.y},${p.z}`) ?? stone) as never,
    }) as unknown as Bot;
  assert.deepEqual(plugBeside(botIn(pocket()))?.map(String), [new Vec3(0, 19, 1).toString()]);
  // Water at the head's own level beside it: a wide flow, which a block or two would not stop.
  const river = pocket();
  river.set('-1,19,0', water(2));
  assert.equal(plugBeside(botIn(river)), undefined);
  // Water over the head: that is plugOverHead's.
  const under = pocket();
  under.set('0,20,0', water(0));
  assert.equal(plugBeside(botIn(under)), undefined);
  // The head in a source (a lake): nothing to plug.
  const lake = pocket();
  lake.set('0,19,0', water(0));
  assert.equal(plugBeside(botIn(lake)), undefined);
  // Seagrass beside the head holds water no block can go into.
  const grass = pocket();
  grass.set('0,19,-1', Block.fromProperties('seagrass', {}, 0));
  assert.equal(plugBeside(botIn(grass)), undefined);
  // A cell the head feeds (a higher level) dries with it.
  const fed = pocket();
  fed.set('-1,19,0', water(3));
  assert.deepEqual(plugBeside(botIn(fed))?.map(String), [new Vec3(0, 19, 1).toString()]);
});

test('banks tried lately without getting out go last, for 3 minutes (sea-cliff, recording 90)', async () => {
  const { freshBanksFirst, noteTriedBank } = await import('../../src/reflex/behaviours.js');
  noteTriedBank(undefined);
  const near = new Vec3(77, 63, -86);
  const other = new Vec3(76, 63, -90);
  const far = new Vec3(70, 63, -86);
  const t0 = 1_000_000;
  assert.deepEqual(freshBanksFirst([near, other, far], t0), [near, other, far]);
  noteTriedBank(near, t0);
  assert.deepEqual(freshBanksFirst([near, other, far], t0 + 30_000), [other, far, near]);
  noteTriedBank(other, t0 + 30_000);
  assert.deepEqual(freshBanksFirst([near, other, far], t0 + 60_000), [far, near, other]);
  // Three minutes on, the first is fresh again.
  assert.deepEqual(freshBanksFirst([near, other, far], t0 + 3 * 60_000 + 1), [near, far, other]);
  noteTriedBank(undefined);
});
