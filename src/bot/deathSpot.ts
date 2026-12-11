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
  /**
   * Died under water (drowned): the top of the water over the spot. What was dropped floats up
   * there, and going back down to the bottom for it is how a bot nearly drowned a second time.
   */
  surface?: Vec3;
}

const WET = new Set(['water', 'bubble_column', 'seagrass', 'tall_seagrass', 'kelp', 'kelp_plant']);

/** The last water block straight above `pos` (pos itself counts), or undefined if pos is dry. */
export function waterSurfaceAbove(bot: Bot, pos: Vec3): Vec3 | undefined {
  let p = pos.floored();
  if (!WET.has(bot.blockAt(p)?.name ?? '')) return undefined;
  for (let i = 0; i < 64 && WET.has(bot.blockAt(p.offset(0, 1, 0))?.name ?? ''); i++) p = p.offset(0, 1, 0);
  return p;
}

/**
 * Water filled to a roof of rock over its top (a flooded cave): drops there sink under the roof
 * instead of floating up to air, and going back for them is a dive with no air to come up to.
 */
export function underRock(bot: Bot, surface: Vec3): boolean {
  const above = bot.blockAt(surface.offset(0, 1, 0)) as { name?: string; boundingBox?: string } | null;
  return Boolean(above && above.boundingBox === 'block' && !WET.has(above.name ?? ''));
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
