import type { Bot } from 'mineflayer';

/** Stop everything that moves the bot: pathfinder, digging, pvp and held controls. */
export function haltBot(bot: Bot): void {
  // Stopped in mid-air (a parkour jump over a gap, say), dropping the controls kills the bot's
  // momentum and it falls short into the gap: keep going forward until it lands, at most a second.
  const e = bot.entity as (typeof bot.entity & { isInWater?: boolean; isInLava?: boolean }) | undefined;
  let walking = false;
  try {
    walking = bot.pathfinder.isMoving();
  } catch {
    /* plugin not loaded */
  }
  // Only a jump the pathfinder made: a knock-back or a fall goes where it goes.
  const airborne = Boolean(walking && e && !e.onGround && !e.isInWater && !e.isInLava && Math.hypot(e.velocity?.x ?? 0, e.velocity?.z ?? 0) > 0.1);
  const sprinting = airborne && bot.getControlState('sprint');
  try {
    bot.pathfinder.stop();
    bot.pathfinder.setGoal(null);
  } catch {
    /* ignore */
  }
  try {
    bot.stopDigging();
  } catch {
    /* ignore */
  }
  try {
    // forceStop, not stop(): stop() waits up to 5 s for the pathfinder to report it stopped.
    bot.pvp.forceStop();
  } catch {
    /* ignore */
  }
  lowerShield(bot);
  bot.clearControlStates();
  if (airborne) finishJump(bot, sprinting);
}

function finishJump(bot: Bot, sprint: boolean): void {
  bot.setControlState('forward', true);
  if (sprint) bot.setControlState('sprint', true);
  const end = Date.now() + 1000;
  const timer = setInterval(() => {
    if (!bot.entity || bot.entity.onGround || Date.now() > end) {
      clearInterval(timer);
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
    }
  }, 50);
}

/**
 * mineflayer-pvp raises the shield after every swing and lowers it only before the next one, so a
 * fight that is stopped leaves it up: the bot then walks at a crouch and can't eat (the server
 * ignores using the food while the shield is in use). Lower it, or stop drawing a bow.
 */
export function lowerShield(bot: Bot): void {
  try {
    if ((bot as unknown as { usingHeldItem?: boolean }).usingHeldItem || bot.inventory.slots[45]?.name === 'shield') bot.deactivateItem();
  } catch {
    /* not connected */
  }
}
