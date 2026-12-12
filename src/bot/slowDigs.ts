// Digs too slow to be a way through for the pathfinder. A player with no pickaxe walks round the
// rock rather than punch through it (7.5 s a block of stone by hand). Counted in, every block of rock
// on the way was a dig the search weighed, so dear that it ran out of time ("Took to long to decide
// path to goal", "no progress for 20s") and a bot with no pickaxe stood still for minutes: run 19 and
// the blaze5 stage run, each after a death. Skills that mean to dig by hand dig themselves (climbUp,
// tunnel, mineBlock); and where barring rock leaves no way at all, gotoGoal tries once more with it
// let back in (withSlowDigs).

import type { Bot } from 'mineflayer';
import type { Block } from 'prismarine-block';

/** Digs slower than this with the best tool carried are no way through for the pathfinder. */
export const SLOW_DIG_MS = 4000;

const state = new WeakMap<Bot, { allowed: boolean; barred: number }>();

function of(bot: Bot): { allowed: boolean; barred: number } {
  let st = state.get(bot);
  if (!st) state.set(bot, (st = { allowed: false, barred: 0 }));
  return st;
}

/** The pathfinder's break cost for slow digs: 100 (no way) unless let in by withSlowDigs. */
export function slowDigCost(bot: Bot): (block: Block) => number {
  const slow = new Map<number, boolean>();
  let at = Date.now();
  return (block) => {
    const st = of(bot);
    if (st.allowed) return 0;
    // The tools carried change: look again every 2 s.
    if (Date.now() - at > 2000) {
      slow.clear();
      at = Date.now();
    }
    let v = slow.get(block.type);
    if (v === undefined) {
      const tool = bot.pathfinder?.bestHarvestTool(block);
      v = block.digTime(tool ? tool.type : null, false, false, false, [], bot.entity?.effects ?? {}) > SLOW_DIG_MS;
      slow.set(block.type, v);
    }
    if (v) st.barred++;
    return v ? 100 : 0;
  };
}

/** How many times the pathfinder has passed over a dig as too slow (to tell "no way" from "no way without digging rock"). */
export function slowDigsBarred(bot: Bot): number {
  return of(bot).barred;
}

/** Run `fn` with digs that are slow with what the bot carries counted as ways again. */
export async function withSlowDigs<T>(bot: Bot, fn: () => Promise<T>): Promise<T> {
  const st = of(bot);
  const was = st.allowed;
  st.allowed = true;
  try {
    return await fn();
  } finally {
    st.allowed = was;
  }
}
