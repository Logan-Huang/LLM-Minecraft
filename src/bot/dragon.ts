// Where the ender dragon's parts are, as the server places them, and where they hurt.
//
// The dragon is a big entity (16 by 8) that a player can't hit; what a player hits are its parts,
// each with its own box and id (the dragon's id plus one for the head, two for the neck, three for
// the body, and so on). A hit on the head does full damage, on any other part a quarter of it plus
// one. Its head and neck also hurt whoever touches them (their boxes grown by a block), sitting or
// flying, whenever it isn't itself just hurt; its wings push whoever is near them about, and hurt
// only while it flies.
//
// Each part's box is lined up with the world's axes, not with the way the dragon faces: the neck's
// box is three blocks across, grown by one each way that is five, and on a dragon facing
// north-east its corner comes to within about a block and a half of its middle.

import type { Bot } from 'mineflayer';
import type { Entity } from 'prismarine-entity';
import { Vec3 } from 'vec3';

export interface Box {
  min: Vec3;
  max: Vec3;
}

/** Phases the game calls sitting (flaming, scanning, roaring): it breathes fire, arrows bounce off. */
export const SITTING = new Set([5, 6, 7]);
export const CHARGING = 8;
export const LANDING = 3;
export const TAKEOFF = 4;
/** Circling the island; strafing: flying at the player to fire a fireball, back to circling once fired. */
export const HOLDING = 0;
export const STRAFING = 1;

/** The phase the server sends in the dragon's entity data (16), or undefined when it hasn't. */
export function dragonPhase(dragon: Entity): number | undefined {
  const md = (dragon as unknown as { metadata?: unknown[] }).metadata;
  const v = Array.isArray(md) ? md[16] : undefined;
  return typeof v === 'number' && v >= 0 && v <= 10 ? v : undefined;
}

/** The way its head points, from its yaw as mineflayer gives it (the head is 6.5 blocks out). */
export function headDir(yaw: number): { x: number; z: number } {
  return { x: Math.sin(yaw), z: Math.cos(yaw) };
}

const box = (c: { x: number; z: number }, half: number, y0: number, h: number): Box => ({
  min: new Vec3(c.x - half, y0, c.z - half),
  max: new Vec3(c.x + half, y0 + h, c.z + half),
});

/**
 * The head (1 by 1), neck (3 by 3) and body (5 by 3) boxes of a dragon at `d` whose head points
 * along `fwd`. Sitting, the head and neck hang a block lower than its middle. Flying, the head's
 * height varies with how it climbs or dives; `dy` widens their boxes up and down by that much.
 */
export function dragonParts(d: Vec3, fwd: { x: number; z: number }, sitting: boolean, dy = sitting ? 0 : 2): { head: Box; neck: Box; body: Box } {
  const p = sitting ? -1 : 0;
  const at = (k: number) => ({ x: d.x + fwd.x * k, z: d.z + fwd.z * k });
  const head = box(at(6.5), 0.5, d.y + p - dy, 1 + 2 * dy);
  const neck = box(at(5.5), 1.5, d.y + p - dy, 3 + 2 * dy);
  const body = box(at(0.5), 2.5, d.y, 3);
  return { head, neck, body };
}

export function grow(b: Box, by: number): Box {
  return { min: b.min.offset(-by, -by, -by), max: b.max.offset(by, by, by) };
}

/** How far a point (an eye) is from a box: 0 inside it. */
export function gap(p: Vec3, b: Box): number {
  const c = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  return p.distanceTo(new Vec3(c(p.x, b.min.x, b.max.x), c(p.y, b.min.y, b.max.y), c(p.z, b.min.z, b.max.z)));
}

/** The middle of a box, to look at. */
export function middle(b: Box): Vec3 {
  return b.min.plus(b.max).scaled(0.5);
}

/** Does a player standing with feet at `feet` (0.6 across, 1.8 high) overlap the box, `margin` to spare (`up` up and down)? */
export function overlaps(feet: Vec3, b: Box, margin = 0, up = margin): boolean {
  const h = 0.3 + margin;
  return feet.x - h < b.max.x && feet.x + h > b.min.x && feet.z - h < b.max.z && feet.z + h > b.min.z && feet.y - up < b.max.y && feet.y + 1.8 + up > b.min.y;
}

/** Where its head and neck hurt: their boxes grown by a block. */
export function hurtZones(parts: { head: Box; neck: Box }): Box[] {
  return [grow(parts.head, 1), grow(parts.neck, 1)];
}

/** Would a player standing at `feet` be touched by the head or neck? */
export function touched(feet: Vec3, parts: { head: Box; neck: Box }, margin = 0.4): boolean {
  return hurtZones(parts).some((z) => overlaps(feet, z, margin));
}

/**
 * Out of reach of the dragon's head and neck whichever way it turns (it turns to face a player near
 * it before it breathes): below them all, a player whose head is under two blocks below the dragon's
 * middle (the empty exit portal under the perch is a block lower than the ground round it, the body
 * in reach overhead); or right under its middle, nearer it than the neck's box comes on any side
 * (5.5 out, 2.8 across with the player's own half, its corner nearest on a slant: about 1.5 blocks).
 */
export function clearOfHead(feet: Vec3, d: Vec3, margin = 0.15): boolean {
  if (feet.y + 1.8 + margin <= d.y - 2) return true;
  return Math.hypot(feet.x - d.x, feet.z - d.z) <= 5.5 - 2.8 * Math.SQRT2 - margin;
}

/** Its phases on the fountain, or coming down onto it (approach, landing) or just rising off it. */
export function atPerch(phase: number | undefined): boolean {
  return phase !== undefined && (phase === 2 || phase === LANDING || phase === TAKEOFF || SITTING.has(phase));
}

/**
 * The top bedrock of the End's fountain, in the column at x 0, z 0 where the dragon perches, from
 * the blocks the bot has: undefined out of the End, or with that column not loaded.
 */
export function fountainTop(bot: Bot): number | undefined {
  if (String(bot.game?.dimension ?? '').replace(/^minecraft:/, '') !== 'the_end') return undefined;
  for (let y = 120; y >= 1; y--) {
    const b = bot.blockAt(new Vec3(0, y, 0));
    if (!b) return undefined;
    if (b.name === 'bedrock') return y;
  }
  return undefined;
}

/**
 * Could the head or neck of a dragon sitting on the fountain (`top` the y of its top bedrock) touch
 * a player standing at `feet`, whichever way it turns? It sits with its middle level with that top
 * or a block over it (see fightDragon), and turns to face a player near it: its head comes 6.5
 * blocks out, its box grown by a block, so a ring round the fountain out to about 9 blocks. Right
 * under its middle, and well down below its head, are clear.
 */
export function inPerchReach(feet: Vec3, top: number, margin = 0.5): boolean {
  for (const y of [top, top + 1]) {
    const d = new Vec3(0.5, y, 0.5);
    if (clearOfHead(feet, d, margin) || feet.y >= d.y + 3 + margin) continue;
    if (Math.hypot(feet.x - d.x, feet.z - d.z) <= 6.5 + 1.5 * Math.SQRT2 + 0.3 + margin) return true;
  }
  return false;
}

/**
 * Where on a part to aim from an eye: the point of its box nearest the eye, a little inside it,
 * if nothing solid is in the way of that line (a player's look stops at the first block, even a
 * torch); else its middle, if that line is clear; else nowhere.
 */
export function aimPoint(eye: Vec3, b: Box, clear: (from: Vec3, to: Vec3) => boolean): Vec3 | undefined {
  const c = (v: number, lo: number, hi: number) => Math.max(lo + 0.2, Math.min(hi - 0.2, v));
  const near = new Vec3(c(eye.x, b.min.x, b.max.x), c(eye.y, b.min.y, b.max.y), c(eye.z, b.min.z, b.max.z));
  if (clear(eye, near)) return near;
  const mid = middle(b);
  return clear(eye, mid) ? mid : undefined;
}

/**
 * The ways its head may point, sitting: the way its yaw says, and a fifth of a right angle (18
 * degrees) either side of it; and while it scans or roars (it turns to face a player near it, and the
 * yaw seen lags), the way to the bot too, and either side of that. Flying, the yaw's way alone.
 */
export function headWays(d: { position: Vec3; yaw: number }, phase: number | undefined, me: Vec3 | undefined): Array<{ x: number; z: number }> {
  const f = headDir(d.yaw);
  if (phase === undefined || !SITTING.has(phase)) return [f];
  const ways = [f];
  const r = me ? Math.hypot(me.x - d.position.x, me.z - d.position.z) : 0;
  if (me && phase !== 5 && r > 1) ways.push({ x: (me.x - d.position.x) / r, z: (me.z - d.position.z) / r });
  const turn = (w: { x: number; z: number }, a: number) => ({ x: w.x * Math.cos(a) - w.z * Math.sin(a), z: w.x * Math.sin(a) + w.z * Math.cos(a) });
  return ways.flatMap((w) => [w, turn(w, 0.314), turn(w, -0.314)]);
}

/**
 * A path cost for spots where the dragon's head or neck would touch a player, so walks to and from
 * the perch go round them. Read at most every 150 ms (a path search asks about thousands of spots).
 * Sitting, for each way its head may point (see headWays): the tenth late chain's bot, 16 blocks
 * out as the dragon sat down and turned to it, walked in for the pit under its middle in a straight
 * line through its head (three hits in 2 s through iron, 18.4 health to 9.1). In the
 * perch-approach-wide check the code before this was hit on the way in in 2 runs of 3, this in none.
 */
export function dragonCost(bot: Bot, cost = 60): (x: number, y: number, z: number) => number {
  let seen = { at: 0, zones: [] as Box[] };
  return (x, y, z) => {
    if (Date.now() - seen.at > 150) {
      const me = bot.entity?.position;
      const d = Object.values(bot.entities ?? {}).find((e) => e.name === 'ender_dragon' && me && Math.hypot(e.position.x - me.x, e.position.z - me.z) < 40);
      const ph = d ? dragonPhase(d) : undefined;
      const sitting = ph !== undefined && SITTING.has(ph);
      seen = { at: Date.now(), zones: d ? headWays(d, ph, me).flatMap((w) => hurtZones(dragonParts(d.position, w, sitting))) : [] };
    }
    if (!seen.zones.length) return 0;
    const feet = new Vec3(x + 0.5, y, z + 0.5);
    return seen.zones.some((zb) => overlaps(feet, zb, 0.5, 0.1)) ? cost : 0;
  };
}
