// Aiming a thrown or shot projectile (snowball, egg, arrow) at a point, the way a player learns to:
// higher for far targets, because it drops on the way. Simulates the game's own per-tick physics.

export interface Projectile {
  /** Launch speed in blocks per tick. */
  speed: number;
  /** Fall per tick per tick. */
  gravity: number;
  /** Velocity kept each tick (air drag). */
  drag: number;
}

export const SNOWBALL: Projectile = { speed: 1.5, gravity: 0.03, drag: 0.99 };
export const ARROW: Projectile = { speed: 3.0, gravity: 0.05, drag: 0.99 };

export interface Arc {
  /** Pitch in radians, up is positive. */
  pitch: number;
  /** Ticks until it passes closest to the target. */
  ticks: number;
  /** How close it passes, in blocks. */
  miss: number;
  /** Where it is (horizontal distance, height) after each tick, up to the target. */
  path: Array<[number, number]>;
}

function fly(p: Projectile, a: number, dist: number, dy: number): Arc {
  let x = 0;
  let y = 0;
  let vx = Math.cos(a) * p.speed;
  let vy = Math.sin(a) * p.speed;
  let miss = Infinity;
  let at = 0;
  const path: Array<[number, number]> = [];
  for (let t = 1; t <= 200; t++) {
    const x0 = x;
    const y0 = y;
    x += vx;
    y += vy;
    vx *= p.drag;
    vy = vy * p.drag - p.gravity;
    path.push([x, y]);
    // Closest approach along this tick's flight, not just where it ends: an arrow covers 3 blocks a tick.
    const sx = x - x0;
    const sy = y - y0;
    const k = Math.max(0, Math.min(1, ((dist - x0) * sx + (dy - y0) * sy) / (sx * sx + sy * sy || 1)));
    const m = Math.hypot(x0 + k * sx - dist, y0 + k * sy - dy);
    if (m < miss) {
      miss = m;
      at = t;
    }
    if (x > dist + 2 || (vy < 0 && y < dy - 4)) break;
  }
  return { pitch: a, ticks: at, miss, path: path.slice(0, at) };
}

/**
 * Every way of hitting a point `dist` blocks away horizontally and `dy` blocks up with a projectile
 * launched with `p` from height 0: usually a flat shot and a high lob, flattest first, each at the
 * pitch that passes closest to the point. Empty when nothing passes within `tolerance` blocks.
 */
export function solveArcs(p: Projectile, dist: number, dy: number, tolerance = 0.6): Arc[] {
  const arcs: Arc[] = [];
  let run: Arc | undefined;
  for (let deg = -60; deg <= 85; deg += 0.25) {
    const arc = fly(p, (deg * Math.PI) / 180, dist, dy);
    if (arc.miss <= tolerance) {
      if (!run || arc.miss < run.miss) run = arc;
    } else if (run) {
      arcs.push(run);
      run = undefined;
    }
  }
  if (run) arcs.push(run);
  return arcs;
}

/** The flatter arc onto a point (see solveArcs), or undefined when out of range. */
export function solvePitch(p: Projectile, dist: number, dy: number, tolerance = 0.6): Arc | undefined {
  return solveArcs(p, dist, dy, tolerance)[0];
}

/**
 * Wait until the server has the bot's latest look. mineflayer's `look(yaw, pitch, true)` returns
 * at once, but the new rotation goes out with the next physics tick's position packet; anything
 * the server aims by the rotation it holds (a stack tossed, a bow let go) goes the old way if it is
 * sent first. Thrown straight after a look, stacks of junk flew along the look before it (steeply
 * down at the bot's feet, after digging) and were picked back up; at 30 degrees down, after a pause,
 * one landed 2 blocks out as aimed. 'physicsTick' fires before that tick's packet, so two of them.
 */
export async function lookSent(bot: { once?: (event: string, cb: () => void) => unknown; removeListener?: (event: string, cb: () => void) => unknown }, timeoutMs = 200): Promise<void> {
  if (typeof bot.once !== 'function') return;
  for (let i = 0; i < 2; i++) {
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        bot.removeListener?.('physicsTick', done);
        resolve();
      }, timeoutMs);
      bot.once!('physicsTick', done);
    });
  }
}

/**
 * Place a block on top of `below` (the block under the bot, mid-jump) with the look snapped, not
 * turned. mineflayer's placeBlock looks at the top face's centre first and, unforced, turns the head
 * 0.15 rad a tick until it gets there; over that centre the yaw is the angle of a near-zero offset,
 * anything up to half a turn away, and a second's turning put the place packet out after the bot had
 * landed back in the cell: the server refused the first block of most pillars (feet 1.17 over the
 * cell, nothing in the way), and two wither skeletons walked into the cell while it tried again.
 */
export async function placeUnderFeet(
  bot: { placeBlock: (ref: never, face: never) => Promise<void> },
  below: { position: { offset: (x: number, y: number, z: number) => unknown } },
  up: unknown,
): Promise<void> {
  return placeSnapped(bot, below, up);
}

/**
 * Place a block against `face` of `ref` with the look snapped there (see placeUnderFeet): for a block
 * put mid-jump, as under the feet against the side of a block beside them.
 */
export async function placeSnapped(bot: { placeBlock: (ref: never, face: never) => Promise<void> }, ref: unknown, face: unknown): Promise<void> {
  const withOptions = (bot as unknown as { _placeBlockWithOptions?: (ref: unknown, face: unknown, o: object) => Promise<void> })._placeBlockWithOptions;
  if (typeof withOptions === 'function') return withOptions.call(bot, ref, face, { swingArm: 'right', forceLook: true });
  return bot.placeBlock(ref as never, face as never);
}
