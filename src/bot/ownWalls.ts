/**
 * The blocks of walls the bot put up round itself (the reflexes' walls: see boxIn), remembered where
 * they went, as a player knows which blocks on a bridge are the ones they put there. Walls the reflexes
 * take down again go back in the bag; walls the agent's own code digs its way out of are left standing
 * (see codeDug in reflex/index.ts), most of their blocks with them. Recording 87's bot, walled in four
 * times on its own bridge toward a fortress by ghasts and blazes in sight, left 10 to 12 blocks at
 * each place and had none at the bridge's end, 26 blocks short of the fortress; the way back to rock
 * was shut by the east side of the walls it had left 70 blocks back, and it stood there 8 minutes.
 *
 * A block counts while what stands there has the name it had when it went up: once dug, or turned
 * into something else, it is forgotten.
 */
import { Vec3 } from 'vec3';

type BlockLike = { name: string; boundingBox?: string } | null;
type BotLike = { blockAt(p: Vec3): BlockLike; game?: { dimension?: unknown } };
type Rec = { x: number; y: number; z: number; name: string; dim: string };

const MAX = 512;
const walls = new WeakMap<object, Map<string, Rec>>();
const dimOf = (bot: BotLike) => String(bot.game?.dimension ?? '');
const key = (dim: string, x: number, y: number, z: number) => `${dim}:${x},${y},${z}`;

/** A block of a wall the bot has just put up at `p` (already in place). */
export function noteOwnWall(bot: BotLike, p: Vec3): void {
  const b = bot.blockAt(p);
  if (!b || b.boundingBox !== 'block') return;
  let m = walls.get(bot);
  if (!m) walls.set(bot, (m = new Map()));
  const dim = dimOf(bot);
  const [x, y, z] = [Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)];
  const k = key(dim, x, y, z);
  m.delete(k);
  m.set(k, { x, y, z, name: b.name, dim });
  while (m.size > MAX) m.delete(m.keys().next().value!);
}

/** Whether `p` holds a block of the bot's own walls still (in the world it has loaded). */
export function ownWallAt(bot: BotLike, p: Vec3): boolean {
  const m = walls.get(bot);
  if (!m?.size) return false;
  const k = key(dimOf(bot), Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));
  const r = m.get(k);
  if (!r) return false;
  const b = bot.blockAt(p);
  if (!b) return false;
  if (b.name !== r.name || b.boundingBox !== 'block') {
    m.delete(k);
    return false;
  }
  return true;
}

/** The blocks of the bot's own walls still standing within `r` of `c`. */
export function ownWallsNear(bot: BotLike, c: Vec3, r: number): Vec3[] {
  const m = walls.get(bot);
  if (!m?.size) return [];
  const dim = dimOf(bot);
  const out: Vec3[] = [];
  for (const w of [...m.values()]) {
    if (w.dim !== dim) continue;
    const p = new Vec3(w.x, w.y, w.z);
    if (p.offset(0.5, 0.5, 0.5).distanceTo(c) <= r && ownWallAt(bot, p)) out.push(p);
  }
  return out;
}
