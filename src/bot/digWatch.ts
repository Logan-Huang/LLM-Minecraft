// mineflayer-pathfinder breaks a block on its path with bot.dig() and waits for that dig to end
// before taking another step. mineflayer drops the dig's listeners when the bot dies or changes
// dimension, so a dig cut short that way never ends, and from then on the pathfinder stands still:
// every walk times out ("no progress", "took longer than 30s") until the bot is restarted. A player
// just walks on. So: when the pathfinder says it is digging and nothing is being dug for 3 s, clear it.

import type { Bot } from 'mineflayer';
import { log } from '../log/logger.js';

const STUCK_MS = 3000;

/** Watch for a pathfinder dig that will never end, and clear it. Returns a function that stops watching. */
export function installDigWatchdog(bot: Bot): () => void {
  let since = 0;
  const timer = setInterval(() => {
    const pf = bot.pathfinder as (Bot['pathfinder'] & { movements?: unknown }) | undefined;
    if (!pf || typeof pf.isMining !== 'function') return;
    if (!pf.isMining() || bot.targetDigBlock) {
      since = 0;
      return;
    }
    if (!since) {
      since = Date.now();
      return;
    }
    if (Date.now() - since < STUCK_MS) return;
    since = 0;
    clearStuckDig(bot);
  }, 500);
  const stop = () => clearInterval(timer);
  bot.once('end', stop);
  return stop;
}

/**
 * Re-setting the same movements resets the pathfinder's path without changing its goal; with its
 * dig flag stuck, that reset listens for 'diggingAborted', which the emit below then delivers.
 */
export function clearStuckDig(bot: Bot): boolean {
  const pf = bot.pathfinder as Bot['pathfinder'] & { movements?: Parameters<Bot['pathfinder']['setMovements']>[0] };
  if (!pf?.isMining?.() || !pf.movements) return false;
  log.warn('pathfinder: waiting on a dig that will never end (cut short by a death or a dimension change); clearing it');
  pf.setMovements(pf.movements);
  (bot as unknown as NodeJS.EventEmitter).emit('diggingAborted', null);
  return !pf.isMining();
}
