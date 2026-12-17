// A player who has a stone pickaxe digs plain rock with it and keeps the iron one for ore. The tool
// plugin and the pathfinder both pick the fastest tool for every block, so a bot tunnelling to ore
// wore out two iron pickaxes (six ingots) in twelve minutes on stone, granite and andesite, while it
// still needed eight ingots for a chestplate. With a stone pickaxe at hand, an iron or better one
// counts as three times slower on plain rock in both choosers, so the stone one is used there.
// Not with a hostile mob within 10 blocks: digging in to hide, the fastest pickaxe is the one.
// Nor once there is a diamond (or netherite) pickaxe: 1,561 uses, and a player digs everything with
// it. Recording 28 climbed from y -58 at 13 steps a minute with the stone one, 29 once it broke.
// Except netherrack and nylium, so soft that a stone pickaxe digs them in 3 ticks to diamond's 2,
// against the 5-tick pause between blocks either way. Recording 50 wore its diamond pickaxe out
// tunnelling through the Nether with a stone one in the bag, and had none for obsidian after.
//
// Nor is a tool used on a block it does not dig any faster than a bare hand: it wears for nothing (a
// sword two uses a block), and a player digs soul soil by hand, not with the sword. Neither chooser
// counted that wear (mineflayer-tool keeps what is in hand when nothing beats it): recording 87's
// bot dug 55 soul soil at a lava sea's shore for bridge blocks with its iron sword in hand, and the
// sword broke. Its stone axe went in fights 38 minutes later, and it then ran from skeletons 25
// times in 10 minutes.

import type { Bot } from 'mineflayer';
import type { Block } from 'prismarine-block';

/** Rock dug in bulk, which any pickaxe harvests. */
export const BULK_ROCK = new Set([
  'stone', 'cobblestone', 'mossy_cobblestone', 'andesite', 'diorite', 'granite', 'tuff', 'calcite',
  'deepslate', 'cobbled_deepslate', 'netherrack', 'sandstone', 'red_sandstone', 'blackstone',
  'basalt', 'smooth_basalt', 'end_stone', 'dripstone_block', 'terracotta',
]);

/** Rock a stone pickaxe digs about as fast as any: kept off a diamond one too. */
export const SOFT_ROCK = new Set(['netherrack', 'crimson_nylium', 'warped_nylium']);

const PREMIUM = /^(iron|diamond|netherite)_pickaxe$/;

type ItemLike = { name: string; type: number } | null | undefined;

/**
 * How much slower to count a tool on this block when a stone pickaxe is there to use instead. With a
 * diamond (or netherite) pickaxe carried, only on soft rock.
 */
export function wearPenalty(blockName: string, tool: ItemLike, hasStonePick: boolean, diamondCarried = false): number {
  if (!hasStonePick || !tool || !PREMIUM.test(tool.name)) return 1;
  if (diamondCarried) return SOFT_ROCK.has(blockName) ? 3 : 1;
  return BULK_ROCK.has(blockName) || /_terracotta$/.test(blockName) ? 3 : 1;
}

/** How much slower to count a tool that wears on a block it digs no faster than a bare hand. */
export const OFF_TOOL_PENALTY = 1.5;

/** Whether the item wears with use (a tool, a weapon, shears...). */
export function wears(item: ItemLike): boolean {
  return !!item && ((item as { maxDurability?: number }).maxDurability ?? 0) > 0;
}

/** The off-tool penalty for this item, given its dig time on the block and a bare hand's. */
export function offToolPenalty(item: ItemLike, itemMs: number, handMs: number): number {
  return wears(item) && itemMs >= handMs ? OFF_TOOL_PENALTY : 1;
}

export function installToolEconomy(bot: Bot): void {
  let checked = 0;
  let calm = true;
  const hasStonePick = () => {
    const now = Date.now();
    if (now - checked > 500) {
      checked = now;
      const me = bot.entity?.position;
      calm = !me || !Object.values(bot.entities).some((e) => e.type === 'hostile' && e.position.distanceTo(me) < 10);
    }
    return calm && bot.inventory.items().some((i) => i.name === 'stone_pickaxe');
  };
  const diamond = () => bot.inventory.items().some((i) => i.name === 'diamond_pickaxe' || i.name === 'netherite_pickaxe');
  const tool = (bot as unknown as { tool?: { getDigTime: (b: Block, i: ItemLike) => number } }).tool;
  if (tool && !(tool as { economical?: boolean }).economical) {
    const base = tool.getDigTime.bind(tool);
    tool.getDigTime = (block, item) => {
      const ms = base(block, item);
      const off = wears(item) ? offToolPenalty(item, ms, base(block, null)) : 1;
      return ms * wearPenalty(block.name, item, hasStonePick(), diamond()) * off;
    };
    (tool as { economical?: boolean }).economical = true;
  }
  const pf = bot.pathfinder as unknown as { bestHarvestTool?: (b: Block) => ItemLike; economical?: boolean } | undefined;
  if (pf?.bestHarvestTool && !pf.economical) {
    pf.bestHarvestTool = (block) => {
      const stone = hasStonePick();
      const diamondCarried = diamond();
      const effects = (bot.entity as unknown as { effects?: unknown }).effects;
      const digTime = (block as unknown as { digTime: (...a: unknown[]) => number }).digTime.bind(block);
      const hand = digTime(null, false, false, false, [], effects);
      let best: ItemLike = null;
      let fastest = Number.MAX_VALUE;
      for (const item of bot.inventory.items()) {
        const ms = digTime(item.type, false, false, false, [], effects);
        const t = ms * wearPenalty(block.name, item, stone, diamondCarried) * offToolPenalty(item, ms, hand);
        if (t < fastest) {
          fastest = t;
          best = item;
        }
      }
      return best;
    };
    pf.economical = true;
  }
}
