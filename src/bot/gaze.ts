// Don't look endermen in the eye. An enderman turns on a player who looks at its head (the game
// checks the view direction against a narrow cone that gets narrower with distance), and the
// pathfinder walks with the head level, which at 20-40 blocks lines up with an enderman's eyes now
// and then. Players in the End look at the ground as they walk; so does the bot: any look that
// would meet an enderman's eyes is tipped down (or up) by just enough. Only the pitch changes, so
// walking directions and hits are not affected (the server doesn't check where a hit was looking).

import type { Bot } from 'mineflayer';
import type { Entity } from 'prismarine-entity';

/** An enderman that has turned on someone (the game's "creepy" flag: it shakes and screams). */
export function angry(bot: Bot, e: Entity): boolean {
  const keys = (bot.registry?.entitiesByName?.enderman as { metadataKeys?: string[] } | undefined)?.metadataKeys;
  const i = keys?.indexOf('creepy') ?? -1;
  return i >= 0 && (e.metadata as unknown[] | undefined)?.[i] === true;
}

/** Enderman eye height above its feet. */
const EYE = 2.55;

interface Eye {
  x: number;
  y: number;
  z: number;
}

/** Whether a view (yaw, pitch, mineflayer's convention) from `from` falls within the game's stare cone of one of `eyes` (with a margin). */
export function staresAt(from: Eye, yaw: number, pitch: number, eyes: Eye[]): boolean {
  const vx = -Math.sin(yaw) * Math.cos(pitch);
  const vy = Math.sin(pitch);
  const vz = -Math.cos(yaw) * Math.cos(pitch);
  for (const e of eyes) {
    const dx = e.x - from.x;
    const dy = e.y - from.y;
    const dz = e.z - from.z;
    const d = Math.hypot(dx, dy, dz);
    if (d < 0.5 || d > 64) continue;
    // The game's test is dot > 1 - 0.025 / d; allow about twice the cone for a smooth turn on the way.
    if ((vx * dx + vy * dy + vz * dz) / d > 1 - 0.06 / d) return true;
  }
  return false;
}

/** A pitch close to `pitch` that meets no enderman's eyes (the same pitch if it meets none). */
export function safePitch(from: Eye, yaw: number, pitch: number, eyes: Eye[]): number {
  if (!eyes.length || !staresAt(from, yaw, pitch, eyes)) return pitch;
  for (let step = 0.08; step <= 1.2; step += 0.08) {
    // Down first: looking at the ground ahead is what a walker does anyway.
    for (const p of [pitch - step, pitch + step]) {
      if (p < -Math.PI / 2 || p > Math.PI / 2) continue;
      if (!staresAt(from, yaw, p, eyes)) return p;
    }
  }
  return pitch;
}

const guarded = new WeakSet<Bot>();
/** bot.look as it was before the guard, for looking an enderman in the eye on purpose. */
const unguarded = new WeakMap<Bot, Bot['look']>();

/** The yaw and pitch (mineflayer's convention) from `from` to `to`. */
export function lookAngles(from: Eye, to: Eye): { yaw: number; pitch: number } {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  return { yaw: Math.atan2(-dx, -dz), pitch: Math.atan2(dy, Math.hypot(dx, dz)) };
}

/**
 * Look an enderman in the eye on purpose: it turns on the bot and comes to it (teleporting close),
 * which is how a player hunts them, instead of chasing one over rough ground it can step away from.
 */
export async function stareAt(bot: Bot, enderman: { position: Eye }): Promise<void> {
  const me = bot.entity.position;
  const { yaw, pitch } = lookAngles({ x: me.x, y: me.y + 1.62, z: me.z }, { x: enderman.position.x, y: enderman.position.y + EYE, z: enderman.position.z });
  await (unguarded.get(bot) ?? bot.look.bind(bot))(yaw, pitch, true);
}

export function installGazeGuard(bot: Bot): void {
  if (guarded.has(bot) || typeof bot.look !== 'function') return;
  guarded.add(bot);
  const look = bot.look.bind(bot);
  unguarded.set(bot, look);
  bot.look = (yaw: number, pitch: number, force?: boolean) => {
    const me = bot.entity?.position;
    if (!me) return look(yaw, pitch, force);
    const endermen = Object.values(bot.entities).filter((e) => e.name === 'enderman' && e.position.distanceTo(me) < 64);
    // One close enough to fight is already angry (or about to be): no point looking away.
    if (!endermen.length || endermen.some((e) => e.position.distanceTo(me) < 4)) return look(yaw, pitch, force);
    const eye = { x: me.x, y: me.y + 1.62, z: me.z };
    const eyes = endermen.map((e) => ({ x: e.position.x, y: e.position.y + EYE, z: e.position.z }));
    return look(yaw, safePitch(eye, yaw, pitch, eyes), force);
  };
}
