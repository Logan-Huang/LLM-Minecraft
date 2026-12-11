// Skills for carrying on after a setback, the way a player would: going back for the items dropped at death.

import type { Bot } from 'mineflayer';
import pathfinderPkg from 'mineflayer-pathfinder';
import { clearDeathSpot, deathSpot, ITEM_LIFETIME_MS } from '../bot/deathSpot.js';
import { inventoryCounts } from '../bot/inventory.js';
import { isHostile } from '../bot/observe.js';
import { dimensionOf } from '../goals/curriculum.js';
import { eat } from './base.js';
import { checkAbort, gotoGoal, sleepCtx, timeLeft } from './helpers.js';
import { SkillError, type SkillContext, type SkillDef } from './types.js';
import { dangerAt, geared } from '../bot/danger.js';

const { goals } = pathfinderPkg;

/** Item entities within `radius` of a point, nearest to the bot first. */
function dropsNear(ctx: SkillContext, centre: { x: number; y: number; z: number }, radius: number) {
  const { bot } = ctx;
  const me = bot.entity.position;
  return Object.values(bot.entities)
    .filter((e) => e.name === 'item' && e.position.distanceTo(centre as never) <= radius)
    .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me));
}

function gained(before: Record<string, number>, after: Record<string, number>): string {
  const parts = Object.entries(after)
    .map(([name, n]) => [name, n - (before[name] ?? 0)] as const)
    .filter(([, d]) => d > 0)
    .map(([name, d]) => `${d} ${name}`);
  return parts.length ? parts.join(', ') : 'nothing';
}

/**
 * recoverItems(): walk back to where the bot last died and pick up what it dropped. Dropped items
 * last 5 minutes; a long walk is split over several calls ("call recoverItems() again").
 */
/** Dropped items the bot has failed to get to, by entity id: how many times. */
const dropMisses = new WeakMap<Bot, Map<number, number>>();

export async function recoverItems(ctx: SkillContext): Promise<string> {
  const { bot } = ctx;
  const spot = deathSpot(bot);
  if (!spot) throw new SkillError('No recent death to go back to');
  if (spot.lostForGood) {
    clearDeathSpot(bot);
    throw new SkillError(`Nothing to fetch: ${spot.lostForGood}`);
  }
  const left = ITEM_LIFETIME_MS - (Date.now() - spot.at);
  if (left <= 0) {
    clearDeathSpot(bot);
    throw new SkillError('Too late: the dropped items despawn 5 minutes after death');
  }
  const dim = dimensionOf(bot);
  if (dim !== spot.dimension) throw new SkillError(`The items are in the ${spot.dimension}; you are in the ${dim}`);
  const den = dangerAt(bot, spot.pos, spot.dimension);
  if (den && !geared(bot)) {
    clearDeathSpot(bot);
    throw new SkillError(`The items lie in a dangerous place (${den.why}): not going back there without a sword and armour. Left them.`);
  }
  const before = inventoryCounts(bot);
  const where = `(${Math.floor(spot.pos.x)}, ${Math.floor(spot.pos.y)}, ${Math.floor(spot.pos.z)})`;
  const startDist = bot.entity.position.distanceTo(spot.pos);
  // A player runs at about 5.6 blocks a second; paths wind, so allow for half that.
  if (startDist / 2.8 > left / 1000 + 30) {
    clearDeathSpot(bot);
    throw new SkillError(`The death spot ${where} is ${Math.round(startDist)} blocks away: too far to get there before the items despawn`);
  }
  // Drowned: the drops float up, so make for the water's surface over the spot, not the bottom.
  const centre = spot.surface ?? spot.pos;
  if (bot.entity.position.distanceTo(centre) > 4) {
    try {
      await gotoGoal(ctx, new goals.GoalNear(centre.x, centre.y, centre.z, 2));
    } catch (err) {
      const now = bot.entity.position.distanceTo(centre);
      if (now > 12) {
        if (now < startDist - 8 && timeLeft(ctx) < 6000) {
          return `Walked ${Math.round(startDist - now)} blocks towards the death spot ${where}, ${Math.round(now)} to go: call recoverItems() again`;
        }
        throw err;
      }
    }
  }
  // Items scatter a few blocks and drift in water; walk over each one. One the bot has twice failed
  // to get to (down a hole, inside a wall, bobbing in a flooded cave) is left, as a player gives up on it.
  let misses = dropMisses.get(bot);
  if (!misses) dropMisses.set(bot, (misses = new Map()));
  const reachable = () => dropsNear(ctx, centre, 10).filter((d) => (misses!.get(d.id) ?? 0) < 2);
  for (let pass = 0; pass < 3; pass++) {
    const drops = reachable();
    if (!drops.length) break;
    for (const d of drops) {
      if (timeLeft(ctx) < 5000) break;
      if (!bot.entities[d.id]) continue;
      await gotoGoal(ctx, new goals.GoalNear(d.position.x, d.position.y, d.position.z, 0.5), 6000).catch(() => {});
      await sleepCtx(ctx, 150);
      if (bot.entities[d.id]) misses.set(d.id, (misses.get(d.id) ?? 0) + 1);
    }
    await sleepCtx(ctx, 400);
  }
  const rest = reachable().length;
  const unreachable = dropsNear(ctx, centre, 10).length - rest;
  const got = gained(before, inventoryCounts(bot));
  if (rest === 0) clearDeathSpot(bot);
  if (rest === 0 && unreachable > 0) {
    return `At the death spot ${where}: ${got === 'nothing' ? 'picked up nothing' : `picked up ${got}`}; ${unreachable} item stack(s) out of reach (tried twice each): left them`;
  }
  if (got === 'nothing' && rest === 0) return `At the death spot ${where}: no items left there (picked up, despawned or burned)`;
  if (got === 'nothing') {
    // Stood there and could not get to any of them (fallen into a hole, inside a wall): not worth more turns.
    clearDeathSpot(bot);
    return `At the death spot ${where}: ${rest} item stack(s) lie there out of reach; left them`;
  }
  return `At the death spot ${where}: picked up ${got}` + (rest ? `; ${rest} item stack(s) still there: call recoverItems() again` : '');
}

/** Mobs that leave a player alone unless provoked: no reason to stop resting for one. */
const PEACEFUL_UNTIL_HIT = new Set(['enderman', 'zombified_piglin', 'piglin', 'spider', 'cave_spider']);

/**
 * restUp(health = 16): stand still and let health come back, eating when food is below 18 (health
 * only regenerates with food 18 or more). Stops when a hostile mob comes within 10 blocks.
 */
export async function restUp(ctx: SkillContext, health = 16, maxSeconds = 40): Promise<string> {
  const { bot, mcData } = ctx;
  const want = Math.min(20, Math.max(1, Number(health) || 16));
  const start = bot.health;
  const end = Date.now() + Math.max(0, Math.min((Number(maxSeconds) || 40) * 1000, timeLeft(ctx) - 5000));
  let why = '';
  while (bot.health < want && Date.now() < end) {
    checkAbort(ctx);
    const me = bot.entity.position;
    const mob = Object.values(bot.entities).find(
      (e) => e !== bot.entity && isHostile(e, mcData) && !PEACEFUL_UNTIL_HIT.has(e.name ?? '') && e.position.distanceTo(me) < 10,
    );
    if (mob) {
      why = `; stopped: a ${mob.name} came close`;
      break;
    }
    if (bot.food < 18) {
      try {
        await eat(ctx);
      } catch {
        why = '; no food, and health only comes back with food 18 or more';
        break;
      }
    }
    await sleepCtx(ctx, 1000);
  }
  return `Rested: health ${Math.round(start)} → ${Math.round(bot.health)}/20${why}`;
}

export const SURVIVAL_SKILLS: SkillDef[] = [
  {
    name: 'recoverItems',
    signature: 'recoverItems()',
    description:
      'After a death: walk back to where you died and pick up the dropped items (they despawn 5 minutes after death). Says so when they are gone or too far.',
    keywords: ['death', 'died', 'items', 'recover', 'pick', 'up', 'drop', 'back'],
    source: 'base',
    run: (ctx) => recoverItems(ctx),
  },
  {
    name: 'restUp',
    signature: 'restUp(health = 16, maxSeconds = 40)',
    description: 'Stand still and let health come back (eating to keep food at 18 or more); stops if a hostile mob comes close.',
    keywords: ['rest', 'heal', 'health', 'regenerate', 'wait', 'low'],
    source: 'base',
    run: (ctx, health, maxSeconds) => restUp(ctx, health, maxSeconds),
  },
];
