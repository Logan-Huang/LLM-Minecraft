import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import { deepDropAt, edgeAhead } from '../../src/bot/edge.js';

/** A world from a function of the block position to a name ('air' and the like are empty). */
function world(name: (p: Vec3) => string) {
  return (p: Vec3) => {
    const n = name(p);
    return { name: n, boundingBox: /air|lava|water|portal|torch/.test(n) ? 'empty' : 'block' };
  };
}

// A pillar top at x 66, y 91 (the bot stands at y 92) over the lava sea at y 31 and below; netherrack
// stretches east from x 67 at y 91.
const sea = world((p) => (p.y <= 31 ? 'lava' : p.y === 91 && p.x >= 66 ? 'netherrack' : 'air'));

test('deepDropAt: off the west side of a pillar over the lava sea is a deep drop; east along the floor is not', () => {
  assert.equal(deepDropAt(sea, { x: 65.5, z: 569.5 }, 92, 3), true);
  assert.equal(deepDropAt(sea, { x: 67.5, z: 569.5 }, 92, 3), false);
});

test('edgeAhead: walking west at the pillar edge is caught before the step; walking east is not', () => {
  const at = new Vec3(66.5, 92, 569.5);
  assert.equal(edgeAhead(sea, at, { x: -1, z: 0 }, 3), true);
  assert.equal(edgeAhead(sea, at, { x: 1, z: 0 }, 3), false);
});

test('deepDropAt: a drop the pathfinder may take (3 blocks), or more when allowed, is no edge', () => {
  const ledge = world((p) => (p.y === 63 && p.x < 10 ? 'stone' : p.y === 60 ? 'stone' : p.y === 55 ? 'stone' : 'air'));
  // From y 64 on the ledge, x 10 drops to the floor at y 60: a fall of 3.
  assert.equal(deepDropAt(ledge, { x: 10.5, z: 0.5 }, 64, 3), false);
  // With the floor at y 60 gone, the next is at y 55: a fall of 8, allowed only when the pathfinder may drop 8.
  const deeper = world((p) => (p.y === 63 && p.x < 10 ? 'stone' : p.y === 55 ? 'stone' : 'air'));
  assert.equal(deepDropAt(deeper, { x: 10.5, z: 0.5 }, 64, 3), true);
  assert.equal(deepDropAt(deeper, { x: 10.5, z: 0.5 }, 64, 8), false);
});

test('deepDropAt: water breaks a fall, a wall or a step up is no drop, and lava at any depth is', () => {
  const pool = world((p) => (p.y === 40 ? 'water' : p.y === 63 && p.x < 10 ? 'stone' : 'air'));
  assert.equal(deepDropAt(pool, { x: 10.5, z: 0.5 }, 64, 3), true, 'water 23 below is past the drop the pathfinder takes');
  const shallow = world((p) => (p.y === 62 ? 'water' : p.y === 63 && p.x < 10 ? 'stone' : 'air'));
  assert.equal(deepDropAt(shallow, { x: 10.5, z: 0.5 }, 64, 3), false);
  const wall = world((p) => (p.y <= 63 || p.x >= 10 ? 'stone' : 'air'));
  assert.equal(deepDropAt(wall, { x: 10.5, z: 0.5 }, 64, 3), false);
  const hot = world((p) => (p.y === 62 ? 'lava' : p.y === 63 && p.x < 10 ? 'stone' : 'air'));
  assert.equal(deepDropAt(hot, { x: 10.5, z: 0.5 }, 64, 3), true, 'a step down into lava');
});

test('deepDropAt: an End portal over the stronghold lava pool is a way in, not an edge', () => {
  const room = world((p) => (p.y === 40 && p.x >= 10 ? 'end_portal' : p.y < 40 && p.x >= 10 ? 'lava' : p.y === 40 ? 'stone_bricks' : 'air'));
  // Stepping from the frame (y 41 feet) onto the portal blocks at y 40.
  assert.equal(deepDropAt(room, { x: 10.5, z: 0.5 }, 41, 3), false);
});
