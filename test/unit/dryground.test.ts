import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { dryGround, overWater } from '../../src/skills/progression.js';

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

test('overWater: on the ice of a frozen lake, yes; on the grass beside it, no', () => {
  const bot = snowyBot('snow');
  assert.equal(overWater(bot), true);
  (bot.entity as { position: Vec3 }).position = new Vec3(4.5, 64, 0.5);
  assert.equal(overWater(bot), false);
});
