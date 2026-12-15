// One bite of the food in hand, made to count.
//
// A bite takes 32 ticks (1.6 s). mineflayer's consume() ends as soon as it sees the held item change, and
// a change of hand cancels the bite on the server too. Recording 56 logged "Ate cooked_mutton (food 17 →
// 17/20)" and, a second or two later, the same meal again "17 → 20" for seven of its twenty meals in the
// blaze walls, each right as another job with a weapon or blocks in hand had ended (an action, the walls
// fight, the hide). No food was lost (the count stayed), but the bite was. On a quiet test server the same
// eating went down every time (test/integration/eat-bite.ts), so something else changed the hand. This
// waits for the food to be in hand and, if a bite ends early with nothing eaten, puts the food back in hand
// and bites again, logging what was in hand.
import type { Bot } from 'mineflayer';
import type { Item } from 'prismarine-item';
import { log } from '../log/logger.js';

/** A bite that ends sooner than this (it takes 1600 ms) cannot have been eaten. */
export const SHORT_BITE_MS = 1200;

export interface BiteHooks {
  sleep: (ms: number) => Promise<void>;
  /** Wraps a bot promise (consume, equip) to stop on an abort. */
  wrap: <T>(p: Promise<T>) => Promise<T>;
  now?: () => number;
}

function carried(bot: Bot, name: string): number {
  return bot.inventory.items().reduce((n, i) => (i.name === name ? n + i.count : n), 0);
}

/**
 * Whether a bite that took `ms` and left food and count as they were should be tried again: only a short
 * one (a whole bite that changed nothing was eaten by nobody, and a second would not help either).
 */
export function emptyBite(ms: number, foodBefore: number, foodAfter: number, countBefore: number, countAfter: number): boolean {
  return ms < SHORT_BITE_MS && foodAfter === foodBefore && countAfter >= countBefore;
}

/**
 * Eats the food the bot was just told to hold. Returns whether a piece went down (the food bar or the
 * count of that food changed). At most two bites.
 */
export async function eatHeld(bot: Bot, food: Item, hooks: BiteHooks): Promise<boolean> {
  const { sleep, wrap } = hooks;
  const now = hooks.now ?? Date.now;
  const name = food.name;
  const food0 = bot.food;
  const count0 = carried(bot, name);
  for (let bite = 0; bite < 2; bite++) {
    if (bite > 0 && bot.heldItem?.name !== name) {
      const item = bot.inventory.items().find((i) => i.name === name);
      if (!item) return false;
      await wrap(bot.equip(item, 'hand'));
    }
    for (let i = 0; i < 12 && bot.heldItem?.name !== name; i++) await sleep(50);
    if (bot.heldItem?.name !== name) return false;
    // A slot update for the hand can trail the equip: let it in before the bite starts.
    await sleep(100);
    // The update can also take the food away: the last piece was eaten a moment ago and the bag had not
    // caught up when this meal was picked. mineflayer's consume() reads the hand's name and threw "Cannot
    // read properties of null" on an empty hand (recording 71's eat at 00:08:27, a snack in job929).
    if (bot.heldItem?.name !== name) return false;
    const t0 = now();
    await wrap(bot.consume());
    const ms = now() - t0;
    // The food update can trail the end of eating: wait for it, or the next tick sees the old value
    // and eats a second piece (one bot ate two steaks for one).
    for (let i = 0; i < 10 && bot.food === food0 && carried(bot, name) >= count0; i++) await sleep(50);
    if (!emptyBite(ms, food0, bot.food, count0, carried(bot, name))) return bot.food !== food0 || carried(bot, name) < count0;
    log.debug(`eat: the bite of ${name} ended after ${ms} ms with nothing eaten (in hand now: ${bot.heldItem?.name ?? 'nothing'})${bite === 0 ? '; biting again' : ''}`);
  }
  return false;
}
