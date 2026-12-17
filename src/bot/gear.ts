// Picking the best food, weapon and armour from the inventory. Shared by skills and reflexes.

import type { Bot } from 'mineflayer';
import type { IndexedData } from 'minecraft-data';
import type { Item } from 'prismarine-item';

export const TIERS = ['netherite', 'diamond', 'iron', 'stone', 'golden', 'wooden'];
export const ARMOR_TIERS = ['netherite', 'diamond', 'iron', 'chainmail', 'golden', 'leather', 'turtle'];
export const ARMOR_SLOTS: Array<[string, 'head' | 'torso' | 'legs' | 'feet']> = [
  ['helmet', 'head'],
  ['chestplate', 'torso'],
  ['leggings', 'legs'],
  ['boots', 'feet'],
];

/** Armour points of each piece (as the game counts them), by material and slot. */
const ARMOR_POINTS: Record<string, [number, number, number, number]> = {
  leather: [1, 3, 2, 1],
  chainmail: [2, 5, 4, 1],
  iron: [2, 6, 5, 2],
  golden: [2, 5, 3, 1],
  diamond: [3, 8, 6, 3],
  netherite: [3, 8, 6, 3],
};
const PIECES = ['helmet', 'chestplate', 'leggings', 'boots'];
/** Armour toughness of each piece, by material (the rest have none). */
const TOUGHNESS: Record<string, number> = { diamond: 2, netherite: 3 };

/** Armour points of one worn piece, 0 for anything that is not armour. */
export function armorPoints(name: string | undefined): number {
  if (!name) return 0;
  if (name === 'turtle_helmet') return 2;
  const m = /^(\w+?)_(helmet|chestplate|leggings|boots)$/.exec(name);
  const pts = m ? ARMOR_POINTS[m[1]!] : undefined;
  return pts ? pts[PIECES.indexOf(m![2]!)]! : 0;
}

/**
 * What a hit of `damage` takes through the armour worn (slots 5 to 8), as the game counts it:
 * points less a share the hit's size takes off them, toughness making up for it. Enchantments are
 * not counted. Recording 86's iron helmet, chestplate, leggings and boots (15 points) halve a
 * wither skeleton's 5 on Easy; side run 13's chestplate and boots alone (8 points) let 3.9 through.
 */
export function hitThroughArmour(bot: Bot, damage: number): number {
  let points = 0;
  let tough = 0;
  for (const slot of [5, 6, 7, 8]) {
    const name = bot.inventory?.slots[slot]?.name;
    points += armorPoints(name);
    if (name && armorPoints(name) > 0) tough += TOUGHNESS[name.split('_')[0]!] ?? 0;
  }
  points = Math.min(20, points);
  const cut = Math.min(20, Math.max(points / 5, points - damage / (2 + tough / 4))) / 25;
  return damage * (1 - cut);
}

/** A wither skeleton's hit (stone sword) by difficulty, before armour. */
export function witherSkeletonHit(bot: Bot): number {
  const d = String(bot.game?.difficulty ?? 'easy');
  return d === 'hard' ? 12 : d === 'normal' ? 8 : 5;
}

/** Best item named "<tier>_<suffix>", e.g. bestOf(items, 'pickaxe', TIERS). */
export function bestOf(items: Item[], suffix: string, tiers: string[]): Item | undefined {
  return items
    .filter((i) => i.name.endsWith(`_${suffix}`) && tiers.includes(i.name.split('_')[0]!))
    .sort((a, b) => tiers.indexOf(a.name.split('_')[0]!) - tiers.indexOf(b.name.split('_')[0]!))[0];
}

/** Sword, else axe. */
export function bestWeapon(bot: Bot): Item | undefined {
  const items = bot.inventory.items();
  return bestOf(items, 'sword', TIERS) ?? bestOf(items, 'axe', TIERS);
}

/** Foods that hurt (poison, hunger) or are better used for something else. */
export const BAD_FOOD = new Set(['rotten_flesh', 'spider_eye', 'poisonous_potato', 'pufferfish', 'chicken', 'suspicious_stew', 'chorus_fruit']);

/**
 * Bad food that does no harm beyond a hunger effect (rotten flesh 80% of the time, raw chicken 30%),
 * unlike a spider eye or a pufferfish (poison) or chorus fruit (a jump to somewhere else).
 */
export const MILD_BAD_FOOD = new Set(['rotten_flesh', 'chicken']);

/** The most filling of the mild bad foods carried (see MILD_BAD_FOOD). */
export function mildBadFood(bot: Bot, mcData: IndexedData): Item | undefined {
  const foods = mcData.foodsByName as Record<string, { foodPoints: number; saturation: number }>;
  return bot.inventory
    .items()
    .filter((i) => foods[i.name] && MILD_BAD_FOOD.has(i.name))
    .sort((a, b) => foods[b.name]!.foodPoints - foods[a.name]!.foodPoints)[0];
}

/** The most filling safe food; with allowBad, also rotten flesh and the like (for when starving). */
export function bestFood(bot: Bot, mcData: IndexedData, allowBad = false): Item | undefined {
  const foods = mcData.foodsByName as Record<string, { foodPoints: number; saturation: number }>;
  const score = (i: Item) => foods[i.name]!.foodPoints + foods[i.name]!.saturation;
  return bot.inventory
    .items()
    .filter((i) => foods[i.name] && (allowBad || !BAD_FOOD.has(i.name)))
    .sort((a, b) => score(b) - score(a))[0];
}
