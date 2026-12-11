// Is the bot under water? The block at its eyes says so for open water, but a waterlogged block
// (dripleaf and glow lichen in lush caves, slabs, stairs) or a water plant (seagrass, kelp) holds
// water too. The air bar can't decide it alone: on 26.1 mineflayer's reading sometimes falls to 0
// on dry land at full health, so it is only trusted together with water at the eyes.
import type { Bot } from 'mineflayer';
import type { Block } from 'prismarine-block';

const WATER_BLOCKS = new Set(['water', 'bubble_column', 'seagrass', 'tall_seagrass', 'kelp', 'kelp_plant']);

/** Water, or a block that holds water: plants that live in it and waterlogged blocks. */
export function isWaterBlock(b: Block | null | undefined): boolean {
  if (!b) return false;
  if (WATER_BLOCKS.has(b.name)) return true;
  const props = (b as unknown as { getProperties?: () => Record<string, unknown> }).getProperties?.();
  return props?.waterlogged === true || props?.waterlogged === 'true';
}

/** The block at the bot's eyes holds water. */
export function headUnderWater(bot: Bot): boolean {
  return isWaterBlock(bot.blockAt(bot.entity.position.offset(0, 1.62, 0)));
}

/** Air, 20 = full. Readings above full (seen once on 26.1: 400) are not air at all: count them as full. */
export function readAir(bot: Bot): number {
  const air = bot.oxygenLevel ?? 20;
  return air > 20 ? 20 : air;
}
