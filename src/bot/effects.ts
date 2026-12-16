// Effects end with the bot's life, as the game ends them. mineflayer keeps one entity for the bot
// across a death (it makes it once, at login), and the server sends no word that the effects are gone
// (the new life simply has none), so they stayed on it: recording 80's bot, killed by a wither
// skeleton in the Nether, was still counted as withering 9 minutes later in the Overworld, and the
// flee reflex ran it from a skeleton and a zombie at 13 health of 20 as if 5 more were to go.

import type { Bot } from 'mineflayer';

export function clearEffectsOnDeath(bot: Bot): void {
  bot.on('death', () => {
    const effects = (bot.entity as unknown as { effects?: Record<string, unknown> } | undefined)?.effects;
    if (effects) for (const k of Object.keys(effects)) delete effects[k];
  });
}
