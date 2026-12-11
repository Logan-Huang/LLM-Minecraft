// Small chores a player does without thinking (the ideas behind Wurst's AutoArmor and AutoDrop):
// put on armour that is better than what is worn, and drop junk when the inventory is almost full,
// so that useful drops are not left lying on the ground because there is no room for them.

import type { Bot } from 'mineflayer';
import type { Item } from 'prismarine-item';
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

/** Drop junk behind the bot until at least `want` slots are free (or nothing is left to drop). */
export async function dropJunk(bot: Bot, want = 4): Promise<string[]> {
  const dropped: string[] = [];
  const list = junk(bot);
  if (!list.length) return dropped;
  // Face away from where the bot is heading, so it doesn't walk straight back over the pile.
  await bot.look(bot.entity.yaw + Math.PI, 0.3, true);
  for (const j of list) {
    if (freeSlots(bot) >= want && dropped.length) break;
    await bot.toss(j.type, null, j.count);
    dropped.push(`${j.count} ${j.name}`);
  }
  return dropped;
}
