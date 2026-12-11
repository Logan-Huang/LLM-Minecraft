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
