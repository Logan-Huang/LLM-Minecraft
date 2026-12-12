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
import { FOOD_ANIMALS, forgetSighting, nearestSighting } from '../bot/sightings.js';
import { candidateSpots, shelterPlan } from '../reflex/behaviours.js';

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

/**
 * Night in the overworld: monsters spawn in the dark from about time 13000 until the sun is up
 * (zombies and skeletons burn from about 23500).
 */
export function isNightTime(bot: Bot): boolean {
  const t = bot.time.timeOfDay;
  return /overworld/.test(dimensionOf(bot)) && t >= 12600 && t < 23500;
}

/**
 * waitOutNight(): at night with no bed and no armour, stop for the night as a player would: once
 * this action ends the bot digs a covered hole (three deep, roofed) where it stands, or close by,
 * and waits there until morning; the reflexes climb out at daybreak. Throws when it is day or
 * there is nowhere to dig in close by.
 */
export async function waitOutNight(ctx: SkillContext): Promise<string> {
  const { bot, mcData } = ctx;
  const t = bot.time.timeOfDay;
  if (!/overworld/.test(dimensionOf(bot))) throw new SkillError(`There is no night in the ${dimensionOf(bot)}; nothing to wait out.`);
  if (!isNightTime(bot)) throw new SkillError(`It is day (time ${t}): no need to wait for morning.`);
  if (!ctx.restUntilDay) throw new SkillError('Waiting out the night needs the agent loop, which is not running here.');
  const feet = bot.entity.position.floored();
  const here = shelterPlan(bot, mcData, feet);
  if (!here.ok && !candidateSpots(bot, 5).some((p) => shelterPlan(bot, mcData, p).ok)) {
    throw new SkillError(
      `No spot to dig in within 5 blocks of (${feet.x}, ${feet.y}, ${feet.z}): ${here.why}. ` +
        'Walk onto plain ground (dirt or stone with no water close, and some dirt or cobblestone for the roof), then call waitOutNight() again.',
    );
  }
  ctx.restUntilDay();
  const minutes = Math.round((((23500 - t + 24000) % 24000) / 20 / 60) * 10) / 10;
  return (
    `Stopping for the night (time ${t}): when this action ends the bot digs a covered hole ${here.ok ? 'here' : 'close by'} ` +
    `and waits in it until morning (about ${minutes} min). The reflexes still eat, and fight anything that gets in.`
  );
}

/**
 * goToSeen(kind = 'food', maxDistance = 400): walk back to where animals of that kind were seen in
 * the last 20 minutes ("food" is any animal with meat, "wool" sheep, "feathers" chickens), as a
 * player heads back to the flock they passed, instead of exploring at random for one.
 */
export async function goToSeen(ctx: SkillContext, kind: unknown = 'food', maxDistance: unknown = 400): Promise<string> {
  const { bot } = ctx;
  const k = String(kind ?? 'food').toLowerCase().replace(/^minecraft:/, '').trim();
  const alias: Record<string, string[]> = { food: FOOD_ANIMALS, meat: FOOD_ANIMALS, animal: FOOD_ANIMALS, animals: FOOD_ANIMALS, wool: ['sheep'], feather: ['chicken'], feathers: ['chicken'] };
  const kinds = alias[k] ?? [k === 'sheep' ? k : k.replace(/s$/, '')];
  const range = Math.max(32, Math.min(1000, Number(maxDistance) || 400));
  const near = (r: number) => {
    const me = bot.entity.position;
    return Object.values(bot.entities)
      .filter((e) => e.name !== undefined && kinds.includes(e.name) && e.position.distanceTo(me) < r)
      .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me))[0];
  };
  const inView = near(24);
  if (inView) return `A ${inView.name} is in sight already, ${Math.round(inView.position.distanceTo(bot.entity.position))} blocks off`;
  const s = nearestSighting(bot, kinds, range);
  if (!s) throw new SkillError(`No ${kinds.join(' or ')} seen within ${range} blocks in the last 20 minutes; explore to find some`);
  const what = `${s.count > 1 ? s.count : 'a'} ${s.kind}${s.count > 1 && s.kind !== 'sheep' ? 's' : ''}`;
  const mins = Math.round((Date.now() - s.at) / 60_000);
  const when = mins < 1 ? 'just now' : `${mins} min ago`;
  const t = s.pos.floored();
  const far = s.pos.distanceTo(bot.entity.position);
  if (far > 48) {
    const { travelTo } = await import('./endgame.js');
    const r = await travelTo(ctx, t.x, t.y, t.z);
    if (!/^Arrived/.test(r) && s.pos.distanceTo(bot.entity.position) > 32 && !near(32)) return `${r} (going back to ${what} seen there ${when})`;
  } else {
    await gotoGoal(ctx, new goals.GoalNear(t.x, t.y, t.z, 4), Math.min(40_000, timeLeft(ctx) - 6000)).catch(() => {});
  }
  const found = near(40);
  if (found) return `Back where ${what} were seen ${when}: a ${found.name} ${Math.round(found.position.distanceTo(bot.entity.position))} blocks off`;
  forgetSighting(bot, s);
  return `Back at (${t.x}, ${t.y}, ${t.z}), where ${what} were seen ${when}: none here now`;
}

export const SURVIVAL_SKILLS: SkillDef[] = [
  {
    name: 'goToSeen',
    signature: "goToSeen(kind = 'food', maxDistance = 400)",
    description:
      "Walk back to where animals of that kind were seen in the last 20 minutes ('sheep', 'chicken', 'cow', ..., or 'food' for any with meat): faster than exploring at random. Throws if none were seen.",
    keywords: ['animal', 'sheep', 'wool', 'chicken', 'feather', 'cow', 'pig', 'food', 'hunt', 'seen', 'back', 'find'],
    source: 'base',
    run: (ctx, kind, maxDistance) => goToSeen(ctx, kind, maxDistance),
  },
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
  {
    name: 'waitOutNight',
    signature: 'waitOutNight()',
    description:
      'At night with no bed and no armour: after this action the bot digs a covered hole where it stands and waits there until morning (the reflexes climb out at daybreak). Safer than hunting or chopping in the dark.',
    keywords: ['night', 'dark', 'shelter', 'hide', 'wait', 'morning', 'sleep', 'hole', 'monsters'],
    source: 'base',
    run: (ctx) => waitOutNight(ctx),
  },
];
