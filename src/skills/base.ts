// Hand-written base skills. LLM code calls these as plain async functions, e.g. `await mineBlock('log', 5)`.
// Every skill honours the action's abort signal, and long ones stop near the deadline and report
// partial progress instead of being killed mid-way.

import type { Bot } from 'mineflayer';
import type { Block } from 'prismarine-block';
import type { Entity } from 'prismarine-entity';
import type { Item } from 'prismarine-item';
import { Vec3 } from 'vec3';
import pathfinderPkg from 'mineflayer-pathfinder';
import { countItem, normalizeName } from '../bot/inventory.js';
import { freeSlots, junk } from '../bot/housekeeping.js';
import { log } from '../log/logger.js';
import { craftRecipe, enoughWithAnyPlanks, type CraftRecipe } from '../bot/crafting.js';
import { ARMOR_SLOTS, ARMOR_TIERS, bestFood as bestFoodFor, bestOf, TIERS } from '../bot/gear.js';
import { isHostile, isNotableBlock, scanBlocks } from '../bot/observe.js';
import { slowDigsBarred, withSlowDigs } from '../bot/slowDigs.js';
import { guardingPiglin } from '../bot/piglinGuard.js';
import { abortable, abortableWithin, blockedByEntity, blockIds, checkAbort, FALLS, fallsSettled, findGround, findPlacementSpots, goNear, gotoGoal, have, isPlaceableAt, isSolid, nearestBlock, resolveBlockNames, resolveItemName, sleepCtx, stopMotion, surface, timeLeft, toVec3, watchDeath, watchPlans } from './helpers.js';
import { headUnderWater, readAir } from '../bot/water.js';
import { cliffEdge, holdChaseMoves, isFlyer, lavaNear, PvpWatch, riskyFooting, safeFooting, ShieldGuard, shotInSight, standNear, startCriticalHits, unsafeToChase, vantage } from '../bot/combat.js';
import { lowerShield } from '../bot/halt.js';
import { eatHeld } from '../bot/eating.js';
import { dropStaleCollect } from '../bot/collect.js';
import { installLookReach } from '../bot/lookReach.js';
import { dangerAt, geared, zonesToAvoid } from '../bot/danger.js';
import { blockInSight, facesBot, sightOf } from '../bot/sightings.js';
import { cooking, cookingNear } from '../bot/cooking.js';
import { launcher, shootMoving } from './end.js';
import { SkillError, type SkillContext, type SkillDef } from './types.js';

const { goals } = pathfinderPkg;
// Reach from the eyes for the look-at goal, GoalMineAt's and collectBlock's walks (see lookReach.ts).
installLookReach();

/**
 * A spot to mine a block from: where a face of it is in sight and reach, as GoalLookAtBlock, or beside
 * it at the feet or the head, or right under it, where the tunnel the walk digs bares that face.
 * GoalLookAtBlock looks along the world as it is: an ore shut in rock is in sight from no cell that is
 * still rock, so each search ran its 10 s out and the bot dug two blocks a plan toward it (recording
 * 40: 30 s on one iron ore 13 blocks off through stone, then gave it up).
 */
export class GoalMineAt extends goals.GoalLookAtBlock {
  override isEnd(node: Parameters<InstanceType<typeof goals.GoalLookAtBlock>['isEnd']>[0]): boolean {
    const dx = this.pos.x - node.x;
    const dy = this.pos.y - node.y;
    const dz = this.pos.z - node.z;
    if ((dy === 0 || dy === 1) && Math.abs(dx) + Math.abs(dz) === 1) return true;
    if (dy === 2 && dx === 0 && dz === 0) return true;
    return super.isEnd(node);
  }
}

// ---------------------------------------------------------------- movement

async function goTo(ctx: SkillContext, x: unknown, y?: unknown, z?: unknown): Promise<string> {
  const target = toVec3(x, y, z);
  await gotoGoal(ctx, new goals.GoalNear(target.x, target.y, target.z, 1));
  const p = ctx.bot.entity.position;
  return `Arrived near (${Math.floor(p.x)}, ${Math.floor(p.y)}, ${Math.floor(p.z)})`;
}

async function goToBlock(ctx: SkillContext, name: string, maxDistance = 64): Promise<string> {
  const names = resolveBlockNames(ctx, name);
  const block = nearestBlock(ctx, names, maxDistance);
  if (!block) throw new SkillError(`No ${name} within ${maxDistance} blocks. Try explore() first.`);
  const p = block.position;
  await gotoGoal(ctx, new goals.GoalGetToBlock(p.x, p.y, p.z));
  return `Next to ${block.name} at (${p.x}, ${p.y}, ${p.z})`;
}

const DIRECTIONS: Record<string, [number, number]> = {
  north: [0, -1],
  south: [0, 1],
  east: [1, 0],
  west: [-1, 0],
  northeast: [0.7071, -0.7071],
  northwest: [-0.7071, -0.7071],
  southeast: [0.7071, 0.7071],
  southwest: [-0.7071, 0.7071],
};
const DIR_ALIASES: Record<string, string> = { n: 'north', s: 'south', e: 'east', w: 'west', ne: 'northeast', nw: 'northwest', se: 'southeast', sw: 'southwest' };

// Where the bot has been, per bot and dimension, sampled every few seconds: explore('random') heads
// for new ground instead of a coin toss, which walked a hunter back and forth over the same hills.
interface Travel {
  trail: Array<{ x: number; z: number; dim: string }>;
  last?: string;
  lastStuck?: boolean;
}
const travels = new WeakMap<Bot, Travel>();
const dimOf = (bot: Bot) => String(bot.game?.dimension ?? '');

function travelOf(bot: Bot): Travel {
  let t = travels.get(bot);
  if (t) return t;
  const travel: Travel = { trail: [] };
  travels.set(bot, travel);
  const sample = () => {
    const p = bot.entity?.position;
    if (!p) return;
    const dim = dimOf(bot);
    const prev = travel.trail.at(-1);
    if (prev && prev.dim === dim && Math.hypot(prev.x - p.x, prev.z - p.z) < 8) return;
    travel.trail.push({ x: p.x, z: p.z, dim });
    if (travel.trail.length > 400) travel.trail.splice(0, travel.trail.length - 400);
  };
  sample();
  const timer = setInterval(sample, 3000);
  timer.unref?.();
  bot.once('end', () => clearInterval(timer));
  return travel;
}

/**
 * The share of the ground along a way (every 8 blocks out to dist, as far as the world is loaded)
 * whose top is water: the first block from 12 over the bot's level down that isn't air.
 */
export function surfaceWater(bot: Bot, from: Vec3, dx: number, dz: number, dist: number): number {
  const len = Math.hypot(dx, dz) || 1;
  let wet = 0;
  let seen = 0;
  for (let d = 8; d <= dist; d += 8) {
    const x = Math.floor(from.x + (dx / len) * d);
    const z = Math.floor(from.z + (dz / len) * d);
    for (let y = Math.floor(from.y) + 12; y >= Math.floor(from.y) - 12; y--) {
      const b = bot.blockAt(new Vec3(x, y, z));
      if (!b) break; // not loaded
      if (b.name === 'air' || b.name === 'cave_air' || (b.boundingBox === 'empty' && !/water|lava/.test(b.name))) continue;
      seen++;
      if (/water|seagrass|kelp/.test(b.name)) wet++;
      break;
    }
  }
  return seen ? wet / seen : 0;
}

/** The direction whose end point lies furthest from where the bot has been; it keeps its heading unless that got stuck. */
/** Does the straight line from `from`, `dist` blocks along (dx, dz), pass within `r` of `p`? */
export function segmentNear(from: { x: number; z: number }, dx: number, dz: number, dist: number, p: { x: number; z: number }, r: number): boolean {
  const len = Math.hypot(dx, dz) || 1;
  const ux = dx / len;
  const uz = dz / len;
  const t = Math.max(0, Math.min(dist, (p.x - from.x) * ux + (p.z - from.z) * uz));
  return Math.hypot(from.x + ux * t - p.x, from.z + uz * t - p.z) <= r;
}

export function freshDirection(
  trail: Array<{ x: number; z: number }>,
  from: { x: number; z: number },
  dist: number,
  last?: string,
  lastStuck?: boolean,
  rand = Math.random,
  wetness: (dx: number, dz: number) => number = () => 0,
): string {
  let best = 'north';
  let bestScore = -Infinity;
  for (const [k, [dx, dz]] of Object.entries(DIRECTIONS)) {
    const tx = from.x + dx * dist;
    const tz = from.z + dz * dist;
    let near = 2 * dist;
    for (const p of trail) near = Math.min(near, Math.hypot(p.x - tx, p.z - tz));
    // Open water that way (a lake, the sea): no trees or animals out there, and the bot only swims
    // back to the same shore. A bot on a coast explored into the sea for 9 minutes looking for food.
    let score = near + rand() * dist * 0.4 - wetness(dx, dz) * dist * 2;
    if (k === last) score += lastStuck ? -dist : dist * 0.3;
    if (score > bestScore) {
      bestScore = score;
      best = k;
    }
  }
  return best;
}

/** Under rock in the overworld, below y 56 with little sky light where it stands (a mine, a cave). */
export function undergroundIn(bot: Bot): boolean {
  if (!/overworld/.test(dimOf(bot))) return false;
  const p = bot.entity.position;
  if (p.y >= 56) return false;
  const light = (bot.blockAt(p.offset(0, 1, 0)) as unknown as { skyLight?: number } | null)?.skyLight;
  return light !== undefined && light < 8;
}

/**
 * Deep in rock in the overworld at any height: little sky light where it stands and 8 or more solid
 * blocks in the 30 over its head, as in a cave under a mountain (undergroundIn stops at y 56).
 * Recording 83's bot, in a cave at y 58 some 40 blocks under the trees with no pickaxe, explored 11
 * times in 14 minutes, each moving 0 or 1 blocks.
 */
export function deepInRock(bot: Bot): boolean {
  if (!/overworld/.test(dimOf(bot))) return false;
  const light = (bot.blockAt(bot.entity.position.offset(0, 1, 0)) as unknown as { skyLight?: number } | null)?.skyLight;
  return light !== undefined && light < 8 && underRock(bot, 8);
}

/**
 * Solid blocks over the bot's head, `n` or more of the 30 above it (3: under rock, not under a roof or
 * leaves); or, at the foot of a shaft one block wide open to the sky (nothing solid straight up),
 * rock (6 or more solid blocks over) on three or four sides. Recording 89's bot, having dug straight down from y 102 to y 16 for
 * iron, was taken for out in the open there: no branch mine with none in sight, and it was sent to
 * explore and climbed back up to y 64.
 */
export function underRock(bot: Pick<Bot, 'blockAt' | 'entity'>, n = 3): boolean {
  const p = bot.entity.position.floored();
  const over = (q: Vec3, need: number) => {
    let solid = 0;
    for (let dy = 2; dy <= 30 && solid < need; dy++) {
      const b = bot.blockAt(q.offset(0, dy, 0));
      if (b?.boundingBox === 'block' && !TREE.test(b.name)) solid++;
    }
    return solid;
  };
  const own = over(p, n);
  if (own >= n) return true;
  // Open straight up (the shaft), not a roof or an overhang with some rock over the head.
  if (own > 0) return false;
  let walls = 0;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) if (over(p.offset(dx, 0, dz), Math.max(n, 6)) >= Math.max(n, 6)) walls++;
  return walls >= 3;
}
/**
 * A tree is not rock: recording 47's bot, at the foot of the trunk it was cutting with two logs and
 * the leaves over its head, took itself for shut in, found nothing to climb on and tunnelled 12
 * blocks west before it went to the next tree.
 */
const TREE = /_log$|_wood$|_leaves$|_stem$|_hyphae$|mushroom_block$|^vine$|wart_block$|^shroomlight$|^bee_nest$|^mangrove_roots$/;

/**
 * Shut in under rock (a cave dropped into, no pickaxe): straight up, as climbUp leaves a mine, by
 * hand if it must, to `y` or the open sky. Recording 42's bot, back from a death with nothing, in a
 * cave under a hill with the trees 20 blocks up, had every walk "No path to the goal!" (no way in
 * 96 places) and spent its last 339 turns there, under 5 minutes, until stopped by hand.
 */
async function upOutOfRock(ctx: SkillContext, y: number): Promise<string> {
  const { climbUp } = await import('./progression.js');
  const y0 = ctx.bot.entity.position.y;
  const r = await climbUp(ctx, Math.min(300, Math.floor(y))).catch((err: Error) => {
    checkAbort(ctx);
    return `could not climb (${err.message})`;
  });
  if (ctx.bot.entity.position.y - y0 >= 1) climbingOut.set(ctx.bot, Date.now());
  return r;
}

/**
 * When the bot last climbed some way up out of rock (see upOutOfRock). By hand a climb gets a few
 * blocks a call, so the next call, still under rock, climbs on first instead of spending half its
 * time on a walk that finds no way again: the cave test's bot, climbing only after a failed walk,
 * got 1 to 3 blocks a call.
 */
const climbingOut = new WeakMap<Bot, number>();
// On up to the open sky once started, not just while 3 blocks are left overhead: the cavex test's
// bot, 2 blocks under the top, left off climbing and dug about by hand for 50 s getting nowhere.
const climbingOn = (bot: Bot) => Date.now() - (climbingOut.get(bot) ?? 0) < 120_000 && underRock(bot, 1);

export async function explore(ctx: SkillContext, direction = 'random', distance = 32): Promise<string> {
  const { bot, mcData } = ctx;
  const travel = travelOf(bot);
  let dir = normalizeName(direction).replace(/_/g, '');
  dir = DIR_ALIASES[dir] ?? dir;
  const dist = Math.max(8, Math.min(Number(distance) || 32, 128));
  // Underground in the overworld, under rock: a walk through caves goes wherever the pathfinder finds
  // a way, flooded caves included (a bot set off from a mine at y 42 and drowned in one 27 blocks on,
  // with no air in reach). Go back up first, as a player leaves a mine to look somewhere else.
  let pre = '';
  // In the reflexes' hole or walls with a crowd of blazes, wither skeletons and others about (the
  // Nether's, see netherCrowd):
  // somewhere new is off through the rock (slipAway), not out among them. Side run 2's bot, dug in at
  // full health by a spawner, was sent to explore, climbed out of its hole among as many as 13 blazes,
  // burned, ran into lava and died.
  {
    const { shelterOf } = await import('../reflex/index.js');
    const { netherCrowd } = await import('../reflex/senses.js');
    const kind = shelterOf(bot)?.type;
    const crowd = kind === 'hole' || kind === 'box' ? netherCrowd(bot) : 0;
    const { crowdToLeaveUnderCover } = await import('./nether.js');
    if (crowd >= crowdToLeaveUnderCover(bot.health)) {
      // Off through the rock, else a covered way walled in as it goes; with neither, out there is
      // among them, so it stays in for now (see leaveCrowdUnderCover).
      const { leaveCrowdUnderCover } = await import('./nether.js');
      const left = await leaveCrowdUnderCover(ctx);
      if (left) return `${left.note}; call ${left.stayed ? 'again later' : 'explore again to go on'}`;
    }
  }
  const y0 = bot.entity.position.y;
  if (undergroundIn(bot) || deepInRock(bot)) {
    const { climbUp } = await import('./progression.js');
    try {
      // On up to the open sky (climbUp stops there), not just to y 64: under a hill or a mountain the
      // walk from y 64 went back down through the caves (recording 83, below).
      pre = `${await climbUp(ctx, Math.max(64, Math.floor(y0) + 48))}. `;
    } catch (err) {
      checkAbort(ctx);
      pre = `Could not climb out first (${(err as Error).message}). `;
    }
    if (bot.entity.position.y - y0 >= 1) climbingOut.set(bot, Date.now());
  }
  // Climbing out of rock a call or two ago, and still under it: on up first.
  if (!pre && climbingOn(bot) && timeLeft(ctx) > 15_000) pre = `On up out of the rock: ${await upOutOfRock(ctx, bot.entity.position.y + 48)}. `;
  // Some way up and still under the rock: on up in the next call, not a walk from here, which goes
  // back down through the caves. Recording 83's bot, out of its portal at y -54 with no pickaxe and
  // no wood, climbed 4 to 12 blocks a call by hand, to y 52 to 61, and walked on for the rest of each
  // call, mostly back down, by up to 13 blocks; once a walk alone took it from y 61 to y 32. It stayed
  // between y 32 and y 61 for 30 minutes.
  if (pre && bot.entity.position.y - y0 >= 2 && underRock(bot, 1)) return `${pre}Still under the rock: call explore again to go on up.`;
  let seaNote = '';
  let atSea = false;
  let reach = dist;
  if (dir === 'random' || !DIRECTIONS[dir]) {
    const dim = dimOf(bot);
    // Not towards a place where mobs swarmed or killed the bot, until it is geared (a warden's, ever).
    const zones = zonesToAvoid(bot);
    const me = bot.entity.position;
    // Out at sea, water every way for `dist` blocks: look as far as the world is loaded for land, as
    // a player scans the horizon (a bot that respawned in the ocean picked a new way every 32 blocks).
    atSea = Object.values(DIRECTIONS).every(([ddx, ddz]) => surfaceWater(bot, me, ddx, ddz, dist) >= 0.9);
    reach = atSea ? 128 : dist;
    // At sea, land is the point, wherever the bot has been: weighed against "away from the trail",
    // the shore it swam out from always lost, and run 15's bot swam on out for 8 legs, 380 blocks.
    // So at sea: no trail, no dice, just the least water (the old heading where it is all the same).
    dir = freshDirection(atSea ? [] : travel.trail.filter((p) => p.dim === dim), me, dist, travel.last, travel.lastStuck, atSea ? () => 0.5 : Math.random, (ddx, ddz) =>
      (atSea ? 4 : 1) * surfaceWater(bot, me, ddx, ddz, reach) + (zones.some((z) => segmentNear(me, ddx, ddz, dist, z.pos, z.radius)) ? 1 : 0),
    );
    if (atSea && /random/.test(normalizeName(direction))) seaNote = ` (at sea: headed for the least water within ${reach} blocks)`;
  }
  const [dx, dz] = DIRECTIONS[dir]!;
  const start = bot.entity.position.clone();
  const tx = Math.round(start.x + dx * dist);
  const tz = Math.round(start.z + dz * dist);
  let note = '';
  const barred0 = slowDigsBarred(bot);
  // In the water out at sea: over toward the least water at the surface, as a player swims without
  // a boat, breathing all the way, until land is met (a step cut into a bank too high to get out
  // over). The walk's way goes down along the bottom, and the walk turns down a long swim under
  // water: the re-gear check's bot, set down in the sea off the spawn, explored "moved 0 blocks" (11
  // blocks under water with no air) and could not get out to make a crafting table.
  const wet = () => (bot.entity as unknown as { isInWater?: boolean }).isInWater === true;
  const swim = async (to: Vec3, ms: number) => {
    const { swimAshore } = await import('./progression.js');
    return swimAshore(ctx, to, ms).catch((e: Error) => (checkAbort(ctx), `stopped: ${e.message}`));
  };
  if (atSea && wet() && timeLeft(ctx) > 12_000) {
    const far = new Vec3(Math.round(start.x + dx * reach), Math.floor(start.y), Math.round(start.z + dz * reach));
    note = ` (swimming at the surface: ${await swim(far, Math.min(90_000, timeLeft(ctx) - 5000))})`;
  } else {
    try {
      // Within 2 blocks of the spot, not on it: the exact column can be one the last step can't take
      // (beside a trunk, under a branch): 5 of 8 explores in the mine-out test, a block short of it,
      // stood at the foot of an acacia until the walk was stopped as stuck or out of time.
      await gotoGoal(ctx, new goals.GoalNearXZ(tx, tz, 2));
    } catch (err) {
      checkAbort(ctx);
      note = ` (stopped early: ${(err as Error).message})`;
      // The pathfinder ran out of time to plan the whole way (a flooded cave, a maze of tunnels): go on
      // in short legs, each cheap to plan, as long as they get somewhere.
      if (/to decide path/.test((err as Error).message)) {
        let legs = 0;
        for (let leg = 0; leg < Math.ceil(dist / 8); leg++) {
          const p = bot.entity.position;
          const left = Math.hypot(tx - p.x, tz - p.z);
          if (left < 4 || timeLeft(ctx) < 8000) break;
          const step = Math.min(8, left);
          const before = p.clone();
          try {
            await gotoGoal(ctx, new goals.GoalNearXZ(p.x + ((tx - p.x) / left) * step, p.z + ((tz - p.z) / left) * step, 2), 15_000);
          } catch {
            checkAbort(ctx);
          }
          if (bot.entity.position.distanceTo(before) < 2) break;
          legs++;
        }
        if (legs) note = ` (planned the way in ${legs} short leg${legs === 1 ? '' : 's'}: the whole way was too much to work out at once)`;
      }
    }
  }
  // In the water with the walk's way going under it (in sight of land, so not "at sea"): over at
  // the surface instead.
  if (/under water/.test(note) && wet() && bot.entity.position.distanceTo(start) < 2 && timeLeft(ctx) > 12_000) {
    note = ` (the walk's way went under water; swimming at the surface instead: ${await swim(new Vec3(tx, Math.floor(start.y), tz), Math.min(60_000, timeLeft(ctx) - 5000))})`;
  }
  // No way at all from under rock: up and out first; the next call walks on from up there.
  if (!pre && /no path|no way there|stuck/i.test(note) && bot.entity.position.distanceTo(start) < 2 && underRock(bot) && timeLeft(ctx) > 15_000) {
    pre = `No way on from under the rock here: ${await upOutOfRock(ctx, bot.entity.position.y + 48)}. `;
  } else if (/no path/i.test(note) && bot.entity.position.distanceTo(start) < 2 && slowDigsBarred(bot) > barred0 && timeLeft(ctx) > 15_000) {
    // No way at all but through rock it has no tool for, and none overhead to climb out of (a pit
    // open to the sky): by hand, as a walk whose plan comes back empty does, which a search that
    // fails outright never tried. The cavex test's bot, a block short of the top with a pit wall to
    // climb, had its last three calls "No path to the goal!" at once.
    try {
      await withSlowDigs(bot, () => gotoGoal(ctx, new goals.GoalNearXZ(tx, tz, 2), Math.min(50_000, timeLeft(ctx) - 4000), { slowDigs: true }));
      note = ' (no way but through rock by hand: dug through)';
    } catch (err) {
      checkAbort(ctx);
      note = ` (no way but through rock by hand; digging on stopped: ${(err as Error).message})`;
    }
  }
  const end = bot.entity.position;
  const moved = Math.round(Math.hypot(end.x - start.x, end.z - start.z));
  travel.last = dir;
  travel.lastStuck = moved < Math.min(8, dist / 2);
  const scan = scanBlocks(bot, mcData, 16);
  const notable = [...scan.nearest.entries()]
    .filter(([n]) => isNotableBlock(n))
    .sort((a, b) => a[1].dist - b[1].dist)
    .slice(0, 10)
    .map(([n, v]) => `${n} ${Math.round(v.dist)}m`);
  return `${pre}Explored ${dir}${seaNote}: moved ${moved} blocks to (${Math.floor(end.x)}, ${Math.floor(end.y)}, ${Math.floor(end.z)})${note}. Notable nearby: ${notable.join(', ') || 'nothing'}`;
}

// ---------------------------------------------------------------- gathering

const NEIGHBOURS = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 1, 0), new Vec3(0, -1, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];

/**
 * How deep under water a block sits, for a dive: the height of the highest water block within 16
 * straight above it, through solid blocks such as a shipwreck's deck and the air pockets its cabins
 * can hold, or the water standing anywhere in the 32 blocks above it, if more (a lake 10 deep over 20
 * blocks of rock still means a shaft that floods or a swim down to dig: a bot drowned going for iron
 * 20 blocks under a lake bed when this looked only 16 up). 0 if none. 4 or more is a dive the bot
 * can't finish on one breath. A shallow stream far above is no matter.
 *
 * Only water below `ceiling` (a y) counts: water over the bot's own head is no matter for a block the
 * bot gets to without going up through it. Recording 90's bot, at y 18 under a lake at y 35 to 39,
 * took every iron ore round it, the one in sight among them, for a dive, and gave up on all of them.
 */
export function waterAbove(ctx: SkillContext, p: Vec3, ceiling = Infinity): number {
  let top = 0;
  let water = 0;
  for (let dy = 1; dy <= 32 && p.y + dy < ceiling; dy++) {
    const n = ctx.bot.blockAt(p.offset(0, dy, 0))?.name;
    if (n === 'water' || n === 'bubble_column' || n === 'seagrass' || n === 'tall_seagrass' || n === 'kelp' || n === 'kelp_plant') {
      water++;
      if (dy <= 16) top = dy;
    }
  }
  return Math.max(top, water);
}

/** Distance plus penalties for blocks that are slow or risky to reach. Infinity = skip. */
function miningCost(ctx: SkillContext, p: Vec3, me: Vec3): number {
  let water = 0;
  let open = 0;
  for (const d of NEIGHBOURS) {
    const b = ctx.bot.blockAt(p.plus(d));
    const n = b?.name ?? 'air';
    if (n === 'lava') return Infinity;
    if (n === 'water' || n === 'bubble_column') water++;
    else if (!isSolid(b)) open++;
  }
  let cost = p.distanceTo(me) + 2 * Math.max(0, p.y - me.y - 1);
  if (water > 0) cost += 24; // under or beside water
  if (open === 0 && water === 0) cost += 3; // buried: has to be dug to
  // Where mobs swarmed or killed the bot: any other block within reach first, until it is geared.
  const den = dangerAt(ctx.bot, p);
  if (den && (den.always || !geared(ctx.bot))) cost += 60;
  return cost;
}

/**
 * The nearest of these blocks out in the open beyond `near` blocks and within `range` (as far as the
 * loaded world goes): nothing but air, leaves or logs over it, so a player would see it from afar, as
 * trees on the skyline. Ore inside a hill does not count.
 */
/** Whether a block found far off can be seen from where the bot stands: not from under rock, nor from well below it. */
export function skylineSeen(bot: Pick<Bot, 'blockAt' | 'entity'>, p: Vec3): boolean {
  return !underRock(bot) && p.y - bot.entity.position.y <= 24;
}

export function farInSight(bot: Bot, ids: number[], near: number, range = 128, skip?: Set<string>): Vec3 | undefined {
  const me = bot.entity.position;
  // Not one of those a walk never got to, nor another block of the same tree or vein: the next one
  // up a trunk is no easier to reach. The game 2 bot in a desert walked 46 blocks to a tree it had
  // already failed to reach, gave up there, explored 46 blocks back, and saw it again, every 20 s.
  const skipped = [...(skip ?? [])].map((k) => k.replace(/[()\s]/g, '').split(',').map(Number));
  const sameAsSkipped = (p: Vec3) => skipped.some(([x, , z]) => Math.abs(p.x - x!) <= 2 && Math.abs(p.z - z!) <= 2);
  const open = (p: Vec3) => {
    for (let y = 1; y <= 24; y++) {
      const b = bot.blockAt(p.offset(0, y, 0));
      if (!b) return true;
      if (b.name === 'air' || b.name === 'cave_air') {
        if (y >= 3) return true;
        continue;
      }
      if (!/_leaves$|_log$|_stem$|^vine$|^snow$/.test(b.name)) return false;
    }
    return true;
  };
  return bot
    .findBlocks({ matching: ids, maxDistance: range, count: 64 })
    .filter((p) => p.distanceTo(me) > near && !sameAsSkipped(p) && open(p))
    .sort((a, b) => a.distanceTo(me) - b.distanceTo(me))[0];
}

/** Blocks the bot ran low on air going for, per bot: not worth another dive this session. */
const diveFailed = new WeakMap<Bot, Set<string>>();

/**
 * Blocks a walk never got to (sealed in rock past what a 30 s route digs, up a cliff), per bot:
 * position → until when to leave them be. Without it each call starts afresh: run 18 spent two
 * turns running on the same two iron ores at y 3, 30 s each, and mined nothing.
 */
const unreachableBlocks = new WeakMap<object, Map<string, number>>();
export function markUnreachable(bot: Bot, ps: Vec3[], ms = 300_000, now = Date.now()): void {
  let m = unreachableBlocks.get(bot);
  if (!m) unreachableBlocks.set(bot, (m = new Map()));
  for (const [k, t] of m) if (t <= now) m.delete(k);
  for (const p of ps) m.set(p.toString(), now + ms);
}
/** Positions to leave be now: marked unreachable, and not since come within reach. */
export function leftBe(bot: Bot, now = Date.now()): Set<string> {
  const out = new Set<string>();
  const m = unreachableBlocks.get(bot);
  if (!m) return out;
  const eye = bot.entity.position.offset(0, 1.62, 0);
  for (const [k, t] of m) {
    if (t <= now) continue;
    const [x, y, z] = k.replace(/[()]/g, '').split(',').map(Number) as [number, number, number];
    if (eye.distanceTo(new Vec3(x + 0.5, y + 0.5, z + 0.5)) > 4.5) out.add(k);
  }
  return out;
}

export async function mineBlock(ctx: SkillContext, name: string, count = 1): Promise<string> {
  const { bot } = ctx;
  const want = Math.max(1, Math.floor(Number(count) || 1));
  const names = resolveBlockNames(ctx, name);
  const ids = blockIds(ctx, names);
  // Progress is what reaches the inventory (stone → cobblestone), not blocks broken: drops that
  // fall into water or lava don't count. Blocks with no fixed drop (leaves) count as broken.
  const dropIds = new Set<number>(ids.flatMap((id) => (ctx.mcData.blocks[id]?.drops ?? []).filter((d): d is number => typeof d === 'number')));
  // Gravel breaks into flint now and then; the data lists gravel alone. Counted only as gravel, a
  // gravel that gave flint was not one mined, and the full-bag test's bot, with both gravel in front
  // of it dug, went off to gravel 49 blocks away for its second and lost its way.
  if (names.some((n) => n.endsWith('gravel')) && ctx.mcData.itemsByName.flint) dropIds.add(ctx.mcData.itemsByName.flint.id);
  const held = () => bot.inventory.items().reduce((n, i) => (dropIds.has(i.type) ? n + i.count : n), 0);
  const heldAtStart = held();
  let broken = 0;
  let lostDrops = 0;
  const got = () => (dropIds.size ? held() - heldAtStart : broken);
  // Not those a walk in an earlier call never got to, for a while (unless the bot is next to one now).
  const failed = leftBe(bot);
  const passed = failed.size;
  const deep = new Set<string>();
  const dugTowards = new Set<string>();
  let walkedFar = false;
  // Where a dig down towards a block stopped at a deep drop on every side: the bot is over a cave
  // there (see the walk failures below).
  let overDrop: Vec3 | undefined;
  // Blocks gone back to after a full bag stopped their pickup (see the catch below), and how often.
  const bagRetries = new Map<string, number>();
  const inCave = (p: Vec3) => !!overDrop && p.y <= overDrop.y - 6 && Math.hypot(p.x - overDrop.x, p.z - overDrop.z) <= 32;
  let farNote = '';
  let dives = diveFailed.get(bot);
  if (!dives) diveFailed.set(bot, (dives = new Set()));
  const errors: string[] = [];
  let stoppedEarly = '';
  // Climbed up out of rock towards a block over the bot's head, once a call (see the catch below).
  let climbed = false;
  let climbedUp = 0;
  // The block just broken: the next one next to it comes first, so a vein or a tree is taken whole
  // instead of one block here and one there.
  let last: Vec3 | undefined;
  const trunkBases: Array<{ pos: Vec3; sapling: string }> = [];
  // Ore: once the count is in, the rest of the vein the bot stands at, as a player takes it, while
  // there is room in the bag and time in the call. Recording 40 mined the one iron ore it still
  // lacked and left two more touching it; it came back for those 3 minutes later, for the bucket.
  const vein = names.every((n) => n.endsWith('_ore') && !n.startsWith('nether_'));
  const mined: Vec3[] = [];
  let veinTaken = 0;
  // Ore only where a player would see it (see sightOf): a face open to the air toward the bot and a
  // clear line to it, or next to ore dug this call (the player looks into the hole). findBlocks finds
  // ore through rock, and the bot dug straight to ore no player could see. With none in sight under
  // rock, it branch-mines on, as a player does, and looks again as the walls open.
  const ore = names.every((n) => /_ore$|^ancient_debris$/.test(n));
  const byDug = (p: Vec3) => mined.some((m) => Math.abs(m.x - p.x) <= 1 && Math.abs(m.y - p.y) <= 1 && Math.abs(m.z - p.z) <= 1);
  let branched = 0;
  let branchLegs = 0;
  let branchNote = '';
  // Blocks left be because piglins were about (see below).
  const guardedSeen = new Set<string>();

  for (;;) {
    const inVein = got() >= want;
    if (inVein && !(vein && mined.length && veinTaken < VEIN_MAX && freeSlots(bot) > 0 && timeLeft(ctx) > 20_000)) break;
    checkAbort(ctx);
    if (timeLeft(ctx) < 6000) {
      stoppedEarly = ' (stopped early to stay within the time limit)';
      break;
    }
    // The 64 nearest past those given up on: findBlocks counts those too, so with 64 nearest given up
    // (stone on the sea bed, too deep to dive for) it found the same 64 again and never looked past
    // them. Recording 45's bot, by the sea in a desert after a death, was told "no stone within 48
    // blocks" four turns running with stone under the sand round it.
    let positions = bot
      .findBlocks({
        matching: ids,
        maxDistance: 48,
        count: Math.min(2048, 64 + failed.size),
        // Ore: only those with a face open toward the bot, or by ore dug (the nearest 64 through
        // rock would leave out those in sight farther off).
        ...(ore ? { useExtraInfo: (b: { position: Vec3 }) => byDug(b.position) || facesBot(bot, b.position) } : {}),
      })
      .filter((p) => !failed.has(p.toString()));
    if (ore) positions = positions.filter((p) => byDug(p) || sightOf(bot, p, ids)?.equals(p));
    // Gold ore with a piglin about: left be, as breaking it turns every piglin within 16 blocks on the
    // bot, seen or not (see piglinGuard.ts). Looked at afresh each time round: piglins wander off.
    positions = positions.filter((p) => {
      if (!guardingPiglin(bot, p, 4.5)) return true;
      guardedSeen.add(p.toString());
      return false;
    });
    if (inVein) {
      positions = veinNext(positions, mined, bot.entity.position);
      if (!positions.length) break;
    }
    if (!positions.length) {
      // Not when the ore is in sight and only piglins keep the bot off it: a branch on finds more ore
      // with the same piglins about (the first check's bot branch-mined 44 blocks over 43 s, and came
      // back with the same answer). Better told at once, to do something else or come back later.
      if (ore && !guardedSeen.size && branchLegs < 4 && timeLeft(ctx) > 20_000 && underRock(bot)) {
        // Down a mine with none in sight: a branch on, 16 blocks a leg, stopping when ore shows in the
        // walls; a quarter turn where a leg got nowhere (lava, water, a drop ahead).
        branchLegs++;
        const { tunnel, heading, facing, COMPASS_ORDER } = await import('./progression.js');
        const way = heading.get(bot) ?? facing(bot);
        const k = COMPASS_ORDER.indexOf(way);
        let moved = 0;
        for (const w of [way, COMPASS_ORDER[(k + 1) % 4]!, COMPASS_ORDER[(k + 3) % 4]!]) {
          if (timeLeft(ctx) < 15_000) break;
          const from = bot.entity.position.clone();
          // Not stopped by ore given up on (deep under water, a walk that failed): recording 90's bot, at
          // y 18 by a flooded pit with iron at its bottom, too deep to dive for, saw every leg stop at
          // once, "Tunnelled 0 blocks (stopped: iron_ore in sight)", 14 calls running.
          const r = await tunnel(ctx, w, 16, names, { stopOk: (p) => !failed.has(p.toString()) && !deep.has(p.toString()) && !guardingPiglin(bot, p, 4.5) }).catch((e: Error) => (checkAbort(ctx), e.message));
          moved = Math.round(bot.entity.position.distanceTo(from));
          log.debug(`mineBlock: no ${name} in sight; branch ${w}: ${r}`);
          if (moved >= 2) break;
        }
        branched += moved;
        if (moved >= 2) continue;
      }
      if (branched) branchNote = ` (branch-mined ${branched} blocks at y ${Math.floor(bot.entity.position.y)} and none showed)`;
      if (got() === 0) {
        // None within 48 blocks: a player looks further, to trees on the skyline. Run 15 started 32
        // blocks from a forest, saw "no log within 48 blocks", and explored the other way out to sea.
        // Not from down a mine: no skyline is seen from there. Recording 58's bot, at y -35 by the lava
        // with raw iron to smelt, set off for a log 117 blocks off on the surface, 97 blocks over it.
        let seen = !walkedFar && timeLeft(ctx) > 15_000 ? farInSight(bot, ids, 48, 128, failed) : undefined;
        // Ore on a far hillside: only with a clear line to it (see sightOf).
        if (seen && ore && !sightOf(bot, seen, ids)?.equals(seen)) seen = undefined;
        const far = seen && skylineSeen(bot, seen) ? seen : undefined;
        if (seen && !far) log.debug(`mineBlock: ${name} at ${seen} not in sight from down here (${Math.round(seen.y - bot.entity.position.y)} blocks up)`);
        if (far) {
          walkedFar = true;
          const from = bot.entity.position.clone();
          ctx.log(`${name} in sight ${Math.round(far.distanceTo(from))} blocks off: walking over`);
          await gotoGoal(ctx, new goals.GoalNear(far.x, far.y, far.z, 12), Math.min(45_000, timeLeft(ctx) - 8000)).catch((err) => {
            checkAbort(ctx);
            log.debug(`mineBlock: walking to the ${name} at ${far} failed: ${(err as Error).message}`);
          });
          farNote = ` (walked ${Math.round(bot.entity.position.distanceTo(from))} blocks towards the ${name} seen at ${Math.round(far.x)}, ${Math.round(far.y)}, ${Math.round(far.z)})`;
          // Still well short of it: across water or up a cliff, by the way the walk went. Leave it be
          // for a while, so the next call looks for another rather than walking at this one again.
          if (bot.entity.position.distanceTo(far) > 16) {
            markUnreachable(bot, [far]);
            failed.add(far.toString());
          }
          continue;
        }
        const under = deep.size ? ` (${deep.size} more deep under water, too far down to dive for)` : '';
        const leftNote = passed ? ` (${passed} block(s) left be: a walk to them failed in the last 5 minutes)` : '';
        const pigNote = guardedSeen.size
          ? ` (${guardedSeen.size} left be with piglins within 16 blocks: breaking gold ore turns every piglin about on you, seen or not; mine it once they are gone, or elsewhere)`
          : '';
        throw new SkillError(`No ${name}${ore ? ' in sight' : ''} within 48 blocks${failed.size ? ' that the bot could reach' : ''}${under}${leftNote}${pigNote}${farNote}${branchNote}. Try explore() first.`);
      }
      stoppedEarly = guardedSeen.size ? ` (the rest left be: piglins within 16 blocks of it, and breaking it angers them)` : ` (no more ${name} nearby)`;
      break;
    }
    // Nearest first, adjusted for how hard the block is to get to: one in the canopy means towering
    // up, one under water means swimming down and digging blind, one next to lava is not worth it.
    const me = bot.entity.position;
    const scored = positions
      .filter((p) => {
        // A snow layer on a tree's crown: a player does not climb trees for snow.
        const b = bot.blockAt(p);
        if (b && !b.shapes.length && /_leaves$/.test(bot.blockAt(p.offset(0, -1, 0))?.name ?? '')) return false;
        if (!dives.has(p.toString()) && waterAbove(ctx, p, Math.floor(me.y) + 2) < 4) return true;
        deep.add(p.toString());
        return false;
      })
      .map((p) => ({ p, cost: miningCost(ctx, p, me) - (last && p.distanceTo(last) <= 1.8 ? 4 : 0) }))
      .filter((c) => Number.isFinite(c.cost))
      .sort((a, b) => a.cost - b.cost);
    if (!scored.length) {
      for (const p of positions) failed.add(p.toString());
      continue;
    }
    const block = bot.blockAt(scored[0]!.p);
    log.debug(`mineBlock: ${block?.name} at ${scored[0]!.p} (cost ${scored[0]!.cost.toFixed(1)}, water above ${waterAbove(ctx, scored[0]!.p, Math.floor(me.y) + 2)}, ${deep.size} skipped as deep)`);
    if (!block) {
      failed.add(scored[0]!.p.toString());
      continue;
    }
    const harvest = (block as unknown as { harvestTools?: Record<string, boolean> }).harvestTools;
    if (harvest) {
      const toolIds = Object.keys(harvest).map(Number);
      if (!bot.inventory.items().some((i) => toolIds.includes(i.type))) {
        const toolNames = toolIds.map((id) => ctx.mcData.items[id]?.name).filter(Boolean);
        const weakest = toolNames.find((n) => n?.startsWith('wooden_')) ?? toolNames[0];
        throw new SkillError(`${block.name} drops nothing without the right tool (e.g. ${weakest}). Craft one first.`);
      }
    }
    // Ore well below the bot (run 14: iron 27 blocks down, "took longer than 30s" twice a turn for
    // four turns): dig down to its level first, as a player would, straight down or in a staircase,
    // then walk over to it. One pathfinder route that digs 27 blocks down and across is more than
    // the 30 s a block gets. Once per block: if the dig gets nowhere, the walk tries as before.
    const below = Math.floor(me.y) - block.position.y;
    // Not down into a cave a dig has already stopped over at a drop (see overDrop): the walk alone, then.
    if (below >= 10 && Math.hypot(block.position.x - me.x, block.position.z - me.z) <= 24 && !dugTowards.has(block.position.toString()) && !inCave(block.position) && timeLeft(ctx) > 15_000) {
      dugTowards.add(block.position.toString());
      const { digDown } = await import('./progression.js');
      try {
        const r = await digDown(ctx, block.position.y);
        log.debug(`mineBlock: ${block.name} ${below} blocks down: ${r}`);
      } catch (err) {
        // Stopped under water short of air (the drowning reflex too): the way down is a dive, and
        // that block and the rest of its vein are left be, as for a dive cut short at the block.
        // Recording 57 was hauled up for air 217 times from the way down to iron under a flooded
        // cave, and chose the same iron 216 times.
        const air = readAir(bot);
        if (headUnderWater(bot) && air >= 0 && air <= 12) {
          for (const p of [block.position, ...positions.filter((q) => q.distanceTo(block.position) <= 6)]) dives.add(p.toString());
        }
        checkAbort(ctx);
        if (/deep drop/.test((err as Error).message)) overDrop = bot.entity.position.floored();
        log.debug(`mineBlock: digging down to ${block.name} failed: ${(err as Error).message}`);
      }
      continue;
    }
    const before = got();
    // Gravel or sand on top of the one dug falls into its place a few ticks later.
    const above = bot.blockAt(block.position.offset(0, 1, 0));
    const fallsIn = !!above && ids.includes(above.type) && FALLS.test(above.name);
    // A full bag: room first, or the ore stays on the ground (and collectBlock, with nowhere to put
    // it, gives up with "There are no defined chest locations!": recording 28, 5 times in one turn).
    // An empty slot, even with room on a stack of what drops: collectBlock gives up whenever none is
    // empty. Recording 41's bot, with 2 raw iron in a stack and no empty slot, failed so at four iron
    // ores in 13 s and lost the turn. And one more: stone dug on the way fills a single free slot
    // (recording 46, at gravel).
    if (freeSlots(bot) < 2) {
      const { makeRoom } = await import('./progression.js');
      // Not what is being mined: the flint from the gravel was thrown out as over the 8 kept.
      const drops = [...dropIds].map((id) => ctx.mcData.items[id]?.name ?? '');
      await makeRoom(ctx, undefined, [block.name, ...drops, ...(block.name === 'gravel' ? ['flint'] : [])]);
    }
    // At the block, under water: one whose only open sides are under water (the top of a shipwreck)
    // would keep the bot down, digging and gathering, until the drowning reflex hauls it up.
    let outOfAir = false;
    // Ahead of the drowning reflex (it cuts in at 10 with no air close), so the dive is put down as
    // failed here; cut short by the reflex, it went unrecorded and the next turn dived again.
    const airWatch = setInterval(() => {
      const air = readAir(bot);
      if (outOfAir || air < 0 || air > 12 || !headUnderWater(bot)) return;
      outOfAir = true;
      bot.collectBlock.cancelTask().catch(() => {});
      stopMotion(ctx);
    }, 250);
    try {
      // One unreachable block must not eat the whole action's time budget. Too little time left to
      // get anywhere: stop here and report what was mined, rather than fail on a walk cut short.
      const budget = Math.min(inVein ? 8000 : 30_000, timeLeft(ctx) - 4000);
      if (budget < 6000 && got() > 0) {
        stoppedEarly = ' (stopped early to stay within the time limit)';
        clearInterval(airWatch);
        break;
      }
      const collect = async (ms: number) => {
        // A collect of before still waiting on a drop it cannot pick up holds up this one, standing,
        // until the drop despawns (see dropStaleCollect): recording 71, five minutes of no block got.
        if (dropStaleCollect(bot)) log.debug(`mineBlock: dropped a collect left over from before (it was waiting on a drop)`);
        const plans = watchPlans(bot);
        try {
          await abortableWithin(ctx, bot.collectBlock.collect(block, { ignoreNoPath: false }), ms, `Reaching ${block.name} at ${block.position}`, () => {
            bot.collectBlock.cancelTask().catch(() => {});
            stopMotion(ctx);
            // Given up on: nothing waits for it to end (cancelTask does not end a wait for a drop).
            dropStaleCollect(bot);
          });
        } catch (err) {
          if (err instanceof SkillError && /took longer than/.test(err.message)) throw new SkillError(`${err.message} (${plans.describe()})`);
          throw err;
        } finally {
          plans.stop();
        }
        if (outOfAir) throw new SkillError('out of air');
        // The pickup packet, or the server putting a refused block back, can trail the dig a tick or two.
        if (got() <= before) await sleepCtx(ctx, 400);
      };
      // Walk there with gotoGoal, then let collectBlock dig. Its own walk, pathfinder.goto(), takes an
      // empty plan (no way there) for having arrived, and collectBlock then digs from where the bot
      // stands: recording 39's bot, in a pocket at y 63 with no pickaxe, "broke" 3 logs 10 blocks over
      // its head in each of its last six turns (the server ignores a dig out of reach, so nothing
      // dropped); and a log within reach behind rock breaks (the server checks distance, not sight),
      // its drop out of reach on the surface. gotoGoal tells no way from a way, and digs rock by hand
      // or builds up when that is all there is.
      // Climbing out of rock towards it a call ago and still under rock: on up first, and leave the
      // walk on from up there to the next call if this one has little time left.
      if (!climbed && block.position.y - bot.entity.position.y >= 2 && climbingOn(bot) && timeLeft(ctx) > 15_000) {
        climbed = true;
        const y0 = bot.entity.position.y;
        const r = await upOutOfRock(ctx, block.position.y);
        log.debug(`mineBlock: on up out of the rock towards the ${block.name}: ${r}`);
        climbedUp += Math.max(0, Math.round(bot.entity.position.y - y0));
        if (climbedUp && timeLeft(ctx) < 12_000) {
          clearInterval(airWatch);
          break;
        }
      }
      if (!block.shapes.length) {
        // Nothing to collide with (a snow layer): no ray stops on it, so a look-at goal never ends and
        // collectBlock never digs it; the pathfinder searched until it gave up. Side run 2's bot, in
        // snow country with no chickens about, went for snow layers 5 at a time for 12 turns and dug
        // none. A player steps up to it, looks down at it and digs it, and the snowball drops at its feet.
        const p = block.position;
        if (bot.entity.position.distanceTo(p.offset(0.5, 0, 0.5)) > 1.8) await gotoGoal(ctx, new goals.GoalNear(p.x, p.y, p.z, 1), Math.min(budget, timeLeft(ctx) - 4000));
        if (outOfAir) throw new SkillError('out of air');
        if (bot.entity.position.distanceTo(p.offset(0.5, 0, 0.5)) > 4) throw new SkillError(`Could not get to the ${block.name} at ${p}`);
        await abortable(ctx, bot.tool.equipForBlock(block, {})).catch(() => {});
        await abortableWithin(ctx, bot.dig(block, true, new Vec3(0, 1, 0)), 5000, `Digging the ${block.name} at ${p}`, () => bot.stopDigging());
        await sleepCtx(ctx, 300);
        // The drop lands in the cell dug: step into it (it is open now) to pick it up.
        const me = bot.entity.position;
        if (Math.hypot(me.x - p.x - 0.5, me.z - p.z - 0.5) > 0.8 && bot.blockAt(p)?.type !== block.type) {
          await gotoGoal(ctx, new goals.GoalNear(p.x + 0.5, p.y, p.z + 0.5, 0.3), 4000).catch(() => checkAbort(ctx));
          await sleepCtx(ctx, 300);
        }
      } else {
        const look = new GoalMineAt(block.position, bot.world as never);
        if (!look.isEnd(bot.entity.position.floored() as never)) await gotoGoal(ctx, look, Math.min(budget, timeLeft(ctx) - 4000));
        if (outOfAir) throw new SkillError('out of air');
        await collect(Math.max(3000, Math.min(20_000, timeLeft(ctx) - 3000)));
      }
      if (got() <= before && bot.blockAt(block.position)?.type === block.type) {
        throw new SkillError(`Could not reach the ${block.name} at ${block.position}: it would not break from ${bot.entity.position.floored()}`);
      }
      broken++;
      last = block.position.clone();
      mined.push(last);
      if (inVein) veinTaken++;
      const sapling = saplingFor(block.name);
      if (sapling && DIRT.has(bot.blockAt(block.position.offset(0, -1, 0))?.name ?? '')) trunkBases.push({ pos: block.position.clone(), sapling });
      if (dropIds.size && got() <= before) lostDrops++;
      // A player waits for it to land and takes it next (it is next to the one just dug). Searched for
      // while it was still falling, the second of two gravel in the full-bag test was a block in the
      // air, and mineBlock went off to gravel 49 blocks away, dug out through the stone and lost
      // its way there.
      if (fallsIn) await fallsSettled(ctx, block.position);
    } catch (err) {
      // Out of air under water, whatever stopped it (the drowning reflex too): not that block, nor the
      // rest of the vein under the same water, again this session.
      const air = readAir(bot);
      if (outOfAir || (headUnderWater(bot) && air >= 0 && air <= 12)) {
        for (const p of [block.position, ...positions.filter((q) => q.distanceTo(block.position) <= 6)]) dives.add(p.toString());
      }
      checkAbort(ctx);
      log.debug(`mineBlock: ${block.name} at ${block.position} not got: ${(err as Error).message.slice(0, 160)}`);
      // No way to a block over the bot's head from under rock (a cave dropped into, no pickaxe): up
      // out of the rock towards it, once a call, then the same block again, rather than mark it and
      // every other one in reach out of reach for 5 minutes (see upOutOfRock).
      const up = block.position.y - bot.entity.position.y;
      const noWay = !outOfAir && up >= 1 && /took longer than|no path|no way there|stuck/i.test((err as Error).message);
      if (noWay && !climbed && underRock(bot) && timeLeft(ctx) > 15_000) {
        climbed = true;
        const y0 = bot.entity.position.y;
        const r = await upOutOfRock(ctx, block.position.y);
        log.debug(`mineBlock: no way to the ${block.name} ${Math.round(up)} blocks up from under rock: ${r}`);
        if (bot.entity.position.y - y0 >= 1) {
          climbedUp += Math.round(bot.entity.position.y - y0);
          continue;
        }
      }
      // Climbed up towards it this call and no way on yet: the next call goes on from here.
      if (noWay && climbedUp) break;
      // Dug, or about to be, with no empty slot to take it (collectBlock's words for a full bag: the
      // stone dug on the way filled the room made): room again, and the same block, not one further
      // off. Given up on, its place was left be with the gravel over it fallen into it, and the full-
      // bag test's bot walked off to gravel 45 blocks away and ran out of time.
      const pos = block.position.toString();
      if (/no defined chest locations/i.test((err as Error).message) && (bagRetries.get(pos) ?? 0) < 2) {
        bagRetries.set(pos, (bagRetries.get(pos) ?? 0) + 1);
        const { makeRoom } = await import('./progression.js');
        const drops = [...dropIds].map((id) => ctx.mcData.items[id]?.name ?? '');
        await makeRoom(ctx, undefined, [block.name, ...drops, ...(block.name === 'gravel' ? ['flint'] : [])]);
        continue;
      }
      failed.add(pos);
      // Past the count: leave the rest of the vein rather than spend the call on it.
      if (inVein && !outOfAir) {
        log.debug(`mineBlock: left the rest of the vein at ${block.position}: ${(err as Error).message}`);
        break;
      }
      // Could not get to it: nor to the rest of that tree or vein, most likely (run 15 spent 56 s on
      // two logs of one trunk up a cliff). Another one next.
      // ("Took to long to decide path to goal!" is the pathfinder's own, for a search that ran out of time.)
      if (!outOfAir && /took longer than|took to+ long|no path|no way there|path was stopped|cannot reach|could not reach/i.test((err as Error).message)) {
        const near = positions.filter((p) => p.distanceTo(block.position) <= 2.5);
        // Down in a cave under the bot, with no way down to it by digging (a drop on every side) nor
        // by a walk: nor to the rest down there. Recording 61's bot, at y 50 at night, went for oak logs
        // 10 blocks under it in a cave in five calls running, two by two, a minute each, and got none.
        const drop = overDrop;
        const cave = inCave(block.position) ? positions.filter(inCave) : [];
        for (const p of near) failed.add(p.toString());
        markUnreachable(bot, [block.position, ...near]);
        // Close by in rock: mine a way to it, once, as a player digs to an ore in sight (run 18 gave up
        // on iron 7 blocks off, twice, after 30 s of the walk looking for a way round each time).
        const key = block.position.toString();
        if (!dugTowards.has(key) && !cave.length && block.position.distanceTo(bot.entity.position) <= 16 && timeLeft(ctx) > 15_000) {
          dugTowards.add(key);
          const { digTowards } = await import('./progression.js');
          const there = await digTowards(ctx, block.position, Math.min(25_000, timeLeft(ctx) - 8000)).catch((e: Error) => {
            checkAbort(ctx);
            log.debug(`mineBlock: digging towards the ${block.name} at ${key} failed: ${e.message}`);
            return false;
          });
          log.debug(`mineBlock: dug towards the ${block.name} at ${key}: ${there ? 'within reach' : 'not there'}`);
          if (there) {
            for (const p of near) failed.delete(p.toString());
            failed.delete(key);
            last = block.position.clone();
            continue;
          }
        }
        if (cave.length) {
          log.debug(`mineBlock: no way down to the ${block.name} in the cave under ${drop}: leaving ${cave.length} down there be`);
          for (const p of cave) failed.add(p.toString());
          markUnreachable(bot, cave);
        }
      }
      if (outOfAir) {
        await surface(ctx, Math.max(0, Math.min(10_000, timeLeft(ctx) - 2000)));
        errors.push(`ran low on air under water going for the ${block.name} at ${block.position}`);
      } else errors.push((err as Error).message);
      if (errors.length >= 5) {
        throw new SkillError(`Got ${got()}/${want} ${name}; gave up after 5 failures (last: ${errors.at(-1)})`);
      }
    } finally {
      clearInterval(airWatch);
    }
    if (lostDrops >= 3 && got() === 0) {
      throw new SkillError(`Broke ${broken} ${name} but none of the drops reached the inventory (in water or out of reach?). Mine somewhere dry.`);
    }
  }
  if (got() === 0 && climbedUp) {
    throw new SkillError(`No way to the ${name} from under the rock: climbed ${climbedUp} blocks up towards it, not there yet: call again to go on`);
  }
  if (got() === 0 && errors.length) {
    throw new SkillError(`Could not mine any ${name}: ${[...new Set(errors)].slice(-3).join('; ')}. Try another spot (explore) or a different block.`);
  }
  const lost = lostDrops ? `; drops from ${lostDrops} block(s) were not picked up` : '';
  const planted = await replant(ctx, trunkBases);
  const veinNote = veinTaken ? `, ${veinTaken} more block(s) from the same vein` : '';
  return `Mined ${got()}/${want} ${name}${veinNote}${stoppedEarly}${lost}${planted}`;
}

/** At most this many blocks of a vein past the count asked for. */
const VEIN_MAX = 8;

/**
 * The rest of a vein: of the ore positions found, those touching a block mined in this call (by a
 * face, an edge or a corner) and within 5 blocks of the bot, so it is taken without a walk.
 */
export function veinNext(positions: Vec3[], mined: Vec3[], at: Vec3): Vec3[] {
  return positions.filter((p) => p.distanceTo(at) <= 5 && mined.some((m) => m.distanceTo(p) <= 1.8));
}

const DIRT = new Set(['grass_block', 'dirt', 'coarse_dirt', 'podzol', 'rooted_dirt', 'mud', 'moss_block', 'muddy_mangrove_roots']);

/** The sapling that grows the tree a log came from (oak_log → oak_sapling), if any. */
export function saplingFor(log: string): string | undefined {
  const m = /^(oak|spruce|birch|jungle|acacia|dark_oak|pale_oak|cherry|mangrove)_log$/.exec(log);
  if (!m) return undefined;
  return m[1] === 'mangrove' ? 'mangrove_propagule' : `${m[1]}_sapling`;
}

/** Plant a sapling where a felled trunk stood, as a player keeps a forest going; at most two per call. */
async function replant(ctx: SkillContext, bases: Array<{ pos: Vec3; sapling: string }>): Promise<string> {
  const { bot } = ctx;
  let n = 0;
  for (const { pos, sapling } of bases) {
    if (n >= 2 || timeLeft(ctx) < 5000) break;
    if (!bot.inventory.items().some((i) => i.name === sapling)) continue;
    const here = bot.blockAt(pos);
    if (!here || !['air', 'cave_air'].includes(here.name) || !DIRT.has(bot.blockAt(pos.offset(0, -1, 0))?.name ?? '')) continue;
    try {
      await placeAt(ctx, sapling, pos);
      n++;
    } catch {
      /* not this one */
    }
  }
  return n ? `; replanted ${n} ${n === 1 ? 'sapling' : 'saplings'}` : '';
}

// ---------------------------------------------------------------- crafting

export interface RecipeLike {
  result: { id: number; count: number };
  delta: Array<{ id: number; count: number }>;
  requiresTable: boolean;
}

/** Name for an ingredient that several recipe variants accept: "planks (any type)", "cobblestone or blackstone". */
function alternativesLabel(names: string[]): string {
  const uniq = [...new Set(names)];
  if (uniq.length === 1) return uniq[0]!;
  const fam = /_(planks|log|wool|slab|stairs)$/.exec(uniq[0]!)?.[1];
  if (fam && uniq.every((n) => n.endsWith(`_${fam}`))) return `${fam} (any type)`;
  return uniq.join(' or ');
}

function missingFor(ctx: SkillContext, recipe: RecipeLike, times: number): Array<{ id: number; need: number; has: number }> {
  const inv = new Map<number, number>();
  for (const i of ctx.bot.inventory.items()) inv.set(i.type, (inv.get(i.type) ?? 0) + i.count);
  const out: Array<{ id: number; need: number; has: number }> = [];
  for (const d of recipe.delta) {
    if (d.count >= 0 || d.id === recipe.result.id) continue;
    const need = -d.count * times;
    const has = inv.get(d.id) ?? 0;
    if (has < need) out.push({ id: d.id, need, has });
  }
  return out;
}

type Missing = Array<{ id: number; need: number; has: number }>;

/** The recipe variant(s) needing the fewest extra items, with what each still lacks. */
function closestMissing(ctx: SkillContext, recipes: RecipeLike[], want: number): Missing[] {
  const options = recipes.map((r) => missingFor(ctx, r, Math.ceil(want / r.result.count)));
  // Planks and sticks the logs in hand can make are nearly there: 3 planks short of a bed is closer
  // than the dye and the other bed its dyeing recipe wants.
  const held = ctx.bot.inventory.items();
  const logs = held.some((i) => /_(log|stem)$/.test(i.name) && !i.name.startsWith('stripped_'));
  const planks = held.reduce((n, i) => (i.name.endsWith('_planks') ? n + i.count : n), 0);
  // A recipe that takes another of the same thing in a different colour (a bed to dye into a bed)
  // is far from ready when that thing is missing: making it first is the whole job.
  const colourless = (n: string) => n.replace(/^(white|orange|magenta|light_blue|yellow|lime|pink|gray|light_gray|cyan|purple|blue|brown|green|red|black)_/, '');
  const result = colourless(ctx.mcData.items[recipes[0]?.result.id ?? -1]?.name ?? '');
  const weight = (id: number) => {
    const name = ctx.mcData.items[id]?.name ?? '';
    if ((name.endsWith('_planks') && logs) || (name === 'stick' && (logs || planks >= 2))) return 0.25;
    return result && colourless(name) === result ? 4 : 1;
  };
  const total = (m: Missing) => m.reduce((n, x) => n + (x.need - x.has) * weight(x.id), 0);
  const best = Math.min(...options.map(total));
  return options.filter((m) => total(m) === best);
}

/** "3 more cobblestone or cobbled_deepslate or blackstone (need 3, have 0)" for the closest recipe variant(s). */
export function describeMissing(ctx: SkillContext, recipes: RecipeLike[], want: number): string {
  const closest = closestMissing(ctx, recipes, want);
  // Variants usually differ in one ingredient (planks type, stone type): pair each missing item of
  // the first variant with the same item, or the same-sized substitute, in the others.
  const first = closest[0]!;
  const firstIds = new Set(first.map((f) => f.id));
  return first
    .map((m) => {
      const ids = closest.map((c) => (c.find((x) => x.id === m.id) ?? c.find((x) => !firstIds.has(x.id) && x.need === m.need))?.id ?? m.id);
      const names = ids.map((id) => ctx.mcData.items[id]?.name ?? String(id));
      return `${m.need - m.has} more ${alternativesLabel(names)} (need ${m.need}, have ${m.has})`;
    })
    .join(', ');
}

/**
 * Make missing planks (from logs) and sticks (from planks or logs) on the way, so "craft a wooden
 * pickaxe" works with only logs in the inventory. Returns true if it crafted anything.
 */
async function craftIntermediates(ctx: SkillContext, recipes: RecipeLike[], want: number, itemName: string): Promise<boolean> {
  if (itemName.endsWith('_planks')) return false;
  const nameOf = (id: number) => ctx.mcData.items[id]?.name ?? '';
  let crafted = false;
  // Sticks first: they may use up planks, and the planks still needed are counted after that.
  const sticks = (closestMissing(ctx, recipes, want)[0] ?? []).find((m) => nameOf(m.id) === 'stick');
  if (sticks && itemName !== 'stick' && (have(ctx, 'planks') >= 2 || have(ctx, 'log') > 0)) {
    await craftItem(ctx, 'stick', sticks.need - sticks.has);
    crafted = true;
  }
  for (const m of closestMissing(ctx, recipes, want)[0] ?? []) {
    const name = nameOf(m.id);
    const short = m.need - m.has;
    if (name.endsWith('_planks') && have(ctx, 'log') > 0) {
      // Recipes take one kind of planks: top up that kind if there is a log of it, or else make a
      // full set of the kind the logs we do have make (2 oak planks + a dark oak log: 4 dark oak).
      const wood = name.slice(0, -'_planks'.length);
      const ownLog = [`${wood}_log`, `${wood}_stem`].find((l) => ctx.mcData.itemsByName[l] && have(ctx, l) > 0);
      if (ownLog) await craftItem(ctx, name, Math.min(short, have(ctx, ownLog) * 4));
      else await craftItem(ctx, 'planks', Math.min(m.need, have(ctx, 'log') * 4));
      crafted = true;
    }
  }
  return crafted;
}

/** Crafting tables the bot walked to and still could not reach (up a tree, across a ravine), per bot. */
const unreachableTables = new WeakMap<Bot, Set<string>>();

/** Close enough to click: the server allows 4.5 blocks (plus a margin) from the eyes. */
function withinReach(bot: Bot, pos: Vec3): boolean {
  return bot.entity.position.offset(0, 1.62, 0).distanceTo(pos.offset(0.5, 0.5, 0.5)) <= 4.5;
}

/**
 * A crafting table within reach: one nearby, the one in the inventory, or one made from 4 planks.
 * `reservePlanks` are planks the recipe itself takes (a bed takes 3): a table made from them left
 * a bot with 1 plank at the table and "Ingredients for brown_bed changed on the way".
 */
async function ensureCraftingTable(ctx: SkillContext, reservePlanks = 0): Promise<Block> {
  const { bot } = ctx;
  let skip = unreachableTables.get(bot);
  if (!skip) unreachableTables.set(bot, (skip = new Set()));
  const ids = blockIds(ctx, ['crafting_table']);
  const known = bot.findBlocks({ matching: ids, maxDistance: 32, count: 8 }).find((p) => !skip.has(p.toString()));
  // One in the bag: put it down here rather than walk back to one left a way off (run 18 got stuck
  // climbing back up a mine to its old table, 20 blocks up, and the craft failed).
  const carried = have(ctx, 'crafting_table') > 0 && known && !withinReach(bot, known) && known.distanceTo(bot.entity.position) > 8;
  if (known && !carried) {
    try {
      await goNear(ctx, known, 2);
    } catch (err) {
      checkAbort(ctx);
      ctx.log(`Could not get to the crafting table at ${known}: ${(err as Error).message}`);
    }
    if (withinReach(bot, known)) return bot.blockAt(known)!;
    // The action's time ran out on the way, not the way: say so, and keep the table. Recording 58's
    // bot, 3 steps from its table with a second left, was told the table was out of reach and there
    // were no planks, and climbed 75 blocks to the surface for wood.
    if (timeLeft(ctx) < 5000) {
      throw new SkillError(`Ran out of time on the way to the crafting table at ${known} (${Math.round(known.distanceTo(bot.entity.position))} blocks off): call again to craft there`);
    }
    // Left up a tree or behind a cliff: make a new one here rather than fail on it every turn.
    skip.add(known.toString());
  }
  if (have(ctx, 'crafting_table') === 0) {
    const need = 4 + reservePlanks;
    for (let i = 0; i < 4 && have(ctx, 'planks') < need && have(ctx, 'log') > 0; i++) await craftItem(ctx, 'planks', 4);
    if (have(ctx, 'planks') < 4) {
      const why = known ? `the one at ${known} is out of reach and` : 'there is none nearby or in inventory, and';
      throw new SkillError(`This recipe needs a crafting table; ${why} there are no planks to make one (craft one from 4 planks).`);
    }
    if (have(ctx, 'planks') < need) {
      throw new SkillError(
        `This recipe needs a crafting table and ${reservePlanks} planks, and there is no table nearby: ${have(ctx, 'planks')} planks ` +
          `make the table (4) but leave too few for the recipe. Need ${need - have(ctx, 'planks')} more planks: mine a log first.`,
      );
    }
    await craftItem(ctx, 'crafting_table', 1);
  }
  await placeBlock(ctx, 'crafting_table');
  const placed = bot.findBlocks({ matching: ids, maxDistance: 6, count: 8 }).find((p) => withinReach(bot, p));
  if (!placed) throw new SkillError('Placed a crafting table but it is out of reach');
  placedTables.add(placed.toString());
  return bot.blockAt(placed)!;
}

/** Tables the bot put down itself (it can take those with it). */
const placedTables = new Set<string>();

/** Whether a crafting table the bot put down goes back in the bag after crafting (see takeTableAlong). */
export function tableComesAlong(bot: Bot): boolean {
  // With an axe it comes up in a moment, so always, as a player keeps one in the bag: wood plenty now
  // goes on sticks and fuel later. Recording 34, down a mine with the ingot for its bucket, had no
  // table and no planks to make one, and no way up for wood.
  const axe = bot.inventory.items().some((i) => i.name.endsWith('_axe'));
  // Nor down a mine or in the Nether, wood or no wood: the wood goes on sticks and torches and the
  // trees are far. Recording 42 put its table down by the lava to make a bucket and left it there;
  // 23 minutes later it had no table and no planks for one, and its shovel, leggings and bow all
  // waited on a climb for logs.
  const away = !String(bot.game?.dimension ?? 'overworld').endsWith('overworld') || bot.entity.position.y < 50;
  return axe || away || countItem(bot, 'log') * 4 + countItem(bot, 'planks') < 12;
}

/**
 * Short of wood (under 12 planks' worth, logs counted as 4), take the crafting table it put down
 * along, as players carry theirs: otherwise the next craft far from trees has no table and nothing to
 * make one from. Run 18 left its table with one log on it, went down a mine, made sticks from the log
 * and had 2 planks for the table its next pickaxe needed.
 */
async function takeTableAlong(ctx: SkillContext, table: Block): Promise<void> {
  if (!tableComesAlong(ctx.bot)) return;
  await pickUpPlaced(ctx, table, 'crafting_table', placedTables);
}

/** Pick up a block the bot put down itself (in `placed`), and the item it drops. */
async function pickUpPlaced(ctx: SkillContext, block: Block, name: string, placed: Set<string>): Promise<void> {
  const { bot } = ctx;
  const key = block.position.toString();
  if (!placed.has(key) || timeLeft(ctx) < 2500) return;
  const b = bot.blockAt(block.position);
  if (b?.name !== name || !withinReach(bot, block.position)) return;
  try {
    await abortable(ctx, bot.tool.equipForBlock(b, {}));
  } catch {
    /* by hand */
  }
  // Time for the dig and a second to pick the item up: a table takes 3.75 s by hand, under one with an
  // axe. A flat 8 s left recording 57's table behind at the end of its iron pickaxe, 5 s before the
  // deadline; 30 blocks down for the chestplate it had no table and no wood, and climbed out for logs.
  let dig = 4000;
  try {
    dig = bot.digTime(b);
  } catch {
    /* the estimate above */
  }
  if (timeLeft(ctx) < dig + 1000) return;
  try {
    await abortable(ctx, bot.dig(b));
  } catch {
    return;
  }
  placed.delete(key);
  const before = have(ctx, name);
  const at = block.position.offset(0.5, 0.5, 0.5);
  const end = Date.now() + Math.min(3000, timeLeft(ctx) - 300);
  while (Date.now() < end && have(ctx, name) <= before) {
    const drop = Object.values(bot.entities).find((e) => e.name === 'item' && e.position.distanceTo(at) < 3);
    if (drop) await gotoGoal(ctx, new goals.GoalNear(drop.position.x, drop.position.y, drop.position.z, 0.3), 2000).catch(() => {});
    else await sleepCtx(ctx, 200);
  }
}

export async function craftItem(ctx: SkillContext, name: string, count = 1): Promise<string> {
  const { bot, mcData } = ctx;
  const want = Math.max(1, Math.floor(Number(count) || 1));
  const itemName = resolveItemName(ctx, name);
  const item = mcData.itemsByName[itemName]!;
  const all = bot.recipesAll(item.id, null, true) as unknown as RecipeLike[];
  if (!all.length) {
    const smelt = /^(iron|gold|copper)_ingot$|^(charcoal|glass|stone|smooth_stone|cooked_\w+)$/.test(itemName);
    throw new SkillError(`${itemName} has no crafting recipe${smelt ? '; it is made by smelting (smeltItem)' : ''}.`);
  }
  const perCraft = all[0]!.result.count;
  const times = Math.ceil(want / perCraft);

  // Check ingredients before walking anywhere, against every recipe, table or not: a coloured bed
  // has a 2x2 one (dye a bed) and a table one (3 wool, 3 planks), and only one of them may be in reach.
  let ready = bot.recipesFor(item.id, null, want, true) as unknown as RecipeLike[];
  if (!ready.length && (await craftIntermediates(ctx, all, want, itemName))) {
    ready = bot.recipesFor(item.id, null, want, true) as unknown as RecipeLike[];
  }
  // Planks of more than one kind where any will do (a shield from 4 oak and 2 birch).
  const nameOf = (id: number) => mcData.items[id]?.name ?? '';
  const held = () => bot.inventory.items().map((i) => ({ name: i.name, count: i.count }));
  const mixed = ready.length ? undefined : all.find((r) => enoughWithAnyPlanks(r, Math.ceil(want / r.result.count), nameOf, held()));
  if (!ready.length && !mixed) {
    throw new SkillError(`Missing ingredients for ${want} ${itemName}: ${describeMissing(ctx, all, want) || 'unknown'}`);
  }
  // A table only when every recipe there are ingredients for needs one.
  const needsTable = mixed ? mixed.requiresTable : ready.every((r) => r.requiresTable);

  // Planks the recipe takes, kept back from a table made on the way.
  const planksIn = (r: RecipeLike) => r.delta.reduce((n, d) => (d.count < 0 && /_planks$/.test(mcData.items[d.id]?.name ?? '') ? n - d.count : n), 0);
  const table = needsTable ? await ensureCraftingTable(ctx, planksIn(mixed ?? ready[0]!) * times) : null;
  const recipe = mixed
    ? enoughWithAnyPlanks(mixed, times, nameOf, held())
      ? mixed
      : undefined
    : (bot.recipesFor(item.id, null, want, table ?? null) as unknown as RecipeLike[])[0];
  if (!recipe) {
    // Ingredients can change on the way to the table (used as scaffolding, dropped on death, ...).
    throw new SkillError(`Ingredients for ${itemName} changed on the way to the crafting table: ${describeMissing(ctx, all, want) || 'unknown'}`);
  }
  // A full bag: the shift-click that takes the result moves nothing, and the craft makes none
  // (recording 41: oak planks from a stack of logs, no slot free, "produced nothing"). With nowhere
  // to drop it, a junk stack goes out of the table's window, just before the result is taken (see
  // roomForResult).
  if (freeSlots(bot) === 0) {
    const { makeRoom } = await import('./progression.js');
    await makeRoom(ctx);
  }
  checkAbort(ctx);
  const room = freeSlots(bot) === 0 ? junk(bot, true).map((j) => ({ name: j.name, count: j.count })) : [];
  const made = await abortable(ctx, craftRecipe(bot, recipe as unknown as CraftRecipe, times, table, ctx.signal, Boolean(mixed), room));
  if (made <= 0) {
    throw new SkillError(
      freeSlots(bot) === 0
        ? `Crafting ${itemName} produced nothing: no free slot in the bag for it, and nothing to drop as junk`
        : `Crafting ${itemName} produced nothing (the server rejected the layout)`,
    );
  }
  if (table) await takeTableAlong(ctx, table);
  return `Crafted ${made} ${itemName} (now have ${countItem(bot, itemName)})`;
}

// ---------------------------------------------------------------- placing

export async function placeBlock(ctx: SkillContext, name: string, pos?: unknown): Promise<string> {
  const itemName = resolveItemName(ctx, name);
  if (!ctx.bot.inventory.items().some((i) => i.name === itemName)) throw new SkillError(`No ${itemName} in inventory`);

  if (pos !== undefined && pos !== null) return placeAt(ctx, itemName, toVec3(pos).floored());

  // No position given: try the best few spots around the bot.
  let spots = findPlacementSpots(ctx).slice(0, 3);
  if (!spots.length) {
    // Up a tree or on a ledge: get down to solid ground nearby first. Under water (mining ore on a
    // lake bed), out onto the bank, which can be a few blocks up: recording 37 went to smelt its
    // iron with its furnace at the bottom of a lake, found no spot within 2 blocks up, and the turn
    // was lost; the next one, under water still, ran out of air.
    const feetIn = ctx.bot.blockAt(ctx.bot.entity.position.floored());
    const wetNow = feetIn?.name === 'water' || Boolean((ctx.bot.entity as unknown as { isInWater?: boolean }).isInWater);
    const ground = findGround(ctx, wetNow ? 12 : 6, wetNow ? 6 : 2);
    if (ground) {
      await gotoGoal(ctx, new goals.GoalBlock(ground.x, ground.y, ground.z), 20_000).catch(() => {});
      checkAbort(ctx);
      spots = findPlacementSpots(ctx).slice(0, 3);
    }
  }
  const errors: string[] = [];
  for (const spot of spots) {
    try {
      return await placeAt(ctx, itemName, spot);
    } catch (err) {
      checkAbort(ctx);
      errors.push((err as Error).message);
    }
  }
  // In a 1x2 tunnel there is nowhere to put a block but the tunnel itself: dig a nook in the wall
  // at foot level, as a player does, and put it there.
  try {
    const nook = await digNook(ctx);
    if (nook) return await placeAt(ctx, itemName, nook);
  } catch (err) {
    checkAbort(ctx);
    errors.push((err as Error).message);
  }
  if (!errors.length) throw new SkillError('No free spot with solid ground next to the bot; move somewhere flatter or pass a position');
  throw new SkillError(`Could not place ${itemName} near the bot (${errors.join('; ')})`);
}

/** Dig out a wall block beside the bot's feet, with solid ground under it, to put something in. */
async function digNook(ctx: SkillContext): Promise<Vec3 | undefined> {
  const { bot } = ctx;
  // Loaded when needed: progression.ts imports this module.
  const { digAt, digSafety } = await import('./progression.js');
  const feet = bot.entity.position.floored();
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
    const p = feet.offset(dx, 0, dz);
    const b = bot.blockAt(p);
    if (!b || !isSolid(b) || b.diggable === false || /ore|obsidian|spawner|chest|furnace|table|_bed|portal|bedrock/.test(b.name)) continue;
    if (!isSolid(bot.blockAt(p.offset(0, -1, 0))) || !digSafety(bot, p).ok) continue;
    ctx.log(`no room beside the bot: digging a nook at (${p.x}, ${p.y}, ${p.z})`);
    await digAt(ctx, p);
    if (isPlaceableAt(bot.blockAt(p))) return p;
  }
  return undefined;
}

/**
 * A plant in a cell that breaks at a touch and that a block cannot go into as it goes into grass:
 * weeping or twisting vines, a flower, a sapling, a mushroom or fungus. Not a torch (light the bot
 * put up), redstone or a tripwire.
 */
export function softPlant(b: Block | null): boolean {
  if (!b || isPlaceableAt(b) || b.boundingBox !== 'empty' || !b.diggable) return false;
  if (/torch|redstone|tripwire|fire|portal|^water$|^lava$|bubble_column/.test(b.name)) return false;
  return (b as unknown as { hardness?: number }).hardness === 0;
}

export async function placeAt(ctx: SkillContext, itemName: string, target: Vec3): Promise<string> {
  const { bot, mcData } = ctx;
  let existing = bot.blockAt(target);
  // Into lava too, as a player stops it running at them (it takes a block as water does).
  const open = (b: Block | null) => isPlaceableAt(b) || b?.name === 'lava';
  // A plant in the way is broken first, as a player knocks it out of the cell before putting a block
  // there. Recording 72's bot, at 8 health in the Nether going through the rock back to its portal,
  // set off 9 times in 3 s (4 turns) on a tunnel whose next floor cell held weeping vines hanging
  // from a ledge: each leg stopped at once, "Cannot place at …: occupied by weeping_vines_plant",
  // until a "move on" sent it 34 blocks the other way. Its Nether search legs had stopped the same
  // way three times at 01:36.
  if (softPlant(existing) && existing) {
    if (bot.entity.position.offset(0, 1.62, 0).distanceTo(target.offset(0.5, 0.5, 0.5)) > 4.4) {
      await gotoGoal(ctx, new goals.GoalNear(target.x, target.y, target.z, 3), 8000).catch((e: Error) => {
        checkAbort(ctx);
        log.debug(`placeAt ${target}: the step closer to the ${existing?.name} did not take: ${e.message}`);
      });
    }
    if (bot.canDigBlock(existing)) {
      const name = existing.name;
      await abortableWithin(ctx, bot.dig(existing, true), 3000, `Breaking ${name} at (${target.x}, ${target.y}, ${target.z})`, () => bot.stopDigging());
      log.debug(`placeAt: broke the ${name} in the way at (${target.x}, ${target.y}, ${target.z})`);
    }
    existing = bot.blockAt(target);
  }
  if (!open(existing)) {
    throw new SkillError(`Cannot place at (${target.x}, ${target.y}, ${target.z}): occupied by ${existing?.name ?? 'unloaded chunk'}`);
  }
  const faces = [new Vec3(0, -1, 0), new Vec3(0, 1, 0), new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
  let reference: Block | null = null;
  let face: Vec3 | null = null;
  // Solid blocks first; leaves take a placed block too (up a tree they may be all there is).
  for (const ok of [isSolid, (b: Block | null) => Boolean(b && b.boundingBox === 'block' && b.name.includes('leaves'))]) {
    for (const f of faces) {
      const b = bot.blockAt(target.plus(f));
      if (ok(b)) {
        reference = b;
        face = f.scaled(-1); // from reference towards target
        break;
      }
    }
    if (reference) break;
  }
  if (!reference || !face) {
    throw new SkillError(`Nothing solid next to (${target.x}, ${target.y}, ${target.z}) to place against`);
  }

  const reach = 4.5;
  const center = target.offset(0.5, 0.5, 0.5);
  const feet = bot.entity.position.floored();
  const standingIn = feet.x === target.x && feet.z === target.z && (feet.y === target.y || feet.y + 1 === target.y);
  const inTheWay = blockedByEntity(bot, target);
  if (inTheWay && inTheWay !== bot.entity) throw new SkillError(`A ${inTheWay.name ?? 'mob'} is standing at (${target.x}, ${target.y}, ${target.z}); place it elsewhere or deal with it first`);
  // Off the middle of its own block, the bot's body reaches into the next one: step clear first.
  if (standingIn || inTheWay || bot.entity.position.offset(0, 1.6, 0).distanceTo(center) > reach) {
    await gotoGoal(ctx, new goals.GoalPlaceBlock(target, bot.world as never, { range: reach, LOS: true } as never));
  }
  const item = bot.inventory.items().find((i) => i.name === itemName);
  if (!item) throw new SkillError(`No ${itemName} in inventory`);
  await abortable(ctx, bot.equip(item, 'hand'));
  const placedName = mcData.blocksByName[itemName] ? itemName : undefined;
  try {
    await abortable(ctx, bot.placeBlock(reference, face));
  } catch (err) {
    checkAbort(ctx);
    // placeBlock sometimes times out waiting for the update even though the block was placed.
    await sleepCtx(ctx, 300);
    const now = bot.blockAt(target);
    if (!now || open(now)) throw new SkillError(`Failed to place ${itemName}: ${(err as Error).message}`);
  }
  const placed = bot.blockAt(target);
  // A refused placing is answered with the block that is really in the cell. Where the bot's world
  // had that cell wrong (air left by a dig the server dropped, see digAck.ts), mineflayer takes the
  // answer for a block put down: recording 91's bot was told a crafting table stood where the server
  // had stone, the table still in its hand. Say so, and the caller tries the next spot.
  if (placed && placedName && !open(placed) && !isPlacedForm(placed.name, placedName)) {
    throw new SkillError(`Could not place ${itemName} at (${target.x}, ${target.y}, ${target.z}): the server says ${placed.name} is there`);
  }
  return `Placed ${placed?.name ?? placedName ?? itemName} at (${target.x}, ${target.y}, ${target.z})`;
}

/** Is `block` what putting down the block `placed` leaves: itself, its wall form, or concrete from powder in water? */
export function isPlacedForm(block: string, placed: string): boolean {
  if (block === placed) return true;
  if (block.replace(/^wall_/, '').replace('_wall_', '_') === placed) return true;
  return placed.endsWith('_concrete_powder') && block === placed.replace(/_powder$/, '');
}

// ---------------------------------------------------------------- smelting

const FUEL_VALUE: Array<[RegExp, number]> = [
  [/^coal_block$/, 80],
  [/^lava_bucket$/, 100],
  [/^blaze_rod$/, 12],
  [/^(coal|charcoal)$/, 8],
  [/_(log|wood|stem|hyphae)$|_planks$|^crafting_table$/, 1.5],
  [/^stick$/, 0.5],
  [/^wooden_(pickaxe|axe|shovel|hoe|sword)$/, 1],
];
const fuelValue = (name: string) => FUEL_VALUE.find(([re]) => re.test(name))?.[1] ?? 0;

const TOOL_TIERS = ['wooden', 'stone', 'golden', 'iron', 'diamond', 'netherite'];

/** Wood kept back from the fire, in planks: the makings of the sticks for the next tool. */
const STICK_RESERVE = 2;
const woodUnits = (name: string) => (/_planks$/.test(name) ? 1 : /_(log|wood|stem|hyphae)$/.test(name) ? 4 : name === 'stick' ? 0.5 : 0);

/**
 * How many of `item` may go in the fire: all of it, unless it is wood and burning it would leave less
 * than two planks' worth (planks, logs or sticks) for sticks, as a player keeps a few back for the
 * next tool. Recording 62's bot burnt its last planks on iron 25 blocks down; its iron pickaxe wore
 * out there a few minutes later, and with no wood for sticks it had to go back up for logs.
 */
export function burnableCount(item: { name: string; count: number }, items: ReadonlyArray<{ name: string; count: number }>): number {
  const per = woodUnits(item.name);
  if (!per) return item.count;
  const others = items.reduce((n, i) => (i === item ? n : n + i.count * woodUnits(i.name)), 0);
  const keep = Math.max(0, STICK_RESERVE - others);
  return Math.max(0, item.count - Math.ceil(keep / per));
}

/**
 * What to burn: coal first, then wood. As a player does when there is nothing else: a wooden tool
 * that a better one of its kind has replaced, and a lava bucket once its lava has no other use (the
 * 10 obsidian for the portal are cast). A bot 60 blocks down with raw iron and a lava bucket spent
 * 7 minutes asking for logs.
 */
/**
 * The fuel to burn for `need` items: the cheapest kind with enough in one stack to cook them all (one
 * plank does 1.5, so a bot that put its last plank in for two mutton waited out the turn on the
 * second), else the cheapest kind there is.
 */
export function pickFuel(ctx: SkillContext, need = 0, items: Item[] = ctx.bot.inventory.items()): Item | undefined {
  const better = (tool: string) => {
    const kind = tool.replace(/^wooden_/, '');
    return items.some((i) => i.name.endsWith(`_${kind}`) && TOOL_TIERS.indexOf(i.name.split('_')[0]!) > 0);
  };
  const usable = items.filter((i) => {
    if (fuelValue(i.name) <= 0) return false;
    // Blaze rods make the eyes of ender: never burnt unless asked for by name. A bot short of coal
    // would otherwise have put one in for two chicken (a rod covers 12 items, coal 8).
    if (i.name === 'blaze_rod') return false;
    if (i.name === 'lava_bucket') return countItem(ctx.bot, 'obsidian') >= 10;
    if (i.name.startsWith('wooden_')) return better(i.name);
    // A spare table, never the one carried: recording 40, 40 blocks down with no wood, burnt its only
    // table on one raw iron, then had nothing to craft the chestplate on and climbed up for logs.
    if (i.name === 'crafting_table') return i.count > 1;
    return burnableCount(i, items) > 0;
  });
  const rank = (i: Item) =>
    /^(coal|charcoal|coal_block)$/.test(i.name) ? 0 : /_planks$/.test(i.name) ? 1 : /_log$/.test(i.name) ? 2 : i.name === 'lava_bucket' ? 5 : i.name.startsWith('wooden_') ? 4 : 3;
  const covers = (i: Item) => burnableCount(i, items) * fuelValue(i.name) >= need;
  return usable.sort((a, b) => Number(covers(b)) - Number(covers(a)) || rank(a) - rank(b) || b.count - a.count)[0];
}

/**
 * A log burns no longer than a plank, and makes four: with no coal to cover `need` items, cut the
 * logs the fire needs into planks first, as a player does (a bot burnt 2 logs to cook 2 mutton, and
 * later ran out of wood for sticks). Needs no table (2x2). Returns the logs cut.
 */
export async function planksForFuel(ctx: SkillContext, need: number): Promise<number> {
  const logs = logsForFuel(ctx.bot.inventory.items(), need);
  if (!logs) return 0;
  try {
    await craftItem(ctx, 'planks', logs * 4);
    return logs;
  } catch (err) {
    checkAbort(ctx);
    log.debug(`planksForFuel: ${(err as Error).message}`);
    return 0;
  }
}

/** How many logs to cut into planks so the coal and planks carried cook `need` items (0: enough already). */
export function logsForFuel(items: Array<{ name: string; count: number }>, need: number): number {
  const sum = (re: RegExp) => items.reduce((n, i) => (re.test(i.name) ? n + i.count * fuelValue(i.name) : n), 0);
  const short = need - sum(/^(coal|charcoal|coal_block)$/) - sum(/_planks$/);
  const logs = items.reduce((n, i) => (/_(log|stem)$/.test(i.name) && !i.name.startsWith('stripped_') ? n + i.count : n), 0);
  return short <= 0 ? 0 : Math.min(logs, Math.ceil(short / 6));
}

/** Furnaces the bot put down itself: it carries them on once they are empty, as players do. */
const placedFurnaces = new Set<string>();
/** The dimension each furnace in placedFurnaces stands in. */
const furnaceDims = new Map<string, string>();

/** The nearest furnace this bot put down and left standing, in this dimension, within maxDist. */
function placedFurnaceNear(ctx: SkillContext, maxDist: number): Vec3 | undefined {
  const dim = String(ctx.bot.game?.dimension ?? '');
  let best: Vec3 | undefined;
  let bestDist = maxDist;
  for (const key of placedFurnaces) {
    if (furnaceDims.get(key) !== dim) continue;
    const m = /\((-?[\d.]+), (-?[\d.]+), (-?[\d.]+)\)/.exec(key);
    if (!m) continue;
    const p = new Vec3(Number(m[1]), Number(m[2]), Number(m[3]));
    const d = p.distanceTo(ctx.bot.entity.position);
    if (d < bestDist) {
      best = p;
      bestDist = d;
    }
  }
  return best;
}

/** How many of `input` the bot left in a furnace within 96 blocks here (cooking or cooked, not yet taken; see bot/cooking.ts). */
export function inFurnace(ctx: SkillContext, input: string): number {
  return cookingNear(ctx.bot, resolveItemName(ctx, input));
}

/** The furnace with our `input` in it, nearest first, within 96 blocks. */
function cookingFurnace(ctx: SkillContext, input: string): Vec3 | undefined {
  const dim = String(ctx.bot.game?.dimension ?? '');
  const me = ctx.bot.entity.position;
  return [...cooking.values()]
    .filter((c) => c.input === input && c.dim === dim && c.pos.distanceTo(me) < 96)
    .sort((a, b) => a.pos.distanceTo(me) - b.pos.distanceTo(me))[0]?.pos;
}

async function ensureFurnace(ctx: SkillContext, prefer?: Vec3): Promise<Block> {
  const { bot } = ctx;
  if (prefer) {
    await goNear(ctx, prefer, 2).catch(() => {});
    const b = bot.blockAt(prefer);
    if (b?.name === 'furnace' && bot.entity.position.distanceTo(prefer.offset(0.5, 0.5, 0.5)) < 5) return b;
    if (b && b.name !== 'furnace') cooking.delete(prefer.toString());
  }
  let furnace = nearestBlock(ctx, ['furnace'], 32);
  // One it left behind further off (cooking while it went after more animals, as a player does):
  // walking back is quicker than mining 8 stone for another, and picks up what was left cooking
  // (one bot left mutton in a furnace 40 blocks back and spent 34 s making a new one).
  const back = !furnace && have(ctx, 'furnace') === 0 ? placedFurnaceNear(ctx, 96) : undefined;
  if (back) {
    await goNear(ctx, back, 3).catch(() => {});
    const b = bot.blockAt(back);
    if (b?.name === 'furnace' && bot.entity.position.distanceTo(back.offset(0.5, 0.5, 0.5)) < 6) furnace = b;
    else if (b && b.name !== 'furnace') placedFurnaces.delete(back.toString());
  }
  if (!furnace) {
    if (have(ctx, 'furnace') === 0) {
      const stones = have(ctx, 'cobblestone') + have(ctx, 'cobbled_deepslate') + have(ctx, 'blackstone');
      if (stones < 8) {
        throw new SkillError(
          `No furnace within 32 blocks or in inventory, and crafting one needs 8 cobblestone (have ${stones}). ` +
            `Mine stone first (mineBlock('stone', ${8 - stones})) or go back to a furnace you placed.`,
        );
      }
      await craftItem(ctx, 'furnace', 1);
    }
    await placeBlock(ctx, 'furnace');
    furnace = nearestBlock(ctx, ['furnace'], 8);
    // The block update can lag; and once the furnace stayed in the bag after "placing" it (the
    // stage test's last turn failed so): look again, then put it down once more.
    if (!furnace) {
      await sleepCtx(ctx, 500);
      furnace = nearestBlock(ctx, ['furnace'], 8);
    }
    if (!furnace && have(ctx, 'furnace') > 0) {
      await placeBlock(ctx, 'furnace');
      furnace = nearestBlock(ctx, ['furnace'], 8);
    }
    if (!furnace) throw new SkillError('Placed a furnace but cannot find it');
    placedFurnaces.add(furnace.position.toString());
    furnaceDims.set(furnace.position.toString(), String(bot.game?.dimension ?? ''));
  }
  await goNear(ctx, furnace.position, 2);
  return bot.blockAt(furnace.position) ?? furnace;
}

/**
 * How to share a batch of `want` items among furnaces side by side, as players smelt a big one: 10 s
 * an item in each, so 11 raw iron take some 40 s in three rather than 110 in one. Two furnaces for 5
 * items or more, three for 9 or more, no more than `spare` besides the first, and only as many as the
 * fuel splits into: `fuelCount` items of a kind that burns `per` items each, every share its own (one
 * coal each for three shares of 4, where one furnace burns 2 for all 11). Largest first; the last,
 * the smallest, is for the furnace already there, which is lit last.
 */
export function furnaceShares(want: number, spare: number, per: number, fuelCount: number): number[] {
  const split = (n: number) => Array.from({ length: n }, (_, i) => Math.floor(want / n) + (i < want % n ? 1 : 0));
  let n = Math.max(1, Math.min(want >= 9 ? 3 : want >= 5 ? 2 : 1, 1 + Math.max(0, Math.floor(spare))));
  while (n > 1 && (per <= 0 || split(n).reduce((t, x) => t + Math.ceil(x / per), 0) > fuelCount)) n--;
  return split(n);
}

/**
 * Put down furnaces beside `main` for a big batch (see furnaceShares) and load each with its share
 * and its fuel. Recording 59 waited at one furnace for the 11 ingots of its leggings and boots over
 * four actions (00:06 to 00:10), the fire out once in between. Only with furnaces to spare (carried,
 * or 8 stone each with a table at hand, keeping 16 for climbing and bridging) and coal or planks to
 * share out. Returns how many items went into how many furnaces; the rest is for `main`.
 */
async function loadMoreFurnaces(ctx: SkillContext, main: Block, inputName: string, want: number): Promise<{ items: number; furnaces: number }> {
  const { bot, mcData } = ctx;
  const none = { items: 0, furnaces: 0 };
  if (want < 5 || timeLeft(ctx) < 25_000) return none;
  const fuel = pickFuel(ctx, want);
  if (!fuel || !/^(coal|charcoal)$|_planks$/.test(fuel.name)) return none;
  const stones = have(ctx, 'cobblestone') + have(ctx, 'cobbled_deepslate') + have(ctx, 'blackstone');
  const tableNear = have(ctx, 'crafting_table') > 0 || Boolean(nearestBlock(ctx, ['crafting_table'], 4));
  const spare = have(ctx, 'furnace') + (tableNear ? Math.floor(Math.max(0, stones - 16) / 8) : 0);
  const shares = furnaceShares(want, spare, fuelValue(fuel.name), countItem(bot, fuel.name));
  if (shares.length < 2) return none;
  const dim = String(bot.game?.dimension ?? '');
  const id = mcData.itemsByName[inputName]!.id;
  const furnacesNear = () => bot.findBlocks({ matching: mcData.blocksByName.furnace!.id, maxDistance: 6, count: 20 }).map((p) => p.toString());
  let loaded = 0;
  let furnaces = 0;
  try {
    // The biggest shares here: these are lit first, and the one beside them, lit last, gets the
    // smallest (what is left), so all three finish about together.
    for (const share of shares.slice(0, -1)) {
      if (timeLeft(ctx) < 20_000) break;
      // One at a time, as each is needed: the bag can still show the furnace just put down for a
      // moment, and counted ahead the test's batch made one furnace for two shares.
      const oneInHand = async (): Promise<boolean> => {
        if (have(ctx, 'furnace') > 0) return true;
        const stonesNow = have(ctx, 'cobblestone') + have(ctx, 'cobbled_deepslate') + have(ctx, 'blackstone');
        if (!tableNear || stonesNow - 16 < 8) return false;
        await craftItem(ctx, 'furnace', 1);
        return true;
      };
      if (!(await oneInHand())) break;
      await goNear(ctx, main.position, 2);
      const before = new Set(furnacesNear());
      try {
        await placeBlock(ctx, 'furnace');
      } catch (err) {
        // A furnace the bag still showed was the one just put down: the server refused the place.
        // Once the bag has caught up, make one if need be and try once more.
        checkAbort(ctx);
        log.debug(`smeltItem: more furnaces: ${(err as Error).message}; again once the bag has caught up`);
        await sleepCtx(ctx, 700);
        if (!(await oneInHand())) break;
        await goNear(ctx, main.position, 2);
        await placeBlock(ctx, 'furnace');
      }
      for (let i = 0; i < 10 && !furnacesNear().some((k) => !before.has(k)); i++) await sleepCtx(ctx, 100);
      const at = bot.findBlocks({ matching: mcData.blocksByName.furnace!.id, maxDistance: 6, count: 20 }).find((p) => !before.has(p.toString()));
      if (!at) break;
      placedFurnaces.add(at.toString());
      furnaceDims.set(at.toString(), dim);
      const block = bot.blockAt(at);
      if (!block || !withinReach(bot, at)) break;
      const w = await abortable(ctx, bot.openFurnace(block));
      try {
        await abortable(ctx, w.putInput(id, null, share));
        loaded += share;
        furnaces++;
        cooking.set(at.toString(), { pos: at.clone(), dim, input: inputName, count: share });
        const f = w.items().find((i) => i.name === fuel.name);
        if (f && burnableCount(f, w.items()) > 0) await abortable(ctx, w.putFuel(f.type, null, Math.min(burnableCount(f, w.items()), Math.ceil(share / fuelValue(f.name)))));
      } finally {
        w.close();
      }
    }
  } catch (err) {
    checkAbort(ctx);
    log.debug(`smeltItem: more furnaces: ${(err as Error).message}`);
  }
  if (loaded) log.debug(`smeltItem: ${loaded} ${inputName} in ${furnaces} more furnace(s) beside the one at (${main.position.x}, ${main.position.y}, ${main.position.z})`);
  return { items: loaded, furnaces };
}

/** Time kept for each furnace still to collect: the walk, the window, the dig and the pickup. */
const PER_FURNACE_MS = 4500;

/**
 * Collect from the other furnaces within 8 blocks of `main` with `inputName` in them (put there by
 * loadMoreFurnaces, now or on an earlier call), waiting for what is still cooking while the time
 * allows, and pick each up once empty. Returns what was taken and what is left in them.
 */
async function collectMoreFurnaces(ctx: SkillContext, main: Vec3, inputName: string): Promise<{ taken: number; left: number; output: string; carried: number }> {
  const { bot } = ctx;
  const dim = String(bot.game?.dimension ?? '');
  const others = [...cooking.values()].filter((c) => c.input === inputName && c.dim === dim && !c.pos.equals(main) && c.pos.distanceTo(main) <= 8);
  const out = { taken: 0, left: 0, output: '', carried: 0 };
  for (const [i, c] of others.entries()) {
    const key = c.pos.toString();
    // Time kept for the ones still to come (see smeltItem's wait).
    const keep = PER_FURNACE_MS * (others.length - 1 - i);
    if (timeLeft(ctx) < 5000 + keep) {
      out.left += c.count;
      continue;
    }
    await goNear(ctx, c.pos, 2).catch(() => {});
    const block = bot.blockAt(c.pos);
    if (block?.name !== 'furnace') {
      cooking.delete(key);
      continue;
    }
    if (!withinReach(bot, c.pos)) {
      out.left += c.count;
      continue;
    }
    const w = await abortable(ctx, bot.openFurnace(block));
    let left = c.count;
    try {
      for (let i = 0; i < 10 && !w.inputItem() && !w.outputItem(); i++) await sleepCtx(ctx, 100);
      let cold = 0;
      while (timeLeft(ctx) >= 4000 + keep) {
        const o = w.outputItem();
        if (o) {
          out.output = o.name;
          const got = await abortable(ctx, w.takeOutput());
          out.taken += got?.count ?? o.count;
        }
        if (!w.inputItem()) break;
        const lit = (typeof w.fuel === 'number' && w.fuel > 0) || (bot.blockAt(c.pos)?.getProperties() as { lit?: unknown } | undefined)?.lit?.toString() === 'true';
        if (!lit && !w.fuelItem() && ++cold >= 2) break;
        await sleepCtx(ctx, 1000);
      }
      left = (w.inputItem()?.count ?? 0) + (w.outputItem()?.count ?? 0);
    } finally {
      w.close();
    }
    if (left > 0) {
      cooking.set(key, { ...c, count: left });
      out.left += left;
      continue;
    }
    cooking.delete(key);
    await sleepCtx(ctx, 300);
    const before = have(ctx, 'furnace');
    if (bot.inventory.items().some((i) => i.name.endsWith('_pickaxe'))) await pickUpPlaced(ctx, block, 'furnace', placedFurnaces).catch(() => {});
    if (have(ctx, 'furnace') > before) out.carried++;
  }
  return out;
}

export async function smeltItem(ctx: SkillContext, input: string, fuel = 'auto', count = 1): Promise<string> {
  const { bot, mcData } = ctx;
  const want = Math.max(0, Math.floor(Number(count) || 0));
  const inputName = resolveItemName(ctx, input);
  const inputItem = mcData.itemsByName[inputName]!;
  if (want > 0 && have(ctx, inputName) < want) {
    throw new SkillError(`Need ${want} ${inputName} to smelt, have ${have(ctx, inputName)}`);
  }
  const auto = !fuel || normalizeName(fuel) === 'auto';
  if (want > 0 && auto) await planksForFuel(ctx, want);
  // Nothing to burn down a mine, with an empty bucket and lava close by: a bucket of lava burns for
  // 100 items, as a player deep down uses one. Recording 40, by its portal at y -59 with gold to
  // smelt and a bucket in its bag, climbed 50 blocks for wood twice instead (5 minutes).
  let lavaFuel = false;
  if (want > 0 && auto && !pickFuel(ctx, 1) && countItem(bot, 'bucket') > 0 && countItem(bot, 'lava_bucket') === 0 && timeLeft(ctx) > 25_000) {
    const { fetchLava } = await import('./progression.js');
    const r = await fetchLava(ctx, 24).catch((err: Error) => {
      checkAbort(ctx);
      return err.message;
    });
    lavaFuel = countItem(bot, 'lava_bucket') > 0;
    log.debug(`smeltItem: no fuel, so lava: ${r}`);
  }
  const block = await ensureFurnace(ctx, cookingFurnace(ctx, inputName));
  // A big batch: shares in more furnaces beside this one, cooking at the same time (see loadMoreFurnaces).
  const spread = want > 0 && auto && !lavaFuel ? await loadMoreFurnaces(ctx, block, inputName, want) : { items: 0, furnaces: 0 };
  const here = want - spread.items;
  if (spread.items) await goNear(ctx, block.position, 2);
  const furnace = await abortable(ctx, bot.openFurnace(bot.blockAt(block.position) ?? block));
  let taken = 0;
  let goal = here;
  let outputName = '';
  let outOfFuel = false;
  let tookBack = 0;
  // From the furnace window's own copy of the inventory: bot.inventory lags while it is open (a
  // top-up went for a plank already burnt).
  const chooseFuel = (need: number) => {
    const items = furnace.items();
    if (!auto) return items.find((i) => i.name === resolveItemName(ctx, fuel));
    return pickFuel(ctx, need, items) ?? (lavaFuel ? items.find((i) => i.name === 'lava_bucket') : undefined);
  };
  // Burning? The fuel bar comes in packets that can arrive before mineflayer listens for them, and
  // a cold furnace sends no more, so `fuel` stays null: read as burning, one bot waited 56 s a turn
  // by a cold furnace with 1 raw iron in it, turn after turn, coal in its bag. The block's own lit
  // state settles it then.
  // Either sign will do: the window's fuel reading is 0 until the server sends it, a moment after
  // opening, and a check of the crafting tests took a furnace still burning coal for a cold one.
  const lit = (): boolean =>
    (typeof furnace.fuel === 'number' && furnace.fuel > 0) ||
    (bot.blockAt(block.position)?.getProperties() as { lit?: boolean | string } | undefined)?.lit?.toString() === 'true';
  // The fire went out with items still to cook: put more in, as a player does, rather than wait.
  const topUp = async (): Promise<boolean> => {
    const left = furnace.inputItem()?.count ?? 0;
    if (!left || furnace.fuelItem() || lit()) return true;
    const f = chooseFuel(left);
    if (!f) return false;
    await abortable(ctx, furnace.putFuel(f.type, null, Math.min(auto ? burnableCount(f, furnace.items()) : f.count, Math.ceil(left / fuelValue(f.name)))));
    return true;
  };
  try {
    const collect = async () => {
      const out = furnace.outputItem();
      if (out) {
        outputName = out.name;
        const got = await abortable(ctx, furnace.takeOutput());
        taken += got?.count ?? out.count;
      }
    };
    // Only collecting: wait for what is still cooking in it, as long as the time allows. The window's
    // slots come a moment after it opens: an empty read right away missed 3 raw iron cooking.
    if (want === 0) {
      for (let i = 0; i < 10 && !furnace.inputItem() && !furnace.outputItem(); i++) await sleepCtx(ctx, 100);
    }
    await collect();
    if (want === 0 && furnace.inputItem()?.type === inputItem.id) goal = taken + furnace.inputItem()!.count;
    if (want > 0) {
      // Fuel: count what is already burning or loaded, top up as needed. Looked at before anything
      // goes in, as a player checks for coal first: recording 46's bot put 9 raw mutton in a furnace
      // with nothing to burn, and left them there to go and mine coal.
      const loaded = furnace.fuelItem();
      const loadedUnits = loaded ? fuelValue(loaded.name) * loaded.count : 0;
      const neededUnits = Math.max(0, here - loadedUnits - (lit() ? 1 : 0));
      const fuelItem = neededUnits > 0 ? chooseFuel(neededUnits) : undefined;
      if (neededUnits > 0 && !fuelItem) throw new SkillError(`No fuel (coal, charcoal, planks or logs) in inventory; nothing put in the furnace`);
      const current = furnace.inputItem();
      if (current && current.type !== inputItem.id) await abortable(ctx, furnace.takeInput());
      await abortable(ctx, furnace.putInput(inputItem.id, null, here));
      if (neededUnits > 0 && fuelItem) {
        if (loaded && loaded.type !== fuelItem.type) {
          throw new SkillError(`Furnace fuel slot holds ${loaded.name}; cannot add ${fuelItem.name}`);
        }
        const per = fuelValue(fuelItem.name);
        const units = Math.min(auto ? burnableCount(fuelItem, furnace.items()) : fuelItem.count, Math.ceil(neededUnits / per));
        await abortable(ctx, furnace.putFuel(fuelItem.type, null, units));
      }
    }
    // Wait for output, leaving before the action deadline.
    // Cold only if it looks cold twice, a second apart: the window's readings come in a tick or so
    // after it opens (the fuel left can come before the fuel's full burn time, and reads as 0), and
    // 2 checks in 3 of the crafting tests took a furnace burning coal for a cold one.
    let coldLooks = 0;
    // A few seconds kept for each furnace beside this one with more of the batch, to empty them too
    // (see collectMoreFurnaces): the test's batch ran this one to the end and left 4 ingots in the other.
    const dim = String(bot.game?.dimension ?? '');
    const others = [...cooking.values()].filter((c) => c.input === inputName && c.dim === dim && !c.pos.equals(block.position) && c.pos.distanceTo(block.position) <= 8).length;
    while (taken < goal) {
      checkAbort(ctx);
      if (timeLeft(ctx) < 4000 + PER_FURNACE_MS * others) break;
      const before = taken;
      await collect();
      if (taken === before && !furnace.inputItem() && !furnace.outputItem()) break;
      if (await topUp()) coldLooks = 0;
      else {
        const lit = (bot.blockAt(block.position)?.getProperties() as { lit?: unknown } | undefined)?.lit;
        log.debug(`smeltItem: looks cold (fuel ${furnace.fuel}, block lit ${String(lit)}, fuel slot ${furnace.fuelItem()?.name ?? 'empty'}, input ${furnace.inputItem()?.count ?? 0})`);
        if (++coldLooks >= 2) {
          outOfFuel = true;
          break;
        }
      }
      await sleepCtx(ctx, 1000);
    }
    // Only collecting, and cold with nothing to burn: take what is left back out, as a player does,
    // so it goes in again with the fuel found by then rather than sit there counted as cooking.
    if (outOfFuel && want === 0 && furnace.inputItem()?.type === inputItem.id) {
      const back = furnace.inputItem()!.count;
      await abortable(ctx, furnace.takeInput()).then(() => (tookBack = back), () => {});
    }
  } finally {
    // Lava burnt leaves its bucket in the fuel slot: take it back, as a player does.
    if (furnace.fuelItem()?.name === 'bucket') await Promise.race([furnace.takeFuel(), sleepCtx(ctx, 2000)]).catch(() => {});
    furnace.close();
  }
  const remaining = furnace.inputItem()?.count ?? 0;
  const left = (furnace.inputItem()?.type === inputItem.id ? remaining : 0) + (furnace.outputItem()?.count ?? 0);
  if (left > 0) cooking.set(block.position.toString(), { pos: block.position.clone(), dim: String(bot.game?.dimension ?? ''), input: inputName, count: left });
  else cooking.delete(block.position.toString());
  // Done and empty: take the furnace along (it needs a pickaxe to drop), so the next meal or ingot
  // far from here doesn't need 8 more cobblestone.
  const hasPickaxe = bot.inventory.items().some((i) => i.name.endsWith('_pickaxe'));
  let carried = '';
  if (remaining === 0 && !furnace.outputItem() && hasPickaxe) {
    await sleepCtx(ctx, 300);
    const before = have(ctx, 'furnace');
    await pickUpPlaced(ctx, block, 'furnace', placedFurnaces).catch(() => {});
    if (have(ctx, 'furnace') > before) carried = '; picked the furnace up again to carry it on';
  }
  // The rest of the batch, in the furnaces beside this one: done by now, or nearly (they cook at the
  // same time, with no more in each than in this one).
  const more = await collectMoreFurnaces(ctx, block.position, inputName);
  taken += more.taken;
  outputName ||= more.output;
  if (more.carried) carried += `${carried ? ', and' : '; picked up'} ${more.carried} more furnace${more.carried === 1 ? '' : 's'} put down for the batch`;
  const where = `(${block.position.x}, ${block.position.y}, ${block.position.z})${more.left ? ' and the furnaces beside it' : ''}`;
  if (want === 0) {
    const cold = tookBack ? `; it had gone out with nothing to burn, so took ${tookBack} ${inputName} back out to smelt with fuel` : '';
    return `Collected ${taken} ${outputName || 'items'} from the furnace at ${where}${cold}${carried}`;
  }
  const still = remaining + more.left;
  return still > 0
    ? `Smelted ${taken} ${outputName || 'items'} so far; ${still} ${inputName} still in the furnace at ${where}.` +
        (outOfFuel
          ? ` The fuel ran out and there is none left to burn: get coal or wood, then call smeltItem('${inputName}', 'auto', 0) by that furnace.`
          : ` Call smeltItem('${inputName}', 'auto', 0) later to collect.`)
    : `Smelted ${taken} ${outputName || inputName}${spread.furnaces ? ` in ${1 + spread.furnaces} furnaces at once` : ''}${carried}`;
}

// ---------------------------------------------------------------- equipment, food, combat

export async function equipBest(ctx: SkillContext, category: string): Promise<string> {
  const { bot } = ctx;
  const c = normalizeName(category).replace(/s$/, '');
  const items = bot.inventory.items();
  if (c === 'armor' || c === 'armour') {
    const done: string[] = [];
    for (const [piece, dest] of ARMOR_SLOTS) {
      const best = bestOf(items, piece, ARMOR_TIERS);
      // A golden helmet worn for the piglins stays on for an iron one (the same armour): only a
      // better one takes its place.
      if (best && piece === 'helmet' && bot.inventory.slots[5]?.name === 'golden_helmet' && !/^(diamond|netherite)_/.test(best.name)) continue;
      if (best) {
        await abortable(ctx, bot.equip(best, dest));
        done.push(best.name);
      }
    }
    return done.length ? `Equipped ${done.join(', ')}` : 'No armor in inventory';
  }
  if (c === 'shield') {
    const shield = items.find((i) => i.name === 'shield');
    if (!shield) return 'No shield in inventory';
    await abortable(ctx, bot.equip(shield, 'off-hand'));
    return 'Equipped shield in off-hand';
  }
  if (c === 'food') {
    const food = bestFood(ctx);
    if (!food) return 'No food in inventory';
    await abortable(ctx, bot.equip(food, 'hand'));
    return `Holding ${food.name}`;
  }
  const kinds = c === 'weapon' ? ['sword', 'axe'] : [c];
  if (!kinds.every((k) => ['pickaxe', 'axe', 'shovel', 'hoe', 'sword'].includes(k))) {
    throw new SkillError(`Unknown category "${category}". Use pickaxe, axe, shovel, hoe, sword, weapon, armor, shield or food.`);
  }
  for (const kind of kinds) {
    const best = bestOf(items, kind, TIERS);
    if (best) {
      await abortable(ctx, bot.equip(best, 'hand'));
      return `Holding ${best.name}`;
    }
  }
  return `No ${c} in inventory`;
}

export function bestFood(ctx: SkillContext, allowBad = false): Item | undefined {
  return bestFoodFor(ctx.bot, ctx.mcData, allowBad);
}

export async function eat(ctx: SkillContext): Promise<string> {
  const { bot } = ctx;
  if (bot.food >= 20) return 'Not hungry (food 20/20)';
  const food = bestFood(ctx) ?? (bot.food <= 6 ? bestFood(ctx, true) : undefined);
  if (!food) throw new SkillError('No edible food in inventory');
  await abortable(ctx, bot.equip(food, 'hand'));
  lowerShield(bot);
  const ate = await eatHeld(bot, food, { sleep: (ms) => sleepCtx(ctx, ms), wrap: (p) => abortable(ctx, p) });
  if (!ate) throw new SkillError(`Could not get a bite of ${food.name} down (food ${bot.food}/20)`);
  return `Ate ${food.name} (food now ${bot.food}/20)`;
}

/** Animals that never hit back (so no knock-back off a ledge) and never come to the bot. */
const HARMLESS = new Set(['cow', 'pig', 'sheep', 'chicken', 'rabbit', 'mooshroom', 'horse', 'donkey', 'mule', 'cod', 'salmon', 'squid', 'glow_squid', 'turtle', 'armadillo']);

/**
 * Mobs a fight never got within reach of (a cow in a pen, across a ravine), by bot: id → until when
 * to pass them over. A bot fought the same cow it could not get to for seven turns running.
 */
const outOfReach = new WeakMap<object, Map<number, number>>();
export function passedOver(bot: Bot, id: number, now = Date.now()): boolean {
  const until = outOfReach.get(bot)?.get(id);
  return until !== undefined && until > now;
}
export function passOver(bot: Bot, id: number, ms = 120_000, now = Date.now()): void {
  let m = outOfReach.get(bot);
  if (!m) outOfReach.set(bot, (m = new Map()));
  for (const [k, t] of m) if (t <= now) m.delete(k);
  m.set(id, now + ms);
}

function findEntity(ctx: SkillContext, name: string, maxDistance = 32): Entity | undefined {
  const { bot, mcData } = ctx;
  const n = normalizeName(name);
  const me = bot.entity.position;
  // Not one a fight just now could not get to (unless it has come close since).
  return Object.values(bot.entities)
    .filter((e) => e !== bot.entity && e.position.distanceTo(me) <= maxDistance)
    .filter((e) => !passedOver(bot, e.id) || e.position.distanceTo(me) < 6)
    .filter((e) =>
      n === 'hostile' || n === 'monster'
        ? isHostile(e, mcData)
        : e.name === n || e.username?.toLowerCase() === n || normalizeName(e.displayName ?? '') === n,
    )
    .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me))[0];
}

export async function attack(ctx: SkillContext, entityName: string, maxSeconds = 30): Promise<string> {
  const target = findEntity(ctx, entityName);
  if (!target) {
    const me = ctx.bot.entity.position;
    const n = normalizeName(entityName);
    const skipped = Object.values(ctx.bot.entities).filter((e) => e.name === n && e.position.distanceTo(me) <= 32 && passedOver(ctx.bot, e.id)).length;
    if (skipped) throw new SkillError(`No ${entityName} within 32 blocks that the bot can get to (${skipped} passed over: a fight could not get within reach); look somewhere else`);
    throw new SkillError(`No ${entityName} within 32 blocks`);
  }
  return fightEntity(ctx, target, maxSeconds);
}

/** attack() on a given entity rather than the nearest of a kind. */
export async function fightEntity(ctx: SkillContext, target: Entity, maxSeconds = 30): Promise<string> {
  const { bot } = ctx;
  const label = target.name ?? 'it';
  try {
    await equipBest(ctx, 'weapon');
  } catch {
    /* fight bare-handed */
  }
  const flyer = isFlyer(target);
  if (flyer && bot.inventory.slots[45]?.name !== 'shield') await equipBest(ctx, 'shield').catch(() => {});
  const startHealth = bot.health;
  // On a ledge or beside lava one knock-back ends it all (an enderman's hit threw a bot into the
  // Nether's lava sea): step onto firm ground first, and hold it while the footing is bad. Not for a
  // cow: it never hits back, and never comes either (a bot on a ledge waited on one for 8 s, 7 times).
  const harmless = HARMLESS.has(label);
  const risky = () => !harmless && riskyFooting(bot);
  if (risky()) {
    const spot = safeFooting(bot, 5);
    if (spot) await gotoGoal(ctx, new goals.GoalBlock(spot.x, spot.y, spot.z), 3000).catch(() => {});
  }
  // Flyers (blazes, ghasts) are fought from the ground, shield up: mineflayer-pvp would chase them.
  const releaseMoves = holdChaseMoves(bot);
  if (!flyer) void bot.pvp.attack(target).catch(() => {});
  const stopCrits = startCriticalHits(bot);
  const shield = new ShieldGuard(bot);
  const watch = new PvpWatch(bot);
  const death = watchDeath(bot, target);
  const until = Date.now() + Math.min(Number(maxSeconds) * 1000 || 30_000, Math.max(0, timeLeft(ctx) - 3000));
  let lastPos = target.position.clone();
  let lastSwing = 0;
  let lastStep = 0;
  let stepping = false;
  // Holding ground for a mob that neither comes nor hurts (an enderman nobody provoked, one across a
  // gap): give up after a while instead of standing there for the whole fight.
  let closest = Infinity;
  let closedInAt = Date.now();
  let lastShot = 0;
  let shots = 0;
  let seenAt = Date.now();
  let nearest = Infinity;
  let held = 0;
  let chased = 0;
  let swings = 0;
  const t0 = Date.now();
  // Stepping towards a spot to fight from: a new goal starts the pathfinder's search over, so the
  // same spot is left to it while it works out or walks the way there. A bot on a ledge with a spot
  // by the enderman below never moved: the goal was set afresh every 2.5 s.
  let stepGoal: Vec3 | undefined;
  let pathStatus = '';
  const onPath = (r: { status: string }) => {
    if (stepping) pathStatus = r.status;
  };
  bot.on('path_update', onPath);
  const stepTo = (spot: Vec3) => {
    const busy = bot.pathfinder.isMoving() || (pathStatus !== 'noPath' && pathStatus !== 'timeout');
    if (stepping && stepGoal?.equals(spot) && busy) return;
    bot.pathfinder.setGoal(new goals.GoalBlock(spot.x, spot.y, spot.z));
    stepGoal = spot;
    stepping = true;
    pathStatus = 'searching';
  };
  try {
    while (Date.now() < until) {
      checkAbort(ctx);
      if (!bot.entities[target.id] || !target.isValid) break;
      lastPos = target.position.clone();
      nearest = Math.min(nearest, bot.entity.position.distanceTo(target.position));
      if (flyer || unsafeToChase(bot, target) || risky()) {
        held++;
        // A blaze or ghast: don't chase it (over lava, off an edge). Step to the safe spot nearest
        // under it, face it with the shield up, and hit it when it comes close. The same on bad
        // footing: hold this ground and let the mob come.
        if (bot.pvp.target) bot.pvp.forceStop();
        const reach = bot.entity.position.offset(0, 1.62, 0).distanceTo(target.position.offset(0, (target.height ?? 1) / 2, 0));
        // Hovering out of sword reach (a blaze over the lava, a ghast): shoot it, as a player does,
        // with a bow, or snowballs (eggs do nothing to either). In sight only: arrows lost in a wall.
        // Anything past sword reach (3): from 3 to 4.5 off neither the bow nor the sword was used.
        const l = flyer && reach > 3 && reach < 30 && Date.now() - lastShot > 1200 ? launcher(ctx) : undefined;
        const inSight = shotInSight(bot, bot.entity.position.offset(0, 1.62, 0), target);
        if (inSight) seenAt = Date.now();
        if (l && l.item !== 'egg' && inSight) {
          lastShot = Date.now();
          shield.lower();
          if (stepping) {
            bot.pathfinder.setGoal(null);
            stepping = false;
            stepGoal = undefined;
          }
          try {
            if (await shootMoving(ctx, target, new Vec3(0, (target.height ?? 1) / 2, 0))) shots++;
          } catch (err) {
            if (ctx.signal.aborted) throw err;
          }
          await equipBest(ctx, 'weapon').catch(() => {});
          continue;
        }
        if (reach <= 3 || reach < closest - 0.5) {
          closest = Math.min(closest, reach);
          closedInAt = Date.now();
        } else if (!flyer && Date.now() - closedInAt > 8000 && bot.health >= startHealth) {
          const me = bot.entity.position;
          log.debug(
            `fightEntity: ${label} never came: bot ${me.floored()} target ${target.position.floored()} (dy ${(target.position.y - me.y).toFixed(1)}), ` +
              `risky=${risky()} lava=${lavaNear(bot, me.floored())} edge=${cliffEdge(bot, me.floored(), 3)} edge6=${cliffEdge(bot, me.floored(), 6)} standNear=${standNear(bot, target) ?? 'none'} ` +
              `stepping to ${stepGoal ?? '-'}: path ${pathStatus || '-'}`,
          );
          break;
        }
        // Out of sight with something to shoot it with: step to where it is in sight, as a player
        // steps round a wall. Out of sight for 8 s with nowhere to see it from: leave it.
        const shooter = flyer && !inSight && reach > 3 && reach < 30 && (launcher(ctx)?.item ?? 'egg') !== 'egg';
        if (shooter && Date.now() - lastStep > 2500) {
          lastStep = Date.now();
          const spot = vantage(bot, target, 6);
          if (spot && spot.distanceTo(bot.entity.position.floored()) >= 1) stepTo(spot);
          else if (!spot && Date.now() - seenAt > 8000) break;
        } else if (!shooter && reach > 3 && Date.now() - lastStep > 2500) {
          lastStep = Date.now();
          const spot = standNear(bot, target);
          if (spot && spot.distanceTo(bot.entity.position.floored()) >= 1) stepTo(spot);
        }
        // A full-strength hit once the weapon has recharged (a sword takes about 0.6 s).
        if (reach <= 3 && Date.now() - lastSwing > 650) {
          shield.lower();
          await bot.lookAt(target.position.offset(0, (target.height ?? 1) / 2, 0), true).catch(() => {});
          bot.attack(target);
          lastSwing = Date.now();
          swings++;
          watch.swung();
        } else if (stepping && bot.pathfinder.isMoving()) shield.lower();
        else shield.raise(target);
      } else {
        chased++;
        if (!bot.pvp.target) void bot.pvp.attack(target).catch(() => {});
        // Whatever mineflayer-pvp is up to: in reach with no swing for 1.5 s, hit it by hand.
        if (await watch.check(target)) log.debug(`fightEntity: no swing at ${label} in reach (${watch.state()}); hit it by hand`);
      }
      await sleepCtx(ctx, 250);
    }
  } finally {
    bot.off('path_update', onPath);
    watch.dispose();
    death.stop();
    stopCrits();
    bot.pvp.forceStop();
    releaseMoves();
    shield.lower();
    lowerShield(bot);
    if (stepping) bot.pathfinder.setGoal(null);
  }
  // Gone from sight is not dead for an enderman: it teleports, and one that went off out of
  // tracking range was counted as a kill, with no pearl to show for it.
  const gone = !bot.entities[target.id] || !target.isValid;
  const dead = death.died() || (gone && target.name !== 'enderman');
  if (gone && !dead) return `The ${label} teleported off before it died (health ${Math.round(bot.health)}/20)`;
  if (!dead)
    log.debug(
      `fightEntity: ${label} still alive after ${((Date.now() - t0) / 1000).toFixed(1)} s: ticks held ${held}, chased ${chased}; own swings ${swings}, closest ${nearest.toFixed(1)}, ` +
        `now ${bot.entity.position.distanceTo(target.position).toFixed(1)} off (dy ${(target.position.y - bot.entity.position.y).toFixed(1)}), health ${Math.round(bot.health)}`,
    );
  const shot = shots ? `, ${shots} shot${shots === 1 ? '' : 's'}` : '';
  if (!dead && nearest > 4.5 && !shots) {
    // Never got within reach of it: pass it over for a while, for another of its kind.
    passOver(bot, target.id);
    return `Could not get within reach of the ${label} (closest ${nearest === Infinity ? '?' : nearest.toFixed(1)} blocks): it is passed over for 2 minutes; another ${label}, or somewhere else (health ${Math.round(bot.health)}/20)`;
  }
  if (!dead) return `Fought ${label} but it is still alive (health ${Math.round(bot.health)}/20, was ${Math.round(startHealth)}${shot})`;
  // Walk over the drops.
  await sleepCtx(ctx, 400);
  const drops = Object.values(bot.entities).filter((e) => e.name === 'item' && e.position.distanceTo(lastPos) < 6);
  // With no slot free, room first, as a player throws junk out to take the meat: recording 69, its
  // bag full, killed 30 cows, pigs, sheep and chickens in 33 turns and picked up none of the meat.
  if (drops.length && freeSlots(bot) === 0 && timeLeft(ctx) > 8000) {
    const names = drops.map((d) => (d as unknown as { getDroppedItem?: () => { name: string } | null }).getDroppedItem?.()?.name).filter((n): n is string => Boolean(n));
    const fits = (n: string) => bot.inventory.items().some((i) => i.name === n && i.count < (i.stackSize ?? 64));
    if (!names.length || names.some((n) => !fits(n))) {
      const { makeRoom } = await import('./progression.js');
      await makeRoom(ctx, names.find((n) => !fits(n)), names).catch(() => {});
    }
  }
  if (drops.length) log.debug(`fightEntity: drops by the ${label}: ${drops.map((d) => `${(d as unknown as { getDroppedItem?: () => { name: string } | null }).getDroppedItem?.()?.name ?? '?'} ${d.position.distanceTo(bot.entity.position).toFixed(1)} off`).join(', ')}; ${freeSlots(bot)} slots free`);
  for (const d of drops.slice(0, 4)) {
    if (timeLeft(ctx) < 4000) break;
    for (let tries = 0; tries < 2 && bot.entities[d.id]; tries++) {
      try {
        await gotoGoal(ctx, new goals.GoalNear(d.position.x, d.position.y, d.position.z, 0.5));
        break;
      } catch (e) {
        // Cut short by something else stopping the pathfinder (mineflayer-pvp stops it a second or so
        // after the kill, as the body goes): once more. That cut the walk to the first drop short,
        // and a cow's only beef, 2 to 3 blocks off, was left lying in 6 of 17 test runs.
        // Out of reach: leave it.
        if (!/stopped before/.test((e as Error).message)) break;
        log.debug(`fightEntity: walk to a drop cut short; again`);
      }
    }
  }
  return `Killed ${label} (health ${Math.round(bot.health)}/20${shot})`;
}

// ---------------------------------------------------------------- small queries

function countItemSkill(ctx: SkillContext, name: string): number {
  return countItem(ctx.bot, name);
}

function findBlocks(ctx: SkillContext, name: string, maxDistance = 32, count = 10): Array<{ x: number; y: number; z: number; distance: number }> {
  const ids = blockIds(ctx, resolveBlockNames(ctx, name));
  const me = ctx.bot.entity.position;
  return ctx.bot
    .findBlocks({ matching: ids, maxDistance: Math.min(Number(maxDistance) || 32, 64), count: Math.min(Number(count) || 10, 100) })
    .map((p) => ({ x: p.x, y: p.y, z: p.z, distance: Math.round(p.distanceTo(me) * 10) / 10 }))
    .sort((a, b) => a.distance - b.distance);
}

/**
 * The nearest block of a type in plain sight from where the bot stands (see blockInSight): a face open
 * to the air turned toward it, nothing solid in between. findBlocks finds blocks through rock.
 */
function inSight(ctx: SkillContext, name: string, maxDistance = 64): { x: number; y: number; z: number; distance: number } | null {
  const ids = blockIds(ctx, resolveBlockNames(ctx, name));
  const p = blockInSight(ctx.bot, ids, Math.min(Number(maxDistance) || 64, 96));
  return p ? { x: p.x, y: p.y, z: p.z, distance: Math.round(p.distanceTo(ctx.bot.entity.position) * 10) / 10 } : null;
}

// ---------------------------------------------------------------- registry entries

export const BASE_SKILLS: SkillDef[] = [
  {
    name: 'mineBlock',
    signature: 'mineBlock(name, count = 1)',
    description: 'Find, walk to, dig and pick up `count` blocks. Accepts ids ("oak_log", "stone", "iron_ore") or families ("log", "coal", "iron").',
    keywords: ['mine', 'dig', 'collect', 'gather', 'log', 'wood', 'stone', 'ore', 'chop'],
    source: 'base',
    run: mineBlock,
  },
  {
    name: 'craftItem',
    signature: 'craftItem(name, count = 1)',
    description: 'Craft `count` items; finds or places a crafting table when needed and makes missing planks and sticks from logs on the way. "planks" picks the type your logs make.',
    keywords: ['craft', 'make', 'build', 'planks', 'stick', 'table', 'pickaxe', 'tool'],
    source: 'base',
    run: craftItem,
  },
  {
    name: 'smeltItem',
    signature: "smeltItem(input, fuel = 'auto', count = 1)",
    description: 'Smelt in a nearby furnace (places or crafts one). Returns early near the time limit; count 0 just collects output.',
    keywords: ['smelt', 'furnace', 'cook', 'iron', 'ingot', 'charcoal'],
    source: 'base',
    run: smeltItem,
  },
  {
    name: 'goTo',
    signature: 'goTo(x, y, z)',
    description: 'Pathfind to within 1 block of a position.',
    keywords: ['go', 'move', 'walk', 'travel', 'position'],
    source: 'base',
    run: goTo,
  },
  {
    name: 'goToBlock',
    signature: 'goToBlock(name, maxDistance = 64)',
    description: 'Walk next to the nearest block of that type.',
    keywords: ['go', 'walk', 'find', 'block', 'table', 'furnace'],
    source: 'base',
    run: goToBlock,
  },
  {
    name: 'placeBlock',
    signature: 'placeBlock(name, pos?)',
    description: 'Place a block from inventory at {x,y,z}, or on a free spot next to the bot if pos is omitted.',
    keywords: ['place', 'put', 'build', 'table', 'furnace', 'torch'],
    source: 'base',
    run: placeBlock,
  },
  {
    name: 'equipBest',
    signature: 'equipBest(category)',
    description: 'Equip the best item of a category: pickaxe, axe, shovel, hoe, sword, weapon, armor, shield or food.',
    keywords: ['equip', 'hold', 'armor', 'weapon', 'tool'],
    source: 'base',
    run: equipBest,
  },
  {
    name: 'eat',
    signature: 'eat()',
    description: 'Eat the best food in inventory (skips harmful foods unless starving).',
    keywords: ['eat', 'food', 'hunger', 'heal'],
    source: 'base',
    run: eat,
  },
  {
    name: 'attack',
    signature: 'attack(entityName, maxSeconds = 30)',
    description: 'Fight the nearest entity of that type ("zombie", "cow", or "hostile") with the best weapon, then grab drops.',
    keywords: ['attack', 'kill', 'fight', 'hunt', 'mob', 'cow', 'pig', 'zombie'],
    source: 'base',
    run: attack,
  },
  {
    name: 'explore',
    signature: "explore(direction = 'random', distance = 32)",
    description: 'Walk up to `distance` blocks north/south/east/west/northeast/... or random; reports notable blocks found.',
    keywords: ['explore', 'search', 'find', 'wander', 'look'],
    source: 'base',
    run: explore,
  },
  {
    name: 'inFurnace',
    signature: 'inFurnace(name)',
    description: 'How many of an item you left in a furnace within 96 blocks to smelt (cooking or done, not yet taken): smeltItem(name, "auto", 0) goes back and collects them.',
    keywords: ['furnace', 'smelt', 'cooking', 'collect'],
    source: 'base',
    run: inFurnace,
  },
  {
    name: 'countItem',
    signature: 'countItem(name)',
    description: 'How many of an item you hold (exact id or family like "log", "planks").',
    keywords: ['count', 'have', 'inventory'],
    source: 'base',
    run: countItemSkill,
  },
  {
    name: 'findBlocks',
    signature: 'findBlocks(name, maxDistance = 32, count = 10)',
    description: 'Positions of nearby blocks of a type, nearest first: [{x, y, z, distance}].',
    keywords: ['find', 'locate', 'search', 'block'],
    source: 'base',
    run: findBlocks,
  },
  {
    name: 'inSight',
    signature: 'inSight(name, maxDistance = 64)',
    description: 'The nearest block of a type you can see from here (not through rock, as findBlocks does): {x, y, z, distance}, or null.',
    keywords: ['see', 'sight', 'visible', 'spot', 'find', 'block'],
    source: 'base',
    run: inSight,
  },
  {
    name: 'underRock',
    signature: 'underRock()',
    description: 'Whether there is rock over your head (down a mine, in a tunnel through a hill): no trees or sky in sight from here.',
    keywords: ['rock', 'underground', 'mine', 'cave', 'surface', 'sky'],
    source: 'base',
    run: (ctx: SkillContext) => underRock(ctx.bot),
  },
];
