// Crouched on a hot floor while standing still, as a player waits on magma: it does not burn a
// crouching player. Recording 71's bot, back in the Nether for its gear, was led by each walk to the
// end of a spit of land in the lava sea, stood upright on magma there while the next search for a
// way ran out of time, and was burned off it by the hot-floor reflex three turns running (health 17
// to 5); a piglin killed it there.

import type { Bot } from 'mineflayer';
import { log } from '../log/logger.js';

/** Floors that burn whoever stands on them upright (see the hot-floor reflex). */
export const HOT_FLOORS = new Set(['magma_block', 'campfire', 'soul_campfire']);

/** Standing on a hot floor: the block under the middle of the bot's feet. */
export function onHotFloor(bot: Bot): boolean {
  const p = bot.entity?.position;
  return Boolean(p) && HOT_FLOORS.has(bot.blockAt?.(p.offset(0, -0.2, 0).floored())?.name ?? '');
}

const MOVE_KEYS = ['forward', 'back', 'left', 'right', 'jump'] as const;
const held = new WeakMap<Bot, () => void>();

/** Crouching for the heat now (see crouchForHeat). */
export function crouchedForHeat(bot: Bot): boolean {
  return held.has(bot);
}

/**
 * Crouch on the hot floor the bot stands still on, unless it crouches already. Held from one walk to
 * the next (a skill that tries again from the same spot), until the bot moves (a key pressed: the
 * pathfinder presses them as it sets off) or is off the hot block's column; then it stands up. Not
 * on a path found: one with moves that the bot did not walk stood it up and crouched it again 17
 * times in 5 s on recording 71's spit of land, which lets burns through. Off means off its column, not
 * a probe under the feet: the bot is lifted a little off the block for a tick now and then (a burn
 * that landed before the crouch did), and standing up on that let the hot-floor reflex burn it off
 * the block in the magma-tip scenario, 2 runs of 2.
 */
export function crouchForHeat(bot: Bot): boolean {
  if (held.has(bot) || !onHotFloor(bot) || bot.getControlState('sneak')) return false;
  bot.setControlState('sneak', true);
  const at = bot.entity.position.floored();
  const check = () => {
    const p = bot.entity?.position;
    const why = MOVE_KEYS.find((k) => bot.getControlState(k))
      ?? (!p || Math.floor(p.x) !== at.x || Math.floor(p.z) !== at.z || p.y > at.y + 1 || p.y < at.y - 0.5 ? 'off the block' : undefined);
    // Let go of by other code: pressed again at once.
    if (!why) {
      if (!bot.getControlState('sneak')) bot.setControlState('sneak', true);
      return;
    }
    log.debug(`heat: up from the crouch at ${at} (${why})`);
    standUp(bot);
  };
  // The pathfinder lets go of every key each time it starts its search over (bot.clearControlStates),
  // and the server hears the crouch let go at once; pressed again a tick later, the bot burned all the
  // same, a hit every 2 s or so (the magma-tip test, 18 to 14 health in 3 runs of 3). While crouched
  // here, letting go of every key lets go of all but the crouch.
  const clearAll = bot.clearControlStates;
  bot.clearControlStates = () => {
    for (const k of [...MOVE_KEYS, 'sprint'] as const) bot.setControlState(k, false);
  };
  const gone = () => standUp(bot);
  bot.on('physicsTick', check);
  bot.on('death', gone);
  held.set(bot, () => {
    bot.clearControlStates = clearAll;
    bot.removeListener('physicsTick', check);
    bot.removeListener('death', gone);
    bot.setControlState('sneak', false);
  });
  return true;
}

/** Stand up from a crouch for the heat, if crouching for it. */
export function standUp(bot: Bot): void {
  const release = held.get(bot);
  if (!release) return;
  held.delete(bot);
  release();
}
