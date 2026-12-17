// Entity speeds as the game sends them. Since 1.21.9 the server sends an entity's speed (in the spawn
// and motion packets) as a packed vector already in blocks a tick ('lpVec3'). mineflayer 4.39 still
// divides it by 8000, as it did the old whole-number speeds, so every speed it reads on 26.1 is 8000
// times too small. The bot's own knock-back comes the same way: a zombie's hit sent it 0.22 blocks a
// tick sideways and 0.28 up, and a probe bot was carried 0.00 blocks by it, where a player is knocked
// about a block. A bot that is never knocked back fights at an edge as no player can, so its speed is
// set from the packet as the game's own client sets it. (An explosion's knock comes in its own packet,
// which mineflayer reads right.) Other entities' speeds come right too: a fireball or arrow read as
// standing still, so each one spawned within 24 blocks counted as aimed at the bot (see aimedAt).
import type { Bot } from 'mineflayer';
import minecraftData from 'minecraft-data';

type Speed = { x: number; y: number; z: number };
type SpeedPacket = { entityId: number; velocity?: Speed };

/** Does this version send entity speeds packed, in blocks a tick (1.21.9 and on)? */
export function sendsPackedSpeeds(version: string): boolean {
  try {
    const types = (minecraftData(version) as unknown as { protocol?: { play?: { toClient?: { types?: Record<string, unknown> } } } }).protocol?.play?.toClient?.types;
    return JSON.stringify(types?.packet_entity_velocity ?? '').includes('lpVec3');
  } catch {
    return false;
  }
}

/**
 * Set entity speeds (the bot's own too) from spawn and motion packets at the scale the game sends.
 * mineflayer puts its own packet handlers on the bot at 'inject_allowed', just after createBot hands
 * the bot back; these go on after them, so they have the last word. (Put on at once, as at first, they
 * ran before mineflayer's, which then set the speed 8000 times too small again: on a test server a
 * zombie's hit still carried the bot 0.00 blocks.)
 */
export function fixPackedSpeeds(bot: Bot): void {
  const install = () => {
    const client = bot._client as unknown as { on: (ev: string, f: (p: SpeedPacket) => void) => void };
    let packed: boolean | undefined;
    const set = (p: SpeedPacket) => {
      const v = p.velocity;
      if (!v || !Number.isFinite(v.x) || !Number.isFinite(v.y) || !Number.isFinite(v.z)) return;
      packed ??= sendsPackedSpeeds(bot.version);
      if (!packed) return;
      const e = bot.entity?.id === p.entityId ? bot.entity : bot.entities?.[p.entityId];
      e?.velocity?.set(v.x, v.y, v.z);
    };
    client.on('spawn_entity', set);
    client.on('entity_velocity', set);
  };
  // The entities plugin makes bot.entities: once it is there, mineflayer's handlers are on.
  if ((bot as { entities?: unknown }).entities) install();
  else (bot as unknown as { once: (ev: string, f: () => void) => void }).once('inject_allowed', install);
}
