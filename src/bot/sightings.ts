// Where the bot has seen animals, kept for a while, as a player remembers "there were sheep by the
// river". A bot that needed wool or feathers explored at random for them, though it had walked past
// a flock ten minutes before (run 13 set the bed aside after three turns with no sheep in sight).
//
// Every 2 s the animals the server has sent (it sends those within its tracking range) are grouped
// by kind into spots 24 blocks across. A spot the bot comes back to and finds empty is dropped, and
// any spot is dropped after 20 minutes.
//
// Only animals in plain sight count, as for a player: the server sends them through rock too.
// Recording 45's bot, down a mine, went back for chickens "seen" at y 6 and y -29 and found none,
// then climbed 46 blocks after a cow on the surface 80 blocks over its head: four turns.

import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';

export interface Sighting {
  kind: string;
  pos: Vec3;
  dimension: string;
  /** Last time any of this kind was seen there (ms). */
  at: number;
  /** Most of this kind seen there at once. */
  count: number;
}

/** Kinds worth going back for: food, wool, feathers. */
export const SIGHTED_KINDS = ['cow', 'pig', 'sheep', 'chicken', 'rabbit', 'mooshroom', 'goat'];
export const FOOD_ANIMALS = ['cow', 'pig', 'sheep', 'chicken', 'rabbit', 'mooshroom'];

const SPOT = 24;
const KEEP_MS = 20 * 60_000;
const MAX_PER_KIND = 6;
/** Closer than this to a spot with none of its kind about: they have gone (or were eaten). */
const GONE_WITHIN = 16;

const lists = new WeakMap<Bot, Sighting[]>();

type Shaped = { name: string; position: Vec3; shapes: number[][] };
type Iter = { intersect: (shapes: number[][], pos: Vec3) => unknown };
type Raycast = (from: Vec3, dir: Vec3, range: number, matcher?: (b: Shaped, it: Iter) => unknown) => unknown;

/**
 * Nothing solid between the bot's eyes and the animal's middle or head. Leaves and glass are seen
 * through, as a player sees between the leaves. Exported for the tests.
 */
export function inPlainSight(bot: Bot, e: { position: Vec3; height?: number }): boolean {
  const raycast = (bot.world as unknown as { raycast?: Raycast } | undefined)?.raycast;
  if (typeof raycast !== 'function') return true;
  const eye = bot.entity.position.offset(0, 1.62, 0);
  const h = e.height ?? 1;
  const solid = (b: Shaped, it: Iter) => !/leaves|glass|_pane$/.test(b.name) && !!it.intersect(b.shapes, b.position);
  for (const f of [0.5, 0.9]) {
    const target = e.position.offset(0, h * f, 0);
    const dist = eye.distanceTo(target);
    if (dist < 1.5) return true;
    try {
      if (!raycast.call(bot.world, eye, target.minus(eye).normalize(), dist, solid)) return true;
    } catch {
      return true;
    }
  }
  return false;
}

export function dimensionName(bot: Bot): string {
  return String((bot.game as { dimension?: string } | undefined)?.dimension ?? 'overworld').replace(/^minecraft:/, '');
}

/** Fold the animals in view into the bot's spots. Exported for the tests; trackSightings calls it. */
export function recordSightings(bot: Bot, now = Date.now()): void {
  const me = bot.entity?.position;
  if (!me) return;
  const dim = dimensionName(bot);
  let list = lists.get(bot) ?? [];
  list = list.filter((s) => now - s.at < KEEP_MS);
  const seen = Object.values(bot.entities).filter(
    (e) => e !== bot.entity && e.name !== undefined && SIGHTED_KINDS.includes(e.name) && e.position && e.isValid !== false,
  );
  for (const e of seen.filter((o) => inPlainSight(bot, o))) {
    const kind = e.name!;
    const near = seen.filter((o) => o.name === kind && o.position.distanceTo(e.position) < SPOT).length;
    const spot = list.find((s) => s.kind === kind && s.dimension === dim && s.pos.distanceTo(e.position) < SPOT);
    if (spot) {
      spot.at = now;
      spot.count = Math.max(spot.count, near);
      // Follow the animals as they wander, a little at a time.
      spot.pos = spot.pos.scaled(0.8).plus(e.position.scaled(0.2));
    } else {
      list.push({ kind, pos: e.position.clone(), dimension: dim, at: now, count: near });
    }
  }
  // Back at a spot with none of its kind within sight of it: they are gone.
  list = list.filter(
    (s) =>
      s.dimension !== dim ||
      s.pos.distanceTo(me) > GONE_WITHIN ||
      now - s.at < 5000 ||
      seen.some((e) => e.name === s.kind && e.position.distanceTo(s.pos) < SPOT + 8),
  );
  // The newest few of each kind.
  const kept: Sighting[] = [];
  for (const kind of SIGHTED_KINDS) {
    kept.push(
      ...list
        .filter((s) => s.kind === kind)
        .sort((a, b) => b.at - a.at)
        .slice(0, MAX_PER_KIND),
    );
  }
  lists.set(bot, kept);
}

export function trackSightings(bot: Bot): void {
  const timer = setInterval(() => {
    try {
      recordSightings(bot);
    } catch {
      /* the next tick tries again */
    }
  }, 2000);
  timer.unref?.();
  bot.once('end', () => clearInterval(timer));
}

export function sightings(bot: Bot): Sighting[] {
  return lists.get(bot) ?? [];
}

/** The nearest remembered spot of any of these kinds in the bot's dimension, within `maxDistance`. */
export function nearestSighting(bot: Bot, kinds: string[], maxDistance = 400, skip: (s: Sighting) => boolean = () => false): Sighting | undefined {
  const me = bot.entity?.position;
  if (!me) return undefined;
  const dim = dimensionName(bot);
  return sightings(bot)
    .filter((s) => kinds.includes(s.kind) && s.dimension === dim && s.pos.distanceTo(me) <= maxDistance && !skip(s))
    .sort((a, b) => a.pos.distanceTo(me) - b.pos.distanceTo(me))[0];
}

/** Drop a spot (went there and found nothing). */
export function forgetSighting(bot: Bot, s: Sighting): void {
  lists.set(
    bot,
    sightings(bot).filter((o) => o !== s),
  );
}

/** "Animals seen lately" for the prompt: the nearest spot of each kind, out of sight now. */
export function describeSightings(bot: Bot, now = Date.now()): string {
  const me = bot.entity?.position;
  if (!me) return '';
  const lines: string[] = [];
  for (const kind of SIGHTED_KINDS) {
    const s = nearestSighting(bot, [kind], 1000);
    if (!s) continue;
    const d = Math.round(s.pos.distanceTo(me));
    if (d < 32) continue; // in sight: the observation lists those
    const mins = Math.round((now - s.at) / 60_000);
    const ago = mins < 1 ? 'just now' : `${mins} min ago`;
    const n = s.count > 1 ? `${s.count} ${plural(kind)}` : `a ${kind}`;
    lines.push(`- ${n} at (${Math.floor(s.pos.x)}, ${Math.floor(s.pos.y)}, ${Math.floor(s.pos.z)}), ${d} blocks away, ${ago}`);
  }
  if (!lines.length) return '';
  return `# Animals seen lately (goToSeen(kind) walks back to them)\n${lines.join('\n')}`;
}

function plural(kind: string): string {
  return kind === 'sheep' ? 'sheep' : `${kind}s`;
}
