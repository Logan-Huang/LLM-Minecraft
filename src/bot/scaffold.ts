// Which blocks the pathfinder may build with, kept up to date with what the bot carries.
import type { Bot } from 'mineflayer';
import type { IndexedData } from 'minecraft-data';

// Basalt, blackstone and nether bricks too: recording 56's bot, out of netherrack at the edge of a
// drop in the Nether with 63 nether bricks in its bag, stood still for minutes. And the wart blocks
// of a crimson or warped forest, and the soul soil of a soul sand valley (see FILLER_BLOCKS in
// progression.ts).
const THROWAWAY = ['dirt', 'netherrack', 'andesite', 'diorite', 'granite', 'tuff', 'basalt', 'blackstone', 'nether_bricks', 'nether_wart_block', 'warped_wart_block', 'soul_soil'];
/** Cobblestone kept back for a pickaxe, a furnace and some to spare; more than this is fair to build with. */
const STONE_KEPT = 24;

/**
 * The blocks the pathfinder may build with (towers, bridges): throwaway blocks, and cobblestone or
 * cobbled deepslate beyond what is kept for tools. Recording 39's bot, its stone pickaxe broken down
 * in rock at y 60 with the trees at y 72 and its junk dropped, dug stone by hand at 8 s a block with
 * dozens of cobblestone in its bag, where a player would have built up and out.
 */
export function scaffoldIds(bot: Bot, mcData: IndexedData): number[] {
  const names = [...THROWAWAY];
  for (const n of ['cobblestone', 'cobbled_deepslate']) {
    const have = bot.inventory?.items().filter((i) => i.name === n).reduce((k, i) => k + i.count, 0) ?? 0;
    if (have > STONE_KEPT) names.push(n);
  }
  return names.map((n) => mcData.itemsByName[n]?.id).filter((id): id is number => id !== undefined);
}

/** Bring the pathfinder's building blocks up to date with what is carried (before each walk). */
export function refreshScaffolding(bot: Bot, mcData: IndexedData): void {
  const m = (bot as unknown as { pathfinder?: { movements?: { scafoldingBlocks: number[] } } }).pathfinder?.movements;
  if (m) m.scafoldingBlocks = scaffoldIds(bot, mcData);
}
