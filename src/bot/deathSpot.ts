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
  /**
   * Died in a dangerous place on the far side of a portal ("swarmed by 2 wither skeletons and a blaze"):
   * the items there do not age while the bot is away, so they are kept for when it has a sword and
   * armour again, not given up. Kept here, as the danger zone itself is forgotten after 15 minutes.
   */
  danger?: string;
  /** How long the dropped items have been ticking (ageing towards their despawn), in ms. */
  aged?: number;
  /** When `aged` was last brought up to date. */
  checkedAt?: number;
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

/** A player's simulation distance in chunks (the vanilla default; a server may set less). */
const TICK_CHUNKS = 10;
/** About how far off, in blocks, a player keeps dropped items ageing. */
export const TICK_RANGE = TICK_CHUNKS * 16;

function dimensionName(bot: Bot): string {
  return String(bot.game?.dimension ?? 'overworld').replace(/^minecraft:/, '');
}

/**
 * Whether items lying at the spot age now. An item counts towards its despawn only while its chunk
 * ticks: within a player's simulation distance, in the same dimension (or in the Overworld's spawn
 * chunks, which may tick with nobody there). Away in another dimension, or far off, the 5 minutes
 * stand still. Recording 40 burned to death in the Nether with its diamond pickaxe, iron armour,
 * bucket and flint and steel, respawned in the Overworld at night and waited the night out there;
 * 7 minutes on it called them despawned ("Too late") and started over with wood, though the clock
 * on them had stopped when it left the Nether.
 */
export function itemsTicking(spot: Pick<DeathSpot, 'pos' | 'dimension'>, dimension: string, pos: Vec3 | undefined, worldSpawn?: Vec3): boolean {
  const chunks = (a: { x: number; z: number }, b: { x: number; z: number }) =>
    Math.max(Math.abs(Math.floor(a.x / 16) - Math.floor(b.x / 16)), Math.abs(Math.floor(a.z / 16) - Math.floor(b.z / 16)));
  if (spot.dimension === 'overworld' && worldSpawn && chunks(spot.pos, worldSpawn) <= 4) return true;
  return Boolean(pos) && dimension === spot.dimension && chunks(spot.pos, pos!) <= TICK_CHUNKS;
}

/**
 * Whether the items lying at the spot stand still now: the bot in another dimension, or out of their
 * tick range (and the spot out of the spawn chunks). Then a dangerous place is one to come back to
 * with a sword and armour, not one to give up on.
 */
export function itemsWaiting(bot: Bot, spot: Pick<DeathSpot, 'pos' | 'dimension'>): boolean {
  return !itemsTicking(spot, dimensionName(bot), bot.entity?.position, (bot as { spawnPoint?: Vec3 }).spawnPoint);
}

/** Bring the age of the dropped items up to now; called on every reflex tick (the gap counts as now). */
export function ageDeathSpot(bot: Bot, now = Date.now()): void {
  const spot = spots.get(bot);
  if (!spot) return;
  const last = spot.checkedAt ?? spot.at;
  const spawn = (bot as { spawnPoint?: Vec3 }).spawnPoint;
  if (itemsTicking(spot, dimensionName(bot), bot.entity?.position, spawn)) spot.aged = (spot.aged ?? 0) + Math.max(0, now - last);
  spot.checkedAt = now;
}

/** How long the dropped items have left before they despawn, in ms (0 with no death spot). */
export function itemTimeLeft(bot: Bot, now = Date.now()): number {
  ageDeathSpot(bot, now);
  const spot = spots.get(bot);
  return spot ? ITEM_LIFETIME_MS - (spot.aged ?? 0) : 0;
}

// The Nether's common blocks too: recording 50's bot, killed a second time with netherrack, wart
// blocks, magma and quartz on it, set off back through the portal for them.
const JUNK = /^(dirt|coarse_dirt|cobblestone|cobbled_deepslate|stone|andesite|diorite|granite|tuff|calcite|gravel|sand|red_sand|netherrack|basalt|smooth_basalt|blackstone|soul_sand|soul_soil|magma_block|quartz|glowstone_dust|(?:crimson|warped)_(?:nylium|roots|fungus|stem)|(?:nether|warped)_wart_block|shroomlight|nether_sprouts|(?:weeping|twisting)_vines|(?:cracked_)?polished_blackstone_bricks?|polished_blackstone(?:_brick)?_(?:stairs|slab|wall)|gilded_blackstone|leaf_litter|short_grass|rotten_flesh|bone|string|arrow|stick|flint|gunpowder|spider_eye|feather|.*_leaves|.*_sapling|.*_seeds|.*_flower|dandelion|poppy|moss_block|mossy_cobblestone|clay_ball)$/;

/** Common stuff a player wouldn't walk back for. */
export function junk(name: string): boolean {
  return JUNK.test(name);
}

/** What a fresh start makes in a minute: worth less than any gear left at an earlier death. */
const STARTER = /^(wooden_\w+|\w+_planks|\w+_log|crafting_table|torch|dirt)$/;

/** Anything in a bag worth walking back for, past common blocks and a fresh start's wood. */
export function worthFetching(inv: Record<string, number>): boolean {
  return Object.entries(inv).some(([n, c]) => c > 0 && !junk(n) && !STARTER.test(n));
}
