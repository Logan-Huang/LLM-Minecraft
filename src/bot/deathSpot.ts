// Where the bot last died, so a skill can go back for the dropped items (they despawn 5 minutes after death).

import type { Bot } from 'mineflayer';
import type { Vec3 } from 'vec3';

export interface DeathSpot {
  at: number;
  pos: Vec3;
  dimension: string;
  /** Items that cannot be got back: burned in lava, fell into the void. */
  lostForGood?: string;
  /** What was in the inventory before death, by item name. */
  items: Record<string, number>;
}

const spots = new WeakMap<Bot, DeathSpot>();

export function setDeathSpot(bot: Bot, spot: DeathSpot): void {
  spots.set(bot, spot);
}

export function deathSpot(bot: Bot): DeathSpot | undefined {
  return spots.get(bot);
}

export function clearDeathSpot(bot: Bot): void {
  spots.delete(bot);
}

/** Dropped items despawn 6000 ticks after they drop; leave a margin for the walk back. */
export const ITEM_LIFETIME_MS = 5 * 60_000;
