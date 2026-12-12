import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { dryGround } from '../../src/skills/progression.js';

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
