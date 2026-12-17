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

/** What a player sees across: air, and the fluids and fires the Nether's caverns are full of. */
const OPEN_CELL = /^(air|cave_air|void_air|lava|water|fire|soul_fire)$/;
const FACES = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 1, 0), new Vec3(0, -1, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];

/** The open face of the block at `p` turned most toward `eye`, if any. */
function openFace(bot: Bot, p: Vec3, eye: Vec3): Vec3 | undefined {
  const toEye = eye.minus(p.offset(0.5, 0.5, 0.5));
  let best: Vec3 | undefined;
  let bestDot = 0;
  for (const n of FACES) {
    const dot = n.x * toEye.x + n.y * toEye.y + n.z * toEye.z;
    if (dot <= bestDot) continue;
    const b = bot.blockAt(p.plus(n));
    if (b && OPEN_CELL.test(b.name)) {
      best = n;
      bestDot = dot;
    }
  }
  return best;
}

/** Whether the block at `p` has a face open to the air (or lava, or fire) turned toward the bot's eyes. */
export function facesBot(bot: Bot, p: Vec3): boolean {
  const me = bot.entity?.position;
  return !!me && openFace(bot, p, me.offset(0, 1.62, 0)) !== undefined;
}

/**
 * What the bot sees looking at the block at `p`: `p` itself when one of its faces is open to the air
 * (or lava, or fire) toward the bot's eyes and nothing solid is between the eyes and that face (leaves
 * and glass are seen through); another block of `ids` when the ray catches that one first (the edge
 * of the wall in front); else undefined. With no world to look through (unit tests), `p`.
 */
export function sightOf(bot: Bot, p: Vec3, ids: number[] = []): Vec3 | undefined {
  const me = bot.entity?.position;
  if (!me) return undefined;
  const eye = me.offset(0, 1.62, 0);
  const n = openFace(bot, p, eye);
  if (!n) return undefined;
  const raycast = (bot.world as unknown as { raycast?: Raycast } | undefined)?.raycast;
  if (typeof raycast !== 'function') return p;
  // At the middle of the open face: the ray comes to the block through that face. (A point just
  // inside it, as at first, put the ray through the next block of a tunnel wall: ore in the wall
  // beside the bot, seen at a slant, hid behind the stone next to it.)
  const target = p.offset(0.5 + n.x * 0.5, 0.5 + n.y * 0.5, 0.5 + n.z * 0.5);
  const dist = eye.distanceTo(target);
  const solid = (b: Shaped, it: Iter) => !/leaves|glass|_pane$/.test(b.name) && !!it.intersect(b.shapes, b.position);
  try {
    const hit = raycast.call(bot.world, eye, target.minus(eye).normalize(), dist + 0.5, solid) as { position?: Vec3; type?: number } | null;
    if (hit?.position && hit.position.equals(p)) return p;
    if (hit?.position && hit.type !== undefined && ids.includes(hit.type)) return hit.position.floored();
  } catch {
    return p;
  }
  return undefined;
}

/**
 * The nearest of these blocks that a player standing where the bot is would see (see sightOf).
 * bot.findBlocks finds blocks through rock, as no player can: recording 86's bot had a fortress "in
 * sight" 103 blocks off behind netherrack.
 *
 * `keep` filters the blocks looked at (say, not those by ground already walked). Up to `tries` of
 * them are looked for, the nearest half first, then the rest spread over those farther off.
 */
export function blockInSight(
  bot: Bot,
  ids: number[],
  range: number,
  opts: { count?: number; tries?: number; keep?: (p: Vec3) => boolean } = {},
): Vec3 | undefined {
  const me = bot.entity?.position;
  if (!me) return undefined;
  const eye = me.offset(0, 1.62, 0);
  const found = bot
    .findBlocks({
      matching: ids,
      maxDistance: range,
      count: opts.count ?? 300,
      useExtraInfo: (b: { position: Vec3 }) => (!opts.keep || opts.keep(b.position)) && openFace(bot, b.position, eye) !== undefined,
    })
    .sort((a, b) => a.distanceTo(me) - b.distanceTo(me));
  if (!found.length) return undefined;
  const tries = opts.tries ?? 48;
  const near = Math.min(found.length, Math.ceil(tries / 2));
  const order = found.slice(0, near);
  const rest = found.slice(near);
  const spread = Math.min(rest.length, tries - near);
  for (let i = 0; i < spread; i++) order.push(rest[Math.floor((i * rest.length) / spread)]!);
  for (const p of order) {
    const seen = sightOf(bot, p, ids);
    if (seen) return seen;
  }
  return undefined;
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

/**
 * Where killBlazes last walked a fortress over and found no blaze spawner (its "Walked this fortress
 * over" failure), kept 30 minutes: the prompt says so beside the saved fortress, and the plans look
 * on elsewhere rather than walk back to it. Recording 89's bot, sent off 111 blocks for another
 * fortress, walked back to the one it had just walked over at its next turn, 13 times in 30 minutes.
 */
const fortressDone = new WeakMap<object, { p: Vec3; at: number }>();
export const FORTRESS_DONE_MS = 30 * 60_000;
/** Ground within this many blocks across of where the walk-over ended counts as walked over. */
export const FORTRESS_DONE_RANGE = 128;

export function markFortressDone(bot: object, p: Vec3, now = Date.now()): void {
  fortressDone.set(bot, { p: p.clone(), at: now });
}

/** When the fortress ground at `p` was last walked over with no spawner found, if lately. */
export function fortressDoneAt(bot: object, p: { x: number; z: number }, now = Date.now()): number | undefined {
  const d = fortressDone.get(bot);
  if (!d || now - d.at >= FORTRESS_DONE_MS) return undefined;
  return Math.hypot(d.p.x - p.x, d.p.z - p.z) <= FORTRESS_DONE_RANGE ? d.at : undefined;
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
