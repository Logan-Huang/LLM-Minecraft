// Skills for carrying on after a setback, the way a player would: going back for the items dropped at death.

import type { Bot } from 'mineflayer';
import type { Vec3 } from 'vec3';
import pathfinderPkg from 'mineflayer-pathfinder';
import { clearDeathSpot, deathSpot, itemsWaiting, itemTimeLeft, TICK_RANGE, worthFetching } from '../bot/deathSpot.js';
import { HOME_JOIN, routeBack, trailBefore } from '../bot/trail.js';
import { countItem, inventoryCounts } from '../bot/inventory.js';
import { log } from '../log/logger.js';
import { isHostile } from '../bot/observe.js';
import { dimensionOf } from '../goals/curriculum.js';
import { bestFood, eat } from './base.js';
import { checkAbort, gotoGoal, sleepCtx, timeLeft } from './helpers.js';
import { SkillError, type SkillContext, type SkillDef } from './types.js';
import { dangerAt, geared, noGearHelps } from '../bot/danger.js';
import { FOOD_ANIMALS, forgetSighting, nearestSighting } from '../bot/sightings.js';
import { candidateSpots, shelterPlan } from '../reflex/behaviours.js';
import { isDying, isOnFire, netherCrowd } from '../reflex/senses.js';
import { digDown, enterPortal } from './progression.js';

const { goals } = pathfinderPkg;

/** Item entities within `radius` of a point, nearest to the bot first. */
function dropsNear(ctx: SkillContext, centre: { x: number; y: number; z: number }, radius: number) {
  const { bot } = ctx;
  const me = bot.entity.position;
  return Object.values(bot.entities)
    .filter((e) => e.name === 'item' && e.position.distanceTo(centre as never) <= radius)
    .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me));
}

const WATERY = new Set(['water', 'seagrass', 'tall_seagrass', 'kelp', 'kelp_plant', 'bubble_column']);

/**
 * Swim straight over to a drop bobbing on water close by, with raw controls, as a player does: the
 * pathfinder plans no way onto the top of the water (a recovery check left an iron chestplate floating
 * on a pond 2 deep: "no way after 8 places", twice). Up to `ms`, or until the drop is picked up.
 */
async function swimToDrop(ctx: SkillContext, id: number, ms: number): Promise<void> {
  const { bot } = ctx;
  const end = Date.now() + ms;
  try {
    while (Date.now() < end && bot.entities[id]) {
      checkAbort(ctx);
      const p = bot.entities[id]!.position;
      const me = bot.entity.position;
      const e = bot.entity as unknown as { isInWater?: boolean; isCollidedHorizontally?: boolean };
      await bot.lookAt(p.offset(0, 0.2, 0), true);
      bot.setControlState('forward', Math.hypot(p.x - me.x, p.z - me.z) > 0.3);
      bot.setControlState('jump', e.isInWater ? p.y > me.y - 0.2 : p.y > me.y + 0.6 || Boolean(e.isCollidedHorizontally));
      await sleepCtx(ctx, 50);
    }
  } finally {
    bot.clearControlStates();
  }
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
/** Walks to the death spot that found no way there, for the spot they were for. */
const noWay = new WeakMap<Bot, { at: number; n: number }>();
const dropMisses = new WeakMap<Bot, Map<number, number>>();

const dimName = (d: string) => (d === 'the_nether' ? 'Nether' : d === 'the_end' ? 'End' : d === 'overworld' ? 'Overworld' : d);

const hasPickaxe = (bot: Bot) => bot.inventory.items().some((i) => i.name.endsWith('_pickaxe'));

/** Rock over a spot within 30 blocks (where that much is loaded): it lies underground, in a cave or a mine. */
function roofOver(bot: Bot, p: Vec3): boolean {
  for (let dy = 2; dy <= 30; dy++) if (bot.blockAt(p.offset(0, dy, 0).floored())?.boundingBox === 'block') return true;
  return false;
}

const TREE = /leaves|log$|wood$|stem$|hyphae$|mushroom_block|vine|roots|wart_block|shroomlight/;

/**
 * Is p well under the ground, with 4 or more blocks of ground over it (leaves, logs, roots and vines
 * don't count)? Undefined where its column is not loaded. Recording 49's bot drowned in a swamp pool
 * under a lip of mud, 11 blocks below where it came back to life: taken for a mine, the way back went
 * along its trail, underground, and after 222 blocks dug its things despawned 36 blocks short.
 */
function buried(bot: Bot, p: Vec3): boolean | undefined {
  if (!bot.blockAt(p.floored())) return undefined;
  let ground = 0;
  for (let dy = 1; dy <= 40 && ground < 4; dy++) {
    const b = bot.blockAt(p.offset(0, dy, 0).floored());
    if (!b) break;
    if (b.boundingBox === 'block' && !TREE.test(b.name)) ground++;
  }
  return ground >= 4;
}

/**
 * A pickaxe from what is carried, or from a few logs close by: enough to dig down to the drops (stone
 * takes 1.15 s a block with a wooden one, 7.5 s by hand). Stone when 3 cobblestone are carried, as
 * they are once a wooden one has dug a way: it lasts 131 blocks to wood's 59. Recording 42's bot died
 * 26 blocks under the ground with its diamond pickaxe and iron gear, came back with no pickaxe ("Could
 * not find a way to the death spot"), got 3 logs, then waited out the night while its things despawned.
 */
async function stopgapPickaxe(ctx: SkillContext): Promise<string> {
  const { bot } = ctx;
  const { craftItem, mineBlock } = await import('./base.js');
  const tableId = ctx.mcData.blocksByName.crafting_table?.id;
  const table = countItem(bot, 'crafting_table') > 0 || (tableId !== undefined && bot.findBlock({ matching: tableId, maxDistance: 32 }) !== null);
  const wood = () => countItem(bot, 'log') * 4 + countItem(bot, 'planks');
  const sticks = countItem(bot, 'stick') >= 2 ? 0 : 2;
  const stone = ['cobblestone', 'cobbled_deepslate', 'blackstone'].some((n) => countItem(bot, n) >= 3);
  if (stone && wood() >= sticks + (table ? 0 : 4)) {
    try {
      await craftItem(ctx, 'stone_pickaxe', 1);
      return 'made a stone pickaxe to dig down to them';
    } catch (err) {
      checkAbort(ctx);
      log.debug(`recoverItems: no stone pickaxe (${(err as Error).message})`);
    }
  }
  // 3 planks for the head, 2 for the sticks (unless 2 are carried), 4 for a table.
  const need = 3 + sticks + (table ? 0 : 4);
  if (wood() < need) {
    const logs = Math.ceil((need - wood()) / 4);
    try {
      // Logs close by, not a long walk to trees on the skyline: the items' minutes are running.
      await mineBlock({ ...ctx, deadline: Math.min(ctx.deadline, Date.now() + 30_000) }, 'log', logs);
    } catch (err) {
      checkAbort(ctx);
      return `no wood for a pickaxe (${(err as Error).message})`;
    }
  }
  try {
    await craftItem(ctx, 'wooden_pickaxe', 1);
    return 'made a wooden pickaxe to dig down to them';
  } catch (err) {
    checkAbort(ctx);
    return `could not make a pickaxe (${(err as Error).message})`;
  }
}

/**
 * In the reflexes' walls or covered hole with danger still about outside: a crowd (blazes, wither
 * skeletons and the like, see netherCrowd) the size that walls are kept up against, or a blaze within
 * 24 blocks with the bot alight or under 16 health. What holds it in, for the note; undefined if
 * nothing does. Side run 13's bot, walled in 2 blocks from where it had died by a blaze spawner,
 * shooting blazes from its window, was sent back for its items: the walk dug the roof off its walls
 * as the window shut at 14 health, alight. A blaze hit it at once, a wither skeleton came, and it was
 * dead 14 s later.
 */
export function heldInCover(kind: string | undefined, crowd: number, crowdBar: number, blazes: number, health: number, alight: boolean): string | undefined {
  if (kind !== 'box' && kind !== 'hole') return undefined;
  if (crowd >= crowdBar) return `${crowd} blazes, wither skeletons and the like within 20 blocks`;
  if (blazes > 0 && (alight || health < 16)) return `${blazes === 1 ? 'a blaze' : `${blazes} blazes`} within 24 blocks (health ${Math.round(health)}/20${alight ? ', alight' : ''})`;
  return undefined;
}

export async function recoverItems(ctx: SkillContext): Promise<string> {
  const { bot } = ctx;
  const spot = deathSpot(bot);
  if (!spot) throw new SkillError('No recent death to go back to');
  if (spot.lostForGood) {
    clearDeathSpot(bot);
    throw new SkillError(`Nothing to fetch: ${spot.lostForGood}`);
  }
  const left = itemTimeLeft(bot);
  if (left <= 0) {
    clearDeathSpot(bot);
    throw new SkillError('Too late: the dropped items despawn after 5 minutes near them');
  }
  // Where they lie decides it before any walk: from this side of the portal too. Recording 50's bot,
  // killed by a piglin brute in a bastion, went back through the portal with no sword, armour or
  // pickaxe, found there that the items lay among the brutes, and then searched the Nether bare.
  const den = dangerAt(bot, spot.pos, spot.dimension);
  if (noGearHelps(den)) {
    clearDeathSpot(bot);
    throw new SkillError(`The items lie where ${den!.why}: no gear stands up to that, so they stay there. Make new tools.`);
  }
  const danger = den?.why ?? spot.danger;
  if (danger && !geared(bot)) {
    // On the far side of a portal they keep while the bot is away: back for them once geared
    // (recording 80's diamond pickaxe and iron armour, among wither skeletons by a fortress).
    if (spot.danger && dimensionOf(bot) !== spot.dimension) {
      throw new SkillError(`The items lie in a dangerous place (${danger}) on the other side of the portal, where they do not age: not going back there without a sword and armour. Back for them once you have those.`);
    }
    // Far off in this world, out of their tick range, they keep as well (recording 85's zombie spawner).
    if (spot.danger && itemsWaiting(bot, spot)) {
      throw new SkillError(`The items lie in a dangerous place (${danger}), ${Math.round(bot.entity.position.distanceTo(spot.pos))} blocks off, where they do not age while you are far from them: not going back there without a sword and armour. Back for them once you have those.`);
    }
    clearDeathSpot(bot);
    throw new SkillError(`The items lie in a dangerous place (${danger}): not going back there without a sword and armour. Left them.`);
  }
  const dim = dimensionOf(bot);
  if (dim !== spot.dimension && !worthFetching(spot.items)) {
    clearDeathSpot(bot);
    throw new SkillError(`Nothing worth a trip back through the portal: only common blocks and wood lie there. Let them go.`);
  }
  if (dim !== spot.dimension) {
    // Died in the Nether, respawned in the Overworld: their clock stands still until the bot is near
    // them again. Through the portal by it, as a player goes back for a diamond pickaxe.
    const viaNether = [dim, spot.dimension].every((d) => d === 'overworld' || d === 'the_nether');
    const portalId = ctx.mcData.blocksByName.nether_portal?.id;
    if (viaNether && portalId !== undefined && bot.findBlock({ matching: portalId, maxDistance: 32 })) {
      const went = await enterPortal(ctx);
      if (dimensionOf(bot) === spot.dimension) return `${went}, back for the items dropped at death: call recoverItems() again`;
    }
    throw new SkillError(
      viaNether
        ? `The items are in the ${dimName(spot.dimension)}; you are in the ${dimName(dim)}. Their 5 minutes stand still while you are away: go back to the portal (recall('nether portal (${dim})')), then call recoverItems() by it`
        : `The items are in the ${dimName(spot.dimension)}; you are in the ${dimName(dim)}`,
    );
  }
  // In the reflexes' walls or hole with what killed it still about: they wait, as a player waits in
  // a bunker, shooting from its window, before going out for the gear (see heldInCover).
  {
    const { shelterOf } = await import('../reflex/index.js');
    const { crowdToLeaveUnderCover } = await import('./nether.js');
    const kind = shelterOf(bot)?.type;
    const me = bot.entity.position;
    const blazes = Object.values(bot.entities).filter((e) => e.name === 'blaze' && !isDying(e) && e.position.distanceTo(me) <= 24).length;
    const held = heldInCover(kind, netherCrowd(bot), crowdToLeaveUnderCover(bot.health), blazes, bot.health, isOnFire(bot));
    if (held) {
      throw new SkillError(
        `In the reflexes' ${kind === 'hole' ? 'hole' : 'walls'} with ${held}: not out for the items now, among what you died to. They have about ${Math.round(left / 1000)} s left; call recoverItems() again once those are dead or gone (the reflexes shoot blazes from a window in the walls).`,
      );
    }
  }
  const before = inventoryCounts(bot);
  const where = `(${Math.floor(spot.pos.x)}, ${Math.floor(spot.pos.y)}, ${Math.floor(spot.pos.z)})`;
  const startDist = bot.entity.position.distanceTo(spot.pos);
  // A player runs at about 5.6 blocks a second; paths wind, so allow for half that. Only the last
  // stretch counts: further off than a player keeps chunks ticking, the items do not age.
  if (Math.min(startDist, TICK_RANGE) / 2.8 > left / 1000 + 30) {
    clearDeathSpot(bot);
    throw new SkillError(`The death spot ${where} is ${Math.round(startDist)} blocks away: too far to get there before the items despawn`);
  }
  // Drowned: the drops float up, so make for the water's surface over the spot, not the bottom.
  const centre = spot.surface ?? spot.pos;
  // Under rock or well below, with no pickaxe: one first, as a player knocks one together. Again
  // when it wears out on the way, as a wooden one can: a sealed run's broke digging back down its
  // stairs, 10 blocks from the gear, and the bot left everything as out of reach.
  // Under the ground, or (where that can't be told yet) well below the bot or under a roof.
  const underground = () => buried(bot, centre) ?? (Math.abs(bot.entity.position.y - centre.y) >= 8 || roofOver(bot, centre));
  let made = 0;
  const rearm = async (first = false): Promise<boolean> => {
    if (hasPickaxe(bot) || made >= 3 || timeLeft(ctx) < 20_000) return false;
    // Before setting out, only for a spot under the ground: one in a pool at the foot of a hill
    // needs none (recording 49 spent about 20 s on a wooden one first). Once a walk has failed, whenever
    // the spot is below or roofed over.
    if (first ? !underground() : !(bot.entity.position.y - centre.y >= 3 || roofOver(bot, centre))) return false;
    made++;
    log.debug(`recoverItems: ${await stopgapPickaxe(ctx)}`);
    // None to be had (no wood about): not again this call. A plain run spent 75 s on three tries.
    if (!hasPickaxe(bot)) made = 3;
    return hasPickaxe(bot);
  };
  await rearm(true);
  // Under the ground: back the way it came, down its own stairs and tunnels, in short walks the
  // pathfinder plans at once. Not for a spot out in the open, however far below the bot. In the
  // Nether always, where off its own tunnels and bridges is through the rock or over the lava sea, a
  // block across off the trail counted three along it, and only from where the trail is joined within
  // HOME_JOIN blocks: recording 85's bot, back through its portal for its gear 1270 blocks off by a
  // blaze spawner, its way out there a winding tunnel some 900 blocks of it dug with two diamond
  // pickaxes worn out, had only a stone pickaxe now; the way back joined the trail at its far end,
  // each waypoint "took too long to decide", and the legs after dug a new tunnel straight at it.
  const nether = dim === 'the_nether';
  const trail = trailBefore(bot, spot.at, spot.dimension);
  const onTrail = trail.length >= 2 && trail.at(-1)!.distanceTo(spot.pos) <= 8;
  let traced = '';
  const route = onTrail && bot.entity.position.distanceTo(centre) > 4 && (nether || underground()) ? routeBack(trail, bot.entity.position, 6, nether ? 3 : 1) : [];
  const me0 = bot.entity.position;
  const joinOff = route.length ? Math.hypot(route[0]!.x - me0.x, route[0]!.z - me0.z) + 2 * Math.abs(route[0]!.y - me0.y) : 0;
  if (nether && route.length && joinOff > HOME_JOIN) log.debug(`recoverItems: its trail is joined ${Math.round(joinOff)} blocks off at ${route[0]!.floored()}: not along it`);
  if (route.length && !(nether && joinOff > HOME_JOIN)) {
    let missed = 0;
    let done = 0;
    for (const w of route) {
      if (timeLeft(ctx) < 8000 || bot.entity.position.distanceTo(centre) <= 4) break;
      if (bot.entity.position.distanceTo(w) <= 2) continue;
      try {
        // The first a way off the trail to join it, through the rock maybe: more time.
        const far = bot.entity.position.distanceTo(w) > 8;
        await gotoGoal(ctx, new goals.GoalNear(w.x, w.y, w.z, 1.5), Math.min(far ? 25_000 : 15_000, Math.max(5000, timeLeft(ctx) - 6000)));
        done++;
        missed = 0;
      } catch (err) {
        checkAbort(ctx);
        log.debug(`recoverItems: trail waypoint ${w.floored()} not reached from ${bot.entity.position.floored()}: ${(err as Error).message.slice(0, 120)}`);
        if (await rearm()) continue;
        if (++missed >= 3) break;
      }
    }
    traced = ` (retraced its steps: ${done} of ${route.length} waypoints)`;
    const now = bot.entity.position.distanceTo(centre);
    if (now > 12 && timeLeft(ctx) < 8000 && now < startDist - 8) {
      return `Walked ${Math.round(startDist - now)} blocks back along its trail towards the death spot ${where}, ${Math.round(now)} to go: call recoverItems() again`;
    }
    // Round a bend of its trail that leads away for a while: on along it next call, not given up as
    // no way there.
    if (now > 12 && timeLeft(ctx) < 8000 && done >= 3) {
      return `Went ${done} of ${route.length} waypoints along its own trail towards the death spot ${where}, ${Math.round(now)} blocks off in a straight line: call recoverItems() again`;
    }
  }
  // In legs, as a player goes back to a mine they died in: over the spot first, then down to it.
  // One path from far off to deep underground is more than the pathfinder can plan in time (run 14:
  // "took too long to decide path" 47 blocks from its iron gear at y 6, and the gear despawned).
  let prev = Infinity;
  // Why the last leg's walk failed, for the note: recording 48's bot was told only "Could not find a
  // way to the death spot (68 blocks away)", three times, each within a second of setting out.
  let why = '';
  const { travelTo } = await import('./endgame.js');
  for (let leg = 0; bot.entity.position.distanceTo(centre) > 4; leg++) {
    const me = bot.entity.position;
    const now = me.distanceTo(centre);
    const flat = Math.hypot(centre.x - me.x, centre.z - me.z);
    const above = me.y - centre.y;
    if (leg >= 6 || now > prev - 2) {
      if (now <= 12) break;
      if (now < startDist - 8) return `Walked ${Math.round(startDist - now)} blocks towards the death spot ${where}, ${Math.round(now)} to go: call recoverItems() again`;
      // A third time with no way there: leave them, as a player gives up on gear behind lava and
      // goes to make more. Side run 2's bot was stuck on the same spot 22 blocks short three times.
      const n = noWay.get(bot)?.at === spot.at ? noWay.get(bot)!.n + 1 : 1;
      noWay.set(bot, { at: spot.at, n });
      if (n >= 3) {
        clearDeathSpot(bot);
        throw new SkillError(`Could not find a way to the death spot ${where} (${Math.round(now)} blocks away) for the third time${why ? ` (${why})` : ''}: left the items. Make new gear.`);
      }
      throw new SkillError(`Could not find a way to the death spot ${where} (${Math.round(now)} blocks away)${why ? `: ${why}` : ''}`);
    }
    prev = now;
    try {
      if (flat <= 5 && above >= 6 && hasPickaxe(bot)) await digDown(ctx, Math.floor(centre.y));
      // In the Nether, further off than a short walk: travelTo, which walks where there is a way and
      // goes through the rock, or up over the lava sea, where there is none. Recording 71's bot, back
      // through its portal for gear dropped by a blaze spawner 74 blocks off and 37 up, was led each
      // walk by the pathfinder 30 blocks to the end of a spit of land in the lava sea, stood there
      // on magma while the next search ran out of time, and was burned off it by the hot-floor reflex:
      // three turns, health 17 to 5, and a piglin killed it there. On that terrain, copied in, the old
      // walks got no closer in two calls; travelTo went 66 blocks across and 29 up in one.
      else if (nether && flat > 12) log.debug(`recoverItems: leg ${leg}: ${await travelTo(ctx, centre.x, centre.y, centre.z)}`);
      else if (flat > 24 && Math.abs(above) >= 10) await gotoGoal(ctx, new goals.GoalNearXZ(centre.x, centre.z, 3));
      else await gotoGoal(ctx, new goals.GoalNear(centre.x, centre.y, centre.z, 2));
    } catch (err) {
      checkAbort(ctx);
      why = (err as Error).message.slice(0, 200);
      log.debug(`recoverItems: leg ${leg} to ${where} failed: ${why}`);
      if (await rearm()) {
        prev = Infinity;
        continue;
      }
      const left = bot.entity.position.distanceTo(centre);
      if (left <= 12) break;
      if (timeLeft(ctx) < 8000) {
        if (left < startDist - 8) return `Walked ${Math.round(startDist - left)} blocks towards the death spot ${where}, ${Math.round(left)} to go: call recoverItems() again`;
        throw err;
      }
      // Try again from where it got to: a shorter path, or the next leg.
    }
  }
  // Items scatter a few blocks and drift in water; walk over each one. One the bot has twice failed
  // to get to (down a hole, inside a wall, bobbing in a flooded cave) is left, as a player gives up on it.
  let misses = dropMisses.get(bot);
  if (!misses) dropMisses.set(bot, (misses = new Map()));
  const reachable = () => dropsNear(ctx, centre, 10).filter((d) => (misses!.get(d.id) ?? 0) < 2);
  if (reachable().length) await rearm();
  for (let pass = 0; pass < 3; pass++) {
    const drops = reachable();
    if (!drops.length) break;
    for (const d of drops) {
      if (timeLeft(ctx) < 5000) break;
      if (!bot.entities[d.id]) continue;
      await gotoGoal(ctx, new goals.GoalNear(d.position.x, d.position.y, d.position.z, 0.5), 6000).catch(() => {});
      const at = bot.entities[d.id]?.position;
      const wet = (q: Vec3) => WATERY.has(bot.blockAt(q.floored())?.name ?? '');
      if (at && (wet(at) || wet(at.offset(0, -0.4, 0))) && at.distanceTo(bot.entity.position) < 8 && Math.abs(at.y - bot.entity.position.y) < 3) {
        await swimToDrop(ctx, d.id, 4000);
      }
      await sleepCtx(ctx, 150);
      if (bot.entities[d.id] && !(await rearm())) {
        misses.set(d.id, (misses.get(d.id) ?? 0) + 1);
        const q = bot.entities[d.id]!.position;
        log.debug(`recoverItems: missed a drop at ${q.toString()} (in ${bot.blockAt(q.floored())?.name ?? '?'}), from ${bot.entity.position.toString()}`);
      }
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
  return `At the death spot ${where}${traced}: picked up ${got}` + (rest ? `; ${rest} item stack(s) still there: call recoverItems() again` : '');
}

/** Mobs that leave a player alone unless provoked: no reason to stop resting for one. */
const PEACEFUL_UNTIL_HIT = new Set(['enderman', 'zombified_piglin', 'piglin', 'spider', 'cave_spider']);

/**
 * restUp(health = 16): stand still and let health come back, eating when food is below 18 (health
 * only regenerates with food 18 or more), or below 20 while health is 12 or less (with full food it
 * comes back several times as fast). Stops when a hostile mob comes within 10 blocks, or when
 * something it cannot see keeps hurting it there (3 health lost): that is no place to rest.
 */
export async function restUp(ctx: SkillContext, health = 16, maxSeconds = 40): Promise<string> {
  const { bot, mcData } = ctx;
  const want = Math.min(20, Math.max(1, Number(health) || 16));
  const start = bot.health;
  const end = Date.now() + Math.max(0, Math.min((Number(maxSeconds) || 40) * 1000, timeLeft(ctx) - 5000));
  let why = '';
  // Hurt while resting: a blaze 30 blocks off kept setting a bot alight as it stood healing on a
  // fortress bridge, 16 health to 9 in 12 s, and it stood on. Fire it was already alight with burns
  // out within 8 s (none of it counts); after that, a fresh burn means it is being shot at.
  const t0 = Date.now();
  let peak = bot.health;
  while (bot.health < want && Date.now() < end) {
    checkAbort(ctx);
    if (isOnFire(bot) && Date.now() - t0 < 8000) peak = bot.health;
    peak = Math.max(peak, bot.health);
    if (peak - bot.health >= 3) {
      why = `; stopped: hurt while resting (health ${Math.round(peak)} → ${Math.round(bot.health)}${isOnFire(bot) ? ', alight' : ''}) by something not close by: no place to rest`;
      break;
    }
    const me = bot.entity.position;
    const mob = Object.values(bot.entities).find(
      (e) => e !== bot.entity && isHostile(e, mcData) && !PEACEFUL_UNTIL_HIT.has(e.name ?? '') && e.position.distanceTo(me) < 10,
    );
    if (mob) {
      why = `; stopped: a ${mob.name} came close`;
      break;
    }
    if (bot.food < 18 || (bot.health <= 12 && bot.food < 20)) {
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
 * hideAndHeal(health = 14): badly hurt with monsters about, hole up as a player does: once this
 * action ends the bot digs a covered hole (three deep, roofed) where it stands, or close by, and
 * stays in it, eating, until health is back to that and no monster waits within 10 blocks (or 30 s
 * more), morning comes, or 4 minutes pass. Health only comes back with food 18 or more, so it throws
 * with food under 18 and nothing to eat (waitOutNight() at night then), and where there is nowhere
 * to dig in within 5 blocks.
 */
export async function hideAndHeal(ctx: SkillContext, health: unknown = 14): Promise<string> {
  const { bot, mcData } = ctx;
  const want = Math.min(20, Math.max(4, Math.round(Number(health) || 14)));
  if (bot.health >= want) throw new SkillError(`Health is ${Math.round(bot.health)}/20 already, at or over ${want}: no need to hide.`);
  if (bot.food < 18 && !bestFood(ctx, true)) {
    throw new SkillError(
      `Food is ${bot.food}/20 with nothing to eat: health only comes back with food 18 or more, so hiding would not heal.` +
        (isNightTime(bot) ? ' waitOutNight() to wait for morning in a hole instead, then get food.' : ' Get food first.'),
    );
  }
  if (!ctx.restUntilHealed) throw new SkillError('Hiding to heal needs the agent loop, which is not running here.');
  const feet = bot.entity.position.floored();
  const here = shelterPlan(bot, mcData, feet);
  if (!here.ok && !candidateSpots(bot, 5).some((p) => shelterPlan(bot, mcData, p).ok)) {
    throw new SkillError(
      `No spot to dig in within 5 blocks of (${feet.x}, ${feet.y}, ${feet.z}): ${here.why}. ` +
        'Walk onto plain ground (dirt or stone with no water close, and some dirt or cobblestone for the roof), then call hideAndHeal() again.',
    );
  }
  ctx.restUntilHealed(want);
  return (
    `Hiding to heal (health ${Math.round(bot.health)}/20, food ${bot.food}/20): when this action ends the bot digs a covered hole ${here.ok ? 'here' : 'close by'} ` +
    `and stays in it until health is back to ${want}. The reflexes still eat, and fight anything that gets in.`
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
    if (!/\bArrived at/.test(r) && s.pos.distanceTo(bot.entity.position) > 32 && !near(32)) return `${r} (going back to ${what} seen there ${when})`;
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
    name: 'hideAndHeal',
    signature: 'hideAndHeal(health = 14)',
    description:
      'Badly hurt with monsters about (at night, say): after this action the bot digs a covered hole where it stands and stays in it, eating, until health is back to that, then comes out. Throws with food under 18 and nothing to eat.',
    keywords: ['heal', 'health', 'hurt', 'low', 'hide', 'shelter', 'hole', 'night', 'monsters', 'rest'],
    source: 'base',
    run: (ctx, health) => hideAndHeal(ctx, health),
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
