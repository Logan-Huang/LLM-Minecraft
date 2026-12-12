import type { Bot } from 'mineflayer';

const ARMOR_SLOTS = [5, 6, 7, 8];
const OFFHAND_SLOT = 45;

/** Item name → count across main inventory, hotbar, armor and offhand. */
export function inventoryCounts(bot: Bot): Record<string, number> {
  const counts: Record<string, number> = {};
  const add = (name: string, n: number) => (counts[name] = (counts[name] ?? 0) + n);
  for (const item of bot.inventory.items()) add(item.name, item.count);
  for (const slot of [...ARMOR_SLOTS, OFFHAND_SLOT]) {
    const item = bot.inventory.slots[slot];
    if (item) add(item.name, item.count);
  }
  // On the cursor, between the two clicks of a move (an equip from the bag): recording 42's turns cut
  // off by a fight read "-1 iron_sword" twice, counted as the reflex took the sword in hand.
  const cursor = new Set([bot.inventory, bot.currentWindow].filter(Boolean).map((w) => (w as { selectedItem?: { name: string; count: number } | null }).selectedItem));
  for (const item of cursor) if (item) add(item.name, item.count);
  return counts;
}

/**
 * Tools (pickaxes, swords, shears, bows, a shield...) with `below` or less of their uses left, worst
 * first: an iron pickaxe worn out mid-mine left one bot unable to mine diamonds for 20 turns.
 */
export function wearingOut(bot: Bot, below = 0.2): Array<{ name: string; left: number; max: number }> {
  const out: Array<{ name: string; left: number; max: number }> = [];
  for (const item of [...bot.inventory.items(), bot.inventory.slots[OFFHAND_SLOT]]) {
    const max = (item as { maxDurability?: number } | null | undefined)?.maxDurability;
    if (!item || !max) continue;
    let used = 0;
    try {
      used = Number((item as { durabilityUsed?: number }).durabilityUsed) || 0;
    } catch {
      continue; // no wear recorded in a form this version knows
    }
    const left = max - used;
    if (left / max <= below) out.push({ name: item.name, left, max });
  }
  return out.sort((a, b) => a.left / a.max - b.left / b.max);
}

/** Generic names the LLM tends to use for families of items. */
const FAMILIES: Record<string, (name: string) => boolean> = {
  log: (n) => n.endsWith('_log') || n.endsWith('_stem'),
  planks: (n) => n.endsWith('_planks'),
  wool: (n) => n.endsWith('_wool'),
  bed: (n) => n.endsWith('_bed'),
  sapling: (n) => n.endsWith('_sapling'),
  leaves: (n) => n.endsWith('_leaves'),
  coal: (n) => n === 'coal' || n === 'charcoal',
};

export function normalizeName(name: string): string {
  return String(name).trim().toLowerCase().replace(/^minecraft:/, '').replace(/[\s-]+/g, '_');
}

export function familyOf(name: string): ((n: string) => boolean) | undefined {
  const n = normalizeName(name);
  const key = n === 'logs' || n === 'wood' ? 'log' : n === 'plank' ? 'planks' : n;
  return FAMILIES[key];
}

/** Count an item by exact name, or a family ("log", "planks", "wool", "coal", ...). */
export function countItem(bot: Bot, name: string): number {
  const counts = inventoryCounts(bot);
  const n = normalizeName(name);
  if (counts[n] !== undefined) return counts[n];
  const fam = familyOf(n);
  if (fam) return Object.entries(counts).reduce((sum, [k, v]) => (fam(k) ? sum + v : sum), 0);
  const singular = n.endsWith('s') ? n.slice(0, -1) : n;
  return counts[singular] ?? 0;
}

export function inventoryDelta(before: Record<string, number>, after: Record<string, number>): Record<string, number> {
  const delta: Record<string, number> = {};
  for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const d = (after[name] ?? 0) - (before[name] ?? 0);
    if (d !== 0) delta[name] = d;
  }
  return delta;
}

/**
 * What a dig or a fight picks up on the way whatever the plan: stone and earth cut through, saplings
 * and seeds, mob drops. Gaining only these says nothing about a plan getting anywhere.
 */
const BY_THE_WAY =
  /^(cobblestone|cobbled_deepslate|deepslate|stone|dirt|coarse_dirt|rooted_dirt|mud|gravel|sand|red_sand|sandstone|clay_ball|netherrack|andesite|diorite|granite|tuff|calcite|blackstone|basalt|smooth_basalt|soul_sand|soul_soil|moss_block|moss_carpet|azalea|flowering_azalea|.*_sapling|wheat_seeds|stick|flint|rotten_flesh|bone|arrow|spider_eye|string|gunpowder|glow_berries|pointed_dripstone|dripstone_block|amethyst_shard)$/;

/** Items gained in a delta that aren't picked up on the way (BY_THE_WAY): raw ore, ingots, food, gear. */
export function gainedWorth(delta: Record<string, number>): string[] {
  return Object.entries(delta)
    .filter(([name, n]) => n > 0 && !BY_THE_WAY.test(name))
    .map(([name]) => name);
}

export function formatDelta(delta: Record<string, number>): string {
  const parts = Object.entries(delta)
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${v > 0 ? '+' : ''}${v} ${k}`);
  return parts.length ? parts.join(', ') : 'no change';
}

export function equipment(bot: Bot): { hand?: string; offhand?: string; armor: string[] } {
  const armor = ARMOR_SLOTS.map((s) => bot.inventory.slots[s]?.name).filter((n): n is string => Boolean(n));
  return {
    hand: bot.heldItem?.name,
    offhand: bot.inventory.slots[OFFHAND_SLOT]?.name,
    armor,
  };
}

export function emptySlots(bot: Bot): number {
  let empty = 0;
  for (let s = bot.inventory.inventoryStart; s < bot.inventory.inventoryEnd; s++) {
    if (!bot.inventory.slots[s]) empty++;
  }
  return empty;
}
