import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { dryGround, noteWetWayDown, nearWetWayDown, overWater, WET_WAY_R } from '../../src/skills/progression.js';

/** Solid stone everywhere but a cave (air at y 51-52, x -20..20, z -3..3) with a pool by the bot. */
function caveBot(pool: (p: Vec3) => boolean) {
  const blockAt = (p: Vec3) => {
    const inCave = p.y >= 51 && p.y <= 52 && Math.abs(p.x) <= 20 && Math.abs(p.z) <= 3;
    const name = pool(p) ? 'water' : inCave ? 'air' : 'stone';
    return { name, position: p, boundingBox: name === 'stone' ? 'block' : 'empty' };
  };
  return { blockAt } as unknown as Bot;
}

test('dryGround: a cave floor beside an underground pool is dry ground, though the rock all round is nearer', () => {
  // Water fills the cave floor up to x 4 (an underground lake around the bot).
  const bot = caveBot((p) => p.y >= 50 && p.y <= 51 && Math.abs(p.z) <= 3 && p.x <= 4 && p.x >= -20);
  const spot = dryGround(bot, new Vec3(0.5, 51, 0.5));
  assert.ok(spot, 'found');
  assert.equal(spot!.y, 50, 'the cave floor');
  assert.ok(spot!.x >= 6, `clear of the water's edge: x ${spot!.x}`);
});

test('dryGround: none in a cave that is all water', () => {
  const bot = caveBot((p) => p.y >= 50 && p.y <= 51 && Math.abs(p.z) <= 3 && Math.abs(p.x) <= 20);
  assert.equal(dryGround(bot, new Vec3(0.5, 51, 0.5), 30), undefined);
});

/** Open ground at y 63 (grass_block, with `cover` on top) and, for x < 0, a frozen lake: ice over water. */
function snowyBot(cover: string) {
  const blockAt = (p: Vec3) => {
    let name = 'air';
    if (p.x < 0) name = p.y === 63 ? 'ice' : p.y < 63 && p.y >= 58 ? 'water' : p.y < 58 ? 'stone' : 'air';
    else if (p.y === 63) name = 'grass_block';
    else if (p.y < 63) name = 'stone';
    else if (p.y === 64) name = cover;
    const solid = /grass_block|stone|ice/.test(name);
    return { name, position: p, boundingBox: solid ? 'block' : 'empty' };
  };
  return { blockAt, entity: { position: new Vec3(-5.5, 64, 0.5) } } as unknown as Bot;
}

test('dryGround: grass under a snow layer, or with plants on it, is dry ground; the frozen lake is not', () => {
  for (const cover of ['snow', 'short_grass', 'air']) {
    const bot = snowyBot(cover);
    const spot = dryGround(bot, new Vec3(-5.5, 64, 0.5));
    assert.ok(spot, `found with ${cover} on top`);
    assert.equal(spot!.y, 63, cover);
    assert.ok(spot!.x >= 1, `off the lake and clear of its edge: x ${spot!.x} (${cover})`);
  }
});

test('dryGround: kept away from a way down found flooded, in that dimension only (ore bench, iron spot 1)', () => {
  // The bench's bot climbed out of a flooded pocket under a frozen sea onto the sea, and the next dig
  // down walked back to dry ground over the same pocket and dug into the water again.
  const bot = snowyBot('snow');
  const from = new Vec3(-5.5, 64, 0.5);
  assert.ok(dryGround(bot, from, 48, true)!.x < 4, 'nothing noted yet: the lake shore');
  noteWetWayDown(bot, new Vec3(2.5, 60, 0.5));
  assert.ok(nearWetWayDown(bot, new Vec3(10.5, 64, 0.5)), 'within reach of it');
  assert.equal(nearWetWayDown(bot, new Vec3(2.5 + WET_WAY_R + 1, 64, 0.5)), undefined, 'beyond it');
  const spot = dryGround(bot, from, 48, true);
  assert.ok(spot, 'found');
  assert.ok(Math.hypot(spot!.x + 0.5 - 2.5, spot!.z + 0.5 - 0.5) >= WET_WAY_R, `${WET_WAY_R} blocks or more from the flooded way down: ${spot}`);
  assert.ok(dryGround(bot, from)!.x < 4, 'other callers as before');
  (bot as unknown as { game: { dimension: string } }).game = { dimension: 'the_nether' };
  assert.ok(dryGround(bot, from, 48, true)!.x < 4, 'a way down flooded in another dimension is no matter');
});

test('overWater: on the ice of a frozen lake, yes; on the grass beside it, no', () => {
  const bot = snowyBot('snow');
  assert.equal(overWater(bot), true);
  (bot.entity as { position: Vec3 }).position = new Vec3(4.5, 64, 0.5);
  assert.equal(overWater(bot), false);
});

/**
 * A cave lake of lava: stone all round, lava filling the floor (y 10) wall to wall for x 0..6,
 * z 0..6, air above it (y 11 to 13), and, with `shore`, a strip of open floor along x 7 to 9.
 */
function lavaLakeBot(shore: boolean) {
  const blockAt = (p: Vec3) => {
    const inLake = p.x >= 0 && p.x <= 6 && p.z >= 0 && p.z <= 6;
    const onShore = shore && p.x >= 7 && p.x <= 9 && p.z >= 0 && p.z <= 6;
    let name = 'stone';
    if (inLake && p.y === 10) name = 'lava';
    else if ((inLake || onShore) && p.y >= 11 && p.y <= 13) name = 'air';
    return { name, position: p, boundingBox: name === 'stone' ? 'block' : 'empty', hardness: name === 'stone' ? 1.5 : 0 };
  };
  return { blockAt, entity: { position: new Vec3(20.5, 11, 3.5) } } as unknown as Bot;
}

test('lavaStandFor: from the shore where there is one; else a ledge cut into the cave wall', async () => {
  const { lavaStandFor } = await import('../../src/skills/progression.js');
  const edge = new Vec3(6, 10, 3);
  const shore = lavaStandFor(lavaLakeBot(true), edge);
  assert.ok(shore, 'a stand on the shore');
  assert.equal(shore!.dig, false);
  assert.equal(shore!.stand.y, 11);
  assert.ok(shore!.stand.x >= 7, `on the shore: ${shore!.stand}`);
  // The same lake running up to the walls: the bot saw 32 sources and no dry spot by any of them.
  const wall = lavaStandFor(lavaLakeBot(false), edge);
  assert.ok(wall, 'a ledge to cut');
  assert.equal(wall!.dig, true);
  assert.equal(wall!.stand.x, 7, `cut into the wall beside the lake: ${wall!.stand}`);
  assert.equal(wall!.stand.y, 11, 'level with the air over the lava, standing on the rock');
  // Out in the middle of the lake, out of the bucket's reach from any wall: none.
  assert.equal(lavaStandFor(lavaLakeBot(false), new Vec3(3, 10, 3)), undefined);
});

test('lavaStandFor: not from a cell diagonal to the lava with rock on both sides, where the bucket hits the corner', async () => {
  const { lavaStandFor } = await import('../../src/skills/progression.js');
  // Stone all round; one lava source at (0, 10, 0) with air over it, a cell diagonal to it (-1, -1)
  // and one straight beside it (1, 0), each two high, as recording 41's tunnels by a lava pocket left.
  const open = ['0,11,0', '0,12,0', '-1,11,-1', '-1,12,-1', '1,11,0', '1,12,0'];
  const blockAt = (at: Vec3) => {
    const p = at.floored();
    const k = `${p.x},${p.y},${p.z}`;
    const name = k === '0,10,0' ? 'lava' : open.includes(k) ? 'air' : 'stone';
    return { name, position: p, boundingBox: name === 'stone' ? 'block' : 'empty', hardness: name === 'stone' ? 1.5 : 0 };
  };
  // Nearer the diagonal cell, which the old line check took.
  const bot = { blockAt, entity: { position: new Vec3(-3.5, 11, -3.5) } } as unknown as Bot;
  const r = lavaStandFor(bot, new Vec3(0, 10, 0));
  assert.ok(r, 'a stand');
  assert.equal(r!.dig, false);
  assert.deepEqual([r!.stand.x, r!.stand.y, r!.stand.z], [1, 11, 0], `straight beside the lava: ${r!.stand}`);
});
