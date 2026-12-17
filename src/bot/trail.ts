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

/**
 * Points kept in each dimension: 3600 blocks of walking. Each dimension its own, so that walking in
 * one does not wear away the trail in the other. Recording 85's bot died by a blaze spawner 1270
 * blocks from its portal in the Nether and spent 50 minutes in the Overworld making its gear again;
 * by the time it came back through the portal, that walking had pushed the first part of its Nether
 * trail (one list of 1200 for both) out, and the way back joined the trail 1275 blocks off.
 */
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
  let inDim = 0;
  for (const p of pts) if (p.dim === dim) inDim++;
  if (inDim > MAX_POINTS) pts.splice(pts.findIndex((p) => p.dim === dim), 1);
}

/** Record the bot's trail once a second for as long as it is connected. */
export function trackTrail(bot: Bot): void {
  const timer = setInterval(() => recordTrail(bot), 1000);
  bot.once('end', () => clearInterval(timer));
}

/**
 * The trail's points in a dimension up to a moment (a death), oldest first: from the last jump before
 * it on (more than 24 blocks across from one point to the next, a respawn or a teleport), so that the
 * way back does not run on along an older trail to where it ended and then leap.
 */
export function trailBefore(bot: Bot, until: number, dim: string): Vec3[] {
  const pts = (trails.get(bot) ?? []).filter((p) => p.at <= until && p.dim === dim).map((p) => p.pos);
  let i = pts.length - 1;
  while (i > 0 && Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.z - pts[i - 1]!.z) <= 24) i--;
  return pts.slice(Math.max(0, i));
}

/**
 * The way back along a trail to its end, from `from`: waypoints at most `spacing` apart. It joins
 * the trail where walking to it plus the trail from there is shortest, and cuts the trail's loops
 * (out to a cave and back) by jumping to the last later point within `spacing` of the current one.
 * `offWeight` is what a block across off the trail costs, in blocks along it: in the Nether, where
 * off the trail is through the rock, 3 (see trailHome), so that a winding way out to a fortress is
 * walked back, not cut by a new tunnel as long as the straight line.
 */
export function routeBack(trail: Vec3[], from: Vec3, spacing = 6, offWeight = 1): Vec3[] {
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
    const c = offWeight * Math.hypot(p.x - from.x, p.z - from.z) + 4 * Math.abs(p.y - from.y) + rest[i]!;
    if (c < best) {
      best = c;
      start = i;
    }
  }
  return followTrail(trail, start, spacing);
}

/** A trail point this near the place counts as being at it (see trailHome). */
export const HOME_NEAR = 12;
/** How far off the trail the walk to join it may be, the height between counted twice (see trailHome). */
export const HOME_JOIN = 40;

/**
 * The way home along a trail: from the bot, far from a place its trail passed by (in the Nether, its
 * portal), back along the trail to its latest point by the place, joined where the way off the trail
 * to it (counted three times over: dug, not walked) and the trail from there is shortest, its loops
 * cut, a waypoint every `spacing` blocks. Not through a point `avoid` marks (a crowd of blazes left
 * there), from the join on. Only when the place is 32 blocks or more off, and the way along the
 * trail no more than 1.75 times the straight line and 32 blocks more: walking its own tunnels and
 * bridges, a player goes back the way they came rather than dig a new tunnel. Recording 83's bot,
 * sent back for arrows 650 blocks from its portal, went straight there in 10 calls, digging some 600
 * netherrack, and used up every pickaxe it had or made on the way, stone ones from the cobbled
 * deepslate it carried and then a wooden one from its last logs (it came out at its portal at y -54
 * with no pickaxe and no wood). For its last 250 blocks it went 3 to 8 blocks beside and 12 to 18
 * under its own railed bridge from the way out, and built a second bridge under it over the lava sea. Undefined when there is no such way.
 */
export function trailHome(trail: Vec3[], from: Vec3, place: Vec3, avoid: (p: Vec3) => boolean = () => false, spacing = 6): Vec3[] | undefined {
  const straight = from.distanceTo(place);
  if (straight < 32) return undefined;
  let e = -1;
  for (let i = trail.length - 1; i >= 0; i--) {
    if (trail[i]!.distanceTo(place) <= HOME_NEAR) {
      e = i;
      break;
    }
  }
  if (e < 0) return undefined;
  // From the newest point back to the one by the place.
  const rev = trail.slice(e).reverse();
  const n = rev.length;
  if (n < 2) return undefined;
  // Trail length from each point on to the place, and whether the way on from it is clear.
  const rest = new Array<number>(n).fill(0);
  const clear = new Array<boolean>(n).fill(true);
  clear[n - 1] = !avoid(rev[n - 1]!);
  for (let i = n - 2; i >= 0; i--) {
    rest[i] = rest[i + 1]! + rev[i]!.distanceTo(rev[i + 1]!);
    clear[i] = clear[i + 1]! && !avoid(rev[i]!);
  }
  let start = -1;
  let best = Infinity;
  for (let i = 0; i < n; i++) {
    if (!clear[i]) continue;
    const p = rev[i]!;
    const off = Math.hypot(p.x - from.x, p.z - from.z) + 2 * Math.abs(p.y - from.y);
    if (off > HOME_JOIN) continue;
    const c = 3 * off + rest[i]!;
    if (c < best) {
      best = c;
      start = i;
    }
  }
  if (start < 0) return undefined;
  const along = from.distanceTo(rev[start]!) + rest[start]! + rev[n - 1]!.distanceTo(place);
  if (along > 1.75 * straight + 32) return undefined;
  const route = followTrail(rev, start, spacing);
  return route.length >= 2 ? route : undefined;
}

/** Waypoints along a trail from point `start` to its end, at most `spacing` apart, its loops cut. */
function followTrail(trail: Vec3[], start: number, spacing: number): Vec3[] {
  const n = trail.length;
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

/**
 * The trail since the bot last came into the dimension it is in (through a portal, or respawned),
 * oldest first: cut where the dimension changes or the trail jumps (more than 24 blocks across from
 * one point to the next, a respawn or a teleport).
 */
export function trailThisVisit(bot: Bot): Vec3[] {
  const pts = trails.get(bot) ?? [];
  const dim = dimensionName(bot);
  let i = pts.length;
  while (i > 0 && pts[i - 1]!.dim === dim && (i === pts.length || Math.hypot(pts[i]!.pos.x - pts[i - 1]!.pos.x, pts[i]!.pos.z - pts[i - 1]!.pos.z) <= 24)) i--;
  return pts.slice(i).map((p) => p.pos);
}

/** Where a walk along the bot's own trail last got to no waypoint at all, toward where, and when, by bot. */
const trailMisses = new WeakMap<object, { at: Vec3; target: Vec3; t: number }>();

/** Note that a walk along the bot's trail toward `target` got to no waypoint, the bot still about where it set off. */
export function noteTrailMiss(bot: Bot, target: Vec3, now = Date.now()): void {
  if (bot.entity?.position) trailMisses.set(bot, { at: bot.entity.position.clone(), target: target.clone(), t: now });
}

/**
 * Whether a walk along the bot's trail toward `target` got to no waypoint from where it stands (within
 * 3 blocks) in the last 10 minutes: then the straight way, not the same walk again. Recording 85's bot,
 * back for food 135 blocks from its portal, stood in a hole beside a lava pool while three calls of
 * travelTo each spent their 50 s failing the same three waypoints 3 to 12 blocks off its trail, and
 * left no time for a leg toward the portal: 0 blocks a call, until the planner moved it on.
 */
export function trailMissHere(bot: Bot, target: Vec3, now = Date.now()): boolean {
  const m = trailMisses.get(bot);
  return Boolean(m && now - m.t < 10 * 60_000 && m.target.distanceTo(target) < 4 && bot.entity?.position && bot.entity.position.distanceTo(m.at) <= 3);
}

/**
 * How a walk back along the bot's own trail ended: `keep` to go on with it in the next call, `miss`
 * to note it as not to be walked again from here (noteTrailMiss). Kept unless it got to the trail's
 * end (within 6 blocks), reached no waypoint, or ended on waypoints missed, three in a row or any
 * within 10 blocks of where it set off: the trail is shut there. Recording 88's bot, out of food 217
 * to 220 blocks from its portal (17 December, 07:24 to 07:33), reached 1 to 4 waypoints of the same
 * walk back of 327 to 332, then missed 2 or 3 and was 0 to 8 blocks on, in each of 9 calls in a row:
 * each waypoint reached kept the walk on for the next call.
 */
export function trailWalkEnd(w: { toEnd: number; done: number; missed: number; moved: number }): { keep: boolean; miss: boolean } {
  const atEnd = w.toEnd <= 6;
  const shut = !atEnd && (w.missed >= 3 || (w.missed > 0 && w.moved < 10));
  return { keep: !atEnd && w.done > 0 && !shut, miss: shut || (w.done === 0 && w.moved < 4) };
}

/**
 * The bot's earlier visits to the dimension it is in, newest first: each the trail from coming in to
 * leaving, cut where the dimension changes or the trail jumps (as trailThisVisit), this visit left out.
 */
export function trailEarlierVisits(bot: Bot): Vec3[][] {
  const pts = trails.get(bot) ?? [];
  const dim = dimensionName(bot);
  let i = pts.length;
  while (i > 0 && pts[i - 1]!.dim === dim && (i === pts.length || Math.hypot(pts[i]!.pos.x - pts[i - 1]!.pos.x, pts[i]!.pos.z - pts[i - 1]!.pos.z) <= 24)) i--;
  const visits: Vec3[][] = [];
  let cur: Vec3[] = [];
  for (let k = 0; k < i; k++) {
    const p = pts[k]!;
    const last = cur.at(-1);
    if (p.dim !== dim || (last && Math.hypot(p.pos.x - last.x, p.pos.z - last.z) > 24)) {
      if (cur.length) visits.push(cur);
      cur = [];
    }
    if (p.dim === dim) cur.push(p.pos);
  }
  if (cur.length) visits.push(cur);
  return visits.reverse();
}

/**
 * The way to a place along the trail of an earlier visit (see trailHome), either way along it: out the
 * way it went there, or back the way it came from there. Recording 85's bot came back into the Nether
 * after 50 minutes away with its fortress 1270 blocks off at the end of its own winding tunnel.
 */
export function trailEarlier(visits: Vec3[][], from: Vec3, place: Vec3, avoid: (p: Vec3) => boolean = () => false): Vec3[] | undefined {
  for (const v of visits) {
    const ways = [trailHome(v, from, place, avoid), trailHome(v.slice().reverse(), from, place, avoid)].filter((w): w is Vec3[] => Boolean(w));
    if (ways.length) return ways.reduce((a, b) => (b.length < a.length ? b : a));
  }
  return undefined;
}

/**
 * The way back along a trail toward a place, from `from`: from the trail's point nearest the bot to
 * its point nearest the place (the latest such point, within 4 blocks of the nearest), along the trail
 * walked backwards, its loops cut. Not joined where a straight walk off the trail would be shorter, as
 * routeBack does: this is for when the straight way goes nowhere. Undefined when the trail comes no
 * nearer the place than 24 blocks closer than `from` is.
 */
export function trailToward(trail: Vec3[], from: Vec3, place: Vec3, spacing = 6): Vec3[] | undefined {
  if (trail.length < 2) return undefined;
  const best = Math.min(...trail.map((p) => p.distanceTo(place)));
  if (best > from.distanceTo(place) - 24) return undefined;
  let k = trail.length - 1;
  while (trail[k]!.distanceTo(place) > best + 4) k--;
  const back = trail.slice(k).reverse();
  let start = 0;
  for (let i = 1; i < back.length; i++) if (back[i]!.distanceTo(from) < back[start]!.distanceTo(from)) start = i;
  const route = followTrail(back, start, spacing);
  return route.length >= 2 ? route : undefined;
}
