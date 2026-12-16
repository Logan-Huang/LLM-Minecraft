import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { fireballerNear, railSides } from '../../src/skills/progression.js';

/** A bridge one wide along x at y 40 (feet at 41), over air down to y 30, and rock at x <= 0. */
function world(extra: Array<[number, number, number]> = []) {
  const solid = new Set(extra.map(([x, y, z]) => `${x},${y},${z}`));
  for (let x = 1; x <= 6; x++) solid.add(`${x},40,0`);
  return {
    blockAt(p: Vec3) {
      const key = `${p.x},${p.y},${p.z}`;
      const rock = p.x <= 0 && p.y <= 40;
      return { name: solid.has(key) || rock ? 'netherrack' : 'air', boundingBox: solid.has(key) || rock || p.y < 30 ? 'block' : 'empty' };
    },
  };
}

test('both sides of a bridge cell over a deep drop want rails, across the way it goes', () => {
  const bot = world() as never;
  const east = new Vec3(1, 0, 0);
  const sides = railSides(bot, new Vec3(3, 41, 0), east).map((v) => `${v.x},${v.y},${v.z}`).sort();
  assert.deepEqual(sides, ['3,41,-1', '3,41,1']);
  // Going south, the sides are east and west: the bridge's own next and last cells (floor under
  // them) are no drop, so none.
  assert.deepEqual(railSides(bot, new Vec3(3, 41, 0), new Vec3(0, 0, 1)).map(String), []);
});

test('a side with a rail, a block at head level, or ground within 5 below wants none', () => {
  const east = new Vec3(1, 0, 0);
  // A rail already at (3, 41, 1); a block at head level at (3, 42, -1).
  assert.deepEqual(railSides(world([[3, 41, 1], [3, 42, -1]]) as never, new Vec3(3, 41, 0), east), []);
  // Ground 4 below one side (a ledge at y 37): only the other side.
  const s = railSides(world([[3, 37, 1]]) as never, new Vec3(3, 41, 0), east).map((v) => `${v.x},${v.y},${v.z}`);
  assert.deepEqual(s, ['3,41,-1']);
  // On the rock at the shore: none.
  assert.deepEqual(railSides(world() as never, new Vec3(-1, 41, 0), east), []);
});

test('rails only with a blaze within 32 or a ghast within 64, seen or not', () => {
  const at = (entities: Array<{ name: string; x: number }>) =>
    ({ entity: { position: new Vec3(0, 41, 0) }, entities: Object.fromEntries(entities.map((e, i) => [i, { name: e.name, position: new Vec3(e.x, 41, 0) }])) }) as never;
  assert.equal(fireballerNear(at([])), false);
  assert.equal(fireballerNear(at([{ name: 'blaze', x: 26 }])), true);
  assert.equal(fireballerNear(at([{ name: 'blaze', x: 40 }])), false);
  assert.equal(fireballerNear(at([{ name: 'ghast', x: 60 }])), true);
  assert.equal(fireballerNear(at([{ name: 'wither_skeleton', x: 5 }])), false);
});
