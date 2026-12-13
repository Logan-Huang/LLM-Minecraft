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
