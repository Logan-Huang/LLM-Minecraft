// The reflexes themselves. Each one is a short async routine that owns the bot until it returns
// (or its signal aborts because a more urgent reflex took over). They return a one-line note that
// the LLM sees on its next turn.

import type { Bot } from 'mineflayer';
import { cliffEdge, dropNear, holdChaseMoves, isFlyer, PvpWatch, riskyFooting, safeFooting, ShieldGuard, shotInSight, staleChase, standNear, startCriticalHits, unsafeToChase, vantage } from '../bot/combat.js';
import type { IndexedData } from 'minecraft-data';
import type { Block } from 'prismarine-block';
import type { Entity } from 'prismarine-entity';
import { Vec3 } from 'vec3';
import pathfinderPkg from 'mineflayer-pathfinder';
import { placeSnapped, placeUnderFeet } from '../bot/aim.js';
import { breathAt, breathOver, clearLine, outOfCloud } from '../bot/breath.js';
import { atPerch, dragonPhase, fountainTop, inPerchReach } from '../bot/dragon.js';
import { bestFood, bestWeapon, mildBadFood } from '../bot/gear.js';
import { lowerShield } from '../bot/halt.js';
import { eatHeld } from '../bot/eating.js';
import { lastBreath, readAir } from '../bot/water.js';
import { log } from '../log/logger.js';
import { isHostile } from '../bot/observe.js';
import { placeAt } from '../skills/base.js';
import { buildBlock, buildBlockCount, centre, digAt, digSafety, FILLER_BLOCKS, pillarStep, standable } from '../skills/progression.js';
import { countItem } from '../bot/inventory.js';
import type { JunkHole } from '../bot/housekeeping.js';
import { blockedByEntity, FALLS, gotoGoal, WALK_RESERVE_MS, withDrops } from '../skills/helpers.js';
import type { SkillContext } from '../skills/types.js';
import { launcher, onArrivalPlatform, ringSpot, shootMoving } from '../skills/end.js';
import { angry } from '../bot/gaze.js';
import { angryPiglins, canSee, feetCell, findSafeSpots, headInWater, isDying, isLava, isOnFire, isPassable, isStandable, isWater, lavaAround, lavaComing, seals, smallCube, swimRoute, threatWeight, touchingLava, tridentThrower, type Threat } from './senses.js';
import { noteBurn } from '../bot/burns.js';
import { markAvoid, markDanger } from '../bot/danger.js';
import { allowDropDig, dropIfDug, fallCost } from '../bot/digGuard.js';
import { noteOwnWall } from '../bot/ownWalls.js';

const { goals } = pathfinderPkg;

export interface ReflexCtx {
  bot: Bot;
  mcData: IndexedData;
  signal: AbortSignal;
  /** Pathfinder movements that never dig (for fleeing). */
  fleeMovements: unknown;
}

export class ReflexAborted extends Error {}

export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new ReflexAborted(String(signal.reason)));
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new ReflexAborted(String(signal.reason)));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** Await p, but give up when the signal aborts. */
export function guard<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  p.catch(() => {});
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) return reject(new ReflexAborted(String(signal.reason)));
    const onAbort = () => reject(new ReflexAborted(String(signal.reason)));
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener('abort', onAbort);
        reject(e);
      },
    );
  });
}

/** A SkillContext so reflexes can reuse skill helpers (gotoGoal's drowning and stuck guards, placeAt). */
function skillCtx(c: ReflexCtx, ms: number): SkillContext {
  return { bot: c.bot, mcData: c.mcData, signal: c.signal, deadline: Date.now() + ms, log: () => {} };
}

/**
 * A reflex's walk of up to `ms`. gotoGoal stops WALK_RESERVE_MS (3 s) before its context's deadline,
 * time an action keeps to report back in; a reflex reports when it ends, and with a context of only
 * `ms` every such walk was cut 3 s short. Recording 88's bot dashed out of its walls four times for
 * a blaze rod lying 3 blocks off and came back without it each time: its 5-s walks out had 2 s.
 * The 3-s steps out of fire, away from lava it could not block, and onto firm ground before a
 * fight had none at all, and never set off: 19 lava reflexes across the logs ended "could not
 * block it or get away".
 */
function reflexWalk(c: ReflexCtx, goal: object, ms: number, opts?: Parameters<typeof gotoGoal>[3]): Promise<void> {
  return gotoGoal(skillCtx(c, ms + WALK_RESERVE_MS), goal, ms, opts);
}

const at = (p: Vec3) => `(${Math.floor(p.x)}, ${Math.floor(p.y)}, ${Math.floor(p.z)})`;
const hp = (bot: Bot) => `health ${Math.round(bot.health)}/20`;

/**
 * Walk/swim/jump straight at a cell (where the feet go) with raw controls (pathfinder is useless
 * inside lava). Jumps in water or lava, or to get up onto a higher cell or over a step, not on level
 * ground: a bot hopping out of a pool onto a bank one block wide was on the ground for a tick at a
 * time, the check missed it, and it hopped on over the far side (16 blocks down). Checked every tick,
 * and it lets go of forward once over the cell.
 */
/**
 * Out on a bank for good: dry, on the ground at the bank's level, over solid footing (not the lip with
 * water under the bot's middle), for 300 ms. Counted out after one tick on the lip, a bot went back
 * into the water (most likely sliding off as the reflex let go) and round again every second or two:
 * recording 41 did so 77 times in under three minutes by a pool at y 57, recording 40 about 20 times
 * in each of two half-minute bursts. A copy of recording 41's spot did not reproduce it (its bank
 * had become flowing water), but a pool built like it did (water two deep, the bank a block over
 * the water, rock two blocks over the bank): counted out after one tick, 60 runs in 90 s and still
 * in the water; with this rule, one run, out on the bank and dry for the 89 s after.
 */
function steadyOn(bot: Bot, spot: Vec3): () => boolean {
  let since = 0;
  return () => {
    const p = bot.entity.position;
    const ok =
      !(bot.entity as unknown as { isInWater?: boolean }).isInWater &&
      bot.entity.onGround &&
      p.y >= spot.y - 0.2 &&
      // The block under the feet: mud and soul sand are 14/16 high, so on them the feet are at 0.875
      // and the block below the feet' cell is the one under the mud (recording 49's low bank was mud:
      // out on it, the bot was counted still in and went on to the next bank).
      standable(bot.blockAt(new Vec3(p.x, p.y - 0.2, p.z).floored()));
    if (!ok) {
      since = 0;
      return false;
    }
    since ||= Date.now();
    return Date.now() - since >= 300;
  };
}

/**
 * The controls scramble holds each tick, heading for the cell `target` from `pos`. Up to 0.2 below
 * the spot is on it: mud and soul sand leave the feet 0.125 low, and jumping on there keeps the bot
 * off the ground, so it never counts as steady (recording 49's mud bank).
 */
export function scrambleControls(pos: Vec3, target: Vec3, s: { wet: boolean; lava: boolean; collided: boolean }): { over: boolean; jump: boolean } {
  const flat = Math.hypot(target.x + 0.5 - pos.x, target.z + 0.5 - pos.z);
  // In lava, over the cell only near its centre: the bot is 0.6 wide, so 0.2 or more off the centre
  // it still reaches into the cell beside it, and the lava there.
  const over = flat < (s.lava ? 0.15 : 0.3);
  // In lava with the way out a block or more below (a step down out of a flow): let go and sink onto
  // it. The ender pearl stage's bot, jumping, floated 1.5 over its way out, 0.28 off its centre with
  // lava in the next cell, and burned to death there in 5 s.
  const sink = s.lava && target.y <= pos.y - 0.9 && flat < 0.5;
  const jump = sink ? false : s.wet || s.lava || target.y > pos.y + 0.2 || s.collided;
  return { over, jump };
}

async function scramble(c: ReflexCtx, target: Vec3, until: () => boolean, ms: number, giveUp?: () => boolean): Promise<boolean> {
  const { bot } = c;
  const end = Date.now() + ms;
  try {
    while (Date.now() < end) {
      if (until()) return true;
      if (giveUp?.()) return false;
      const pos = bot.entity.position;
      const e = bot.entity as unknown as { isInWater?: boolean; isInLava?: boolean; isCollidedHorizontally?: boolean };
      const wet = Boolean(e.isInWater);
      const { over, jump } = scrambleControls(pos, target, { wet, lava: Boolean(e.isInLava), collided: Boolean(e.isCollidedHorizontally) });
      if (!over) await bot.lookAt(target.offset(0.5, 1.2, 0.5), true);
      bot.setControlState('forward', !over);
      bot.setControlState('jump', jump);
      // Sprinting in water switches to the swimming pose, which can't climb out onto a bank.
      bot.setControlState('sprint', bot.food > 6 && !wet && !over);
      await sleep(50, c.signal);
    }
    return until();
  } finally {
    bot.clearControlStates();
  }
}

/**
 * Swim a route of cells (from swimRoute) with raw controls, as a player does: level at each cell's
 * height (jump to rise, let go to sink), so as to pass under a ledge rather than pinned to the roof,
 * and on to the next once in it. A knock off course (a drowned's hit) that leaves it stuck for a
 * second finds the way again from where it is. True once `until` holds.
 */
async function swimAlong(c: ReflexCtx, route: Vec3[], until: () => boolean, ms: number): Promise<boolean> {
  const { bot } = c;
  const end = Date.now() + ms;
  let path = route;
  let i = 1;
  let best = Infinity;
  let bestAt = Date.now();
  let replans = 0;
  try {
    while (Date.now() < end) {
      if (until()) return true;
      if (i >= path.length) break;
      const pos = bot.entity.position;
      const wp = path[i];
      const cx = wp.x + 0.5;
      const cz = wp.z + 0.5;
      const across = Math.hypot(cx - pos.x, cz - pos.z);
      if (across < 0.4 && pos.y >= wp.y - 0.2 && pos.y < wp.y + 0.7) {
        i++;
        best = Infinity;
        bestAt = Date.now();
        continue;
      }
      const left = across + Math.abs(wp.y + 0.1 - pos.y);
      if (left < best - 0.1) {
        best = left;
        bestAt = Date.now();
      } else if (Date.now() - bestAt > 1200) {
        const again = replans < 4 ? swimRoute(bot, 16) : undefined;
        replans++;
        log.debug(`leave-water: stuck at ${bot.entity.position.floored()} on the way to ${wp}, ${again ? `a new way of ${again.length - 1} moves` : 'no new way'}`);
        if (!again) break;
        path = again;
        i = 1;
        best = Infinity;
        bestAt = Date.now();
        continue;
      }
      // Level, then across: rise while below the cell (or while the next one is higher still), dive
      // (sneak, as a player holds shift) while over it and above it, rather than sink at half a
      // block a second.
      const next = path[i + 1];
      const rise = pos.y < wp.y + 0.1 || (next !== undefined && next.y > wp.y && across < 0.6);
      bot.setControlState('jump', rise);
      bot.setControlState('sneak', !rise && pos.y > wp.y + 0.4 && across < 0.6);
      if (across > 0.15) await bot.lookAt(new Vec3(cx, pos.y + 1.62, cz), true);
      bot.setControlState('forward', across > 0.2);
      bot.setControlState('sprint', false);
      await sleep(50, c.signal);
    }
    return until();
  } finally {
    bot.clearControlStates();
  }
}

// ---------------------------------------------------------------- lava and fire

export async function escapeLava(c: ReflexCtx): Promise<string> {
  const { bot } = c;
  const start = bot.entity.position.clone();
  const inLava = () => {
    const p = bot.entity.position;
    const e = bot.entity as unknown as { isInLava?: boolean };
    return Boolean(e.isInLava) || isLava(bot.blockAt(p.floored())) || isLava(bot.blockAt(p.offset(0, 1, 0).floored())) || touchingLava(bot);
  };
  let escaped = !inLava();
  if (!escaped) {
    noteBurn(bot);
    // The nearest ways out with no lava round them, further off if there are none close (a tunnel
    // filling with lava behind the bot), else any.
    const pick = (): Vec3[] => {
      for (const [r, avoidLava] of [[5, true], [8, true], [5, false]] as const) {
        const s = findSafeSpots(bot, r, { avoidLava }, 4);
        if (s.length) return s;
      }
      return [];
    };
    let spots = pick();
    let repicks = 0;
    // Out only with its middle over dry ground: on the very lip, its middle over the lava (it stood
    // so in the lava-escape test, a hair from the way out), the next step back drops it in again.
    const overLava = () => {
      const on = bot.entity.position.offset(0, -0.01, 0).floored();
      return isLava(bot.blockAt(on)) || (isPassable(bot.blockAt(on)) && isLava(bot.blockAt(on.offset(0, -1, 0))));
    };
    const out = () => !inLava() && bot.entity.onGround && !overLava();
    const end = Date.now() + 9000;
    // Floating in lava a full block below the way out, no push gets the bot over the lip (it bobbed
    // there for 4 s and burned, and lava takes 8 health a second): dig the lip out first, at once.
    const lipTooHigh = (s: Vec3) => {
      const top = lavaTop(bot);
      return top !== undefined && s.y - top >= 0.9;
    };
    const lipInReach = (s: Vec3) => bot.entity.position.offset(0, 1.62, 0).distanceTo(s.offset(0.5, -0.5, 0.5)) <= 4.3;
    let predug = 0;
    // Head for the nearest way out; if a 2 s push gets no closer (a lip too high, a snag on a
    // corner), try the next one rather than burn there.
    // At the edge already, it may just need another hop: give it a second push there first.
    for (let i = 0, stalls = 0; i < spots.length && !escaped && Date.now() < end; ) {
      const spot = spots[i]!;
      // The lava that has run on since (it runs fast in the Nether), remembered too.
      noteBurn(bot);
      // Lava has run into the way out since it was picked: other ways out, from here. Side run 6's
      // bot, in a tunnel the lava was running down, made for the cell behind it, got there as the
      // lava did, and pushed on at it for 2 s more until it died.
      const repick = () => {
        repicks++;
        spots = pick().filter((s) => !s.equals(spot));
        i = 0;
        stalls = 0;
      };
      if (repicks < 4 && (isLava(bot.blockAt(spot)) || isLava(bot.blockAt(spot.offset(0, 1, 0))))) {
        repick();
        continue;
      }
      if (predug < 2 && lipTooHigh(spot)) {
        if (!lipInReach(spot)) escaped = await scramble(c, spot, () => out() || lipInReach(spot), Math.min(2000, end - Date.now())) && out();
        if (!escaped && lipInReach(spot) && (await digLip(c, spot))) {
          spots[i] = spot.offset(0, -1, 0);
          predug++;
          continue;
        }
        predug = 2;
        if (escaped) break;
      }
      const flat = (p: Vec3) => Math.hypot(p.x - spot.x - 0.5, p.z - spot.z - 0.5);
      const before = flat(bot.entity.position);
      escaped = await scramble(c, spot, out, Math.min(2000, end - Date.now()));
      const after = flat(bot.entity.position);
      log.debug(`escape-lava: toward ${spot} ${before.toFixed(1)} -> ${after.toFixed(1)}, at ${bot.entity.position.toString()}`);
      // There and still in lava: it has come here too.
      if (!escaped && after < 0.5 && repicks < 4) {
        repick();
        continue;
      }
      stalls = before - after < 0.3 ? stalls + 1 : 0;
      // Walled in (its own box, a tunnel): dig the block in the way, if it comes away quickly.
      if (!escaped && stalls && after >= 1.3 && (await digToward(c, spot))) stalls = 0;
      // Right under a lip too high to climb out of lava onto (it bobbed against one for 4 s and
      // burned): dig out the lip's top block, so the step is a block lower.
      else if (!escaped && stalls && after < 1.3 && spot.y - bot.entity.position.y >= 1.3 && (await digLip(c, spot))) {
        spots[i] = spot.offset(0, -1, 0);
        stalls = 0;
      }
      if (!escaped && stalls >= (after < 1.3 ? 2 : 1)) {
        i++;
        stalls = 0;
      }
    }
    if (!spots.length) {
      // No dry block in sight: swim up and forward and hope.
      escaped = await scramble(c, bot.entity.position.offset(Math.sin(-bot.entity.yaw) * 3, 2, Math.cos(-bot.entity.yaw) * 3).floored(), () => !inLava(), 5000);
    }
  }
  let extra = '';
  if (escaped && (await putOutFire(c))) extra = ' and put the fire out';
  return escaped
    ? `Escaped lava near ${at(start)}${extra} (${hp(bot)}).`
    : `Tried to get out of lava near ${at(start)} but could not (${hp(bot)}).`;
}

/** The y just above the lava the bot floats in (the first cell up its column that isn't lava), if it is in a pool. */
export function lavaTop(bot: Bot): number | undefined {
  const p = bot.entity.position.floored();
  let y = isLava(bot.blockAt(p)) ? p.y : isLava(bot.blockAt(p.offset(0, 1, 0))) ? p.y + 1 : undefined;
  if (y === undefined) return undefined;
  while (y < p.y + 4 && isLava(bot.blockAt(new Vec3(p.x, y + 1, p.z)))) y++;
  return y + 1;
}

/**
 * Dig out the block at head or feet height one step toward `spot` (horizontally), if one is in the
 * way and comes away in under 1.5 s from where the bot is (five times slower off the ground, as in
 * lava). Not one with lava behind it. Returns whether it dug anything.
 */
async function digToward(c: ReflexCtx, spot: Vec3): Promise<boolean> {
  const { bot } = c;
  const me = bot.entity.position;
  const dx = spot.x + 0.5 - me.x;
  const dz = spot.z + 0.5 - me.z;
  const step = Math.abs(dx) > Math.abs(dz) ? new Vec3(Math.sign(dx), 0, 0) : new Vec3(0, 0, Math.sign(dz));
  const cell = me.floored().plus(step);
  let dug = false;
  for (const q of [cell.offset(0, 1, 0), cell]) {
    const b = bot.blockAt(q);
    if (!b || b.boundingBox !== 'block' || !b.diggable) continue;
    if (isLava(bot.blockAt(q.plus(step)))) continue;
    const ms = fastestDigMs(bot, b) * (bot.entity.onGround ? 1 : 5);
    if (ms > 1500) continue;
    await guard(bot.tool.equipForBlock(b, {}), c.signal).catch((err) => {
      if (err instanceof ReflexAborted) throw err;
    });
    await guard(bot.dig(b, true), c.signal).then(
      () => (dug = true),
      (err) => {
        if (err instanceof ReflexAborted) throw err;
      },
    );
  }
  if (dug) log.debug(`escape-lava: dug through toward ${spot}`);
  return dug;
}

/**
 * Dig out the block a lava escape `spot` stands on, if it comes away quickly, has firm ground under
 * it and no lava beside it to run in: the way out is then a block lower. Returns whether it dug.
 */
export async function digLip(c: ReflexCtx, spot: Vec3): Promise<boolean> {
  const { bot } = c;
  const lip = spot.offset(0, -1, 0);
  const b = bot.blockAt(lip);
  if (!b || b.boundingBox !== 'block' || !b.diggable || /obsidian|bedrock|spawner|chest|furnace|portal/.test(b.name)) return false;
  if (bot.blockAt(lip.offset(0, -1, 0))?.boundingBox !== 'block') return false;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) if (isLava(bot.blockAt(lip.offset(dx, 0, dz)))) return false;
  if (bot.entity.position.offset(0, 1.62, 0).distanceTo(lip.offset(0.5, 0.5, 0.5)) > 4.5) return false;
  if (fastestDigMs(bot, b) * (bot.entity.onGround ? 1 : 5) > 1500) return false;
  await guard(bot.tool.equipForBlock(b, {}), c.signal).catch((err) => {
    if (err instanceof ReflexAborted) throw err;
  });
  const dug = await guard(bot.dig(b, true), c.signal).then(
    () => true,
    (err) => {
      if (err instanceof ReflexAborted) throw err;
      return false;
    },
  );
  if (dug) log.debug(`escape-lava: dug out the lip at ${lip}`);
  return dug;
}

/** Angry endermen (shaking, the game's "creepy" flag) within range of the bot, nearest first. */
export function angryEndermen(bot: Bot, range: number): Entity[] {
  const me = bot.entity?.position;
  if (!me) return [];
  return Object.values(bot.entities ?? {})
    .filter((e) => e.name === 'enderman' && e.position && !isDying(e) && angry(bot, e) && e.position.distanceTo(me) <= range)
    .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me));
}

/**
 * The cell at the bot's feet, if a water bucket poured there stays: air (or a plant water washes
 * away) over a full block, and not in the Nether, where water boils away as it is poured.
 */
export function pourCell(bot: Bot): Vec3 | undefined {
  if (/nether/.test(String(bot.game?.dimension ?? ''))) return undefined;
  const feet = bot.entity.position.floored();
  return pourableAt(bot, feet) ? feet : undefined;
}

/** Water runs into the cell: air, or a plant (or the like) it washes away. */
function waterEnters(b: Block | null): boolean {
  if (!b) return false;
  return b.name === 'air' || b.name === 'cave_air' || (b.boundingBox === 'empty' && !/water|lava|fire|portal|ladder|vine|scaffolding|web/.test(b.name));
}

/** A water bucket poured at `feet` stays there: water runs in, over a full block that is not ice. */
function pourableAt(bot: Bot, feet: Vec3): boolean {
  const below = bot.blockAt(feet.offset(0, -1, 0));
  if (!below || below.boundingBox !== 'block' || /water|lava|ice|powder_snow/.test(below.name)) return false;
  return waterEnters(bot.blockAt(feet));
}

const FOUR_WAYS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;

/**
 * Whether water poured at `feet` runs out all four ways round it. Water looks along its own level
 * for a way down, from each cell beside it up to 4 blocks on (so up to 5 from where it is poured),
 * and if it finds one, runs only toward it: poured on a slope, it ran down it, the cells beside the
 * bot stayed dry for endermen to stand in, and the current in its own cell, all one way, carried the
 * bot down out of it (a dragon bench bot, killed by two endermen from 15 health in 30 s; a check bot
 * that poured 5 blocks from a step, carried off at 0.8 blocks a second). So each cell beside it open
 * ground the water stands on (or a wall two high: an enderman on a one-high step still reaches the
 * bot), and no way down within 5 blocks along the level. An enderman reaches about 1.43 blocks
 * from its middle to the bot's along each way (its box grown by 0.83 each side): standing on the
 * edge of a one-high step two cells off, over the water but above it, it reached a check bot in the
 * middle of its cell three times in 48 s. So no one-high step in the ring two cells out either.
 */
/**
 * Carried out of the cell it poured its water in: more than 1.5 blocks off it across, more than a
 * block below it, or standing more than a block above it. Up in the air over it is not out: a
 * dragon bench bot, lifted 1.2 blocks by an enderman's hit the moment its water went down, took
 * that for being carried out, picked the water up, and two endermen took it from 19 to 8 health.
 */
export function outOfWaterCell(cell: Vec3, me: Vec3, inAir: boolean): boolean {
  const off = Math.hypot(cell.x + 0.5 - me.x, cell.z + 0.5 - me.z);
  return off > 1.5 || cell.y - me.y > 1 || (!inAir && me.y - cell.y > 1);
}

export function waterSpreadsRound(bot: Bot, feet: Vec3): boolean {
  const solid = (p: Vec3) => bot.blockAt(p)?.boundingBox === 'block';
  for (let dx = -2; dx <= 2; dx++)
    for (let dz = -2; dz <= 2; dz++) {
      if (!dx && !dz) continue;
      const n = feet.offset(dx, 0, dz);
      if (solid(n)) {
        // A wall two high or more: an enderman on top is above the bot's reach.
        if (!solid(n.offset(0, 1, 0))) return false;
      } else if (Math.abs(dx) <= 1 && Math.abs(dz) <= 1 && !waterEnters(bot.blockAt(n))) return false;
    }
  const seen = new Set<string>([feet.toString()]);
  let ring = [feet];
  for (let d = 1; d <= 5 && ring.length; d++) {
    const next: Vec3[] = [];
    for (const p of ring)
      for (const [dx, dz] of FOUR_WAYS) {
        const q = p.offset(dx, 0, dz);
        const k = q.toString();
        if (seen.has(k)) continue;
        seen.add(k);
        if (!waterEnters(bot.blockAt(q))) continue;
        // A way down (or a cell not loaded, as good as one): the water runs toward it.
        if (bot.blockAt(q.offset(0, -1, 0))?.boundingBox !== 'block') return false;
        next.push(q);
      }
    ring = next;
  }
  return true;
}

/**
 * In the End with the dragon about: is a cell one its head or neck could reach, should it sit on
 * the fountain? It comes down there every few minutes and turns to face a player near it.
 */
export function perchReach(bot: Bot): (cell: Vec3) => boolean {
  const alive = Object.values(bot.entities).some((e) => e.name === 'ender_dragon');
  const top = alive ? fountainTop(bot) : undefined;
  return (cell) => top !== undefined && inPerchReach(cell.offset(0.5, 0, 0.5), top);
}

/**
 * Where to pour against endermen: the bot's own cell if the water runs out all round it there, else
 * the nearest such cell within 5 blocks (on its level, or a step up or down) with room to stand and
 * no breath on it or on the way. Never one the dragon's head could reach from the fountain: a late
 * chain's bot, under the perched dragon's middle (clear of its head), was taken by this reflex to a
 * cell 5.7 blocks from it, and stood in its water while the head, turned to it, took it from 20
 * health to dead in 3 s.
 */
export function pourSpot(bot: Bot): Vec3 | undefined {
  const here = pourCell(bot);
  if (!here) return undefined;
  const perch = perchReach(bot);
  if (!perch(here) && waterSpreadsRound(bot, here)) return here;
  const near: Vec3[] = [];
  for (let dx = -5; dx <= 5; dx++)
    for (let dz = -5; dz <= 5; dz++)
      for (const dy of [0, -1, 1]) if ((dx || dz) && dx * dx + dz * dz <= 25) near.push(here.offset(dx, dy, dz));
  near.sort((a, b) => a.distanceTo(here) - b.distanceTo(here));
  const me = bot.entity.position;
  for (const p of near) {
    if (!pourableAt(bot, p) || bot.blockAt(p.offset(0, 1, 0))?.boundingBox === 'block') continue;
    const mid = p.offset(0.5, 0, 0.5);
    if (perch(p) || breathOver(bot, mid, 1) || !clearLine(bot, me, mid, 1)) continue;
    if (waterSpreadsRound(bot, p)) return p;
  }
  return undefined;
}

/**
 * The dragon sitting on the fountain with the bot in reach of its head or neck, whichever way it
 * turns: out to about 15 blocks from the fountain (a walk to a spot 17 out, which ends a block or
 * two short of it), as near the bot's own bearing as is clear of its breath.
 * A perched dragon turns to face a player within 20 blocks, and its head hits for 6 (3 through iron),
 * twice a second: in the perch-head check, the code before this let a bot stand 6 blocks from its
 * middle 5.6 s, and it went from 20 health to 2. Then it breathes where it faces, a cloud 5 blocks round centred 2.5 past its
 * head, 6.5 out: 14 blocks from the middle at most. In the perch-head check a walk to a spot 15
 * out ended 13 out, and the breath came down on the bot there; one to 16 ended 14 out, one to 17
 * 14.9 out, out of the breath.
 */
export async function leavePerchReach(c: ReflexCtx, top: number): Promise<string | undefined> {
  const { bot } = c;
  const hp0 = Math.round(bot.health);
  const spot = ringSpot(bot, new Vec3(0, top, 0), 17);
  if (!spot) return undefined;
  let why = '';
  await reflexWalk(c, new goals.GoalNearXZ(Math.floor(spot.x) + 0.5, Math.floor(spot.z) + 0.5, 1), 6000).catch((err) => {
    if (c.signal.aborted) throw err;
    why = `: ${(err as Error).message}`;
  });
  const now = bot.entity.position;
  const out = !inPerchReach(now, top, 0.3);
  const off = Math.hypot(now.x - 0.5, now.z - 0.5).toFixed(1);
  return `${out ? 'Stepped out of' : 'Tried to step out of'} reach of the dragon's head on the fountain, to ${at(now)}, ${off} blocks from its middle${why} (health ${hp0} → ${Math.round(bot.health)}/20).`;
}

/**
 * When angry endermen close in calls for water at the bot's feet: one within 6 blocks and either
 * health at 14 or under, or a second within 12. One at full health is fought (the fight reflex, or
 * the pearl hunt that wants it).
 */
export function waterForEndermen(health: number, near: number, within12: number): boolean {
  return near <= 6 && (health <= 14 || within12 >= 2);
}

/**
 * Endermen upon the bot: pour the water bucket at its feet, as a player does. An enderman will not
 * walk into water (it hurts it, and it teleports away), nor teleport into it, and the water runs out
 * round the bot, so none can come within reach. Stay in it, eyes on the ground, until no angry one
 * is within 16 blocks for 3 s (their anger passes in 20 to 40 s with nothing to keep it up), or 40 s,
 * or the dragon's breath comes (the breath reflex's then); then scoop the water back up.
 */
/** How long the enderman-water reflex stands in its water at most. */
export const WATER_HOLD_MS = 120_000;

export async function waterAgainstEndermen(c: ReflexCtx): Promise<string | undefined> {
  const { bot } = c;
  const bucket = bot.inventory.items().find((i) => i.name === 'water_bucket');
  const spot = pourSpot(bot);
  if (!bucket || !spot) return undefined;
  const hp0 = Math.round(bot.health);
  const n0 = angryEndermen(bot, 12).length;
  const them = `${n0} angry enderm${n0 === 1 ? 'an' : 'en'}`;
  const where = () => `${bot.entity.position.toString()}, endermen ${angryEndermen(bot, 16).map((e) => `${e.position.toString()} ${e.position.distanceTo(bot.entity.position).toFixed(1)} off`).join(', ') || 'none'}`;
  log.debug(`enderman-water: pour spot ${spot}, bot at ${where()}`);
  if (!spot.equals(bot.entity.position.floored())) {
    // Over to level open ground first, where the water runs out all round. (The context's time
    // past the walk's own 3 s: gotoGoal keeps 3 s of an action back, and walks none with less.)
    let walkWhy = '';
    await gotoGoal(skillCtx(c, 6500), new goals.GoalBlock(spot.x, spot.y, spot.z), 3000).catch((err) => {
      if (c.signal.aborted) throw err;
      walkWhy = `: ${(err as Error).message}`;
    });
    for (let i = 0; i < 6 && !bot.entity.onGround; i++) await sleep(50, c.signal);
    if (!spot.equals(bot.entity.position.floored()) || !bot.entity.onGround) return `Went for level ground ${at(spot)} to pour water on against ${them}; did not get there${walkWhy} (${hp(bot)}).`;
    log.debug(`enderman-water: at the pour spot, bot at ${where()}`);
  }
  const cell = spot;
  await guard(bot.equip(bucket, 'hand'), c.signal);
  await guard(bot.look(bot.entity.yaw, -Math.PI / 2, true), c.signal);
  bot.activateItem();
  for (let i = 0; i < 10 && bot.heldItem?.name !== 'bucket'; i++) await sleep(100, c.signal);
  if (bot.heldItem?.name !== 'bucket') return `Tried to pour water at its feet against ${them}; it did not go down (health ${Math.round(bot.health)}/20).`;
  const started = Date.now();
  let calmSince: number | undefined;
  let oneSince: number | undefined;
  let lastBite = 0;
  let why = `held ${WATER_HOLD_MS / 1000} s`;
  try {
    // An enderman stays angry at a player it can see (the End has no daylight to make it lose
    // interest), and cannot path into water: so out only once none is angry, or with one left and
    // health back, to fight it (the fight reflex). The first check left the water after 40 s with
    // both still angry and 6 blocks off, and was hit as it scooped the water up.
    while (Date.now() - started < WATER_HOLD_MS) {
      await sleep(250, c.signal);
      if (breathAt(bot, 0.6)) {
        why = "the dragon's breath came";
        break;
      }
      // The dragon down on the fountain with its head in reach of the cell (poured before the
      // fountain was in sight): out, or the head takes 3 health a hit through iron, two a second.
      const dragon = Object.values(bot.entities).find((e) => e.name === 'ender_dragon');
      if (dragon && atPerch(dragonPhase(dragon)) && perchReach(bot)(cell)) {
        why = 'the dragon came down on the fountain, its head in reach';
        break;
      }
      if (!bot.blockAt(cell)?.name.includes('water')) {
        why = 'the water was gone';
        break;
      }
      // In its own cell, against any pull of the water (a hit's knock-back into the water beside it,
      // which runs outward): carried out of it, the endermen reach it. Walking back while off it.
      const me = bot.entity.position;
      const off = Math.hypot(cell.x + 0.5 - me.x, cell.z + 0.5 - me.z);
      const inAir = !bot.entity.onGround && !(bot.entity as unknown as { isInWater?: boolean }).isInWater;
      if (outOfWaterCell(cell, me, inAir)) {
        const wet = FOUR_WAYS.map(([dx, dz]) => `${dx},${dz} ${bot.blockAt(cell.offset(dx, 0, dz))?.name}`).join('; ');
        log.debug(`enderman-water: carried out, ${off.toFixed(2)} off the cell ${cell} at ${where()}; beside the cell: ${wet}`);
        why = 'carried out of the water';
        break;
      }
      if (off > 0.2) {
        log.debug(`enderman-water: ${off.toFixed(2)} off the cell, back in; bot at ${where()}`);
        await guard(bot.look(Math.atan2(me.x - (cell.x + 0.5), me.z - (cell.z + 0.5)), -Math.PI / 2, true), c.signal);
        bot.setControlState('forward', true);
      } else bot.setControlState('forward', false);
      const near = angryEndermen(bot, 16).length;
      if (near) calmSince = undefined;
      else if ((calmSince ??= Date.now()) <= Date.now() - 3000) {
        why = 'none angry within 16 blocks';
        break;
      }
      // One left and health back: out to fight it, once that holds for 2 s, counting those up to 32
      // blocks off (as far as one teleports). A bench bot left after 1 s, the second enderman just
      // gone out of the 16-block count, and both were on it again 3 s later (20 to 10 health, with a
      // dragon fireball).
      if (angryEndermen(bot, 32).length === 1 && bot.health >= 19) {
        if ((oneSince ??= Date.now()) <= Date.now() - 2000) {
          why = 'health back with one angry enderman left';
          break;
        }
      } else oneSince = undefined;
      // Eat while it waits (health comes back with food at 18 or more), as a player does in the water.
      if (off <= 0.2 && bot.health < 20 && bot.food < 18 && Date.now() - lastBite > 3000 && bestFood(bot, c.mcData)) {
        lastBite = Date.now();
        await eat(c, false).catch((e) => {
          if (c.signal.aborted) throw e;
        });
      }
      // Eyes on the ground: an enderman looked in the eye turns on the bot again.
      if (bot.entity.pitch > -1.2) await guard(bot.look(bot.entity.yaw, -Math.PI / 2, true), c.signal);
    }
  } finally {
    bot.setControlState('forward', false);
    // Scoop it back up (from the bot's own cell: straight down from its eyes), the empty bucket in
    // hand again if it ate meanwhile (a bench bot left its water there after a bite, and had none
    // for the next endermen). Not when stopped for something more urgent (lava, air): that reflex
    // has the bot's hands then.
    const empty = bot.inventory.items().find((i) => i.name === 'bucket');
    if (!c.signal.aborted && empty && bot.heldItem?.name !== 'bucket' && bot.blockAt(cell)?.name.includes('water')) await bot.equip(empty, 'hand').catch(() => {});
    // At the water's own cell (straight down, from in it), so a bot pulled off it scoops it up too.
    const src = cell.offset(0.5, 0.1, 0.5);
    for (let i = 0; i < 4 && !c.signal.aborted && bot.heldItem?.name === 'bucket' && bot.blockAt(cell)?.name.includes('water') && bot.entity.position.offset(0, 1.62, 0).distanceTo(src) <= 4; i++) {
      await bot.lookAt(src, true).catch(() => {});
      bot.activateItem();
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  const secs = Math.round((Date.now() - started) / 1000);
  const back = countItem(bot, 'water_bucket') > 0 ? 'picked the water back up' : 'the water is left there';
  return `Poured water at its feet against ${them} at health ${hp0}/20 and stood in it ${secs} s (${why}); ${back} (health ${Math.round(bot.health)}/20).`;
}

/** If burning: pour a water bucket at our feet, or run into water nearby. Returns true if it helped. */
export async function putOutFire(c: ReflexCtx): Promise<boolean> {
  const { bot } = c;
  const burning = () => {
    const meta = (bot.entity as unknown as { metadata?: Record<number, unknown> }).metadata;
    return typeof meta?.[0] === 'number' && ((meta[0] as number) & 1) === 1;
  };
  await sleep(150, c.signal);
  if (!burning()) return false;
  const bucket = bot.inventory.items().find((i) => i.name === 'water_bucket');
  if (bucket && bot.entity.onGround) {
    await guard(bot.equip(bucket, 'hand'), c.signal);
    await guard(bot.look(bot.entity.yaw, -Math.PI / 2, true), c.signal);
    bot.activateItem();
    // Take the water back so it isn't lost (the held item turns into an empty bucket first).
    for (let i = 0; i < 10 && bot.heldItem?.name !== 'bucket'; i++) await sleep(100, c.signal);
    await sleep(400, c.signal);
    for (let i = 0; i < 3 && bot.heldItem?.name === 'bucket'; i++) {
      await guard(bot.look(bot.entity.yaw, -Math.PI / 2, true), c.signal);
      bot.activateItem();
      await sleep(300, c.signal);
    }
    return !burning();
  }
  const waterId = c.mcData.blocksByName.water?.id;
  const water = waterId === undefined ? null : bot.findBlock({ matching: waterId, maxDistance: 10 });
  if (water) {
    const ctx = skillCtx(c, 8000);
    try {
      await gotoGoal(ctx, new goals.GoalBlock(water.position.x, water.position.y, water.position.z), 8000);
    } catch {
      /* best effort */
    }
    return !burning();
  }
  return false;
}

/** Fire or soul fire that the bot's feet or head are in (its box is 0.6 wide, so up to four columns). */
export function fireAround(bot: Bot): Block[] {
  const p = bot.entity.position;
  const found = new Map<string, Block>();
  // Every cell the body is in: on soul sand (7/8 high) the feet are 0.875 up its cell, so 0.1 and
  // 1.2 over them are in the soul sand and over the soul fire on it. Side run 13's bot, in soul fire
  // there, was never seen to be in fire, and burned to death inside the walls it put up round it.
  for (const dx of [-0.3, 0.3])
    for (const dz of [-0.3, 0.3])
      for (const dy of [0.1, 0.6, 1.2]) {
        const b = bot.blockAt(new Vec3(Math.floor(p.x + dx), Math.floor(p.y + dy), Math.floor(p.z + dz)));
        if (b && (b.name === 'fire' || b.name === 'soul_fire')) found.set(b.position.toString(), b);
      }
  return [...found.values()];
}

/**
 * Is the point inside the solid part of this block? Sand or gravel that fell on the bot, any full
 * block; not a slab or carpet it stands on, whose cell its feet share.
 */
export function smothering(b: Block | null | undefined, point: Vec3): boolean {
  if (!b || b.boundingBox !== 'block' || /water|lava|leaves|scaffolding|powder_snow/.test(b.name)) return false;
  const x = point.x - b.position.x;
  const y = point.y - b.position.y;
  const z = point.z - b.position.z;
  const shapes = (b as unknown as { shapes?: number[][] }).shapes ?? [[0, 0, 0, 1, 1, 1]];
  return shapes.some((sh) => x > sh[0]! && x < sh[3]! && y > sh[1]! && y < sh[4]! && z > sh[2]! && z < sh[5]!);
}

/** When unbury last dug or stepped out, per bot: a fresh load of the same column comes seconds later. */
const lastUnbury = new WeakMap<Bot, number>();

/** Sand or gravel over this block, standing or already falling (a falling_block entity over the bot). */
export function moreAbove(bot: Bot, b: Block): boolean {
  if (FALLS.test(bot.blockAt(b.position.offset(0, 1, 0))?.name ?? '')) return true;
  const p = bot.entity.position;
  return Object.values(bot.entities).some(
    (e) => e.name === 'falling_block' && Math.abs(e.position.x - p.x) < 1 && Math.abs(e.position.z - p.z) < 1 && e.position.y > p.y && e.position.y - p.y < 24,
  );
}

/** The block the bot's eyes, or its feet, are inside of, if any: it is suffocating. */
export function buriedIn(bot: Bot): Block | undefined {
  const p = bot.entity?.position;
  if (!p || bot.isSleeping) return undefined;
  for (const point of [p.offset(0, 1.62, 0), p.offset(0, 0.2, 0)]) {
    const b = bot.blockAt(point.floored());
    if (smothering(b, point)) return b!;
  }
  return undefined;
}

/**
 * Sand or gravel fell on the bot (the pathfinder dug up into a column of it) and it is suffocating:
 * dig it off, as a player does, block after block as the column comes down, until the head is clear.
 * A bot at y 6 in deepslate suffocated in a wall with gravel coming down on it.
 */
export async function unbury(c: ReflexCtx): Promise<string | undefined> {
  const { bot } = c;
  let dug = 0;
  let what = '';
  let stepped = '';
  let triedSide = false;
  const end = Date.now() + 8000;
  while (Date.now() < end) {
    const b = buriedIn(bot);
    if (!b) break;
    // More sand or gravel over this one: each block dug lets the next one down (run 15 dug 12 off
    // its head in 30 s and still died under the column). Out sideways instead, as a player does,
    // into a cell with nothing that falls over it, digging through stone to get there if need be.
    // The column above is blocks only until the first one is dug: then it comes down as falling
    // blocks, so a second load of it, or any falling block over the head, means more to come.
    // Or when digging it off is slow: off the ground or in water each dig takes five times as long.
    // Recording 58's bot, buried by gravel on its way up, took 5 s over one block, 20 health to 10,
    // before it stepped out sideways into the open cell beside it.
    const column = dug > 0 || Date.now() - (lastUnbury.get(bot) ?? 0) < 6000 || moreAbove(bot, b);
    const headMs = column ? 0 : digMs(bot, b);
    if (!triedSide && FALLS.test(b.name) && (column || headMs > 1500)) {
      const side = sideways(bot);
      const sideMs = side ? [side.offset(0, 1, 0), side].reduce((n, q) => n + (isPassable(bot.blockAt(q)) ? 0 : digMs(bot, bot.blockAt(q)!)), 0) : Infinity;
      const go = Boolean(side) && (column || sideMs < headMs);
      if (column || go) triedSide = true;
      log.debug(`unbury: ${column ? 'column of ' : ''}${b.name} over the bot; way out sideways: ${side ?? 'none'}${column ? '' : ` (${Math.round(headMs)} ms to dig it off, ${Math.round(sideMs)} ms sideways)`}`);
      if (side && go) {
        for (const cell of [side.offset(0, 1, 0), side]) {
          const sb = bot.blockAt(cell);
          if (sb && !isPassable(sb)) {
            await guard(bot.tool.equipForBlock(sb, {}), c.signal).catch((err) => {
              if (err instanceof ReflexAborted) throw err;
            });
            await guard(bot.dig(sb, true), c.signal).catch((err) => {
              if (err instanceof ReflexAborted) throw err;
            });
          }
        }
        // Straight in with raw controls: both cells are clear now and the floor holds, and the
        // pathfinder plans badly from inside a block.
        // Into the middle of the cell: the server counts the bot as in a wall while its eyes'
        // box (0.48 wide) still reaches into the column.
        const off = () => Math.hypot(bot.entity.position.x - side.x - 0.5, bot.entity.position.z - side.z - 0.5);
        const end2 = Date.now() + 2000;
        try {
          while (off() > 0.2 && Date.now() < end2) {
            await guard(bot.lookAt(side.offset(0.5, 1.6, 0.5), true), c.signal);
            bot.setControlState('forward', true);
            await sleep(off() > 0.6 ? 100 : 50, c.signal);
          }
        } finally {
          bot.clearControlStates();
        }
        log.debug(`unbury: stepped toward ${side}: at ${bot.entity.position}`);
        if (bot.entity.position.floored().equals(side) && off() < 0.3) {
          stepped = ` and stepped out of the column to ${side.x}, ${side.y}, ${side.z}`;
          continue;
        }
      }
    }
    what = b.name;
    try {
      await guard(bot.tool.equipForBlock(b, {}), c.signal);
    } catch (err) {
      if (err instanceof ReflexAborted) throw err;
    }
    try {
      await guard(bot.dig(b, true), c.signal);
      dug++;
    } catch (err) {
      if (err instanceof ReflexAborted) throw err;
      await sleep(150, c.signal);
    }
  }
  if (dug || stepped) lastUnbury.set(bot, Date.now());
  if (!dug && !stepped) return undefined;
  const how = dug ? `Dug ${dug} ${what}${dug === 1 ? '' : ' blocks'} off its head${stepped}` : `Stepped out of the column${stepped.replace(/^ and stepped out of the column/, '')}`;
  return `${how}: it was buried and suffocating (${hp(bot)}).`;
}

/** How long the bot would take to dig this block now, as the server counts it (off the ground, in water). */
function digMs(bot: Bot, b: Block): number {
  try {
    return bot.digTime(b);
  } catch {
    return 1000;
  }
}

/**
 * A cell beside the bot to step into out of a falling column: something to stand on, feet and head
 * cells open or diggable (not sand or gravel, not next to lava or water), and nothing above the head
 * cell that would fall in. Open cells first.
 */
export function sideways(bot: Bot): Vec3 | undefined {
  const feet = bot.entity.position.floored();
  const fluid = (p: Vec3) => {
    const n = bot.blockAt(p)?.name ?? '';
    return n === 'lava' || n === 'water';
  };
  const ok = (p: Vec3) => {
    const b = bot.blockAt(p);
    if (!b || fluid(p) || FALLS.test(b.name)) return false;
    if (isPassable(b)) return true;
    return b.diggable && !['bedrock', 'obsidian', 'crying_obsidian', 'reinforced_deepslate'].includes(b.name) &&
      ![[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, -1]].some(([x, y, z]) => fluid(p.offset(x!, y!, z!)));
  };
  const cand: Array<{ p: Vec3; open: number }> = [];
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
    const p = feet.offset(dx, 0, dz);
    if (!isStandable(bot.blockAt(p.offset(0, -1, 0)))) continue;
    if (!ok(p) || !ok(p.offset(0, 1, 0))) continue;
    if (FALLS.test(bot.blockAt(p.offset(0, 2, 0))?.name ?? '')) continue;
    cand.push({ p, open: Number(isPassable(bot.blockAt(p))) + Number(isPassable(bot.blockAt(p.offset(0, 1, 0)))) });
  }
  cand.sort((a, b) => b.open - a.open);
  return cand[0]?.p;
}

/**
 * Get out of a fire block: punching fire puts it out (fire on netherrack never burns out by
 * itself), and if that doesn't clear it, step to the nearest spot next to it with no fire.
 */
export async function leaveFire(c: ReflexCtx): Promise<string | undefined> {
  const { bot } = c;
  const fires = fireAround(bot);
  if (!fires.length) return undefined;
  const start = Math.round(bot.health);
  for (const f of fires) await guard(bot.dig(f, true), c.signal).catch((e) => { if (e instanceof ReflexAborted) throw e; });
  let how = 'Put out the fire';
  if (fireAround(bot).length) {
    how = 'Stepped out of the fire';
    const feet = bot.entity.position.floored();
    const spots: Vec3[] = [];
    for (let dx = -2; dx <= 2; dx++)
      for (let dz = -2; dz <= 2; dz++)
        for (const dy of [0, 1, -1]) {
          const p = feet.offset(dx, dy, dz);
          if ((dx || dz) && isStandable(bot.blockAt(p.offset(0, -1, 0))) && isPassable(bot.blockAt(p)) && isPassable(bot.blockAt(p.offset(0, 1, 0)))) spots.push(p);
        }
    spots.sort((a, b) => a.distanceTo(feet) - b.distanceTo(feet));
    // Not to the edge of a drop where there is anywhere else: the step carries on a little past where
    // it stops. A bot on a fortress ledge stepped out of a blaze's fire to the brink and went over,
    // 46 blocks down. At the brink, it sneaks (a player's way to stop short of an edge).
    const to = spots.find((p) => !cliffEdge(bot, p, 3)) ?? spots[0];
    if (to) {
      const brink = cliffEdge(bot, to, 3) || cliffEdge(bot, feet, 3);
      if (brink) bot.setControlState('sneak', true);
      await reflexWalk(c, new goals.GoalBlock(to.x, to.y, to.z), 3000).catch(() => {});
      if (brink) setTimeout(() => bot.setControlState('sneak', false), 500);
    }
  }
  const out = !fireAround(bot).length;
  return `${out ? how : 'Tried to get out of the fire'} at ${at(fires[0].position)} (health ${start} → ${Math.round(bot.health)}/20).`;
}

/** Floors that burn whoever stands on them without sneaking: half a heart every half second. */
export const HOT_FLOORS = new Set(['magma_block', 'campfire', 'soul_campfire']);

/**
 * The hot block the bot stands on, if any: the one under its middle, or (standing over an edge, with
 * nothing under the middle) one under a corner of its box.
 */
export function hotFloor(bot: Bot): Block | undefined {
  const p = bot.entity.position;
  const y = Math.floor(p.y - 0.2);
  const under = (x: number, z: number) => bot.blockAt(new Vec3(Math.floor(x), y, Math.floor(z)));
  const mid = under(p.x, p.z);
  if (mid && mid.boundingBox !== 'empty') return HOT_FLOORS.has(mid.name) ? mid : undefined;
  for (const dx of [-0.3, 0.3])
    for (const dz of [-0.3, 0.3]) {
      const b = under(p.x + dx, p.z + dz);
      if (b && HOT_FLOORS.has(b.name)) return b;
    }
  return undefined;
}

/**
 * Nearest place to stand that is not a hot floor: a solid block under it, feet and head open, no lava
 * beside it. Same level first, then a step up or down, up to `radius` blocks off.
 */
export function coolSpot(bot: Bot, radius = 3): Vec3 | undefined {
  const feet = bot.entity.position.floored();
  const spots: Array<{ p: Vec3; d: number }> = [];
  for (let dx = -radius; dx <= radius; dx++)
    for (let dz = -radius; dz <= radius; dz++)
      for (const dy of [0, 1, -1]) {
        if (!dx && !dz) continue;
        const p = feet.offset(dx, dy, dz);
        if (!isStandable(bot.blockAt(p.offset(0, -1, 0))) || !isPassable(bot.blockAt(p)) || !isPassable(bot.blockAt(p.offset(0, 1, 0)))) continue;
        if ([[1, 0], [-1, 0], [0, 1], [0, -1]].some(([x, z]) => isLava(bot.blockAt(p.offset(x!, 0, z!))) || isLava(bot.blockAt(p.offset(x!, -1, z!))))) continue;
        // The brink of a drop only if there is nothing else (the basalt deltas are full of ledges).
        spots.push({ p, d: Math.hypot(dx, dz) + Math.abs(dy) * 0.6 + (cliffEdge(bot, p, 3) ? 8 : 0) });
      }
  spots.sort((a, b) => a.d - b.d);
  return spots[0]?.p;
}

/** Step off magma (or a campfire) onto the nearest cool floor. */
export async function leaveHotFloor(c: ReflexCtx): Promise<string | undefined> {
  const { bot } = c;
  const hot = hotFloor(bot);
  if (!hot) return undefined;
  const start = Math.round(bot.health);
  const what = hot.name.replace(/_/g, ' ');
  const to = coolSpot(bot, 3) ?? coolSpot(bot, 6);
  if (!to) return `Standing on ${what} at ${at(hot.position)}, which burns, with no cooler floor within 6 blocks (health ${start}/20).`;
  await reflexWalk(c, new goals.GoalBlock(to.x, to.y, to.z), 4000).catch((e) => {
    if (e instanceof ReflexAborted) throw e;
  });
  const off = !hotFloor(bot);
  return `${off ? 'Stepped off' : 'Tried to step off'} the ${what} at ${at(hot.position)} (health ${start} → ${Math.round(bot.health)}/20).`;
}

/**
 * A short straight step to `to` (2.5 blocks or less, on the bot's level or one up): every cell the
 * line crosses before it open at feet and head, with no lava in them and a floor under them.
 */
export function straightOut(bot: Bot, to: Vec3): boolean {
  const from = bot.entity.position;
  const feet = from.floored();
  if (to.y < feet.y || to.y > feet.y + 1) return false;
  const tx = to.x + 0.5;
  const tz = to.z + 0.5;
  const dist = Math.hypot(tx - from.x, tz - from.z);
  if (dist > 2.5) return false;
  for (let s = 0.25; s < dist; s += 0.25) {
    const cell = new Vec3(Math.floor(from.x + ((tx - from.x) * s) / dist), feet.y, Math.floor(from.z + ((tz - from.z) * s) / dist));
    if (cell.x === to.x && cell.z === to.z) break;
    if (cell.equals(feet)) continue;
    const b = bot.blockAt(cell);
    const h = bot.blockAt(cell.offset(0, 1, 0));
    if (isLava(b) || isLava(h) || !isPassable(b) || !isPassable(h) || !isStandable(bot.blockAt(cell.offset(0, -1, 0)))) return false;
  }
  return !isLava(bot.blockAt(to)) && !isLava(bot.blockAt(to.offset(0, 1, 0)));
}

/**
 * Lava running in beside the bot's feet or head, or over it (see lavaComing): put a block in each
 * such cell, as a player does; failing that, step away to dry, safe ground. Recording 39's bot took
 * a bucket of lava from a pool while standing in a pocket at the pool's level; the pool ran back into
 * the pocket, and it burned to death in 3 s, its diamond pickaxe and all its things lost in the lava.
 */
export async function blockLava(c: ReflexCtx): Promise<string | undefined> {
  const { bot, mcData } = c;
  const cells = lavaComing(bot);
  if (!cells.length) return undefined;
  const shut: Vec3[] = [];
  // Twice round: a cell with nothing to put a block against may have one once its neighbour is filled.
  const todo = cells.slice(0, 4);
  for (let pass = 0; pass < 2 && todo.length; pass++) {
    for (const p of [...todo]) {
      const item = coverItem(bot, mcData);
      if (!item) break;
      await placeAt(skillCtx(c, 2500), item, p).catch((err) => {
        if (err instanceof ReflexAborted) throw err;
        log.debug(`block-lava: could not put ${item} at ${at(p)}: ${(err as Error).message}`);
      });
      if (!isLava(bot.blockAt(p))) {
        shut.push(p);
        todo.splice(todo.indexOf(p), 1);
      }
    }
  }
  const left = lavaComing(bot);
  if (!left.length) return `Put ${shut.length === 1 ? 'a block' : `${shut.length} blocks`} in the way of lava running at the bot (${shut.map(at).join(', ')}).`;
  const to = findSafeSpots(bot, 5, { avoidLava: true }, 1)[0];
  if (to) {
    await reflexWalk(c, new goals.GoalBlock(to.x, to.y, to.z), 3000).catch((err) => {
      if (err instanceof ReflexAborted) throw err;
    });
    // The path search keeps clear of lava touched lately (burnStepCost, 60 a block, feet and head):
    // every step out of a cell beside it is over its 100 and dropped, so where the bot has burned
    // here before it finds no way at all. A step or two back over open floor, as a player takes.
    if (lavaComing(bot).length && straightOut(bot, to)) await scramble(c, to, () => !lavaComing(bot).length && bot.entity.onGround, 1500);
  }
  // Lava it could not stop, remembered so the next tunnel does not dig on into it (see burnAhead);
  // noted only now, so as not to bar the step away from it (above).
  noteBurn(bot);
  const clear = !lavaComing(bot).length;
  return `Lava running at the bot at ${left.map(at).join(', ')}: ${shut.length ? `blocked ${shut.length}, ` : ''}${clear ? `stepped away to ${at(bot.entity.position.floored())}` : 'could not block it or get away'}.`;
}

// ---------------------------------------------------------------- water

/**
 * A solid block over the water in the bot's column, before any air, within 20 blocks of its head.
 * Side run 11's bot, at the foot of a flooded shaft under an aquifer, swam 4 s straight up into 14
 * blocks of water capped with rock (8 looked at were all water, so it took it for deep open water),
 * and drowned 9 blocks above the shaft's foot.
 */
export function roofedOver(bot: Bot): boolean {
  const head = bot.entity.position.offset(0, 1.62, 0).floored();
  for (let dy = 1; dy <= 20; dy++) {
    const b = bot.blockAt(head.offset(0, dy, 0));
    if (!b) return false;
    if (isWater(b)) continue;
    return !isPassable(b);
  }
  return false;
}

/** Water's level: 0 a source, 1-7 flowing, 8 and up falling; undefined for anything but water. */
function waterLevel(b: Block | null | undefined): number | undefined {
  if (b?.name !== 'water') return undefined;
  const lv = Number(b.getProperties?.().level ?? b.metadata);
  return Number.isFinite(lv) ? lv : undefined;
}

/**
 * Water falling on the bot from above, down a shaft or a gap, with no water beside its head: the
 * cell over its head to put a block in, which stops it (water that nothing feeds runs dry in a
 * moment), as a player plugs the hole they opened. The bot's head and any cell between it and that
 * one are running water (not a source) fed only from above; the cell itself is water, clear of the
 * bot's body, with something solid beside it to put the block against. Side run 11's bot filled its
 * bucket at the top of a 1-wide shaft it had dug up to an aquifer; the water came down the shaft
 * onto it, and it drowned with 161 cobblestone on it.
 */
export function plugOverHead(bot: Bot): Vec3 | undefined {
  const pos = bot.entity?.position;
  if (!pos) return undefined;
  const head = pos.offset(0, 1.62, 0).floored();
  // The first cell wholly over the bot's body (1.8 tall), so the block does not go into it.
  const above = new Vec3(head.x, Math.ceil(pos.y + 1.8 + 1e-3), head.z);
  if (above.y - head.y > 2) return undefined;
  const sides = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
  for (let y = head.y; y < above.y; y++) {
    const cell = new Vec3(head.x, y, head.z);
    const lv = waterLevel(bot.blockAt(cell));
    if (lv === undefined || lv === 0) return undefined;
    if (sides.some((f) => isWater(bot.blockAt(cell.plus(f))))) return undefined;
  }
  if (waterLevel(bot.blockAt(above)) === undefined) return undefined;
  const against = [new Vec3(0, 1, 0), ...sides].some((f) => isSolidBlock(bot.blockAt(above.plus(f))));
  return against ? above : undefined;
}

/**
 * Water running into the bot's head cell from beside it, through one or two cells: those cells to
 * put blocks in, which cut it off (the head's water, fed by nothing then, runs dry in a moment), as a
 * player blocks the gap they opened. The head is running water (not a source, and not falling: that
 * is plugOverHead's), with no water over it; a cell beside it whose water runs into it (a source,
 * falling water or a lower level) is a feeder, and one with a higher level is fed by the head and
 * dries with it; one at the head's own level means a wide flow, such as a river, where a block or two
 * leaves the head wet, so none of those. Water plants and waterlogged blocks beside the head can
 * not be plugged, so none of those. Each feeder is clear of the bot's body with something solid by
 * it to put the block against.
 * Recording 90's bot filled its bucket from a pool by its branch mine at y 18 and was left in a
 * one-block pocket, the pool running in over its head through a one-wide gap (head level 2, the gap
 * level 1), rock over its head and the way out east one block high: leave-water and surface ran 14
 * times in 8 minutes, 30 s each, never out, its air going down to 13 and back while it bobbed, until
 * a call for arrows, after gravel, walked it out onto the pool's bank.
 */
export function plugBeside(bot: Bot): Vec3[] | undefined {
  const pos = bot.entity?.position;
  if (!pos) return undefined;
  const head = pos.offset(0, 1.62, 0).floored();
  const lv = waterLevel(bot.blockAt(head));
  if (lv === undefined || lv === 0 || lv >= 8) return undefined;
  if (isWater(bot.blockAt(head.offset(0, 1, 0)))) return undefined;
  const sides = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
  const feeders: Vec3[] = [];
  for (const f of sides) {
    const cell = head.plus(f);
    const b = bot.blockAt(cell);
    if (!isWater(b)) continue;
    const n = waterLevel(b);
    if (n === undefined) return undefined;
    if (n === 0 || n >= 8 || n < lv) feeders.push(cell);
    // Water at the head's own level beside it: a wide flow (a river), not a gap; the head stays wet.
    else if (n === lv) return undefined;
  }
  if (feeders.length === 0 || feeders.length > 2) return undefined;
  const w = 0.3;
  for (const cell of feeders) {
    const inBody = cell.x < pos.x + w && cell.x + 1 > pos.x - w && cell.z < pos.z + w && cell.z + 1 > pos.z - w && cell.y < pos.y + 1.8 && cell.y + 1 > pos.y;
    if (inBody) return undefined;
    const by = [new Vec3(0, 1, 0), new Vec3(0, -1, 0), ...sides].some((f) => isSolidBlock(bot.blockAt(cell.plus(f))));
    if (!by) return undefined;
  }
  return feeders;
}

/**
 * A creeper over the one-wide shaft the bot stands in: the cell over its head to shut, as a player
 * digging straight down shuts the hole over them when one comes. The shaft: solid all round the bot
 * at its feet and head, the cell over its head open (air, not water or lava) with something solid
 * beside it to put the block against. The creeper: within 10 blocks, no lower than that cell, within
 * 6 blocks across of the shaft, and not in the shaft's column low enough to keep the block out (then
 * undefined: too late to shut it). Shut in, the bot is out of its sight, and a creeper that cannot
 * see the one it is after does not go off. Side run 18's bot dug straight down from a cave with a
 * creeper after it; 5 blocks down, the fight reflex took the creeper on, 5 blocks off, and it went off
 * after 3 hits: 20 health to 2.
 */
export function shaftLid(bot: Bot): { lid: Vec3; creeper: Entity; dist: number } | undefined {
  const pos = bot.entity?.position;
  if (!pos || !bot.entity.onGround) return undefined;
  const feet = pos.floored();
  const sides = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
  for (const d of sides) for (const dy of [0, 1]) if (!seals(bot.blockAt(feet.plus(d).offset(0, dy, 0)))) return undefined;
  const lid = feet.offset(0, 2, 0);
  const b = bot.blockAt(lid);
  if (!b || b.boundingBox !== 'empty' || isWater(b) || isLava(b)) return undefined;
  if (!sides.some((d) => isSolidBlock(bot.blockAt(lid.plus(d))))) return undefined;
  let best: { lid: Vec3; creeper: Entity; dist: number } | undefined;
  for (const e of Object.values(bot.entities)) {
    if (e.name !== 'creeper' || !e.position || isDying(e)) continue;
    const dist = e.position.distanceTo(pos);
    if (dist > 10 || e.position.y < lid.y) continue;
    const across = Math.hypot(e.position.x - (lid.x + 0.5), e.position.z - (lid.z + 0.5));
    if (across > 6) continue;
    // In the column already, its feet below the top of that cell (0.6 wide: within 0.8 of the middle).
    if (across < 0.8 && e.position.y < lid.y + 1) return undefined;
    if (!best || dist < best.dist) best = { lid, creeper: e, dist };
  }
  return best;
}

/** The bot's cell shut in all round (feet and head on four sides, and over the head): nothing on foot gets in, nor sees it. */
export function shutIn(bot: Bot): boolean {
  const pos = bot.entity?.position;
  if (!pos) return false;
  const feet = pos.floored();
  const sides = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
  if (!seals(bot.blockAt(feet.offset(0, 2, 0)))) return false;
  return sides.every((d) => seals(bot.blockAt(feet.plus(d))) && seals(bot.blockAt(feet.plus(d).offset(0, 1, 0))));
}

/** Put a block over the bot's head in its shaft (see shaftLid). */
export async function shutShaft(c: ReflexCtx, lid: Vec3, why: string): Promise<string> {
  const { bot, mcData } = c;
  const item = coverItem(bot, mcData);
  if (!item) return `A creeper ${why}, and nothing to shut the shaft with.`;
  for (let t = 0; t < 3 && !seals(bot.blockAt(lid)); t++) {
    await placeAt(skillCtx(c, 2500), item, lid).catch((err) => {
      if (err instanceof ReflexAborted) throw err;
      log.debug(`shaft-lid: putting ${item} at ${at(lid)} failed: ${(err as Error).message}`);
    });
  }
  if (!seals(bot.blockAt(lid))) return `A creeper ${why}; could not put ${item} over the head at ${at(lid)} (${bot.blockAt(lid)?.name ?? '?'}).`;
  noteOwnWall(bot, lid);
  return `A creeper ${why}: shut the shaft over the head with ${item} at ${at(lid)}, out of its sight (${hp(bot)}).`;
}

/**
 * Banks leave-water went for lately without getting out (key: the bank's cell; value: when): tried
 * last for 3 minutes. A bank can look fine and be out of reach all the same (rock over the water by
 * it), and each run went for the nearest again: the sea-cliff spot's bot pushed and dug at a bank
 * beside an overhang five runs running, 30 s each, and never tried the two other banks it had found
 * (5 and 7 blocks off); recording 90's bot did the same at a bank behind a one-high gap. A run the
 * reflex stops for its time (as those were) counts too: the bank is marked when the try begins.
 */
const triedBanks = new Map<string, number>();
const TRIED_BANK_MS = 3 * 60_000;
const bankKey = (p: Vec3) => `${p.x},${p.y},${p.z}`;

/** Near banks first, with those tried lately (see triedBanks) put after the rest. */
export function freshBanksFirst(spots: Vec3[], now = Date.now()): Vec3[] {
  for (const [k, t] of triedBanks) if (now - t > TRIED_BANK_MS) triedBanks.delete(k);
  const tried = (p: Vec3) => triedBanks.has(bankKey(p));
  return [...spots.filter((p) => !tried(p)), ...spots.filter(tried)];
}

/** For tests: mark a bank as tried at `when`, or forget all. */
export function noteTriedBank(p: Vec3 | undefined, when = Date.now()): void {
  if (!p) triedBanks.clear();
  else triedBanks.set(bankKey(p), when);
}

/** Swim up for air, then out of the water to the nearest dry ground. */
export async function leaveWater(c: ReflexCtx, why: string): Promise<string> {
  const { bot, mcData } = c;
  const start = bot.entity.position.clone();
  // 0. Water pouring down onto the bot: plug it over its head, and the water round it runs dry.
  const plug = plugOverHead(bot);
  const plugItem = plug && coverItem(bot, mcData);
  if (plug && plugItem) {
    await placeAt(skillCtx(c, 2500), plugItem, plug).catch((err) => {
      if (err instanceof ReflexAborted) throw err;
      log.debug(`leave-water: could not put ${plugItem} over the head at ${at(plug)}: ${(err as Error).message}`);
    });
    const end = Date.now() + 2500;
    while (Date.now() < end && headInWater(bot)) await sleep(100, c.signal);
    if (!headInWater(bot)) return `Put ${plugItem} over its head at ${at(plug)} to stop the water falling on it (${why}); the water ran dry, at ${at(bot.entity.position.floored())} (air ${readAir(bot)}/20, ${hp(bot)}).`;
    log.debug(`leave-water: plugged ${at(plug)}, head still in water at ${at(bot.entity.position.floored())}`);
  }
  // 0b. Water running in over the head from beside it: block the gap it runs in through.
  const gaps = !plug ? plugBeside(bot) : undefined;
  const gapItem = gaps && coverItem(bot, mcData);
  if (gaps && gapItem) {
    for (const g of gaps) {
      await placeAt(skillCtx(c, 2500), gapItem, g).catch((err) => {
        if (err instanceof ReflexAborted) throw err;
        log.debug(`leave-water: could not put ${gapItem} in the gap at ${at(g)}: ${(err as Error).message}`);
      });
    }
    const end = Date.now() + 2500;
    while (Date.now() < end && headInWater(bot)) await sleep(100, c.signal);
    const where = gaps.map(at).join(' and ');
    if (!headInWater(bot)) return `Put ${gapItem} in the gap at ${where} to stop the water running in over its head (${why}); the water ran dry, at ${at(bot.entity.position.floored())} (air ${readAir(bot)}/20, ${hp(bot)}).`;
    log.debug(`leave-water: blocked ${where}, head still in water at ${at(bot.entity.position.floored())}`);
  }
  // 1. Air first: straight up, unless rock or ice roofs the water over the bot (then 4 s of jumping
  // at the roof only spends the breath the way back needs).
  bot.setControlState('jump', true);
  let surfaced = false;
  try {
    const end = Date.now() + (roofedOver(bot) ? 0 : 4000);
    while (Date.now() < end && headInWater(bot)) await sleep(100, c.signal);
    surfaced = !headInWater(bot);
    if (!surfaced) {
      // Something above us (ice, a cave ceiling): swim the way through the water to the nearest air,
      // round the rock and under the ledges.
      const route = swimRoute(bot, 16);
      log.debug(`leave-water: way to air ${route ? `${route.length - 1} moves to ${route.at(-1)}` : 'none within 16'}, at ${bot.entity.position.floored()} (air ${bot.oxygenLevel ?? 20}/20)`);
      if (route) surfaced = await swimAlong(c, route, () => !headInWater(bot), Math.min(20_000, 3000 + route.length * 800));
    }
    if (!surfaced) {
      // No way found, or it did not get there: head for the nearest pocket of air.
      // A water surface to come up at, close or further off (a flooded cave): open air beyond a rock
      // wall only looks close, so that is the last resort.
      const pocket = findAirPocket(bot, 8, 4, true);
      // Else back the way it came, to where it last had air: that air is surely there, and a flooded
      // shaft or passage ahead may go on further than the breath lasts (one bot swam up a flooded
      // shaft for a tree 60 blocks off, found no air within 16 blocks, and drowned with 4 diamonds).
      // Only one it could have swum from in the time since (not from before a teleport or a portal).
      // Not one that has flooded since: side run 11's bot swam back down a shaft for the last breath
      // at its foot, which the water coming down it had filled.
      const kept = lastBreath(bot);
      const breath = kept && !isWater(bot.blockAt(kept.pos.offset(0, 1.62, 0))) ? kept : undefined;
      const since = breath ? (Date.now() - breath.at) / 1000 : Infinity;
      const gone = breath ? breath.pos.distanceTo(bot.entity.position) : Infinity;
      const back = !pocket && breath && since < 60 && gone < 32 && gone <= 3 + since * 6 ? breath.pos : undefined;
      const far = pocket || back ? undefined : findAirPocket(bot, 16, 12, true);
      log.debug(`leave-water: water surface nearby ${pocket ?? 'none'}, last breath ${back ?? 'none'}, further off ${far ?? 'none'}, at ${bot.entity.position.floored()}`);
      if (pocket) surfaced = await scramble(c, pocket, () => !headInWater(bot), 6000);
      else if (back) {
        await gotoGoal(skillCtx(c, 15_000), new goals.GoalNear(back.x, back.y, back.z, 1), 15_000, { stopIf: () => (headInWater(bot) ? undefined : 'in air'), forAir: true }).catch((err) =>
          log.debug(`leave-water: back to the last breath at ${back}: ${(err as Error).message}`),
        );
        if (headInWater(bot)) await scramble(c, back.floored(), () => !headInWater(bot), 3000);
        surfaced = !headInWater(bot);
      } else if (far) {
        // The pathfinder goes along the bottom under water: walk to below the pocket, then swim up
        // (round the walls; pushing straight at it snags on them).
        await gotoGoal(skillCtx(c, 12_000), new goals.GoalNearXZ(far.x + 0.5, far.z + 0.5, 1), 12_000, { stopIf: () => (headInWater(bot) ? undefined : 'in air'), forAir: true }).catch((err) =>
          log.debug(`leave-water: swim to ${far}: ${(err as Error).message}`),
        );
        if (headInWater(bot)) await scramble(c, far, () => !headInWater(bot), 3000);
        surfaced = !headInWater(bot);
      }
      const any = surfaced ? undefined : findAirPocket(bot, 8);
      if (any) surfaced = await scramble(c, any, () => !headInWater(bot), 5000);
    }
  } finally {
    bot.setControlState('jump', false);
  }
  // 2. Then to land. The pathfinder swims fine but won't climb out onto a bank: get close with it,
  //    then push into the bank while jumping. That depends on bobbing high enough, so try a few spots.
  const wet = () => Boolean((bot.entity as unknown as { isInWater?: boolean }).isInWater);
  // Not straight over the bot: a spot in its own column is the water surface it can't stand on.
  const own = (p: Vec3) => p.x === Math.floor(bot.entity.position.x) && p.z === Math.floor(bot.entity.position.z);
  // Banks up to 5 blocks over the bot's feet: it may have sunk to the bottom of a pool again by now.
  // First the ones it can climb onto from the water (the bank block at most one over the top of the
  // water), then the rest, near to far: a bank higher than that takes steps dug into it. Recording
  // 49's nearest banks stood on a lip of mud 3 blocks over the water, and it drowned under the lip
  // pushing in for them; the bank a block over the water was 7 blocks off. Up to 40 looked at, as a
  // ring of high banks close by would otherwise crowd the low one out of the list.
  let top = bot.entity.position.floored();
  while (isWater(bot.blockAt(top.offset(0, 1, 0)))) top = top.offset(0, 1, 0);
  const climbable = (p: Vec3) => p.y <= top.y + 2;
  const near = findSafeSpots(bot, 12, { dry: true, up: 5 }, 40)
    .filter((p) => !own(p))
    .filter((p, i, all) => all.findIndex((q) => q.distanceTo(p) < 2) === i);
  const spots = freshBanksFirst([...near.filter(climbable), ...near.filter((p) => !climbable(p))]).slice(0, 3);
  // Pushing in at a bank costs breath where the bank overhangs the water: back up for air before it
  // runs low, rather than at 0.
  const shortOfAir = () => headInWater(bot) && (bot.oxygenLevel ?? 20) <= 8;
  let landed = false;
  let dug = false;
  let problem = spots.length ? '' : ', no dry ground within 12 blocks';
  log.debug(`leave-water: banks ${spots.map((p) => at(p)).join(' ') || 'none'}, at ${bot.entity.position.floored()} (surfaced ${surfaced}, air ${bot.oxygenLevel ?? 20}/20)`);
  for (const spot of spots) {
    noteTriedBank(spot);
    try {
      // The way to the bank goes along the bottom: fill up on air at the surface first, as a player
      // treads water, or it runs out half way (a bot that had just come up for air went straight
      // back down for the bank and drowned at the bottom of a 2-deep shore).
      if (surfaced && wet()) await breathe(c);
      if (bot.entity.position.distanceTo(spot.offset(0.5, 0, 0.5)) > 4) {
        // (It has just breathed, and the bank is in sight: a swim along the bottom is fine here.)
        // With no air found on the way up, this swim is the way out: the walk's own guard (stop a
        // route that goes under water as the air runs low) would stop the escape itself. Recording
        // 26 drowned so, in a flooded pocket at y 34: "the route went under water", then nothing.
        // While the pathfinder thinks (no path yet, or none), keep the head up: one stood still for
        // 18 s with no path to a bank, sank 8 blocks to the bottom of the sea, and drowned. And with
        // air over it, the swim stops for breath before the bar runs out (then breathes and goes on).
        const stopTreading = treadWater(bot);
        const lowAir = () => (surfaced && headInWater(bot) && (bot.oxygenLevel ?? 20) <= 7 ? 'low on air' : undefined);
        await gotoGoal(skillCtx(c, 20_000), new goals.GoalNear(spot.x, spot.y, spot.z, 2), 20_000, { longSwim: true, forAir: !surfaced, stopIf: lowAir })
          .catch((err: unknown) => {
            if (c.signal.aborted) throw err;
          })
          .finally(stopTreading);
        if (surfaced && headInWater(bot)) await breathe(c);
        log.debug(`leave-water: swam for ${at(spot)}, now at ${bot.entity.position.floored()} (air ${bot.oxygenLevel ?? 20}/20)`);
      }
      landed = await scramble(c, spot, steadyOn(bot, spot), 5000, shortOfAir);
      if (!landed && shortOfAir()) await breathe(c);
      log.debug(`leave-water: scramble onto ${at(spot)}: ${landed ? 'out' : `not out, at ${bot.entity.position.floored()}`} (air ${bot.oxygenLevel ?? 20}/20)`);
      if (landed) {
        triedBanks.delete(bankKey(spot));
        break;
      }
      // The bank is too high to jump onto from the water (the pathfinder won't dig its way out of a
      // pool either): dig steps into it at the water line and climb them, as a player does.
      if (wet() && !dug && (bot.oxygenLevel ?? 20) > 8) {
        dug = true;
        landed = await digStepsOut(c, spot);
        log.debug(`leave-water: steps dug towards ${at(spot)}: ${landed ? 'out' : `not out, at ${bot.entity.position.floored()}`}`);
        if (landed) {
          triedBanks.delete(bankKey(spot));
          problem = '';
          break;
        }
      }
      problem = `, could not climb out at ${at(spot)}`;
    } catch (err) {
      if (err instanceof ReflexAborted || c.signal.aborted) throw err;
      landed = !wet();
      problem = `, could not reach dry ground at ${at(spot)}: ${(err as Error).message}`;
      if (landed) break;
    }
  }
  // No bank within 5 blocks over its feet: up a hole in the roof of a flooded cave, its walls rock all
  // round. Recording 57 dug down to water it sensed, dropped into a cave full of it with its head in
  // its own shaft, 5 blocks under the tunnel at the top, and came up for air 217 times in 25 minutes,
  // "no dry ground within 12 blocks" each time, between dives for iron under the cave. A player climbs
  // out of it, towards the dry ground further up (see digStepsOut and pillarOutOfWater). On a copy of
  // that spot it is out in 6 s and dry from then on.
  if (!landed && !dug && surfaced && wet() && !spots.length) {
    const high = findSafeSpots(bot, 12, { dry: true, up: 10 }, 40).find((p) => !own(p));
    if (high) {
      try {
        await breathe(c);
        dug = true;
        landed = await digStepsOut(c, high);
        log.debug(`leave-water: steps dug towards ${at(high)}, higher up: ${landed ? 'out' : `not out, at ${bot.entity.position.floored()}`}`);
        problem = landed ? '' : `, could not dig steps up towards the dry ground at ${at(high)}`;
      } catch (err) {
        if (err instanceof ReflexAborted || c.signal.aborted) throw err;
        landed = !wet();
        problem = `, could not dig steps up towards ${at(high)}: ${(err as Error).message}`;
      }
    }
  }
  // Still in the water: a full breath before the work goes on, as a player treads water till the bar
  // is full. Recording 57 went back to its work on 5 or 6 of 20 air (213 times of 217), and the next
  // dive was cut short a few seconds in.
  if (!landed && surfaced && wet() && !c.signal.aborted) await breathe(c);
  const where = landed
    ? `${dug ? 'climbed out of the water' : 'swam'} to dry ground at ${at(bot.entity.position)}`
    : surfaced
      ? `got back to the surface${problem}`
      : 'could not find air';
  return `${why} near ${at(start)}: ${where} (${hp(bot)}, air ${bot.oxygenLevel ?? 20}/20).`;
}

/**
 * A block in the water at `p`, against the underside of the rock over it (a cave's ceiling, a lip of
 * rock over a pool): a first step where there is no bank. That face is in sight only from under it,
 * so the bot swims down until its eyes are below the ceiling, puts the block, and swims back up.
 */
async function blockUnderCeiling(c: ReflexCtx, p: Vec3): Promise<boolean> {
  const { bot } = c;
  const ceiling = bot.blockAt(p.offset(0, 1, 0));
  const item = buildBlock(bot, true);
  if (!ceiling || !isSolidBlock(ceiling) || !item) return false;
  if (isSolidBlock(bot.blockAt(p))) return true;
  await guard(bot.equip(item, 'hand'), c.signal);
  const under = () => bot.entity.position.y + 1.62 < p.y + 0.9;
  let why = '';
  try {
    bot.setControlState('jump', false);
    bot.setControlState('sneak', true);
    const until = Date.now() + 4000;
    while (Date.now() < until && !under()) await sleep(50, c.signal);
    bot.setControlState('sneak', false);
    if (!under()) why = 'did not get below the ceiling';
    else {
      await guard(bot.lookAt(p.offset(0.5, 1, 0.5), true), c.signal);
      await guard(bot.placeBlock(ceiling, new Vec3(0, -1, 0)), c.signal).catch((err: Error) => {
        if (c.signal.aborted) throw err;
        why = err.message;
      });
    }
  } finally {
    bot.setControlState('sneak', false);
    bot.setControlState('jump', true);
  }
  const placed = isSolidBlock(bot.blockAt(p));
  log.debug(`leave-water: a step under the ceiling at ${at(p)}: ${placed ? `put down (${item.name})` : `not put down (${why || 'nothing there after'})`}`);
  return placed;
}

/**
 * Dry ground to step onto beside `from` (the cell the bot stands in), at its level or one up, not
 * the way `back`: out of the water onto ground it can walk on.
 */
function dryStepBeside(bot: Bot, from: Vec3, feet: number, back?: Vec3): Vec3 | undefined {
  const open = (q: Vec3) => isPassable(bot.blockAt(q)) && !isWater(bot.blockAt(q));
  for (const up of [0, 1]) {
    for (const d of [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)]) {
      if (back && d.x === back.x && d.z === back.z) continue;
      const cell = new Vec3(from.x + d.x, feet + up, from.z + d.z);
      if (!open(cell) || !open(cell.offset(0, 1, 0)) || !isSolidBlock(bot.blockAt(cell.offset(0, -1, 0)))) continue;
      if (up && !open(new Vec3(from.x, feet + 2, from.z))) continue;
      if (lavaAround(bot, cell)) continue;
      return cell;
    }
  }
  return undefined;
}

/**
 * Up out of the water in a hole with rock all round, as a player gets out of one: a block in the
 * water beside them under the rock (blockUnderCeiling), a jump, a block under the feet against its
 * side, and then up a block at a time (pillarStep) until there is dry ground beside to step onto.
 * `step` is the water cell under the ceiling beside the bot, `top` the level of the water's top.
 * True once out.
 */
async function pillarOutOfWater(c: ReflexCtx, step: Vec3, top: number): Promise<boolean> {
  const { bot } = c;
  const wet = () => Boolean((bot.entity as unknown as { isInWater?: boolean }).isInWater);
  if (!(await blockUnderCeiling(c, step))) return false;
  const p0 = bot.entity.position.floored();
  const cell = new Vec3(p0.x, top, p0.z);
  const ref = bot.blockAt(step);
  const item = buildBlock(bot, true);
  if (!ref || !item) return false;
  await guard(bot.equip(item, 'hand'), c.signal);
  // At the top of a jump out of the water, the feet clear the top water block: the block goes in
  // there, against the side of the step.
  let placed = false;
  for (let tries = 0; tries < 4 && !placed; tries++) {
    try {
      bot.setControlState('jump', true);
      const until = Date.now() + 3000;
      while (Date.now() < until && bot.entity.position.y < top + 1.05) await sleep(25, c.signal);
      if (bot.entity.position.y >= top + 1.05) {
        await guard(placeSnapped(bot as never, ref, cell.minus(step)), c.signal).catch((err: Error) => {
          if (c.signal.aborted) throw err;
          log.debug(`leave-water: the block under the feet at ${at(cell)} did not go in: ${err.message}`);
        });
      }
    } finally {
      bot.setControlState('jump', false);
    }
    placed = isSolidBlock(bot.blockAt(cell));
    if (!placed && headInWater(bot) && (bot.oxygenLevel ?? 20) <= 10) await breathe(c);
  }
  log.debug(`leave-water: block under the feet at ${at(cell)} after a jump: ${placed ? 'in' : 'not in'}`);
  if (!placed) return false;
  for (let t = 0; t < 30 && !(bot.entity.onGround && !wet()); t++) await sleep(50, c.signal);
  // Up a block at a time until there is dry ground beside to step off onto.
  for (let i = 0; i < 8; i++) {
    if (c.signal.aborted) throw new ReflexAborted(String(c.signal.reason));
    const feet = bot.entity.position.floored();
    const side = wet() ? undefined : dryStepBeside(bot, feet, feet.y);
    if (side) {
      const out = await scramble(c, side, steadyOn(bot, side), 3000);
      log.debug(`leave-water: pillared up to y ${feet.y}, stepped off onto ${at(side)}: ${out ? 'out' : 'not out'}`);
      if (out) return true;
    }
    const r = await pillarStep(skillCtx(c, 6000), feet, { open: true });
    if (r !== 'up') {
      log.debug(`leave-water: pillar step at ${at(feet)}: ${r}`);
      return !wet() && bot.entity.onGround && i > 0;
    }
  }
  return !wet() && bot.entity.onGround;
}

/**
 * Out of a pool whose banks stand too high to jump onto: dig a step into the bank at the water line,
 * climb onto it, and so on up (up to five steps), towards `toward`. True once on dry ground.
 */
async function digStepsOut(c: ReflexCtx, toward: Vec3): Promise<boolean> {
  const { bot } = c;
  const wet = () => Boolean((bot.entity as unknown as { isInWater?: boolean }).isInWater);
  const pos = bot.entity.position;
  const dx = toward.x + 0.5 - pos.x;
  const dz = toward.z + 0.5 - pos.z;
  const dir = Math.abs(dx) >= Math.abs(dz) ? new Vec3(Math.sign(dx), 0, 0) : new Vec3(0, 0, Math.sign(dz));
  if (!dir.x && !dir.z) return false;
  // The water line: the top water block in the bot's column, and the bank across it that way.
  let cur = pos.floored();
  while (isWater(bot.blockAt(cur.offset(0, 1, 0)))) cur = cur.offset(0, 1, 0);
  const top = cur.y;
  let wall = cur.plus(dir);
  // The water going on under a rock ceiling (the head up a hole in the roof of a flooded cave, a lip
  // of rock over a pool): no surface to swim along there, and no bank at the water line. The first
  // step goes in the water under the ceiling: a block put there, against the ceiling's underside,
  // and the rock over it dug out.
  let roofed = false;
  for (let i = 0; i < 6 && isWater(bot.blockAt(wall)); i++) {
    if (isSolidBlock(bot.blockAt(wall.offset(0, 1, 0)))) {
      roofed = true;
      break;
    }
    cur = wall;
    wall = wall.plus(dir);
  }
  if (!roofed && !isSolidBlock(bot.blockAt(wall))) return false;
  if (roofed && !bot.inventory.items().some((i) => FILLER_BLOCKS.test(i.name))) return false;
  // The breath: recording 37 came up for air (16 of 20), could not climb onto a bank 3 blocks over
  // its feet, and dug at it from the bottom of the water, where each block takes five times as long,
  // until it drowned. So it treads water while it digs (head out, breathing), and if the air runs
  // low all the same, it stops digging, comes up for it and goes on.
  const lowAir = () => headInWater(bot) && (bot.oxygenLevel ?? 20) <= 9;
  const digIf = async (p: Vec3) => {
    for (let tries = 0; tries < 3; tries++) {
      const b = bot.blockAt(p);
      if (!b || b.boundingBox !== 'block') return;
      if (lavaAround(bot, p)) throw new Error('lava behind the bank');
      if (lowAir()) await breathe(c);
      await guard(bot.tool.equipForBlock(b, {}), c.signal).catch(() => {});
      const tread = wet();
      if (tread) bot.setControlState('jump', true);
      let short = '';
      const limit = Date.now() + bot.digTime(b) * 1.5 + 3000;
      const watch = setInterval(() => {
        short = lowAir() ? 'air' : Date.now() > limit ? 'time' : '';
        if (short) bot.stopDigging();
      }, 100);
      try {
        await guard(bot.dig(b, true), c.signal);
        return;
      } catch (err) {
        if (!short) throw err;
        log.debug(`leave-water: digging ${b.name} at ${at(p)} stopped (${short === 'air' ? `air ${bot.oxygenLevel ?? 20}/20` : 'too slow'})`);
        if (short === 'time') throw new Error(`digging ${b.name} took too long`);
        await breathe(c);
      } finally {
        clearInterval(watch);
        if (tread) bot.setControlState('jump', false);
      }
    }
    throw new Error('kept running out of air digging into the bank');
  };
  const climbTo = async (to: Vec3, ms: number): Promise<boolean> => {
    const end = Date.now() + ms;
    try {
      while (Date.now() < end) {
        const f = bot.entity.position;
        if (Math.floor(f.x) === to.x && Math.floor(f.z) === to.z && f.y >= to.y - 0.2 && !wet()) return true;
        await bot.lookAt(to.offset(0.5, 1.2, 0.5), true);
        bot.setControlState('forward', true);
        bot.setControlState('jump', true);
        bot.setControlState('sprint', false);
        await sleep(100, c.signal);
      }
      return false;
    } finally {
      bot.clearControlStates();
    }
  };
  try {
    // Over to the bank, along the surface (from the bot's own column there is nothing to swim to).
    const p0 = bot.entity.position.floored();
    if (cur.x !== p0.x || cur.z !== p0.z) await climbTo(new Vec3(cur.x, top, cur.z), 3000).catch(() => false);
    // The ceiling right beside the bot: up its own column, a block at a time (see pillarOutOfWater).
    // Rock dug from the water comes away slowly (5 times as slow off the ground, and slower again
    // with the eyes under water), and two blocks of it for the first step took longer than the 30 s
    // the reflex has.
    else if (roofed) return await pillarOutOfWater(c, wall, top);
    if (roofed && !(await blockUnderCeiling(c, wall))) return false;
    // Feet on the bank at the water line: the bank's top block there is the first step.
    let feet = top + 1;
    let next = wall;
    for (let step = 0; step < 6; step++) {
      if (c.signal.aborted) throw new ReflexAborted(String(c.signal.reason));
      const floor = bot.blockAt(new Vec3(next.x, feet - 1, next.z));
      if (!isSolidBlock(floor)) return !wet() && bot.entity.onGround; // a drop or more water ahead
      await digIf(new Vec3(next.x, feet, next.z));
      await digIf(new Vec3(next.x, feet + 1, next.z));
      // Head room for the jump up from where the bot stands.
      const here = bot.entity.position.floored();
      await digIf(new Vec3(here.x, Math.max(here.y, feet - 1) + 2, here.z));
      if (!(await climbTo(new Vec3(next.x, feet, next.z), 3000))) return !wet() && bot.entity.onGround;
      // On dry ground with open ground ahead at this level: out.
      const ahead = next.plus(dir);
      if (!wet() && !isSolidBlock(bot.blockAt(new Vec3(ahead.x, feet, ahead.z))) && isPassable(bot.blockAt(new Vec3(ahead.x, feet + 1, ahead.z)))) return true;
      // Or a way off the stair to one side (a tunnel the steps have come up beside): onto it.
      const side = wet() ? undefined : dryStepBeside(bot, next, feet, dir.scaled(-1));
      if (side && (await climbTo(side, 3000))) return true;
      next = ahead;
      feet += 1;
    }
    return !wet() && bot.entity.onGround;
  } catch (err) {
    if (err instanceof ReflexAborted || c.signal.aborted) throw err;
    log.debug(`leave-water: dig steps out: ${(err as Error).message}`);
    return !wet() && bot.entity.onGround;
  }
}

/** Tread water at the surface (jump held) until the air is full again, up to `ms`. */
/**
 * Hold jump (swim up) while in water and the pathfinder has no path to follow, as a player treads
 * water; let go once it moves the bot itself. Returns the function that stops it.
 */
export function treadWater(bot: Bot): () => void {
  const pf = (bot as unknown as { pathfinder?: { isMoving(): boolean } }).pathfinder;
  let held = false;
  const timer = setInterval(() => {
    const wet = Boolean((bot.entity as unknown as { isInWater?: boolean }).isInWater);
    const idle = !(pf?.isMoving() ?? false);
    if (wet && idle) {
      bot.setControlState('jump', true);
      held = true;
    } else if (held) {
      held = false;
      if (idle) bot.setControlState('jump', false);
    }
  }, 100);
  return () => {
    clearInterval(timer);
    if (held && !(pf?.isMoving() ?? false)) bot.setControlState('jump', false);
  };
}

async function breathe(c: ReflexCtx, ms = 6000): Promise<void> {
  const { bot } = c;
  const end = Date.now() + ms;
  // Under a ledge (a lip of mud over the water, a cave roof), straight up is into the roof: swim the
  // way to the nearest air first. Recording 49's breaths were jumps into the mud over its head, with
  // open water a block away, and it drowned.
  if (headInWater(bot) && roofedOver(bot)) {
    const route = swimRoute(bot, 8);
    if (route) await swimAlong(c, route, () => !headInWater(bot), Math.min(ms, 3000 + route.length * 800));
  }
  bot.setControlState('jump', true);
  try {
    while (Date.now() < end && (headInWater(bot) || (bot.oxygenLevel ?? 20) < 19)) await sleep(100, c.signal);
  } finally {
    bot.setControlState('jump', false);
  }
}

/**
 * The nearest cell (within `radius` across and `up` above) with air over it, to swim to for breath.
 * `surfaceOnly`: only a water surface (water with air above it), so not air beyond a rock ceiling
 * or a cave wall that only looks close.
 */
export function findAirPocket(bot: Bot, radius: number, up = 4, surfaceOnly = false): Vec3 | undefined {
  const base = bot.entity.position.floored();
  let best: { p: Vec3; d: number } | undefined;
  for (let dy = -1; dy <= up; dy++)
    for (let dx = -radius; dx <= radius; dx++)
      for (let dz = -radius; dz <= radius; dz++) {
        const p = base.offset(dx, dy, dz);
        const d = Math.abs(dx) + Math.abs(dz) + Math.abs(dy);
        if (best && d >= best.d) continue;
        const b = bot.blockAt(p);
        const above = bot.blockAt(p.offset(0, 1, 0));
        if ((isWater(b) || (!surfaceOnly && isPassable(b))) && isPassable(above) && !isWater(above)) best = { p, d };
      }
  return best?.p;
}

// ---------------------------------------------------------------- mobs

// ---------------------------------------------------------------- creepers

/** A creeper's fuse (counting down to its blast: hissing, or lit with flint and steel) and charge. */
export function creeperState(bot: Bot, e: Entity): { swelling: boolean; charged: boolean } {
  const keys = (bot.registry?.entitiesByName?.creeper as { metadataKeys?: string[] } | undefined)?.metadataKeys;
  const meta = (e.metadata ?? []) as unknown[];
  const at = (k: string, fallback: number) => {
    const i = keys?.indexOf(k) ?? -1;
    return meta[i >= 0 ? i : fallback];
  };
  return { swelling: Number(at('swell_dir', 16)) === 1 || at('is_ignited', 18) === true, charged: at('is_powered', 17) === true };
}

/** Pieces of armour of iron or better that the bot wears. */
export function goodArmour(bot: Bot): number {
  let n = 0;
  for (const slot of [5, 6, 7, 8]) if (/^(iron|diamond|netherite)_/.test(bot.inventory.slots[slot]?.name ?? '')) n++;
  return n;
}

/**
 * Take this creeper on, as a geared player does, rather than run? Only one creeper and nothing else
 * after the bot; a sword, iron or better on three slots (or a shield, which takes the whole blast when
 * raised towards it), health 16 or more; not a charged one, nor one already hissing close by; not by
 * lava or a drop (the duel walks backwards). Running from each one cost a bot in full iron a minute of
 * a cave in six runs back and forth, and recording 45's bot, in an iron chestplate with a shield and
 * an iron sword at full health, ran from one 21 blocks, then 30, then 24 through a cave, into a spider,
 * a zombie and two skeletons, and was dead 51 s after the first run.
 */
export function canDuelCreeper(bot: Bot, t: Threat, engaged: Threat[], health: number, ongoing = false, stalked = false): boolean {
  if (t.name !== 'creeper' || engaged.some((o) => o.entity !== t.entity)) return false;
  // Without the armour only one that has followed the bot through three runs, and from full health:
  // on Easy a blast a block off takes about 17.5, and the duel keeps it further off than that.
  const armoured = goodArmour(bot) >= 3 || bot.inventory.slots[45]?.name === 'shield';
  if (!armoured && !stalked) return false;
  if (health < (ongoing ? 12 : armoured ? 16 : 18)) return false;
  if (!bot.inventory.items().some((i) => /^(stone|iron|diamond|netherite)_sword$/.test(i.name))) return false;
  const st = creeperState(bot, t.entity);
  if (st.charged || (!ongoing && st.swelling && t.dist < 4)) return false;
  return ongoing || !riskyFooting(bot);
}

/** Two steps along (vx, vz) from the bot: open at feet and head, with ground under and no lava. */
function clearAlong(bot: Bot, vx: number, vz: number): boolean {
  const me = bot.entity.position;
  const len = Math.hypot(vx, vz) || 1;
  for (const step of [0.8, 1.6]) {
    const p = new Vec3(me.x + (vx / len) * step, me.y, me.z + (vz / len) * step).floored();
    if (!isPassable(bot.blockAt(p)) || !isPassable(bot.blockAt(p.offset(0, 1, 0)))) return false;
    const floor = [1, 2].some((d) => isStandable(bot.blockAt(p.offset(0, -d, 0))));
    if (!floor || isLava(bot.blockAt(p.offset(0, -1, 0)))) return false;
  }
  return true;
}

/**
 * A lone creeper coming at a bot with a sword, and no way out but past it: no step back, at an angle
 * or to either side (the end of a mine tunnel, the corner of a pit). The duel then stands and
 * knocks it back with each swing, whatever the armour or health: a run there only digs at the wall
 * or goes past it, and recording 45's bot, mining with a stone sword after its death, ran from a
 * creeper 11 times in 2 minutes and the last run ended in its blast 1.7 blocks off (20 to 7). Not a
 * charged one.
 */
export function shutInWithCreeper(bot: Bot, t: Threat, engaged: Threat[]): boolean {
  if (t.name !== 'creeper' || t.dist > 7 || engaged.some((o) => o.entity !== t.entity)) return false;
  if (!bot.inventory.items().some((i) => /_(sword|axe)$/.test(i.name))) return false;
  if (creeperState(bot, t.entity).charged || stepAway(bot, t.entity.position)) return false;
  const me = bot.entity.position;
  const len = Math.hypot(me.x - t.entity.position.x, me.z - t.entity.position.z) || 1;
  const ax = (me.x - t.entity.position.x) / len;
  const az = (me.z - t.entity.position.z) / len;
  return !clearAlong(bot, -az, ax) && !clearAlong(bot, az, -ax);
}

/** Control states for a step away from a threat while looking at it. */
export type StepAway = { back: boolean; left: boolean; right: boolean };

/**
 * Which way to step away from a creeper while facing it: straight back, or back and to one side
 * where a wall or a drop is straight behind (a player backs off at an angle along a tunnel bend or
 * round a tree), as long as two steps that way are clear and have ground. Undefined where every
 * way back is shut (the end of a dead-end tunnel, a corner of a pit).
 */
export function stepAway(bot: Bot, threat: Vec3): StepAway | undefined {
  const me = bot.entity.position;
  const len = Math.hypot(me.x - threat.x, me.z - threat.z) || 1;
  const ax = (me.x - threat.x) / len;
  const az = (me.z - threat.z) / len;
  // Facing the threat (-ax, -az): its left is (-az, ax), its right (az, -ax) (x east, z south;
  // prismarine-physics strafes 'right' to the right of the look).
  const ways: [StepAway, number, number][] = [
    [{ back: true, left: false, right: false }, ax, az],
    [{ back: true, left: true, right: false }, ax - az, az + ax],
    [{ back: true, left: false, right: true }, ax + az, az - ax],
  ];
  return ways.find(([, vx, vz]) => clearAlong(bot, vx, vz))?.[0];
}

/** Drops worth stepping over for after a kill: string for the bow, feathers for arrows, arrows, pearls, rods. */
export const LOOT = new Set(['string', 'feather', 'arrow', 'ender_pearl', 'blaze_rod']);

/**
 * After a fight with kills: the drops worth having (LOOT) lying where the mobs died, within 8 blocks
 * and 3 up or down, picked up as a player steps over for them, while it stays safe to (health 12 or
 * more, not alight, nothing that hits within 10 blocks, no blaze or ghast within 24) and not over
 * lava or a drop. Nothing went back for drops before: one recorded run killed four spiders at the
 * bow stage and still had 2 string when it ended, and in the spider-loot check the code before left
 * 2 of 4 string lying in 1 of 4 runs. Says what it picked up, or nothing.
 */
export async function lootAfterFight(c: ReflexCtx, dead: Entity[], threats: () => Threat[]): Promise<string> {
  const { bot } = c;
  // The fight's own targets are left out: one just killed is still listed through its death animation.
  const ids = new Set(dead.map((e) => e.id));
  const safe = () =>
    bot.health >= 12 &&
    !isOnFire(bot) &&
    threats().every((t) => ids.has(t.entity.id) || t.kind === 'avoid' || (t.dist > 10 && !(isFlyer(t.entity) && t.dist < 24)));
  if (!dead.length || !safe()) {
    if (dead.length) log.debug(`lootAfterFight: not safe to (health ${bot.health.toFixed(1)}, ${threats().filter((t) => !ids.has(t.entity.id)).length} other threat(s))`);
    return '';
  }
  // The drops fall to the ground first. A mob just killed stays in bot.entities through its death
  // animation (about a second), so it counts as dead once it is gone or no longer valid.
  await sleep(700, c.signal);
  const gone = (e: Entity) => !bot.entities[e.id] || (e as unknown as { isValid?: boolean }).isValid === false;
  for (let t = 0; t < 8 && !dead.some(gone); t++) await sleep(100, c.signal);
  const spots = dead.filter(gone).map((e) => e.position.clone());
  if (!spots.length) {
    log.debug(`lootAfterFight: no death spot (${dead.length} target(s) still listed)`);
    return '';
  }
  const count = () => [...LOOT].reduce((n, name) => n + countItem(bot, name), 0);
  const before = new Map([...LOOT].map((n) => [n, countItem(bot, n)]));
  const tried = new Set<number>();
  // What a dropped item is. Its contents come in a packet of their own after the item appears, and
  // until then mineflayer's getDroppedItem() throws: undefined then, and looked at again shortly.
  const dropped = (e: Entity): string | null | undefined => {
    try {
      return (e as unknown as { getDroppedItem?: () => { name: string } | null }).getDroppedItem?.()?.name ?? null;
    } catch {
      return undefined;
    }
  };
  let waited = false;
  for (let i = 0; i < 4 && safe(); i++) {
    const here = bot.entity.position;
    let unread = 0;
    const drop = Object.values(bot.entities)
      .filter((e) => {
        if (e.name !== 'item' || tried.has(e.id)) return false;
        if (!spots.some((p) => Math.hypot(e.position.x - p.x, e.position.z - p.z) <= 3 && Math.abs(e.position.y - p.y) <= 3)) return false;
        if (e.position.distanceTo(here) > 8 || Math.abs(e.position.y - here.y) > 3) return false;
        const name = dropped(e);
        if (name === undefined) unread++;
        return Boolean(name && LOOT.has(name));
      })
      .sort((a, b) => a.position.distanceTo(here) - b.position.distanceTo(here))[0];
    if (!drop) {
      if (unread && !waited) {
        waited = true;
        i--;
        await sleep(500, c.signal);
        continue;
      }
      if (i === 0) log.debug(`lootAfterFight: nothing worth it lying by ${spots.length} death spot(s)${unread ? ` (${unread} item(s) not yet known)` : ''}`);
      break;
    }
    tried.add(drop.id);
    // What it rests on: firm ground within 3 below, not lava.
    let floor: Block | null = null;
    for (let dy = 0; dy <= 3 && !floor; dy++) {
      const b = bot.blockAt(drop.position.floored().offset(0, -dy, 0));
      if (b && (b.name === 'lava' || b.boundingBox === 'block')) floor = b;
    }
    if (!floor || floor.name === 'lava') continue;
    let why = '';
    await reflexWalk(c, new goals.GoalNear(drop.position.x, floor.position.y + 1, drop.position.z, 1), 5000).catch((e: Error) => (why = e.message));
    await sleep(250, c.signal);
    // Why a drop was left, for the log: recording 64's bot killed four spiders by night with the bow
    // still to make, and its log says no more of three of them than "nothing worth it".
    if (bot.entities[drop.id]) {
      log.debug(`lootAfterFight: ${dropped(drop) ?? 'a drop'} still lying ${drop.position.distanceTo(bot.entity.position).toFixed(1)} off after the walk to it${why ? ` (${why.slice(0, 120)})` : ''}`);
    }
  }
  if (count() === [...before.values()].reduce((a, b) => a + b, 0)) return '';
  const got = [...LOOT].map((n) => [n, countItem(bot, n) - (before.get(n) ?? 0)] as const).filter(([, d]) => d > 0);
  return ` Picked up ${got.map(([n, d]) => `${d} ${n}`).join(', ')} where it fell.`;
}

/**
 * Fight a creeper as a player does: hit it as it walks into reach (the knock-back puts it out of its
 * three-block trigger), and when it hisses anyway, walk backwards out of its blast (it stands still
 * while it hisses, and gives up at seven blocks) and wait for it to come again. Four sword hits.
 * With a shield and no room to back away, it raises the shield at the creeper and lets it go off.
 */
export async function duelCreeper(c: ReflexCtx, creeper: Entity): Promise<{ note: string; killed: number; lost: number; targets: Entity[] }> {
  const { bot } = c;
  const weapon = bestWeapon(bot);
  if (weapon && bot.heldItem?.name !== weapon.name) await guard(bot.equip(weapon, 'hand'), c.signal);
  if (bot.pvp?.target) bot.pvp.forceStop();
  bot.pathfinder?.setGoal(null);
  const start = bot.health;
  let died = false;
  const onDead = (e: Entity) => {
    if (e.id === creeper.id) died = true;
  };
  bot.on('entityDead', onDead);
  const alive = () => !died && Boolean(bot.entities[creeper.id]) && (creeper as unknown as { isValid?: boolean }).isValid !== false;
  let hits = 0;
  let lastSwing = 0;
  let outcome = 'time ran out';
  // The way it is stepping back (straight, or at an angle past a wall), if it is.
  let backing: StepAway | undefined;
  const steer = (w: StepAway | undefined) => {
    for (const k of ['back', 'left', 'right'] as const) bot.setControlState(k, Boolean(w?.[k]));
    backing = w;
  };
  // Shut in with nowhere to step back to and no shield: stand and knock it back with each swing
  // (a blast 4 or 5 blocks off takes a few health; a run past it in a dead end took 13).
  let standUntil = 0;
  let stood = 0;
  // No room to back out of its blast (a cave wall, a drop behind): a shield raised towards it takes
  // the whole blast, where walking backwards into the wall took most of it.
  const shield = new ShieldGuard(bot);
  const shielded = () => bot.inventory.slots[45]?.name === 'shield';
  let blocking = false;
  let blocked = 0;
  const block = () => {
    steer(undefined);
    shield.raise(creeper);
    if (!blocking) blocked++;
    blocking = true;
  };
  let moved = { at: Date.now(), pos: bot.entity.position.clone() };
  let lastNear = Date.now();
  // One that stops coming (held up by something, or it lost the bot) is walked up to and hit, as a
  // player does: recording 45's duel stood 15 s with a creeper 6 blocks off and never swung.
  let closest = Infinity;
  let closerAt = Date.now();
  let walking = false;
  let walks = 0;
  const walk = (on: boolean) => {
    if (on === walking) return;
    bot.setControlState('forward', on);
    walking = on;
    if (on) walks++;
    closerAt = Date.now();
  };
  const end = Date.now() + 15_000;
  try {
    while (Date.now() < end) {
      await sleep(50, c.signal);
      if (!alive()) {
        outcome = died ? 'killed' : 'gone';
        break;
      }
      if (bot.health < Math.min(12, start - 6)) {
        outcome = 'hurt';
        break;
      }
      const me = bot.entity.position;
      const d = creeper.position.distanceTo(me);
      if (d > 16) {
        outcome = 'out of sight';
        break;
      }
      const { swelling } = creeperState(bot, creeper);
      if (blocking) {
        // Behind the shield until the blast, or until it calms down (it gives up past 7 blocks).
        if (swelling && d < 9) {
          shield.raise(creeper);
          lastNear = Date.now();
          continue;
        }
        shield.lower();
        blocking = false;
      }
      await bot.lookAt(creeper.position.offset(0, 0.9, 0), true).catch(() => {});
      const standing = Date.now() < standUntil;
      let back = false;
      if (swelling && !standing) back = d < 7.5;
      else if (d <= 3.25) {
        // Shut in, it is hit even while it hisses: each knock-back puts the blast further off.
        if (Date.now() - lastSwing >= (standing ? 500 : 650)) {
          bot.attack(creeper);
          lastSwing = Date.now();
          hits++;
        } else back = !standing;
      }
      if (d < 6) lastNear = Date.now();
      if (swelling || d <= 3.25 || d < closest - 0.3) {
        if (!walking) closerAt = Date.now();
        closest = d;
      }
      const ahead = clearAlong(bot, creeper.position.x - me.x, creeper.position.z - me.z);
      walk(!swelling && !standing && d > 3.3 && d < 7 && bot.health >= 14 && ahead && (walking || Date.now() - closerAt > 2000));
      // It never comes and can't be walked up to (penned in, across a gap), or it has gone off: leave it.
      if (!walking && (Date.now() - lastNear > 6000 || Date.now() - closerAt > 6000)) {
        outcome = 'stood off';
        break;
      }
      const way = back ? stepAway(bot, creeper.position) : undefined;
      if (back && !way) {
        // Only the step back between swings: stand and swing again (at the end of a dead-end tunnel
        // the duel stopped as "cornered" here, and the run that followed took the blast).
        if (!swelling) back = false;
        else if (shielded()) {
          block();
          continue;
        } else {
          if (!standing) stood++;
          standUntil = Date.now() + 2000;
          back = false;
        }
      }
      const want = back ? way : undefined;
      if (JSON.stringify(want) !== JSON.stringify(backing)) {
        steer(want);
        moved = { at: Date.now(), pos: me.clone() };
      }
      if (backing) {
        if (me.distanceTo(moved.pos) > 0.3) moved = { at: Date.now(), pos: me.clone() };
        else if (Date.now() - moved.at > 500) {
          if (!swelling) steer(undefined);
          else if (shielded()) {
            block();
            continue;
          } else {
            steer(undefined);
            if (Date.now() >= standUntil) stood++;
            standUntil = Date.now() + 2000;
          }
        }
      }
    }
  } finally {
    steer(undefined);
    bot.setControlState('forward', false);
    shield.lower();
    bot.off('entityDead', onDead);
  }
  const lost = Math.max(0, Math.round(start - bot.health));
  const killed = outcome === 'killed' ? 1 : 0;
  const how = killed
    ? `Killed a creeper with ${hits} sword hits, knocking it back and stepping out of its blast${walks ? `, walking up to it ${walks === 1 ? 'once' : `${walks} times`} when it held back` : ''}`
    : outcome === 'gone'
      ? `A creeper went off ${blocking ? `against the raised shield (lost ${lost} health)` : lost ? `(lost ${lost} health${stood ? ', shut in with no way back, knocking it back' : ''})` : 'out of reach'} after ${hits} hits`
      : `Stopped fighting a creeper (${outcome}) after ${hits} hits${blocked ? `, the shield raised ${blocked} times` : ''}${stood ? `, shut in ${stood} times` : ''}`;
  return { note: `${how} (health ${Math.round(bot.health)}/20).`, killed, lost, targets: [creeper] };
}

/**
 * A mob that walks up and hits (a zombie, a husk, a spider), which a sword can stand against where
 * running gets nowhere (see flee). Not an enderman (it teleports), a warden, a blaze or a ghast.
 */
export function crowdWalker(t: Threat): boolean {
  return t.kind === 'melee' && !FIREBALLERS.has(t.name) && t.name !== 'enderman' && t.name !== 'warden';
}

/** Mobs that hit hard up close, fought shield up rather than by mineflayer-pvp's swing-and-chase. */
export const HARD_HITTERS = new Set(['wither_skeleton', 'piglin_brute', 'vindicator']);

/** How long a fight with an archer (see ARCHERS) may get nowhere before the bot gives it up (ms; 8 s for others). */
const ARCHER_STALL_MS = 5000;

export async function fight(
  c: ReflexCtx,
  first: Threat,
  threats: () => Threat[],
): Promise<{ note: string; killed: number; lost: number; targets: Entity[]; outOfReach?: Entity; stalled?: Entity; penned?: Entity[] }> {
  if (first.name === 'creeper') return duelCreeper(c, first.entity);
  const { bot } = c;
  const weapon = bestWeapon(bot);
  if (weapon && bot.heldItem?.name !== weapon.name) await guard(bot.equip(weapon, 'hand'), c.signal);
  // No sword or axe: fists. A pickaxe or shovel swings slower than it hurts (a wooden pickaxe does
  // 2 damage per 0.83 s, a fist 1 per 0.25 s) and wears out on every hit.
  else if (!weapon && bot.heldItem) await guard(bot.unequip('hand'), c.signal).catch(() => {});
  const shield = bot.inventory.items().find((i) => i.name === 'shield');
  if (shield && bot.inventory.slots[45]?.name !== 'shield') await guard(bot.equip(shield, 'off-hand'), c.signal).catch(() => {});
  const startHealth = bot.health;
  // A mob in its death animation is dead already: the senses leave it out, so the fight ends with
  // it still listed, and it has to count as killed.
  const alive = (e: Entity) => Boolean(bot.entities[e.id]) && (e as unknown as { isValid?: boolean }).isValid !== false && !isDying(e);
  let target = first.entity;
  const targeted = new Set<Entity>([target]);
  const hitsOn = new Map<number, number>();
  // On a bridge or beside lava one knock-back ends it all: step onto firm ground first and let the
  // mob come (melee mobs do).
  if (riskyFooting(bot)) {
    const spot = safeFooting(bot, 5);
    if (spot) await reflexWalk(c, new goals.GoalBlock(spot.x, spot.y, spot.z), 3000).catch(() => {});
  }
  const releaseMoves = holdChaseMoves(bot);
  if (!isFlyer(target)) void bot.pvp.attack(target).catch(() => {});
  const stopCrits = startCriticalHits(bot);
  const guardShield = new ShieldGuard(bot);
  const watch = new PvpWatch(bot);
  let outcome = '';
  // Hits either way count as progress, and closing in on the target; none for 8 s means it can't get
  // at the mob (across water, up a ledge) and the mob isn't getting at the bot either. A hit on the
  // bot counts only when the server names the target as its dealer: a test bot in a soul sand valley
  // went for a magma cube it could not get to, 7 to 8 blocks off, and two skeletons shooting it from
  // 7 to 10 kept that "progress" going for 20 s, from 20 health to 11, without one swing. Being close
  // to the target is not enough either: under a zombie up on a post, a skeleton's arrows kept the
  // fight with the zombie going for 18 to 20 s in three tries of four.
  // Nor is an arrow from the target itself, shot from out of sword reach: side run 2's bot, with no
  // armour, stood 8 s by a skeleton spawner with its skeleton 5 to 6 blocks off where it could not
  // get at it, not one swing, the skeleton's arrows keeping the fight going, from 14.5 health to 6.
  // Against an archer a fight that gets nowhere ends sooner too, after ARCHER_STALL_MS. A drowned
  // throwing tridents is one: the trident-shore check's bot stood 18 s with one 3.8 blocks off on the
  // beach, not one swing after the first, its tridents keeping the fight going from 20 health to 8.
  let progress = Date.now();
  const distTo = (e: Entity) => e.position.distanceTo(bot.entity.position);
  const archer = (e: Entity) => ARCHERS.has(e.name ?? '') || tridentThrower(e);
  let closest = distTo(target);
  // Walkers within 8 blocks and when each first was, and who hit the bot: one by it for seconds of a
  // fight that got nowhere, and that never hit it, can't get at it (see penned below).
  const closeSince = new Map<number, { e: Entity; since: number }>();
  const hitBy = new Set<number>();
  const onHurt = (e: Entity, source?: Entity) => {
    if (e === bot.entity && source) hitBy.add(source.id);
    const byUs = !source || source.id === bot.entity.id;
    const shotFromAfar = Boolean(source && archer(source) && distTo(source) > 3.5);
    if ((targeted.has(e) && byUs) || (e === bot.entity && source && targeted.has(source) && !shotFromAfar)) progress = Date.now();
  };
  bot.on('entityHurt', onHurt);
  // Why a chase gets nowhere (see flee's): each failed path once.
  let pathSaid = '';
  const onPath = (r: { status: string; path: unknown[] }) => {
    if (r.status === 'success' || r.status === pathSaid) return;
    pathSaid = r.status;
    log.debug(`fight: path ${r.status} (${r.path.length} steps) to ${bot.pathfinder.goal?.constructor.name ?? '-'}, ${target.name} ${distTo(target).toFixed(1)} off`);
  };
  bot.on('path_update', onPath as never);
  let stepping = false;
  let shots = 0;
  let lastShotAny = false;
  // A blaze or ghast out of sword reach, with nothing to shoot at it and no ground under it to step to.
  let outOfReachSince: number | undefined;
  let offshoreSince: number | undefined;
  let outOfReach: Entity | undefined;
  let stalled: Entity | undefined;
  try {
    const end = Date.now() + 20_000;
    let lastSwing = 0;
    let lastStep = 0;
    let jumpedAt = 0;
    let reEquipped = 0;
    let rechased = 0;
    let lastShot = 0;
    let tickMs = 150;
    const waitedFor = new Set<number>();
    while (Date.now() < end) {
      await sleep(tickMs, c.signal);
      tickMs = 150;
      const d = distTo(target);
      if (d < closest - 1) {
        closest = d;
        progress = Date.now();
      }
      const all = threats();
      for (const t of all) if (t.kind === 'melee' && t.dist <= 8 && !closeSince.has(t.entity.id)) closeSince.set(t.entity.id, { e: t.entity, since: Date.now() });
      if (Date.now() - progress > (archer(target) ? ARCHER_STALL_MS : 8000)) {
        outcome = 'could not get at it';
        stalled = target;
        break;
      }
      // Keep after the current target until it is 16 blocks off, even when it ducks out of sight.
      // A blaze or ghast to shoot at: until 24 off (one knocked back by an arrow went on shooting from there).
      const keep = isFlyer(target) && launcher(skillCtx(c, 1000))?.item === 'bow' ? 24 : 16;
      const near = all.filter((t) => (t.engage || (t.entity === target && t.dist < keep)) && t.kind !== 'explosive' && t.kind !== 'avoid');
      log.debug(`fight #${target.id}: alive=${alive(target)} near=${near.map((t) => `${t.name}@${t.dist.toFixed(1)}`).join(',')} health=${bot.health} held=${bot.heldItem?.name ?? '-'}${bot.usingHeldItem ? ' (in use)' : ''} goal=${bot.pathfinder.goal?.constructor.name ?? '-'}${bot.pathfinder.isMoving() ? ' moving' : ''} ${watch.state()}`);
      if (!near.length) break;
      // Something else swapped the sword out (an action still winding down, a bow drawn): put it back.
      // Every half second: recording 43 swung dirt at a zombie for 2 s, the interrupted climb having
      // put the dirt back in hand after the sword went in, while this waited 2 s between tries.
      if (weapon && bot.heldItem?.name !== weapon.name && Date.now() - reEquipped > 500 && Date.now() - lastShot > 3000) {
        reEquipped = Date.now();
        const w = bestWeapon(bot);
        if (w) await guard(bot.equip(w, 'hand'), c.signal).catch(() => {});
      }
      // Hit whatever is closest, preferring what's hitting us: a knocked-back target can wait. A
      // wither skeleton in reach comes first, whatever else is closer: at a fortress a bot traded
      // sword hits with a blaze 2 blocks off while a wither skeleton walked up and took it from 12
      // health to 4 in three seconds, and the withering did the rest.
      // Among several of them, the one already hit most, if in reach: a hit spread over three wither
      // skeletons kills none (recording 49's bot hit three in turn, the nearest each time, and died
      // with all three alive). And one in reach stays the target while it lives.
      const hards = near.filter((t) => HARD_HITTERS.has(t.name) && t.dist <= 4);
      const inReach = hards.filter((t) => t.dist <= 3.2).sort((a, b) => (hitsOn.get(b.entity.id) ?? 0) - (hitsOn.get(a.entity.id) ?? 0) || a.dist - b.dist);
      const hard = inReach[0] ?? hards[0];
      const best = hard ?? near.find((t) => t.attackedUs && t.dist <= 3.5) ?? near[0]!;
      const cur = near.find((t) => t.entity === target);
      const holding = Boolean(cur && HARD_HITTERS.has(target.name ?? '') && cur.dist <= 3.2);
      if (!alive(target) || !cur || (!holding && best.dist + 1.5 < cur.dist) || (hard && !HARD_HITTERS.has(target.name ?? ''))) {
        if (best.entity !== target) {
          target = best.entity;
          closest = distTo(target);
          targeted.add(target);
          if (!isFlyer(target)) void bot.pvp.attack(target).catch(() => {});
        }
      }
      // A mob that hits hard up close (a wither skeleton: 2.5 health a hit through iron, and withering)
      // with a shield to hand: fight it as a player does, shield up and facing it, dropping the shield
      // only for each swing. mineflayer-pvp raises it again 150 ms after a swing and lowers it 100 ms
      // before the next, and a raised shield only blocks after a quarter of a second, so it covered
      // about a fifth of the time: two of them took a bot from 18 health to dead in ten seconds.
      // Only against two or more of them: one alone dies faster to the usual fight, which kept a bot at
      // full health in two of two tries where holding ground lost 5 health in three of three.
      const guarding =
        HARD_HITTERS.has(target.name ?? '') &&
        near.filter((t) => HARD_HITTERS.has(t.name) && t.dist <= 5).length >= 2 &&
        bot.inventory.slots[45]?.name === 'shield';
      // A drowned with a trident out in the water, the bot on land: hold the shore, shield up at it
      // (a shield stops a trident), and hit it if it comes into reach, but don't wade in after it,
      // among more of them, where a sword swings slowly and they throw all the while. The trident-
      // shore check's bot went into the sea after one at 20 health and was dead within 20 s.
      const offshore =
        tridentThrower(target) && !(bot.entity as unknown as { isInWater?: boolean }).isInWater && isWater(bot.blockAt(target.position.floored()));
      // An enderman that has teleported off: wait for it where the bot stands, as a player does (it
      // comes back to hit), rather than run after it. A bench bot in the pit under the dragon's perch,
      // as the dragon came down, ran 6 blocks after one that had gone 15 blocks off, out of the pit
      // and into the dragon's head (two hits); later it ran 10 blocks after another one.
      const awayEnderman = target.name === 'enderman' && distTo(target) > 5;
      if (awayEnderman && !waitedFor.has(target.id)) {
        waitedFor.add(target.id);
        log.debug(`fight: ${target.name} #${target.id} ${distTo(target).toFixed(1)} off (teleported): holding ground for it to come back`);
      }
      if (isFlyer(target) || offshore || unsafeToChase(bot, target) || riskyFooting(bot) || guarding || awayEnderman) {
        // A blaze or ghast over lava, or standing by lava or an edge: hold this ground (shield up)
        // and hit it when it is in reach rather than follow it to the edge.
        if (bot.pvp.target) bot.pvp.forceStop();
        const reach = bot.entity.position.offset(0, 1.62, 0).distanceTo(target.position.offset(0, (target.height ?? 1) / 2, 0));
        // A blaze or ghast hovering out of sword reach, in sight: shoot it, as a player does (and as
        // the blaze skill does). With the sword alone a bot by a fortress was hit from 18 health to
        // 13 in each of nine fights with a blaze it could not get at, killed none, and got no rods
        // in 30 turns with a bow and 64 arrows in its bag.
        // Anything past sword reach: a blaze hovering 3 to 4.5 blocks off, where the bow was not drawn
        // and the sword could not reach, shot a bot for 5 s untouched and then drifted off alive.
        // In sight as the blaze skill's fight judges it (see shotInSight): from the eye, to its upper
        // body or its middle.
        const l = isFlyer(target) && reach > 3 && reach < 30 && Date.now() - lastShot > 1200 ? launcher(skillCtx(c, 5000)) : undefined;
        const inSight = isFlyer(target) && shotInSight(bot, bot.entity.position.offset(0, 1.62, 0), target);
        if (l && l.item !== 'egg' && inSight) {
          lastShot = Date.now();
          guardShield.lower();
          if (stepping) {
            bot.pathfinder.setGoal(null);
            stepping = false;
          }
          try {
            if (await shootMoving(skillCtx(c, 5000), target, new Vec3(0, (target.height ?? 1) / 2, 0))) {
              shots++;
              lastShotAny = true;
              progress = Date.now();
            }
          } catch (err) {
            if (c.signal.aborted) throw err;
          }
          continue;
        }
        // Out of reach with nothing to shoot, and stepping toward it brings it no closer: a player
        // doesn't stand there to be shot, but goes on (a moving target is hard to hit) or into cover.
        // A bot with a stone sword stood 6 s under a blaze 15 blocks off, from 20 health to 12,
        // then stepped out of its fire into lava. Let the action go on; the hide reflex covers low health.
        if (isFlyer(target) && reach > 4.5 && !launcher(skillCtx(c, 1000))) {
          outOfReachSince ??= Date.now();
          if (Date.now() - outOfReachSince > 3500 && !(stepping && bot.pathfinder.isMoving())) {
            outcome = `${target.name} out of reach with nothing to shoot it with`;
            outOfReach = target;
            break;
          }
        } else outOfReachSince = undefined;
        // Out in the water past sword reach for 2 s: the fight is over (not out of reach for the
        // next 30 s, as above: the reflexes walk the bot inland from it, see combatChoice).
        if (offshore && reach > 4.5) {
          offshoreSince ??= Date.now();
          if (Date.now() - offshoreSince > 2000) {
            outcome = `${target.name} out in the water throwing tridents`;
            break;
          }
        } else offshoreSince = undefined;
        // Out of reach and out of sight, with a bow or snowballs: step to where it is in sight, as a
        // player steps round a wall (and as the blaze skill's fight does). Side run 11's bot, at a
        // fortress with a bow and 32 arrows, stood twice 8 s by a blaze 4 to 5.5 blocks off behind the
        // fortress's walls, no shot and no step, until the fight gave up: the step under it found no
        // spot to go to (in the blaze-behind-wall check, none with a floor under the blaze).
        // With no such spot it steps under it as below.
        const shooter = isFlyer(target) && !inSight && reach > 3 && reach < 30 && (launcher(skillCtx(c, 1000))?.item ?? 'egg') !== 'egg';
        let sought = false;
        if (shooter && Date.now() - lastStep > 2500) {
          const spot = vantage(bot, target, 6);
          if (spot && spot.distanceTo(bot.entity.position.floored()) >= 1) {
            lastStep = Date.now();
            bot.pathfinder.setGoal(new goals.GoalBlock(spot.x, spot.y, spot.z));
            stepping = true;
            sought = true;
            log.debug(`fight: ${target.name} #${target.id} out of sight ${reach.toFixed(1)} off: stepping to ${spot} to see it`);
          }
        }
        // Out of reach: step to the safe spot nearest under it, as a player would (not into the water).
        if (!sought && !offshore && !awayEnderman && reach > 3 && Date.now() - lastStep > 2500) {
          lastStep = Date.now();
          const spot = standNear(bot, target);
          if (spot && spot.distanceTo(bot.entity.position.floored()) >= 1) {
            bot.pathfinder.setGoal(new goals.GoalBlock(spot.x, spot.y, spot.z));
            stepping = true;
          }
        }
        // Pushed to an edge while holding ground (a drop of 3 beside it): back onto firm ground, as a
        // player keeps the drop behind the mob, not behind themself (see dropNear).
        if (Date.now() - lastStep > 1500 && cliffEdge(bot, bot.entity.position.floored(), 3)) {
          lastStep = Date.now();
          const spot = safeFooting(bot, 4);
          if (spot && spot.distanceTo(bot.entity.position.floored()) >= 1) {
            bot.pathfinder.setGoal(new goals.GoalBlock(spot.x, spot.y, spot.z));
            stepping = true;
          }
        }
        // A full-strength hit once the weapon has recharged (a sword takes about 0.6 s). Guarding,
        // every 0.8 s, so the shield is up and blocking for most of each round, and on the way down
        // from a jump: a critical hit, half as hard again (three hits kill a wither skeleton, not four).
        const every = guarding ? 800 : 650;
        const since = Date.now() - lastSwing;
        const now = Date.now();
        const e = bot.entity as unknown as { onGround: boolean; velocity: Vec3; isInWater?: boolean };
        // Not within 3 blocks of a drop (see dropNear).
        if (guarding && reach <= 3.2 && since >= every - 400 && now - jumpedAt > 900 && e.onGround && !e.isInWater && bot.blockAt(bot.entity.position.offset(0, 2.1, 0))?.boundingBox !== 'block' && !dropNear(bot, bot.entity.position.floored())) {
          jumpedAt = now;
          bot.setControlState('jump', true);
          setTimeout(() => bot.setControlState('jump', false), 80);
        }
        const falling = !e.onGround && e.velocity.y < -0.05;
        const critReady = !guarding || falling || now - jumpedAt > 750;
        if (reach <= 3 && since > every && critReady) {
          guardShield.lower();
          // The sword back in hand first, as a player flicks to it: after a shot the bow stayed drawn
          // for 3 s, and the pathfinder's step under the target put the pickaxe in hand, and a bot
          // hit a blaze 2 blocks off with the bow and then the pickaxe, killed nothing, and ran.
          const w = bestWeapon(bot);
          if (w && bot.heldItem?.name !== w.name) await guard(bot.equip(w, 'hand'), c.signal).catch(() => {});
          await bot.lookAt(target.position.offset(0, (target.height ?? 1) / 2, 0), true).catch(() => {});
          bot.attack(target);
          hitsOn.set(target.id, (hitsOn.get(target.id) ?? 0) + 1);
          lastSwing = Date.now();
          watch.swung();
          if (guarding) guardShield.raise(target);
          log.debug(`fight: swing at ${target.name} #${target.id} (reach ${reach.toFixed(1)}${falling ? ', critical' : ''})`);
        } else if (stepping && bot.pathfinder.isMoving()) guardShield.lower();
        else guardShield.raise(target);
        if (guarding) tickMs = 50;
        continue;
      }
      guardShield.lower();
      if (!bot.pvp.target && alive(target)) void bot.pvp.attack(target).catch(() => {});
      // Knocked back out of reach under a chase goal still aimed where it stood (see staleChase):
      // aim it afresh, at the mob where it is now.
      else if (bot.pvp.target === target && staleChase(bot, target, bot.pvp.attackRange) && Date.now() - rechased > 1000) {
        rechased = Date.now();
        bot.pathfinder.setGoal(new goals.GoalFollow(target, bot.pvp.followRange), true);
        log.debug(`fight: chase goal behind ${target.name} #${target.id} (${distTo(target).toFixed(1)} off); aimed afresh`);
      }
      // Whatever mineflayer-pvp is up to: in reach with no swing for 1.5 s, hit it by hand.
      if (await watch.check(target)) log.debug(`fight: no swing at ${target.name} #${target.id} in reach (${watch.state()}); hit it by hand`);
    }
    if (Date.now() >= end) outcome = 'gave up after 20s';
  } finally {
    bot.removeListener('entityHurt', onHurt);
    bot.removeListener('path_update', onPath as never);
    watch.dispose();
    stopCrits();
    guardShield.lower();
    bot.pvp.forceStop();
    releaseMoves();
    if (stepping) bot.pathfinder.setGoal(null);
    // The bow back in the bag, the sword in hand, for whatever comes up next.
    if (lastShotAny && weapon && bot.heldItem?.name !== weapon.name) bot.equip(weapon, 'hand').catch(() => {});
  }
  // An arrow still in flight when the fight ended: a moment for it to land before the count (a blaze
  // shot dead from below was told as "nothing killed").
  if (shots && alive(target) && isFlyer(target)) await sleep(1200, c.signal).catch(() => {});
  const lost = Math.max(0, Math.round(startHealth - bot.health));
  const killed = [...targeted].filter((e) => !alive(e)).map((e) => e.name ?? 'mob');
  const summary = killed.length ? `killed ${summarize(killed)}` : 'nothing killed';
  // A fight that got nowhere with no harm done: the other walkers that were within 8 blocks for 4 s
  // or more of it and never hit the bot can't get at it either. Recording 80's bot, in a shaft with
  // two zombies in a cave beside it, went for one, gave up after 8 s and left only that one alone;
  // the other broke into the next turn's code, and so on by turns for 3.5 minutes.
  const penned =
    stalled && alive(stalled) && lost === 0
      ? [...closeSince.values()].filter(({ e, since }) => e !== stalled && alive(e) && !hitBy.has(e.id) && Date.now() - since >= 4000 && distTo(e) <= 8).map(({ e }) => e)
      : [];
  return {
    note: `Fought ${first.name === target.name ? `a ${first.name}` : 'hostile mobs'}${weapon ? ` with ${weapon.name}` : ' bare-handed'}${shots ? ` and ${shots} arrow${shots === 1 ? '' : 's'}` : ''}: ${summary}${outcome ? `, ${outcome}` : ''} (lost ${lost} health, ${hp(bot)}).`,
    killed: killed.length,
    lost,
    targets: [...targeted],
    ...(outOfReach ? { outOfReach } : {}),
    ...(stalled && alive(stalled) ? { stalled } : {}),
    ...(penned.length ? { penned } : {}),
  };
}

export async function flee(
  c: ReflexCtx,
  threats: () => Threat[],
  why: string,
  chasers: ReadonlySet<number> = new Set(),
): Promise<{ note: string; cornered: boolean; safe: boolean; stuck: boolean; pinned: boolean; noWay: boolean; moved: number; hurt: boolean; targets: Entity[] }> {
  const { bot } = c;
  const first = threats();
  // Walkers alone (zombies, husks, spiders: no archer, nothing that blows up), a sword or axe to hand,
  // and the path search finding no way out on foot, twice: stop and fight them rather than turn its
  // back on them. Recording 85's bot, in a cave by a zombie spawner at 12.9 health with an iron
  // sword, ran from four zombies, found no path (noPath, then a path of no steps), and was hit from
  // 12.9 to 8 in 3 s going nowhere, then fought on from 8 and died (the zombie-crowd-kit check: 3
  // of 4 runs so).
  const walkers = first.length > 0 && first.every((t) => crowdWalker(t));
  const armedNow = Boolean(bestWeapon(bot));
  let pathFails = 0;
  let noWay = false;
  const names = summarize(first.map((t) => t.name), 'a ');
  const start = bot.entity.position.clone();
  // Running from three or more at once: somewhere to keep away from until geared.
  const hostile = first.filter((t) => t.kind !== 'avoid');
  if (hostile.reduce((n, t) => n + threatWeight(t), 0) >= 3) markDanger(bot, start, `swarmed by ${summarize(hostile.map((t) => t.name), 'a ')}`);
  // An archer and nothing to fight it with: a player keeps away from it and gets wood and stone
  // somewhere else until armed. A bot that respawned with nothing went back to the trees by one
  // skeleton for 9 minutes: 111 turns, each stopped by it within a second or two.
  const archer = first.find((t) => t.kind === 'ranged');
  if (archer && first.every((t) => t.kind === 'ranged') && !bot.inventory.items().some((i) => /_(sword|axe)$/.test(i.name))) {
    markDanger(bot, archer.entity.position, `shot at by a ${archer.name} with no weapon to fight it`);
  }
  const warden = first.find((t) => t.name === 'warden');
  if (warden) markAvoid(bot, warden.entity.position, 'a warden (the deep dark)');
  // Piglin brutes guard their bastion and never leave it, gold or no gold: a player goes round. A
  // bot hunting endermen ran from one, went back the same way and ran again, every 6 s.
  const brute = first.find((t) => t.name === 'piglin_brute');
  if (brute) markAvoid(bot, brute.entity.position, 'piglin brutes (a bastion: they never leave it)', 32);
  let hurt = false;
  let hurtAt = 0;
  const onHurt = (e: Entity) => {
    if (e !== bot.entity) return;
    hurt = true;
    hurtAt = Date.now();
  };
  bot.on('entityHurt', onHurt);
  // Why a run gets nowhere: recording 59's bot stood 12 s at a time in an open cave, "could not
  // move from here", and nothing in the log said why. Each failed path once, with where it was for.
  let pathSaid = '';
  const onPath = (r: { status: string; path: unknown[] }) => {
    if (r.status === 'success') return;
    if (r.status === 'noPath' || (r.status === 'partial' && r.path.length === 0)) pathFails++;
    const say = `${r.status}${target ? ` to ${target}` : ''}`;
    if (say === pathSaid) return;
    pathSaid = say;
    log.debug(`flee: path ${say} (${r.path.length} steps, ${digging ? 'digging allowed' : 'on foot'})`);
  };
  bot.on('path_update', onPath as never);
  const saved = bot.pathfinder.movements;
  const SAFE = 12;
  const SAFE_RANGED = 22;
  bot.pathfinder.setMovements(c.fleeMovements as typeof saved);
  let safe = false;
  let target: Vec3 | undefined;
  let setAt = 0;
  // Boxed in (inside a tree trunk, in a pit): after 3 s without moving a block, allow digging.
  let digging = false;
  let lastPos = bot.entity.position.clone();
  let lastMove = Date.now();
  const startHealth = bot.health;
  const began = Date.now();
  let losing = false;
  let climbs = 0;
  try {
    const end = Date.now() + 12_000;
    while (Date.now() < end) {
      // Running and still being burned down: a bot among eight blazes ran 4 blocks in 12 s and went
      // from 11 health to 0. Stop after 4 health lost on the way, so the hide can wall it in.
      if (Date.now() - began > 2500 && bot.health <= startHealth - 4 && bot.health < 14) {
        losing = true;
        log.debug(`flee: lost ${Math.round(startHealth - bot.health)} health running; stopping to take cover`);
        break;
      }
      if (walkers && armedNow && !digging && pathFails >= 2 && Date.now() - began < 2500) {
        noWay = true;
        log.debug(`flee: no way out on foot from ${names} (${pathFails} path searches failed); standing to fight`);
        break;
      }
      if (bot.entity.position.distanceTo(lastPos) > 1) {
        lastPos = bot.entity.position.clone();
        lastMove = Date.now();
      } else if (!digging && Date.now() - lastMove > 1200) {
        // Not getting anywhere on foot: let the pathfinder dig and build its way out. This comes
        // before giving up: with the give-up first (at 2.5 s, being hit), a bot in a netherrack pocket
        // among seven blazes never got to dig and stood still for 18 s until it burned.
        digging = true;
        bot.pathfinder.setMovements(saved);
        target = undefined;
        log.debug('flee: not moving; letting the pathfinder dig and build');
      } else if (Date.now() - lastMove > 3500 && hurtAt > lastMove) {
        // Pinned (a cliff edge, a corner) and being hit: standing here trying to run only loses
        // health. Stop, so the cornered rule can fight back or hide.
        log.debug('flee: pinned and being hit; giving up the run');
        break;
      }
      // Clear once nothing would set the flee trigger off again, with a margin: an archer that has
      // been shooting and can still see the bot counts until it is well past its 16-block range
      // (skeletons drop their target beyond 16), or it just steps back into range.
      // A blaze or ghast shoots from well past 16 blocks whether or not its last fireball was put down
      // to it (the burning that follows has no source): clear only out of its sight or past 22.
      const all = threats();
      const t = all.filter(
        (x) =>
          x.engage ||
          (FIREBALLERS.has(x.name)
            ? x.visible && x.dist < SAFE_RANGED
            : x.kind === 'ranged'
              ? // One that has not shot yet set the flee off at 6 blocks in sight: out to 10 at least,
                // or the next step back towards it sets it off again ("got clear after 1 block").
                x.visible && x.dist < (x.attackedUs ? SAFE_RANGED : 10)
              : // A warden's boom reaches 15 blocks through rock, and it follows: clear only once out of sensing.
                // One that came back after a run (a creeper) follows to 16 blocks and keeps the bot as
                // its target there: clear past 22 in its sight, or 16 out of it. Recording 71's bot,
                // with no weapon, ran from creepers 17 times in 88 s, each run clear at 12 blocks.
                x.name === 'warden' || x.dist < (chasers.has(x.entity.id) ? (x.visible ? SAFE_RANGED : 16) : SAFE)),
      );
      if (!t.length) {
        safe = true;
        break;
      }
      // A fixed waypoint away from the threats, replaced when reached, stale or no longer away. Never
      // while the pathfinder is mid-dig: a new goal cancels the dig, and a log takes 3 s by hand.
      const working = bot.pathfinder.isMining() || bot.pathfinder.isBuilding();
      const stale =
        !target ||
        (!working && Date.now() - setAt > (digging ? 6000 : 3000)) ||
        (!working && !bot.pathfinder.isMoving()) ||
        t.some((x) => x.entity.position.distanceTo(target!) < x.entity.position.distanceTo(bot.entity.position));
      // In the water by a bank: climb out onto it, as a player swims for the shore. The pathfinder
      // swims but won't climb out of deep water onto a bank (see leaveWater): the trident-shore
      // check's bot, knocked into the sea at its edge with two drowned throwing from it, found no
      // path to any spot on the beach a block away ("noPath"), was hit from 20 to 2.5 there and died.
      if (climbs < 3 && (bot.entity as unknown as { isInWater?: boolean }).isInWater) {
        const bank = bankToClimb(bot, t.map((x) => x.entity));
        if (bank) {
          climbs++;
          bot.pathfinder.setGoal(null);
          const out = await scramble(c, bank, steadyOn(bot, bank), 2500);
          log.debug(`flee: in the water by a bank; climbing out onto ${at(bank)}: ${out ? 'out' : `not out, at ${at(bot.entity.position.floored())}`}`);
          target = undefined;
          lastPos = bot.entity.position.clone();
          lastMove = Date.now();
          continue;
        }
      }
      if (stale) {
        // On dry land, with none well away from them all, then any dry spot that is no nearer to any
        // of them (along the shore, say) before the straight line away (see below).
        const dry = !(bot.entity as unknown as { isInWater?: boolean }).isInWater;
        const next = escapePoint(bot, t, all) ?? (dry ? escapePoint(bot, t, all, 0) : undefined);
        if (next) {
          target = next;
          setAt = Date.now();
          bot.pathfinder.setGoal(new goals.GoalNear(next.x, next.y, next.z, 1));
        } else {
          // No standable spot that way (all leaves, water, a cliff): head for the column instead.
          const away = awayFrom(bot, t);
          const col = bot.entity.position.offset(Math.cos(away) * 10, 0, Math.sin(away) * 10).floored();
          // Not off dry land into water: drowned are at home in it and a swimmer is slow. The trident-
          // shore check's bot, on the beach with a drowned come ashore beside it and two throwing from
          // the sea, ran from them into the sea, was hit from 17.5 to 7 there, ran on out at 7 and died.
          if (dry && wetColumn(bot, col)) {
            log.debug('flee: only water that way; not running into it');
            break;
          }
          target = col;
          setAt = Date.now();
          bot.pathfinder.setGoal(new goals.GoalXZ(target.x, target.z));
        }
      }
      await sleep(200, c.signal);
    }
  } finally {
    bot.removeListener('entityHurt', onHurt);
    bot.removeListener('path_update', onPath as never);
    bot.pathfinder.setGoal(null);
    bot.pathfinder.setMovements(saved);
  }
  const close = threats().filter((t) => t.dist <= 3);
  const moved = Math.round(bot.entity.position.distanceTo(start));
  // Couldn't move in 12 s, yet nothing did any harm: they can't get at the bot here either (a
  // shaft in a tree trunk, a ledge), however close they stand.
  const stuck = !safe && moved < 2 && !hurt;
  const outcome = safe
    ? `got clear after running ${moved} blocks`
    : stuck
      ? 'could not move from here, but they could not get at the bot either'
      : close.length
        ? `still cornered by ${close[0]!.name}`
        : `moved ${moved} blocks`;
  return {
    note: `Ran from ${names} (${why}): ${noWay ? 'no way out on foot, standing to fight' : outcome} (${hp(bot)}).`,
    cornered: !safe && !stuck && close.length > 0,
    noWay,
    safe,
    stuck,
    pinned: !safe && ((moved < 2 && hurt) || losing),
    moved,
    hurt,
    targets: first.map((t) => t.entity),
  };
}

/**
 * A dry spot to climb out onto from the water the bot is in, within `radius` across: no more than a
 * block over the top of the water (a bank higher than that needs steps dug into it, see
 * leaveWater), and no nearer to any of `from` than the bot is. Nearest first.
 */
export function bankToClimb(bot: Bot, from: Entity[] = [], radius = 3): Vec3 | undefined {
  const me = bot.entity.position;
  let top = me.floored();
  for (let i = 0; i < 8 && isWater(bot.blockAt(top.offset(0, 1, 0))); i++) top = top.offset(0, 1, 0);
  return findSafeSpots(bot, radius, { dry: true, up: top.y + 2 - me.floored().y }, 24).find(
    (p) => p.y <= top.y + 2 && from.every((e) => e.position.distanceTo(p.offset(0.5, 0, 0.5)) >= e.position.distanceTo(me) - 0.5),
  );
}

/** Whether the first thing under the open air at column `p` (from 3 over it to 4 under) is water. */
export function wetColumn(bot: Bot, p: Vec3): boolean {
  for (let dy = 3; dy >= -4; dy--) {
    const b = bot.blockAt(p.offset(0, dy, 0));
    if (!b) return false;
    if (isWater(b)) return true;
    if (b.name !== 'air' && b.name !== 'cave_air' && b.name !== 'void_air') return false;
  }
  return false;
}

/** Mobs that shoot fireballs from afar. */
export const FIREBALLERS = new Set(['blaze', 'ghast']);

/** The direction (radians in the x/z plane) most away from the threats, nearer ones weighing more. */
function awayFrom(bot: Bot, threats: Threat[]): number {
  const me = bot.entity.position;
  let ax = 0;
  let az = 0;
  for (const t of threats) {
    const dx = me.x - t.entity.position.x;
    const dz = me.z - t.entity.position.z;
    const d = Math.max(0.5, Math.hypot(dx, dz));
    ax += dx / d / d;
    az += dz / d / d;
  }
  if (Math.hypot(ax, az) < 1e-6) return bot.entity.yaw;
  return Math.atan2(az, ax);
}

/** A dry, standable spot about 10 blocks from here, in the direction most away from the threats. */
/**
 * A standable spot away from `threats`, preferring straight away. Not one that runs at another
 * hostile mob (`others`: one the bot isn't fleeing yet, say a wither skeleton round the corner),
 * as a player looks where they run.
 */
export function escapePoint(bot: Bot, threats: Threat[], others: Threat[] = [], margin = 0.5): Vec3 | undefined {
  const me = bot.entity.position;
  const ahead = others.filter((o) => !threats.includes(o) && o.dist < 24);
  const intoOthers = (feet: Vec3) => ahead.some((o) => o.entity.position.distanceTo(feet) < Math.min(8, o.dist));
  const away = awayFrom(bot, threats);
  // Straight away first, then fanning out to either side.
  const offsets = [0, 1, -1, 2, -2, 3, -3, 4, -4].map((k) => (k * Math.PI) / 8);
  for (const radius of [10, 7, 4]) {
    for (const off of offsets) {
      const a = away + off;
      const p = me.offset(Math.cos(a) * radius, 0, Math.sin(a) * radius).floored();
      for (let dy = 3; dy >= -4; dy--) {
        const feet = p.offset(0, dy, 0);
        if (!isPassable(bot.blockAt(feet)) || !isPassable(bot.blockAt(feet.offset(0, 1, 0)))) continue;
        if (!isStandable(bot.blockAt(feet.offset(0, -1, 0)))) continue;
        if (isWater(bot.blockAt(feet)) || lavaAround(bot, feet) || breathOver(bot, feet, 1)) break;
        if (threats.every((t) => t.entity.position.distanceTo(feet) > t.entity.position.distanceTo(me) + radius * margin) && !intoOthers(feet)) return feet;
        break;
      }
    }
  }
  return undefined;
}

function summarize(names: string[], one = ''): string {
  const counts = new Map<string, number>();
  for (const n of names) counts.set(n, (counts.get(n) ?? 0) + 1);
  return [...counts].map(([n, k]) => (k > 1 ? `${k} ${n}s` : `${one || 'a '}${n}`)).join(', ') || 'danger';
}

// ---------------------------------------------------------------- food

export async function eat(c: ReflexCtx, allowBad: boolean | 'mild'): Promise<string> {
  const { bot, mcData } = c;
  // Of the bad foods, the ones that only make hungry first: a spider eye poisons.
  const food = bestFood(bot, mcData) ?? (allowBad ? (mildBadFood(bot, mcData) ?? (allowBad === true ? bestFood(bot, mcData, true) : undefined)) : undefined);
  if (!food) throw new Error('no food');
  const before = bot.food;
  const prevHeld = bot.heldItem?.name;
  // A shield still up from a fight blocks eating.
  lowerShield(bot);
  await guard(bot.equip(food, 'hand'), c.signal);
  let ate = false;
  try {
    ate = await eatHeld(bot, food, { sleep: (ms) => sleep(ms, c.signal), wrap: (p) => guard(p, c.signal) });
  } finally {
    // Put the tool back in hand so a half-finished job can carry on.
    if (prevHeld && prevHeld !== food.name) {
      const item = bot.inventory.items().find((i) => i.name === prevHeld);
      if (item) await bot.equip(item, 'hand').catch(() => {});
    }
  }
  if (!ate) return `Could not get a bite of ${food.name} down (food ${bot.food}/20, ${hp(bot)}).`;
  return `Ate ${food.name} (food ${before} → ${bot.food}/20, ${hp(bot)}).`;
}

// ---------------------------------------------------------------- shelters (usage-limit pauses, low health)

export interface Shelter {
  /**
   * Hole: a covered 1x1 hole three deep. Pillar: three blocks straight up, out of melee reach. Box:
   * blocks all round the bot and one overhead, where it stands (cover from fireballs on a bridge).
   */
  type: 'hole' | 'pillar' | 'box';
  /** Where the bot stood before digging in or building up. */
  origin: Vec3;
  /** Hole: the block placed over its head. Pillar: the top block of the pillar. */
  cover: Vec3;
  /** Made while the agent is paused (a usage limit, a night waited out), or to get away from mobs at low health. */
  kind: 'pause' | 'emergency';
  since: number;
  /** Box: the blocks it placed, taken down again on the way out. */
  placed?: Vec3[];
  /**
   * Box: when a window opened in its walls (to shoot blazes from) was last shut again. A hit taken
   * through the window before then doesn't mean anything has got in.
   */
  sealedAt?: number;
  /** Box: the window open in its walls, if any (shut again by the shut-window reflex if left open). */
  window?: Vec3;
  /** Being taken down to come out: gaps in it are not to be mended. */
  leaving?: boolean;
  /** Box: put up on a perch one block wide over a drop, against a ghast or blaze in sight. */
  perch?: boolean;
  /**
   * Box: put up on top of the bot's own hide pillar, against a blaze in sight (see the hide reflex).
   * Taken down whole, its blocks falling, and the pillar is the shelter again.
   */
  pillar?: Shelter;
  /**
   * Box: put up beside a blaze spawner at the agent's code's asking (see campWalls), to hit the
   * blazes that come within reach of it through windows: kept up while blazes are about.
   */
  camp?: boolean;
  /**
   * Hole or box: dug in because arrows found it where it could not run (see the hide reflex): out
   * only once the archers have gone, at any health.
   */
  archers?: boolean;
}

/** Mobs that climb walls: a pillar is no escape from them. */
export const CLIMBERS = new Set(['spider', 'cave_spider']);
/** Archers: a pillar puts the bot in their sight with nowhere to go. */
export const ARCHERS = new Set(['skeleton', 'stray', 'bogged', 'parched', 'pillager']);

/** Blocks safe to use as a roof: full cubes that don't fall and aren't worth keeping. */
const COVER_PREFERENCE = ['dirt', 'cobblestone', 'netherrack', 'cobbled_deepslate', 'andesite', 'diorite', 'granite', 'tuff', 'stone', 'deepslate', 'blackstone', 'basalt', 'coarse_dirt', 'mud_bricks', 'end_stone'];
const NOT_COVER = /sand$|gravel|concrete_powder|anvil|crafting_table|furnace|chest|barrel|table|tnt|_ore$|scaffolding|leaves|glass|ice$|_bed$|torch|shulker|spawner|beacon/;

/**
 * Blocks an enderman picks up (the game's enderman_holdable tag, the full blocks of it): one took
 * out of a wall or a pillar of them opens it. Not netherrack, stone or cobblestone.
 */
export const ENDER_HOLDABLE = /^(dirt|coarse_dirt|rooted_dirt|mud|muddy_mangrove_roots|moss_block|pale_moss_block|grass_block|podzol|mycelium|sand|red_sand|gravel|clay|pumpkin|carved_pumpkin|melon|tnt|cactus|crimson_nylium|warped_nylium)$/;

/** An enderman within 24 blocks: cover goes up in blocks it cannot take out, where there are any. */
export function enderNear(bot: Bot): boolean {
  const me = bot.entity?.position;
  return Boolean(me) && Object.values(bot.entities ?? {}).some((e) => e.name === 'enderman' && e.position.distanceTo(me!) < 24);
}

export function coverItem(bot: Bot, mcData: IndexedData): string | undefined {
  const items = bot.inventory.items();
  const ender = enderNear(bot);
  for (const n of COVER_PREFERENCE) if (!(ender && ENDER_HOLDABLE.test(n)) && items.some((i) => i.name === n)) return n;
  if (ender) {
    const safe = items.find((i) => mcData.blocksByName[i.name]?.boundingBox === 'block' && !NOT_COVER.test(i.name) && !ENDER_HOLDABLE.test(i.name) && !/_(log|planks)$/.test(i.name));
    if (safe) return safe.name;
  }
  for (const n of COVER_PREFERENCE) if (items.some((i) => i.name === n)) return n;
  const any = items.find((i) => {
    const b = mcData.blocksByName[i.name];
    return b && b.boundingBox === 'block' && !NOT_COVER.test(i.name) && !i.name.endsWith('_log') && !i.name.endsWith('_planks');
  });
  return any?.name ?? items.find((i) => i.name.endsWith('_planks') || i.name.endsWith('_log'))?.name;
}

/**
 * Check whether the bot can dig a 1x1 hole three deep where it stands and roof it over:
 * solid floor below, solid walls, no liquids, nothing too hard to dig.
 */
export function shelterPlan(bot: Bot, mcData: IndexedData, feet: Vec3): { ok: true; cells: Vec3[] } | { ok: false; why: string } {
  const cells = [feet.offset(0, -1, 0), feet.offset(0, -2, 0), feet.offset(0, -3, 0)];
  const floor = bot.blockAt(feet.offset(0, -4, 0));
  if (!isStandable(floor)) return { ok: false, why: 'no solid floor 4 blocks down' };
  for (const p of cells) {
    const b = bot.blockAt(p);
    if (!b || b.boundingBox !== 'block' || !b.diggable || b.name === 'bedrock') return { ok: false, why: `cannot dig ${b?.name ?? 'unloaded block'}` };
    // With the best tool carried, not what is in hand: a bot fighting in a fortress at 6 health, a
    // diamond pickaxe in its bag, had the hole turned down as nether bricks "take too long to dig"
    // with the sword it held, and died there.
    if (fastestDigMs(bot, b) > 6000) return { ok: false, why: `${b.name} takes too long to dig with anything carried` };
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const w = bot.blockAt(p.offset(dx, 0, dz));
      if (!w || isWater(w) || isLava(w)) return { ok: false, why: 'liquid next to the hole' };
      if (w.boundingBox !== 'block') return { ok: false, why: 'the hole would have an open side' };
    }
  }
  // Something to roof it with: a block already carried, or what digging the top cell will drop.
  if (!coverItem(bot, mcData)) {
    const top = bot.blockAt(cells[0]!)!;
    const drops = (mcData.blocks[top.type] as unknown as { drops?: number[] }).drops ?? [];
    const canHarvest = !top.harvestTools || bot.inventory.items().some((i) => top.harvestTools![i.type]);
    const dropsBlock = drops.some((id) => mcData.items[id] && mcData.blocksByName[mcData.items[id]!.name]?.boundingBox === 'block');
    if (!canHarvest || !dropsBlock) return { ok: false, why: 'no block to roof the hole with' };
  }
  return { ok: true, cells };
}

/** Fastest time to break a block with anything the bot carries (or bare hands), in ms. */
export function fastestDigMs(bot: Bot, b: Block): number {
  const effects = (bot.entity as unknown as { effects?: Record<string, unknown> }).effects ?? {};
  const time = (type: number | null) => (b as unknown as { digTime: (...a: unknown[]) => number }).digTime(type, false, false, false, [], effects);
  let best = time(null);
  for (const it of bot.inventory.items()) best = Math.min(best, time(it.type));
  return best;
}

/**
 * How far away (blocks) every melee mob must be for the bot to dig the hole and roof it before
 * one can follow it in: a zombie covers about 2.5 blocks a second, and one that reaches the hole
 * while it's open drops in on top of the bot.
 */
export function holeSafeDistance(bot: Bot, cells: Vec3[]): number {
  let ms = 1500; // falling into each cell, picking up drops, placing the roof
  for (const p of cells) {
    const b = bot.blockAt(p);
    if (b && b.boundingBox === 'block') ms += fastestDigMs(bot, b) + 400;
  }
  return 2 + (2.5 * ms) / 1000;
}

export interface PillarPlan {
  item: string;
  height: number;
  /** The feet level to build up to: a bot that drops a block (into a hole) before it starts builds one more. */
  topY?: number;
}

/**
 * The level a mob stands at: its own y, or, in the air no more than a jump over the ground (up to
 * 1.3 blocks), the top of the ground under it.
 */
export function standingY(bot: Bot, p: Vec3): number {
  const x = Math.floor(p.x);
  const z = Math.floor(p.z);
  for (let y = Math.floor(p.y - 0.01); y >= Math.floor(p.y) - 2; y--) {
    const b = bot.blockAt(new Vec3(x, y, z));
    if (!b || b.boundingBox !== 'block') continue;
    const shapes = (b as unknown as { shapes?: number[][] }).shapes;
    const top = y + (shapes?.length ? Math.max(...shapes.map((sh) => sh[4] ?? 1)) : 1);
    if (top > p.y + 0.01) continue;
    return p.y - top <= 1.3 ? top : p.y;
  }
  return p.y;
}

/**
 * Can the bot jump-place blocks straight up from here, high enough to stand over the heads of
 * `mobs` (the melee ones after it)? Three blocks clear a zombie with room for its jumps, and four a
 * wither skeleton (2.4 tall) on the same level; mobs standing higher take more. A bot that
 * fell into a hole 1 deep built three up from its floor, two over the wither skeletons round the
 * rim, and they kept hitting it on top.
 */
export function pillarPlan(
  bot: Bot,
  mcData: IndexedData,
  feet: Vec3,
  mobs: Array<{ position: Vec3; height?: number }> = [],
): { ok: true; plan: PillarPlan } | { ok: false; why: string } {
  if (!isStandable(bot.blockAt(feet.offset(0, -1, 0)))) return { ok: false, why: 'not standing on a solid block' };
  const here = bot.blockAt(feet);
  if (!here || isWater(here) || isLava(here)) return { ok: false, why: 'standing in liquid' };
  const counts = new Map<string, number>();
  for (const i of bot.inventory.items()) {
    const b = mcData.blocksByName[i.name];
    if (b && b.boundingBox === 'block' && !NOT_COVER.test(i.name)) counts.set(i.name, (counts.get(i.name) ?? 0) + i.count);
  }
  // Blocks up until the bot's feet are over the highest mob's head, counted from what it stands on:
  // a wither skeleton caught mid-jump made a 4-block pillar, too high to hit the pair from, and they
  // stood under it until the test gave up.
  const beside = besideNeed(bot, feet, mobs);
  const need = Math.max(2, ...mobs.map((m) => Math.ceil(standingY(bot, m.position) + (m.height ?? 1.95) - feet.y - 1e-6)), beside.need);
  if (need > 5) return { ok: false, why: `the mobs stand too high over the bot for a pillar (${need} blocks)` };
  // An enderman (2.9 tall) reaches the top of a pillar three high with a jump, and takes netherrack
  // or dirt from up to 3 blocks over its feet: against one, five high at once where there is room.
  // Built to three, the raise-pillar reflex added the rest only after a hit up there, and a bot that
  // got to the top at 2 health died of that hit, twice in four runs.
  const tall = mobs.some((m) => (m.height ?? 0) > 2.5);
  const enough = Math.max(3, need, beside.enough);
  const want = Math.max(enough, tall ? 5 : 0);
  // Not blocks an enderman takes out from under the bot, with one about, while there are others.
  const held = (n: string) => (tall && ENDER_HOLDABLE.test(n) ? 1 : 0);
  const ranked = [...counts].sort((a, b) => held(a[0]) - held(b[0]) || rank(a[0]) - rank(b[0]) || b[1] - a[1]);
  const pick = ranked.find(([, n]) => n >= want) ?? ranked.find(([, n]) => n >= enough) ?? ranked.find(([, n]) => n >= need);
  if (!pick) return { ok: false, why: need > 2 ? `fewer than ${need} blocks to build over the mobs with` : 'fewer than 2 blocks to build with' };
  let height = Math.min(want, pick[1]);
  // Room for the head over the top: as high as that allows, but not under what the mobs need.
  let room = 0;
  for (let dy = 2; dy <= height + 1; dy++) {
    const b = bot.blockAt(feet.offset(0, dy, 0));
    if (!isPassable(b) || isWater(b) || isLava(b)) break;
    room = dy - 1;
  }
  if (room < Math.min(height, enough)) return { ok: false, why: 'no headroom to build up' };
  height = Math.min(height, room);
  return { ok: true, plan: { item: pick[0], height, topY: feet.y + height } };
}

/**
 * An enderman (three tall) does not stay where it stands: it teleports onto any ground beside the
 * pillar with room for it. A bot in a warped forest built three blocks up from a dip, with a block a
 * step higher beside it; an enderman 1.3 blocks off (most likely on that block) reached it on top
 * and killed it. So the pillar clears the highest ground in the eight cells round it as well.
 *
 * Mobs that walk get there too, a step at a time: recording 45's bot built three up in a dip in a
 * cave, the floor round it a block higher, and a zombie that walked up onto that floor hit it on top
 * with a jump (its attack box does not grow upwards, but its jump lifts it 1.25), from 8 health to
 * dead while it ate. So a walker's pillar is as high over that ground as it would be over flat
 * ground: `need` over its head, `enough` with room for its jumps.
 */
function besideNeed(bot: Bot, feet: Vec3, mobs: Array<{ height?: number }>): { need: number; enough: number } {
  if (!mobs.length) return { need: 0, enough: 0 };
  const tall = Math.max(...mobs.map((m) => m.height ?? 1.95));
  const ender = tall > 2.5;
  let need = 0;
  let enough = 0;
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      if (!dx && !dz) continue;
      // The highest ground in that column with room above it for the mob: within 4 blocks up for an
      // enderman, but a step up at most for one that walks. The top of a wall beside the bot is no
      // ground a skeleton gets onto: a test bot cornered by three wither skeletons by a fortress
      // wall four high had the pillar turned down ("the mobs stand too high", 7 blocks), and died.
      for (let dy = ender ? 4 : 1; dy >= -1; dy--) {
        const g = feet.offset(dx, dy - 1, dz);
        if (!isStandable(bot.blockAt(g))) continue;
        const room = Math.ceil(tall - 1e-6);
        let clear = true;
        for (let k = 1; k <= room && clear; k++) clear = isPassable(bot.blockAt(g.offset(0, k, 0)));
        if (clear) {
          need = Math.max(need, Math.ceil(dy + tall - 1e-6));
          // Over flat ground three clear a zombie with its jumps. Not a wither skeleton's (2.4 tall, 3.65
          // with a jump): its jumps hit a bot three up, mostly within a second or two of getting up
          // there, in 10 test runs of 16. Four up the bot reaches it only from the edge of the top,
          // crouched (see hitFromAbove), but it can't reach the bot at all.
          enough = Math.max(enough, ender ? Math.ceil(dy + tall - 1e-6) : dy + (tall > 2.2 ? 4 : Math.max(3, Math.ceil(tall - 1e-6))));
          break;
        }
      }
    }
  }
  return { need, enough };
}

function rank(name: string): number {
  const i = COVER_PREFERENCE.indexOf(name);
  if (i >= 0) return i;
  return name.endsWith('_planks') || name.endsWith('_log') ? 200 : 100;
}

/**
 * Jump and place a block under the bot, `height` times. Two blocks up is already out of a
 * zombie's reach (its attack box doesn't grow upwards); the third is margin for its jumps.
 */
/** Every mob (not an item or a projectile) whose box reaches into the block cell `cell`. */
export function pressedAll(bot: Bot, cell: Vec3): Entity[] {
  return Object.values(bot.entities).filter((e) => {
    if (e === bot.entity || !e.position || !['hostile', 'mob', 'animal', 'passive', 'player'].includes(String(e.type))) return false;
    const w = (e.width ?? 0.6) / 2;
    const h = e.height ?? 1.8;
    const p = e.position;
    return p.x + w > cell.x && p.x - w < cell.x + 1 && p.z + w > cell.z && p.z - w < cell.z + 1 && p.y < cell.y + 1 && p.y + h > cell.y;
  });
}

/**
 * Not to be hit to clear a cell of: a zombified piglin while none of them is after the bot (one hit
 * turns every one about on it, and they stay angry long after), or a piglin (neutral to a bot in a
 * gold helmet). A player waits for one to step out of the way. Side run 10's bot, walling in by a
 * fortress at 12 health, knocked a zombified piglin out of a wall cell; they turned on it, and with
 * the blazes and magma cubes about killed it 50 s later.
 */
export function spareMob(bot: Bot, e: Entity): boolean {
  if (e.name === 'zombified_piglin') return !angryPiglins(bot).includes(e);
  return e.name === 'piglin';
}

/**
 * A cell beside `from` to step into and build the pillar from instead, when a mob stands in the
 * bot's own: floor under it, room for the jump (three open cells), no mob in it, and the furthest
 * from the mobs in the way.
 */
function sidestepCell(bot: Bot, from: Vec3, mobs: Entity[]): Vec3 | undefined {
  const sides = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
  return sides
    .map((d) => from.plus(d))
    .filter((p) => isStandable(bot.blockAt(p.offset(0, -1, 0))) && [0, 1, 2].every((dy) => isPassable(bot.blockAt(p.offset(0, dy, 0))) && !pressedAll(bot, p.offset(0, dy, 0)).length))
    .map((p) => ({ p, d: Math.min(...mobs.map((m) => Math.hypot(m.position.x - (p.x + 0.5), m.position.z - (p.z + 0.5)))) }))
    .sort((a, b) => b.d - a.d)[0]?.p;
}

export async function pillarUp(c: ReflexCtx, plan: PillarPlan, kind: Shelter['kind']): Promise<{ note: string; shelter?: Shelter }> {
  const { bot, mcData } = c;
  let origin = feetCell(bot);
  let sidestepped = false;
  const id = mcData.itemsByName[plan.item]?.id;
  const carried = bot.inventory.items().filter((it) => it.type === id).reduce((n, it) => n + it.count, 0);
  const height = Math.min(Math.max(plan.height, (plan.topY ?? 0) - origin.y), 5, Math.max(plan.height, carried));
  let placed = 0;
  try {
    for (let i = 0; i < height; i++) {
      const cell = origin.offset(0, i, 0);
      const below = bot.blockAt(cell.offset(0, -1, 0));
      if (!isStandable(below)) throw new Error(`nothing solid under ${at(cell)}`);
      const item = bot.inventory.items().find((it) => it.type === id);
      if (!item) throw new Error(`ran out of ${plan.item}`);
      if (bot.heldItem?.type !== id) await guard(bot.equip(item, 'hand'), c.signal);
      await guard(bot.look(bot.entity.yaw, -Math.PI / 2, true), c.signal);
      let ok = false;
      // A tall mob (an enderman, 2.9 high) pressed up beside the bot pokes into the cells the second
      // and third blocks go in as well as the first: the first may still go in, the next is refused,
      // and the bot stands a block up beside it with nowhere to step (one died that way in the
      // pinned-enderman check). Step aside before the first block instead.
      const tall =
        i === 0 && !sidestepped ? [...new Set([0, 1, 2].flatMap((dy) => pressedAll(bot, origin.offset(0, dy, 0)).filter((m) => (m.height ?? 0) >= 2.5)))] : [];
      for (let attempt = 0; attempt < 3 && !ok && !tall.length; attempt++) {
        await waitUntil(c, () => bot.entity.onGround, 1500);
        bot.setControlState('jump', true);
        const high = await waitUntil(c, () => bot.entity.position.y >= cell.y + 1.05, 1000);
        bot.setControlState('jump', false);
        if (!high) {
          log.debug(`pillar: block ${i + 1} try ${attempt + 1} at ${at(cell)}: the jump got no higher than ${(bot.entity.position.y - cell.y).toFixed(2)} over the cell`);
          continue;
        }
        // A mob pressed up against the bot pokes into the cell the block goes in, and the block won't
        // go there (two wither skeletons beside a bot kept its pillar from going up). Knock each one
        // back at the top of the jump and place the block the tick after, as a player does: hit
        // before the jump, it walked back in before the bot was up, and a mob just hit shrugs off
        // another hit (and its knock-back) for half a second.
        const pressed = pressedAll(bot, cell).filter((m) => !spareMob(bot, m));
        if (pressed.length) {
          for (const m of pressed) bot.attack(m);
          await sleep(60, c.signal);
        }
        const yAt = bot.entity.position.y;
        let why = '';
        try {
          await guard(placeUnderFeet(bot as never, below!, new Vec3(0, 1, 0)), c.signal);
        } catch (err) {
          if (err instanceof ReflexAborted) throw err;
          why = (err as Error).message;
        }
        ok = Boolean(bot.blockAt(cell) && bot.blockAt(cell)!.boundingBox === 'block');
        if (!ok) {
          const inWay = pressedAll(bot, cell).map((m) => m.name).join(',') || 'none';
          log.debug(`pillar: block ${i + 1} try ${attempt + 1} at ${at(cell)} failed: feet ${(yAt - cell.y).toFixed(2)} over the cell, hit ${pressed.length}, in the way now ${inWay}${why ? `, ${why}` : ''}`);
          // A mob still in the first cell: no more tries here (each is a second of its hits).
          if (i === 0 && !sidestepped && inWay !== 'none') break;
        }
      }
      // The first block refused with a mob standing in the cell (an enderman pressed against the bot
      // went on hitting it from 4 health to dead while it tried twice more there): one step away
      // from it, as a player does, and the pillar from there.
      if (!ok && i === 0 && !sidestepped) {
        sidestepped = true;
        const inWay = [...new Set([...pressedAll(bot, cell), ...tall])];
        const away = inWay.length ? sidestepCell(bot, origin, inWay) : undefined;
        if (away) {
          await waitUntil(c, () => bot.entity.onGround, 600);
          const centre = away.offset(0.5, 0, 0.5);
          await guard(bot.lookAt(centre.offset(0, 1.6, 0), true), c.signal);
          bot.setControlState('forward', true);
          await waitUntil(c, () => Math.hypot(bot.entity.position.x - centre.x, bot.entity.position.z - centre.z) < 0.3, 700);
          bot.clearControlStates();
          log.debug(`pillar: ${inWay.map((m) => m.name).join(',')} in the ${tall.length ? 'column' : 'first cell'} at ${at(origin)}: stepped to ${at(away)} (now at ${at(bot.entity.position)})`);
          if (bot.entity.position.floored().equals(away)) {
            origin = away;
            await guard(bot.look(bot.entity.yaw, -Math.PI / 2, true), c.signal);
            i = -1;
            continue;
          }
        }
        // Nowhere to step to (or the step fell short), with a tall mob beside the column: try the
        // pillar where the bot stands after all.
        if (tall.length) {
          origin = feetCell(bot);
          i = -1;
          continue;
        }
      }
      if (!ok) throw new Error(`could not place ${plan.item} at ${at(cell)} (a mob in the way?)`);
      placed++;
      await waitUntil(c, () => bot.entity.onGround, 1500);
      const p = bot.entity.position;
      if (Math.abs(p.x - (origin.x + 0.5)) > 0.9 || Math.abs(p.z - (origin.z + 0.5)) > 0.9 || p.y < cell.y + 0.9) {
        throw new Error('got knocked off the pillar');
      }
    }
  } catch (err) {
    if (err instanceof ReflexAborted) throw err;
    if (placed < 2) return { note: `Tried to build up out of reach at ${at(origin)} but ${(err as Error).message}.` };
  } finally {
    bot.clearControlStates();
  }
  const top = origin.offset(0, placed - 1, 0);
  const shelter: Shelter = { type: 'pillar', origin, cover: top, kind, since: Date.now() };
  return {
    note:
      `Built a ${placed}-block ${plan.item} pillar at ${at(origin)} and stood on it, out of melee reach (${hp(bot)}). ` +
      'The reflexes hit mobs below from up there and come down once health is 14 (or after 90 s, if health is 8 or it is day) and no mob is within 8 blocks, or at full health after 30 s; spiders, arrows and witches can still reach the bot. Health only comes back with food 18 or more.',
    shelter,
  };
}

/**
 * Put one more block under the bot on top of its pillar (a mob below reached it at the top of a
 * jump): the same block as the pillar's top if it has one. Returns the new top, if it went up.
 */
export async function raisePillar(c: ReflexCtx, sh: Shelter): Promise<{ note: string; cover?: Vec3 }> {
  const { bot, mcData } = c;
  const feet = feetCell(bot);
  if (!isPassable(bot.blockAt(feet.offset(0, 2, 0)))) return { note: 'No headroom to build the pillar higher.' };
  const top = bot.blockAt(sh.cover)?.name;
  const blocks = bot.inventory.items().filter((i) => {
    const b = mcData.blocksByName[i.name];
    return b && b.boundingBox === 'block' && !NOT_COVER.test(i.name);
  });
  const item = blocks.find((i) => i.name === top) ?? blocks.sort((a, b) => rank(a.name) - rank(b.name))[0];
  if (!item) return { note: 'No blocks left to build the pillar higher.' };
  const r = await pillarUp(c, { item: item.name, height: 1, topY: feet.y + 1 }, sh.kind);
  if (!r.shelter) return { note: r.note };
  return {
    note: `A mob below reached the bot up its pillar at ${at(sh.origin)}: built the pillar a block higher, to ${r.shelter.cover.y - sh.origin.y + 1} blocks (${hp(bot)}).`,
    cover: r.shelter.cover,
  };
}

/**
 * How far the bot's middle gets past the middle of the block under it, crouched at its edge: crouching
 * keeps it on the block while any of its 0.6-wide box is over it (0.8 at most).
 */
export const LEAN = 0.75;

/**
 * The middle of the top of the block the bot stands on. Leaning out over an edge, its feet are over
 * the next column (0.75 past the middle is past the block's side), so not the block under them.
 */
export function standMid(bot: Bot): Vec3 {
  const p = bot.entity.position;
  const y = Math.floor(p.y + 1e-6) - 1;
  let best: Vec3 | undefined;
  for (const dx of [-0.3, 0.3]) {
    for (const dz of [-0.3, 0.3]) {
      const m = new Vec3(Math.floor(p.x + dx) + 0.5, p.y, Math.floor(p.z + dz) + 0.5);
      if (!isStandable(bot.blockAt(new Vec3(m.x - 0.5, y, m.z - 0.5)))) continue;
      if (!best || Math.hypot(m.x - p.x, m.z - p.z) < Math.hypot(best.x - p.x, best.z - p.z)) best = m;
    }
  }
  return best ?? new Vec3(Math.floor(p.x) + 0.5, p.y, Math.floor(p.z) + 0.5);
}

/** The spot on top of the bot's block, crouched at its edge, nearest to `e`'s box. */
export function leanSpot(bot: Bot, e: { position: Vec3; width?: number }): Vec3 {
  const p = bot.entity.position;
  const { x: mx, z: mz } = standMid(bot);
  const w = (e.width ?? 0.6) / 2;
  const toward = (m: number, c: number) => Math.min(m + LEAN, Math.max(m - LEAN, Math.min(Math.max(m, c - w), c + w)));
  return new Vec3(toward(mx, e.position.x), p.y, toward(mz, e.position.z));
}

/**
 * Mobs below the bot that it can hit from the top of a pillar; with `climbers`, also a spider that
 * has climbed up the side to it. With `lean`, those below it can hit from the edge of its block,
 * crouched, leaning out toward them.
 */
export function inReachBelow(bot: Bot, threats: Threat[], reach: number, climbers = false, lean = false): Threat[] {
  // Crouching (as it does up there), the eyes are lower: 1.27 over the feet, not 1.62.
  const eyeY = bot.entity.position.y + (lean || bot.getControlState?.('sneak') ? 1.27 : 1.62);
  return threats
    .filter((t) => t.kind !== 'explosive' && (t.entity.position.y < bot.entity.position.y - 1 || (!lean && climbers && CLIMBERS.has(t.name))))
    .filter((t) => {
      const e = t.entity;
      const from = lean ? leanSpot(bot, e) : bot.entity.position;
      const eye = new Vec3(from.x, eyeY, from.z);
      const w = (e.width ?? 0.6) / 2;
      const h = e.height ?? 1.8;
      const dx = Math.max(e.position.x - w - eye.x, 0, eye.x - (e.position.x + w));
      const dy = Math.max(e.position.y - eye.y, 0, eye.y - (e.position.y + h));
      const dz = Math.max(e.position.z - w - eye.z, 0, eye.z - (e.position.z + w));
      return Math.hypot(dx, dy, dz) <= reach;
    });
}

/**
 * Hit mobs below for up to 10 s (from a pillar they can't hit back), waiting while they circle
 * just out of reach. One out of reach from the middle of the top but not from its edge: crouched, out
 * to the edge toward it, as a player leans over to hit down. Four blocks up, over a wither skeleton's
 * jump, that is the only way to reach one (its head 2.87 below the crouched eyes, against 3.2 from
 * the middle): a pair stood round a test bot's pillar that high, out of its reach, until it died of
 * the withering.
 */
export async function hitFromAbove(c: ReflexCtx, targets: (reach: number, lean?: boolean) => Threat[]): Promise<{ note?: string }> {
  const { bot } = c;
  const weapon = bestWeapon(bot);
  if (weapon && bot.heldItem?.type !== weapon.type) await guard(bot.equip(weapon, 'hand'), c.signal).catch(() => {});
  // Wait out the attack cooldown so each hit does full damage.
  const cooldown = !weapon ? 300 : weapon.name.endsWith('_axe') ? 1100 : 650;
  const hit = new Map<number, string>();
  const end = Date.now() + 10_000;
  let back: (() => Promise<void>) | undefined;
  try {
    while (Date.now() < end) {
      const t = targets(2.9)[0];
      if (!t) {
        const out = targets(2.9, true)[0];
        if (out) {
          // Every way back leads to the middle of the same block: the first one also uncrouches if
          // the bot wasn't crouching before.
          const ret = await edgeToward(c, leanSpot(bot, out.entity));
          back ??= ret;
          log.debug(`hit-from-pillar: out to the edge toward ${out.name}: ${targets(2.9).length ? 'in reach' : 'still out of reach'}`);
          if (targets(2.9).length) continue;
        }
        if (!targets(4.5).length) break;
        await sleep(100, c.signal);
        continue;
      }
      hit.set(t.entity.id, t.name);
      await guard(bot.lookAt(t.entity.position.offset(0, (t.entity.height ?? 1.8) * 0.8, 0), true), c.signal);
      bot.attack(t.entity);
      await sleep(cooldown, c.signal);
    }
  } finally {
    // Back to the middle of the top, for building it higher or coming down.
    if (back) await back().catch(() => {});
  }
  const killed = [...hit].filter(([id]) => !bot.entities[id] || !bot.entities[id]!.isValid || isDying(bot.entities[id])).map(([, n]) => n);
  if (!killed.length) return {};
  return { note: `From the pillar, killed ${count(killed)} that could not hit back (${hp(bot)}).` };
}

/**
 * On its pillar with a wither skeleton below it out of sword reach, or a blaze shooting at it: the
 * bow, as a player shoots down from a pillar. Four blocks up, out of reach of a wither skeleton's
 * jump, the sword doesn't reach the skeletons either: three of them stood round a test bot's pillar
 * for a minute and a half and it killed none, then came down to them at full health.
 */
export async function shootFromPillar(c: ReflexCtx, targets: () => Threat[]): Promise<{ note?: string }> {
  const { bot } = c;
  const shotAt = new Map<number, string>();
  let shots = 0;
  const end = Date.now() + 12_000;
  try {
    while (Date.now() < end) {
      const t = targets()[0];
      if (!t || !launcher(skillCtx(c, 5000))) break;
      // One at the pillar's foot: from the middle of the top the arrow would hit the pillar's own top
      // block. Crouched (so as not to walk off), step to the edge on its side, as a player leans out
      // to shoot down, and aim at its head; then back to the middle.
      const pos = bot.entity.position;
      const below = t.entity.position.y < pos.y - 2 && Math.hypot(t.entity.position.x - pos.x, t.entity.position.z - pos.z) < 2;
      const back = below ? await edgeToward(c, leanSpot(bot, t.entity)) : undefined;
      const aim = new Vec3(0, (t.entity.height ?? 1.8) * (below ? 0.85 : 0.5), 0);
      const fired = await shootMoving(skillCtx(c, 5000), t.entity, aim)
        .catch((err) => {
          if (c.signal.aborted) throw err;
          return false;
        })
        .finally(() => back?.());
      log.debug(`shoot-from-pillar: ${t.name} ${t.dist.toFixed(1)} off${below ? ', from the edge' : ''}: ${fired ? 'shot' : 'held'}`);
      if (fired) {
        shots++;
        shotAt.set(t.entity.id, t.name);
      } else await sleep(400, c.signal);
    }
  } finally {
    // The sword back in hand for whatever climbs up or comes next.
    const w = bestWeapon(bot);
    if (w && bot.heldItem?.name !== w.name) bot.equip(w, 'hand').catch(() => {});
  }
  if (!shots) return {};
  await sleep(1000, c.signal).catch(() => {}); // the last arrow still in flight
  const killed = [...shotAt].filter(([id]) => !bot.entities[id] || !bot.entities[id]!.isValid || isDying(bot.entities[id])).map(([, n]) => n);
  return { note: `From the pillar, shot ${shots} arrow${shots === 1 ? '' : 's'}: ${killed.length ? `killed ${count(killed)}` : 'killed nothing yet'} (${hp(bot)}).` };
}

/**
 * Crouched, step out to `spot` on top of the block underfoot (crouching keeps the bot on it, up to
 * 0.8 past its middle: see LEAN). Resolves to a step back to the middle of the block, which is taken
 * even when the reflex has been stopped (whatever comes next starts from the middle, not the edge),
 * crouched all the way: a bot whose crouch was let go at the edge, as the last of two wither
 * skeletons died, walked off its pillar four high.
 */
async function edgeToward(c: ReflexCtx, spot: Vec3): Promise<() => Promise<void>> {
  const { bot } = c;
  const mid = standMid(bot);
  if (!bot.entity.onGround) return async () => {};
  const wasSneaking = bot.getControlState('sneak');
  const walk = async (to: Vec3, signal?: AbortSignal) => {
    const end = Date.now() + 900;
    try {
      while (Date.now() < end) {
        // Again at every step: anything else may have let go of it meanwhile.
        bot.setControlState('sneak', true);
        const q = bot.entity.position;
        if (Math.hypot(to.x - q.x, to.z - q.z) < 0.1) break;
        await bot.look(Math.atan2(-(to.x - q.x), -(to.z - q.z)), bot.entity.pitch, true);
        bot.setControlState('forward', true);
        if (signal) await sleep(50, signal);
        else await new Promise((r) => setTimeout(r, 50));
      }
    } finally {
      bot.setControlState('forward', false);
    }
  };
  await walk(spot, c.signal);
  return async () => {
    await walk(mid).catch(() => {});
    const q = bot.entity.position;
    // Still at the edge (it couldn't get back): still crouched.
    if (!wasSneaking && Math.hypot(mid.x - q.x, mid.z - q.z) < 0.25) bot.setControlState('sneak', false);
  };
}

function count(names: string[]): string {
  const m = new Map<string, number>();
  for (const n of names) m.set(n, (m.get(n) ?? 0) + 1);
  return [...m].map(([n, k]) => (k === 1 ? `a ${n}` : `${k} ${n}s`)).join(', ');
}

async function waitUntil(c: ReflexCtx, cond: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) return false;
    await sleep(50, c.signal);
  }
  return true;
}

export async function digIn(c: ReflexCtx, kind: Shelter['kind']): Promise<{ note: string; shelter?: Shelter }> {
  const { bot, mcData } = c;
  if (!bot.entity.onGround || (bot.entity as unknown as { isInWater?: boolean }).isInWater) return { note: 'Could not dig in: not standing on dry ground.' };
  let feet = feetCell(bot);
  let plan = shelterPlan(bot, mcData, feet);
  if (!plan.ok && kind === 'emergency') return { note: `Could not hide at ${at(feet)}: ${plan.why}.` };
  if (!plan.ok) {
    // Look for a better spot close by.
    const near = candidateSpots(bot, 5).find((p) => shelterPlan(bot, mcData, p).ok);
    if (!near) return { note: `Could not dig in near ${at(feet)}: ${plan.why}. Staying put; reflexes still fight, flee and eat.` };
    await gotoGoal(skillCtx(c, 15_000), new goals.GoalBlock(near.x, near.y, near.z), 15_000);
    feet = feetCell(bot);
    plan = shelterPlan(bot, mcData, feet);
    if (!plan.ok) return { note: `Could not dig in near ${at(feet)}: ${plan.why}.` };
  }
  for (const p of plan.cells) {
    const b = bot.blockAt(p);
    if (!b || b.boundingBox !== 'block') continue;
    await guard(bot.tool.equipForBlock(b, {}), c.signal).catch(() => {});
    await guard(bot.dig(b, true), c.signal);
    const end = Date.now() + 2000;
    while (Date.now() < end && bot.entity.position.y > p.y + 0.1) await sleep(100, c.signal);
  }
  const cover = plan.cells[0]!;
  if (!coverItem(bot, mcData)) await sleep(600, c.signal); // let the drops get picked up
  const item = coverItem(bot, mcData);
  if (!item) return { note: `Dug a hole at ${at(feet)} but had nothing to roof it with.` };
  await placeAt(skillCtx(c, 10_000), item, cover);
  const shelter: Shelter = { type: 'hole', origin: feet, cover, kind, since: Date.now() };
  return kind === 'pause'
    ? { note: `Dug into a covered hole 3 blocks down at ${at(feet)} (roofed with ${item}) to wait there in safety.`, shelter }
    : {
        note:
          `Hid from mobs in a covered hole 3 blocks down at ${at(feet)} (roofed with ${item}, ${hp(bot)}). ` +
          'The reflexes climb back out once health is 14 (or after 90 s, if health is 8 or it is day) and no mob is within 8 blocks, or at full health after 30 s; moving away sooner digs through the roof. Health only comes back with food 18 or more.',
        shelter,
      };
}

export function candidateSpots(bot: Bot, radius: number): Vec3[] {
  const base = bot.entity.position.floored();
  const out: Vec3[] = [];
  for (let dx = -radius; dx <= radius; dx++)
    for (let dz = -radius; dz <= radius; dz++)
      for (let dy = -2; dy <= 2; dy++) {
        const p = base.offset(dx, dy, dz);
        if (isPassable(bot.blockAt(p)) && isPassable(bot.blockAt(p.offset(0, 1, 0))) && isStandable(bot.blockAt(p.offset(0, -1, 0)))) out.push(p);
      }
  return out.sort((a, b) => a.distanceTo(base) - b.distanceTo(base));
}

function isSolidBlock(b: Block | null | undefined): boolean {
  return Boolean(b && b.boundingBox === 'block');
}

/**
 * Can the bot wall itself in where it stands? Blocks go on the four sides at feet and head height
 * and one overhead, where there is room and something to place them against; it needs enough
 * blocks for all of them. Blazes' small fireballs break no blocks, so this is full cover from them
 * where no hole can be dug (a fortress bridge over the lava sea).
 */
export function boxPlan(bot: Bot, mcData: IndexedData, feet: Vec3): { ok: true; cells: Vec3[] } | { ok: false; why: string } {
  if (!isStandable(bot.blockAt(feet.offset(0, -1, 0)))) return { ok: false, why: 'not standing on a solid block' };
  const sides = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
  const wanted = [...sides.map((d) => feet.plus(d)), ...sides.map((d) => feet.plus(d).offset(0, 1, 0)), feet.offset(0, 2, 0)];
  const cells = wanted.filter((p) => !seals(bot.blockAt(p)));
  for (const p of cells) {
    const b = bot.blockAt(p);
    if (!b || !(isPassable(b) || isLava(b) || b.name === 'fire' || thinToClear(bot, b))) return { ok: false, why: `cannot place at ${at(p)} (${b?.name ?? 'unloaded'})` };
  }
  const have = bot.inventory
    .items()
    .filter((i) => mcData.blocksByName[i.name]?.boundingBox === 'block' && !NOT_COVER.test(i.name))
    .reduce((n, i) => n + i.count, 0);
  // The roof needs something beside it to be placed against: one more block, on top of a wall. A
  // wall off the edge of a bridge needs one under it first (leaning on the bot's own floor).
  const ledge = sides.some((d) => bot.blockAt(feet.plus(d).offset(0, 2, 0))?.boundingBox === 'block') ? 0 : 1;
  const footings = sides.filter((d) => cells.some((p) => p.equals(feet.plus(d))) && !isSolidBlock(bot.blockAt(feet.plus(d).offset(0, -1, 0)))).length;
  const need = cells.length + ledge + footings;
  if (have < need) return { ok: false, why: `${need} blocks needed, ${have} carried` };
  return { ok: true, cells };
}

/**
 * The order to put a box's walls up in: the side facing the shooters first (feet, then head height),
 * then the roof, then the other sides. Thirteen blocks take about 7 s; with the sides in a fixed
 * order a bot stood open to the blaze shooting at it until the end, and burned from 12 health to 5.
 */
export function coverOrder(bot: Bot, feet: Vec3, cells: Vec3[]): Vec3[] {
  const me = feet.offset(0.5, 1, 0.5);
  // Archers within 24 blocks too: walls on top of a hide pillar against a skeleton's arrows (see the
  // hide reflex's pillarArcher) go up on its side first.
  const shooters = Object.values(bot.entities)
    .filter((e) => (((e.name === 'blaze' || e.name === 'ghast' || e.name === 'enderman') && e.position.distanceTo(me) < 32) || (ARCHERS.has(e.name ?? '') && e.position.distanceTo(me) < 24)))
    .map((e) => e.position.minus(me));
  // How squarely a side (a unit step from the feet) faces the shooters: 1 straight at one.
  const facing = (dx: number, dz: number): number =>
    shooters.length ? Math.max(...shooters.map((v) => (v.x * dx + v.z * dz) / (Math.hypot(v.x, v.z) || Infinity))) : 0;
  const roof = cells.filter((p) => p.x === feet.x && p.z === feet.z);
  const sides = [...new Set(cells.filter((p) => !(p.x === feet.x && p.z === feet.z)).map((p) => `${p.x - feet.x},${p.z - feet.z}`))]
    .map((k) => k.split(',').map(Number) as [number, number])
    .sort((a, b) => facing(b[0], b[1]) - facing(a[0], a[1]));
  // Each side whole, feet then head height (the head block leans on the one below).
  const wallsOf = (ds: Array<[number, number]>) =>
    ds.flatMap(([dx, dz]) => cells.filter((p) => p.x - feet.x === dx && p.z - feet.z === dz).sort((a, b) => a.y - b.y));
  if (!shooters.length) return [...wallsOf(sides), ...roof];
  // The sides facing them, then the roof (blazes hover above as often as not), then the rest.
  const lead = sides.filter(([dx, dz]) => facing(dx, dz) > 0.5);
  const first = lead.length ? lead : sides.slice(0, 1);
  return [...wallsOf(first), ...roof, ...wallsOf(sides.filter((d) => !first.includes(d)))];
}

/**
 * A block in a wall cell that leaves gaps (a fence, a pane, iron bars, a slab), quick to break and
 * with no lava behind it: broken and replaced with a whole block, as a player walling in beside a
 * fortress window would.
 */
function thinToClear(bot: Bot, b: { name: string; position: Vec3; boundingBox: string; hardness?: number | null; diggable?: boolean }): boolean {
  return b.boundingBox === 'block' && !seals(b as never) && Boolean(b.diggable) && (b.hardness ?? 99) <= 5 && !lavaAround(bot, b.position);
}

/**
 * Make one cell of a shelter's walls whole: break a block there that leaves gaps (see thinToClear),
 * then put a cover block in. True once it seals.
 */
export async function sealCell(c: ReflexCtx, p: Vec3): Promise<boolean> {
  const { bot, mcData } = c;
  const b = bot.blockAt(p);
  if (seals(b)) return true;
  if (b && thinToClear(bot, b as never)) {
    await guard(bot.tool.equipForBlock(b, {}), c.signal).catch(() => {});
    await guard(bot.dig(b, true), c.signal).catch((err) => {
      if (err instanceof ReflexAborted) throw err;
    });
  }
  const item = coverItem(bot, mcData) ?? proppedFiller(bot, p);
  if (!item) return false;
  if (!isPassable(bot.blockAt(p)) && bot.blockAt(p)?.name !== 'fire') return false;
  await placeThroughMob(c, item, p);
  return seals(bot.blockAt(p));
}

/**
 * Gravel or sand to fill a cell with, where the block under it holds it up, when no block that stays
 * where it is put is left: a wall cell at head height stands on the one at the feet. Recording 71's
 * bot, walled in on a perch in the Nether with blazes about, had put its last block in its walls when
 * a cell at head height opened to a blaze; it carried 16 gravel and mended the cell "0 of 1" every
 * 5 s for 70 s, alight the whole time, and burned to death from 19 health.
 */
export function proppedFiller(bot: Bot, p: Vec3): string | undefined {
  if (!seals(bot.blockAt(p.offset(0, -1, 0)))) return undefined;
  return bot.inventory.items().find((i) => FALLS.test(i.name))?.name;
}

/**
 * A blaze rod lying within a few steps of the walls, on the floor they stand on: the rods of blazes
 * shot from the window fall right outside it. With a crowd still about the walls never come down, and
 * the rods lie there till they despawn: a test bot walled in for 9 of its 12 turns, with 7 to 12
 * blazes about, saw 10 die round its walls, 2 to 9 blocks off, and had no rods. A player dashes out for one and back.
 * Up to 8 blocks: another bot's walls saw 15 blazes die round them, most 4 to 7 blocks off across
 * the floor, level with it, and it came away with no rods in 25 turns.
 */
export function rodToDashFor(bot: Bot, s: Shelter, radius = 8): Entity | undefined {
  if (s.type !== 'box') return undefined;
  const o = s.origin;
  return Object.values(bot.entities)
    .filter((e) => {
      if (e.name !== 'item' || !e.position) return false;
      const item = (e as unknown as { getDroppedItem?: () => { name: string } | null }).getDroppedItem?.();
      if (item?.name !== 'blaze_rod') return false;
      const dx = e.position.x - (o.x + 0.5);
      const dz = e.position.z - (o.z + 0.5);
      if (Math.hypot(dx, dz) > radius || Math.abs(e.position.y - o.y) > 1.2) return false;
      const cell = e.position.floored();
      return isStandable(bot.blockAt(cell.offset(0, -1, 0))) && !isLava(bot.blockAt(cell)) && !lavaAround(bot, cell);
    })
    .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))[0];
}

/**
 * How far from the walls (xz, from the middle of the bot's cell) a rod counts as lying a step or two
 * past them, and the health that is enough to dash out for one. Recording 60's bot, walled in by a
 * spawner with a sword, killed 15 blazes from its walls in 3 minutes, their rods falling 2 to 3 blocks
 * off; between blazes the walls healed it only to 12 to 16, so it went out four times in all (at 18)
 * and came back each time the moment it caught fire: 1 rod.
 */
export const SORTIE_NEAR = 3.5;
export const SORTIE_NEAR_HEALTH = 14;

/**
 * Out through the wall facing the rod, over to it, and back in, the two cells shut again behind the
 * bot: a few seconds in the open. Back at the first fireball that costs much (6 down, or under 10),
 * or alight under 12 (a fireball's fire burns 1 a second for a few seconds; turning back at the first
 * of it, recording 60's bot never got to a rod 2 steps off). False in the note's place when it could
 * not get back in.
 */
export async function rodSortie(c: ReflexCtx, s: Shelter, rod: Entity): Promise<{ note: string; back: boolean; got: boolean }> {
  const { bot } = c;
  const o = s.origin;
  const dx = rod.position.x - (o.x + 0.5);
  const dz = rod.position.z - (o.z + 0.5);
  const side = Math.abs(dx) >= Math.abs(dz) ? new Vec3(Math.sign(dx), 0, 0) : new Vec3(0, 0, Math.sign(dz));
  const door = [o.plus(side), o.plus(side).offset(0, 1, 0)];
  if (door.some((p) => [new Vec3(0, 0, 0), side, new Vec3(0, -1, 0)].some((d) => isLava(bot.blockAt(p.plus(d)))))) {
    return { note: 'lava by the wall facing the rod', back: true, got: false };
  }
  const h0 = bot.health;
  const hurt = () => bot.health < Math.max(10, h0 - 6) || (isOnFire(bot) && bot.health < 12);
  const rods0 = countItem(bot, 'blaze_rod');
  s.leaving = true;
  let back = false;
  try {
    for (const p of door) {
      const b = bot.blockAt(p);
      if (!b || b.boundingBox !== 'block') continue;
      await guard(bot.tool.equipForBlock(b, {}), c.signal).catch((err) => {
        if (err instanceof ReflexAborted) throw err;
      });
      await guard(bot.dig(b, true), c.signal).catch((err) => {
        if (err instanceof ReflexAborted) throw err;
      });
    }
    if (door.some((p) => bot.blockAt(p)?.boundingBox === 'block')) return { note: 'the wall would not open', back: true, got: false };
    const at0 = rod.position.floored();
    if (!hurt()) {
      await reflexWalk(c, new goals.GoalNear(at0.x, at0.y, at0.z, 0), 5000, { stopIf: () => (hurt() ? 'hurt' : !bot.entities[rod.id] ? 'picked up' : undefined) }).catch((err) => {
        if (err instanceof ReflexAborted) throw err;
        log.debug(`rod-sortie: out to ${at0.x}, ${at0.y}, ${at0.z}: ${(err as Error).message} (health ${bot.health.toFixed(1)}${isOnFire(bot) ? ', alight' : ''})`);
      });
      // A moment for the pick-up to come through.
      for (let i = 0; i < 6 && bot.entities[rod.id] && !hurt(); i++) await sleep(100, c.signal);
    }
    await reflexWalk(c, new goals.GoalBlock(o.x, o.y, o.z), 5000).catch((err) => {
      if (err instanceof ReflexAborted) throw err;
    });
    const p = bot.entity.position;
    back = Math.floor(p.x) === o.x && Math.floor(p.z) === o.z && Math.abs(p.y - o.y) < 0.6;
    if (back) for (const q of door) await sealCell(c, q);
  } finally {
    s.leaving = false;
    if (back && door.every((q) => seals(bot.blockAt(q)))) s.sealedAt = Date.now();
  }
  const got = countItem(bot, 'blaze_rod') > rods0;
  return { note: `${got ? 'picked up a blaze rod' : 'did not get the blaze rod'}${back ? ', and back in' : ', and could not get back in'}`, back, got };
}

/** Wall the bot in where it stands (see boxPlan): the side facing the shooters first, then the roof, then the rest. */
export async function boxIn(c: ReflexCtx, kind: Shelter['kind']): Promise<{ note: string; shelter?: Shelter }> {
  const { bot, mcData } = c;
  const feet = feetCell(bot);
  const plan = boxPlan(bot, mcData, feet);
  if (!plan.ok) return { note: `Could not wall in at ${at(feet)}: ${plan.why}.` };
  // Off the middle of its block the bot's body reaches into a wall cell, and the block cannot go in
  // there (two of three bots walling in on a fungus cap were left with both cells of one side open).
  const off = (v: number) => Math.abs(v - Math.floor(v) - 0.5) > 0.18;
  if (off(bot.entity.position.x) || off(bot.entity.position.z)) await centre(skillCtx(c, 1500)).catch((err) => {
    if (err instanceof ReflexAborted) throw err;
  });
  const placed: Vec3[] = [];
  const missed: Vec3[] = [];
  const cover = feet.offset(0, 2, 0);
  const sides = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
  // No fire in the bot's own cells inside the walls: a punch puts it out. A fireball's fire there
  // burns faster than being alight, and walls round it keep the bot in it. Before each block too: one
  // can land while they go up.
  const putOut = async () => {
    for (const f of fireAround(bot)) {
      await guard(bot.dig(f, true), c.signal).catch((e) => {
        if (e instanceof ReflexAborted) throw e;
        log.debug(`boxIn: putting out ${f.name} at ${at(f.position)} failed: ${(e as Error).message}`);
      });
      log.debug(`boxIn: put out ${f.name} at ${at(f.position)}: now ${bot.blockAt(f.position)?.name}`);
    }
  };
  await putOut();
  const put = async (p: Vec3, tries = 1): Promise<boolean> => {
    await putOut();
    const item = coverItem(bot, mcData);
    if (!item) return false;
    for (let t = 0; t < tries; t++) {
      try {
        // A mob standing in the cell keeps the block out (an enderman pressed against a bot walling
        // in on a fungus cap left both cells of that side open, 5 times in 6, and killed it): knock
        // it back, as the pillar does, and place the moment it is out of the cell (3 or 4 ticks; 60 ms
        // was too soon). A mob just hit shrugs off another hit for half a second: tries 0.6 s apart.
        // Not one to spare (see spareMob): waited out instead.
        const pressed = pressedAll(bot, p);
        if (pressed.length) {
          for (const m of pressed) if (!spareMob(bot, m)) bot.attack(m);
          await waitUntil(c, () => pressedAll(bot, p).length === 0, 500);
        }
        // A fence or the like in the cell: break it first (see thinToClear).
        const thin = bot.blockAt(p);
        if (thin && thinToClear(bot, thin as never)) {
          await guard(bot.tool.equipForBlock(thin, {}), c.signal).catch(() => {});
          await guard(bot.dig(thin, true), c.signal);
        }
        await placeAt(skillCtx(c, 4000), item, p);
        placed.push(p);
        // Remembered as its own (see ownWalls.ts): walls the agent's code leaves standing are taken
        // back when it runs short of blocks, and are no bar to its way back to rock.
        noteOwnWall(bot, p);
        return true;
      } catch (err) {
        if (err instanceof ReflexAborted) throw err;
        if (t + 1 < tries) await sleep(150, c.signal);
      }
    }
    return false;
  };
  // Sides at feet height can lean on the floor; head height on what went in below.
  for (let pass = 0; pass < 2; pass++) {
    for (const p of pass ? [...missed.splice(0)] : coverOrder(bot, feet, plan.cells)) {
      if (seals(bot.blockAt(p))) continue;
      // A wall off the edge of a bridge: first a block under it, against the bot's own floor.
      if (p.y === feet.y && !isSolidBlock(bot.blockAt(p.offset(0, -1, 0)))) await put(p.offset(0, -1, 0));
      if (p.equals(cover)) {
        // The roof leans on a block on top of one of the walls.
        if (!sides.some((d) => bot.blockAt(cover.plus(d))?.boundingBox === 'block')) {
          for (const d of sides) if (bot.blockAt(feet.plus(d).offset(0, 1, 0))?.boundingBox === 'block' && (await put(cover.plus(d)))) break;
        }
      }
      if (!(await put(p, pass ? 3 : 1))) missed.push(p);
    }
  }
  const open = sides.flatMap((d) => [feet.plus(d), feet.plus(d).offset(0, 1, 0)]).filter((p) => !seals(bot.blockAt(p))).length;
  // Any gap lets fireballs in, and in a shelter the bot neither runs nor fights: all or nothing.
  if (!seals(bot.blockAt(cover)) || open > 0) {
    const gaps = sides.flatMap((d) => [feet.plus(d), feet.plus(d).offset(0, 1, 0)]).filter((p) => !seals(bot.blockAt(p)));
    log.debug(`boxIn: gaps ${gaps.map((g) => `${at(g)} ${bot.blockAt(g)?.name ?? '?'}${pressedAll(bot, g).map((m) => ` ${m.name}`).join('')}`).join(' ')}; bot at ${bot.entity.position.x.toFixed(2)}, ${bot.entity.position.z.toFixed(2)}`);
    return { note: `Tried to wall in at ${at(feet)} but ${open} side gap(s) and ${seals(bot.blockAt(cover)) ? 'a roof' : 'no roof'} (placed ${placed.length}).` };
  }
  await putOut();
  const shelter: Shelter = { type: 'box', origin: feet, cover, kind, since: Date.now(), placed };
  return {
    note:
      `Walled in at ${at(feet)} out of the mobs' sight: ${placed.length} blocks round and over the bot (${hp(bot)}). ` +
      'The reflexes take the walls down once health is 14 (or after 90 s, if health is 8 or it is day) and no mob is within 8 blocks, or at full health after 30 s. Health only comes back with food 18 or more.',
    shelter,
  };
}

/**
 * A wall cell to one side of the walls' origin (at the feet or the head, or the block put under a
 * side off the edge of a bridge) with nothing to stand on under it: no solid block in the two under
 * its feet-level cell but the walls' own (`own`, the blocks they put down).
 */
export function sideOverDrop(bot: Bot, origin: Vec3, p: Vec3, own: Vec3[] = []): boolean {
  if (p.x === origin.x && p.z === origin.z) return false;
  if (p.y < origin.y - 1 || p.y > origin.y + 1) return false;
  return [1, 2].every((d) => {
    const q = new Vec3(p.x, origin.y - d, p.z);
    return own.some((o) => o.equals(q)) || bot.blockAt(q)?.boundingBox !== 'block';
  });
}

export async function digOut(c: ReflexCtx, s: Shelter): Promise<string> {
  const { bot } = c;
  if (s.type === 'pillar') return climbDown(c, s);
  if (s.type === 'box') {
    // Take the walls down (getting the blocks back), roof first; but not one with lava against it.
    // Lava that crept up to the box while the bot sat in it came in when the wall came down, and the
    // bot, boxed in by the rest of its walls, burned.
    let dug = 0;
    let kept = 0;
    let overDrop = 0;
    const faces = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const;
    for (const p of [...(s.placed ?? [])].reverse()) {
      const b = bot.blockAt(p);
      if (!b || b.boundingBox !== 'block' || bot.entity.position.offset(0, 1.6, 0).distanceTo(p.offset(0.5, 0.5, 0.5)) > 4.5) continue;
      if (faces.some(([x, y, z]) => isLava(bot.blockAt(p.offset(x, y, z))))) {
        kept++;
        continue;
      }
      // A wall cell beside the bot with no floor under it (the sides of walls on a bridge one block
      // wide): left standing. It is in no way out, and dug, its block falls out of reach. Recording
      // 72's bot had its walls on a bridge over a 32-block drop by a spawner taken down five times in
      // 11 minutes, and put up again each time; the sixth time it was out of blocks and left a gap,
      // and it burned to death among 15 blazes with 3 cobbled deepslate and 2 wool left. The block
      // put under such a cell to place it against stays with it (taken first, the cell above it is
      // then over the drop).
      if (!s.pillar && sideOverDrop(bot, s.origin, p, s.placed)) {
        overDrop++;
        continue;
      }
      await guard(bot.tool.equipForBlock(b, {}), c.signal).catch(() => {});
      await guard(bot.dig(b, true), c.signal).catch((err) => {
        if (err instanceof ReflexAborted) throw err;
      });
      dug++;
    }
    const left = [kept ? `${kept} with lava behind them` : '', overDrop ? `${overDrop} over the drop` : ''].filter(Boolean).join(', ');
    return `Took down the walls at ${at(s.origin)} (${dug} blocks${left ? `; left ${left}` : ''}).`;
  }
  const roof = bot.blockAt(s.cover);
  if (roof && roof.boundingBox === 'block' && bot.entity.position.distanceTo(s.cover) < 4) {
    await guard(bot.tool.equipForBlock(roof, {}), c.signal).catch(() => {});
    await guard(bot.dig(roof, true), c.signal);
  }
  try {
    await gotoGoal(skillCtx(c, 25_000), new goals.GoalBlock(s.origin.x, s.origin.y, s.origin.z), 25_000);
    return `Climbed out of the shelter back to ${at(s.origin)}.`;
  } catch (err) {
    return `Opened the shelter roof at ${at(s.cover)} but could not climb out (${(err as Error).message}); the bot is in a 3-deep hole.`;
  }
}

/** From the eye to the nearest point of an entity's box: what sword reach is measured against. */
function reachTo(bot: Bot, e: Entity): number {
  const eye = bot.entity.position.offset(0, 1.62, 0);
  const w = (e.width ?? 0.6) / 2;
  const h = e.height ?? 1.8;
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const near = new Vec3(clamp(eye.x, e.position.x - w, e.position.x + w), clamp(eye.y, e.position.y, e.position.y + h), clamp(eye.z, e.position.z - w, e.position.z + w));
  return eye.distanceTo(near);
}

/**
 * How far off a ghast is shot at from a window in the walls (fightFromCover): a big, slow target.
 */
export const GHAST_SHOT = 48;

/**
 * How far off a blaze is shot at from a window in walls on a perch one block wide (fightFromCover):
 * as far as those walls are kept up for one (see the dig-out reflex), or they would stand with
 * nothing done about it. Recording 74's bot, on its own bridge one wide 32 blocks over the drop
 * with a lone blaze hovering 26 to 32 blocks off, was walled in again each time it went on: 8 times
 * in 16 minutes, a block or two each, shooting at none of them.
 */
export const PERCH_BLAZE_SHOT = 32;

/**
 * A mob on foot this near (not a blaze, ghast or small magma cube) shuts a window in the walls, in
 * a window fight and a window strike alike: it would come up to the window and hit through it.
 */
export const WINDOW_WALKER = 8;

/**
 * The health a window fight shuts its window under: 12, or 16 while the bot burns, as a blaze's
 * fireball sets it alight for 5 s and the fire takes about 4 more after the hit, and nothing puts it
 * out in the walls. The window-crowd scenario's bot, eight blazes round its walls, shut its window at
 * 10 and 11 and burned on down to 7.6.
 */
export const WINDOW_SHUT_HEALTH = 12;
export const WINDOW_SHUT_BURNING = 16;

/** A blaze within 24 blocks (PERCH_BLAZE_SHOT in perch walls) or a ghast within GHAST_SHOT: what fightFromCover shoots at. */
export function coverTargets(bot: Bot, perch = false): Entity[] {
  const me = bot.entity.position;
  const blazeShot = perch ? PERCH_BLAZE_SHOT : 24;
  return Object.values(bot.entities).filter((e) => {
    const d = e.position.distanceTo(me);
    return (e.name === 'blaze' && d < blazeShot) || (e.name === 'ghast' && d < GHAST_SHOT);
  });
}

/**
 * Healed inside its walls with blazes still about: fight them from there, as a player does from a
 * bunker. A blaze that loses sight of its target does not come after it (it closes in only in the
 * moment it loses sight), so they hover where they were; an opened roof drew none of four in 60 s.
 * Instead one wall block comes out, a window: the one with a clear line from the eye to the nearest
 * blaze or ghast (or, with none, the one on the side facing it). The bot shoots through it, and only
 * what is in view of it can shoot back. Under 12 health the window closes again; at the end too, so
 * the walls stand for the reflexes to take down as usual.
 * A ghast too: walls on a perch one block wide stay up while one is within 64 blocks, and recording
 * 54's bot, on a bridge over the drop with a ghast 19 to 32 blocks off, waited in them 2 minutes at
 * full health, went on one block when its next turn came, was walled in again, and so on three
 * times (6 minutes, 3 blocks). In the tower-ghast-bow stage the bot shot the ghast down (or struck
 * its fireball back through the window: see FireballGuard) in 4 runs of 4; with the window on the
 * side facing the ghast, in 2 of 6.
 */
export async function fightFromCover(c: ReflexCtx, s: Shelter, maxMs = 60_000, threats?: () => Entity[]): Promise<string> {
  const { bot, mcData } = c;
  if (s.type !== 'box') return `No windows in ${s.type === 'hole' ? 'a hole' : 'a pillar'}.`;
  const feet = s.origin;
  const where = `the walls at ${at(feet)}`;
  const sides = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
  let win: Vec3 | undefined;
  let opened = 0;
  const shut = async () => {
    const w = win;
    win = undefined;
    if (!w || bot.blockAt(w)?.boundingBox === 'block') return;
    const item = coverItem(bot, mcData);
    if (item) await placeThroughMob(c, item, w);
    if (bot.blockAt(w)?.boundingBox === 'block') {
      s.sealedAt = Date.now();
      if (s.window?.equals(w)) s.window = undefined;
    }
  };
  const open = async (cell: Vec3): Promise<boolean> => {
    const side = new Vec3(cell.x - feet.x, 0, cell.z - feet.z);
    // Lava outside it comes in through the window.
    if ([side, new Vec3(0, 1, 0), new Vec3(0, -1, 0)].some((d) => isLava(bot.blockAt(cell.plus(d))))) return false;
    const b = bot.blockAt(cell);
    if (b && b.boundingBox === 'block') {
      await guard(bot.tool.equipForBlock(b, {}), c.signal).catch((err) => {
        if (err instanceof ReflexAborted) throw err;
      });
      await guard(bot.dig(b, true), c.signal).catch((err) => {
        if (err instanceof ReflexAborted) throw err;
      });
    }
    if (bot.blockAt(cell)?.boundingBox === 'block') return false;
    win = cell;
    s.window = cell;
    opened++;
    return true;
  };
  let kills = 0;
  const onDead = (e: Entity) => {
    if (FIREBALLERS.has(e.name ?? '') && e.position.distanceTo(bot.entity.position) < GHAST_SHOT + 8) kills++;
  };
  bot.on('entityDead', onDead);
  const start = Date.now();
  let lastNear = Date.now();
  let lastInView = Date.now();
  let lastHit = 0;
  let lastShot = 0;
  let lastSaid = 0;
  let why = '';
  let shots = 0;
  let movedAt = 0;
  let end = '';
  try {
    while (Date.now() - start < maxMs) {
      const burning = isOnFire(bot);
      if (bot.health < (burning ? WINDOW_SHUT_BURNING : WINDOW_SHUT_HEALTH)) {
        await shut();
        end = `closed the window at ${hp(bot)}${burning ? ', burning' : ''}`;
        break;
      }
      const me = bot.entity.position;
      // Anything that hits up close coming over (a wither skeleton, a piglin): shut the window and stay
      // in. One walked up to a bot shooting from its window and hit it through it, 20 → 12 in 20 s, and
      // its withering drove the bot out of the walls to die. Only what the reflexes count as a threat
      // when they say (a zombified piglin only once it has turned on the bot): one wandering 2 to 4
      // blocks off had a test bot's window shut 83 times in 18 minutes with blazes about, none shot at.
      // Nor a tiny or small magma cube, hit with the sword if it comes to the window (see smallCube):
      // the reflex starts the fight with one about, and bench job1254's bot, walled in by a spawner
      // with 8 to 16 blazes round it and a small magma cube 7 to 8 blocks off, ended it at once 89
      // times in 7 minutes (85 with no window opened), a rod lying 4 blocks off all the while.
      const hostileNow = threats ? new Set(threats()) : undefined;
      const walker = Object.values(bot.entities).find(
        (e) => e !== bot.entity && (hostileNow ? hostileNow.has(e) : isHostile(e, mcData)) && !FIREBALLERS.has(e.name ?? '') && !smallCube(e) && e.position.distanceTo(me) < WINDOW_WALKER,
      );
      if (walker) {
        await shut();
        end = `closed the window: a ${walker.name} ${Math.round(walker.position.distanceTo(me))} blocks off`;
        break;
      }
      const blazes = coverTargets(bot, Boolean(s.perch));
      if (blazes.length) lastNear = Date.now();
      else if (Date.now() - lastNear > 8000) {
        end = `no blaze within ${s.perch ? PERCH_BLAZE_SHOT : 24} blocks or ghast within ${GHAST_SHOT} for 8 s`;
        break;
      }
      const inView = blazes.filter((e) => canSee(bot, e));
      if (Date.now() - lastSaid > 3000) {
        lastSaid = Date.now();
        log.debug(`cover-fight: window ${win ? `${at(win)} (${why})` : 'none'}; ${blazes.map((e) => { const v = e.position.minus(me); return `${e.name} ${v.x.toFixed(0)},${v.y.toFixed(0)},${v.z.toFixed(0)}${inView.includes(e) ? ' seen' : ''}`; }).join('; ') || 'nothing near'}`);
      }
      // A ghast floats about out of view and back again: twice as long for one as for a blaze.
      const blind = blazes.every((e) => e.name === 'ghast') ? 30_000 : 15_000;
      if (inView.length) lastInView = Date.now();
      else if (Date.now() - lastInView > blind) {
        end = `no blaze or ghast in view from the window for ${blind / 1000} s`;
        break;
      }
      const cube = Object.values(bot.entities).find((e) => smallCube(e) && !isDying(e) && e.position.distanceTo(me) < 5 && reachTo(bot, e) <= 2.9 && canSee(bot, e));
      const close = inView.filter((e) => reachTo(bot, e) <= 2.9)[0] ?? cube;
      if (close) {
        if (Date.now() - lastHit > 650) {
          const sword = bestWeapon(bot);
          if (sword && bot.heldItem?.name !== sword.name) await guard(bot.equip(sword, 'hand'), c.signal).catch(() => {});
          await guard(bot.lookAt(close.position.offset(0, (close.height ?? 1.8) / 2, 0), true), c.signal);
          bot.attack(close);
          lastHit = Date.now();
        }
      } else {
        // The window that would see the nearest blaze or ghast: a wall block at eye height, or at the
        // feet for one far below, with a line from the eye through it to the mob and nothing else in
        // the way (moved at most every 3 s). With none, the window on the side facing the nearest.
        // Facing alone was not enough for a ghast: one 20 blocks off and 10 up or down is out of the
        // view from that window while it floats about, and a stage bot opened three windows on one
        // and shot none before giving up.
        const near = [...blazes].sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me));
        if (near.length && (!win || !inView.length) && Date.now() - movedAt > 3000) {
          const cells = [...sides.map((d) => feet.plus(d).offset(0, 1, 0)), ...sides.map((d) => feet.plus(d))];
          let pick: Vec3 | undefined;
          for (const t of near) if ((pick = cells.find((cell) => seesThrough(bot, t, cell)))) break;
          why = pick ? 'line' : win ? why : 'facing';
          if (!pick && !win) {
            const dx = near[0]!.position.x - (feet.x + 0.5);
            const dz = near[0]!.position.z - (feet.z + 0.5);
            pick = feet.plus([...sides].sort((a, b) => b.x * dx + b.z * dz - (a.x * dx + a.z * dz))[0]!).offset(0, 1, 0);
          }
          if (pick && !win?.equals(pick)) {
            movedAt = Date.now();
            await shut();
            // The time out of view counts from the window open (cutting one by hand takes seconds).
            if (await open(pick)) lastInView = Date.now();
          }
        }
        const shoot = inView.sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me))[0];
        if (shoot && Date.now() - lastShot > 1200) {
          const l = launcher(skillCtx(c, 5000));
          // Out of arrows and snowballs (the last thrown): nothing more to do from the window.
          if (!l || l.item === 'egg') {
            end = 'nothing left to shoot or throw';
            break;
          }
          lastShot = Date.now();
          const hit = await shootMoving(skillCtx(c, 5000), shoot, new Vec3(0, (shoot.height ?? 1.8) / 2, 0)).catch((err) => {
            if (c.signal.aborted) throw err;
            return false;
          });
          if (hit) shots++;
        }
      }
      await sleep(100, c.signal);
    }
    if (!end) end = `stopped after ${Math.round(maxMs / 1000)} s`;
    await shut();
  } finally {
    bot.removeListener('entityDead', onDead);
  }
  return `Fought blazes and ghasts from ${where} through a window in them (${opened} opened, ${shots} shots): ${kills} killed; ${end} (${hp(bot)}).`;
}

/**
 * A blaze in reach of a wall block of the shelter, seen through it with that block gone: the blaze
 * and that block (the window already open first). With a sword alone, as a player in a box by a
 * spawner hits the blazes that drift up to it through a gap, and closes it again.
 */
export function strikeTarget(bot: Bot, s: Shelter, open?: Vec3): { e: Entity; cell: Vec3 } | undefined {
  if (s.type !== 'box') return undefined;
  const me = bot.entity.position;
  const inReach = (e: Entity) => e.isValid !== false && !isDying(e) && e.position.distanceTo(me) < 5 && reachTo(bot, e) <= STRIKE_REACH;
  const blazes = Object.values(bot.entities).filter((e) => e.name === 'blaze' && inReach(e));
  // A tiny or small magma cube by the walls: one hit, rather than the windows kept shut for it (see smallCube).
  const cubes = Object.values(bot.entities).filter((e) => smallCube(e) && inReach(e));
  if (!blazes.length && !cubes.length) return undefined;
  const sides = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
  const cells = [...(open ? [open] : []), ...sides.map((d) => s.origin.plus(d).offset(0, 1, 0)), ...sides.map((d) => s.origin.plus(d))];
  // The most hurt first, then the nearest: blazes about a spawner never despawn, and hits spread over a
  // dozen of them killed none (a stage bot's 17 swings fell on 13 blazes in 5 minutes, no kill).
  blazes.sort((a, b) => (mobHealth(bot, a) ?? 20) - (mobHealth(bot, b) ?? 20) || reachTo(bot, a) - reachTo(bot, b));
  // Never the spawner's cage, when the walls stand against it.
  const ok = cells.filter((p) => bot.blockAt(p)?.name !== 'spawner');
  for (const e of [...blazes, ...cubes]) for (const cell of ok) if (seesThrough(bot, e, cell)) return { e, cell };
  return undefined;
}

/** A mob's health as the server shares it (its entity data), when known. */
export function mobHealth(bot: Bot, e: Entity): number | undefined {
  const keys = (bot.registry?.entitiesByName?.[e.name ?? ''] as { metadataKeys?: string[] } | undefined)?.metadataKeys;
  const v = (e.metadata as unknown[] | undefined)?.[keys ? keys.indexOf('health') : 9];
  return typeof v === 'number' ? v : undefined;
}

/** A sword's swing charged full (an iron or diamond sword: 1.6 a second, 12.5 ticks), with a margin. */
const SWING_CHARGE_MS = 700;

/** How far a blaze can be (eye to the nearest point of it) to be hit through a window: vanilla's 3, less a margin. */
export const STRIKE_REACH = 2.9;

/**
 * With no bow: from inside walls, a window opened only at a blaze in reach through it, the blaze hit
 * until it dies or drifts off, and the window shut again; then the next. Blazes that don't see the
 * bot behind its walls don't shoot it, and those that spawn by a spawner the walls stand beside come
 * within reach of them. In the open, a bot with only a sword ran from four blazes by a spawner, and
 * walled in 14 blocks away, where none came near; it died there with no rods, 13 blazes about.
 */
export async function strikeFromCover(c: ReflexCtx, s: Shelter, maxMs = 60_000, threats?: () => Entity[]): Promise<string> {
  const { bot, mcData } = c;
  if (s.type !== 'box') return `No windows in ${s.type === 'hole' ? 'a hole' : 'a pillar'}.`;
  let win: Vec3 | undefined;
  let opened = 0;
  let swings = 0;
  let crits = 0;
  // True once the window is shut (or none is open). One it could not shut stays the window, struck
  // through and tried again, not left behind for another (see placeThroughMob).
  const shut = async (): Promise<boolean> => {
    const w = win;
    if (!w || bot.blockAt(w)?.boundingBox === 'block') {
      win = undefined;
      return true;
    }
    const item = coverItem(bot, mcData);
    if (item) await placeThroughMob(c, item, w);
    const done = bot.blockAt(w)?.boundingBox === 'block';
    if (done) {
      win = undefined;
      s.sealedAt = Date.now();
      if (s.window?.equals(w)) s.window = undefined;
    } else s.window = w;
    log.debug(`strike: ${done ? 'shut' : 'could not shut'} ${at(w)} (${buildBlockCount(bot)} blocks to build with)`);
    return done;
  };
  const open = async (cell: Vec3): Promise<boolean> => {
    // Not without a block to shut it with: a camp bot with none left opened windows at three blazes
    // in its blaze test, shut none of them, and burned to death in its walls as blazes shot in.
    if (!coverItem(bot, mcData)) return false;
    const side = new Vec3(cell.x - s.origin.x, 0, cell.z - s.origin.z);
    if ([side, new Vec3(0, 1, 0), new Vec3(0, -1, 0)].some((d) => isLava(bot.blockAt(cell.plus(d))))) return false;
    const b = bot.blockAt(cell);
    if (b?.name === 'spawner') return false;
    if (b && b.boundingBox === 'block') {
      await guard(bot.tool.equipForBlock(b, {}), c.signal).catch((err) => {
        if (err instanceof ReflexAborted) throw err;
      });
      await guard(bot.dig(b, true), c.signal).catch((err) => {
        if (err instanceof ReflexAborted) throw err;
      });
    }
    if (bot.blockAt(cell)?.boundingBox === 'block') return false;
    win = cell;
    s.window = cell;
    opened++;
    log.debug(`strike: opened ${at(cell)} (${cell.y > s.origin.y ? 'head' : 'feet'} height, ${buildBlockCount(bot)} blocks to build with)`);
    const sword = bestWeapon(bot);
    if (sword && bot.heldItem?.name !== sword.name) {
      await guard(bot.equip(sword, 'hand'), c.signal).catch(() => {});
      swordAt = Date.now();
    }
    return true;
  };
  let kills = 0;
  const onDead = (e: Entity) => {
    if (e.name === 'blaze' && e.position.distanceTo(bot.entity.position) < 6) kills++;
  };
  bot.on('entityDead', onDead);
  // Between swings, the shield up at the nearest blaze that sees in, as a player at a window does: a
  // blaze hit is knocked out of reach and shoots in from there (a stage bot's hit took one from 2.0
  // to 3.1, out of reach, and the window was shut after one swing, again and again).
  const shield = new ShieldGuard(bot);
  const start = Date.now();
  let lastTarget = Date.now();
  let lastNear = Date.now();
  let lastHit = 0;
  let swordAt = 0;
  let end = '';
  try {
    while (Date.now() - start < maxMs) {
      // Alight is no reason to shut it while health holds: the fire burns out as soon in the walls.
      if (bot.health < 10 || (isOnFire(bot) && bot.health < 14)) {
        shield.lower();
        await shut();
        end = `closed the window at ${hp(bot)}${isOnFire(bot) ? ', alight' : ''}`;
        break;
      }
      const me = bot.entity.position;
      const hostileNow = threats ? new Set(threats()) : undefined;
      // Not a tiny or small magma cube: struck through the window like a blaze (see strikeTarget).
      const walker = Object.values(bot.entities).find(
        (e) => e !== bot.entity && (hostileNow ? hostileNow.has(e) : isHostile(e, mcData)) && !FIREBALLERS.has(e.name ?? '') && !smallCube(e) && e.position.distanceTo(me) < WINDOW_WALKER,
      );
      if (walker) {
        shield.lower();
        await shut();
        end = `closed the window: a ${walker.name} ${Math.round(walker.position.distanceTo(me))} blocks off`;
        break;
      }
      if (Object.values(bot.entities).some((e) => e.name === 'blaze' && e.position.distanceTo(me) < 16)) lastNear = Date.now();
      else if (Date.now() - lastNear > 10_000) {
        end = 'no blaze within 16 blocks for 10 s';
        break;
      }
      const t = strikeTarget(bot, s, win);
      if (t) {
        lastTarget = Date.now();
        if (!win?.equals(t.cell)) {
          if (!(await shut()) || !(await open(t.cell))) {
            await sleep(300, c.signal);
            continue;
          }
        }
        // The sword back in hand after the pickaxe (the window) or a block (shutting one): its swing
        // charges up again from nothing, as the server counts it, and a hit before then is a fifth as
        // hard (a stage bot's first hit through each new window took a blaze from 20 to 18.8).
        const sword = bestWeapon(bot);
        if (sword && bot.heldItem?.name !== sword.name) {
          await guard(bot.equip(sword, 'hand'), c.signal).catch(() => {});
          swordAt = Date.now();
        }
        const charged = Date.now() - Math.max(lastHit, swordAt) > SWING_CHARGE_MS;
        if (charged && canSee(bot, t.e) && reachTo(bot, t.e) <= STRIKE_REACH) {
          shield.lower();
          await guard(bot.lookAt(t.e.position.offset(0, (t.e.height ?? 1.8) / 2, 0), true), c.signal);
          const was = mobHealth(bot, t.e);
          // Under the roof a jump bumps the head at once and the fall starts: a hit then is critical.
          const roofed = bot.blockAt(s.origin.offset(0, 2, 0))?.boundingBox === 'block' && bot.entity.position.floored().equals(s.origin);
          const crit = roofed && reachTo(bot, t.e) <= STRIKE_REACH - 0.15 && (await guard(jumpHit(bot, t.e), c.signal));
          if (!crit) {
            if (!canSee(bot, t.e) || reachTo(bot, t.e) > STRIKE_REACH) {
              await sleep(100, c.signal);
              continue;
            }
            bot.attack(t.e);
          }
          lastHit = Date.now();
          swings++;
          if (crit) crits++;
          log.debug(`strike: swing ${swings}${crit ? ' (jump)' : ''} at blaze #${t.e.id} (health ${was ?? '?'}), reach ${reachTo(bot, t.e).toFixed(2)}, ${(t.e.position.y - me.y).toFixed(1)} up (${hp(bot)})`);
          const hit = t.e;
          setTimeout(() => log.debug(`strike: blaze #${hit.id} health ${was ?? '?'} → ${hit.isValid === false ? 'dead' : (mobHealth(bot, hit) ?? '?')}`), 400);
        } else if (Date.now() - lastHit > 150) shield.raise(t.e);
      } else if (win) {
        // Knocked back just out of reach: it comes in again as often as not. Shield up at it for up
        // to 4 s; none that close, or longer than that, shut the window before the others see in.
        const back = Object.values(bot.entities)
          .filter((e) => e.name === 'blaze' && reachTo(bot, e) <= 4.5 && canSee(bot, e))
          .sort((a, b) => reachTo(bot, a) - reachTo(bot, b))[0];
        if (back && Date.now() - lastTarget < 4000) shield.raise(back);
        else if (Date.now() - lastTarget <= 1500) {
          // Till it shuts, the shield at the window all the same: blazes farther off see in through
          // it and shoot (a stage bot was set alight through an open window, no blaze in reach).
          const far = Object.values(bot.entities)
            .filter((e) => e.name === 'blaze' && e.position.distanceTo(me) < 24 && canSee(bot, e))
            .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me))[0];
          shield.raise(far ?? { position: win.offset(0.5, 0, 0.5), height: 1 });
        } else {
          const near = Object.values(bot.entities).filter((e) => e.name === 'blaze' && e.position.distanceTo(me) < 6).map((e) => reachTo(bot, e).toFixed(1));
          log.debug(`strike: none in reach for ${((Date.now() - lastTarget) / 1000).toFixed(1)} s (blazes within 6 at reach ${near.join(', ') || '-'}): shutting ${at(win)}`);
          shield.lower();
          await shut();
        }
      }
      await sleep(100, c.signal);
    }
    if (!end) end = `stopped after ${Math.round(maxMs / 1000)} s`;
    shield.lower();
    await shut();
  } finally {
    shield.lower();
    bot.removeListener('entityDead', onDead);
  }
  return `Struck at blazes from ${`the walls at ${at(s.origin)}`} through a window opened at each in reach (${opened} opened, ${swings} swings, ${crits} of them jumping): ${kills} killed; ${end} (${hp(bot)}).`;
}

/**
 * Jump and hit `e` as the fall starts (a critical hit, half as hard again: an iron sword's 6 is 9, three
 * hits to a blaze, not four), as a player under a two-high roof does: the head bumps it at once, so
 * the fall comes a tick after the jump. False when it never fell in reach (the caller hits plainly).
 */
export function jumpHit(bot: Bot, e: Entity): Promise<boolean> {
  return new Promise((resolve) => {
    let ticks = 0;
    const me = bot.entity as unknown as { onGround: boolean; velocity: Vec3 };
    const finish = (hit: boolean) => {
      bot.removeListener('physicsTick', tick);
      bot.setControlState('jump', false);
      resolve(hit);
    };
    const tick = () => {
      ticks++;
      if (ticks >= 2) bot.setControlState('jump', false);
      if (ticks >= 2 && !me.onGround && me.velocity.y < 0) {
        bot.removeListener('physicsTick', tick);
        // After this tick's position goes out (off the ground, falling): what the server judges by.
        setImmediate(() => {
          const ok = e.isValid !== false && reachTo(bot, e) <= STRIKE_REACH && canSee(bot, e);
          if (ok) bot.attack(e);
          finish(ok);
        });
      } else if (ticks > 10 || (ticks > 3 && me.onGround)) finish(false);
    };
    bot.setControlState('jump', true);
    bot.on('physicsTick', tick);
  });
}

/** Whether the bot's eye would see `e` (where canSee looks) with the wall block at `cell` gone. */
function seesThrough(bot: Bot, e: Entity, cell: Vec3): boolean {
  const eye = bot.entity.position.offset(0, 1.62, 0);
  const target = e.position.offset(0, (e.height ?? 1.8) * 0.8, 0);
  const dist = eye.distanceTo(target);
  type Iter = { intersect: (shapes: unknown, at: Vec3) => unknown };
  const world = bot.world as unknown as { raycast: (from: Vec3, dir: Vec3, range: number, match: (b: Block, it: Iter) => boolean) => Block | null };
  try {
    // With a matcher, the ray stops at the first block it says yes to (air too): the shapes are its job.
    return !world.raycast(eye, target.minus(eye).normalize(), dist, (b, it) => !b.position.equals(cell) && Boolean(it.intersect(b.shapes, b.position)));
  } catch {
    return false;
  }
}

/**
 * Put a block in a wall cell of the shelter, hitting out of the way any mob that stands in it (a
 * blaze hovering in a window), as a player does: the hits (up to six tries). A blaze that stayed in
 * a window kept it open after a fight from the walls, a fireball left fire in the cell, and the bot,
 * at 11 health, burned to death through it in 17 s with no reflex acting. Another drifted into a
 * window the strike reflex was shutting: the block could not go in, the window was left open, and
 * the mend reflex tried the cell every 5 s for 25 s, a blaze 1.5 blocks off shooting the bot from
 * 20 health to dead through it.
 */
async function placeThroughMob(c: ReflexCtx, item: string, w: Vec3, rethrow = false): Promise<number> {
  const { bot } = c;
  let hits = 0;
  for (let i = 0; i < 6; i++) {
    if (bot.blockAt(w)?.boundingBox === 'block') break;
    const mob = blockedByEntity(bot, w);
    if (mob && mob !== bot.entity) {
      const eye = bot.entity.position.offset(0, 1.62, 0);
      const weapon = bestWeapon(bot);
      if (eye.distanceTo(mob.position.offset(0, (mob.height || 1.8) / 2, 0)) <= 3.6 && !spareMob(bot, mob)) {
        if (weapon && bot.heldItem?.name !== weapon.name) await guard(bot.equip(weapon, 'hand'), c.signal).catch(() => {});
        await guard(bot.lookAt(mob.position.offset(0, (mob.height || 1.8) / 2, 0), true), c.signal);
        bot.attack(mob);
        hits++;
      }
      await waitUntil(c, () => !blockedByEntity(bot, w), 600);
      continue;
    }
    try {
      await placeAt(skillCtx(c, 3000), item, w);
      break;
    } catch (err) {
      if (err instanceof ReflexAborted || (rethrow && i === 5)) throw err;
      if (i === 5) break;
      await waitUntil(c, () => false, 250);
    }
  }
  return hits;
}

/**
 * Put back the wall block of a window left open in a box shelter (the window fight was cut short by
 * another reflex): blazes go on shooting in through it. A bot whose window fight gave way to a fight
 * stood in its walls with the window open, waiting for calm, and was shot alight through it from 14
 * health to dead in 30 s.
 */
export async function shutWindow(c: ReflexCtx, s: Shelter): Promise<string> {
  const { bot, mcData } = c;
  const w = s.window;
  if (!w) return 'No window open.';
  if (bot.blockAt(w)?.boundingBox !== 'block') {
    const item = coverItem(bot, mcData);
    if (!item) {
      s.window = undefined;
      return `Nothing to shut the window at ${at(w)} with.`;
    }
    const hits = await placeThroughMob(c, item, w, true);
    if (hits && bot.blockAt(w)?.boundingBox === 'block') {
      s.window = undefined;
      s.sealedAt = Date.now();
      return `Hit a mob out of the window in the walls at ${at(w)} (${hits} hit${hits === 1 ? '' : 's'}) and shut it (${hp(bot)}).`;
    }
  }
  if (bot.blockAt(w)?.boundingBox !== 'block') return `Could not shut the window at ${at(w)}.`;
  s.window = undefined;
  s.sealedAt = Date.now();
  return `Shut the window in the walls at ${at(w)} (${hp(bot)}).`;
}

/** Dig the pillar back down from the top (getting the blocks back), or step off it if that's slow. */
async function climbDown(c: ReflexCtx, s: Shelter): Promise<string> {
  const { bot } = c;
  if (bot.entity.position.y < s.origin.y + 0.5) return `Off the pillar at ${at(s.origin)}; it is still standing.`;
  let dug = 0;
  for (let y = s.cover.y; y >= s.origin.y; y--) {
    const cell = new Vec3(s.origin.x, y, s.origin.z);
    const b = bot.blockAt(cell);
    const p = bot.entity.position;
    if (!b || b.boundingBox !== 'block') continue;
    const onIt = Math.abs(p.x - (cell.x + 0.5)) < 0.9 && Math.abs(p.z - (cell.z + 0.5)) < 0.9 && p.y >= y + 0.9 && p.y < y + 1.5;
    if (!onIt || fastestDigMs(bot, b) > 2000) break;
    await guard(bot.tool.equipForBlock(b, {}), c.signal).catch(() => {});
    await guard(bot.dig(b, true), c.signal);
    dug++;
    await waitUntil(c, () => bot.entity.onGround && bot.entity.position.y < y + 0.5, 1500);
  }
  if (bot.entity.position.y > s.origin.y + 0.5) {
    // Off the side, as a player steps off: a drop of 3 costs nothing, and more only a little health.
    // The pathfinder counts its drop limit (3) to the block landed on, not to the feet, so it never
    // steps off a pillar three high on its own: a test bot up one from a piglin pack, with no pickaxe
    // to dig it, went out sideways along its top instead, and the fight took over up there.
    // And at a walk: the pathfinder sprint-jumps where a jump reaches the path, and a jump off the top
    // made it a fall of 4, a health point, in 3 of 8 test runs.
    const m = bot.pathfinder.movements as unknown as { maxDropDown: number; allowSprinting: boolean } | undefined;
    const drop = Math.round(bot.entity.position.y) - s.origin.y;
    const old = m?.maxDropDown;
    const sprint = m?.allowSprinting;
    if (m && old !== undefined && drop + 1 > old && (drop <= 3 || bot.health - (drop - 3) >= 12)) m.maxDropDown = drop + 1;
    if (m) m.allowSprinting = false;
    // No jump at all while still up there: walking, it walk-jumps where the straight line will not do,
    // and a test bot so jumped off the top, a fall of 4.3 blocks, a health point. Its own physics-tick
    // hook comes after the pathfinder's, so jump is off for the tick the game steps next, and so is the
    // jump the key queued when it went down: mineflayer queues one each time the key is pressed and
    // jumps on it even with the key let go, and with the key alone let go, 5 of 13 test bots still
    // jumped off. Only at the top's height: down on ground higher than the pillar's foot, a step up may
    // still want a jump.
    const top = bot.entity.position.y;
    const noJump = () => {
      if (bot.entity.position.y <= top - 0.5) return;
      bot.setControlState('jump', false);
      (bot as unknown as { jumpQueued?: boolean }).jumpQueued = false;
    };
    bot.on('physicsTick', noJump);
    try {
      await gotoGoal(skillCtx(c, 15_000), new goals.GoalNear(s.origin.x, s.origin.y, s.origin.z, 2), 15_000);
    } catch (err) {
      // Down all the same (a bolt's knock-back finished the step), the walk stopped after: say so.
      if (bot.entity.position.y < s.origin.y + 0.5) return `Off the pillar at ${at(s.origin)}, the walk stopped on the ground (${(err as Error).message}).`;
      return `Could not get down from the pillar at ${at(s.origin)} (${(err as Error).message}).`;
    } finally {
      bot.removeListener('physicsTick', noJump);
      if (m && old !== undefined) m.maxDropDown = old;
      if (m && sprint !== undefined) m.allowSprinting = sprint;
    }
    return `Stepped down off the pillar at ${at(s.origin)}${dug ? ` (dug ${dug} of its blocks back)` : ''}; the rest of it is still standing.`;
  }
  return `Came down from the pillar at ${at(s.origin)} and took its blocks back.`;
}

/**
 * Out of the dragon's breath: walk straight away from the middle of the cloud to a few blocks past
 * its edge (it costs 3-4 health a second; eating or fighting in it is a race the bot loses).
 */
export async function leaveBreath(c: ReflexCtx): Promise<string | undefined> {
  const { bot } = c;
  const cloud = breathAt(bot, 1);
  if (!cloud) return undefined;
  const start = Math.round(bot.health);
  let dug = 0;
  // On the End's arrival platform every way off is a drop of 5 or more, which no walk takes: off its
  // west side, down onto the island toward the middle, a fall of 2 health against 3-4 a second in
  // the breath. A late-chain bot on seed 12345, its call shooting at crystals 69 blocks off, took
  // four hits there in 6 s and died; the reflex could only go round on the platform.
  if (onArrivalPlatform(bot)) {
    await withDrops(bot, () => reflexWalk(c, new goals.GoalNearXZ(88, 0, 3), 6000), 3).catch(() => {});
  } else if (noStepOff(bot)) {
    // Up a column with nowhere to step at this height: down out of it.
    dug = await digOutOfBreath(c);
  } else {
    const from = bot.entity.position.clone();
    const to = outOfCloud(bot, cloud, 3);
    await reflexWalk(c, new goals.GoalNearXZ(Math.round(to.x), Math.round(to.z), 1), 6000).catch(() => {});
    // No way off found (or none taken): down out of it where it stands.
    if (breathAt(bot, 0.3) && bot.entity.position.distanceTo(from) < 1) dug = await digOutOfBreath(c);
  }
  const out = !breathAt(bot, 0.3);
  const how = dug ? `Dug ${dug} block${dug === 1 ? '' : 's'} down ${out ? 'out of' : 'in'}` : out ? 'Stepped out of' : 'Tried to get out of';
  return `${how} the dragon's breath near ${at(cloud.position)} (health ${start} → ${Math.round(bot.health)}/20).`;
}

/**
 * Nowhere to step at this height: every side a wall or a drop of more than 3 blocks (a tower of its
 * own beside a cage, a pillar's top, a one-block hole). A late-chain bot 14 blocks up its tower beside
 * a crystal's cage, the pillar's obsidian on one side, was caught there by a fireball's cloud: the
 * walk out found no way, and it took four hits of 4 in 4 s and died.
 */
export function noStepOff(bot: Bot): boolean {
  const feet = bot.entity.position.floored();
  const free = (p: Vec3) => bot.blockAt(p)?.boundingBox !== 'block';
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
    const cell = feet.offset(dx, 0, dz);
    if (!free(cell) || !free(cell.offset(0, 1, 0))) continue;
    for (let d = 1; d <= 4; d++) if (!free(cell.offset(0, -d, 0))) return false;
  }
  return true;
}

/**
 * Dig straight down out of the breath, a block at a time, each a drop of one block onto the next,
 * while a cloud is about the feet or head (a cloud below the feet only gets closer): 4 blocks at
 * most. Nothing slow to dig (obsidian, bedrock). A block with a gap under it only where the fall
 * leaves 4 health (the breath takes 3-4 a second): a late-chain bot on a tower by a cage, its lower
 * blocks broken by the dragon flying through, stood in the cloud on the top trying to get out,
 * this dig refused by the 6-block gap under it, and was killed there. Never over the void or lava.
 * How many it dug.
 */
async function digOutOfBreath(c: ReflexCtx): Promise<number> {
  const { bot } = c;
  let dug = 0;
  while (dug < 4 && !c.signal.aborted) {
    const cloud = breathAt(bot, 0.3);
    if (!cloud || cloud.position.y < bot.entity.position.y - 0.5) break;
    const feet = bot.entity.position.floored();
    const under = bot.blockAt(feet.offset(0, -1, 0));
    if (!under || under.boundingBox !== 'block' || !bot.canDigBlock(under) || fastestDigMs(bot, under) > 1500) break;
    const drop = bot.blockAt(feet.offset(0, -2, 0))?.boundingBox === 'block' ? 1 : dropIfDug((p) => bot.blockAt(p), bot.entity.position, under.position);
    if (drop === 0 || fallCost(drop) > bot.health - 4) break;
    const y = bot.entity.position.y;
    await guard(bot.tool.equipForBlock(under, {}), c.signal).catch(() => {});
    if (drop > 3) allowDropDig(bot, under.position, 3000);
    try {
      await guard(bot.dig(under, true), c.signal);
    } finally {
      if (drop > 3) allowDropDig(bot);
    }
    // The dig is over before the next physics tick: wait for the fall, not just "on the ground".
    if (!(await waitUntil(c, () => bot.entity.onGround && bot.entity.position.y < y - 0.5, drop > 1 ? 4000 : 1500))) break;
    dug++;
  }
  return dug;
}

/** Blocks to shut a junk hole with, commonest first. */
const COVER = ['cobblestone', 'cobbled_deepslate', 'netherrack', 'dirt', 'stone', 'deepslate', 'andesite', 'diorite', 'granite', 'tuff', 'blackstone', 'basalt'];
const SIDES = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];

/**
 * Where to dig a hole for junk beside the bot, behind it first: a cell beside the feet open to toss
 * through, and the two blocks under it solid, quick to dig (no harder than deepslate, with a pickaxe
 * for what needs one) and safe to dig (no lava or water let in). The bottom cell is returned. Two
 * down, under a block put back over it, a stack is out of a player's pickup reach (half a block
 * below the feet), walked over or not.
 */
export function junkHoleSpot(bot: Bot, cutOpening = false): Vec3 | undefined {
  const feet = bot.entity.position.floored();
  const back = new Vec3(Math.sin(bot.entity.yaw), 0, Math.cos(bot.entity.yaw));
  const pickaxe = bot.inventory.items().some((i) => i.name.endsWith('_pickaxe'));
  const quick = (p: Vec3) => {
    const b = bot.blockAt(p);
    if (!b || !isStandable(b) || (b.hardness ?? 99) > 3 || (b.hardness ?? 99) < 0) return false;
    // With no pickaxe, by hand only what is quick that way (netherrack 2 s): the block is lost, not
    // wanted. Recording 76's bot, its stone pickaxe just worn out at the foot of a netherrack shaft,
    // could not make sticks for the next one: no slot free and "nothing to drop as junk", 204
    // netherrack in the bag.
    if (b.harvestTools && !pickaxe && (b.hardness ?? 99) > 0.8) return false;
    return digSafety(bot, p).ok;
  };
  // With cutOpening, a side shut at the feet and the head will do too, dug open first (see
  // digJunkHole), unless a falling block over it would come down into the opening.
  const falls = (p: Vec3) => /^(gravel|sand|red_sand|suspicious_\w+|\w+_concrete_powder|pointed_dripstone|anvil)$/.test(bot.blockAt(p)?.name ?? '');
  const openable = (side: Vec3) =>
    quick(side) && (isPassable(bot.blockAt(side.offset(0, 1, 0))) || quick(side.offset(0, 1, 0))) && !falls(side.offset(0, 2, 0));
  // A floor under the hole for the junk to lie on, not a cave it falls on into, to be come upon
  // again when the bot digs down there.
  const floored = (bottom: Vec3) => isStandable(bot.blockAt(bottom.offset(0, -1, 0)));
  const sides = [...SIDES].sort((a, b) => b.dot(back) - a.dot(back));
  // Cut into a shaft's wall, two blocks out: the bot digs on down the shaft past the hole, and an
  // item is picked up through rock, a block or so to the side. Recording 53's bot dropped the same
  // 14 leaf litter three times in a minute, beside its shaft, digging down past each hole.
  if (cutOpening && !sides.some((d) => isPassable(bot.blockAt(feet.plus(d))))) {
    for (const d of sides) {
      const near = feet.plus(d);
      const far = near.plus(d);
      if (!openable(near) || !(isPassable(bot.blockAt(far)) || openable(far))) continue;
      const bottom = far.offset(0, -2, 0);
      if (quick(far.offset(0, -1, 0)) && quick(bottom) && floored(bottom)) return bottom;
    }
  }
  for (const d of sides) {
    const side = feet.plus(d);
    if (!isPassable(bot.blockAt(side)) && !(cutOpening && openable(side))) continue;
    const bottom = side.offset(0, -2, 0);
    if (quick(side.offset(0, -1, 0)) && quick(bottom) && floored(bottom)) return bottom;
  }
  return undefined;
}

/** Dig the junk hole and say how to shut it again, or undefined if there is no room for one. */
export async function digJunkHole(ctx: SkillContext): Promise<JunkHole | undefined> {
  const { bot } = ctx;
  // No open side (a 1x1 shaft): cut an opening into the wall at the feet and the head first, as a
  // player cuts a niche. Recording 43's bot, at the foot of its shaft with no slot free, failed at 5
  // gravel in 1 s, "There are no defined chest locations!", with 63 cobbled deepslate in its bag.
  const at = junkHoleSpot(bot) ?? junkHoleSpot(bot, true);
  if (!at) return undefined;
  // The opening at the feet and the head: the cells between the bot and the hole (two out from a
  // shaft), then over the hole itself.
  const feet = bot.entity.position.floored();
  const out = Math.max(Math.abs(at.x - feet.x), Math.abs(at.z - feet.z));
  const step = new Vec3(Math.sign(at.x - feet.x), 0, Math.sign(at.z - feet.z));
  const opening: Vec3[] = [];
  for (let k = 1; k < out; k++) opening.push(feet.plus(step.scaled(k)), feet.plus(step.scaled(k)).offset(0, 1, 0));
  opening.push(at.offset(0, 2, 0), at.offset(0, 3, 0));
  for (const p of opening) if (!isPassable(bot.blockAt(p))) await digAt(ctx, p);
  const top = at.offset(0, 1, 0);
  await digAt(ctx, top);
  await digAt(ctx, at);
  return {
    at,
    cover: async () => {
      const name = COVER.find((n) => countItem(bot, n) > 0);
      if (name) await placeAt(ctx, name, top);
    },
  };
}
