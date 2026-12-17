// Riders sit on their mounts. A vanilla server sends a rider's turns but never its position (the
// client puts it on its mount each tick), so mineflayer leaves a rider where it got on. Recording
// 88's bot went from full health to dead in 25 s under a zombie's hits with no reflex to fight or
// flee it until the last 4 s: the zombie stood, as far as the bot knew, where it had got on, while
// the nearest mob at each hit was a chicken 0.2 to 2 blocks off (a baby zombie riding a chicken). Here a rider's position follows its mount's, as
// the game client places it: half the mount's height up (a baby zombie on a chicken sits 0.35 up).
// mineflayer also never takes a rider off when it gets down (its passenger list is only added to),
// so a rider no longer in a mount's list is let go here, and its own moves count again.

import type { Bot } from 'mineflayer';
import type { Entity } from 'prismarine-entity';

type Mount = Entity & { passengers?: Entity[]; height?: number };

/** Off its mount, as mineflayer leaves an entity that gets down. */
const unseat = (r: Entity) => delete (r as { vehicle?: unknown }).vehicle;

/** Puts the riders of `mount` (and theirs, for a stack) on it. */
export function seatRiders(bot: Bot, mount: Mount, depth = 0): void {
  if (depth > 4 || !mount?.position) return;
  for (const rider of (mount.passengers ?? []) as Mount[]) {
    if (!rider?.position || rider === bot.entity) continue;
    rider.position.x = mount.position.x;
    rider.position.y = mount.position.y + (mount.height ?? 1) * 0.5;
    rider.position.z = mount.position.z;
    seatRiders(bot, rider, depth + 1);
  }
}

export function trackRiders(bot: Bot): void {
  const client = (bot as unknown as { _client?: { on(ev: string, fn: (p: { entityId: number; passengers: number[] }) => void): void } })._client;
  client?.on('set_passengers', ({ entityId, passengers }) => {
    const mount = bot.entities[entityId] as Mount | undefined;
    if (!mount) return;
    const now = passengers.map((id) => bot.entities[id] as Mount | undefined).filter((e): e is Mount => Boolean(e));
    for (const old of (mount.passengers ?? []) as Mount[]) if (!now.includes(old) && old.vehicle === mount) unseat(old);
    mount.passengers = now;
    for (const r of now) r.vehicle = mount;
    seatRiders(bot, mount);
  });
  bot.on('entityMoved', (e: Entity) => {
    if ((e as Mount).passengers?.length) seatRiders(bot, e as Mount);
  });
  // A mount gone (killed, or out of sight) leaves its riders on foot, moved by their own packets.
  bot.on('entityGone', (e: Entity) => {
    for (const r of ((e as Mount).passengers ?? []) as Mount[]) if (r.vehicle === e) unseat(r);
  });
}
