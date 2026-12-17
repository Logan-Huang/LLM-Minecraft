import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import pathfinderPkg from 'mineflayer-pathfinder';
import { GoalMineAt } from '../../src/skills/base.js';
import { lookAtBlockEnd } from '../../src/bot/lookReach.js';

const { goals } = pathfinderPkg;

/** Full blocks at `solid`, air elsewhere; the raycast marches the ray in short steps. */
function world(solid: Vec3[]) {
  const keys = new Set(solid.map((p) => p.toString()));
  return {
    raycast(from: Vec3, dir: Vec3, range: number) {
      for (let t = 0; t <= range; t += 0.01) {
        const p = from.plus(dir.scaled(t)).floored();
        if (keys.has(p.toString())) return { position: p };
      }
      return null;
    },
  };
}

test('a log 3 over the feet is in reach from under it in the trunk column (side run 18)', () => {
  // The three logs at the feet and head and just over the head are taken; the bot stands where the
  // lowest was, on the dirt under the trunk.
  const log = new Vec3(0, 71, 0);
  const w = world([log, new Vec3(0, 72, 0), new Vec3(0, 67, 0)]);
  const at = { x: 0, y: 68, z: 0 };
  assert.equal(new goals.GoalLookAtBlock(log, w as never).isEnd(at as never), true, 'look-at goal');
  assert.equal(new GoalMineAt(log, w as never).isEnd(at as never), true, 'GoalMineAt');
  // Three off to the side under it, and a log 4 over the feet: in reach too.
  assert.equal(lookAtBlockEnd({ pos: log, reach: 4.5, entityHeight: 1.6, world: w }, { x: 3, y: 68, z: 0 }), true, 'three off');
  const high = new Vec3(0, 72, 0);
  assert.equal(lookAtBlockEnd({ pos: high, reach: 4.5, entityHeight: 1.6, world: world([high]) }, at), true, '4 over the feet');
});

test('out of reach far below, and out of sight behind another block', () => {
  const at = { x: 0, y: 68, z: 0 };
  // 4 below the feet down an open shaft: 5.1 from the eyes to its middle.
  const deep = new Vec3(0, 64, 0);
  assert.equal(lookAtBlockEnd({ pos: deep, reach: 4.5, entityHeight: 1.6, world: world([deep]) }, at), false, '4 below');
  // 3 below: 4.1 off, its top 3.6 under the eyes.
  const below = new Vec3(0, 65, 0);
  assert.equal(lookAtBlockEnd({ pos: below, reach: 4.5, entityHeight: 1.6, world: world([below]) }, at), true, '3 below');
  // A log 2 off at head height with a block between, and nothing over or under to see it by.
  const hidden = new Vec3(2, 69, 0);
  const w = world([hidden, new Vec3(1, 69, 0), new Vec3(2, 70, 0), new Vec3(2, 68, 0), new Vec3(2, 69, 1), new Vec3(2, 69, -1)]);
  assert.equal(lookAtBlockEnd({ pos: hidden, reach: 4.5, entityHeight: 1.6, world: w }, at), false, 'behind a block');
  // Far off level: 5 blocks along.
  const far = new Vec3(5, 69, 0);
  assert.equal(lookAtBlockEnd({ pos: far, reach: 4.5, entityHeight: 1.6, world: world([far]) }, at), false, '5 along');
});
