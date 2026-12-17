/**
 * The step up a low lip, as the game itself takes it.
 *
 * The bot moves by prismarine-physics, client side, and the pathfinder plans its moves by the same
 * physics (see the jump tests in edge.ts). Its step up, unlike the game's, measures the head room for
 * the step over the bot's own spot only: it lifts the bot the whole 0.6 the step allows there, then
 * moves it on. Under a ceiling two blocks over the step, a lift of 0.6 puts the head into the ceiling
 * and the move is refused, even where the step itself is an eighth of a block. The game lifts the bot
 * just onto the top of the step's block and moves it on under the ceiling (Entity.collide, which tries
 * the heights of the block tops in reach, lowest first). Recording 87's bot stood on soul sand (feet 7/8
 * up its cell) with netherrack beside it an eighth higher and a netherrack ceiling two blocks over that:
 * each walk east along its own trail, with a tunnel leg among them, stood still for three minutes, and
 * the pathfinder, whose walking and jumping tests all said no, held the forward key up.
 *
 * Here, when a tick on the ground ends against something and a block top in reach stands no more than
 * the step height above the feet, the tick is taken again from that top with nothing to fall, and kept
 * if it gets the bot further across and onto the top; else the tick stands as the physics made it.
 */
import { Vec3 } from 'vec3';

type Shape = number[];
export type WorldLike = { getBlock(p: Vec3): { position: Vec3; shapes: Shape[] } | null | undefined };
type State = {
  pos: Vec3;
  vel: Vec3;
  onGround: boolean;
  isInWater: boolean;
  isInLava: boolean;
  isCollidedHorizontally: boolean;
  isCollidedVertically: boolean;
  control?: Record<string, boolean>;
};
export type PhysicsLike = {
  simulatePlayer(s: State, world: WorldLike): State;
  stepHeight?: number;
  playerHalfWidth?: number;
  playerHeight?: number;
};

/** What a tick changes on a state, besides the position and the speed. */
const FIELDS = ['onGround', 'isInWater', 'isInLava', 'isInWeb', 'isCollidedHorizontally', 'isCollidedVertically', 'jumpTicks', 'jumpQueued', 'elytraFlying', 'fireworkRocketDuration', 'levitation'];
/** How far round the bot's feet a step's block may stand: past a sprint's move in one tick. */
const REACH = 0.35;
const EPS = 1e-7;

type Snap = { pos: Vec3; vel: Vec3; rest: Record<string, unknown> };
function snap(s: State): Snap {
  const r = s as unknown as Record<string, unknown>;
  return { pos: s.pos.clone(), vel: s.vel.clone(), rest: Object.fromEntries(FIELDS.map((k) => [k, r[k]])) };
}
function restore(s: State, v: Snap): void {
  s.pos.set(v.pos.x, v.pos.y, v.pos.z);
  s.vel.set(v.vel.x, v.vel.y, v.vel.z);
  Object.assign(s, v.rest);
}

type Box = [number, number, number, number, number, number];
/** The collision boxes of the blocks in a region, in world coordinates. */
function boxesIn(world: WorldLike, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): Box[] {
  const out: Box[] = [];
  const c = new Vec3(0, 0, 0);
  for (c.y = Math.floor(y0) - 1; c.y <= Math.floor(y1); c.y++) {
    for (c.z = Math.floor(z0); c.z <= Math.floor(z1); c.z++) {
      for (c.x = Math.floor(x0); c.x <= Math.floor(x1); c.x++) {
        const b = world.getBlock(c);
        if (!b) continue;
        for (const s of b.shapes) out.push([s[0]! + b.position.x, s[1]! + b.position.y, s[2]! + b.position.z, s[3]! + b.position.x, s[4]! + b.position.y, s[5]! + b.position.z]);
      }
    }
  }
  return out;
}

/**
 * The heights over the feet at `pos` of the block tops a step could go onto: tops within `reach`
 * round the bot's feet, above them by no more than `step`, lowest first.
 */
export function stepHeights(world: WorldLike, pos: { x: number; y: number; z: number }, step = 0.6, half = 0.3, reach = REACH): number[] {
  const w = half + reach;
  const hs = new Set<number>();
  for (const b of boxesIn(world, pos.x - w, pos.y, pos.z - w, pos.x + w, pos.y + step, pos.z + w)) {
    if (b[3] <= pos.x - w || b[0] >= pos.x + w || b[5] <= pos.z - w || b[2] >= pos.z + w) continue;
    const h = b[4] - pos.y;
    if (h > EPS && h <= step + EPS) hs.add(Math.round(h * 1e6) / 1e6);
  }
  return [...hs].sort((a, b) => a - b);
}

/** Whether the bot's box at feet `pos` is clear of every block. */
export function boxClear(world: WorldLike, pos: { x: number; y: number; z: number }, half = 0.3, height = 1.8): boolean {
  for (const b of boxesIn(world, pos.x - half, pos.y, pos.z - half, pos.x + half, pos.y + height, pos.z + half)) {
    if (b[3] > pos.x - half + EPS && b[0] < pos.x + half - EPS && b[4] > pos.y + EPS && b[1] < pos.y + height - EPS && b[5] > pos.z - half + EPS && b[2] < pos.z + half - EPS) return false;
  }
  return true;
}

/** Whether a block top stands right under the feet of the bot's box at `pos`. */
function standsOn(world: WorldLike, pos: { x: number; y: number; z: number }, half = 0.3): boolean {
  for (const b of boxesIn(world, pos.x - half, pos.y - 0.5, pos.z - half, pos.x + half, pos.y, pos.z + half)) {
    if (Math.abs(b[4] - pos.y) < 1e-5 && b[3] > pos.x - half + EPS && b[0] < pos.x + half - EPS && b[5] > pos.z - half + EPS && b[2] < pos.z + half - EPS) return true;
  }
  return false;
}

const WRAPPED = Symbol('stepUp');

/** Puts the game's step up into a physics engine's tick (for the bot's own moves and the pathfinder's tests). */
export function installStepUp(physics: PhysicsLike): void {
  const p = physics as PhysicsLike & { [WRAPPED]?: boolean };
  if (p[WRAPPED]) return;
  p[WRAPPED] = true;
  const orig = physics.simulatePlayer;
  const step = physics.stepHeight ?? 0.6;
  const half = physics.playerHalfWidth ?? 0.3;
  const height = physics.playerHeight ?? 1.8;
  physics.simulatePlayer = (s: State, world: WorldLike): State => {
    const c = s.control;
    if (!c || !(c.forward || c.back || c.left || c.right) || c.jump || !s.onGround || s.isInWater || s.isInLava) return orig(s, world);
    const before = snap(s);
    orig(s, world);
    if (!s.isCollidedHorizontally) return s;
    const moved = Math.hypot(s.pos.x - before.pos.x, s.pos.z - before.pos.z);
    const after = snap(s);
    for (const h of stepHeights(world, before.pos, step, half)) {
      const top = before.pos.offset(0, h, 0);
      if (!boxClear(world, top, half, height)) continue;
      restore(s, before);
      s.pos.y = top.y;
      s.vel.y = 0;
      orig(s, world);
      if (Math.hypot(s.pos.x - before.pos.x, s.pos.z - before.pos.z) > moved + 1e-4 && Math.abs(s.pos.y - top.y) < 1e-5 && standsOn(world, s.pos, half)) {
        s.onGround = true;
        s.isCollidedVertically = true;
        return s;
      }
    }
    restore(s, after);
    return s;
  };
}
