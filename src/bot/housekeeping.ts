// Small chores a player does without thinking (the ideas behind Wurst's AutoArmor and AutoDrop):
// put on armour that is better than what is worn, and drop junk when the inventory is almost full,
// so that useful drops are not left lying on the ground because there is no room for them.

import type { Bot } from 'mineflayer';
import type { Item } from 'prismarine-item';
import { Vec3 } from 'vec3';
import { ARMOR_SLOTS, ARMOR_TIERS } from './gear.js';

const WORN_SLOT: Record<string, number> = { head: 5, torso: 6, legs: 7, feet: 8 };
const tierOf = (name: string | undefined) => (name ? ARMOR_TIERS.indexOf(name.split('_')[0]!) : -1);

/** Armour in the inventory that beats what is worn in its slot (lower tier index is better). */
export function armourUpgrades(bot: Bot): Array<{ item: Item; dest: 'head' | 'torso' | 'legs' | 'feet' }> {
  const out: Array<{ item: Item; dest: 'head' | 'torso' | 'legs' | 'feet' }> = [];
  const items = bot.inventory.items();
  for (const [piece, dest] of ARMOR_SLOTS) {
    const candidates = items.filter((i) => i.name.endsWith(`_${piece}`) && tierOf(i.name) >= 0);
    if (!candidates.length) continue;
    const best = candidates.sort((a, b) => tierOf(a.name) - tierOf(b.name))[0]!;
    const worn = bot.inventory.slots[WORN_SLOT[dest]!]?.name;
    if (!worn || tierOf(best.name) < tierOf(worn)) out.push({ item: best, dest });
  }
  return out;
}

/** Put on every armour upgrade (and a shield in the off-hand). Returns what was put on. */
export async function wearBest(bot: Bot): Promise<string[]> {
  const done: string[] = [];
  for (const { item, dest } of armourUpgrades(bot)) {
    await bot.equip(item, dest);
    done.push(item.name);
  }
  const shield = bot.inventory.items().find((i) => i.name === 'shield');
  if (shield && bot.inventory.slots[45]?.name !== 'shield') {
    await bot.equip(shield, 'off-hand');
    done.push('shield');
  }
  return done;
}

/** Free slots in the main inventory and hotbar. */
export function freeSlots(bot: Bot): number {
  let n = 0;
  for (let i = bot.inventory.inventoryStart; i < bot.inventory.inventoryEnd; i++) if (!bot.inventory.slots[i]) n++;
  return n;
}

/** Never worth carrying. */
const ALWAYS_JUNK = new Set(['poisonous_potato', 'dead_bush', 'wheat_seeds', 'beetroot_seeds', 'pumpkin_seeds', 'melon_seeds', 'tall_grass', 'short_grass', 'fern']);
/** Worth some, not stacks of: how many to keep. */
const KEEP: Record<string, number> = {
  dirt: 32,
  coarse_dirt: 0,
  rooted_dirt: 0,
  gravel: 16,
  sand: 8,
  red_sand: 0,
  andesite: 0,
  diorite: 0,
  granite: 0,
  tuff: 0,
  calcite: 0,
  cobbled_deepslate: 64,
  cobblestone: 128,
  netherrack: 64,
  rotten_flesh: 8,
  spider_eye: 0,
  bone: 8,
  arrow: 128,
  flint: 8,
  clay_ball: 0,
  kelp: 0,
  seagrass: 0,
};
const isFlowerOrSapling = (n: string) => /_sapling$|^(dandelion|poppy|blue_orchid|allium|azure_bluet|\w+_tulip|oxeye_daisy|cornflower|lily_of_the_valley|torchflower)$/.test(n);

/** What to drop to make room: item name and how many. */
export function junk(bot: Bot): Array<{ name: string; type: number; count: number }> {
  const totals = new Map<string, { type: number; count: number }>();
  for (const i of bot.inventory.items()) {
    const t = totals.get(i.name) ?? { type: i.type, count: 0 };
    t.count += i.count;
    totals.set(i.name, t);
  }
  const out: Array<{ name: string; type: number; count: number }> = [];
  for (const [name, t] of totals) {
    const keep = ALWAYS_JUNK.has(name) ? 0 : isFlowerOrSapling(name) ? (name.endsWith('_sapling') ? 4 : 0) : KEEP[name];
    if (keep === undefined) continue;
    if (t.count > keep) out.push({ name, type: t.type, count: t.count - keep });
  }
  return out.sort((a, b) => b.count - a.count);
}

/**
 * Lava a toss lands in, as a player throws junk into it: 1.5 blocks off or more and within a
 * toss, no higher than the feet, in sight. A pile dropped on the ground where the bot stays (an enderman hunter's nook) is
 * picked straight back up: one bot dropped 1,026 netherrack and had 1,051 back a turn later, its
 * bag full again with pearls still to pick up.
 */
export function lavaToToss(bot: Bot): Vec3 | undefined {
  const lava = (bot as unknown as { registry?: { blocksByName?: Record<string, { id: number }> } }).registry?.blocksByName?.lava?.id;
  if (lava === undefined || typeof bot.findBlocks !== 'function') return undefined;
  const me = bot.entity.position;
  return bot
    .findBlocks({ matching: lava, maxDistance: 6, count: 40 })
    .filter((p) => {
      const flat = Math.hypot(p.x + 0.5 - me.x, p.z + 0.5 - me.z);
      return flat >= 1.5 && flat <= 4.5 && p.y <= Math.floor(me.y) && p.y >= Math.floor(me.y) - 4 && tossPitch(flat, me.y + 1.62 - (p.y + 0.9)).miss < 0.4;
    })
    .find((p) => {
      const b = bot.blockAt(p);
      return Boolean(b && bot.canSeeBlock(b));
    });
}

/**
 * How far off a tossed stack lands, horizontally, `drop` blocks below the eyes, thrown at `pitch`
 * (up positive, as mineflayer has it). A toss leaves 0.3 below the eyes at 0.3 blocks a tick along
 * the look, plus 0.1 up; an item falls 0.04 a tick faster each tick and keeps 98% of its speed.
 */
export function tossLanding(pitch: number, drop: number): number {
  let vx = 0.3 * Math.cos(pitch);
  let vy = 0.3 * Math.sin(pitch) + 0.1;
  let x = 0;
  let y = -0.3;
  for (let t = 0; t < 80; t++) {
    vy -= 0.04;
    if (y + vy <= -drop) return x + vx * ((y + drop) / -vy);
    x += vx;
    y += vy;
    vx *= 0.98;
    vy *= 0.98;
  }
  return x;
}

/**
 * The pitch at which a toss lands nearest `dist` blocks off and `drop` below the eyes, and how far
 * from it that is. Looking straight at lava drops the stack short of anything over 2 blocks off.
 */
export function tossPitch(dist: number, drop: number): { pitch: number; miss: number } {
  let best = { pitch: -Math.PI / 4, miss: Infinity };
  for (let deg = -70; deg <= 50; deg += 2) {
    const pitch = (deg * Math.PI) / 180;
    const miss = Math.abs(tossLanding(pitch, drop) - dist);
    if (miss < best.miss) best = { pitch, miss };
  }
  return best;
}

/** Drop junk until at least `want` slots are free (or nothing is left to drop): into lava if any is in reach, else behind the bot. */
export async function dropJunk(bot: Bot, want = 4): Promise<string[]> {
  const dropped: string[] = [];
  const list = junk(bot);
  if (!list.length) return dropped;
  const lava = lavaToToss(bot);
  // Into the lava; or away from where the bot is heading, so it doesn't walk straight back over the pile.
  const pitch = 0.3;
  if (lava) {
    const me = bot.entity.position;
    const at = lava.offset(0.5, 0.9, 0.5);
    const yaw = Math.atan2(-(at.x - me.x), -(at.z - me.z));
    await bot.look(yaw, tossPitch(Math.hypot(at.x - me.x, at.z - me.z), me.y + 1.62 - at.y).pitch, true);
  } else await bot.look(bot.entity.yaw + Math.PI, pitch, true);
  for (const j of list) {
    if (freeSlots(bot) >= want && dropped.length) break;
    await bot.toss(j.type, null, j.count);
    dropped.push(`${j.count} ${j.name}${lava ? ' into lava' : ''}`);
  }
  if (!lava && dropped.length) {
    // Where it lands (about 3 blocks behind), for the pathfinder to keep off until it despawns.
    const me = bot.entity.position;
    const yaw = bot.entity.yaw;
    const d = tossLanding(pitch, 1.62);
    notePile(bot, new Vec3(me.x - Math.sin(yaw) * d, me.y, me.z - Math.cos(yaw) * d));
  }
  return dropped;
}

/**
 * Piles of junk the bot dropped on the ground, kept until they despawn (5 minutes). Walking within
 * a block or so of one picks it all up again: a bot that dropped 397 cobblestone ran back over it
 * from a creeper and had all 397 back, its bag full again.
 */
const piles = new WeakMap<Bot, Array<{ at: Vec3; until: number }>>();
const PILE_MS = 5 * 60_000;

export function notePile(bot: Bot, at: Vec3, now = Date.now()): void {
  const list = (piles.get(bot) ?? []).filter((p) => p.until > now);
  list.push({ at, until: now + PILE_MS });
  piles.set(bot, list.slice(-12));
}

/** A dropped pile within reach of a bot standing at `p` (the pickup reach plus a little), if any. */
export function nearPile(bot: Bot, p: { x: number; y: number; z: number }, now = Date.now()): boolean {
  const list = piles.get(bot);
  if (!list?.length) return false;
  return list.some((q) => q.until > now && Math.abs(q.at.y - p.y) <= 2.5 && Math.hypot(q.at.x - p.x - 0.5, q.at.z - p.z - 0.5) <= 2.5);
}

/** Pathfinder step cost: keep off the junk piles where there is another way (a cost, not a ban). */
export function pileStepCost(bot: Bot): (block: { position?: Vec3 } | null) => number {
  return (block) => (block?.position && nearPile(bot, block.position) ? 8 : 0);
}
