import type { Bot } from 'mineflayer';
import type { Vec3 } from 'vec3';

/**
 * What the bot left cooking, by furnace: smelting runs 10 s an item, so 8 raw iron outlast one
 * 60 s action. Without this the next turn counted none, mined 8 more and smelted them in a new
 * furnace, again and again (run 17 spent 10 minutes on its armour so). Kept apart from the smelting
 * skill so the curriculum can count it too: side run 15 set its gold helmet aside with 4 gold ingots
 * carried and the fifth still in the furnace, and went into the Nether bare-headed.
 */
export const cooking = new Map<string, { pos: Vec3; dim: string; input: string; count: number }>();

/** How many of `input` (an item name) the bot left in a furnace within 96 blocks here, cooking or cooked, not yet taken. */
export function cookingNear(bot: Bot, input: string): number {
  const dim = String(bot.game?.dimension ?? '');
  let n = 0;
  for (const c of cooking.values()) if (c.input === input && c.dim === dim && c.pos.distanceTo(bot.entity.position) < 96) n += c.count;
  return n;
}
