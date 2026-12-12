// Where the bot has been lately: a point every few blocks it walks, so that it can go back the way it
// came, as a player retraces their steps down their own stairs to the mine they died in. A path from
// the surface to a spot 60 blocks underground is more than the pathfinder can plan in one go, but
// along the bot's own tunnels it is a string of short walks with nothing to dig.

import type { Bot } from 'mineflayer';
import type { Vec3 } from 'vec3';
import { dimensionName } from './sightings.js';

export interface TrailPoint {
  at: number;
  pos: Vec3;
  dim: string;
}

const MAX_POINTS = 1200;
const trails = new WeakMap<Bot, TrailPoint[]>();

/** Add the bot's position to its trail if it is standing somewhere 3 or more blocks from the last point. */
export function recordTrail(bot: Bot, now = Date.now()): void {
  const e = bot.entity;
  if (!e || bot.health <= 0) return;
  let pts = trails.get(bot);
  if (!pts) trails.set(bot, (pts = []));
  // Standing points only: not mid-jump or mid-fall, where nobody could stand again.
  if (!e.onGround && !(e as unknown as { isInWater?: boolean }).isInWater) return;
  const dim = dimensionName(bot);
  const last = pts.at(-1);
  if (last && last.dim === dim && last.pos.distanceTo(e.position) < 3) return;
  pts.push({ at: now, pos: e.position.clone(), dim });
  if (pts.length > MAX_POINTS) pts.splice(0, pts.length - MAX_POINTS);
}

/** Record the bot's trail once a second for as long as it is connected. */
export function trackTrail(bot: Bot): void {
  const timer = setInterval(() => recordTrail(bot), 1000);
  bot.once('end', () => clearInterval(timer));
}

/** The trail's points in a dimension up to a moment (a death), oldest first. */
export function trailBefore(bot: Bot, until: number, dim: string): Vec3[] {
  return (trails.get(bot) ?? []).filter((p) => p.at <= until && p.dim === dim).map((p) => p.pos);
}

/**
 * The way back along a trail to its end, from `from`: waypoints at most `spacing` apart. It joins
 * the trail where walking to it plus the trail from there is shortest, and cuts the trail's loops
 * (out to a cave and back) by jumping to the last later point within `spacing` of the current one.
 */
export function routeBack(trail: Vec3[], from: Vec3, spacing = 6): Vec3[] {
  const n = trail.length;
  if (!n) return [];
  // Trail length from each point to the end.
  const rest = new Array<number>(n).fill(0);
  for (let i = n - 2; i >= 0; i--) rest[i] = rest[i + 1]! + trail[i]!.distanceTo(trail[i + 1]!);
  let start = 0;
  let best = Infinity;
  for (let i = 0; i < n; i++) {
    // Off the trail, every block of height means digging a stair step, so it costs 4 blocks of
    // walking: from 100 blocks off, the top of the bot's stairs beats the bottom, 60 blocks down.
    const p = trail[i]!;
    const c = Math.hypot(p.x - from.x, p.z - from.z) + 4 * Math.abs(p.y - from.y) + rest[i]!;
    if (c < best) {
      best = c;
      start = i;
    }
  }
  const route = [trail[start]!];
  let j = start;
  while (j < n - 1) {
    let k = j + 1;
    for (let m = n - 1; m > j + 1; m--) {
      if (trail[m]!.distanceTo(trail[j]!) <= spacing) {
        k = m;
        break;
      }
    }
    route.push(trail[k]!);
    j = k;
  }
  return route;
}
