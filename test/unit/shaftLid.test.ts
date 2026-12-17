import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { shaftLid, shutIn } from '../../src/reflex/behaviours.js';

/**
 * A bot at the foot of a one-wide shaft 5 deep: its feet at y 59, the shaft open from 59 up to 63,
 * stone round it and under it, and open air from y 64 up. `open` makes more cells air.
 */
function shaftBot(creepers: Vec3[], open: (p: Vec3) => boolean = () => false, onGround = true): Bot {
  const entities: Record<number, unknown> = {};
  creepers.forEach((position, i) => (entities[10 + i] = { id: 10 + i, name: 'creeper', position }));
  return {
    entity: { position: new Vec3(0.5, 59, 0.5), onGround },
    entities,
    blockAt: (p: Vec3) => {
      const c = p.floored();
      const air = c.y >= 64 || (c.x === 0 && c.z === 0 && c.y >= 59) || open(c);
      return { name: air ? 'air' : 'stone', boundingBox: air ? 'empty' : 'block', position: c };
    },
  } as unknown as Bot;
}

test('shaftLid: a creeper up by the mouth of the shaft shuts it two over the head', () => {
  const l = shaftLid(shaftBot([new Vec3(3.5, 64, 0.5)]));
  assert.ok(l);
  assert.deepEqual(l.lid, new Vec3(0, 61, 0));
  assert.ok(Math.abs(l.dist - Math.hypot(3, 5)) < 1e-9);
  // Straight over the mouth, coming down: shut before it is on the bot.
  assert.ok(shaftLid(shaftBot([new Vec3(0.5, 63.2, 0.5)])));
});

test('shaftLid: no lid for a creeper that is not over the shaft or is already in it', () => {
  assert.equal(shaftLid(shaftBot([new Vec3(7.5, 64, 0.5)])), undefined, 'more than 6 off to the side');
  assert.equal(shaftLid(shaftBot([new Vec3(3.5, 58, 0.5)])), undefined, 'below the lid (in a cave beside)');
  assert.equal(shaftLid(shaftBot([new Vec3(0.5, 61.5, 0.5)])), undefined, 'already in the shaft over the lid cell');
  assert.equal(shaftLid(shaftBot([new Vec3(9.5, 64, 0.5)])), undefined, 'more than 10 blocks off');
  assert.equal(shaftLid(shaftBot([])), undefined, 'none');
});

test('shaftLid: only in a one-wide shaft, standing, with something to put the lid against', () => {
  const up = [new Vec3(3.5, 64, 0.5)];
  assert.equal(shaftLid(shaftBot(up, (p) => p.x === 1 && p.z === 0 && p.y === 59)), undefined, 'open at the feet on one side');
  assert.equal(shaftLid(shaftBot(up, (p) => p.x === 0 && p.z === 1 && p.y === 60)), undefined, 'open at the head on one side');
  assert.equal(shaftLid(shaftBot(up, () => false, false)), undefined, 'not on the ground');
  // A room-high space over the head: nothing beside the lid cell to put it against.
  assert.equal(shaftLid(shaftBot(up, (p) => p.y === 61 && Math.abs(p.x) <= 1 && Math.abs(p.z) <= 1)), undefined);
});

test('shutIn: walls at feet and head on all four sides and a block two over the head', () => {
  assert.equal(shutIn(shaftBot([])), false, 'open shaft');
  const lidded = shaftBot([]);
  const air = lidded.blockAt.bind(lidded);
  (lidded as unknown as { blockAt: (p: Vec3) => unknown }).blockAt = (p: Vec3) =>
    p.floored().equals(new Vec3(0, 61, 0)) ? { name: 'cobblestone', boundingBox: 'block', position: p.floored() } : air(p);
  assert.equal(shutIn(lidded), true);
});
