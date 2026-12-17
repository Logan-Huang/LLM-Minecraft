import { createRequire } from 'node:module';
import { Vec3 } from 'vec3';

/**
 * Reach for the pathfinder's look-at goal, measured from the eyes, as a player's.
 *
 * mineflayer-pathfinder's GoalLookAtBlock ends a walk where a face of the block is in sight and
 * within reach (4.5). Its reach test, though, measures from the cell the feet are in to a point 1.6
 * over the block's corner: from the feet up to the block's top, where it means the eyes to the
 * block. A block over the head comes out 3.2 blocks further off than it is, and one below 2.7 nearer.
 * A log 3 over the feet, 1.4 over the eyes, came out at 4.6, out of reach from every cell, so no
 * walk ever ended under it: side run 18's bot, at its first tree, stood in the trunk's own column
 * after taking the three logs at its feet and head and searched 20 s for a spot to take the fourth
 * from ("no way" twice, 202 and 201 plans), then gave the tree up with 3 logs of 6.
 *
 * The test here measures from the eyes in the cell (its middle, at the goal's eye height) to the
 * block's middle, as `withinReach` in the skills does, and keeps the face check: a ray from the eyes
 * to the middle of a face turned toward them must hit this block and nothing before it, within reach.
 * Collect walks (mineflayer-collectblock) and GoalMineAt both end on it.
 */
const require = createRequire(import.meta.url);

type Node = { x: number; y: number; z: number };
type RayHit = { position: Vec3 } | null | undefined;
type LookGoal = {
  pos: Vec3;
  reach: number;
  entityHeight: number;
  world: { raycast(from: Vec3, dir: Vec3, range: number): RayHit };
};

/** In reach and in sight from the eyes of a bot standing in `node`'s cell. */
export function lookAtBlockEnd(goal: LookGoal, node: Node): boolean {
  const eye = new Vec3(node.x + 0.5, node.y + goal.entityHeight, node.z + 0.5);
  const mid = goal.pos.offset(0.5, 0.5, 0.5);
  if (eye.distanceTo(mid) > goal.reach) return false;
  for (const axis of ['y', 'x', 'z'] as const) {
    const d = eye[axis] - mid[axis];
    // The eyes level with this face's slab of the block: the face is edge-on, not in sight.
    if (Math.abs(d) <= 0.5) continue;
    const face = mid.clone();
    face[axis] += Math.sign(d) * 0.5;
    const hit = goal.world.raycast(eye, face.minus(eye).normalize(), goal.reach);
    if (hit && hit.position.equals(goal.pos)) return true;
  }
  return false;
}

let installed = false;

/** Puts `lookAtBlockEnd` in place of GoalLookAtBlock's own end test (and so of every goal built on it). */
export function installLookReach(): void {
  if (installed) return;
  installed = true;
  const { goals } = require('mineflayer-pathfinder') as { goals: { GoalLookAtBlock: { prototype: { isEnd(node: Node): boolean } } } };
  goals.GoalLookAtBlock.prototype.isEnd = function (this: LookGoal, node: Node) {
    return lookAtBlockEnd(this, node);
  };
}
