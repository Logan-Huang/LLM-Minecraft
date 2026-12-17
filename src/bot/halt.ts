import type { Bot } from 'mineflayer';
import { log } from '../log/logger.js';
import { footing, holdEdge } from './edge.js';

/**
 * Stop everything that moves the bot: pathfinder, digging, pvp and held controls. `keepShield` leaves
 * a raised shield up (a shield-on-pillar run handing it on to the next: see the reflex's hold-over).
 */
export function haltBot(bot: Bot, opts: { keepShield?: boolean } = {}): void {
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
  // The pathfinder's stop puts the bot in the middle of its block: not off an edge it is crouched at.
  const before = footing(bot);
  try {
    bot.pathfinder.stop();
    bot.pathfinder.setGoal(null);
  } catch {
    /* ignore */
  }
  if (holdEdge(bot, before)) log.debug(`halt: the pathfinder's stop would have put the bot over the drop; kept at the edge`);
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
  if (!opts.keepShield) lowerShield(bot);
  bot.clearControlStates();
  // mineflayer queues a jump each time the jump key goes down and makes it at the next physics step
  // even with the key let go: a walk that pressed it in the tick before the stop jumped after it, on
  // with the speed it had, where on the ground that speed dies in a few ticks.
  if (!airborne) (bot as unknown as { jumpQueued?: boolean }).jumpQueued = false;
  if (airborne) finishJump(bot, sprinting);
}

/**
 * End the pathfinder's search for a way once its goal is reached. A search whose plan for a tick was
 * cut short ("partial") goes on every tick after the goal is reached on that plan, and nothing ends it
 * but the next goal: each tick it hands back the goal's point, the bot is "there" within 0.35 of it,
 * and the pathfinder stops it in full (keys let go, speed zeroed, and back to the middle of its block
 * once 0.2 off it). Whatever the bot does by itself next is undone each tick. A bot that walked to a
 * portal's doorway so and then held the key down to step in stood 5 s rocking between the middle of
 * the doorway and 0.3 off it, then went round to another doorway (the portal-hole check, 3 runs of 3).
 */
export function endSearchOnArrival(bot: Bot): void {
  bot.on('goal_reached', () =>
    // After the tick's handlers, and only if no new goal was set meanwhile.
    process.nextTick(() => {
      try {
        if (!bot.pathfinder.goal) bot.pathfinder.setGoal(null);
      } catch {
        /* plugin not loaded */
      }
    }),
  );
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
