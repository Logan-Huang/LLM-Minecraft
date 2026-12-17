// The way to the End: ender pearls from endermen, the stronghold found by following thrown eyes, the
// End portal filled with eyes.

import pathfinderPkg from 'mineflayer-pathfinder';
import type { Bot } from 'mineflayer';
import type { Entity } from 'prismarine-entity';
import { Vec3 } from 'vec3';
import { claim } from '../bot/claims.js';
import { log } from '../log/logger.js';
import { clearShot, cliffEdge, riskyFooting, safeFooting } from '../bot/combat.js';
import { angry, stareAt } from '../bot/gaze.js';
import { countItem } from '../bot/inventory.js';
import { bestWeapon } from '../bot/gear.js';
import { dimensionOf } from '../goals/curriculum.js';
import { swimToDrop, throwEnderEye, triangulate, useItemOn, compass } from './advanced.js';
import { fightEntity, placeAt, segmentNear, undergroundIn, underRock } from './base.js';
import { coverItem, ENDER_HOLDABLE, leaveWater } from '../reflex/behaviours.js';
import { zonesToAvoid } from '../bot/danger.js';
import { isWaterBlock } from '../bot/water.js';
import { findSafeSpots, netherCrowd } from '../reflex/senses.js';
import { noteTrailMiss, trailEarlier, trailEarlierVisits, trailHome, trailMissHere, trailThisVisit, trailToward, trailWalkEnd } from '../bot/trail.js';
import { inPlainSight } from '../bot/sightings.js';
import { restUp } from './survival.js';
import { approach, backToRock, fetchDrops, fillerCount, keepPickaxe, lavaOverhead, netherLeg, outFromUnderLava, pickaxeMakings, pickaxeUsesLeft, restockFiller, towerUp } from './nether.js';
import { blockIds, checkAbort, gotoGoal, safeDrop, sleepCtx, timeLeft, walkUntil, watchDeath, withDrops } from './helpers.js';
import { centre, climbUp, digAt, digDown, digSafety, digTowards, dryShore, fireballerNear, fmt, pickUpNearby, standable, swimAshore, tunnel } from './progression.js';
import { SkillError, type SkillContext, type SkillDef } from './types.js';

export { safeDrop };

const { goals } = pathfinderPkg;

function nearest(ctx: SkillContext, name: string, range: number, ok: (e: Entity) => boolean = () => true): Entity | undefined {
  const me = ctx.bot.entity.position;
  return Object.values(ctx.bot.entities)
    .filter((e) => e.name === name && e.position.distanceTo(me) <= range && ok(e))
    .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me))[0];
}

/**
 * At 8 health or less with blazes or wither skeletons (in the Nether, piglin brutes, hoglins and the
 * like too) within 48 blocks (see netherCrowd): a blaze follows and shoots from as far as 48.
 */
function exposedLow(bot: Bot): boolean {
  return bot.health <= 8 && netherCrowd(bot, 48) >= 1;
}

/**
 * Lava in the way down by the Nether's lava sea (its top is at y 31): straight up on a pillar of its
 * own to y 41 and on from there (netherLeg), where a bridge over the lava is a bridge and not a walled
 * corridor through it. The tunnel bridges no gap with lava in the 8 blocks under its floor, so from
 * feet at y 40 or more it bridges the sea. Recording 64's bot, on its way back to its portal for food,
 * walked down out of a fortress onto the lava sea, tunnelled along it at y 32 with blocks put into the
 * lava on both sides, and when a lava cell in the floor ahead stopped it every call to travelTo stopped
 * there, 0 blocks. A step up toward the lava finds nothing to put a block against over open lava; a
 * pillar needs only the floor it stands on.
 */
async function overTheSea(ctx: SkillContext, dir: 'east' | 'west' | 'south' | 'north'): Promise<void> {
  const { bot } = ctx;
  if (fillerCount(ctx) < 24) await restockFiller(ctx, 32).catch(() => checkAbort(ctx));
  const up = await towerUp(ctx, 41, Math.min(15_000, timeLeft(ctx) - 12_000)).catch(() => (checkAbort(ctx), 0));
  // No way straight up from here (lava beside the column at the sea's top, so its rock is not safe to
  // dig): up from the nearest column clear of lava instead, the one nearest the way on the better, as
  // out from under the sea (see outFromUnderLava). Recording 76's bot was stopped so in its tunnel at
  // y 29 beside the sea, basalt over its head with lava beside that at y 31; on its terrain, copied to
  // a test server, the pillar from there went 0 blocks, and the next walk went on down under the sea.
  let side = '';
  if (bot.entity.position.y < 40 && timeLeft(ctx) > 25_000) {
    const v = { east: [1, 0], west: [-1, 0], south: [0, 1], north: [0, -1] }[dir];
    const p = bot.entity.position.floored();
    side = `; ${await outFromUnderLava(ctx, new Vec3(p.x + v[0] * 24, 41, p.z + v[1] * 24)).catch((e: Error) => (checkAbort(ctx), e.message))}`;
  }
  // Up, with the sea ahead: no further from here, so that the next leg gets the blocks for the way
  // across from the shore before it sets off over the sea (see travel).
  const w = { east: [1, 0], west: [-1, 0], south: [0, 1], north: [0, -1] }[dir];
  const ahead = bot.entity.position.y >= 40 && seaAhead(bot, w[0], w[1]);
  const along = bot.entity.position.y >= 40 && !ahead ? await netherLeg(ctx, dir, 12, 43).catch(() => (checkAbort(ctx), 0)) : 0;
  log.debug(`travel: lava by the lava sea: up ${up}${side}; at y ${Math.floor(bot.entity.position.y)}, ${ahead ? `the sea ahead ${dir}: over it on the next leg` : `on ${dir} ${Math.round(along)} blocks along`}`);
}

/**
 * Where a leg's tunnel stopped at the lava sea with too little of the call left to go up over it, by
 * bot. Recording 76's bot, on its way back to its portal for food from a fortress at y 44, was stopped
 * by the lava at y 29 with 10 s of the call left; the walks of the calls after went on under the sea,
 * down through the rock to the bedrock at y 3 to 7, where gravel fell on its head 14 times and, with
 * nothing to eat, took it from 17 health to 1. It died of that a few minutes later.
 */
const seaStops = new WeakMap<object, { at: Vec3; t: number }>();
/** For checks: as if a leg's tunnel had just stopped at the lava sea here with too little time left. */
export function noteSeaStop(bot: object, at: Vec3): void {
  seaStops.set(bot, { at: at.clone(), t: Date.now() });
}

/**
 * Open lava of the Nether's sea under a column: the first block under the air from `top` down, at the
 * sea's height or below. undefined where the column is not loaded.
 */
function seaColumn(bot: Bot, x: number, z: number, top: number): boolean | undefined {
  for (let y = top; y >= Math.max(10, top - 40); y--) {
    const b = bot.blockAt(new Vec3(x, y, z));
    if (!b) return undefined;
    if (b.name === 'air' || b.name === 'cave_air') continue;
    return b.name === 'lava' && y <= 32;
  }
  return false;
}

/**
 * The Nether's lava sea ahead along a unit direction: open lava (the first block under the air, at the
 * sea's height or below) under 2 or more of the columns 2 to 24 blocks on.
 */
export function seaAhead(bot: Bot, dx: number, dz: number): boolean {
  const me = bot.entity.position;
  let n = 0;
  for (let d = 2; d <= 24 && n < 2; d += 2) if (seaColumn(bot, Math.floor(me.x + dx * d), Math.floor(me.z + dz * d), Math.floor(me.y) - 1)) n++;
  return n >= 2;
}

/**
 * How far the lava sea goes on ahead along a unit direction, as a player sees the far shore before
 * setting off across: the furthest column with the sea under it, up to `max` blocks on, stopping at 8
 * columns in a row off the sea past it; `edge` when the ground the bot has loaded ends first (the far
 * shore out of sight). `under`: the sea under the bot's own floor (out on a bridge over it).
 */
export function seaSpan(bot: Bot, dx: number, dz: number, max = 160): { last: number; edge: boolean; under: boolean } {
  const me = bot.entity.position;
  const top = Math.floor(me.y) - 1;
  let last = 0;
  let edge = false;
  for (let d = 1; d <= max; d++) {
    const sea = seaColumn(bot, Math.floor(me.x + dx * d), Math.floor(me.z + dz * d), top);
    if (sea === undefined) {
      edge = true;
      break;
    }
    if (sea) last = d;
    else if (last > 0 && d - last >= 8) break;
    if (d === max) edge = true;
  }
  return { last, edge, under: seaColumn(bot, Math.floor(me.x), Math.floor(me.z), top - 1) === true };
}

/**
 * Walk up to `blocks` along a unit direction, tunnelling where there is no walking route. `seen.wet`
 * is set when water stopped it: the walk turned down for a long swim under water, or the tunnel
 * stopped at water; `seen.restocked` when it went back along its bridge over the lava sea for blocks,
 * or dug 8 or more at the shore for a lava sea ahead.
 */
/**
 * A walk leg's goal in the Nether: as GoalXZ, but each block below the lava sea's top (y 31) counts 2
 * more in the search's guess of the way left, so the search looks first at ways at the sea's level
 * or above, and a walk that runs out of time stops at the highest of its best ends, not down in the
 * rock under the sea. (The step cost under the sea, in createBot, counts only where lava is over the
 * cell; a walk past the far shore went down through the rock where there was none.) On recording 76's
 * terrain, copied to a test server, a bot that had crossed the sea on its bridge walked from y 39 at
 * the far shore down to y 28 in one walk, and the walks after took it to y 13 beside a lava pocket.
 */
export class GoalXZOverSea extends goals.GoalXZ {
  /**
   * `top`: each block over it counts 2 more, so a walk climbs no higher than it must: over the higher
   * of where it set off and where it goes, by 8 at most, before it looks at a way up. `down`: where
   * the place is well below (16 and more), each block over that counts half a block more, so a walk
   * that runs out of time stops at a lower end of its best rather than a higher one. Recording 80's
   * bot, on its way back to a portal at y 45 from y 65, built itself up 34 blocks in one walk and went
   * on through the rock near the roof, at y 106 to 113, where its pickaxes wore out and it dug on by
   * hand.
   */
  constructor(x: number, z: number, private readonly top = Infinity, private readonly down = Infinity) {
    super(x, z);
  }
  override heuristic(node: Parameters<InstanceType<typeof goals.GoalXZ>['heuristic']>[0]): number {
    return super.heuristic(node) + Math.max(0, 31 - node.y) * 2 + Math.max(0, node.y - this.top) * 2 + Math.max(0, node.y - this.down) * 0.5;
  }
}

async function travel(ctx: SkillContext, dx: number, dz: number, blocks: number, wantY?: number, seen: { wet?: boolean; restocked?: boolean } = {}): Promise<number> {
  const { bot } = ctx;
  // Stopped at the lava sea's edge last time with too little of the call left to go up over it: up and
  // over first now, from where it stopped.
  // With too little of this call left for that, no walk from here either: it would go on down under
  // the sea.
  const sea = seaStops.get(bot);
  if (sea) {
    const here = bot.entity.position;
    const fresh = Date.now() - sea.t < 300_000 && here.distanceTo(sea.at) < 6 && here.y < 41 && !/overworld/.test(String(bot.game?.dimension ?? '')) && !lavaOverhead(bot, 41);
    if (!fresh) seaStops.delete(bot);
    else if (timeLeft(ctx) <= 25_000) return 0;
    else {
      seaStops.delete(bot);
      await overTheSea(ctx, Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 'east' : 'west') : dz > 0 ? 'south' : 'north');
    }
  }
  // The lava sea ahead in the Nether: over it on a bridge at y 41 or more, not by a walk. The walk,
  // given only the way across, takes a route down to the sea's level and on under it, through the
  // rock: on recording 76's terrain, copied to a test server, the bot was put up to y 41 over the sea
  // twice and the walk after took it down under the sea both times.
  if (/nether/.test(String(bot.game?.dimension ?? '')) && seaAhead(bot, dx, dz)) {
    const dir = Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 'east' : 'west') : dz > 0 ? 'south' : 'north';
    const at = bot.entity.position.clone();
    if (at.y >= 40) {
      // Blocks for the whole way across first, from the rock at the near shore, as a player gets a
      // stack or two of netherrack before setting off over a sea they can see the far side of; out on
      // its own bridge with too few to go on, back along it to the rock for more. On recording 76's
      // terrain, copied to a test server, the sea was 131 blocks across on the bot's line, and the
      // bridge, with 128 blocks given, stopped 17 blocks short of the far shore, 3 calls on end.
      const span = seaSpan(bot, dx, dz);
      // Three a step with a blaze or ghast near: the floor and a rail each side (see railCell).
      const need = Math.min(192, span.last * (fireballerNear(bot) ? 3 : 1) + (span.edge ? 24 : 8));
      const had = fillerCount(ctx);
      let got = '';
      if (had < need && !span.under) {
        // A stack over what the way across takes: the few blocks a step or a pillar takes from it on
        // the way out are no reason to stop at the shore and dig again.
        const now = await restockFiller(ctx, need + 16, Math.max(10_000, Math.min(45_000, timeLeft(ctx) - 15_000))).catch(() => (checkAbort(ctx), fillerCount(ctx)));
        got = `; ${now - had} blocks dug at the shore for ${need + 16} (now ${now})`;
        if (now - had >= 8) seen.restocked = true;
      } else if (had < 8 && span.under && timeLeft(ctx) > 25_000) {
        const r = await backToRock(ctx, need, Math.max(10_000, Math.min(45_000, timeLeft(ctx) - 15_000))).catch((e: Error) => (checkAbort(ctx), e.message));
        got = `; ${r ?? 'out of blocks, no rock on foot'}`;
        if (r && /dug [1-9]/.test(r)) seen.restocked = true;
      }
      const along = fillerCount(ctx) >= 4 || !span.under ? await netherLeg(ctx, dir, Math.min(blocks, 24), 43).catch(() => (checkAbort(ctx), 0)) : 0;
      log.debug(`travel: the lava sea ahead ${dir} at y ${Math.floor(at.y)}, ${span.last}${span.edge ? '+' : ''} blocks across${span.under ? ' (on a bridge over it)' : ''}${got}: along a bridge ${Math.round(along)} blocks`);
    } else if (timeLeft(ctx) > 25_000) await overTheSea(ctx, dir);
    else seaStops.set(bot, { at, t: Date.now() });
    const moved = bot.entity.position.minus(at);
    return moved.x * dx + moved.z * dz;
  }
  const from = bot.entity.position.clone();
  const t = from.offset(dx * blocks, 0, dz * blocks);
  try {
    // Low on health with blazes or wither skeletons about: through the rock, out of
    // their sight, not along the walk the pathfinder likes best (out in the open, over a fortress's
    // floors and bridges). A fireball or two is the end at this health. Recording 71's bot, at 2
    // health with nothing to eat, set off back to its portal from a hole by a blaze spawner, with 3
    // blazes about, and a blaze killed it 6 s later.
    if (exposedLow(bot)) throw new SkillError(`health ${Math.round(bot.health)} with ${netherCrowd(bot, 48)} of the Nether's mobs about: through the rock instead`);
    const goal = /nether/.test(String(bot.game?.dimension ?? ''))
      ? new GoalXZOverSea(Math.round(t.x), Math.round(t.z), Math.floor(Math.max(from.y, wantY ?? from.y)) + 8, wantY === undefined ? Infinity : wantY + 16)
      : new goals.GoalXZ(Math.round(t.x), Math.round(t.z));
    await gotoGoal(ctx, goal, Math.min(35_000, timeLeft(ctx) - 8000));
  } catch (err) {
    checkAbort(ctx);
    log.debug(`travel ${dx},${dz} from ${fmt(from)}: walk failed at ${fmt(bot.entity.position)}: ${(err as Error).message}`);
    if (/under water/.test((err as Error).message)) seen.wet = true;
    const overworld = /overworld/.test(String(bot.game?.dimension ?? ''));
    if (timeLeft(ctx) > 10_000) {
      const dir = Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 'east' : 'west') : dz > 0 ? 'south' : 'north';
      // In the Overworld no bridge out over a drop of more than 3: that is a walkway through the air,
      // high over ground a player would walk on. (The Nether's lava seas have no ground to walk on.)
      const opts = overworld ? { maxDrop: 3 } : {};
      let r = await tunnel(ctx, dir, 12, undefined, opts).catch((e: Error) => e.message);
      log.debug(`travel: tunnel ${dir} 12: ${r}`);
      if (/stopped: water/.test(r)) seen.wet = true;
      // A gap ahead and no blocks to bridge it: dig some out of the rock round about, then on. Recording
      // 56's bot, on its way back to its portal for food, stopped at a drop in its tunnel with no
      // netherrack left, and called travelTo every 3 s for minutes, 0 blocks each time.
      if (/stopped: a gap/.test(r) && fillerCount(ctx) < 8 && timeLeft(ctx) > 20_000) {
        const had = fillerCount(ctx);
        if ((await restockFiller(ctx, 32)) > had) {
          r = await tunnel(ctx, dir, 12, undefined, opts).catch((e: Error) => e.message);
          log.debug(`travel: restocked blocks, tunnel ${dir} 12: ${r}`);
        }
      }
      // Lava in the way down by the Nether's lava sea: up over it (see overTheSea).
      if (!overworld && /stopped: lava/.test(r) && bot.entity.position.y < 41) {
        if (timeLeft(ctx) > 20_000) await overTheSea(ctx, dir);
        // Too little of the call left for the climb: the next leg starts with it, from here, before a
        // walk takes the bot down under the sea instead (see seaStops).
        else seaStops.set(bot, { at: bot.entity.position.clone(), t: Date.now() });
      }
      // A deep drop ahead in the Overworld (a ravine, a cave, a mineshaft's chasm), where the tunnel
      // builds no bridge: with the place 8 or more below, down here first, straight or by stairs, the
      // drop being on the way down; otherwise along the other way that closes the gap. Side run 7's
      // bot, at y 4 in a mineshaft with its portal 411 blocks off and 59 down, stopped at the same
      // drop on every call for minutes, 0 blocks each: the walk took it 9 blocks back the other way
      // and the tunnel brought it back to the edge.
      if (overworld && /stopped: a drop of/.test(r) && timeLeft(ctx) > 20_000) {
        const y = bot.entity.position.y;
        if (wantY !== undefined && y - wantY >= 8) {
          const down = await digDown(ctx, Math.max(wantY, Math.floor(y) - 16)).catch((e: Error) => (checkAbort(ctx), e.message));
          log.debug(`travel: a drop ahead ${dir}, the place ${Math.round(y - wantY)} below: ${down}`);
        } else {
          const side = Math.abs(dx) > Math.abs(dz) ? (dz > 0 ? 'south' : 'north') : dx > 0 ? 'east' : 'west';
          const r2 = await tunnel(ctx, side, 12, undefined, opts).catch((e: Error) => e.message);
          log.debug(`travel: a drop ahead ${dir}, tunnel ${side} 12: ${r2}`);
        }
      }
    }
  }
  const moved = bot.entity.position.minus(from);
  return moved.x * dx + moved.z * dz;
}

/** The way the bot looks for endermen (or a warped forest) in, by bot, kept across turns. */
const searchHeading = new WeakMap<object, number>();
const HEADINGS: Array<[number, number, string]> = [
  [1, 0, 'east'],
  [0, 1, 'south'],
  [-1, 0, 'west'],
  [0, -1, 'north'],
];

/**
 * Travel `blocks` on along the search heading, turning to the next way round when that one gets
 * nowhere (lava, a cliff, a wall the tunnel can't go through), up to all four. A bot that always
 * went east, boxed in to the east, spent 25 turns of 0.1 s each "travelling on" without moving.
 * A leg stopped with the whole action (a reflex) ends the search there: in a pearls bench run the
 * bot, its walk stopped by a perch-walls reflex, logged "no way on" for all four ways in the same
 * second and turned full circle. `leg` is the walk for one heading (travel; a stand-in in tests).
 * The ways are tried on, right, left and back, the way back last: turning right twice in a row sent
 * side run 15's pearl hunt back over the ground it had just crossed, between lava seas in a crimson
 * forest, and it went to and fro over some 300 blocks for 18 calls. A leg that dug blocks at the
 * shore for a lava sea ahead got somewhere too (the next leg crosses): that one turned away at once,
 * the blocks dug for nothing.
 */
export async function searchOn(
  ctx: SkillContext,
  blocks: number,
  seen: () => boolean,
  leg: (c: SkillContext, dx: number, dz: number, blocks: number, seen: { wet?: boolean; restocked?: boolean }) => Promise<number> = (c, dx, dz, b, s) =>
    travel(c, dx, dz, b, undefined, s),
): Promise<number> {
  const { bot } = ctx;
  let h = searchHeading.get(bot) ?? Math.floor(Math.random() * 4);
  // Not towards a place to keep away from (a bastion's brutes, a warden's deep dark): the next way round.
  const me = bot.entity.position;
  const keepOff = zonesToAvoid(bot).filter((z) => z.always);
  const blocked = (i: number) => keepOff.some((z) => segmentNear(me, HEADINGS[i]![0], HEADINGS[i]![1], blocks, z.pos, z.radius));
  for (let i = 0; i < 4 && blocked(h); i++) h = (h + 1) % 4;
  let moved = 0;
  const h0 = h;
  const legSeen: { wet?: boolean; restocked?: boolean } = {};
  for (let tries = 0; tries < 4 && timeLeft(ctx) > 12_000; tries++) {
    const [dx, dz, name] = HEADINGS[h]!;
    legSeen.restocked = false;
    await walkUntil(ctx, seen, async (c) => (moved = await leg(c, dx, dz, blocks, legSeen))).catch(() => checkAbort(ctx));
    if (seen() || moved >= 4 || legSeen.restocked) break;
    // On, then right, left and back (HEADINGS go round to the right).
    h = (h0 + [1, 3, 2, 0][tries]!) % 4;
    ctx.log(`no way on ${name}: turning ${HEADINGS[h]![2]}`);
  }
  searchHeading.set(bot, h);
  return moved;
}

/** Walks about a warped forest in a row with no enderman found, by bot (kept across turns). */
const emptyWalks = new WeakMap<object, number>();
/** Warped forests the bot found no way to (across turns), and when: tried again after 10 minutes. */
const forestsOutOfReach = new WeakMap<object, Array<{ p: Vec3; at: number }>>();
/**
 * Warped forests the bot walked about in a dozen times with no enderman found, and when: left for 10
 * minutes, 48 blocks round. Without this, the bot travelled on 40 blocks and the nearest nylium was
 * the same small forest again: it went back and forth over one patch for 15 turns with no kill.
 */
const forestsEmptied = new WeakMap<object, Array<{ p: Vec3; at: number }>>();
/** Where endermen died with no time left in the call to pick the pearl up: the next call goes there first. */
const pearlSpots = new WeakMap<object, Array<{ p: Vec3; at: number }>>();

/** A spot of warped nylium 8 to 32 blocks off with room to stand, picked at random: somewhere new in the forest. */
export function forestSpot(ctx: SkillContext, me: Vec3): Vec3 | undefined {
  const { bot } = ctx;
  const spots = bot
    .findBlocks({ matching: blockIds(ctx, ['warped_nylium']), maxDistance: 32, count: 200 })
    .filter((p) => p.distanceTo(me) > 8 && bot.blockAt(p.offset(0, 1, 0))?.boundingBox === 'empty' && bot.blockAt(p.offset(0, 2, 0))?.boundingBox === 'empty' && !cliffEdge(bot, p.offset(0, 1, 0)));
  return spots[Math.floor(Math.random() * spots.length)];
}

/** How far off the hunt stares an enderman down; the game's limit is 64, but aim counts for more further out. */
const STARE_RANGE = 48;

/**
 * Up on the Nether's bedrock roof (y 128 and over), where an enderman's teleport can land it and it
 * then stays: no way down for it, none up for the bot. A bot that went after ones up there climbed to
 * just under the roof and tunnelled about beneath them for ten turns, fighting none.
 */
export function onNetherRoof(bot: Bot, e: { position: Vec3 }): boolean {
  return dimensionOf(bot) === 'the_nether' && e.position.y >= 127.5;
}

export { angry };

/** Nothing solid between the bot's eyes and the enderman's. */
function inView(bot: Bot, e: Entity): boolean {
  const from = bot.entity.position.offset(0, 1.62, 0);
  const to = e.position.offset(0, 2.55, 0);
  const d = to.distanceTo(from);
  if (d < 1) return true;
  const world = bot.world as unknown as { raycast?: (from: Vec3, dir: Vec3, range: number) => unknown };
  return typeof world.raycast !== 'function' || !world.raycast(from, to.minus(from).scaled(1 / d), d);
}

/**
 * As a player hunting endermen does: look one in the eye (with a clear line to its head) until it
 * turns on the bot, then hold firm ground and let it come, rather than chase it over rough ground.
 */
async function provoke(ctx: SkillContext, target: Entity): Promise<boolean> {
  const { bot } = ctx;
  const near = () => !bot.entities[target.id] || target.position.distanceTo(bot.entity.position) <= 4;
  // A stare needs a clear line to its head (under the trees of a warped forest most have none), and
  // one at a time: a bot that stared at three, which turned angry but didn't come at once, had all
  // three on it together a minute later.
  if (angry(bot, target) || !inView(bot, target)) return false;
  const me = bot.entity.position;
  if (Object.values(bot.entities).some((e) => e.id !== target.id && e.name === 'enderman' && e.position.distanceTo(me) < 32 && angry(bot, e))) return false;
  if (riskyFooting(bot)) {
    const spot = safeFooting(bot, 5);
    if (spot) await gotoGoal(ctx, new goals.GoalBlock(spot.x, spot.y, spot.z), 3000).catch(() => {});
  }
  // A stare with no clear line to its head does nothing: the step to firm ground can put the ridge
  // or a stem between them, and it wanders behind one. Stop once it has been out of sight half a
  // second (the pearl hunt stared 2 s and waited 5 more for ones it could not see, again and again).
  const stareUntil = Date.now() + 2000;
  const t0 = Date.now();
  let hidden = 0;
  while (Date.now() < stareUntil && !near() && !angry(bot, target)) {
    if (inView(bot, target)) hidden = 0;
    else if (++hidden >= 5) break;
    await stareAt(bot, target).catch(() => {});
    await sleepCtx(ctx, 100);
  }
  const eye = bot.entity.position.offset(0, 1.62, 0);
  const dx = target.position.x - eye.x;
  const dy = target.position.y + 2.55 - eye.y;
  const dz = target.position.z - eye.z;
  const d = Math.hypot(dx, dy, dz);
  const { yaw, pitch } = bot.entity;
  const dot = (-Math.sin(yaw) * Math.cos(pitch) * dx + Math.sin(pitch) * dy - Math.cos(yaw) * Math.cos(pitch) * dz) / d;
  log.debug(`provoke: stared ${Date.now() - t0} ms at an enderman ${d.toFixed(1)} off: angry=${angry(bot, target)} view=${inView(bot, target)} dot=${dot.toFixed(5)} (needs > ${(1 - 0.025 / d).toFixed(5)})`);
  // Turned on the bot: it comes, teleporting. Get into a nook for it rather than wait for it here.
  if (angry(bot, target) && nookPlan(bot, bot.entity.position.floored()).ok) return true;
  if (hidden >= 5 && !angry(bot, target)) return true;
  const comeBy = Date.now() + 5000;
  while (Date.now() < comeBy && !near()) await sleepCtx(ctx, 250);
  return true;
}

/**
 * An angry enderman that stays put within 16 blocks of the bot, out of its reach (down a drop, across
 * lava): from further off than that, one that is not being looked at teleports towards the player it
 * is after every second or two, landing near it; closer, it only walks, and with no way to walk it
 * stays where it is. A player steps back out of that range and looks away, and it comes over. A pearl
 * bench bot in a warped forest gave up on 12 endermen in 30 turns as out of reach, 6 of them within 13
 * blocks of it. Returns what happened.
 */
async function drawOver(ctx: SkillContext, target: Entity): Promise<{ came: boolean; note: string }> {
  const { bot } = ctx;
  const t = target.position.clone();
  const from = bot.entity.position.clone();
  const off = () => target.position.distanceTo(bot.entity.position);
  await gotoGoal(ctx, new goals.GoalInvert(new goals.GoalNear(t.x, t.y, t.z, 19)), Math.min(12_000, timeLeft(ctx) - 10_000)).catch(() => checkAbort(ctx));
  const stepped = Math.round(from.distanceTo(bot.entity.position));
  if (!target.isValid || !angry(bot, target)) return { came: false, note: `stepped back ${stepped} blocks, and it calmed down or went` };
  if (off() < 16.5 && target.position.distanceTo(t) < 2) return { came: false, note: `could not step back out of its range (${Math.round(off())} blocks off)` };
  const backAt = Math.round(off());
  // It tries every second or two, and a try fails where the spot it picks has no room for it.
  const until = Date.now() + 15_000;
  while (Date.now() < until && target.isValid && angry(bot, target)) {
    checkAbort(ctx);
    if (target.position.distanceTo(t) > 3 && off() < 12) return { came: true, note: `stepped back ${stepped} blocks to ${backAt} from it, and it came over (now ${Math.round(off())} blocks off)` };
    // At the ground, facing away from it: one being looked at does not teleport towards the player.
    const me = bot.entity.position;
    await bot.look(Math.atan2(target.position.x - me.x, target.position.z - me.z), -0.9, true).catch(() => {});
    await sleepCtx(ctx, 250);
  }
  return { came: false, note: `stepped back ${stepped} blocks to ${backAt} from it, and it did not come over in 15 s` };
}

/** Walk up to a calm enderman and hit it once, which turns it on the bot. */
async function walkUpAndHit(ctx: SkillContext, target: Entity): Promise<void> {
  const { bot } = ctx;
  // Another one turned on the bot on the way (caught in its view as it walked): stop for that one.
  // A bot walked on to a calm one for 4 s while another hit it from 20 health to 13, then dug in
  // with it alongside, and died.
  const beset = () =>
    Object.values(bot.entities).some((e) => e.id !== target.id && e.name === 'enderman' && angry(bot, e) && e.position.distanceTo(bot.entity.position) < 12);
  const close = () => !target.isValid || angry(bot, target) || target.position.distanceTo(bot.entity.position) < 3 || beset();
  if (!close()) {
    const p = target.position.clone();
    await walkUntil(ctx, close, (c) => gotoGoal(c, new goals.GoalNear(p.x, p.y, p.z, 2), Math.min(12_000, timeLeft(ctx) - 8000))).catch(() => checkAbort(ctx));
  }
  if (!target.isValid || angry(bot, target) || beset() || target.position.distanceTo(bot.entity.position) > 3.5) return;
  await bot.lookAt(target.position.offset(0, (target.height ?? 2.9) * 0.6, 0), true).catch(() => {});
  bot.attack(target);
  await sleepCtx(ctx, 300);
}

// --- the nook ----------------------------------------------------------------------------------
//
// How players fight endermen safely: from a space two blocks high. An enderman is three tall and
// cannot get into one, and a mob reaches only about 0.8 of a block past its own box, sideways. So:
// a pit three deep with a tunnel two high off its bottom, two blocks long, and the bot at the
// tunnel's end. An enderman coming for it drops into the pit, the nearest it can get, 1.4 blocks
// from the bot: out of its own reach and in the bot's (3). In the open one enderman takes a quarter
// of an iron-armoured bot's health and two kill it (the pearl run died so, at 13 health; running is
// no use, they teleport). A plain 1x1 pit two deep was tried first: the endermen dropped into it,
// beside the bot.

export interface Nook {
  /** Feet cells: the bottom of the pit, the tunnel's first block, its end (where the bot stands). */
  pit: Vec3;
  mid: Vec3;
  end: Vec3;
}

const FLUID_NAMES = new Set(['lava', 'water', 'bubble_column']);
const nooks = new WeakMap<Bot, Nook>();
const SIDES4 = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];

/**
 * Is the bot at the end of the nook it dug, over its floor? Not just passing through the cell: a bot
 * hopped up and down at the end of a nook whose floor was gone, "in" it at the top of each hop, and
 * twice left the fight at once ("out of the nook before the enderman was dead").
 */
export function inNook(bot: Bot): boolean {
  const n = nooks.get(bot);
  return Boolean(n && bot.entity.position.floored().equals(n.end) && standable(bot.blockAt(n.end.offset(0, -1, 0))));
}

/**
 * In the nook and safe there: still whole (an enderman picks up dirt, grass and netherrack, roof
 * blocks included, and drops in through the gap) and no enderman in it beside the bot. One got in,
 * the fight from the nook stopped at 8 health as it should, and the reflexes, taking the bot for
 * safe in its nook, left it standing there while it was killed.
 */
export function safeInNook(bot: Bot): boolean {
  const n = nooks.get(bot);
  if (!n || !inNook(bot) || !nookIntact(bot, n)) return false;
  const p = bot.entity.position;
  return !Object.values(bot.entities).some((e) => e.name === 'enderman' && e.position.y < p.y + 1 && e.position.distanceTo(p) < 2);
}

/** Is the nook still as it was dug: the pit and the tunnel open two high, floored, and roofed? */
export function nookIntact(bot: Bot, n: Nook): boolean {
  const open = (p: Vec3) => {
    const b = bot.blockAt(p);
    return Boolean(b && b.boundingBox === 'empty' && !FLUID_NAMES.has(b.name));
  };
  const solid = (p: Vec3) => standable(bot.blockAt(p));
  return [n.pit, n.mid, n.end].every((p) => open(p) && open(p.offset(0, 1, 0)) && solid(p.offset(0, -1, 0))) && solid(n.mid.offset(0, 2, 0)) && solid(n.end.offset(0, 2, 0));
}

/**
 * Where to dig a nook down from `feet`, if one can be dug: every block to dig solid and safe to
 * dig, floors under the pit and the tunnel, the ground over the tunnel as its roof, the tunnel shut
 * in all round but for the pit (no other way in, no three-high space beside the bot), and no lava
 * or water close.
 */
export function nookPlan(bot: Bot, feet: Vec3): { ok: true; nook: Nook; dig: Vec3[] } | { ok: false; why: string } {
  const solid = (p: Vec3) => standable(bot.blockAt(p));
  const unfit = (p: Vec3): string | undefined => {
    const b = bot.blockAt(p);
    if (!standable(b)) return `${b?.name ?? 'nothing loaded'} at ${fmt(p)}`;
    const safe = digSafety(bot, p);
    return safe.ok ? undefined : (safe.why ?? `unsafe to dig at ${fmt(p)}`);
  };
  // A tunnel two high and two long off `pit` (the open cell an enderman gets to, two blocks from
  // the tunnel's end), shut in all round, roofed, floored, and dry.
  const tunnelFrom = (pit: Vec3, shaft: Vec3[]): { ok: true; nook: Nook; dig: Vec3[] } | { ok: false; why: string } => {
    let why = 'no way for a tunnel';
    for (const d of SIDES4) {
      const mid = pit.plus(d);
      const end = pit.plus(d.scaled(2));
      const bad = [mid.offset(0, 1, 0), mid, end.offset(0, 1, 0), end].map(unfit).find(Boolean);
      if (bad) {
        why = bad;
        continue;
      }
      if (!solid(mid.offset(0, 2, 0)) || !solid(end.offset(0, 2, 0))) {
        why = 'no roof over the tunnel';
        continue;
      }
      if (!solid(mid.offset(0, -1, 0)) || !solid(end.offset(0, -1, 0))) {
        why = 'no floor under the tunnel';
        continue;
      }
      // Solid beside the tunnel: an enderman beside the end or the middle would reach the bot. Beside
      // the pit's own cell is 2.2 blocks from the end, out of its reach, and open in a hillside.
      const inside = new Set([pit, mid, end].map((p) => `${p.x},${p.z}`));
      let open = '';
      for (const t of [mid, end]) {
        for (let dx = -1; dx <= 1; dx++) {
          for (let dz = -1; dz <= 1; dz++) {
            for (const dy of [0, 1]) {
              const q = t.offset(dx, dy, dz);
              const besidePit = (q.x - pit.x) * d.x + (q.z - pit.z) * d.z === 0;
              if (!inside.has(`${q.x},${q.z}`) && !besidePit && !solid(q)) open = fmt(q);
            }
          }
        }
      }
      if (open) {
        why = `open beside the tunnel at ${open}`;
        continue;
      }
      let wet = '';
      const xs = [pit.x, end.x];
      const zs = [pit.z, end.z];
      for (let x = Math.min(...xs) - 1; x <= Math.max(...xs) + 1 && !wet; x++) {
        for (let z = Math.min(...zs) - 1; z <= Math.max(...zs) + 1 && !wet; z++) {
          for (let y = pit.y - 1; y <= Math.max(feet.y, pit.y + 2) && !wet; y++) {
            const n = bot.blockAt(new Vec3(x, y, z))?.name ?? '';
            if (FLUID_NAMES.has(n)) wet = `${n} at ${fmt(new Vec3(x, y, z))}`;
          }
        }
      }
      if (wet) {
        why = wet;
        continue;
      }
      return { ok: true, nook: { pit, mid, end }, dig: [...shaft, mid.offset(0, 1, 0), mid, end.offset(0, 1, 0), end] };
    }
    return { ok: false, why };
  };
  // Into a hillside or a cave wall where the bot stands, as a player does: the tunnel straight in at
  // its own level, the open ground it stands on for the pit. Four blocks to dig, not seven, and no
  // floor three down needed: one bot on a thin crust over a cave found no room for a pit 22 times in
  // a turn, fought two endermen in the open and died.
  if (solid(feet.offset(0, -1, 0))) {
    const wall = tunnelFrom(feet, []);
    if (wall.ok) return wall;
  }
  const pit = feet.offset(0, -3, 0);
  const shaft = [feet.offset(0, -1, 0), feet.offset(0, -2, 0), pit];
  for (const c of shaft) {
    const why = unfit(c);
    if (why) return { ok: false, why };
  }
  if (!solid(pit.offset(0, -1, 0))) return { ok: false, why: 'no floor under the pit' };
  // Shut in round the shaft one block over the pit's floor: on a slope, an enderman standing on the
  // lower ground beside it reaches the bot all the way down (it reaches only as high as it stands
  // tall, and needs that cell open to stand at or below it). A bot that dug in on a slope with one
  // at its side was hit from 13 health to 6 on the way down, and died.
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      const q = pit.offset(dx, 1, dz);
      if ((dx || dz) && !solid(q)) return { ok: false, why: `open beside the shaft at ${fmt(q)}` };
    }
  }
  return tunnelFrom(pit, shaft);
}

/**
 * Get into a nook: back into the one it dug if it is in it still, else dig one here. Returns why not,
 * or undefined once in. Hit hard before it is in (the one it turned on got there first, or another
 * joined in), it stops digging so the caller can fight back: a bot that kept digging, standing in a
 * shaft one deep, went from 20 health to 7 in 5 s with two endermen on it, and died.
 */
export async function digNook(ctx: SkillContext): Promise<string | undefined> {
  const { bot } = ctx;
  const h0 = bot.health;
  let hit = false;
  let why: string | undefined;
  await walkUntil(
    ctx,
    () => (hit = bot.health <= h0 - 4 && !inNook(bot)),
    async (c) => (why = await digNookHere(c)),
  );
  return hit ? `hit from ${Math.round(h0)} to ${Math.round(bot.health)} health while still digging in` : why;
}

async function digNookHere(ctx: SkillContext): Promise<string | undefined> {
  const { bot } = ctx;
  const old = nooks.get(bot);
  // One dug into since (the pathfinder, a nook below it) is no nook: dig another.
  if (old && !nookIntact(bot, old)) nooks.delete(bot);
  else if (inNook(bot)) return undefined;
  if (old && nooks.has(bot) && bot.entity.position.distanceTo(old.end.offset(0.5, 0, 0.5)) < 3.5 && bot.entity.position.y < old.pit.y + 1.5) {
    await gotoGoal(ctx, new goals.GoalBlock(old.end.x, old.end.y, old.end.z), 4000).catch(() => {});
    if (inNook(bot)) return undefined;
  }
  let plan = nookPlan(bot, bot.entity.position.floored());
  if (!plan.ok) {
    // No room where it stands (a thin floor over a cave, a ledge): a few steps off there may be.
    const here = plan.why;
    const spot = nookSpot(bot, 6);
    if (!spot) return here;
    log.debug(`digNook: no room here (${here}); stepping to ${fmt(spot)}`);
    await gotoGoal(ctx, new goals.GoalBlock(spot.x, spot.y, spot.z), 5000).catch(() => {});
    plan = nookPlan(bot, bot.entity.position.floored());
    if (!plan.ok) return `${here}; and at ${fmt(bot.entity.position)}, on the way to room for one at ${fmt(spot)}: ${plan.why}`;
  }
  const { pit, mid, end } = plan.nook;
  // The shaft down to the pit (none for a nook straight into a wall).
  for (const c of plan.dig.slice(0, plan.dig.length - 4)) {
    await centre(ctx);
    await digAt(ctx, c);
    const until = Date.now() + 1500;
    while (Date.now() < until && bot.entity.position.y > c.y + 0.05) await sleepCtx(ctx, 50);
  }
  if (bot.entity.position.floored().y !== pit.y) return `dug the pit but did not get down into it (at ${fmt(bot.entity.position)})`;
  for (const t of [mid, end]) {
    await digAt(ctx, t.offset(0, 1, 0));
    await digAt(ctx, t);
    await gotoGoal(ctx, new goals.GoalBlock(t.x, t.y, t.z), 4000).catch(() => {});
  }
  nooks.set(bot, plan.nook);
  if (!inNook(bot)) return `dug the nook but did not get to its end (at ${fmt(bot.entity.position)})`;
  await shoreUpRoof(ctx, plan.nook);
  return undefined;
}

/**
 * An enderman takes dirt, grass, sand and the like out of the world: one took a block out of the roof
 * of a nook in a dirt hill, stepped into the tunnel, three high then, and killed the bot at its end.
 * From inside, swap any such block over the tunnel for one it cannot take (netherrack, cobblestone),
 * one at a time, while no enderman is within 3 blocks. Not under sand or gravel, which would fall in.
 */
async function shoreUpRoof(ctx: SkillContext, nook: Nook): Promise<void> {
  const { bot, mcData } = ctx;
  for (const t of [nook.mid, nook.end]) {
    const roof = t.offset(0, 2, 0);
    if (!ENDER_HOLDABLE.test(bot.blockAt(roof)?.name ?? '')) continue;
    if (/sand$|gravel|concrete_powder/.test(bot.blockAt(roof.offset(0, 1, 0))?.name ?? '')) continue;
    const item = coverItem(bot, mcData);
    if (!item || ENDER_HOLDABLE.test(item)) return;
    // Not with one about to step into the opened column: an enderman 3 tall fits into the nook
    // through it. One did, the moment the roof block was out (the server refused the new block with
    // the enderman in the cell), and killed the bot inside. Nor with an angry one near: they teleport.
    const me = bot.entity.position;
    const enders = Object.values(bot.entities).filter((e) => e.name === 'enderman');
    if (enders.some((e) => e.position.distanceTo(roof) < 8 || (angry(bot, e) && e.position.distanceTo(me) < 16))) return;
    try {
      await digAt(ctx, roof);
    } catch (err) {
      checkAbort(ctx);
      log.debug(`digNook: could not dig the roof at ${fmt(roof)}: ${(err as Error).message}`);
      return;
    }
    // Then the new block, at once and again for a moment if refused (a mob in the cell); failing
    // that, any block back in the hole, holdable or not: an open roof is the worst of all.
    const fallback = bot.inventory.items().find((i) => mcData.blocksByName[i.name]?.boundingBox === 'block' && !/sand$|gravel|concrete_powder/.test(i.name))?.name;
    const until = Date.now() + 2500;
    let err: unknown;
    for (let i = 0; Date.now() < until; i++) {
      const what = i < 3 || !fallback ? item : fallback;
      try {
        await placeAt(ctx, what, roof);
        log.debug(`digNook: roof at ${fmt(roof)} swapped for ${what}`);
        err = undefined;
        break;
      } catch (e) {
        checkAbort(ctx);
        err = e;
        await sleepCtx(ctx, 150);
      }
    }
    if (err) {
      log.debug(`digNook: could not put a roof back at ${fmt(roof)}: ${(err as Error).message}`);
      return;
    }
  }
}

/**
 * One cell further into the rock, and back into it. An enderman that took the roof block over the
 * tunnel's first cell stands in that column beside the bot, in reach of it; a cell further in, it is
 * two off, out of reach (the cell it would step into next is two high still, so it cannot follow),
 * and in sword reach. One that got in so hit a bot from 11 health to 3 in the nook, and killed it
 * as it left. Only where the new cell is shut in all round, roofed and floored. True once in it.
 */
async function deepenNook(ctx: SkillContext, nook: Nook, reason = 'an enderman in the tunnel beside the bot'): Promise<boolean> {
  const { bot } = ctx;
  const dir = nook.end.minus(nook.mid);
  const next = nook.end.plus(dir);
  const solid = (p: Vec3) => standable(bot.blockAt(p));
  const why = (() => {
    for (const p of [next.offset(0, 1, 0), next]) {
      if (!solid(p)) return `${bot.blockAt(p)?.name ?? 'nothing'} at ${fmt(p)}`;
      const safe = digSafety(bot, p);
      if (!safe.ok) return safe.why ?? `unsafe to dig at ${fmt(p)}`;
    }
    if (!solid(next.offset(0, 2, 0))) return 'no roof';
    if (!solid(next.offset(0, -1, 0))) return 'no floor';
    for (const side of SIDES4) {
      if (side.x === -dir.x && side.z === -dir.z) continue; // the way back into the tunnel
      for (const dy of [0, 1]) if (!solid(next.plus(side).offset(0, dy, 0))) return `open at ${fmt(next.plus(side).offset(0, dy, 0))}`;
    }
    return undefined;
  })();
  if (why) {
    log.debug(`pit: ${reason}, and no cell further in (${why})`);
    return false;
  }
  try {
    await digAt(ctx, next.offset(0, 1, 0));
    await digAt(ctx, next);
  } catch (err) {
    checkAbort(ctx);
    log.debug(`pit: could not dig further in at ${fmt(next)}: ${(err as Error).message}`);
    return false;
  }
  await gotoGoal(ctx, new goals.GoalBlock(next.x, next.y, next.z), 2500).catch(() => {});
  if (!bot.entity.position.floored().equals(next)) return false;
  nooks.set(bot, { pit: nook.mid, mid: nook.end, end: next });
  const weapon = bestWeapon(bot);
  if (weapon && bot.heldItem?.name !== weapon.name) await bot.equip(weapon, 'hand').catch(() => {});
  log.debug(`pit: ${reason}: one block further in, to ${fmt(next)}`);
  return true;
}

/**
 * Roof cells over the bot's nook tunnel that are gone (an enderman took them) and can be filled now:
 * none of them with anything standing in it (the server refuses the block there).
 */
function roofGaps(bot: Bot, nook: Nook): Vec3[] {
  return [nook.mid, nook.end]
    .map((t) => t.offset(0, 2, 0))
    .filter((roof) => {
      if (bot.blockAt(roof)?.boundingBox !== 'empty') return false;
      return !Object.values(bot.entities).some((e) => {
        if (e === bot.entity) return false;
        const w = (e.width ?? 0.6) / 2;
        const h = e.height ?? 1.8;
        return e.position.x + w > roof.x && e.position.x - w < roof.x + 1 && e.position.z + w > roof.z && e.position.z - w < roof.z + 1 && e.position.y < roof.y + 1 && e.position.y + h > roof.y;
      });
    });
}

/** In its nook with a roof block over the tunnel gone, and room to put it back now? */
export function nookRoofGap(bot: Bot): Vec3 | undefined {
  const nook = nooks.get(bot);
  return nook && inNook(bot) ? roofGaps(bot, nook)[0] : undefined;
}

/**
 * A roof block over the tunnel gone (an enderman took it): put one back at once, as a player plugs
 * the gap, before the enderman steps into the column it opened (three high then, its height) and
 * reaches the bot at the end. One took the roof over the tunnel's first block of a nook in a dirt
 * hill mid-fight and got in beside the bot (11 health to 7). In a block it cannot take where the bot
 * has one. Returns what it put back, if anything.
 */
export async function plugRoof(ctx: SkillContext, nook = nooks.get(ctx.bot)): Promise<string | undefined> {
  const { bot, mcData } = ctx;
  if (!nook) return undefined;
  const done: string[] = [];
  for (const roof of roofGaps(bot, nook)) {
    // One it cannot take first, whether or not one is near now (it comes back: the dirt put back
    // with the enderman off out of sight would only be taken again).
    const full = bot.inventory.items().filter((i) => mcData.blocksByName[i.name]?.boundingBox === 'block' && !/sand$|gravel|concrete_powder|_(log|planks)$/.test(i.name));
    const item = full.find((i) => !ENDER_HOLDABLE.test(i.name))?.name ?? coverItem(bot, mcData) ?? full[0]?.name;
    if (!item) break;
    try {
      await placeAt(ctx, item, roof);
      log.debug(`pit: roof over the tunnel at ${fmt(roof)} gone; put back with ${item}`);
      done.push(`${item} at ${fmt(roof)}`);
    } catch (err) {
      checkAbort(ctx);
      log.debug(`pit: roof over the tunnel at ${fmt(roof)} gone; could not put it back: ${(err as Error).message}`);
    }
  }
  return done.length ? done.join(', ') : undefined;
}

/**
 * The nearest spot within `radius` blocks (2 down to 1 up) with room to stand and to dig a nook from.
 * Where the bot stands there often is none in the Nether (a thin floor over a cave, a ledge): one bot
 * found none in 19 of 21 tries and fought in the open, where endermen it could not reach stayed out
 * of reach. A player steps a few blocks to solid ground first.
 */
export function nookSpot(bot: Bot, radius = 6): Vec3 | undefined {
  const base = bot.entity.position.floored();
  const spots: Vec3[] = [];
  for (let dx = -radius; dx <= radius; dx++) {
    for (let dz = -radius; dz <= radius; dz++) {
      if (dx * dx + dz * dz > radius * radius) continue;
      for (let dy = -2; dy <= 1; dy++) if (dx || dz || dy) spots.push(base.offset(dx, dy, dz));
    }
  }
  spots.sort((a, b) => a.distanceTo(base) - b.distanceTo(base));
  const room = (p: Vec3) => {
    const b = bot.blockAt(p);
    return b?.boundingBox === 'empty' && !FLUID_NAMES.has(b.name);
  };
  return spots.find((p) => room(p) && room(p.offset(0, 1, 0)) && nookPlan(bot, p).ok);
}

/**
 * A point on the enderman's legs the bot can hit from where it stands: within reach, in clear view,
 * and well away from its eyes. Within 4 blocks, an enderman a player looks in the eye teleports away
 * (the game checks the look against the line to its eyes, within about 9 degrees): aimed at its
 * chest from the pit, one took three hits and was gone 70 blocks.
 */
function strikePoint(bot: Bot, e: Entity): Vec3 | undefined {
  const eye = bot.entity.position.offset(0, 1.62, 0);
  const h = e.height ?? 2.9;
  const eyes = e.position.offset(0, h * 0.88, 0);
  const toEyes = eyes.minus(eye).normalize();
  for (const f of [0.08, 0.2, 0.32, 0.44]) {
    // The near side of its box, at that height.
    const c = e.position.offset(0, h * f, 0);
    const d = Math.hypot(c.x - eye.x, c.z - eye.z);
    const near = d > 0.3 ? c.offset(((eye.x - c.x) / d) * 0.29, 0, ((eye.z - c.z) / d) * 0.29) : c;
    if (near.distanceTo(eye) > 2.9 || !clearShot(bot, eye, near)) continue;
    // At least 25 degrees off the line to its eyes.
    if (near.minus(eye).normalize().dot(toEyes) > Math.cos((25 * Math.PI) / 180)) continue;
    return near;
  }
  return undefined;
}

/**
 * Fight endermen from the pit: hit any in reach whenever the sword has recharged, until the target
 * is dead, or none has come near for 10 s, or the bot is hurt anyway (something can reach it).
 */
export async function fightFromPit(ctx: SkillContext, target: Entity, maxMs: number): Promise<string> {
  const death = watchDeath(ctx.bot, target);
  try {
    return await pitFight(ctx, target, maxMs, death.died);
  } finally {
    death.stop();
  }
}

async function pitFight(ctx: SkillContext, target: Entity, maxMs: number, died: () => boolean): Promise<string> {
  const { bot } = ctx;
  const weapon = bestWeapon(bot);
  if (weapon && bot.heldItem?.name !== weapon.name) await bot.equip(weapon, 'hand').catch(() => {});
  await bot.look(bot.entity.yaw, -Math.PI / 2, true).catch(() => {});
  const end = Date.now() + maxMs;
  const startHealth = bot.health;
  let hits = 0;
  let lastSwing = 0;
  let lastNear = Date.now();
  let lastDebug = 0;
  let floor = bot.health;
  const lost = () => Math.max(0, Math.round(startHealth - bot.health));
  let nook = nooks.get(bot);
  let deepened = 0;
  // One block further into the rock (twice at most; once it finds no room, not again).
  let noRoom = false;
  const deeper = async (why: string): Promise<boolean> => {
    if (!nook || deepened >= 2 || noRoom) return false;
    if (!(await deepenNook(ctx, nook, why))) {
      noRoom = true;
      return false;
    }
    deepened++;
    nook = nooks.get(bot);
    floor = bot.health;
    return true;
  };
  // An enderman can stand on the ground right over the tunnel, the nearest it gets to the bot by its
  // own reckoning, out of reach both ways, and stay there: one did for three turns. Then the bot
  // steps along to the tunnel's first block, beside the pit, to draw it down into the pit, and back
  // to the end the moment it comes (in the pit it could reach the bot at the first block).
  const flat = (e: Entity, p: Vec3) => Math.hypot(e.position.x - p.x - 0.5, e.position.z - p.z - 0.5);
  let overSince = 0;
  let baitUntil = 0;
  let baits = 0;
  while (Date.now() < end) {
    checkAbort(ctx);
    if (!target.isValid || !bot.entities[target.id]) {
      // Out of the bot's world without a death: it teleported off out of range.
      if (!died()) return `The enderman teleported off before it died (${hits} hits, lost ${lost()} health, health ${Math.round(bot.health)}/20)`;
      return `Killed enderman from a nook two high off a pit, where it could not reach (${hits} hits, lost ${lost()} health, health ${Math.round(bot.health)}/20)`;
    }
    const atMid = Boolean(nook && bot.entity.position.floored().equals(nook.mid));
    if (nook && atMid) {
      const n = nook;
      const down = Object.values(bot.entities).some((e) => e.name === 'enderman' && e.position.y < n.pit.y + 2 && flat(e, n.pit) < 1.2);
      if (down || Date.now() > baitUntil || bot.health < floor - 0.5) {
        await gotoGoal(ctx, new goals.GoalBlock(nook.end.x, nook.end.y, nook.end.z), 2500).catch(() => {});
        overSince = 0;
      } else {
        await sleepCtx(ctx, 50);
      }
      continue;
    }
    if (!inNook(bot)) return `Out of the nook before the enderman was dead (${hits} hits)`;
    // One in the tunnel beside the bot (it took the roof over the first block and stepped into the
    // column, three high then): one block further in, where it is two off and out of reach. Before
    // the roof is mended: the gap is where the enderman stands, so the block will not go in, and a
    // test bot that tried first took three hits (11 health) in the two seconds that cost.
    // And with the gap left open and an enderman close by: in now, before it comes through.
    // One at a gap's column already (it stands in the gap, or over it, about to drop in) leaves no
    // time to mend: the block will not go in while it is there, and in the second that refusal takes
    // it hits (a test bot went from 11 health to 7 so, then died out of the nook).
    const me = bot.entity.position;
    const endermen = Object.values(bot.entities).filter((e) => e.name === 'enderman');
    const beside = endermen.some((e) => e.position.y < me.y + 1 && e.position.distanceTo(me) < 1.5);
    const holes = nook ? [nook.mid, nook.end].map((t) => t.offset(0, 2, 0)).filter((r) => bot.blockAt(r)?.boundingBox === 'empty') : [];
    const atGap = holes.some((r) => endermen.some((e) => Math.abs(e.position.y - r.y) < 4 && Math.hypot(e.position.x - (r.x + 0.5), e.position.z - (r.z + 0.5)) < 2.5));
    if (nook && !beside && !atGap) await plugRoof(ctx, nook);
    const open = Boolean(nook && holes.some((r) => bot.blockAt(r)?.boundingBox === 'empty') && endermen.some((e) => angry(bot, e) && e.position.distanceTo(me) < 6));
    const why = beside ? 'an enderman beside the bot' : atGap ? `an enderman at the gap in the roof at ${holes.map(fmt).join(' ')}` : `the roof open at ${holes.map(fmt).join(' ')} with an angry enderman close`;
    if ((beside || atGap || open) && (await deeper(why))) continue;
    const over = Boolean(nook && angry(bot, target) && target.position.y >= nook.pit.y + 2.5 && Math.min(flat(target, nook.end), flat(target, nook.mid)) < 1.6);
    if (over && nook) {
      lastNear = Date.now();
      overSince ||= Date.now();
      if (Date.now() - overSince > 5000) {
        if (baits >= 2) return `The enderman stood on the ground over the nook and would not come down into the pit (${hits} hits)`;
        baits++;
        await gotoGoal(ctx, new goals.GoalBlock(nook.mid.x, nook.mid.y, nook.mid.z), 2500).catch(() => {});
        baitUntil = Date.now() + 6000;
        continue;
      }
    } else overSince = 0;
    // Hurt in the pit. An enderman can drop in beside the bot (the pit is open above, and only the bot
    // is in the way): then it is in sword reach all the time, so keep hitting unless health is low.
    // Hurt with none in the pit: something else reaches it (arrows): leave the fight.
    if (bot.health < floor - 0.5) {
      const inWithIt = Object.values(bot.entities).some((e) => e.name === 'enderman' && e.position.y < bot.entity.position.y + 1 && e.position.distanceTo(bot.entity.position) < 1.5);
      // In with it: one block further in first, out of its reach, rather than out into the open.
      if (inWithIt && (await deeper('hurt, with an enderman in the tunnel beside the bot'))) continue;
      if (bot.health <= 8 || (!inWithIt && startHealth - bot.health >= 4)) return `Hurt in the nook (lost ${lost()} health${inWithIt ? ', an enderman got in beside it' : ''})`;
    }
    floor = Math.min(floor, bot.health);
    const foes = [target, ...Object.values(bot.entities).filter((e) => e.name === 'enderman' && e.id !== target.id && angry(bot, e))];
    let struck = false;
    for (const e of foes) {
      const at = strikePoint(bot, e);
      if (!at) continue;
      lastNear = Date.now();
      // A sword recharges in 0.625 s; a full-strength swing does six times what a rushed one does.
      if (Date.now() - lastSwing >= 650) {
        await bot.lookAt(at, true).catch(() => {});
        bot.attack(e);
        lastSwing = Date.now();
        hits++;
        // Eyes down between swings, as a player keeps them off an enderman's face.
        await bot.look(bot.entity.yaw, -Math.PI / 2, true).catch(() => {});
      }
      struck = true;
      break;
    }
    // One that teleported off still comes back while angry: wait for it longer once it is hurt.
    if (!struck && Date.now() - lastNear > (hits ? 20_000 : 10_000)) return `The enderman never came within reach of the pit (${hits} hits)`;
    if (Date.now() - lastDebug > 1000) {
      lastDebug = Date.now();
      const me = bot.entity.position;
      const hp = (target.metadata as unknown[] | undefined)?.[9];
      log.debug(`pit: me ${me.x.toFixed(1)},${me.y.toFixed(1)},${me.z.toFixed(1)} target ${target.position.x.toFixed(1)},${target.position.y.toFixed(1)},${target.position.z.toFixed(1)} d=${target.position.distanceTo(me).toFixed(1)} hp=${String(hp)} angry=${angry(bot, target)} struck=${struck} hits=${hits}`);
    }
    await sleepCtx(ctx, 50);
  }
  return `Still fighting from the pit when time ran out (${hits} hits, enderman ${target.isValid ? 'alive' : 'gone'})`;
}

/**
 * huntEndermen(n = 12): fight endermen until n more ender pearls are in the inventory. Endermen are
 * common in warped forests in the Nether and walk about at night in the Overworld. Heads for a warped
 * forest in sight when none is near.
 */
/**
 * What the hunt learnt about the endermen about, kept from one call to the next for a few minutes:
 * each turn is a new call, and a bot that started afresh each turn waited by its pit for the same
 * angry enderman, out of reach on the ground over the nook, 15 times in one run (0 hits each).
 */
interface HuntMemory {
  misses: Map<number, number>;
  stuck: Map<number, number>;
  leftAlone: Set<number>;
  /** Pearls lying further off that the bot went for once (each is tried once). */
  pearlsTried: Set<number>;
  at: number;
}
const huntMemory = new WeakMap<Bot, HuntMemory>();
const HUNT_MEMORY_MS = 5 * 60_000;

function memoryOf(bot: Bot): HuntMemory {
  const old = huntMemory.get(bot);
  const m = old && Date.now() - old.at < HUNT_MEMORY_MS ? old : { misses: new Map(), stuck: new Map(), leftAlone: new Set<number>(), pearlsTried: new Set<number>(), at: 0 };
  m.at = Date.now();
  huntMemory.set(bot, m);
  return m;
}

/**
 * The nearest ender pearl lying 8 to 24 blocks off in plain sight, not one tried before: the pick-up
 * after a kill looks only 8 blocks round. In a pearls bench run a kill left a pearl lying 13 blocks
 * off and 8 down in a dip, in sight of the bot, and the run ended with it still there.
 */
export function farPearl(bot: Bot, tried: Set<number>): Entity | undefined {
  const me = bot.entity.position;
  return Object.values(bot.entities)
    .filter((e) => e.name === 'item' && !tried.has(e.id) && (e as unknown as { getDroppedItem?: () => { name: string } | null }).getDroppedItem?.()?.name === 'ender_pearl')
    .map((e) => ({ e, d: e.position.distanceTo(me) }))
    .filter(({ e, d }) => d > 8 && d <= 24 && inPlainSight(bot, { position: e.position, height: 0.25 }))
    .sort((a, b) => a.d - b.d)[0]?.e;
}

export async function huntEndermen(ctx: SkillContext, n = 12): Promise<string> {
  const { bot } = ctx;
  const want = Math.max(1, Math.floor(Number(n) || 12));
  const start = countItem(bot, 'ender_pearl');
  const got = () => countItem(bot, 'ender_pearl') - start;
  let kills = 0;
  let note = '';
  const memory = memoryOf(bot);
  const misses = memory.misses;
  // Kills at the end of the last call, whose pearls were left lying (an item lasts 5 minutes).
  const left = (pearlSpots.get(bot) ?? []).filter((d) => Date.now() - d.at < 240_000 && d.p.distanceTo(bot.entity.position) < 48);
  pearlSpots.delete(bot);
  for (const d of left) {
    if (timeLeft(ctx) < 15_000) break;
    const n = await fetchDrops(ctx, d.p, ['ender_pearl'], 3).catch(() => 0);
    log.debug(`huntEndermen: back to a kill at ${fmt(d.p)} from the call before: +${n} pearls`);
  }
  const range = () => (dimensionOf(bot) === 'the_nether' ? 40 : 30);
  const outOfReach = (forestsOutOfReach.get(bot) ?? []).filter((f) => Date.now() - f.at < 10 * 60_000);
  forestsOutOfReach.set(bot, outOfReach);
  const noWayTo = { some: (ok: (p: Vec3) => boolean) => outOfReach.some((f) => ok(f.p)), push: (p: Vec3) => outOfReach.push({ p, at: Date.now() }) };
  const emptied = (forestsEmptied.get(bot) ?? []).filter((f) => Date.now() - f.at < 10 * 60_000);
  forestsEmptied.set(bot, emptied);
  // Not one already tried twice and left (out of reach), unless it is angry and close: then it is on
  // its way, and with the reflexes leaving endermen to this skill, one left out hit a bot from 20
  // health to 9 while it walked on towards another, and killed it.
  let hurtAt = 0;
  const onHurt = (e: Entity) => {
    if (e === bot.entity) hurtAt = Date.now();
  };
  // An angry one that stays put a few blocks off, out of reach of the pit (stuck on a ledge, or with
  // no way down to the bot): it counts as close and angry, so it was picked again and again, and a
  // bot waited by its pit for five turns. After two waits it is fought in the open, and if that fails
  // too, left alone unless it hits the bot.
  const stuck = memory.stuck;
  // Stepped back from to draw it over (see drawOver), in this call.
  const drawn = new Set<number>();
  const leftAlone = memory.leftAlone;
  const fresh = (e: Entity) =>
    !onNetherRoof(bot, e) &&
    (leftAlone.has(e.id)
      ? Date.now() - hurtAt < 3000 && e.position.distanceTo(bot.entity.position) < 8
      : (misses.get(e.id) ?? 0) < 2 || ((angry(bot, e) || Date.now() - hurtAt < 3000) && e.position.distanceTo(bot.entity.position) < 8));
  // One the bot can get at from here: angry (it comes), about level with the bot, or in clear view
  // (a stare brings it: an enderman looked in the eye turns on the player from as far as 64 blocks
  // and teleports over). Not one down among the fungi below a ledge, out of view: walk to those.
  // A bot that went after ones 15 to 25 blocks off and 10 below, in view, walked for whole turns
  // and fought none.
  const level = (e: Entity) => Math.abs(e.position.y - bot.entity.position.y) < 3;
  const reachable = (e: Entity) => {
    const d = e.position.distanceTo(bot.entity.position);
    return angry(bot, e) ? d < 32 : (level(e) && d < 24) || (d < STARE_RANGE && inView(bot, e));
  };
  // A huge fungus's cap (wart blocks and shroomlights over air, stems through them) is no ground to
  // fight one on: no pit can be dug in it, and a fight there drops from layer to layer, out of reach
  // and in its. A bot walked over to an enderman 33 blocks up on the caps, turned another on itself
  // there, fought it from 20 health to 7 and died. Pick the fight from the forest floor, as a player
  // picks the ground: no stare or walk up to a calm one from a cap, and no walk over to one on a cap.
  const onCap = (p: Vec3) => /wart_block$|^shroomlight$|_(stem|hyphae)$/.test(bot.blockAt(p.offset(0, -0.5, 0).floored())?.name ?? '');
  const meOnCap = () => onCap(bot.entity.position);
  // Walks stop for an enderman the bot can get at: the loop goes for it.
  const seen = () => Boolean(nearest(ctx, 'enderman', range(), (e) => fresh(e) && reachable(e) && (angry(bot, e) || !meOnCap())));
  // Fighting endermen is this skill's job: the reflexes leave them to it (as killBlazes does blazes)
  // rather than stop it each time one turns on the bot, after which the next turn starts it over.
  let release = claim(bot, 'mob:enderman');
  bot.on('entityHurt', onHurt);
  try {
    return await hunt();
  } finally {
    bot.off('entityHurt', onHurt);
    release();
  }

  async function hunt(): Promise<string> {
    while (got() < want) {
      checkAbort(ctx);
      if (timeLeft(ctx) < 10_000) {
        note = note || '; stopped to stay within the time limit';
        break;
      }
      if (bot.health <= 10) {
        // Heal before the next one, as a player would; give up only if that doesn't work here.
        release();
        await restUp(ctx, 16, 30);
        release = claim(bot, 'mob:enderman');
        if (bot.health <= 10) {
          note = `; stopped with health ${Math.round(bot.health)}/20: get away from the mobs and rest before the next one`;
          break;
        }
      }
      // An angry one first, then one the bot can get at or stare at.
      const target = nearest(ctx, 'enderman', 24, (e) => fresh(e) && angry(bot, e)) ?? (meOnCap() ? undefined : nearest(ctx, 'enderman', STARE_RANGE, (e) => fresh(e) && reachable(e)));
      if (target) {
        emptyWalks.delete(bot);
        const d = Math.round(target.position.distanceTo(bot.entity.position));
        const dy = target.position.y - bot.entity.position.y;
        // Out of sword reach (a few blocks off, or down on a fungus top): a stare brings it over.
        const stared = d > 3 || Math.abs(dy) > 1.5 ? await provoke(ctx, target) : false;
        // Far off and still calm after a stare: going over to it is a long walk to a mob that moves
        // on and teleports, so leave it for now (it is tried once more) and look for another.
        if (stared && target.isValid && !angry(bot, target) && target.position.distanceTo(bot.entity.position) > 16) {
          misses.set(target.id, (misses.get(target.id) ?? 0) + 1);
          ctx.log(`enderman ${d} blocks off did not turn on the bot after a stare`);
          continue;
        }
        if (target.isValid && !angry(bot, target)) {
          // Still calm (no clear view for a stare, or another angry one about): walk up and hit it,
          // as a player would, rather than wait for one that never comes.
          await walkUpAndHit(ctx, target);
          // It turns a moment after the hit.
          const turnBy = Date.now() + 1000;
          while (Date.now() < turnBy && target.isValid && !angry(bot, target)) await sleepCtx(ctx, 100);
          // Never got up to it (it wandered or teleported off): chasing a calm one is a long walk
          // after a mob that moves on (a bot chased one for 25 s and got no closer than 12 blocks).
          const off = target.position.distanceTo(bot.entity.position);
          if (target.isValid && !angry(bot, target) && off > 4) {
            misses.set(target.id, (misses.get(target.id) ?? 0) + 2);
            ctx.log(`enderman ${d} blocks off: could not get up to it (still calm, ${Math.round(off)} blocks off): leaving it`);
            continue;
          }
        }
        // Angry and on its way: into a pit two deep, where it can't hit back. Where no pit can be dug
        // (lava near, a ledge, open ground under the bot), the fight in the open as before.
        let r: string;
        const noPit = target.isValid && angry(bot, target) ? await digNook(ctx).catch((err) => (err as Error).message) : 'it never turned on the bot';
        const close = () => target.isValid && angry(bot, target) && target.position.distanceTo(bot.entity.position) < 10;
        if (!noPit) {
          r = await fightFromPit(ctx, target, Math.min(30_000, timeLeft(ctx) - 8000));
          if (/never came within reach|would not come down|time ran out \(0 hits/.test(r) && close()) {
            const waits = (stuck.get(target.id) ?? 0) + 1;
            stuck.set(target.id, waits);
            if (waits >= 2) {
              if (bot.health >= 14 && timeLeft(ctx) > 20_000) {
                ctx.log(`the angry enderman stays put ${Math.round(target.position.distanceTo(bot.entity.position))} blocks off, out of reach of the pit: going to it`);
                r = await fightEntity(ctx, target, Math.min(25, (timeLeft(ctx) - 6000) / 1000));
              }
              if (!/^Killed/.test(r)) leftAlone.add(target.id);
            }
          }
        } else {
          if (target.isValid && angry(bot, target)) ctx.log(`no pit here (${noPit}): fighting in the open`);
          r = await fightEntity(ctx, target, Math.min(25, (timeLeft(ctx) - 6000) / 1000));
          // Fought it twice and it is still there, angry and close, out of reach (a bot swung at one
          // 5 blocks off for four turns): leave it.
          if (!/^Killed/.test(r) && close()) {
            const tries = (stuck.get(target.id) ?? 0) + 1;
            stuck.set(target.id, tries);
            if (tries >= 2) leftAlone.add(target.id);
          }
        }
        // Angry, out of reach and staying put within 16 blocks: step back out of that range so that it
        // teleports over (see drawOver), once for each; if it comes, it is fought as one just turned.
        if (!/^Killed/.test(r) && target.isValid && angry(bot, target) && !drawn.has(target.id) && target.position.distanceTo(bot.entity.position) < 16 && bot.health >= 12 && timeLeft(ctx) > 25_000) {
          drawn.add(target.id);
          const drew = await drawOver(ctx, target);
          ctx.log(`enderman ${d} blocks off: ${r}; ${drew.note}`);
          if (drew.came) {
            leftAlone.delete(target.id);
            stuck.delete(target.id);
            misses.delete(target.id);
            continue;
          }
        } else ctx.log(`enderman ${d} blocks off: ${r}`);
        if (/^Killed/.test(r)) kills++;
        // One out of reach (up a cliff, across lava): leave it after two tries, or at once if it
        // never turned on the bot (a calm one never comes, so waiting by it again gets nowhere).
        else misses.set(target.id, (misses.get(target.id) ?? 0) + (target.isValid && !angry(bot, target) ? 2 : 1));
        const pearlsBefore = countItem(bot, 'ender_pearl');
        if (/^Killed/.test(r)) {
          // What dropped, and where: 1 pearl from 8 kills in two runs, against 4 expected.
          await sleepCtx(ctx, 300);
          const me = bot.entity.position;
          const items = Object.values(bot.entities)
            .filter((e) => e.name === 'item' && e.position.distanceTo(me) < 16)
            .map((e) => `${(e as unknown as { getDroppedItem?: () => { name: string } | null }).getDroppedItem?.()?.name ?? '?'} ${e.position.distanceTo(me).toFixed(1)} off (dy ${(e.position.y - me.y).toFixed(1)})`);
          log.debug(`huntEndermen: kill at ${fmt(me)}; items within 16: ${items.join(', ') || 'none'}`);
        }
        const deathAt = target.position.clone();
        await pickUpNearby(ctx, 8, ['ender_pearl']);
        // A pearl lying further off in sight (fallen down a slope, or dropped where an enderman that
        // teleported died): over to it while no angry one is close, once each.
        const pearl = farPearl(bot, memory.pearlsTried);
        const angryClose = Object.values(bot.entities).some((e) => e.name === 'enderman' && angry(bot, e) && e.position.distanceTo(bot.entity.position) < 16);
        if (pearl && bot.health >= 12 && timeLeft(ctx) > 15_000 && !angryClose) {
          memory.pearlsTried.add(pearl.id);
          const had = countItem(bot, 'ender_pearl');
          ctx.log(`an ender pearl lying ${Math.round(pearl.position.distanceTo(bot.entity.position))} blocks off in sight: going for it`);
          await fetchDrops(ctx, pearl.position.clone(), ['ender_pearl'], 2).catch(() => (checkAbort(ctx), 0));
          log.debug(`huntEndermen: far pearl: pearls ${had} → ${countItem(bot, 'ender_pearl')}`);
        }
        if (/^Killed/.test(r)) {
          log.debug(`huntEndermen: pearls ${pearlsBefore} → ${countItem(bot, 'ender_pearl')} after the pick-up`);
          // No time left to walk over to it: the next call does.
          if (countItem(bot, 'ender_pearl') === pearlsBefore && timeLeft(ctx) < 6000) pearlSpots.set(bot, [...(pearlSpots.get(bot) ?? []), { p: deathAt, at: Date.now() }]);
        }
        continue;
      }
      // Some in range but none to get at from here (down below a ledge, say): go down to the nearest.
      // Not one high above, up a basalt pillar or a cliff: a player doesn't climb 20 blocks for one
      // (it comes down if stared at, when in view). A bot in the basalt deltas set off toward endermen
      // 28 times in 30 turns, up to 20 s each, 10 of them 12 to 33 blocks above it, and killed 4.
      const below = nearest(ctx, 'enderman', range(), (e) => fresh(e) && !onCap(e.position) && e.position.y - bot.entity.position.y <= 10);
      if (below) {
        const from = bot.entity.position.clone();
        const p = below.position.clone();
        ctx.log(`walking over to an enderman ${Math.round(p.distanceTo(from))} blocks off (${Math.round(p.y - from.y)} up)`);
        await walkUntil(ctx, seen, (c) => gotoGoal(c, new goals.GoalNear(p.x, p.y, p.z, 3), Math.min(20_000, timeLeft(ctx) - 8000))).catch(() => checkAbort(ctx));
        const nowhere = () => bot.entity.position.distanceTo(p) > from.distanceTo(p) - 2;
        // Below a ledge with deep drops all round, where no stairs can start: a player jumps down a
        // few blocks to the forest floor (a 6-block fall costs 3 health). With health to spare the
        // walk may drop as far as leaves the bot at 14 or more, 8 blocks at most. One bot stood on
        // such a ledge over endermen 5 to 7 blocks down through four fights and a failed stair. Not
        // with an angry one about: a bot that fell 9 blocks among angry ones went from 13 health to
        // dead in 6 s in the open (they teleport, so running is no use).
        const angryNear = Object.values(bot.entities).some((e) => e.name === 'enderman' && angry(bot, e) && e.position.distanceTo(bot.entity.position) < 20);
        if (nowhere() && p.y < from.y - 3 && !angryNear && safeDrop(bot) >= 5 && timeLeft(ctx) > 15_000) {
          ctx.log(`no way down to it: dropping down to it (up to ${safeDrop(bot)} blocks)`);
          await withDrops(bot, () =>
            walkUntil(ctx, seen, (c) => gotoGoal(c, new goals.GoalNear(p.x, p.y, p.z, 3), Math.min(15_000, timeLeft(ctx) - 8000))).catch(() => checkAbort(ctx)),
          );
        }
        // Down in a forest below, with no way down the pathfinder can find: dig stairs down towards
        // it, as a player would, until one is in reach or hits the bot. A bot on a ledge 8 to 11
        // blocks over a forest set off for one 20 times in three turns and got 3 blocks each time.
        // Not with an angry one about either (the same death: the stairs ended in that fall).
        if (nowhere() && p.y < from.y - 3 && p.distanceTo(from) < 24 && !angryNear && timeLeft(ctx) > 20_000) {
          ctx.log(`no way down to it: digging stairs down towards it`);
          await walkUntil(
            ctx,
            () => seen() || Date.now() - hurtAt < 1000,
            (c) => digTowards(c, p.floored(), Math.min(25_000, timeLeft(ctx) - 8000)),
          ).catch((err) => log.debug(`stairs down to an enderman: ${(err as Error).message}`));
        }
        // Got nowhere towards it: leave that one.
        if (nowhere()) misses.set(below.id, (misses.get(below.id) ?? 0) + 1);
        continue;
      }
      const dim = dimensionOf(bot);
      if (dim === 'the_nether') {
        // Warped forests: blue-green ground, full of endermen.
        const me = bot.entity.position;
        const forest = bot
          .findBlocks({ matching: blockIds(ctx, ['warped_nylium']), maxDistance: 128, count: 32 })
          .filter((p) => !noWayTo.some((q) => q.distanceTo(p) < 24) && !emptied.some((f) => Math.hypot(f.p.x - p.x, f.p.z - p.z) < 48))
          .sort((a, b) => a.distanceTo(me) - b.distanceTo(me))[0];
        if (forest && forest.distanceTo(me) > 12) {
          ctx.log(`making for the warped forest at ${fmt(forest)}, ${Math.round(forest.distanceTo(me))} blocks off`);
          const from = me.clone();
          await walkUntil(ctx, seen, (c) => gotoGoal(c, new goals.GoalNear(forest.x, forest.y + 1, forest.z, 4), Math.min(35_000, timeLeft(ctx) - 8000))).catch((err) =>
            log.debug(`to the warped forest at ${forest}: ${(err as Error).message}`),
          );
          // No way there from here (across the lava sea, or up a cliff): a player looks elsewhere. A
          // bot set off for one 69 blocks off hundreds of times in 50 s, each walk ending at once.
          if (!seen() && bot.entity.position.distanceTo(from) < 2) {
            noWayTo.push(forest.clone());
            ctx.log(`no way to the warped forest at ${fmt(forest)} from here: looking elsewhere`);
          }
          continue;
        }
        if (forest && (emptyWalks.get(bot) ?? 0) < 12) {
          // In the forest with none in sight: they spawn all over it, so walk about in it and look,
          // rather than leave it (and walk all the way back next time round). After a dozen empty
          // walks (across turns), try somewhere else.
          emptyWalks.set(bot, (emptyWalks.get(bot) ?? 0) + 1);
          const spot = forestSpot(ctx, me);
          if (spot) await walkUntil(ctx, seen, (c) => gotoGoal(c, new goals.GoalNear(spot.x, spot.y + 1, spot.z, 2), Math.min(15_000, timeLeft(ctx) - 8000))).catch(() => checkAbort(ctx));
          const waitUntil = Date.now() + 1500;
          while (Date.now() < waitUntil && !seen()) await sleepCtx(ctx, 250);
          continue;
        }
        emptyWalks.delete(bot);
        if (forest) emptied.push({ p: me.clone(), at: Date.now() }, { p: forest.clone(), at: Date.now() });
        ctx.log(
          forest
            ? 'no endermen in this warped forest for a while: travelling on'
            : `no warped forest within 128 blocks${emptied.length ? ' but ones already walked over' : ''}: travelling on`,
        );
        const moved = await searchOn(ctx, 40, seen);
        if (seen()) continue;
        if (moved < 4) {
          note = '; no endermen or warped forest in sight here';
          break;
        }
        continue;
      }
      // In the Overworld: look about (they spawn in the dark, so caves by day, everywhere at night).
      const day = dim === 'overworld' && bot.time.timeOfDay < 12500;
      const moved = await searchOn(ctx, 32, seen);
      if (seen()) continue;
      if (moved < 4) {
        note = day
          ? '; no endermen in sight: by day they keep to caves in the Overworld (they come out at night, and warped forests in the Nether are full of them)'
          : '; no endermen in sight';
        break;
      }
      if (day && !note) note = '; by day few endermen are out in the Overworld (more at night, and in warped forests in the Nether)';
    }
    return `Killed ${kills} ender${kills === 1 ? 'man' : 'men'}: +${got()} ender pearls (have ${countItem(bot, 'ender_pearl')})${note}`;
  }
}

interface EyeTrail {
  dx: number;
  dz: number;
  lastThrow: Vec3;
  /** Where the stronghold must be: where an eye went down, or between two throws that pointed opposite ways. */
  near?: { x: number; z: number };
  /**
   * The first throw of a pair: the bot walks off its line, at an angle, and throws the second from
   * the side, so that the two lines cross where the stronghold is.
   */
  first?: { from: { x: number; z: number }; dx: number; dz: number };
  /** Where the last two throws' lines cross: walked to without throwing on the way. */
  estimate?: { x: number; z: number };
  /** Blocks to follow the line before the next throw (STRIDE unless the stronghold is known to be far). */
  stride?: number;
  /** The next throw starts a new pair. */
  pairNext?: boolean;
  /** Which side of the first throw's line the bot walks out to: 60° to its right, or -60° when that way was shut. */
  sideDeg?: number;
}
const trails = new WeakMap<Bot, EyeTrail>();
/** Blocks between throws when following one line: few enough eyes lost (one in five breaks), often enough not to overshoot far. */
const STRIDE = 220;
/** Blocks walked off the first throw's line, at 60° to it, before the second throw. */
const SIDESTEP = 200;
/** A crossing farther off than this is no guess worth walking to. */
const ESTIMATE_MAX = 6000;
/**
 * Two lines thrown 170 blocks apart that do not cross by 5° or more: the stronghold is 2000 blocks or
 * more on. Followed this far before a new pair of throws.
 */
const FAR_STRIDE = 800;

/** The direction `deg` degrees clockwise (seen from above) of (dx, dz). */
function turned(dx: number, dz: number, deg: number): { dx: number; dz: number } {
  const a = (deg * Math.PI) / 180;
  return { dx: dx * Math.cos(a) - dz * Math.sin(a), dz: dx * Math.sin(a) + dz * Math.cos(a) };
}

/**
 * One leg of findStronghold along a line, up to `blocks` (see travel), and the blocks gained along
 * it. A lake or the sea in the way: over it to the far shore, as travelTo crosses (see ashore), and
 * the gain counted from there. In a stronghold run the bot met a lake on the second throw's line:
 * each call's leg was a walk turned down as "12 blocks under water" and a tunnel stopped at water, 0
 * to 2 blocks, call after call, the leave-water reflex putting it back on the near bank after each.
 * Once per `state` (one call of findStronghold): a far shore not reached is no way on from here.
 *
 * Under rock in the Overworld (a cave the walk went down into), with `surface` set: up to the open
 * sky first, as a player follows the eyes over the ground, not through the caves under it. And water
 * met under rock is a flooded cave, no lake to swim across: out of the water as the reflexes get out
 * (leaveWater), then up out of the rock, and on over the top. A late-chain bot, 186 blocks from where its throws crossed, walked down through caves to
 * y 7 to 19 along the line; at y 18 the walk took it into a flooded cave, and the swim for the far
 * shore took it up under the rock roof, away from the air. It drowned with its 10 eyes and its gear.
 */
export async function lineLeg(ctx: SkillContext, dx: number, dz: number, blocks: number, state: { crossed?: boolean } = {}, notes?: string[], surface = false): Promise<number> {
  const { bot } = ctx;
  const from = bot.entity.position.clone();
  const overworld = /overworld/.test(String(bot.game?.dimension ?? ''));
  const inWater = () => (bot.entity as unknown as { isInWater?: boolean }).isInWater === true;
  const along = () => {
    const m = bot.entity.position.minus(from);
    return m.x * dx + m.z * dz;
  };
  const upOut = async (why: string): Promise<void> => {
    const y0 = bot.entity.position.y;
    const r = await climbUp(ctx, 300).catch((err: Error) => (checkAbort(ctx), `could not climb (${err.message})`));
    log.debug(`lineLeg: ${why} at ${fmt(bot.entity.position.floored())}: ${r}`);
    if (bot.entity.position.y - y0 >= 1) notes?.push(`up out of the rock ${why === 'under rock' ? 'first' : 'from a flooded cave'}: ${r}`);
  };
  if (surface && overworld && undergroundIn(bot) && underRock(bot) && !inWater() && timeLeft(ctx) > 25_000) await upOut('under rock');
  const seen: { wet?: boolean } = {};
  const leg0 = along();
  const legFrom = inWater() ? undefined : bot.entity.position.clone();
  const moved = leg0 + (timeLeft(ctx) > 12_000 ? await travel(ctx, dx, dz, blocks, undefined, seen) : 0);
  if (moved >= 4 || !(seen.wet || inWater()) || !overworld || timeLeft(ctx) < 20_000) return moved;
  if (underRock(bot)) {
    // In the water: out of it as the reflexes get out, as a player swims for air (the way round the
    // rock to the nearest air, then up onto a bank), not by a walk: a walk finds no way up out of
    // deep water. The check's bot, put in the water 4 down in the flooded cave, was told twice in 2 s
    // that there was no way to the tunnel floor 3 over its head, and stayed in the water.
    if (inWater()) {
      const r = await leaveWater({ bot, mcData: ctx.mcData, signal: ctx.signal, fleeMovements: undefined }, 'Out of a flooded cave on the line').catch((err: Error) => (checkAbort(ctx), err.message));
      log.debug(`lineLeg: ${r.slice(0, 200)}`);
    }
    // In the water still: back onto the dry ground the leg set off from (a step or two back), else
    // the nearest; the climb starts from there.
    const dry = legFrom && bot.entity.position.distanceTo(legFrom) < 8 ? legFrom : findSafeSpots(bot, 8, { dry: true, up: 4 }, 1)[0]?.offset(0.5, 0, 0.5);
    if (inWater() && dry) {
      await gotoGoal(ctx, new goals.GoalNear(dry.x, dry.y, dry.z, 1), Math.min(10_000, timeLeft(ctx) - 15_000), { forAir: true }).catch((err: Error) => {
        checkAbort(ctx);
        log.debug(`lineLeg: out of the flooded cave to ${fmt(dry.floored())}: ${err.message.slice(0, 90)}`);
      });
    }
    if (!inWater() && timeLeft(ctx) > 20_000) await upOut('water under rock');
    return along();
  }
  if (state.crossed) return moved;
  state.crossed = true;
  const r = await ashore(ctx, from.offset(dx * 200, 0, dz * 200));
  log.debug(`lineLeg: water on the way ${compass(dx, dz)}: ${r.note}`);
  notes?.push(`water on the way: ${r.note}`);
  const m = bot.entity.position.minus(from);
  return m.x * dx + m.z * dz;
}

/**
 * findStronghold(): find the End portal with as few eyes of ender as a player would use. Throw one,
 * walk off its line at an angle for 200 blocks and throw a second: where the two lines cross is where
 * the stronghold is. Walk there without throwing, throw a third there to correct the guess, and so on
 * until the portal room is in sight; an eye that goes down means the stronghold is below. Every eye
 * that drops is picked up again. Long trips take several calls.
 */
/** Swims out for an eye of ender lying in water, by its entity id: two at most for each. */
const eyeSwims = new Map<number, number>();

export async function findStronghold(ctx: SkillContext): Promise<string> {
  const { bot, mcData } = ctx;
  if (dimensionOf(bot) !== 'overworld') throw new SkillError('Strongholds are in the Overworld; go back through the nether portal first');
  const frameId = mcData.blocksByName.end_portal_frame!.id;
  const frameInSight = () => bot.findBlocks({ matching: frameId, maxDistance: 128, count: 1 })[0];
  const log: string[] = [];
  const eyesLying = () =>
    Object.values(bot.entities).filter(
      (e) =>
        e.name === 'item' &&
        e.position.distanceTo(bot.entity.position) < 24 &&
        (e as Entity & { getDroppedItem?: () => { name: string } | null }).getDroppedItem?.()?.name === 'ender_eye',
    );
  const crossing: { crossed?: boolean } = {};
  // Over the ground, not through the caves (see lineLeg), but for the walk to where an eye went down:
  // the stronghold is right under there, and the climb would only be dug down again.
  const leg = (dx: number, dz: number, blocks: number, surface = true) => lineLeg(ctx, dx, dz, blocks, crossing, log, surface);
  while (timeLeft(ctx) > 12_000) {
    checkAbort(ctx);
    const f = frameInSight();
    if (f) {
      const reached = () => `${log.join('; ')}${log.length ? '; ' : ''}reached the End portal room at ${fmt(f)}`;
      const me = bot.entity.position;
      // The portal room is deep underground: from above, dig down beside it first.
      if (me.y - f.y > 6 && Math.hypot(f.x - me.x, f.z - me.z) < 24) {
        log.push(await digDown(ctx, f.y + 1).catch((err: Error) => `could not dig all the way down (${err.message})`));
      }
      try {
        await gotoGoal(ctx, new goals.GoalNear(f.x, f.y + 1, f.z, 3), Math.min(20_000, Math.max(5000, timeLeft(ctx) - 4000)));
        return reached();
      } catch {
        checkAbort(ctx);
      }
      // No way through the corridors from here: tunnel to it, stepping down to its level on the way.
      if (await approach(ctx, f)) return reached();
      checkAbort(ctx);
      return `${log.join('; ')}${log.length ? '; ' : ''}the End portal is in sight at ${fmt(f)}, ${Math.round(bot.entity.position.distanceTo(f))} blocks away; not there yet: call findStronghold() again`;
    }
    // An eye lying about (one that dropped where the walk could not get to it at once, or a throw a
    // reflex cut short): every eye is needed for the portal, so pick it up first. The chain run's bot
    // lost 2 of its 12 eyes that way, and found the portal 3 eyes short.
    if (eyesLying().length) {
      const had = countItem(bot, 'ender_eye');
      await pickUpNearby(ctx, 24, ['ender_eye']);
      // One in the water (sunk, coming up again, or afloat out from the shore): swim out over it, as
      // throwEnderEye does for one it saw go down there.
      for (const e of eyesLying()) {
        if (timeLeft(ctx) < 12_000 || !isWaterBlock(bot.blockAt(e.position.floored())) || (eyeSwims.get(e.id) ?? 0) >= 2) continue;
        eyeSwims.set(e.id, (eyeSwims.get(e.id) ?? 0) + 1);
        await swimToDrop(ctx, e, Math.min(40_000, timeLeft(ctx) - 8000)).catch((err: Error) => {
          checkAbort(ctx);
          log.push(`an eye in the water was not picked up (${err.message})`);
        });
      }
      if (countItem(bot, 'ender_eye') > had) log.push(`picked up ${countItem(bot, 'ender_eye') - had} eye${countItem(bot, 'ender_eye') - had > 1 ? 's' : ''} of ender lying about`);
    }
    let trail = trails.get(bot);
    const me = bot.entity.position;
    if (trail?.near) {
      const d = Math.hypot(trail.near.x - me.x, trail.near.z - me.z);
      if (d > 16) {
        const moved = await leg((trail.near.x - me.x) / d, (trail.near.z - me.z) / d, Math.min(d, 64), false);
        log.push(`walked ${Math.round(moved)} blocks towards (${trail.near.x}, ${trail.near.z})`);
        if (moved < 4) break;
        continue;
      }
      // Right above it: the portal room lies deep, usually below y 40.
      if (me.y > 0) {
        log.push(await digDown(ctx, Math.max(-40, Math.floor(me.y) - 40)));
        continue;
      }
      trail.near = undefined; // nothing here after all: throw again
    }
    let throwNow = !trail || (trail.dx === 0 && trail.dz === 0);
    let atEstimate = false;
    const sinceLast = trail ? Math.hypot(me.x - trail.lastThrow.x, me.z - trail.lastThrow.z) : 0;
    if (trail?.estimate) {
      // On the way to where the last two throws cross: no throw until there.
      const d = Math.hypot(trail.estimate.x - me.x, trail.estimate.z - me.z);
      if (d > 40) {
        const moved = await leg((trail.estimate.x - me.x) / d, (trail.estimate.z - me.z) / d, Math.min(d, 64));
        log.push(`walked ${Math.round(moved)} blocks towards (${trail.estimate.x}, ${trail.estimate.z}), where the throws cross`);
        if (moved < 4) break;
        continue;
      }
      trail.estimate = undefined;
      throwNow = true; // there, and no portal in sight: throw again to see how far off the guess was
      atEstimate = true;
    } else if (trail?.first) {
      // Off the first throw's line for the second, at 60° to it.
      const off = Math.hypot(me.x - trail.first.from.x, me.z - trail.first.from.z);
      if (off < SIDESTEP) {
        const side = turned(trail.first.dx, trail.first.dz, trail.sideDeg ?? 60);
        const moved = await leg(side.dx, side.dz, Math.min(64, SIDESTEP - off + 4));
        log.push(`walked ${Math.round(moved)} blocks ${compass(side.dx, side.dz)}, off the eye's line`);
        if (moved >= 4) continue;
        // The way to that side is shut: the other side, or a throw from here if far enough out already.
        if (off < 60 && trail.sideDeg === undefined) {
          trail.sideDeg = -60;
          continue;
        }
        throwNow = true;
      } else throwNow = true;
    } else if (trail && sinceLast >= (trail.stride ?? STRIDE)) throwNow = true;
    if (throwNow) {
      if (countItem(bot, 'ender_eye') < 1) throw new SkillError('No eyes of ender left to throw');
      const at = bot.entity.position.clone(); // where it was thrown from (picking it up again moves the bot)
      const r = await throwEnderEye(ctx);
      const v = r.vector as { dx: number; dz: number } | undefined;
      const here = { x: at.x, z: at.z };
      const lost = r.pickedUp === true ? '' : r.eyeDropped ? ` (it dropped and was not picked up: ${String(r.pickedUp ?? 'no time left').replace(/^no: /, '')})` : ' (it broke)';
      if (r.wentDown || !v) {
        trails.set(bot, { dx: trail?.dx ?? 0, dz: trail?.dz ?? 0, lastThrow: at.clone(), near: { x: Math.round(at.x), z: Math.round(at.z) } });
        log.push(`the eye went down here${lost}`);
        continue;
      }
      const followed = trail && !trail.first && (trail.dx !== 0 || trail.dz !== 0);
      if (followed && !atEstimate && trail!.dx * v.dx + trail!.dz * v.dz < 0 && sinceLast <= STRIDE + 20) {
        // It points back along the line it followed: the stronghold is between this throw and the last.
        const near = { x: Math.round((at.x + trail!.lastThrow.x) / 2), z: Math.round((at.z + trail!.lastThrow.z) / 2) };
        trails.set(bot, { dx: v.dx, dz: v.dz, lastThrow: at.clone(), near });
        log.push(`the eye flew back ${compass(v.dx, v.dz)}${lost}: the stronghold is between here and the last throw`);
        continue;
      }
      if (trail?.first) {
        // The second of a pair, thrown from the side: where the two lines cross is the stronghold.
        const cross = triangulate(trail.first, { from: here, dx: v.dx, dz: v.dz });
        const far = cross ? Math.hypot(cross.x - at.x, cross.z - at.z) : Infinity;
        if (cross && far <= ESTIMATE_MAX) {
          trails.set(bot, { dx: v.dx, dz: v.dz, lastThrow: at.clone(), ...(far > 40 ? { estimate: cross } : {}) });
          log.push(`the eye flew ${compass(v.dx, v.dz)}${lost}; its line and the first throw's cross at (${cross.x}, ${cross.z}), ${Math.round(far)} blocks off`);
          continue;
        }
        // The lines hardly differ: the stronghold is far on. Follow this one a long way, then a new pair.
        trails.set(bot, { dx: v.dx, dz: v.dz, lastThrow: at.clone(), stride: FAR_STRIDE, pairNext: true });
        log.push(`the eye flew ${compass(v.dx, v.dz)}${lost}, nearly along the first throw's line: the stronghold is far on that way`);
      } else if (!trail || trail.pairNext) {
        // The first of a pair: the next throw is from off this line.
        trails.set(bot, { dx: v.dx, dz: v.dz, lastThrow: at.clone(), first: { from: here, dx: v.dx, dz: v.dz } });
        log.push(`the eye flew ${compass(v.dx, v.dz)}${lost}`);
        continue;
      } else {
        // Where two throws crossed, or on along a line: follow this one.
        trails.set(bot, { dx: v.dx, dz: v.dz, lastThrow: at.clone() });
        log.push(`the eye flew ${compass(v.dx, v.dz)}${lost}`);
      }
    }
    trail = trails.get(bot)!;
    const moved = await leg(trail.dx, trail.dz, 64);
    log.push(`walked ${Math.round(moved)} blocks ${compass(trail.dx, trail.dz)}`);
    if (moved < 4) break;
  }
  const here = bot.entity.position.floored();
  return `${log.join('; ')}; now at ${fmt(here)}, no End portal in sight yet: call findStronghold() again`;
}

/** fillEndPortal(): put an eye of ender into every empty frame of the End portal in sight. */
export async function fillEndPortal(ctx: SkillContext): Promise<string> {
  const { bot, mcData } = ctx;
  const frameId = mcData.blocksByName.end_portal_frame!.id;
  // In the portal room but not beside the portal yet (in a corridor, or below it): get there first.
  const nearest = bot.findBlocks({ matching: frameId, maxDistance: 64, count: 12 }).sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position))[0];
  if (!nearest) throw new SkillError(`No End portal frame within 64 blocks: travelTo the "stronghold portal room" if one is saved, else findStronghold()`);
  // From the water over it (a portal room under a lake), or far under it or over it: there by travelTo,
  // which goes ashore and digs down from the shore, then across under the water's floor. The
  // late-chain bench's bot found its stronghold from a lake 48 blocks over the portal room: each walk
  // down swam for the bottom until the air reflex took it back up, four turns, and then it went off
  // to look elsewhere and never came back.
  const afloat = (bot.entity as unknown as { isInWater?: boolean }).isInWater === true;
  if (nearest.distanceTo(bot.entity.position) > 5 && (afloat || Math.abs(nearest.y + 1 - bot.entity.position.y) >= 8)) {
    const r = await travelTo(ctx, nearest.x, nearest.y + 1, nearest.z);
    if (bot.entity.position.distanceTo(nearest) > 8) return `On the way to the End portal at ${fmt(nearest)}: ${r.replace(/: call travelTo again$/, '')}; call fillEndPortal() again`;
  }
  if (nearest.distanceTo(bot.entity.position) > 5) {
    try {
      await gotoGoal(ctx, new goals.GoalNear(nearest.x, nearest.y + 1, nearest.z, 2), Math.max(5000, Math.min(20_000, timeLeft(ctx) - 15_000)));
    } catch {
      checkAbort(ctx);
      await approach(ctx, nearest);
    }
  }
  // Every frame of the ring round the nearest one, block by block: mineflayer's findBlocks looks
  // through whole 16-block sections only out to 2 sections' L1 distance, and with the bot a block
  // over the ring it missed the 2 frames in the section diagonally below (portal-lake test:
  // "0 of 10 frames are still empty" with 2 still empty, one more turn).
  const frames: Vec3[] = [];
  for (let dx = -4; dx <= 4; dx++) for (let dz = -4; dz <= 4; dz++) for (let dy = -1; dy <= 1; dy++) {
    const p = nearest.offset(dx, dy, dz);
    if (bot.blockAt(p)?.type === frameId) frames.push(p);
  }
  if (!frames.length || nearest.distanceTo(bot.entity.position) > 24) throw new SkillError(`Could not get to the End portal at ${fmt(nearest)} yet; call fillEndPortal() again`);
  frames.sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position));
  const startDim = dimensionOf(bot);
  const eyesAtStart = countItem(bot, 'ender_eye');
  const hasEye = (p: Vec3) => String(bot.blockAt(p)?.getProperties().eye) === 'true';
  let placed = 0;
  for (const p of frames) {
    checkAbort(ctx);
    if (dimensionOf(bot) !== startDim) break;
    if (hasEye(p)) continue;
    if (countItem(bot, 'ender_eye') < 1) break;
    if (timeLeft(ctx) < 6000) break;
    try {
      await useItemOn(ctx, 'ender_eye', p);
      if (hasEye(p)) placed++;
    } catch {
      /* try the next frame */
    }
  }
  await sleepCtx(ctx, 500);
  // Stood inside the ring: the last eye opened the portal under the bot, and it fell through. Once
  // there, the frames read as empty air (the portal-lake bot was told "12 of 12 frames are still
  // empty and there are no eyes left" from the End's arrival platform).
  const portalId = mcData.blocksByName.end_portal!.id;
  const portalAt = (): Vec3 | undefined => {
    if (dimensionOf(bot) !== startDim) return undefined;
    for (let dx = -4; dx <= 4; dx++) for (let dz = -4; dz <= 4; dz++) for (let dy = -1; dy <= 1; dy++) {
      const p = nearest.offset(dx, dy, dz);
      if (bot.blockAt(p)?.type === portalId) return p;
    }
    return undefined;
  };
  const inPortal = () => {
    const p = portalAt();
    return p !== undefined && Math.abs(p.x + 0.5 - bot.entity.position.x) < 2 && Math.abs(p.z + 0.5 - bot.entity.position.z) < 2 && bot.entity.position.y - p.y < 2;
  };
  for (let i = 0; i < 6 && inPortal(); i++) await sleepCtx(ctx, 500);
  if (dimensionOf(bot) !== startDim && dimensionOf(bot) === 'the_end') return `Placed ${Math.max(placed, eyesAtStart - countItem(bot, 'ender_eye'))} eyes: the End portal opened under the bot and it fell through. In the End now, at ${fmt(bot.entity.position.floored())}`;
  const empty = frames.filter((p) => !hasEye(p)).length;
  const open = portalAt();
  if (open) return `Placed ${placed} eyes: the End portal is open at ${fmt(open)}. enterPortal() jumps in.`;
  return `Placed ${placed} eyes; ${empty} of ${frames.length} frames are still empty${countItem(bot, 'ender_eye') ? '' : ' and there are no eyes left'}`;
}

/** Solid rock (or anything solid) over p within 30 blocks: under the ground. */
function rockOver(bot: Bot, p: Vec3): boolean {
  for (let dy = 2; dy <= 30; dy++) if (bot.blockAt(p.offset(0, dy, 0).floored())?.boundingBox === 'block') return true;
  return false;
}

/**
 * travelTo(x, y, z): go to a place that may be far off (a portal, a base): in legs of up to 64
 * blocks, walking where there is a way and tunnelling where there is none, then the last few blocks
 * on foot. Long trips take several calls; each says how far is left.
 */
/** The shore a bot began digging down from for a place under the water, by bot (see ashore). */
const shoreShaft = new WeakMap<object, { at: Vec3; target: Vec3 }>();

/**
 * Over the water (the sea, a lake) to dry ground, as a player crosses without a boat: the shore
 * nearest the place when it is near enough to be in sight, else the shore nearest a point 48 blocks
 * on toward it; on foot where the walk goes, else swimming at the surface (see swimAshore), and on foot
 * again from land met on the way. `at` is where it stands, when it got there.
 */
async function ashore(ctx: SkillContext, target: Vec3): Promise<{ at?: Vec3; note: string }> {
  const { bot } = ctx;
  const me = bot.entity.position;
  const d = Math.hypot(target.x - me.x, target.z - me.z);
  const toward = d > 80 ? me.offset(((target.x - me.x) / d) * 48, 0, ((target.z - me.z) / d) * 48) : new Vec3(target.x, me.y, target.z);
  const ground = dryShore(bot, toward, 40);
  if (!ground) return { note: `no dry ground within 40 blocks of ${fmt(toward.floored())}` };
  const stand = ground.offset(0, 1, 0);
  const there = () => bot.entity.onGround && Math.hypot(stand.x + 0.5 - bot.entity.position.x, stand.z + 0.5 - bot.entity.position.z) <= 2.5 && Math.abs(bot.entity.position.y - stand.y) < 1.5;
  const walk = (ms: number) =>
    gotoGoal(ctx, new goals.GoalNear(stand.x, stand.y, stand.z, 1), ms).then(
      () => 'walked',
      (e: Error) => (checkAbort(ctx), `walk: ${e.message.slice(0, 90)}`),
    );
  const inWater = () => (bot.entity as unknown as { isInWater?: boolean }).isInWater === true;
  const steps: string[] = [];
  // On foot first, from dry land (a beach round a bay); in the water, straight to the swim.
  if (!inWater()) steps.push(await walk(Math.min(12_000, timeLeft(ctx) - 15_000)));
  for (let i = 0; i < 3 && !there() && timeLeft(ctx) > 10_000; i++) {
    const swam = await swimAshore(ctx, stand, timeLeft(ctx) - 8000).catch((e: Error) => (checkAbort(ctx), `swim: ${e.message}`));
    steps.push(swam);
    if (there() || !/^landed/.test(swam) || timeLeft(ctx) < 10_000) break;
    // Landed short of it (an island, a spit of land, a bank too high to climb at the shore): on foot from there.
    steps.push(await walk(Math.min(15_000, timeLeft(ctx) - 8000)));
  }
  const ok = there();
  return { at: ok ? bot.entity.position.floored() : undefined, note: `${ok ? 'ashore' : 'not ashore'} at ${fmt(bot.entity.position.floored())}, for ${fmt(stand)}: ${steps.join('; ')}` };
}

/**
 * Where travelTo last went back along the bot's own trail to, by bot, and when (see backAlongTrail):
 * a walk taken because the straight way went nowhere, to keep to in the next calls. Not a walk home
 * along a route given (trailHome's, trailEarlier's): the next call works that out afresh, from where
 * the bot then is. Kept to, it was walked by way of trailToward, which goes back over everything
 * since the bot came in, the way it has just walked included. Recording 88's bot, out of food at 4
 * health 53 blocks from its portal, after a flee stopped its call, went 135 blocks back the way it
 * had just come in the next one, by all signs so: three calls later it was 218 blocks off.
 */
const alongTrail = new WeakMap<object, { target: Vec3; at: number }>();

/**
 * Back along the bot's own trail in the Nether toward a place (its portal): the way it came, cut of
 * its loops, waypoint by waypoint, as a player who has walked out onto the end of a bridge with no
 * blocks to go on turns round and goes back the way they came. Returns the waypoints reached and
 * how many there were, or undefined if the trail comes no nearer the place.
 */
async function backAlongTrail(ctx: SkillContext, target: Vec3, given?: Vec3[]): Promise<{ done: number; of: number } | undefined> {
  const { bot } = ctx;
  const route = given ?? trailToward(trailThisVisit(bot), bot.entity.position, target);
  if (!route) return undefined;
  if (!given) alongTrail.set(bot, { target: target.clone(), at: Date.now() });
  const from = bot.entity.position.clone();
  let done = 0;
  let missed = 0;
  for (const w of route) {
    if (timeLeft(ctx) < 12_000) break;
    if (bot.entity.position.distanceTo(w) <= 2) continue;
    try {
      // The first a way off the trail to join it (see trailHome), through the rock maybe: more time.
      const far = bot.entity.position.distanceTo(w) > 8;
      await gotoGoal(ctx, new goals.GoalNear(w.x, w.y, w.z, 1.5), Math.min(far ? 25_000 : 15_000, timeLeft(ctx) - 10_000));
      done++;
      missed = 0;
    } catch (err) {
      checkAbort(ctx);
      log.debug(`travelTo: trail waypoint ${fmt(w)} not reached from ${fmt(bot.entity.position)}: ${(err as Error).message.slice(0, 120)}`);
      if (++missed >= 3) break;
    }
  }
  // At the trail's nearest point to the place: on from here as usual. Nor kept to in the next calls
  // when not one waypoint was reached, or when the trail is shut here (see trailWalkEnd): the
  // straight way first then, and not this walk again from here (see trailMissHere).
  const end = trailWalkEnd({ toEnd: bot.entity.position.distanceTo(route.at(-1)!), done, missed, moved: bot.entity.position.distanceTo(from) });
  if (!end.keep) alongTrail.delete(bot);
  if (end.miss) noteTrailMiss(bot, target);
  return { done, of: route.length };
}

/**
 * Which way to step aside first from the straight way on to (tx, tz) when it passes within r blocks of
 * a crowd ahead that the bot left under cover lately (see walkersLeftOf, crowdsLeftOf): square to the
 * way, on the side of the crowd the bot is already on, far enough that the way on from there passes r
 * blocks off it, as a player goes round a fortress full of wither skeletons rather than back through
 * it. Nothing when the way is clear of them, the crowd is behind the bot, or the place is by them.
 */
export function roundCrowd(
  me: { x: number; z: number },
  tx: number,
  tz: number,
  crowds: ReadonlyArray<{ p: { x: number; z: number } }>,
  r = 24,
): { dx: number; dz: number; blocks: number; at: { x: number; z: number } } | undefined {
  const d = Math.hypot(tx - me.x, tz - me.z);
  if (d < 1) return undefined;
  const ux = (tx - me.x) / d;
  const uz = (tz - me.z) / d;
  for (const c of crowds) {
    if (Math.hypot(tx - c.p.x, tz - c.p.z) < r) continue;
    const along = (c.p.x - me.x) * ux + (c.p.z - me.z) * uz;
    if (along <= 0) continue;
    const t = Math.min(d, along);
    if (Math.hypot(me.x + ux * t - c.p.x, me.z + uz * t - c.p.z) >= r) continue;
    const side = -uz * (me.x - c.p.x) + ux * (me.z - c.p.z);
    const s = side >= 0 ? 1 : -1;
    return { dx: -uz * s, dz: ux * s, blocks: Math.max(8, Math.min(32, Math.ceil(r - Math.abs(side)) + 2)), at: c.p };
  }
  return undefined;
}

export async function travelTo(ctx: SkillContext, x: unknown, y: unknown, z: unknown): Promise<string> {
  const { bot } = ctx;
  const tx = Number(x);
  const ty = Number(y);
  const tz = Number(z);
  if (![tx, ty, tz].every(Number.isFinite)) throw new SkillError('travelTo needs three numbers: x, y, z');
  // From the reflexes' walls or hole with a crowd of blazes about: away from them under cover first.
  const { leaveCrowdUnderCover, crowdsLeftOf, walkersLeftOf, CROWD_ZONE } = await import('./nether.js');
  const left0 = await leaveCrowdUnderCover(ctx);
  if (left0?.stayed) return `${left0.note}; call travelTo again to go on`;
  const pre = left0 ? `${left0.note}. ` : '';
  const start = bot.entity.position.clone();
  const target = new Vec3(tx, ty, tz);
  const overworld = /overworld/.test(String(bot.game?.dimension ?? ''));
  let stalls = 0;
  let wentDown = false;
  let wentUp = false;
  let wentOut = false;
  let pickFailed = false;
  const leg: { wet?: boolean; restocked?: boolean } = {};
  let ashored = 0;
  // Back along its own trail, once a call (see backAlongTrail): when the legs on the straight line get
  // nowhere, and from the start of a call while a walk back along it toward the same place is under
  // way, so that the straight line does not take it back out to where it got stuck. Recording 75's
  // bot, sent back for food 543 blocks from its portal at 7 health, out of food and blocks, stood at
  // the end of a fortress bridge that stopped short over the lava sea: each leg toward the portal
  // was a walk refused at its health with blazes about and a tunnel stopped at "a gap ahead", 0
  // blocks, 15 calls in 90 s, until a blaze set it on fire there. It had come to the fortress through
  // its own tunnel 30 blocks south.
  let traced: { done: number; of: number } | undefined;
  let tracedTried = false;
  // Legs aside round a crowd left lately that got nowhere (see roundCrowd): the second one the other way.
  let asideMissed = 0;
  const nether = /nether/.test(String(bot.game?.dimension ?? ''));
  const sticky = alongTrail.get(bot);
  if (!overworld && sticky && sticky.target.distanceTo(target) < 4 && Date.now() - sticky.at < 10 * 60_000 && !trailMissHere(bot, target) && timeLeft(ctx) > 20_000) {
    traced = await backAlongTrail(ctx, target);
    // No way on along this visit's trail (the walk under way is along an earlier visit's, below):
    // that one again.
    tracedTried = traced !== undefined;
  }
  // Home the way it came (see trailHome): in the Nether, to a place its trail since it came in passed
  // by (its portal), along that trail when it is not much the longer way, joined within a few blocks,
  // and not back past a crowd of blazes it left. Its own tunnels and bridges cost no pickaxe and no
  // blocks, and it walks them three times as fast as it digs a new tunnel.
  if (!overworld && !tracedTried && !trailMissHere(bot, target) && timeLeft(ctx) > 20_000) {
    const from = bot.entity.position.clone();
    const zones = [...crowdsLeftOf(bot), ...walkersLeftOf(bot)];
    const avoid = (p: Vec3) => zones.some((z) => z.p.distanceTo(p) < Math.min(CROWD_ZONE, z.p.distanceTo(from) - 4));
    // Else along the trail of an earlier visit, either way (see trailEarlier): back to a fortress it
    // found before going through the portal for food, along the tunnels it dug the first time.
    const home = trailHome(trailThisVisit(bot), from, target, avoid) ?? trailEarlier(trailEarlierVisits(bot), from, target, avoid);
    if (home) {
      tracedTried = true;
      traced = await backAlongTrail(ctx, target, home);
      log.debug(`travelTo: home to (${Math.round(tx)}, ${Math.round(ty)}, ${Math.round(tz)}) along its own trail: ${traced ? `${traced.done} of ${traced.of} waypoints` : 'none'}, ${Math.round(bot.entity.position.distanceTo(from))} blocks from where it set off`);
    }
  }
  while (timeLeft(ctx) > 12_000) {
    checkAbort(ctx);
    // The last pickaxe worn out, or all but: the next one from what the bag holds before the next leg
    // (see keepPickaxe), as a player crafts one mid-trip rather than dig on by hand. Side run 9's bot,
    // on its way back to its portal for food some 500 blocks off in the Nether, had worn out a diamond
    // pickaxe and then a stone one, and dug on through the netherrack by hand for 14 calls, mostly 11
    // to 13 blocks each, with 27 blackstone and 2 sticks in the bag. findFortress and killBlazes kept
    // their pickaxes so; travelTo did not. Not again in this call once a craft has failed.
    if (!pickFailed && pickaxeUsesLeft(bot) < 48 && pickaxeMakings(bot) && !(await keepPickaxe(ctx))) pickFailed = true;
    const me = bot.entity.position;
    const d = Math.hypot(tx - me.x, tz - me.z);
    // The sea or a lake in the way, where the last leg turned back: over it to the far shore, as a
    // player crosses, swimming at the surface where the walk will not go, and, with the place far
    // below (a portal built down a mine under the water), down from that shore and across under the
    // water floor. Recording 72's bot came up from its portal 114 blocks under the sea floor, broke
    // into the sea and swam up; back from its food trip, every leg toward the portal was a walk
    // turned down as "11 to 24 blocks under water" and a tunnel stopped at water. It drifted out
    // into the sea a block or two a leg and stayed there, 0 blocks a call, coming up for air.
    // Afloat with the place far below, the same before any dig down: a shaft from the water floods,
    // and digDown's way to dry land is a swim to the nearest bank along the bottom. A bot in the
    // sea-portal test, swum out 32 blocks by a walk, drowned so in 10 blocks of water.
    const afloat = (bot.entity as unknown as { isInWater?: boolean }).isInWater === true;
    if ((leg.wet || (afloat && me.y - ty >= 24)) && overworld && ashored < 2 && timeLeft(ctx) > 20_000) {
      leg.wet = false;
      ashored++;
      const r = await ashore(ctx, target);
      log.debug(`travelTo: water on the way to (${Math.round(tx)}, ${Math.round(ty)}, ${Math.round(tz)}): ${r.note}`);
      if (r.at && bot.entity.position.y - ty >= 24 && timeLeft(ctx) > 20_000) {
        wentDown = true;
        shoreShaft.set(bot, { at: r.at, target });
        const down = await digDown(ctx, ty).catch((err: Error) => (checkAbort(ctx), err.message));
        log.debug(`travelTo: down from the shore at ${fmt(r.at)}: ${down}`);
      }
      continue;
    }
    // Close across and far down (a portal built down a mine): down to its level first, straight or by
    // stairs, as mineBlock goes down to ore, then across. Recording 40, 114 blocks over its portal at
    // y -59 and 7 blocks across, took 2½ minutes to get back to it, two of them on walks through
    // the rock: a leg of 7 blocks, one of 3, then a 20 s plan that found no way. Only from 24 or more
    // over: in the pit-out test 60 down and 7 across this got there in 68 and 69 s against 77 and 77,
    // but 18 down and 14 across the walk alone got as close or closer, as fast.
    // (Or by the shaft begun at the shore for it, further off: see ashore.)
    const shaft = shoreShaft.get(bot);
    const byShaft = !!shaft && shaft.target.distanceTo(target) < 2 && Math.hypot(shaft.at.x - me.x, shaft.at.z - me.z) <= 6;
    if ((d <= 32 || byShaft) && me.y - ty >= 24 && !wentDown && timeLeft(ctx) > 20_000) {
      wentDown = true;
      const r = await digDown(ctx, ty).catch((err: Error) => {
        checkAbort(ctx);
        return err.message;
      });
      log.debug(`travelTo: ${Math.round(me.y - ty)} blocks over (${Math.round(tx)}, ${Math.round(ty)}, ${Math.round(tz)}): ${r}`);
      continue;
    }
    // Close across and up, with lava over the bot's head (in the rock under the Nether's lava sea): out
    // from under it to a column with no lava, up that, then across (see outFromUnderLava).
    if (d <= 32 && ty - me.y >= 4 && !wentOut && !/overworld/.test(String(bot.game.dimension)) && lavaOverhead(bot, ty) && timeLeft(ctx) > 25_000) {
      wentOut = true;
      const r = await outFromUnderLava(ctx, new Vec3(tx, ty, tz)).catch((err: Error) => (checkAbort(ctx), err.message));
      log.debug(`travelTo: ${Math.round(ty - me.y)} blocks under (${Math.round(tx)}, ${Math.round(ty)}, ${Math.round(tz)}) with lava over: ${r}`);
      continue;
    }
    // And far up with rock overhead (back to the surface from a mine): straight up first, as climbUp
    // leaves a mine. Recording 42, at y -31 with sheep seen at y 93 16 blocks across, spent 6 minutes
    // on walks through the rock, 2 to 7 blocks a turn, and met a skeleton at 8 health on the way.
    // Further off, the same from 8 up when the place is out under the sky: walking across the top beats
    // tunnelling at the bot's own level. Recording 48, at y 54 under a hill with sheep seen up on the
    // grass about 100 blocks south, tunnelled south through the rock for three turns, 12 blocks a leg,
    // and wore out a stone pickaxe. climbUp stops at the open sky. The Overworld only: the Nether has
    // a roof and no sky.
    const farUnderSky = d > 32 && ty - me.y >= 8 && /overworld/.test(String(bot.game.dimension)) && !rockOver(bot, new Vec3(tx, ty, tz));
    if ((d <= 32 ? ty - me.y >= 24 : farUnderSky) && !wentUp && rockOver(bot, me) && timeLeft(ctx) > 20_000) {
      wentUp = true;
      const r = await climbUp(ctx, d <= 32 ? ty : ty + 32).catch((err: Error) => {
        checkAbort(ctx);
        return err.message;
      });
      log.debug(`travelTo: ${Math.round(ty - me.y)} blocks under (${Math.round(tx)}, ${Math.round(ty)}, ${Math.round(tz)}): ${r}`);
      continue;
    }
    if (d <= 24) {
      await gotoGoal(ctx, new goals.GoalNear(tx, ty, tz, 2), Math.min(30_000, timeLeft(ctx) - 4000)).catch(() => {});
      if (bot.entity.position.distanceTo(new Vec3(tx, ty, tz)) <= 4) return `${pre}Arrived at (${Math.round(tx)}, ${Math.round(ty)}, ${Math.round(tz)})`;
      // Close, but at another level (under the ground, up a cliff): tunnel the rest.
      if (await approach(ctx, new Vec3(tx, ty, tz))) return `${pre}Arrived at (${Math.round(tx)}, ${Math.round(ty)}, ${Math.round(tz)})`;
      break;
    }
    // A leg no longer than the pickaxes carried can dig (two blocks a step through rock, and the 12 of
    // a tunnel when the walk gives up), so that one worn out is made again before the next leg: in the
    // walk-pickaxe test a wooden one (59 uses) wore out partway along a leg of 44 blocks through
    // netherrack, and the rest of the call was dug by hand.
    const uses = pickaxeUsesLeft(bot);
    const span = uses > 0 && uses < 128 ? Math.max(8, Math.floor(uses / 2) - 12) : 64;
    leg.wet = false;
    leg.restocked = false;
    // A crowd left under cover lately on the straight way on: a leg aside first (see roundCrowd), the
    // other way when that one gets nowhere, and with no way round either side, not on through them.
    const aside = nether ? roundCrowd(me, tx, tz, [...crowdsLeftOf(bot), ...walkersLeftOf(bot)]) : undefined;
    if (aside && asideMissed < 2) {
      const s = asideMissed === 0 ? 1 : -1;
      const went = await travel(ctx, aside.dx * s, aside.dz * s, aside.blocks, ty, leg);
      log.debug(`travelTo: round the crowd left at (${Math.round(aside.at.x)}, ${Math.round(aside.at.z)}): ${Math.round(went)} blocks aside, ${s > 0 ? 'its side' : 'the other side'}`);
      if (went < 4) asideMissed++;
      continue;
    }
    if (aside) {
      const p = bot.entity.position;
      return `${pre}Travelled ${Math.round(Math.hypot(p.x - start.x, p.z - start.z))} blocks; the way on to (${Math.round(tx)}, ${Math.round(ty)}, ${Math.round(tz)}) goes by a crowd it got away from at (${Math.round(aside.at.x)}, ${Math.round(aside.at.z)}) a few minutes ago, and no way round it was found either side: wait somewhere safe for a few minutes (mobs more than 32 blocks from a player despawn), then call travelTo again`;
    }
    const moved = await travel(ctx, (tx - me.x) / d, (tz - me.z) / d, Math.min(span, d - 16), ty, leg);
    // A leg turned back by water is no stall while a way over it is still to be tried, nor one that
    // went back along its bridge over the lava sea for blocks or dug 8 or more at the shore for one
    // (the next leg has the blocks to cross).
    stalls = moved < 4 && !(leg.wet && overworld && ashored < 2) && !leg.restocked ? stalls + 1 : 0;
    if (stalls >= 2 && !overworld && !tracedTried && !trailMissHere(bot, target) && timeLeft(ctx) > 20_000) {
      tracedTried = true;
      const from = bot.entity.position.clone();
      traced = await backAlongTrail(ctx, target);
      log.debug(`travelTo: the straight way to (${Math.round(tx)}, ${Math.round(ty)}, ${Math.round(tz)}) goes nowhere: back along its trail, ${traced ? `${traced.done} of ${traced.of} waypoints` : 'none toward it'}`);
      if (traced && bot.entity.position.distanceTo(from) >= 4) {
        stalls = 0;
        continue;
      }
    }
    if (stalls >= 2) break;
  }
  const p = bot.entity.position;
  const left = Math.round(Math.hypot(tx - p.x, tz - p.z));
  // Up and down too: side run 2's bot, 16 blocks across from its portal and 116 over it, dug down for
  // eight turns told "Travelled 0 blocks ... 16 left" each time.
  const upDown = (dy: number) => (Math.abs(dy) < 3 ? '' : ` and ${Math.abs(Math.round(dy))} ${dy > 0 ? 'up' : 'down'}`);
  const back = traced && traced.done ? ` (back the way it came for ${traced.done} of ${traced.of} waypoints of its trail)` : '';
  return `${pre}Travelled ${Math.round(Math.hypot(p.x - start.x, p.z - start.z))} blocks${upDown(p.y - start.y)}${back} towards (${Math.round(tx)}, ${Math.round(ty)}, ${Math.round(tz)}); ${left}${upDown(ty - p.y)} left: call travelTo again`;
}

export const ENDGAME_SKILLS: SkillDef[] = [
  {
    name: 'travelTo',
    signature: 'travelTo(x, y, z)',
    description: 'Go to a far place (a portal, a base): walks where it can and tunnels where it cannot, in legs; long trips take several calls.',
    keywords: ['travel', 'go', 'far', 'portal', 'back', 'return', 'walk', 'home'],
    source: 'base',
    run: (ctx, x, y, z) => travelTo(ctx, x, y, z),
  },
  {
    name: 'huntEndermen',
    signature: 'huntEndermen(n = 12)',
    description: 'Fight endermen until n more ender pearls are in the inventory; heads for a warped forest in the Nether. Stops when health is low.',
    keywords: ['ender', 'pearl', 'enderman', 'hunt', 'kill', 'warped', 'forest'],
    source: 'base',
    run: (ctx, n) => huntEndermen(ctx, n),
  },
  {
    name: 'findStronghold',
    signature: 'findStronghold()',
    description: 'In the Overworld: throw eyes of ender and follow them (about 220 blocks between throws), dig down where they go down, until the End portal is in sight.',
    keywords: ['stronghold', 'eye', 'ender', 'throw', 'find', 'portal', 'end'],
    source: 'base',
    run: (ctx) => findStronghold(ctx),
  },
  {
    name: 'fillEndPortal',
    signature: 'fillEndPortal()',
    description: 'Put an eye of ender into every empty frame of the End portal nearby; says when it opens.',
    keywords: ['end', 'portal', 'frame', 'eye', 'fill', 'open'],
    source: 'base',
    run: (ctx) => fillEndPortal(ctx),
  },
];
