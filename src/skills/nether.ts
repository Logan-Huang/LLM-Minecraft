// The Nether: finding a fortress and fighting blazes for their rods, the way a player does it: pick a
// direction and keep to it, look out for the dark red bricks, then camp by the blaze spawner.

import pathfinderPkg from 'mineflayer-pathfinder';
import type { Entity } from 'prismarine-entity';
import type { Bot } from 'mineflayer';
import { claim } from '../bot/claims.js';
import { blockInSight, markFortressDone } from '../bot/sightings.js';
import { allowDropDig } from '../bot/digGuard.js';
import { ownWallAt, ownWallsNear } from '../bot/ownWalls.js';
import { zonesToAvoid } from '../bot/danger.js';
import { countItem } from '../bot/inventory.js';
import { dimensionOf } from '../goals/curriculum.js';
import { log } from '../log/logger.js';
import { craftItem, eat, fightEntity } from './base.js';
import { launcher } from './end.js';
import { angryPiglins, canSee, crowdEntities, cubeSize, describeCrowd, feetCell, isOnFire, netherCrowd, seals } from '../reflex/senses.js';
import { adoptHole, CAMP_MS, campWalls, handOverShelter, shelterOf, walkingCovered, walkingToCamp } from '../reflex/index.js';
import { boxPlan, shelterPlan } from '../reflex/behaviours.js';
import { clearShot } from '../bot/combat.js';
import { restUp } from './survival.js';
import { abortable, blockIds, checkAbort, gotoGoal, isPlaceableAt, sleepCtx, timeLeft, walkUntil, withDrops } from './helpers.js';
import { Vec3 } from 'vec3';
import { placeAt } from './base.js';
import { buildBlock, buildBlockCount, COMPASS, COMPASS_ORDER, FILLER_BLOCKS, digAt, digSafety, digTowards, facing, fmt, heading, openSafety, passable, pickUpNearby, pillarStep, stairStep, standable, stepAhead, tunnel } from './progression.js';
import { SkillError, type SkillContext, type SkillDef } from './types.js';

const { goals } = pathfinderPkg;

/** Blocks only a nether fortress is built of (bastions are blackstone, ruined portals stone and obsidian). */
const FORTRESS_BLOCKS = ['nether_bricks', 'nether_brick_fence', 'nether_brick_stairs', 'cracked_nether_bricks', 'chiseled_nether_bricks'];
/** Farther than this from the nearest fortress floor, killBlazes is not at the fortress yet: over to it first. */
const OFF_FORTRESS = 16;
/**
 * Farther than this, a spawner is not walked to with a crowd of blazes left nearer (see crowdsLeftOf):
 * the bot waits off that crowd for it to despawn and goes back to its spawner (see killBlazes).
 */
export const FAR_SPAWNER = 48;

function inNether(ctx: SkillContext): void {
  const dim = dimensionOf(ctx.bot);
  if (dim !== 'the_nether') throw new SkillError(`Only in the Nether (you are in the ${dim}); go through a nether portal first`);
}

/**
 * How far a player sees in the Nether: its fog closes in at half the view distance, and at most at 96
 * blocks however far the view is set.
 */
export const NETHER_SIGHT = 96;

/**
 * The nearest fortress block in plain sight (see blockInSight). Until the code of 17 December this
 * took the nearest fortress block within 128 blocks, through rock: a player cannot see a fortress
 * inside the netherrack, and recording 86's bot set off for one "in sight" 103 blocks off.
 */
function fortressInSight(ctx: SkillContext, range = NETHER_SIGHT) {
  const { bot } = ctx;
  // Not the parts already walked over without finding a spawner (see killBlazes): finding those
  // again, findFortress stopped at once and killBlazes failed at once, turn after turn.
  const walked = walkedOf(bot).map((w) => w.p);
  const fresh = (p: Vec3) => !walked.some((w) => w.distanceTo(p) < 20);
  return blockInSight(bot, blockIds(ctx, FORTRESS_BLOCKS), range, walked.length ? { keep: fresh } : {});
}


/** Throwaway blocks to stand on or bridge with. */
function filler(ctx: SkillContext) {
  return buildBlock(ctx.bot);
}

/** Blocks to build with, less the stone kept for pickaxes (see buildBlock). */
export function fillerCount(ctx: SkillContext): number {
  return buildBlockCount(ctx.bot);
}

/**
 * The Nether's rock that gives back a block to build with when dug (see FILLER_BLOCKS). Soul soil too:
 * the bench run 3 bot that ran out of blocks on its bridge across a soul sand valley (see rockOnFoot)
 * had dug 19 soul soil on its way there and dropped them as junk.
 */
const NETHER_ROCK = ['netherrack', 'basalt', 'blackstone', 'soul_soil'];
/**
 * What restockFiller digs: that rock, and a fortress's bricks, which give back a nether brick block
 * each (with a pickaxe), as a player out of blocks in a fortress takes them from its walls. Recording
 * 65's bot, down to a handful of blocks by a fortress with 3,494 nether bricks and 42 netherrack
 * within 16 blocks, found no rock to dig, and its legs stopped at "a gap ahead" for minutes.
 */
const RESTOCK_ROCK = [...NETHER_ROCK, 'nether_bricks'];

/** Uses left in all the pickaxes carried. */
export function pickaxeUsesLeft(bot: Bot): number {
  let left = 0;
  for (const i of bot.inventory.items()) {
    if (!i.name.endsWith('_pickaxe')) continue;
    const max = (i as { maxDurability?: number }).maxDurability ?? 0;
    let used = 0;
    try {
      used = Number((i as { durabilityUsed?: number }).durabilityUsed) || 0;
    } catch {
      /* no wear recorded in a form this version knows */
    }
    left += Math.max(0, max - used);
  }
  return left;
}

/**
 * The pickaxe a player would make from what the bag holds, best first, or undefined: three diamonds,
 * iron ingots or cobblestone (cobbled deepslate and blackstone do as well), and the sticks for it from
 * sticks, planks or a log or stem. Failing those, a wooden one from the wood carried: it digs
 * netherrack for blocks and blackstone or stone for a better one. Side run 9's bot, its
 * blackstone laid in bridges on the way back to its portal and its last pickaxe worn out, stood at a
 * gap 75 blocks from the portal with no blocks and 3 planks, 2 logs, 5 warped stems and 2 sticks in
 * the bag, and every call to travelTo went 0 blocks.
 */
export function pickaxeMakings(bot: Bot): string | undefined {
  const n = (re: RegExp) => bot.inventory.items().reduce((c, i) => (re.test(i.name) ? c + i.count : c), 0);
  const sticks = n(/^stick$/) + Math.floor(n(/_planks$/) / 2) * 4 + n(/^(?!mushroom).*_(?:log|stem)$/) * 8;
  if (sticks < 2) return undefined;
  if (n(/^diamond$/) >= 3) return 'diamond_pickaxe';
  if (n(/^iron_ingot$/) >= 3) return 'iron_pickaxe';
  if (n(/^(?:cobblestone|cobbled_deepslate|blackstone)$/) >= 3) return 'stone_pickaxe';
  const planks = n(/_planks$/) + n(/^(?!mushroom).*_(?:log|stem)$/) * 4;
  if (planks >= (n(/^stick$/) >= 2 ? 3 : 5)) return 'wooden_pickaxe';
  return undefined;
}

/**
 * The last pickaxe all but worn out: make the next one now, from what the bag holds, as a player
 * crafts a new one mid-trip rather than dig on by hand. A leg of the search digs 30 blocks or so, and
 * one call some 200: side run 8's iron and diamond pickaxes, 83 uses left on the diamond one, both
 * wore out in one call, and it tunnelled on by hand at a block every 4 s, netherrack giving nothing,
 * with 4 diamonds and the wood for sticks in the bag. Returns what it made, if anything.
 */
export async function keepPickaxe(ctx: SkillContext, below = 48): Promise<string | undefined> {
  const { bot } = ctx;
  if (pickaxeUsesLeft(bot) >= below) return undefined;
  // Not in walls (the reflexes' or a camp) while a few uses are left: in a box one wide the table
  // goes in a nook dug in a wall and is taken up again after the craft, leaving a hole. Recording
  // 72's bot, walled in 8 blocks from a spawner with 14 uses left, made one so, had its walls given
  // up for the hole, walked to camp by the spawner and lost 11 health in the open on the way.
  if (shelterOf(bot) && pickaxeUsesLeft(bot) >= 8) return undefined;
  const make = pickaxeMakings(bot);
  if (!make || timeLeft(ctx) < 15_000) return undefined;
  try {
    if (countItem(bot, 'stick') < 2) await craftItem(ctx, 'stick', 4);
    await craftItem(ctx, make, 1);
    log.debug(`keepPickaxe: made a ${make} (${pickaxeUsesLeft(bot)} uses left in all)`);
    return make;
  } catch (e) {
    checkAbort(ctx);
    log.debug(`keepPickaxe: no ${make}: ${(e as Error).message}`);
    return undefined;
  }
}

/**
 * A block of the shelter the bot is in: one it put there, its cover, or the rock beside its feet and
 * head and over it. Not dug for blocks (see restockFiller): that opens the shelter to what it hid from.
 */
function shelterWall(bot: Bot, p: Vec3): boolean {
  const sh = shelterOf(bot);
  if (!sh) return false;
  if (sh.cover.equals(p) || sh.placed?.some((q) => q.equals(p))) return true;
  const f = feetCell(bot);
  const dy = p.y - f.y;
  return dy >= 0 && dy <= 2 && Math.abs(p.x - f.x) + Math.abs(p.z - f.z) <= 1;
}

/**
 * Low on blocks to bridge with: dig netherrack (or basalt, or blackstone) out of the rock round about,
 * as a player tops up before going on over open lava. Only walls and ceiling, never the floor it
 * stands or walks on (on a bridge that is the bridge); when none is in reach it walks to the nearest
 * rock it can get to. Needs a pickaxe (netherrack dug by hand drops nothing). Returns how many blocks
 * it has now. Side run 1's bot, out of blocks on a basalt island in a lava lake under a fortress
 * bridge, with 5,310 basalt and 962 blackstone within 16 blocks, looked for netherrack only.
 */
export async function restockFiller(ctx: SkillContext, want = 48, ms = 25_000): Promise<number> {
  const { bot } = ctx;
  const ids = RESTOCK_ROCK.map((n) => ctx.mcData.blocksByName[n]?.id).filter((i): i is number => i !== undefined);
  if (!ids.length || !bot.inventory.items().some((i) => i.name.endsWith('_pickaxe'))) return fillerCount(ctx);
  // Where it found no rock it could get to a little while ago (out on a bridge over the lava sea):
  // not again from about here. Recording 33's bot spent two whole turns there, 54 s each, walking at
  // netherrack across the lava and back, with no time left to travel on.
  const here = bot.entity.position.clone();
  const start = fillerCount(ctx);
  await takeWallsBack(ctx, want);
  const dry = noRock.get(bot);
  if (dry && Date.now() - dry.at < 120_000 && dry.pos.distanceTo(here) < 16) return fillerCount(ctx);
  const until = Date.now() + ms;
  const tried: Vec3[] = [];
  let floorDug = false;
  for (let round = 0; round < 6 && fillerCount(ctx) < want && timeLeft(ctx) > 12_000 && Date.now() < until; round++) {
    const feet = bot.entity.position.floored();
    const eye = bot.entity.position.offset(0, 1.62, 0);
    const spots = bot
      .findBlocks({ matching: ids, maxDistance: 32, count: 300 })
      .filter((p) => p.y >= feet.y && digSafety(bot, p).ok && !shelterWall(bot, p))
      .sort((a, b) => a.distanceTo(feet) - b.distanceTo(feet));
    const inReach = spots.filter((p) => eye.distanceTo(p.offset(0.5, 0.5, 0.5)) <= 4.3);
    const t = inReach.length ? undefined : spots.find((p) => tried.every((q) => q.distanceTo(p) > 8));
    if (!inReach.length && (!t || tried.length >= 3)) {
      // Nothing beside or over it to get to: the floor round its feet, as a player out of blocks on a
      // flat of netherrack digs the blocks beside them. Never the block it stands on, only blocks
      // with rock under them (not a bridge over the lava sea), open above, and no lava beside or
      // under (digSafety); once a call. A run at the top of a shore 7 blocks wide, out of blocks with
      // nothing at its own height in reach or on foot, walked 20 blocks and dug nothing.
      const floor = floorDug
        ? []
        : bot
            .findBlocks({ matching: ids, maxDistance: 6, count: 80 })
            .filter(
              (p) =>
                p.y === feet.y - 1 &&
                (p.x !== feet.x || p.z !== feet.z) &&
                eye.distanceTo(p.offset(0.5, 0.5, 0.5)) <= 4.3 &&
                passable(bot.blockAt(p.offset(0, 1, 0))) &&
                standable(bot.blockAt(p.offset(0, -1, 0))) &&
                digSafety(bot, p).ok,
            )
            .sort((a, b) => a.distanceTo(feet) - b.distanceTo(feet));
      if (!floor.length) break;
      floorDug = true;
      log.debug(`restockFiller: no rock beside or over it to get to; the floor round ${fmt(feet)} (${floor.length} blocks)`);
      for (const p of floor.slice(0, Math.max(1, Math.min(24, want - fillerCount(ctx))))) {
        if (timeLeft(ctx) < 10_000) break;
        await digAt(ctx, p).catch(() => {});
      }
      await pickUpNearby(ctx, 5, RESTOCK_ROCK, { noBuild: true }).catch(() => {});
      continue;
    }
    if (!inReach.length && t) {
      // Walk to rock: the nearest, then (if that can't be reached: across lava, say) the nearest
      // somewhere else, up to three places.
      tried.push(t);
      await gotoGoal(ctx, new goals.GoalNear(t.x, t.y, t.z, 2), Math.max(3000, Math.min(15_000, until - Date.now())), { noBuild: true }).catch(() => {});
      continue;
    }
    for (const p of inReach.slice(0, Math.max(1, want - fillerCount(ctx)))) {
      if (timeLeft(ctx) < 10_000) break;
      await digAt(ctx, p).catch(() => {});
    }
    // No blocks put down to get to a drop (up onto a ledge, say): the blocks are what it came for. On
    // recording 76's terrain, copied to a test server, a bot at the lava sea's shore at y 41 went up 5
    // on blocks of its own after rock it had dug over its head, 4 blocks down on the round, and was
    // left there on a perch over the sea with nothing to bridge on from.
    await pickUpNearby(ctx, 5, RESTOCK_ROCK, { noBuild: true }).catch(() => {});
  }
  if (fillerCount(ctx) <= start) noRock.set(bot, { pos: here.clone(), at: Date.now() });
  else noRock.delete(bot);
  return fillerCount(ctx);
}

/** Where restockFiller last came away with nothing, by bot. */
const noRock = new WeakMap<object, { pos: Vec3; at: number }>();

/**
 * The blocks of its own walls left standing in reach (see ownWalls.ts: the reflexes' walls that the
 * agent's code dug its way out of and went on from), at its feet's height and over, never the
 * shelter it is in: dug and picked up, up to `want` blocks in the bag, as a player takes back the
 * blocks they put up before they go for more. Recording 87's bot, walled in on its own bridge four
 * times by ghasts and blazes in sight, left 10 to 12 blocks at each place, and its legs stopped at "a
 * gap ahead" at the bridge's end for 8 minutes, 2 blocks of its walls got back a call. Returns how
 * many blocks it got.
 */
async function takeWallsBack(ctx: SkillContext, want: number): Promise<number> {
  const { bot } = ctx;
  const feet = feetCell(bot);
  const eye = bot.entity.position.offset(0, 1.62, 0);
  const mine = ownWallsNear(bot, eye, 5)
    .filter((p) => p.y >= feet.y && eye.distanceTo(p.offset(0.5, 0.5, 0.5)) <= 4.3 && !shelterWall(bot, p) && digSafety(bot, p).ok)
    .sort((a, b) => a.distanceTo(feet) - b.distanceTo(feet));
  const before = fillerCount(ctx);
  if (!mine.length || before >= want) return 0;
  const names = [...new Set(mine.map((p) => bot.blockAt(p)?.name).filter((n): n is string => !!n))];
  for (const p of mine.slice(0, want - before)) {
    if (timeLeft(ctx) < 10_000) break;
    await digAt(ctx, p).catch(() => {});
  }
  await pickUpNearby(ctx, 5, names, { noBuild: true }).catch(() => {});
  const got = fillerCount(ctx) - before;
  log.debug(`restockFiller: took back ${got} blocks of its own walls round ${fmt(feet)} (${mine.length} in reach)`);
  return got;
}

/**
 * The nearest place on foot with rock to dig for blocks: a search out over the cells the bot can
 * stand in (level, a step up, or a drop of up to 3 through open air), nearest first, for one with
 * `minRock` blocks or more of netherrack, basalt or blackstone in the 5 x 5 round it at feet height
 * and the two above (never the floor). Returns the way there cell by cell, the bot's own first;
 * undefined if none within
 * `maxCells`. Recording 41's bot, out of blocks on a perch 2 over the end of its own bridge across a
 * soul sand valley (111 blocks back to the rock), stood there 7½ minutes: the rock it could see was
 * across the air, and every way it tried meant bridging at its own height.
 *
 * With `toEdge`, where the search ends at the edge of the world the bot has loaded (chunks further
 * off than the server's view distance are not sent) with no rock found, the way to the furthest cell
 * on that edge instead, marked `beyond`: the rock may be further on. A blaze bench bot (run 3 of the
 * bench on the rails commit), out of blocks at the end of its own bridge 200 blocks out across a soul
 * sand valley, found no rock in the 149 cells back along the bridge to the edge of what it had
 * loaded, 148 blocks back, and stood there 15 turns, each search travelling 0 blocks.
 *
 * With `patches`, where no way on foot reaches rock: a way that crosses up to that many gap cells,
 * level with the cell before them, each with a block to be put down as its floor (walkWay does), as a
 * player patches a hole in the bridge behind them with the last stone they carry. Recording 87's
 * bot, out of blocks at the end of its own bridge over the lava sea, stood there 13 minutes, its way
 * back to rock ending 24 blocks back, where its own walls stood beside a hole 3 blocks long in the
 * bridge; the rock it had bridged from lay close to 60 blocks on past them.
 */
export function rockOnFoot(bot: Bot, maxCells = 3000, minRock = 6, toEdge = false, patches = 0): RockWay | undefined {
  const start = feetCell(bot);
  const key = (p: Vec3) => `${p.x},${p.y},${p.z}`;
  // Its own walls left standing (see ownWalls.ts) are no bar: the walk digs through them, a block or
  // two, as a player does through their own. Not one with water or lava against it. Recording 87's bot,
  // out of blocks at the end of its bridge, found "no rock on foot" in the 72 cells back to the walls
  // it had left 70 blocks back on the same bridge, the rock it had bridged from past them.
  const wet = (p: Vec3) => [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, -1]].some(([x, y, z]) => /lava|water/.test(bot.blockAt(p.offset(x!, y!, z!))?.name ?? ''));
  const air = (p: Vec3) => passable(bot.blockAt(p)) || (ownWallAt(bot, p) && !wet(p));
  const canStand = (p: Vec3) => air(p) && air(p.offset(0, 1, 0)) && standable(bot.blockAt(p.offset(0, -1, 0)));
  const rockNear = (c: Vec3) => {
    let n = 0;
    for (let dx = -2; dx <= 2; dx++)
      for (let dz = -2; dz <= 2; dz++)
        for (let dy = 0; dy <= 2; dy++) if (NETHER_ROCK.includes(bot.blockAt(c.offset(dx, dy, dz))?.name ?? '') && ++n >= minRock) return true;
    return false;
  };
  // A gap cell (see `patches`): open for feet and head, no fire in them, its floor a cell a block can
  // go into (air or fire, not water or lava), beside the floor of the cell the bot comes from (a gap
  // cell's too, put down before it).
  const fire = (p: Vec3) => /fire/.test(bot.blockAt(p)?.name ?? '');
  const gapCell = (n: Vec3) => {
    const f = bot.blockAt(n.offset(0, -1, 0));
    return air(n) && air(n.offset(0, 1, 0)) && !fire(n) && !fire(n.offset(0, 1, 0)) && isPlaceableAt(f) && f?.name !== 'water';
  };
  // Out over the cells on foot, nearest first, with up to `budget` gap cells on a way (a cell reached
  // again over fewer of them takes the new way).
  const search = (budget: number) => {
    const prev = new Map<string, Vec3 | undefined>([[key(start), undefined]]);
    const used = new Map<string, number>([[key(start), 0]]);
    const queue: Vec3[] = [start];
    const wayTo = (c: Vec3): RockWay => {
      const way: Vec3[] = [];
      for (let p: Vec3 | undefined = c; p; p = prev.get(key(p))) way.unshift(p);
      return way;
    };
    const reach = (n: Vec3, from: Vec3, u: number) => {
      const k = key(n);
      if (prev.has(k) && (used.get(k) ?? 0) <= u) return;
      prev.set(k, from);
      used.set(k, u);
      queue.push(n);
    };
    // The last cell found beside a column the bot has not loaded (the furthest on foot: cells come in
    // the order of their way's length).
    let edge: Vec3 | undefined;
    for (let i = 0; i < queue.length && i < maxCells; i++) {
      const c = queue[i]!;
      if (i > 0 && rockNear(c)) return { way: wayTo(c), queue, edge, wayTo };
      const u = used.get(key(c)) ?? 0;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        if (!bot.blockAt(c.offset(dx, 0, dz))) edge = c;
        let found = false;
        for (const dy of [0, 1, -1, -2, -3]) {
          const n = c.offset(dx, dy, dz);
          if (dy === 1 && !air(c.offset(0, 2, 0))) continue;
          let clear = true;
          for (let y = n.y + 2; y <= c.y + 1 && clear; y++) clear = air(new Vec3(n.x, y, n.z));
          if (!clear || !canStand(n)) continue;
          reach(n, c, u);
          found = true;
          break;
        }
        if (!found && u < budget && gapCell(c.offset(dx, 0, dz))) reach(c.offset(dx, 0, dz), c, u + 1);
      }
    }
    return { way: undefined, queue, edge, wayTo };
  };
  const plain = search(0);
  if (plain.way) return plain.way;
  if (patches > 0) {
    const over = search(patches);
    if (over.way) {
      const gaps = over.way.filter((c) => !standable(bot.blockAt(c.offset(0, -1, 0))));
      over.way.patched = gaps.length;
      log.debug(`rockOnFoot: no rock on foot from ${fmt(start)} but over ${gaps.length} gap cell${gaps.length === 1 ? '' : 's'} on the way (${gaps.map(fmt).join(', ')}): rock ${over.way.length - 1} steps off`);
      return over.way;
    }
  }
  const { queue, edge, wayTo } = plain;
  const far = queue.reduce((a, b) => (b.distanceTo(start) > a.distanceTo(start) ? b : a), start);
  log.debug(`rockOnFoot: no rock on foot from ${fmt(start)}: ${Math.min(queue.length, maxCells)} cells, the furthest ${fmt(far)}${edge ? `, the edge of what it has loaded at ${fmt(edge)}` : ''}`);
  if (toEdge && edge && queue.length < maxCells && edge.distanceTo(start) >= 8) {
    const way = wayTo(edge);
    way.beyond = true;
    return way;
  }
  return undefined;
}

/**
 * A way found cell by cell (rockOnFoot's); `beyond`: to the edge of the world loaded, not to rock;
 * `patched`: how many of its cells have no floor yet (a block to put down in each, see walkWay).
 */
export type RockWay = Vec3[] & { beyond?: boolean; patched?: number };

/**
 * Out of blocks with no rock in reach: walk to the nearest rock on foot (rockOnFoot) and dig blocks
 * there, as a player out of blocks at the end of a bridge walks back along it to the shore, up to
 * `want` blocks in up to `ms` ms there. Returns what it did for the call's report, or undefined if
 * there was nowhere to go. With no rock in the world it has loaded, on to the edge of that and on
 * from there (see rockOnFoot's `toEdge`), up to four times; a call that runs out of time on the way
 * leaves the rest for the next (rockTrip).
 */
export async function backToRock(ctx: SkillContext, want = 48, ms = 25_000): Promise<string | undefined> {
  const { bot } = ctx;
  // Gaps on the way back (see rockOnFoot's `patches`): up to 3, a block of whatever it carries for
  // each, the stone kept for pickaxes too: blocks are what it goes to the rock for.
  const stone = bot.inventory.items().reduce((n, i) => n + (FILLER_BLOCKS.test(i.name) ? i.count : 0), 0);
  let way = rockOnFoot(bot, 3000, 6, true, Math.min(3, stone));
  if (!way || way.length < 2) return undefined;
  const from = bot.entity.position.clone();
  const all = [...way];
  let reached = false;
  for (let hop = 1; ; hop++) {
    const got = await walkWay(ctx, way, 15_000);
    reached = got && !way.beyond;
    if (!got || !way.beyond || hop >= 4) break;
    // At the edge of what it had loaded: the world on from there comes in as it walks.
    let next = rockOnFoot(bot, 3000, 6, true);
    if (!next || next.length < 2) {
      await sleepCtx(ctx, 1500);
      next = rockOnFoot(bot, 3000, 6, true);
    }
    if (!next || next.length < 2) break;
    log.debug(`backToRock: at the edge of what it had loaded, ${fmt(feetCell(bot))}: on ${next.length - 1} steps${next.beyond ? ' to the next edge' : ' to rock'}`);
    all.push(...next.slice(1));
    way = next;
  }
  const walked = Math.round(bot.entity.position.distanceTo(from));
  noRock.delete(bot);
  const had = fillerCount(ctx);
  const now = reached || !way.beyond ? await restockFiller(ctx, want, ms) : had;
  // Short of the way's last cells when the walk ran out of time, but dug at the rock all the same
  // (restockFiller walks to the nearest): there, as far as the way back out is concerned. The
  // bridge-far check's bot, so counted "63 steps away" from rock while it dug there, kept no way back
  // out, and its next call bridged 28 blocks out beside its old bridge, 2 blocks off it.
  const end = all[all.length - 1]!;
  const p = bot.entity.position;
  if (!reached && !way.beyond && now - had >= 16 && Math.hypot(p.x - end.x - 0.5, p.z - end.z - 0.5) <= 6 && Math.abs(p.y - end.y) <= 8) reached = true;
  // The way back out to the end of the bridge, for the search to go on from there (see findFortress).
  if (reached && walked >= 8 && now - had >= 16) bridgeBack.set(bot, { way: [...all].reverse(), at: Date.now() });
  // Short of the rock with blocks still to get: the next call goes on back first.
  if (!reached && walked >= 8 && now - had < 16) rockTrip.set(bot, Date.now());
  else rockTrip.delete(bot);
  const left = way.length - 1 - Math.max(0, way.findIndex((c) => c.equals(feetCell(bot))));
  const toward = way.beyond ? `toward rock past what it could see (${left} steps on to the edge of that)` : `toward rock (${left} steps away)`;
  return `out of blocks, walked ${walked} blocks back ${reached ? 'to rock' : toward} and dug ${now - had} (now ${now})`;
}

/** When backToRock last walked back toward rock and stopped short of it, by bot. */
const rockTrip = new WeakMap<object, number>();

/** Out of blocks partway back to rock (backToRock) in the last 5 minutes: on back before going on. */
export function rockTripPending(bot: Bot): boolean {
  const at = rockTrip.get(bot);
  return at !== undefined && Date.now() - at < 5 * 60_000;
}

/** The way back out along its own bridge after backToRock, by bot (rock end first). */
const bridgeBack = new WeakMap<object, { way: Vec3[]; at: number }>();

/**
 * Walk a way found cell by cell (rockOnFoot's), a waypoint every 10 cells: one goal 100 blocks off
 * over open air can take the path search longer than it is given. No blocks put down, the way being
 * there to walk, but at the rock end: a pillar back up to the way's level, and the first stretch out
 * (see below). True if it got to the end; stops with `keep` ms or less left.
 */
async function walkWay(ctx: SkillContext, way: Vec3[], keep: number): Promise<boolean> {
  const { bot } = ctx;
  // Dug down for blocks beside the way's start (restockFiller digs down at the rock, as a player
  // does): back up to its level on a pillar first. From 5 blocks down in such a pit at the cliff, the
  // bridge-far check's bot found no way up (a walk puts no blocks down) and bridged out from the pit
  // instead, 5 blocks under its bridge.
  const start = way[0]!;
  const p = bot.entity.position;
  if (Math.floor(p.y) < start.y && Math.hypot(p.x - start.x - 0.5, p.z - start.z - 0.5) <= 6 && filler(ctx) && timeLeft(ctx) > keep + 3000) {
    const up = await towerUp(ctx, start.y, Math.min(15_000, timeLeft(ctx) - keep));
    log.debug(`walkWay: up ${up} blocks on a pillar toward the way's level at ${fmt(start)}, now at ${fmt(feetCell(bot))}`);
  }
  const go = (w: Vec3) =>
    gotoGoal(ctx, new goals.GoalNear(w.x, w.y, w.z, 1), 15_000, { noBuild: true }).then(
      () => true,
      () => (checkAbort(ctx), false),
    );
  for (let i = Math.min(10, way.length - 1); timeLeft(ctx) > keep; i = Math.min(i + 10, way.length - 1)) {
    // A gap in the way (see rockOnFoot's `patches`) before this waypoint: to the cell before it, its
    // floor put down, and on to it.
    const g = way.findIndex((c, k) => k > 0 && k <= i && !standable(bot.blockAt(c.offset(0, -1, 0))));
    if (g > 0) {
      if (!(await patchGap(ctx, way, g, go))) return false;
      i = g;
      if (i === way.length - 1) return true;
      continue;
    }
    const w = way[i]!;
    let ok = await go(w);
    if (!ok) {
      // No path: the level cells of the way on from where it stands by hand (stepAlong), then the
      // pathfinder again from there.
      const feet = feetCell(bot);
      const j = way.findIndex((c) => c.equals(feet));
      if (j >= 0 && j < i && (await stepAlong(ctx, way.slice(j + 1, i + 1))) > 0) ok = feetCell(bot).equals(w) || (await go(w));
    }
    if (!ok && i <= 10 && filler(ctx) && Math.hypot(bot.entity.position.x - start.x - 0.5, bot.entity.position.z - start.z - 0.5) <= 8) {
      // Still at the rock end, where its own digging for blocks can take out the floor between the
      // rock and the way: blocks may be put down for this first stretch. The bridge-far check's bot,
      // back at its bridge's level in the cliff after digging there, found no walk to the bridge.
      ok = await gotoGoal(ctx, new goals.GoalNear(w.x, w.y, w.z, 1), 15_000).then(
        () => true,
        () => (checkAbort(ctx), false),
      );
      log.debug(`walkWay: on to ${fmt(w)} with blocks put down where needed: ${ok ? 'there' : 'no way'}, at ${fmt(feetCell(bot))}`);
    }
    if (!ok) return false;
    if (i === way.length - 1) return true;
  }
  return false;
}

/**
 * The gap at `way[g]` (a cell with no floor, level with the one before it; see rockOnFoot's
 * `patches`): to the cell before it (the pathfinder, then by hand), a block put down as its floor
 * against the floor stood on, and a step on to it, crouched. False where any of that fails.
 */
async function patchGap(ctx: SkillContext, way: Vec3[], g: number, go: (w: Vec3) => Promise<boolean>): Promise<boolean> {
  const { bot } = ctx;
  const before = way[g - 1]!;
  const cell = way[g]!;
  let j = way.findIndex((c) => c.equals(feetCell(bot)));
  if (j < 0 || j < g - 3) {
    await go(before);
    j = way.findIndex((c) => c.equals(feetCell(bot)));
  }
  if (j >= 0 && j < g - 1) await stepAlong(ctx, way.slice(j + 1, g));
  if (!feetCell(bot).equals(before)) {
    log.debug(`patchGap: not at ${fmt(before)} beside the gap at ${fmt(cell)} (at ${fmt(feetCell(bot))})`);
    return false;
  }
  const block = buildBlock(bot, true);
  if (!block) return false;
  const floor = cell.offset(0, -1, 0);
  try {
    bot.setControlState('sneak', true);
    await placeAt(ctx, block.name, floor);
  } catch (e) {
    checkAbort(ctx);
    log.debug(`patchGap: no ${block.name} put down at ${fmt(floor)}: ${(e as Error).message}`);
  } finally {
    bot.setControlState('sneak', false);
  }
  if (!standable(bot.blockAt(floor))) return false;
  const on = (await stepAlong(ctx, [cell])) > 0;
  log.debug(`patchGap: ${block.name} put down at ${fmt(floor)}, ${on ? 'on to' : 'not on to'} ${fmt(cell)}`);
  return on;
}

/**
 * Walk on along a way found cell by cell (rockOnFoot's) as far as its cells are level, one at a time
 * and not by the pathfinder, sneaking, as a player walks back along their own bridge: returns how many
 * cells it walked. The pathfinder keeps a block's width from lava, and its costs for lava a block off
 * (even corner to corner) and for an edge over lava come to more than it takes for a step at all
 * (100), so a corner of the bot's own bridge with a lavafall a block off diagonally is no way to it.
 * Recording 68's bot, out of blocks on its bridge over the lava sea, 34 long with a gap at the far
 * end, could get back to rock only past such a corner: it walked the 9 blocks to it and stood there,
 * a call every 9 seconds. Not into a cell with lava in it, beside it or over it (openSafety).
 */
async function stepAlong(ctx: SkillContext, cells: Vec3[]): Promise<number> {
  const { bot } = ctx;
  let walked = 0;
  try {
    for (const to of cells) {
      const from = feetCell(bot);
      if (to.y !== from.y || Math.abs(to.x - from.x) + Math.abs(to.z - from.z) !== 1) break;
      if (!passable(bot.blockAt(to)) || !passable(bot.blockAt(to.offset(0, 1, 0))) || !standable(bot.blockAt(to.offset(0, -1, 0)))) break;
      const safe = openSafety(bot, to);
      if (!safe.ok) {
        log.debug(`stepAlong: not on to ${fmt(to)}: ${safe.why}`);
        break;
      }
      bot.setControlState('sneak', true);
      if (!(await stepAhead(ctx, to, 3000))) break;
      walked++;
    }
  } finally {
    bot.setControlState('sneak', false);
  }
  if (walked) log.debug(`stepAlong: ${walked} of ${cells.length} cells by hand to ${fmt(feetCell(bot))}`);
  return walked;
}

/**
 * Standing on top of a column one block wide with a drop of `drop` blocks or more all round: open
 * air beside the feet and beside the block stood on, down to `drop` blocks below it. The pathfinder
 * drops at most 3 blocks, so from there every walk fails; a player digs down the column instead.
 */
export function onHighColumn(bot: Bot, drop = 4): boolean {
  if (!bot.entity.onGround) return false;
  const feet = feetCell(bot);
  if (!standable(bot.blockAt(feet.offset(0, -1, 0)))) return false;
  for (const d of [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)]) {
    for (let k = 0; k <= drop; k++) if (!passable(bot.blockAt(feet.plus(d).offset(0, -k, 0)))) return false;
  }
  return true;
}

/**
 * Down a pillar one block wide that the bot stands on, as a player gets down one: dig the block under
 * the feet and drop onto the next, each block back in the bag. Stops on a floor with something beside
 * it (the bridge or ground the pillar stands on), above a drop of more than one block, by lava, or out
 * of time. Returns the blocks gone down. Recording 59's bot stood 4 minutes on an 11-block pillar of
 * its own over its bridge, out of blocks, every way "blocked" and the way back to rock a drop of 11.
 */
export async function offPillar(ctx: SkillContext, maxBlocks = 40): Promise<number> {
  const { bot } = ctx;
  const sides = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
  const top = feetCell(bot).y;
  let why = 'out of time';
  let stuck = 0;
  let last = Infinity;
  // Just after a walk the pathfinder is still winding down, and on each tick for a second or so it
  // stops any dig going on ("Digging aborted"): a run off a river column lost its three tries to it.
  for (let t = 0; t < 30 && (bot.pathfinder?.isMining?.() || bot.pathfinder?.isMoving?.()); t++) await sleepCtx(ctx, 50);
  while (top - feetCell(bot).y < maxBlocks && timeLeft(ctx) > 4000) {
    checkAbort(ctx);
    for (let t = 0; t < 30 && !bot.entity.onGround; t++) await sleepCtx(ctx, 50);
    // A breath on each block: mineflayer marks a dug block air at once, and digs sent back to back
    // got ahead of the server, which put some back and lifted the bot up again (the first try went
    // 7 blocks down on its own screen and ended 3 down).
    await sleepCtx(ctx, 250);
    const feet = feetCell(bot);
    if (feet.y >= last) {
      if (++stuck >= 4) {
        why = `the digs at ${fmt(feet.offset(0, -1, 0))} did not take`;
        break;
      }
    } else stuck = 0;
    last = feet.y;
    const floor = feet.offset(0, -1, 0);
    // A pillar: open air beside the block stood on and beside the bot.
    if (!sides.every((d) => passable(bot.blockAt(floor.plus(d))) && passable(bot.blockAt(feet.plus(d))))) {
      why = 'something beside it';
      break;
    }
    const fb = bot.blockAt(floor);
    if (!fb || !standable(fb) || !standable(bot.blockAt(floor.offset(0, -1, 0)))) {
      why = `no floor under ${fmt(floor)}`;
      break;
    }
    const safe = digSafety(bot, floor);
    if (!safe.ok) {
      why = safe.why ?? 'not safe to dig';
      break;
    }
    await abortable(ctx, bot.tool.equipForBlock(fb, {})).catch(() => {});
    try {
      await abortable(ctx, bot.dig(fb, true));
    } catch (err) {
      // A dig cut short ("Digging aborted": something else stopped digging) is tried again, up to
      // the stuck limit: a run that gave up on one went 5 blocks down and no further, and spent the
      // blocks it had back on a bridge out west from the pillar.
      checkAbort(ctx);
      log.debug(`offPillar: the dig at ${fmt(floor)} stopped (${(err as Error).message}); again`);
      await sleepCtx(ctx, 400);
      continue;
    }
    for (let t = 0; t < 30 && !(bot.entity.onGround && bot.entity.position.y < floor.y + 0.5); t++) await sleepCtx(ctx, 50);
  }
  await sleepCtx(ctx, 300);
  const down = Math.max(0, top - feetCell(bot).y);
  if (down || why !== 'something beside it') log.debug(`offPillar: stopped at ${fmt(feetCell(bot))}: ${why}`);
  if (down) {
    // Drops still falling are above the bot: a walk to one would pillar back up with them.
    await pickUpNearby(ctx, 3, [...NETHER_ROCK, 'cobblestone', 'cobbled_deepslate', 'dirt'], { noBuild: true }).catch(() => {});
    log.debug(`offPillar: down ${down} blocks to ${fmt(feetCell(bot))}`);
  }
  return down;
}

/**
 * One step up the way d: clear head room, put a block down to stand on where there is none (never
 * over lava), and climb onto it. False when that is not safe here.
 */
async function stepUp(ctx: SkillContext, d: Vec3): Promise<boolean> {
  const { bot } = ctx;
  const feet = bot.entity.position.floored();
  const floor = feet.plus(d);
  const cells = [feet.offset(0, 2, 0), floor.offset(0, 1, 0), floor.offset(0, 2, 0)];
  for (const c of cells) if (!passable(bot.blockAt(c)) && !digSafety(bot, c).ok) return false;
  if (!standable(bot.blockAt(floor))) {
    const f = filler(ctx);
    if (!f || !passable(bot.blockAt(floor))) return false;
    await placeAt(ctx, f.name, floor);
  }
  for (const c of cells) await digAt(ctx, c);
  await gotoGoal(ctx, new goals.GoalBlock(floor.x, floor.y + 1, floor.z), 5000);
  return true;
}

/** The compass direction that most closes the gap to a target, and the one after it. */
function towards(from: Vec3, to: Vec3): string[] {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const ew = dx > 0 ? 'east' : 'west';
  const ns = dz > 0 ? 'south' : 'north';
  return Math.abs(dx) > Math.abs(dz) ? [ew, ns] : [ns, ew];
}

/**
 * One leg through the Nether the way d: through the rock where there is rock (ghasts can't see in,
 * and lava is checked before every block is broken), bridging gaps one block at a time, and keeping
 * between y 40 (the lava sea is at 31) and y 90. Returns how far it got along d.
 */
export async function netherLeg(ctx: SkillContext, dirName: string, blocks: number, wantY?: number, keep?: number, overLava?: boolean): Promise<number> {
  const { bot } = ctx;
  const d = COMPASS[dirName]!;
  const from = bot.entity.position.clone();
  const y = Math.floor(from.y);
  // With no level to make for (looking for a fortress), keep near the level fortresses stand at,
  // stepping down on the rock before any bridge. A bot that went looking at y 89 bridged the lava sea
  // at that height, saw a fortress 26 blocks below its bridge, and could find no way down to it from
  // there (a deep drop every way) for three turns.
  const lo = wantY !== undefined ? wantY - 2 : 50;
  const hi = wantY !== undefined ? wantY + 2 : 78;
  if (y < lo) {
    for (let i = 0; i < Math.min(8, lo - y) && timeLeft(ctx) > 8000; i++) if (!(await stepUp(ctx, d).catch(() => false))) break;
  } else if (y > hi) {
    for (let i = 0; i < Math.min(8, y - hi) && timeLeft(ctx) > 8000; i++) {
      const ok = await stairStep(ctx, true).then(() => true, () => false);
      if (!ok) break;
    }
  }
  // Level is right, or it could not change level here: on along the way.
  if (Math.abs(bot.entity.position.y - from.y) < 1 && timeLeft(ctx) > 8000) {
    const r = await tunnel(ctx, dirName, blocks, undefined, { ...(keep !== undefined ? { keep } : {}), ...(overLava ? { overLava } : {}) }).catch((e: Error) => (checkAbort(ctx), `failed: ${e.message}`));
    // Why a leg got nowhere, for the log: recording 59's 212 findFortress turns in 4 minutes said nothing of it.
    if (/^Tunnelled 0 |^failed: /.test(r)) log.debug(`netherLeg ${dirName}: ${r}`);
  }
  const moved = bot.entity.position.minus(from);
  return moved.x * d.x + moved.z * d.z;
}

/**
 * Down through open air, a block at a time, to feet at y `bottom`: a block put under the one the bot
 * stands on (against its underside: the server does not ask to see the face), that one dug out, and a
 * one-block drop onto the new one, as a player with blocks goes down where every side is a deep drop.
 * Over rock it is a plain shaft. Stops at lava or water near the next cell, with nothing to place, or
 * when a step does not take. Returns the blocks gone down. A bot on a ledge 35 blocks over a fortress,
 * a deep drop every way, spent ten turns finding "no safe way down" from it.
 */
export async function buildDown(ctx: SkillContext, bottom: number, ms: number): Promise<number> {
  const { bot } = ctx;
  const end = Date.now() + ms;
  const y0 = bot.entity.position.y;
  const waitGround = async () => {
    for (let t = 0; t < 30 && !bot.entity.onGround; t++) await sleepCtx(ctx, 50);
  };
  const wet = (p: Vec3) => {
    for (const d of [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]]) {
      const n = bot.blockAt(p.offset(d[0]!, d[1]!, d[2]!))?.name ?? '';
      if (n === 'lava' || n === 'water' || n === 'bubble_column') return n;
    }
    return undefined;
  };
  let why = `down to y ${bottom}`;
  while (bot.entity.position.y > bottom + 0.5) {
    checkAbort(ctx);
    if (Date.now() > end - 1500 || timeLeft(ctx) < 4000) {
      why = 'out of time';
      break;
    }
    await waitGround();
    const feet = feetCell(bot);
    const floor = feet.offset(0, -1, 0);
    const under = floor.offset(0, -1, 0);
    const fb = bot.blockAt(floor);
    const safe = fb ? digSafety(bot, floor) : { ok: false, why: 'not loaded' };
    const fluid = wet(under);
    if (!fb || fb.boundingBox !== 'block' || !safe.ok || fluid) {
      why = !fb || fb.boundingBox !== 'block' ? `not standing on a block at ${fmt(floor)} (${fb?.name ?? 'unloaded'})` : !safe.ok ? safe.why! : `${fluid} by ${fmt(under)}`;
      break;
    }
    if (!standable(bot.blockAt(under))) {
      if (!passable(bot.blockAt(under))) {
        why = `${bot.blockAt(under)?.name} under ${fmt(floor)}`;
        break;
      }
      const item = filler(ctx);
      if (!item) {
        why = 'no blocks to put under it';
        break;
      }
      if (bot.heldItem?.name !== item.name) await abortable(ctx, bot.equip(item, 'hand'));
      await abortable(ctx, bot.placeBlock(fb, new Vec3(0, -1, 0))).catch((err: Error) => {
        checkAbort(ctx);
        why = `the block under ${fmt(floor)} did not go in: ${err.message}`;
      });
      if (!standable(bot.blockAt(under))) {
        if (!/did not go in/.test(why)) why = `the block under ${fmt(floor)} did not go in`;
        break;
      }
    }
    await abortable(ctx, bot.tool.equipForBlock(fb, {})).catch(() => {});
    await abortable(ctx, bot.dig(fb, true));
    // Still on the ground for a tick after the block goes: wait for the drop itself.
    for (let t = 0; t < 30 && !(bot.entity.onGround && bot.entity.position.y < floor.y + 0.5); t++) await sleepCtx(ctx, 50);
    if (bot.entity.position.y > floor.y + 0.5) {
      why = `did not drop after digging ${fmt(floor)}`;
      break;
    }
  }
  const down = Math.max(0, Math.round(y0 - bot.entity.position.y));
  log.debug(`buildDown: ${down} blocks down to ${fmt(bot.entity.position)}; stopped: ${why}`);
  return down;
}

/** Get next to a far block by tunnelling (stepping up or down to its level on the way), then walk the last few blocks. */
const OPPOSITE: Record<string, string> = { north: 'south', south: 'north', east: 'west', west: 'east' };

/**
 * Straight up from where it stands to feet level y, a block under its feet each jump, digging what is
 * over its head, as a player pillars up to a bridge or a ledge there is no walking to. Returns the
 * blocks climbed. Side run 1's bot stood on a basalt island in a lava lake beside a fortress bridge's
 * support, the bridge 18 blocks over it: every leg toward the bridge ran into lava, the pathfinder
 * found no way up, and it gave up 30 of the bridge's floors, a second or so each.
 */
export async function towerUp(ctx: SkillContext, y: number, ms: number): Promise<number> {
  const { bot } = ctx;
  const y0 = Math.floor(bot.entity.position.y);
  const until = Date.now() + ms;
  let fails = 0;
  while (Date.now() < until && Math.floor(bot.entity.position.y) < y && fails < 2) {
    checkAbort(ctx);
    if (!filler(ctx)) break;
    const r = await pillarStep(ctx, bot.entity.position.floored(), { open: true });
    if (r === 'no') break;
    if (r === 'failed') fails++;
  }
  return Math.floor(bot.entity.position.y) - y0;
}

/** Lava over the bot's head in its own column, up to y `top`: a place over it is not to be reached straight up. */
export function lavaOverhead(bot: Bot, top: number): boolean {
  const f = feetCell(bot);
  for (let y = f.y + 2; y <= top; y++) if (bot.blockAt(new Vec3(f.x, y, f.z))?.name === 'lava') return true;
  return false;
}

/**
 * Out from under lava to a place over it, as a player gets out from under a lava sea: across at its
 * own level to the nearest column (within 24 blocks, the nearer to the place the better) with no lava
 * in it or beside it from there up to the place's level, then straight up it on a pillar of its own
 * (towerUp), so what is left is the way across at the place's level. Recording 64's bot came out at
 * y 20 in the rock under the Nether's lava sea, 1 block across and 13 under its portal on a crust
 * over the lava: a climb straight up found lava next to it every way, and every try to get into the
 * portal "did not get to it", for 11 minutes, until it was stopped.
 */
export async function outFromUnderLava(ctx: SkillContext, target: Vec3): Promise<string> {
  const { bot } = ctx;
  const f = feetCell(bot);
  const top = Math.floor(target.y);
  const sides = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
  const dry = (x: number, z: number) => {
    for (let y = f.y; y <= top + 2; y++) {
      const c = new Vec3(x, y, z);
      const b = bot.blockAt(c);
      if (!b || b.name === 'lava' || b.name === 'water' || b.name === 'bedrock') return false;
      if (y >= f.y + 2 && y <= top + 1 && sides.some((d) => bot.blockAt(c.plus(d))?.name === 'lava')) return false;
    }
    return true;
  };
  const cols: { x: number; z: number; score: number }[] = [];
  for (let dx = -24; dx <= 24; dx++) {
    for (let dz = -24; dz <= 24; dz++) {
      if (!dx && !dz) continue;
      const x = f.x + dx;
      const z = f.z + dz;
      cols.push({ x, z, score: Math.hypot(dx, dz) + Math.hypot(target.x - x, target.z - z) });
    }
  }
  cols.sort((a, b) => a.score - b.score);
  const col = cols.find((c) => dry(c.x, c.z));
  if (!col) return `no column without lava up to y ${top} within 24 blocks`;
  const foot = new Vec3(col.x, f.y, col.z);
  // Across at its own level: the walk digs through the rock; where it gives up, tunnel legs (they stop at lava).
  await gotoGoal(ctx, new goals.GoalBlock(foot.x, foot.y, foot.z), Math.min(25_000, timeLeft(ctx) - 15_000)).catch((e: Error) => {
    checkAbort(ctx);
    log.debug(`outFromUnderLava: the walk to ${fmt(foot)} failed: ${e.message}`);
  });
  for (let leg = 0; leg < 4 && !feetCell(bot).equals(foot) && timeLeft(ctx) > 15_000; leg++) {
    const at = feetCell(bot);
    const dx = foot.x - at.x;
    const dz = foot.z - at.z;
    if (at.y !== foot.y) break;
    const dir = Math.abs(dx) >= Math.abs(dz) ? (dx > 0 ? 'east' : 'west') : dz > 0 ? 'south' : 'north';
    const r = await tunnel(ctx, dir, Math.max(Math.abs(dx), Math.abs(dz))).catch((e: Error) => (checkAbort(ctx), `failed: ${e.message}`));
    if (/^Tunnelled 0 |^failed: /.test(r)) {
      log.debug(`outFromUnderLava: tunnel ${dir}: ${r}`);
      break;
    }
  }
  const at = feetCell(bot);
  if (Math.hypot(at.x - foot.x, at.z - foot.z) > 0.5 || lavaOverhead(bot, top)) return `could not get across to the column at (${foot.x}, ${foot.z}) with no lava over it (at ${fmt(at)})`;
  const up = await towerUp(ctx, top, Math.min(30_000, timeLeft(ctx) - 8000));
  return `out from under the lava: across to (${foot.x}, ${foot.z}) and up ${up} to y ${Math.floor(bot.entity.position.y)}`;
}

/**
 * Near a block and up on its level, standing on it or beside it: never under it, nor in the floor it
 * is part of. A plain GoalNear is met from below: in the bridge-up test the walk dug up through a
 * bridge's support and into its floor, and stopped there, 2 blocks under the goal and inside the bridge.
 */
function standNear(target: Vec3, range: number, level = false) {
  const g = new goals.GoalNear(target.x, target.y + 1, target.z, range);
  const end = g.isEnd.bind(g);
  g.isEnd = (node) => node.y >= target.y + 1 && (!level || node.y <= target.y + 1) && end(node);
  return g;
}

/**
 * Get next to a far block. With `stand`, the block is a floor to stand on (a fortress corridor's):
 * only being up on it counts, not being near it underneath.
 */
export async function approach(ctx: SkillContext, target: Vec3, opts: { stand?: boolean; overLava?: boolean } = {}): Promise<boolean> {
  const { bot } = ctx;
  // Legs toward it, bridging over lava where the caller allows it (see tunnel's `overLava`).
  const leg = (dir: string, n: number) => netherLeg(ctx, dir, n, target.y + 1, undefined, opts.overLava);
  let stuck = 0;
  let detours = 0;
  let towered = false;
  let wentBack = false;
  const goal = (r: number) => (opts.stand ? standNear(target, r) : new goals.GoalNear(target.x, target.y + 1, target.z, r));
  const level = () => bot.entity.onGround && bot.entity.position.y >= target.y + 0.9 && bot.entity.position.y <= target.y + 2.1;
  const there = (r: number) => bot.entity.position.distanceTo(target) <= r && (!opts.stand || level());
  // On it, or on a floor of its kind (a fortress floor's bricks), not just level with it nearby.
  const onIt = () => {
    const p = bot.entity.position;
    return Math.hypot(target.x + 0.5 - p.x, target.z + 0.5 - p.z) <= 1.5 || bot.blockAt(feetCell(bot).offset(0, -1, 0))?.name === bot.blockAt(target)?.name;
  };
  // Level with a floor to stand on, a gap between (a fortress floor over open air, the bot on its own
  // column beside it): across on a bridge of its own, one leg along each way, as the walk does not
  // bridge over a drop. In the approach-down test the bot built down 7 blocks to the level of a floor
  // 4 blocks off and the walk then found "no way there", with 18 blocks or 64 to build with.
  // Up to 3 blocks over it too, then down onto it (the walk digs through the bridge's end, a drop of 2
  // at most): a bench bot at the end of its own bridge, 4 blocks short of a fortress corridor's wall
  // and 3 over it, a deep drop between, gave up there, and then walked for the fortress's far floors
  // from that spot for 4 minutes, every walk "no way" without a step.
  const across = async () => {
    if (!opts.stand || onIt() || !bot.entity.onGround) return;
    const over = bot.entity.position.y - (target.y + 1);
    if (over < -0.1 || over > 3.1) return;
    for (const dir of towards(bot.entity.position, target)) {
      const p = bot.entity.position;
      const left = Math.abs(dir === 'east' || dir === 'west' ? target.x + 0.5 - p.x : target.z + 0.5 - p.z);
      if (left >= 1) await leg(dir, Math.round(left)).catch(() => 0);
    }
    // Down to its level: standNear's goal would hold where the bot stands already, 2 over it.
    if (over > 0.5 && !level() && timeLeft(ctx) > 8000) await gotoGoal(ctx, standNear(target, 2, true), Math.min(12_000, timeLeft(ctx) - 4000)).catch(() => {});
    if (onIt()) ctx.log(`bridged over to the floor at ${fmt(target)}`);
  };
  while (timeLeft(ctx) > 8000) {
    checkAbort(ctx);
    const me = bot.entity.position;
    if (Math.hypot(target.x - me.x, target.z - me.z) <= 6) {
      if (Math.abs(target.y - me.y) <= 4) {
        await gotoGoal(ctx, goal(2), Math.min(15_000, timeLeft(ctx) - 4000)).catch(() => {});
        await across();
        if (there(5)) return true;
        // Under a floor to stand on (in its support, say), with no way up found: on to the pillar below.
        if (!opts.stand || bot.entity.position.y >= target.y + 0.9) return false;
      }
      // Straight over it (or under it) in the rock: legs only go sideways, so let the pathfinder dig
      // its way down or up. A bot 26 blocks over a spawner went back and forth on the spot for 15 minutes.
      // It needs blocks to bridge and pillar with: one out of them on its own bridge 33 blocks over a
      // fortress found no way anywhere and spent its last four turns 0.1 s each.
      if (fillerCount(ctx) < 16) await restockFiller(ctx, 32);
      const y0 = me.y;
      // Not long: the pathfinder thinks with the bot standing still, maybe on a roof one block thick over
      // a cavern. A bot 22 blocks over a fortress floor stood 20 s on one while it thought; something
      // blew the block from under it and it fell 27 blocks. The staircase below goes on from there.
      await gotoGoal(ctx, goal(3), Math.min(14_000, timeLeft(ctx) - 4000)).catch(() => {});
      if (there(6)) return true;
      // Well under it with no way up found (a lava lake round the foot of a bridge's support): pillar
      // straight up to its level and step across (see towerUp). Once a call: from a pillar that went
      // nowhere, the staircase below. Under a floor to stand on, from 2 below (through the floor).
      const rise = target.y + 1 - Math.floor(bot.entity.position.y);
      if (rise >= (opts.stand ? 2 : 4) && !towered && bot.entity.onGround) {
        towered = true;
        if (fillerCount(ctx) < rise + 4) await restockFiller(ctx, rise + 8);
        if (fillerCount(ctx) >= rise + 2) {
          const up = await towerUp(ctx, target.y + 1, Math.min(60_000, timeLeft(ctx) - 8000));
          if (up > 0) ctx.log(`pillared up ${up} blocks toward ${fmt(target)}`);
          if (up >= 2) {
            await gotoGoal(ctx, goal(2), Math.min(15_000, timeLeft(ctx) - 4000)).catch(() => {});
            if (there(6)) return true;
            continue;
          }
        }
      }
      // Well over it with no way down found: dig down to it, a shaft where that is safe, else stairs,
      // as a player does. A bot 15 blocks straight over a fortress floor tried legs to the sides for
      // two turns, getting no lower, and gave the fortress up.
      if (target.y + 1 < bot.entity.position.y - 3) {
        const yBefore = bot.entity.position.y;
        await digTowards(ctx, target.offset(0, 1, 0), Math.min(40_000, timeLeft(ctx) - 6000)).catch((err) => {
          checkAbort(ctx);
          log.debug(`approach: digging down to ${fmt(target)}: ${(err as Error).message}`);
        });
        if (there(6)) return true;
        if (bot.entity.position.y < yBefore - 1) continue;
        // Standing on a floor over open air: build down to it.
        const down = await buildDown(ctx, target.y + 1, Math.min(60_000, timeLeft(ctx) - 6000));
        if (down) ctx.log(`built down ${down} blocks toward ${fmt(target)}`);
        await across();
        if (there(6)) return true;
        if (down >= 2) continue;
      }
      // No way found: a staircase toward its level (each leg steps up to 8 blocks up or down), sideways
      // in turn, then try again from there.
      const before = bot.entity.position.y;
      const dir = COMPASS_ORDER[stuck % 4]!;
      await leg(dir, 3).catch(() => 0);
      // On a floor one block thick over open air (a bridge or a roof), with the floor below out of a
      // safe drop: two ways tried are enough. Four took 55 s a call, and a bot spent nine calls so.
      const feet = bot.entity.position.floored();
      const overAir = target.y < feet.y - 3 && passable(bot.blockAt(feet.offset(0, -2, 0))) && passable(bot.blockAt(feet.offset(0, -3, 0)));
      if (Math.abs(bot.entity.position.y - before) < 1 && Math.abs(bot.entity.position.y - y0) < 1 && (stuck += overAir ? 2 : 1) >= 4) return false;
      continue;
    }
    // Restocked at the rock after running out at the end of its own bridge (backToRock, this call or
    // the one before): back out along the bridge to its end first, where that end is nearer the
    // target, as a player would. Going on from the rock, the bridge-out test's bot bridged a new line
    // beside the old one with 36 of its 44 new blocks.
    // With under 12 s left it stops here and keeps the way for the next call: going on in those
    // seconds, the test's bot bridged 10 blocks out from the rock beside its bridge, and in the next
    // call no way led from that line to the old one. A walk cut short keeps the rest of the way.
    const ret = bridgeBack.get(bot);
    if (ret && fillerCount(ctx) >= 16) {
      const out = ret.way[ret.way.length - 1]!;
      const here = bot.entity.position.clone();
      const fits = Date.now() - ret.at < 10 * 60_000 && ret.way[0]!.distanceTo(here) < 32 && out.distanceTo(target) < here.distanceTo(target) - 4;
      if (fits && timeLeft(ctx) < 12_000) return false;
      bridgeBack.delete(bot);
      if (fits) {
        const all = await walkWay(ctx, ret.way, 4000);
        const n = Math.round(bot.entity.position.distanceTo(here));
        if (n >= 4) ctx.log(`walked ${n} blocks back out along its bridge${all ? '' : `, short of its end at ${fmt(out)}`}`);
        else log.debug(`approach: no way back out along its bridge from ${fmt(feetCell(bot))} to its end at ${fmt(out)}`);
        const at = ret.way.findIndex((c) => c.equals(feetCell(bot)));
        if (!all && n >= 4 && at >= 0 && at < ret.way.length - 4) bridgeBack.set(bot, { way: ret.way.slice(at), at: ret.at });
        continue;
      }
      log.debug(`approach: not back out along its bridge to ${fmt(out)}: ${Math.round((Date.now() - ret.at) / 1000)} s since, ${Math.round(ret.way[0]!.distanceTo(here))} blocks from its rock end, ${Math.round(out.distanceTo(target))} vs ${Math.round(here.distanceTo(target))} to ${fmt(target)}`);
    }
    // Partway back to rock when the last call ran out of time (see backToRock): on back first. A leg
    // on would only walk back out along the bridge to its end.
    if (!wentBack && rockTripPending(bot) && fillerCount(ctx) < 8 && timeLeft(ctx) > 25_000) {
      wentBack = true;
      const back = await backToRock(ctx).catch((e: Error) => {
        checkAbort(ctx);
        log.debug(`approach: on back to rock: ${e.message}`);
        return undefined;
      });
      if (back) {
        ctx.log(back);
        stuck = 0;
        continue;
      }
    }
    if (fillerCount(ctx) < 16) await restockFiller(ctx);
    const dirs = towards(me, target);
    const left = Math.max(Math.abs(target.x - me.x), Math.abs(target.z - me.z));
    const moved = await leg(dirs[stuck % 2]!, Math.min(12, Math.max(2, Math.floor(left) - 3)));
    if (moved < 1 && Math.abs(bot.entity.position.y - me.y) < 1) {
      // Out of blocks at a gap with no rock in reach (the end of its own bridge over the lava sea): back
      // on foot to rock and dig blocks there first, once a call (see backToRock), then on from there.
      // Recording 76's bot bridged toward a spawner with all its 22 bricks and stood at the bridge's
      // end for five turns, each leg stopped at "a gap ahead" and each walk "no way" after 20 s, while
      // blazes 20 to 27 blocks off set it on fire, until it burned to death.
      if (!wentBack && fillerCount(ctx) < 8 && timeLeft(ctx) > 25_000) {
        wentBack = true;
        const back = await backToRock(ctx).catch((e: Error) => {
          checkAbort(ctx);
          log.debug(`approach: back to rock: ${e.message}`);
          return undefined;
        });
        if (back) {
          ctx.log(back);
          stuck = 0;
          continue;
        }
      }
      stuck++;
      if (stuck === 2) {
        // Neither way works through the rock: let the pathfinder find a way over the open ground.
        await gotoGoal(ctx, new goals.GoalNear(target.x, target.y + 1, target.z, 3), Math.min(25_000, timeLeft(ctx) - 6000)).catch(() => {});
        // Nor that, and it is well over the bot and not far: up to its level first (see towerUp); the
        // legs bridge across from there.
        const rise = target.y + 1 - Math.floor(bot.entity.position.y);
        if (rise > 5 && left <= 14 && !towered && bot.entity.onGround && bot.entity.position.distanceTo(me) < 1) {
          towered = true;
          if (fillerCount(ctx) < rise + 16) await restockFiller(ctx, rise + 24);
          if (fillerCount(ctx) >= rise + 8) {
            const up = await towerUp(ctx, target.y + 1, Math.min(60_000, timeLeft(ctx) - 8000));
            if (up > 0) ctx.log(`pillared up ${up} blocks toward ${fmt(target)}`);
            if (up >= 2) {
              stuck = 0;
              continue;
            }
          }
        }
      }
      // Both ways toward it shut (lava, a drop) and no way found: round it, as a player goes round a
      // lava lake, a few blocks to one side and then on toward it. A bot 43 blocks from a spawner gave
      // up on it, and on the next one, in under a second a turn, and had no rods in 30 turns.
      if (stuck >= 3 && detours < 4 && bot.entity.position.distanceTo(me) < 1) {
        const side = [OPPOSITE[dirs[1]!]!, OPPOSITE[dirs[0]!]!][detours % 2]!;
        detours++;
        const went = await leg(side, 6).catch(() => 0);
        ctx.log(`both ways toward ${fmt(target)} blocked: ${went >= 2 ? `round by ${Math.round(went)} blocks ${side}` : `nor ${side}`}`);
        if (went >= 2) {
          stuck = 0;
          continue;
        }
      }
      if (stuck >= 4) return false;
    } else stuck = 0;
  }
  return false;
}

/**
 * findFortress(direction = 'ahead'): travel through the Nether in one direction (north, east, south,
 * west, or 'ahead' to keep the last one) until a fortress comes into sight, then make for it. It
 * tunnels through the netherrack between y 50 and 78 rather than walk in the open over the lava sea,
 * bridges gaps block by block, and turns when lava is in the way. Long trips take several calls; each
 * says how far it got.
 */
/**
 * Would a leg of the search this way go deeper into a place to keep away from (piglin brutes' bastion,
 * a warden's ground)? Out of one, or past it, is fine. Recording 50 ran from brutes three times in a
 * bastion, and its search and its blaze hunt took it back in each time, the last time to its death.
 */
export function legIntoZone(from: Vec3, dirName: string, zones: Array<{ pos: Vec3; radius: number }>, length = 16): boolean {
  const dir = COMPASS[dirName];
  if (!dir) return false;
  const flat = (p: Vec3) => new Vec3(p.x, 0, p.z);
  return zones.some((z) => {
    const c = flat(z.pos);
    const now = flat(from).distanceTo(c);
    const ahead = flat(from.plus(dir.scaled(length))).distanceTo(c);
    return ahead <= z.radius && ahead < now;
  });
}

export async function findFortress(ctx: SkillContext, direction = 'ahead'): Promise<string> {
  const { bot } = ctx;
  inNether(ctx);
  const start = bot.entity.position.clone();
  let dirName = String(direction).toLowerCase();
  const chosen = Boolean(COMPASS[dirName]);
  if (!chosen) dirName = mainBearing.get(bot) ?? heading.get(bot) ?? facing(bot);
  const main = dirName;
  mainBearing.set(bot, main);
  const turns: string[] = [];
  // Ways that got nowhere from where the bot is now (cleared once a leg gets somewhere).
  const blockedHere = new Set<string>();
  const trail = searchTrailOf(bot);
  const madeTools: string[] = [];
  trail.push({ p: start, at: Date.now() });
  const walked = () => trail.map((t) => t.p);
  let offTrail = 0;
  let wentBack: string | undefined;
  // Every way from here blocked for the legs (or the turns used up): a walk over the open ground
  // instead, the pathfinder's way round, which bridges no lava and no deep drop (see createBot), as a
  // player picks a way across a basalt delta. A blaze bench bot (job1254, run 3) stood at the end of
  // its own bridge 6 blocks over a delta's lava pools: its legs south and west stopped at once at
  // "lava ahead", east and north got a block, and four calls running ended in about a second each,
  // 0 or 1 blocks on, until the planner gave up on the search and sent it to explore (30 blocks).
  let walks = 0;
  const walkedRound: string[] = [];
  const walkRound = async (): Promise<string | undefined> => {
    if (walks >= 4 || timeLeft(ctx) < 25_000) return undefined;
    walks++;
    const k = COMPASS_ORDER.indexOf(main);
    const keepOff = zonesToAvoid(bot).filter((z) => z.always);
    for (const w of [main, COMPASS_ORDER[(k + 1) % 4]!, COMPASS_ORDER[(k + 3) % 4]!]) {
      if (timeLeft(ctx) < 20_000) break;
      if (keepOff.length && legIntoZone(bot.entity.position, w, keepOff)) continue;
      const d = COMPASS[w]!;
      const from = bot.entity.position.clone();
      const to = from.plus(d.scaled(16));
      const r = await gotoGoal(ctx, new goals.GoalNearXZ(Math.floor(to.x), Math.floor(to.z), 3), Math.min(20_000, timeLeft(ctx) - 12_000)).then(
        () => 'there',
        (e: Error) => (checkAbort(ctx), e.message),
      );
      const moved = bot.entity.position.minus(from);
      const along = Math.round(moved.x * d.x + moved.z * d.z);
      log.debug(`findFortress: no leg gets on from ${fmt(from.floored())}; a walk ${w}: ${along} blocks on (${r})`);
      if (along >= 4) {
        walkedRound.push(`walked ${along} blocks ${w} over open ground where no leg got on`);
        return w;
      }
    }
    return undefined;
  };
  let seen = fortressInSight(ctx);
  while (!seen) {
    checkAbort(ctx);
    if (timeLeft(ctx) < 10_000) break;
    // Restocked at the shore after running out at the end of its bridge: back out along the bridge
    // to its end and on from there, as a player would. Going on from the shore, the test's bot
    // bridged a new line beside the old one with 39 of its 51 new blocks.
    const ret = bridgeBack.get(bot);
    if (ret && fillerCount(ctx) >= 16 && timeLeft(ctx) > 20_000) {
      bridgeBack.delete(bot);
      // Digging for blocks can take it a way off and down (the test's bot dug from 15 blocks off).
      if (Date.now() - ret.at < 10 * 60_000 && ret.way[0]!.distanceTo(bot.entity.position) < 32) {
        const from = bot.entity.position.clone();
        await walkWay(ctx, ret.way, 10_000);
        const n = Math.round(bot.entity.position.distanceTo(from));
        if (n >= 4) {
          wentBack = [wentBack, `walked ${n} blocks back out along its bridge`].filter(Boolean).join('; ');
          blockedHere.clear();
          trail.push({ p: bot.entity.position.clone(), at: Date.now() });
        }
        seen = fortressInSight(ctx);
        continue;
      }
    }
    // On the way back over ground this search has been over (its own tunnel, this call or one
    // before): off to one side instead, where that is not known to be blocked from here.
    if (!(chosen && !turns.length) && offTrail < 6 && overTrail(walked(), bot.entity.position, dirName)) {
      const side = sideOffTrail(dirName, blockedHere, walked(), bot.entity.position);
      if (side) {
        dirName = side;
        turns.push(dirName);
        offTrail++;
      }
    }
    // Not on into a bastion (or a warden's ground): another way, as if blocked.
    const keepOff = zonesToAvoid(bot).filter((z) => z.always);
    if (keepOff.length && legIntoZone(bot.entity.position, dirName, keepOff)) {
      blockedHere.add(dirName);
      const next = turnFrom(dirName, turns.length % 2 === 1, blockedHere, walked(), bot.entity.position, main);
      if (!next || turns.length - offTrail >= 8) break;
      log.debug(`findFortress: not ${dirName}, into ${keepOff.find((z) => legIntoZone(bot.entity.position, dirName, [z]))?.why ?? 'a place to keep away from'}: ${next} instead`);
      dirName = next;
      turns.push(dirName);
      continue;
    }
    // Partway back to rock when the last call ran out of time (see backToRock): on back first, once a
    // call. A leg on would only walk back out along the bridge to its end.
    if (wentBack === undefined && rockTripPending(bot) && fillerCount(ctx) < WALL_KEEP + 8 && timeLeft(ctx) > 25_000) {
      wentBack = (await backToRock(ctx).catch((e: Error) => (checkAbort(ctx), log.debug(`findFortress: on back to rock: ${e.message}`), undefined))) ?? '';
      if (wentBack) {
        blockedHere.clear();
        seen = fortressInSight(ctx);
        continue;
      }
    }
    heading.set(bot, dirName);
    const made = await keepPickaxe(ctx);
    if (made) madeTools.push(made);
    if (fillerCount(ctx) < WALL_KEEP + 16) await restockFiller(ctx);
    const before = bot.entity.position.clone();
    const along = await netherLeg(ctx, dirName, 16, undefined, WALL_KEEP);
    if (bot.entity.position.distanceTo(trail[trail.length - 1]!.p) >= 4) trail.push({ p: bot.entity.position.clone(), at: Date.now() });
    if (along < 2 && Math.abs(bot.entity.position.y - before.y) < 1) {
      // Blocked: turn a quarter, alternating sides, so the overall way stays roughly the same; with
      // both sides blocked too, back the way it came (at the end of its own bridge over the lava sea
      // with no blocks left, the way back along the bridge is the only one: alternating east and
      // south only, a bot stood there four turns).
      // Out of blocks with none to dig here: first back on foot to rock (once a call, and with the
      // time for it: with less, the next call starts with it).
      if (wentBack === undefined && fillerCount(ctx) < WALL_KEEP + 8 && timeLeft(ctx) > 25_000) {
        // Up a pillar one block wide: down it first, its blocks back in the bag (see offPillar).
        const down = await offPillar(ctx).catch((e: Error) => {
          checkAbort(ctx);
          log.debug(`findFortress: down the pillar: ${e.message}`);
          return 0;
        });
        const back = (await backToRock(ctx)) ?? '';
        wentBack = [down ? `out of blocks on a pillar, dug down its ${down} blocks` : '', back].filter(Boolean).join('; ');
        if (wentBack) {
          blockedHere.clear();
          seen = fortressInSight(ctx);
          continue;
        }
      }
      blockedHere.add(dirName);
      const next = turnFrom(dirName, (turns.length - offTrail) % 2 === 1, blockedHere, walked(), bot.entity.position, main);
      if (!next || turns.length - offTrail >= 7) {
        const w = await walkRound();
        if (!w) break;
        dirName = w;
        blockedHere.clear();
        trail.push({ p: bot.entity.position.clone(), at: Date.now() });
        seen = fortressInSight(ctx);
        continue;
      }
      dirName = next;
      turns.push(dirName);
    } else {
      blockedHere.clear();
      // A leg back against the main bearing (every other way was blocked): only as far as it takes to
      // get round, then across, not on back over the ground behind.
      if (dirName === backOf(main)) {
        const across = sideOffTrail(main, blockedHere, walked(), bot.entity.position) ?? COMPASS_ORDER[(COMPASS_ORDER.indexOf(main) + 1) % 4]!;
        dirName = across;
        turns.push(dirName);
        if (turns.length - offTrail >= 8) break;
      }
    }
    seen = fortressInSight(ctx);
  }
  heading.set(bot, dirName);
  const travelled = Math.round(Math.hypot(bot.entity.position.x - start.x, bot.entity.position.z - start.z));
  const tools = madeTools.length ? ` (made a new ${madeTools.join(' and a ')} on the way, the last one all but worn out)` : '';
  const way = (turns.length ? ` (turned ${turns.join(', ')} around obstacles)` : '') + (wentBack ? ` (${wentBack})` : '') + (walkedRound.length ? ` (${walkedRound.join('; ')})` : '') + tools;
  if (!seen) {
    return `Travelled ${travelled} blocks ${dirName}${way} to ${fmt(bot.entity.position.floored())}; no fortress in sight yet: call findFortress() again to go on, or findFortress('<direction>') to try another way`;
  }
  const dist = Math.round(seen.distanceTo(bot.entity.position));
  if (await approach(ctx, seen)) {
    return `Reached the nether fortress at ${fmt(seen)} after ${travelled} blocks${way}. Blazes spawn by the spawners inside; killBlazes(n) fights them.`;
  }
  return `A nether fortress is in sight at ${fmt(seen)}, ${dist} blocks away${tools}; not there yet. Call findFortress() again to go on.`;
}

/**
 * Blocks the search's bridges leave in the bag: the walls round the bot (12) and a few over, for a
 * ghast seen out on the bridge, as a player keeps the last of a stack back. Side run 9's bot laid all
 * 125 of its blocks in a bridge 99 long over a soul sand valley; at the end, with none, it could
 * neither bridge on nor wall in when a ghast saw it ("1 side gap"), and its search went 0 blocks a
 * call, 15 calls, until an explore took it off the bridge. Out of more than these, it walks back to
 * rock first (backToRock) and on out along its bridge with a full stack.
 */
export const WALL_KEEP = 16;

/**
 * Where findFortress has been, kept across calls for 15 minutes. Recording 40's bot, blocked at the
 * end of its own tunnel through the basalt, turned back along it, and for four turns went to and
 * fro along one line 190 blocks long (x 162328 to 162514), each call heading back over ground it had
 * already searched.
 */
const searchTrail = new WeakMap<object, Array<{ p: Vec3; at: number }>>();
const TRAIL_MS = 15 * 60_000;
function searchTrailOf(bot: object): Array<{ p: Vec3; at: number }> {
  const now = Date.now();
  const list = (searchTrail.get(bot) ?? []).filter((t) => now - t.at < TRAIL_MS);
  searchTrail.set(bot, list);
  return list;
}

/** Is the ground 24 blocks along `dirName` from `at` within 12 blocks across of a place on `trail`? */
export function overTrail(trail: Vec3[], at: Vec3, dirName: string): boolean {
  const d = COMPASS[dirName];
  if (!d) return false;
  const x = at.x + d.x * 24;
  const z = at.z + d.z * 24;
  return trail.some((p) => Math.hypot(p.x - x, p.z - z) < 12);
}

/** A quarter turn off `dirName` that is not blocked here and does not lead back over the trail. */
export function sideOffTrail(dirName: string, blocked: Set<string>, trail: Vec3[], at: Vec3): string | undefined {
  const k = COMPASS_ORDER.indexOf(dirName);
  return [COMPASS_ORDER[(k + 1) % 4]!, COMPASS_ORDER[(k + 3) % 4]!].find((w) => !blocked.has(w) && !overTrail(trail, at, w));
}

/**
 * The way to turn when `dirName` is blocked: a quarter turn (to the left when `left`, else the
 * right), then the other quarter, then back; of those not blocked here, one that does not lead back
 * over the trail first.
 */
export function turnFrom(dirName: string, left: boolean, blocked: Set<string>, trail: Vec3[], at: Vec3, main?: string): string | undefined {
  const k = COMPASS_ORDER.indexOf(dirName);
  const zig = COMPASS_ORDER[(k + (left ? 3 : 1)) % 4]!;
  let ways = [zig, COMPASS_ORDER[(k + 1) % 4]!, COMPASS_ORDER[(k + 3) % 4]!, COMPASS_ORDER[(k + 2) % 4]!].filter((w) => !blocked.has(w));
  // Back against the search's main bearing only when no other way is open here.
  const back = main ? backOf(main) : undefined;
  if (back && ways.some((w) => w !== back)) ways = ways.filter((w) => w !== back);
  return ways.find((w) => !overTrail(trail, at, w)) ?? ways[0];
}

/** The compass direction opposite `dirName`. */
export function backOf(dirName: string): string | undefined {
  const k = COMPASS_ORDER.indexOf(dirName);
  return k < 0 ? undefined : COMPASS_ORDER[(k + 2) % 4];
}

/**
 * The way a search keeps to across calls (findFortress), set by the direction it was given, or the
 * one it first went: each 'ahead' call starts on it again, and turns off it go a quarter either way,
 * not back. Recording 73's search went 469 blocks east from the portal, was turned "south, north,
 * west, north, west" round lava in one call, and its next eight calls went on west, 600 blocks back
 * over the same fortress regions; the fortress it found later was 504 blocks south of the portal.
 */
const mainBearing = new WeakMap<object, string>();

/**
 * Is there solid ground under this mob (within 30 blocks), not lava or the void? What it drops lands
 * there; over lava it burns.
 */
function overGroundAt(ctx: SkillContext, p: Vec3): boolean {
  for (let dy = 1; dy <= 30; dy++) {
    const b = ctx.bot.blockAt(p.floored().offset(0, -dy, 0));
    if (!b) return false;
    if (b.name === 'lava') return false;
    if (b.boundingBox === 'block') return true;
  }
  return false;
}

function nearestBlaze(ctx: SkillContext, range: number, ok: (e: Entity) => boolean = () => true): Entity | undefined {
  const me = ctx.bot.entity.position;
  return Object.values(ctx.bot.entities)
    .filter((e) => e.name === 'blaze' && e.position.distanceTo(me) <= range && Math.abs(e.position.y - me.y) <= 10 && ok(e))
    .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me))[0];
}

/** Walk until no blaze is within `range` blocks (up to 15 s), to rest out of their reach. */
async function backOff(ctx: SkillContext, range: number): Promise<void> {
  const me = ctx.bot.entity.position;
  // Away from all of them at once: backing off from the nearest alone walked a bot at 6 health
  // into the range of the others, which burned it to death.
  const blazes = Object.values(ctx.bot.entities).filter((e) => e.name === 'blaze' && e.position.distanceTo(me) < range);
  if (!blazes.length) return;
  const near = blazes.map((b) => new goals.GoalNear(b.position.x, b.position.y, b.position.z, range));
  await gotoGoal(ctx, new goals.GoalInvert(new goals.GoalCompositeAny(near)), Math.min(15_000, timeLeft(ctx) - 8000)).catch(() => {});
}

/**
 * Out of the reflexes' walls and away from a crowd of blazes through the rock, as a player digs off
 * sideways into the netherrack: a straight tunnel two high the way most away from them whose next
 * blocks are solid (out of their sight from the first step), with the way in closed behind it after
 * three blocks. Returns the blocks gone along it; 0 when no way away from them runs into rock.
 * A stage bot walled in by a spawner with 7 blazes, skeletons and wither skeletons about came out of
 * its walls at full health (the reflexes take them down after 30 s), dug in again, came out again,
 * and died among them.
 */
export async function slipAway(ctx: SkillContext, blocks = 24): Promise<number> {
  const { bot } = ctx;
  const me = bot.entity.position.clone();
  // Away from the wither skeletons about as much as the blazes, and in the Nether from the other mobs
  // after the bot too (see netherCrowd).
  const blazes = crowdEntities(bot, 24);
  if (!blazes.length) return 0;
  const cx = blazes.reduce((n, e) => n + e.position.x, 0) / blazes.length;
  const cz = blazes.reduce((n, e) => n + e.position.z, 0) / blazes.length;
  const len = Math.hypot(me.x - cx, me.z - cz) || 1;
  const ax = (me.x - cx) / len;
  const az = (me.z - cz) / len;
  const feet = feetCell(bot);
  const solid = (p: Vec3) => {
    const b = bot.blockAt(p);
    return Boolean(b && b.boundingBox === 'block' && !/lava|water|fire/.test(b.name));
  };
  // Beyond the wall cell (its own wall, or rock it walled in against): at least three of the next
  // four steps solid at the feet and the head, with a floor, and nothing to dig that lets lava in.
  const rock = (d: Vec3) => {
    let n = 0;
    for (let k = 2; k <= 5; k++) {
      const c = feet.plus(d.scaled(k));
      if (!digSafety(bot, c).ok || !digSafety(bot, c.offset(0, 1, 0)).ok) return 0;
      if (solid(c) && solid(c.offset(0, 1, 0)) && solid(c.offset(0, -1, 0))) n++;
    }
    return n;
  };
  const way = COMPASS_ORDER.map((name) => ({ name, d: COMPASS[name]!, dot: COMPASS[name]!.x * ax + COMPASS[name]!.z * az }))
    .filter((o) => o.dot > 0.2)
    .map((o) => ({ ...o, rock: rock(o.d) }))
    .filter((o) => o.rock >= 3)
    .sort((a, b) => b.dot - a.dot)[0];
  if (!way) return 0;
  ctx.log(`${describeCrowd(bot, 24)} round the ${shelterOf(bot)?.type === 'hole' ? 'hole' : 'walls'}: tunnelling off ${way.name} through the rock`);
  // Out through its own wall into the rock is under cover too, up to the way in closed behind it: the
  // reflexes leave those steps to it (see walkingCovered) unless something follows it in and hits.
  // Side run 10's bot, alight at 11 health with 6 blazes round its walls, had its wall dug for the
  // tunnel, the walls counted as given up, and the flee reflex ran it back out (1 block, a blaze's
  // fireball, 6 health); it burned to death walled in again. Past that the reflexes are as ever: the
  // rock was looked at only four steps on, and the tunnel can open into a cave.
  walkingCovered(bot, true);
  try {
    await tunnel(ctx, way.name, 3).catch(() => '');
    const back = bot.entity.position.floored().minus(way.d);
    const filler = () => buildBlock(bot);
    for (const c of [back, back.offset(0, 1, 0)]) {
      const f = filler();
      if (f && passable(bot.blockAt(c))) await placeAt(ctx, f.name, c).catch(() => '');
    }
  } finally {
    walkingCovered(bot, false);
  }
  if (timeLeft(ctx) > 8000) await tunnel(ctx, way.name, Math.max(0, blocks - 3)).catch(() => '');
  const moved = bot.entity.position.minus(me);
  return Math.round(moved.x * way.d.x + moved.z * way.d.z);
}

/** Mobs on foot that make the ground under the reflexes' walls no place to come down to. */
const GROUND_FOES = /^(wither_skeleton|piglin_brute|hoglin|zoglin|magma_cube|skeleton|zombie|husk|drowned|vindicator|pillager|ravager|warden)$/;

/**
 * How near the spot a bot comes down to a mob on foot must be to keep it up in its walls: 8 blocks,
 * but a magma cube hops slowly and a small one dies at a sword hit. A big one counts within 6, a
 * small one within 3, a tiny one not at all. The first check of the way down, in the `bridge` case,
 * stayed up in its walls six turns out of six for a magma cube by the spot 10 blocks down.
 */
export function groundFoeRange(e: { name?: string; metadata?: unknown[] }): number {
  if (e.name !== 'magma_cube') return 8;
  const size = cubeSize(e);
  return size >= 4 ? 6 : size >= 2 ? 3 : 0;
}

/**
 * The way down out of the reflexes' walls on a bridge or pillar of the bot's own, through the block
 * it stands on (see dropOutOfWalls): where it comes down, and how far it falls. Or why there is none:
 * no floor within `maxDrop` blocks straight down, the fall costing so much that less than 10 health
 * would be left, lava, fire, water or magma on the way or at the bottom, no covered hole to dig where
 * it lands (rock three deep, solid all round it; see shelterPlan), or mobs on foot near the spot
 * (see groundFoeRange).
 */
export function dropPlan(ctx: SkillContext, maxDrop = 12): { landing: Vec3; drop: number } | { why: string } {
  const { bot } = ctx;
  const feet = feetCell(bot);
  const under = bot.blockAt(feet.offset(0, -1, 0));
  if (!under || under.boundingBox !== 'block' || !under.diggable || under.name === 'bedrock') return { why: 'nothing to dig out from under it' };
  if (!digSafety(bot, under.position).ok) return { why: `not digging the ${under.name} under it (${digSafety(bot, under.position).why})` };
  for (let dy = 2; dy <= maxDrop + 1; dy++) {
    const c = feet.offset(0, -dy, 0);
    const b = bot.blockAt(c);
    if (!b) return { why: `${fmt(c)} is not loaded` };
    if (/lava|fire|water|magma|campfire|cobweb|powder_snow|pointed_dripstone|sweet_berry/.test(b.name)) return { why: `${b.name} ${dy} blocks down` };
    if (passable(b)) continue;
    const landing = c.offset(0, 1, 0);
    const drop = dy - 1;
    // Fall damage is a point for each block past the third, whatever the armour.
    if (bot.health - Math.max(0, drop - 3) < 10) return { why: `a ${drop}-block fall at health ${Math.round(bot.health)}` };
    const hole = shelterPlan(bot, ctx.mcData, landing);
    if (!hole.ok) return { why: `no hole to dig ${drop} blocks down at ${fmt(landing)} (${hole.why})` };
    const foe = Object.values(bot.entities).find((e) => e !== bot.entity && GROUND_FOES.test(e.name ?? '') && e.position.distanceTo(landing) < groundFoeRange(e));
    if (foe || angryPiglins(bot).some((e) => e.position.distanceTo(landing) < 12)) return { why: `${foe?.name ?? 'angry zombified piglins'} by the spot ${drop} blocks down` };
    return { landing, drop };
  }
  return { why: `no floor within ${maxDrop} blocks down` };
}

/**
 * Down out of the reflexes' walls on a bridge or pillar of the bot's own, over ground no more than
 * 12 blocks below, where there is no rock round the walls to tunnel off into (see slipAway) and too
 * few blocks for a covered way (see coveredWay): through the floor, as a player drops off a bridge
 * to the ground, straight into a covered hole there (see shelterPlan), and off from it through the
 * rock, which gives back blocks to build with. At 16 health or more, and only where dropPlan finds
 * the way down safe. The reflexes leave the drop and the dig to it (see walkingCovered), and keep the
 * hole as theirs (see adoptHole). Returns how far it went off through the rock and what it did, or
 * undefined where it did not go down. Recording 73's bot, walled in on its own bridge one wide 10
 * blocks over a warped forest, 13 blocks from a spawner, with 8 to 12 blazes about and 12 blocks
 * left, waited in those walls turn after turn at full health for over an hour, with no rods.
 */
export async function dropOutOfWalls(ctx: SkillContext): Promise<{ went: number; note: string } | undefined> {
  const { bot } = ctx;
  if (shelterOf(bot)?.type !== 'box' || bot.health < 16) return undefined;
  const plan = dropPlan(ctx);
  if ('why' in plan) {
    ctx.log(`no way down out of the walls: ${plan.why}`);
    return undefined;
  }
  const from = feetCell(bot);
  ctx.log(`down out of the walls at ${fmt(from)}: ${plan.drop} blocks to ${fmt(plan.landing)}, then into the rock there`);
  handOverShelter(bot);
  walkingCovered(bot, true);
  let holeAt: Vec3 | undefined;
  try {
    allowDropDig(bot, from.offset(0, -1, 0));
    await digAt(ctx, from.offset(0, -1, 0));
    allowDropDig(bot);
    const end = Date.now() + 4000;
    while (Date.now() < end && !(bot.entity.onGround && bot.entity.position.y < from.y - 1)) await sleepCtx(ctx, 100);
    const here = feetCell(bot);
    if (!bot.entity.onGround || here.y >= from.y) return { went: 0, note: `dug out the floor of the walls at ${fmt(from)} but did not come down (at ${fmt(here)})` };
    const hole = shelterPlan(bot, ctx.mcData, here);
    if (!hole.ok) return { went: 0, note: `came down ${from.y - here.y} blocks out of the walls to ${fmt(here)} (health ${Math.round(bot.health)}/20), and found no hole to dig there (${hole.why})` };
    for (const p of hole.cells) {
      await digAt(ctx, p);
      const until = Date.now() + 2000;
      while (Date.now() < until && bot.entity.position.y > p.y + 0.1) await sleepCtx(ctx, 100);
    }
    // The dug blocks picked up before one goes over the head.
    if (!filler(ctx)) await sleepCtx(ctx, 600);
    const f = filler(ctx);
    if (!f) return { went: 0, note: `came down out of the walls and dug a hole at ${fmt(here)}, with nothing to roof it with` };
    await placeAt(ctx, f.name, hole.cells[0]!);
    adoptHole(bot, here, hole.cells[0]!);
    holeAt = here;
  } finally {
    allowDropDig(bot);
    walkingCovered(bot, false);
  }
  const went = await slipAway(ctx).catch((err) => {
    checkAbort(ctx);
    log.debug(`dropOutOfWalls: slipAway: ${(err as Error).message}`);
    return 0;
  });
  const down = `came down ${plan.drop} blocks out of the reflexes' walls into a covered hole at ${fmt(holeAt!)} (health ${Math.round(bot.health)}/20)`;
  return { went, note: went > 0 ? `${down}, and tunnelled ${went} blocks off through the rock` : `${down}; no way off through the rock from it yet` };
}

/**
 * A covered way out (see coveredWay) cut off part way (the time limit, a reflex that stopped the
 * code to eat), to go on with on the next call: where it got to, and from what.
 */
const coveringOut = new WeakMap<object, { from: Vec3; at: number; end: Vec3 }>();

/**
 * Out of the reflexes' walls where there is no rock to tunnel off into (on top of a pillar one wide,
 * on a bridge over the drop), under cover all the way, as a player boxes a way out block by block:
 * each step walls round the next cell first (its sides, roof and far end, and a floor where there is
 * none), then opens it and steps in, so no blaze ever sees the bot. Down its own pillar where that
 * takes it further from them, else across. Goes on until `want` blocks from `from` (out of a blaze
 * spawner's 16-block range, past which it makes no more), or out of blocks or time. Returns the
 * steps gone and why it stopped. Recording 53's bot, walled in on its own pillar 6 blocks from a
 * spawner, stayed there 10 minutes while the blazes about went from 2 to 19 (no rock round a pillar
 * to tunnel off into), with 0 rods.
 */
export async function coveredWay(
  ctx: SkillContext,
  from: Vec3,
  want = 22,
  maxSteps = 40,
  opts: { toward?: () => Vec3 | undefined; keepOpen?: (c: Vec3) => boolean; reserve?: number } = {},
): Promise<{ steps: number; why: string }> {
  const { bot } = ctx;
  const centre = from.offset(0.5, 0.5, 0.5);
  const far = (c: Vec3) => c.offset(0.5, 0.5, 0.5).distanceTo(centre);
  // Towards a cell instead (see coveredFetch): the closer the better.
  let target: Vec3 | undefined;
  const gain = (c: Vec3) => (target ? -c.distanceTo(target) : far(c));
  const keep = (c: Vec3) => opts.keepOpen?.(c) ?? false;
  const key = (c: Vec3) => `${c.x},${c.y},${c.z}`;
  let been = new Set<string>([key(feetCell(bot))]);
  const down = new Vec3(0, -1, 0);
  const notLava = (c: Vec3) => !/lava/.test(bot.blockAt(c)?.name ?? 'lava');
  // A cell to wall: shut already, or open (or a fence, a pane: thin) and safe to put a block in.
  const sealAt = async (c: Vec3): Promise<boolean> => {
    if (seals(bot.blockAt(c))) return true;
    if (!passable(bot.blockAt(c))) {
      if (!digSafety(bot, c).ok) return false;
      await digAt(ctx, c).catch(() => {});
    }
    const f = filler(ctx);
    if (!f || !passable(bot.blockAt(c))) return false;
    await placeAt(ctx, f.name, c).catch((err) => {
      checkAbort(ctx);
      log.debug(`coveredWay: ${fmt(c)}: ${(err as Error).message}`);
    });
    return seals(bot.blockAt(c));
  };
  // The steps from a cell: down through the floor onto firm ground, or across (dug through if
  // need be), with a floor there or one to put down over open air.
  const coveredMoves = (F: Vec3, skip: Set<string>) => {
    const moves: Array<{ name: string; d: Vec3; to: Vec3; bridge: boolean }> = [];
    const under = F.plus(down);
    if (!skip.has(key(under)) && !passable(bot.blockAt(under)) && digSafety(bot, under).ok && standable(bot.blockAt(under.plus(down)))) {
      moves.push({ name: 'down', d: down, to: under, bridge: false });
    }
    for (const name of COMPASS_ORDER) {
      const d = COMPASS[name]!;
      const to = F.plus(d);
      if (skip.has(key(to))) continue;
      if ([to, to.offset(0, 1, 0)].some((c) => !passable(bot.blockAt(c)) && !digSafety(bot, c).ok)) continue;
      const floor = to.plus(down);
      const bridge = !standable(bot.blockAt(floor));
      if (bridge && (!passable(bot.blockAt(floor)) || !notLava(floor))) continue;
      moves.push({ name, d, to, bridge });
    }
    return moves;
  };
  // The farthest from them a few steps on can get without putting a floor down.
  const reach = (c: Vec3, skip: Set<string>, depth: number): number => {
    let best = gain(c);
    if (depth <= 0) return best;
    for (const m of coveredMoves(c, skip)) {
      if (m.bridge) continue;
      skip.add(key(m.to));
      best = Math.max(best, reach(m.to, skip, depth - 1));
      skip.delete(key(m.to));
    }
    return best;
  };
  // All of them shut before the cell they wall is opened: a blaze in one of them (it floats close
  // to walls) takes no block. Once more after a moment, else not that way.
  const sealAll = async (cells: Vec3[]) => {
    for (let round = 0; round < 2; round++) {
      let open: Vec3 | undefined;
      for (const c of cells) if (!keep(c) && !(await sealAt(c))) open ??= c;
      if (!open) return;
      if (round === 0) await sleepCtx(ctx, 400);
      else throw new SkillError(`could not wall ${fmt(open)} (${bot.blockAt(open)?.name ?? 'unloaded'})`);
    }
  };
  handOverShelter(bot);
  let steps = 0;
  let why = '';
  let fails = 0;
  let atTarget = 0;
  // Under cover all the way: the reflexes leave the walk to it (see walkingCovered).
  walkingCovered(bot, true);
  try {
    while (opts.toward || far(feetCell(bot)) < want) {
      checkAbort(ctx);
      if (opts.toward) {
        const t = opts.toward();
        if (!t) {
          why = 'nothing left to fetch';
          break;
        }
        // A new cell to make for: back along its own covered way is fine too.
        if (!target || !t.equals(target)) {
          target = t;
          been = new Set([key(feetCell(bot))]);
          atTarget = 0;
        }
        if (feetCell(bot).equals(target)) {
          if (++atTarget >= 3) {
            why = `could not pick up what lies at ${fmt(target)}`;
            break;
          }
          await sleepCtx(ctx, 400);
          continue;
        }
      }
      if (steps >= maxSteps) {
        why = `${steps} steps`;
        break;
      }
      if (timeLeft(ctx) < 6000) {
        why = 'the time limit';
        break;
      }
      // Enough kept back to wall in once more where it stops (the hide reflex's ring and roof): job
      // 736's bot boxed 22 steps out, left with 7 blocks, and burned to death in a corner.
      if (fillerCount(ctx) < (opts.reserve ?? 16)) {
        why = `down to the ${opts.reserve ?? 16} blocks kept for walls`;
        break;
      }
      const F = feetCell(bot);
      const options: Array<{ name: string; d: Vec3; to: Vec3; score: number; bridge: boolean }> = [];
      for (const m of coveredMoves(F, been)) {
        // Scored by how far from them it leads in a few steps on what is there (down a pillar goes
        // on; a step onto the walls' own floor ring ends at the drop). A floor to put down costs a
        // block and leads out over the drop, to nowhere a walk goes on from: last.
        const ahead = m.bridge ? gain(m.to) : reach(m.to, new Set([...been, key(m.to)]), 5);
        options.push({ ...m, score: ahead - gain(F) - (m.bridge ? 1 : 0) });
      }
      // Out over the drop only when nothing else leads away: still covered, and out of their range.
      const way =
        options.filter((o) => o.score > 0.02).sort((a, b) => b.score - a.score)[0] ??
        options.filter((o) => o.bridge && o.score + 1 > 0.02).sort((a, b) => b.score - a.score)[0];
      if (!way) {
        why = target ? `no way on towards ${fmt(target)}` : 'no way on further from them';
        break;
      }
      try {
        if (way.name === 'down') {
          await sealAll(COMPASS_ORDER.map((n) => way.to.plus(COMPASS[n]!)));
          await digAt(ctx, way.to);
          const t0 = Date.now();
          while (Date.now() - t0 < 2000 && !(bot.entity.onGround && bot.entity.position.y < F.y - 0.5)) await sleepCtx(ctx, 50);
        } else {
          const up = new Vec3(0, 1, 0);
          const head = way.to.plus(up);
          const left = new Vec3(way.d.z, 0, -way.d.x);
          // Something solid to put the walls against: the cells themselves, blocked first if open.
          // Not needed with a floor under each wall (the walls a block up go on top of those): on
          // a fortress floor those two blocks put down and dug out again took a third of each step.
          if (way.bridge) await sealAt(way.to.plus(down));
          const floored = [way.to.plus(left), way.to.minus(left), way.to.plus(way.d)].every((c) => !passable(bot.blockAt(c)) || standable(bot.blockAt(c.plus(down))));
          // (Not the cell a drop lies in: a block put there pushes it off.)
          if (!floored && passable(bot.blockAt(way.to)) && !keep(way.to)) await sealAt(way.to);
          if (!floored && passable(bot.blockAt(head)) && !keep(way.to)) await sealAt(head);
          const walls = [way.to.plus(left), way.to.minus(left), head.plus(left), head.minus(left), head.plus(up), way.to.plus(way.d), head.plus(way.d)];
          await sealAll(walls);
          if (!standable(bot.blockAt(way.to.plus(down)))) throw new SkillError(`no floor at ${fmt(way.to.plus(down))}`);
          await digAt(ctx, head);
          await digAt(ctx, way.to);
          if (!(await stepAhead(ctx, way.to))) await gotoGoal(ctx, new goals.GoalBlock(way.to.x, way.to.y, way.to.z), 4000);
        }
      } catch (err) {
        checkAbort(ctx);
        log.debug(`coveredWay ${way.name} to ${fmt(way.to)}: ${(err as Error).message}`);
        been.add(key(way.to));
        if (++fails >= 3) {
          why = (err as Error).message;
          break;
        }
        continue;
      }
      if (!feetCell(bot).equals(way.to)) {
        been.add(key(way.to));
        if (++fails >= 3) {
          why = `the step to ${fmt(way.to)} did not take`;
          break;
        }
        continue;
      }
      been.add(key(way.to));
      steps++;
      if (!opts.toward) coveringOut.set(bot, { from, at: Date.now(), end: feetCell(bot) });
    }
  } finally {
    walkingCovered(bot, false);
  }
  if (opts.toward) {
    ctx.log(`covered way: ${steps} steps over to ${fmt(feetCell(bot))} (${why})`);
    return { steps, why };
  }
  if (!why) why = `${Math.round(far(feetCell(bot)))} blocks from them`;
  if (why === 'the time limit' && steps > 0) coveringOut.set(bot, { from, at: Date.now(), end: feetCell(bot) });
  else coveringOut.delete(bot);
  ctx.log(`covered way: ${steps} steps to ${fmt(feetCell(bot))}, ${Math.round(far(feetCell(bot)))} blocks from ${fmt(from)} (${why})`);
  return { steps, why };
}

/**
 * Off somewhere else (travelTo, explore) from the reflexes' walls or hole with a crowd of 4 or more
 * blazes, wither skeletons and other mobs after the bot about, any at 10 health or less (see
 * netherCrowd, crowdToLeaveUnderCover): away from them under cover first, as killBlazes leaves a crowd, never out
 * among them. Off through the rock (slipAway), else a covered way walled in as it goes (with the
 * blocks for it). With neither, it stays in for now. Returns undefined with no crowd (or not in
 * cover), else what it did and whether the bot is still in. Recording 60's bot, out of food in its
 * walls by a spawner at 9 health, was sent back to its portal: the walk dug out of the walls among 7
 * blazes, and it was down to 6 health and in a hole within 10 s. Recording 66's bot, dug in 3 deep
 * under a spawner in a block of bricks at the end of a fortress bridge (open air all round it, so no
 * rock to tunnel off into), was sent back for food with 129 blocks in its bag; the covered way was
 * for walls only, and it stayed in that hole turn after turn while the blazes went from 7 to 11.
 */
export async function leaveCrowdUnderCover(ctx: SkillContext): Promise<{ note: string; stayed: boolean } | undefined> {
  const { bot } = ctx;
  const kind = shelterOf(bot)?.type;
  const crowd = kind === 'hole' || kind === 'box' ? netherCrowd(bot) : 0;
  if (crowd < crowdToLeaveUnderCover(bot.health)) return undefined;
  const where = kind === 'hole' ? 'hole' : 'walls';
  const them = describeCrowd(bot);
  // Taken before the bot moves: what it leaves, and whether that is a crowd of blazes (see crowdToLeave).
  const spawner = bot.findBlocks({ matching: blockIds(ctx, ['spawner']), maxDistance: 24, count: 1 })[0];
  const left = crowdToLeave(bot.entity.position, spawner, crowdEntities(bot, 24));
  const went = await slipAway(ctx).catch((err) => {
    checkAbort(ctx);
    log.debug(`leaveCrowdUnderCover: slipAway: ${(err as Error).message}`);
    return 0;
  });
  // The crowd marked where it is (see crowdToLeave), not where the bot came out: bench job1239's bot
  // tunnelled 24 blocks off from 7 blazes, and its 40 blocks off them were reckoned from its tunnel's end.
  if (went >= 8) {
    noteLeft(bot, left);
    return { note: `Tunnelled ${went} blocks off through the rock from ${them} round the reflexes' ${where}`, stayed: false };
  }
  let tried = '';
  const inNow = shelterOf(bot)?.type;
  if ((inNow === 'box' || inNow === 'hole') && fillerCount(ctx) >= 20 && timeLeft(ctx) > 20_000) {
    const way = await coveredWay(ctx, left.from).catch((err: Error) => {
      checkAbort(ctx);
      return { steps: 0, why: err.message };
    });
    if (way.steps > 0) {
      noteLeft(bot, left);
      return {
        note: `Boxed a way out ${way.steps} steps from ${them} round the reflexes' ${where}, walled in as it went (${way.why})`,
        stayed: way.why === 'the time limit',
      };
    }
    tried = `; a covered way out got nowhere (${way.why})`;
  }
  // Too few blocks for that, and ground not far under the walls: down to it and into the rock.
  if (went < 8 && shelterOf(bot)?.type === 'box' && fillerCount(ctx) < 20) {
    const down = await dropOutOfWalls(ctx).catch((err: Error) => {
      checkAbort(ctx);
      return { went: 0, note: `the way down out of the walls failed (${err.message})` };
    });
    if (down) {
      if (down.went >= 8 || !left.blazes) noteLeft(bot, left);
      return { note: `${down.note[0]!.toUpperCase()}${down.note.slice(1)}, from ${them}`, stayed: down.went < 8 };
    }
  }
  if (went > 0) {
    if (!left.blazes) noteLeft(bot, left);
    return { note: `Tunnelled ${went} blocks off through the rock from ${them} round the reflexes' ${where}`, stayed: false };
  }
  await sleepCtx(ctx, Math.min(15_000, Math.max(0, timeLeft(ctx) - 3000)));
  const why = tried || (fillerCount(ctx) < 20 ? ' or blocks for a covered way' : '');
  return { note: `Stayed in the reflexes' ${where}: ${describeCrowd(bot)} about, and no rock to tunnel off through${why}`, stayed: true };
}

/**
 * How big a crowd (see netherCrowd) round the reflexes' hole or walls has the code leave them under
 * cover rather than walk out: 4 at good health, any at 10 or less. Recording 71's bot, dug in 3 deep
 * by a spawner, at 2 health with 3 blazes about and nothing to eat, was sent back for food: the walk
 * set off up out of the hole among them, and a blaze killed it 6 s later.
 */
export function crowdToLeaveUnderCover(health: number): number {
  return health <= 10 ? 1 : 4;
}

/**
 * Blocks a covered fetch keeps back, for the walls round the bot where it ends up and a way back out.
 * Job 734's bot boxed its way towards rods until it was out of blocks, then had none to wall in with
 * among 12 blazes, and was burned to death in the open.
 */
export const COVER_RESERVE = 24;
/** Blocks each covered step leaves behind on open ground: two walls a side, a roof, and the front pair dug out again for the next. */
export const COVER_STEP_BLOCKS = 5;
/** Steps (across and along) to the nearest rod lying among a crowd that a covered fetch goes for. */
export const COVER_FETCH_STEPS = 8;

/** Where an item lies: the cell it rests in (on a floor block, it sits at the top of it). */
function itemCell(e: Entity): Vec3 {
  return e.position.offset(0, 0.1, 0).floored();
}

/**
 * Over to drops (of `names`) lying among a crowd, under cover all the way (see coveredWay): each step
 * walled round before it is taken, and the cell a drop lies in left open (a block put there pushes
 * the drop off). A player at a fortress boxes a way over to the rods rather than walk out into the
 * blazes for them. A test bot shot 9 blazes dead from its walls 22 blocks from a spawner, walked out
 * for the 4 rods lying by the spawner turn after turn, and was walled in again 3 s later each time:
 * 1 rod in 20 turns. Only drops on firm ground within `radius` blocks, on the bot's own level.
 * Returns what it picked up.
 */
export async function coveredFetch(ctx: SkillContext, names: string[], radius = 24, maxSteps = 30, reserve = COVER_RESERVE): Promise<{ got: number; steps: number; why: string }> {
  const { bot } = ctx;
  const count = () => names.reduce((n, x) => n + countItem(bot, x), 0);
  const before = count();
  const start = bot.entity.position.clone();
  const drops = () =>
    Object.values(bot.entities).filter((e) => {
      if (e.name !== 'item' || Math.hypot(e.position.x - start.x, e.position.z - start.z) > radius) return false;
      // On its own level: the covered way goes across, and down only through solid ground.
      if (Math.abs(e.position.y - start.y) > 1.5) return false;
      const item = (e as unknown as { getDroppedItem?: () => { name: string } | null }).getDroppedItem?.();
      return Boolean(item && names.includes(item.name)) && overGroundAt(ctx, e.position.offset(0, 0.5, 0));
    });
  const toward = () => {
    const here = bot.entity.position;
    const d = drops().sort((a, b) => a.position.distanceTo(here) - b.position.distanceTo(here))[0];
    return d ? itemCell(d) : undefined;
  };
  const keepOpen = (c: Vec3) => drops().some((e) => itemCell(e).equals(c));
  const way = await coveredWay(ctx, feetCell(bot), 0, maxSteps, { toward, keepOpen, reserve });
  await sleepCtx(ctx, 300);
  return { got: count() - before, steps: way.steps, why: way.why };
}

/**
 * killBlazes(n = 1): fight blazes until n more blaze rods are in the inventory. Goes to the nearest
 * blaze spawner and waits beside it for blazes to come, fighting with the shield up between swings.
 * Under 14 health it backs off out of their range and heals to 18 first; stops to report if it can't.
 */
/**
 * Spawners the bot could not get near, by position: after two misses it looks for another one, for
 * 5 minutes. For good, a bot that fell back from the blazes at both spawners of a fortress went on
 * looking for a third one, with 4 rods to get, for the rest of its run.
 */
const spawnerMisses = new WeakMap<object, Map<string, { n: number; at: number }>>();

/**
 * A fortress's blaze spawner: nether bricks within 7 blocks of it, and not in a place marked to keep
 * away from. A bastion's spawners hold magma cubes, among blackstone; recording 50 dug its way to one
 * as if it were a blaze spawner, past the piglin brutes it had already run from three times there,
 * and was killed by them.
 */
export function fortressSpawner(bot: Bot, fortressIds: number[], p: Vec3, avoid: Array<{ pos: Vec3; radius: number }>): boolean {
  if (avoid.some((z) => z.pos.distanceTo(p) <= z.radius)) return false;
  return bot.findBlocks({ matching: fortressIds, point: p, maxDistance: 7, count: 1 }).length > 0;
}
const SPAWNER_MISS_MS = 5 * 60_000;

/**
 * When the bot last fell back from a crowd of blazes, kept across calls: it holds the ground it fell
 * back to, and only falls back again after a minute. Falling back each time it came near the
 * spawner, then walking straight back in, a bot went to and fro for five minutes with 4 rods.
 */
const lastRetreat = new WeakMap<object, number>();

/**
 * Fights with a blaze the bot could neither see nor reach, by time, kept across calls for 3 minutes:
 * one behind the wall of a spawner room the bot stands outside of. Recording 69's bot, with a bow and
 * 11 arrows, stood on the rock 6 blocks from a spawner behind the room's brick wall and fences, picked
 * the blazes 3 to 6 blocks off inside it, held 20 s for each with no shot and no swing, fell back from
 * "6 blazes", walked back to the same spot, and did so for 10 minutes.
 */
const blindFights = new WeakMap<object, number[]>();
const BLIND_MS = 3 * 60_000;
export function blindFightsOf(bot: object): number[] {
  const now = Date.now();
  const list = (blindFights.get(bot) ?? []).filter((t) => now - t < BLIND_MS);
  blindFights.set(bot, list);
  return list;
}

/**
 * A fight that came to nothing out of sight: no kill, no shot, no swing, never in reach, and the bot
 * not hurt (the blaze could not see it either).
 */
export function blindFight(result: string, healthBefore: number, healthAfter: number): boolean {
  return /^(?:Could not get within reach|Fought \w+ but it is still alive)/.test(result) && !/\bshots?\b/.test(result) && healthAfter >= healthBefore - 0.5;
}

/** The spawner in sight from the bot's eyes: the point over its cage, where the blazes come. */
export function spawnerInSight(bot: Bot, sp: Vec3): boolean {
  return clearShot(bot, bot.entity.position.offset(0, 1.62, 0), sp.offset(0.5, 1.6, 0.5));
}

/**
 * Fortress ground the bot has already been over looking for a spawner, kept across calls for 10
 * minutes: a bot that only ruled out the exact blocks it walked to went back and forth inside one
 * stretch of corridor 15 blocks long for minutes, and each new call started over.
 */
const fortressWalked = new WeakMap<object, Array<{ p: Vec3; at: number }>>();
const WALKED_MS = 10 * 60_000;
function walkedOf(bot: object): Array<{ p: Vec3; at: number }> {
  const now = Date.now();
  const list = (fortressWalked.get(bot) ?? []).filter((w) => now - w.at < WALKED_MS);
  fortressWalked.set(bot, list);
  return list;
}

/**
 * Fortress floors well above or below the bot that it could not get to, kept across calls for 10
 * minutes, with the ground round them: a bot on a roof one block thick, 14 blocks over a fortress
 * floor with a drop on every side, tried the floor under it again each call for nine turns, a block
 * further along the roof each time, before it went on through the fortress.
 */
/**
 * Where the bot left a crowd of blazes, kept across calls for 5 minutes: no spawner within 40 blocks
 * of it is gone to meanwhile, nor fortress floor there walked to. Blazes despawn only once no player
 * is within 32 blocks of them. Recording 44 left 8 round one spawner, and its next turn went to
 * another 30 blocks from them; they stayed, and it spent its last 6 minutes hiding from 4 to 9 at a
 * time, with no more kills.
 */
const crowdsLeft = new WeakMap<object, Array<{ p: Vec3; at: number }>>();
export const CROWD_ZONE = 40;
/**
 * The crowds left, less those that are gone (see crowdGone): a crowd shot down from the walls is no
 * reason to keep away. Recording 71's bot shot 5 blazes dead from walls by a spawner, one left, then
 * held back from where they died, 18 to 24 blocks off, as it had left a crowd of 8 there 99 s before.
 */
export function crowdsLeftOf(bot: Bot): Array<{ p: Vec3; at: number }> {
  const now = Date.now();
  const me = bot.entity?.position;
  const blazes = Object.values(bot.entities).filter((e) => e.name === 'blaze').map((e) => e.position);
  const list = (crowdsLeft.get(bot) ?? []).filter((z) => {
    if (now - z.at >= SPAWNER_MISS_MS) return false;
    if (!me || !crowdGone(z, me, blazes)) return true;
    log.debug(`the crowd of blazes left at ${z.p.floored()} is gone: ${blazes.filter((b) => b.distanceTo(z.p) < 32).length} within 32 blocks of it`);
    return false;
  });
  crowdsLeft.set(bot, list);
  return list;
}
/** Where the bot left a crowd of blazes, now (see crowdsLeftOf). */
export function noteCrowdLeft(bot: Bot, p: Vec3): void {
  crowdsLeftOf(bot).push({ p: p.clone(), at: Date.now() });
}
/**
 * A crowd of blazes left at a place is gone: the bot within 48 blocks of it (near enough that any
 * blaze still there is known to it) and at most one blaze within 32 blocks of it, the rest shot or
 * despawned.
 */
export function crowdGone(zone: { p: Vec3 }, me: Vec3, blazes: readonly Vec3[]): boolean {
  return zone.p.distanceTo(me) < 48 && blazes.filter((b) => b.distanceTo(zone.p) < 32).length <= 1;
}
/**
 * What a way out of the reflexes' walls or hole leaves (see coveredWay): the spawner, when there are
 * 3 or more blazes within 20 blocks and the bot is within 20 blocks of it, else the middle of the
 * crowd round it. And whether that is a crowd of blazes to keep away from for a while (see
 * noteCrowdLeft): 3 or more blazes within 20 blocks, not wither skeletons and the like alone, which
 * neither a spawner makes more of nor drop rods. Recording 81's bot, walled in on a bridge 22 blocks
 * from a spawner with 6 wither skeletons about and no blaze within 20, boxed a way out 1 step "from"
 * the spawner (it was already 22 off), marked a crowd left there, and then let every rod shot down by
 * that spawner lie: 3 rods, 18 to 31 blocks off, gone after 300 s.
 */
export function crowdToLeave(
  me: Vec3,
  spawner: Vec3 | undefined,
  mobs: ReadonlyArray<{ name?: string; position: Vec3 }>,
): { from: Vec3; spawner?: Vec3; blazes: boolean } {
  const blazes = mobs.filter((e) => e.name === 'blaze' && e.position.distanceTo(me) < 20).length >= 3;
  if (spawner && blazes && spawner.offset(0.5, 0.5, 0.5).distanceTo(me) < 20) return { from: spawner, spawner, blazes };
  const middle = mobs.length ? mobs.reduce((v, e) => v.plus(e.position.scaled(1 / mobs.length)), new Vec3(0, 0, 0)).floored() : me.floored();
  return { from: middle, blazes };
}
/**
 * Where the bot left a crowd under cover that is not one of blazes (wither skeletons and the like, see
 * crowdToLeave), kept for 5 minutes: travelTo's way on goes round it (see roundCrowd), as a player
 * who has just got away from them goes round, not back through. Recording 86's bot, out of food in
 * walls in a fortress with 7 wither skeletons about, was sent back to its portal 510 blocks north: it
 * boxed a covered way 9 blocks south from them, then walked back north along it and on past its end,
 * met one of them 3 blocks off 6 blocks from where they had been, and was dead 15 s later among 6.
 * Kept apart from the crowds of blazes, which keep the bot from rods there too (see crowdToLeave).
 */
const walkersLeft = new WeakMap<object, Array<{ p: Vec3; at: number }>>();
export function walkersLeftOf(bot: object): Array<{ p: Vec3; at: number }> {
  const now = Date.now();
  const list = (walkersLeft.get(bot) ?? []).filter((z) => now - z.at < SPAWNER_MISS_MS);
  walkersLeft.set(bot, list);
  return list;
}
/** A crowd left under cover (see leaveCrowdUnderCover): one of blazes (see noteCrowdLeft), else of walkers. */
function noteLeft(bot: Bot, left: { from: Vec3; blazes: boolean }): void {
  if (left.blazes) noteCrowdLeft(bot, left.from);
  else walkersLeftOf(bot).push({ p: left.from.clone(), at: Date.now() });
}
/** Within 40 blocks of a crowd of blazes left less than 5 minutes ago. */
export function nearCrowdLeft(zones: ReadonlyArray<{ p: Vec3; at: number }>, p: Vec3, now = Date.now()): boolean {
  return zones.some((z) => now - z.at < SPAWNER_MISS_MS && z.p.distanceTo(p) < CROWD_ZONE);
}

const floorMisses = new WeakMap<object, Array<{ p: Vec3; at: number }>>();
function floorMissesOf(bot: object): Array<{ p: Vec3; at: number }> {
  const now = Date.now();
  const list = (floorMisses.get(bot) ?? []).filter((m) => now - m.at < WALKED_MS);
  floorMisses.set(bot, list);
  return list;
}
/** Within 10 blocks across and 4 up or down of a floor the bot could not get to. */
function nearMissedFloor(bot: object, p: Vec3): boolean {
  return floorMissesOf(bot).some((m) => Math.hypot(m.p.x - p.x, m.p.z - p.z) < 10 && Math.abs(m.p.y - p.y) < 4);
}

/** Blazes the bot failed to reach, by entity id: kept across calls so a new turn doesn't try the same ones. */
const blazeMisses = new WeakMap<object, Map<number, number>>();
function missesOf(bot: object): Map<number, number> {
  let m = blazeMisses.get(bot);
  if (!m) blazeMisses.set(bot, (m = new Map()));
  return m;
}

/**
 * Walk over to the drops (of `names`) lying where a mob died at `at`, as a player does after a kill
 * from afar: not into lava after them (they burn there), and not for more than 40 s. Only rods and
 * pearls are fetched, each worth a walk round: a rod on a wall top 14 blocks from a blaze bench bot's
 * perch was a 76-move way round, and walks cut at 20 s ended 7 to 11 blocks short (test:rod-walk).
 */
export async function fetchDrops(ctx: SkillContext, at: Vec3, names: string[], radius = 5): Promise<number> {
  const { bot } = ctx;
  await sleepCtx(ctx, 700); // the drop falls to the ground first
  const wanted = (e: Entity) => {
    const item = (e as unknown as { getDroppedItem?: () => { name: string } | null }).getDroppedItem?.();
    return !item || names.includes(item.name);
  };
  const drops = Object.values(bot.entities).filter(
    (e) => e.name === 'item' && Math.hypot(e.position.x - at.x, e.position.z - at.z) <= radius && e.position.y <= at.y + 2 && e.position.y >= at.y - 24 && wanted(e),
  );
  const before = names.reduce((n, x) => n + countItem(bot, x), 0);
  log.debug(`fetchDrops: ${drops.length} drop(s) within ${radius} of ${at.floored()}, ${Math.round(at.distanceTo(bot.entity.position))} blocks off`);
  for (const d of drops.slice(0, 3)) {
    if (timeLeft(ctx) < 10_000 || !bot.entities[d.id]) continue;
    // Still falling, or come to rest: what it lands on, down the column, is lava or no ground at all.
    let floor: { name: string; y: number } | undefined;
    for (let dy = 0; dy <= 30 && !floor; dy++) {
      const b = bot.blockAt(d.position.floored().offset(0, -dy, 0));
      if (!b) break;
      if (b.name === 'lava' || b.boundingBox === 'block') floor = { name: b.name, y: b.position.y };
    }
    if (!floor || floor.name === 'lava') continue;
    ctx.log(`to the drop where a mob died, ${Math.round(d.position.distanceTo(bot.entity.position))} blocks off`);
    // To where it lands, not where it is in the air. Lying more than 2 blocks down, off the side of
    // a one-wide bridge, say: down to it as a player jumps down, with health to spare (see withDrops).
    // With drops of 2 at most the walk's search found no way down, and its plans that came nearest
    // bridged and towered on in the air: a bot at the end of its bridge, 7 blocks over the floor a
    // blaze's rod lay on, never went down for it in its 20 s (test:bridge-drop).
    const goal = new goals.GoalNear(d.position.x, floor.y + 1, d.position.z, 1);
    const ms = Math.min(40_000, timeLeft(ctx) - 8000);
    const down = bot.entity.position.y - (floor.y + 1) > 2;
    await (down ? withDrops(bot, () => gotoGoal(ctx, goal, ms, { drops: true })) : gotoGoal(ctx, goal, ms)).catch((e: Error) => {
      log.debug(`fetchDrops: the walk to ${d.position.floored()} ended: ${e.message.slice(0, 200)}`);
    });
    await sleepCtx(ctx, 250);
  }
  return names.reduce((n, x) => n + countItem(bot, x), 0) - before;
}

/** Where blazes died lately (and when), for the next call to walk over to for the rods. */
const blazeDeaths = new WeakMap<Bot, { p: Vec3; at: number }[]>();
/** Bots in a call to killBlazes now (which keeps its own list of deaths meanwhile). */
const killingBlazes = new WeakSet<Bot>();
const watchingBlazes = new WeakSet<Bot>();

/**
 * Notes, from a bot's first call to killBlazes on, where blazes die between calls too: a reflex
 * often stops the call and then fights on, and its kills were lost. A bot on a fortress ledge killed
 * 8 blazes so in 30 turns, most of them while no call was running, and came away with 1 rod.
 */
/** A blaze died at p, now: the next call to killBlazes walks over for its rod (see blazeDeaths). */
export function noteBlazeDeath(bot: Bot, p: Vec3): void {
  const list = (blazeDeaths.get(bot) ?? []).filter((d) => Date.now() - d.at < 240_000).slice(-15);
  list.push({ p: p.clone(), at: Date.now() });
  blazeDeaths.set(bot, list);
}
function watchBlazeDeaths(bot: Bot): void {
  if (watchingBlazes.has(bot)) return;
  watchingBlazes.add(bot);
  bot.on('entityDead', (e: Entity) => {
    if (e.name !== 'blaze' || killingBlazes.has(bot) || !bot.entity || e.position.distanceTo(bot.entity.position) > 48) return;
    noteBlazeDeath(bot, e.position);
    log.debug(`a blaze died at ${e.position.floored()} between calls to killBlazes, ${e.position.distanceTo(bot.entity.position).toFixed(1)} blocks off`);
  });
  watchRods(bot);
}

/**
 * Logs each blaze rod that drops near the bot and what became of it: picked up, burnt in lava or
 * fire, or out of sight. A bench of three 20-turn runs saw 28 blazes die and kept 6 rods, and the
 * log could not tell where the rest went (a blaze drops one half the time).
 */
export function watchRods(bot: Bot): void {
  const lying = new Map<number, { from: Vec3; at: number }>();
  const near = (e: Entity) => !!bot.entity && e.position.distanceTo(bot.entity.position) <= 48;
  bot.on('itemDrop', (e: Entity) => {
    if (lying.has(e.id) || !near(e)) return;
    const item = (e as unknown as { getDroppedItem?: () => { name: string } | null }).getDroppedItem?.();
    if (item?.name !== 'blaze_rod') return;
    lying.set(e.id, { from: e.position.clone(), at: Date.now() });
    log.debug(`rods: a blaze rod dropped at ${e.position.floored()}, ${e.position.distanceTo(bot.entity.position).toFixed(1)} blocks off`);
  });
  bot.on('playerCollect', (by: Entity, e: Entity) => {
    const r = lying.get(e.id);
    if (!r) return;
    lying.delete(e.id);
    const who = by === bot.entity ? 'picked up' : `taken by ${by?.name ?? 'something'}`;
    log.debug(`rods: the blaze rod dropped at ${r.from.floored()} ${who} after ${((Date.now() - r.at) / 1000).toFixed(0)} s`);
  });
  bot.on('entityGone', (e: Entity) => {
    const r = lying.get(e.id);
    if (!r) return;
    lying.delete(e.id);
    const cell = bot.blockAt(e.position.floored());
    const off = bot.entity ? e.position.distanceTo(bot.entity.position) : NaN;
    const why = cell && /lava|fire/.test(cell.name) ? `burnt (in ${cell.name})` : off > 40 ? 'out of sight' : 'gone';
    log.debug(
      `rods: the blaze rod dropped at ${r.from.floored()} ${why} after ${((Date.now() - r.at) / 1000).toFixed(0)} s, ` +
        `last at ${e.position.floored()}, ${off.toFixed(1)} blocks off`,
    );
  });
}

export async function killBlazes(ctx: SkillContext, n = 1): Promise<string> {
  const { bot } = ctx;
  inNether(ctx);
  const want = Math.max(1, Math.floor(Number(n) || 1));
  // Its way through a fortress digs too: a new pickaxe first if the last is all but worn out (see
  // keepPickaxe). A test bot's diamond one wore out on its way to a spawner 107 blocks off, and its
  // next call, from 85 blocks off, dug by hand, picking up nothing.
  await keepPickaxe(ctx);
  const start = countItem(bot, 'blaze_rod');
  const got = () => countItem(bot, 'blaze_rod') - start;
  let kills = 0;
  let note = '';
  const explored = new Set<string>();
  // Walks over to the fortress from off it, in this call, by floor (see OFF_FORTRESS).
  const offFortressTries = new Map<string, number>();
  /**
   * Where a walk on through the fortress got no nearer (the pathfinder found no way at all from
   * there, or only a column of its own up into the air): next, over to its nearest floor as from out
   * of it, unless the bot is on one.
   */
  let stuckAt: Vec3 | undefined;
  let levelMisses = 0;
  const misses = missesOf(bot);
  /** Rods already run over for (one that could not be reached is not tried again). */
  const dashed = new Set<number>();
  /** Walks set out on to each death spot's rod (see the deaths loop in blazeLoop). */
  const rodWalks = new Map<Vec3, number>();
  /** A blaze rod still lying where a blaze died at `at`, as fetchDrops looks for it. */
  const rodLiesAt = (at: Vec3) =>
    Object.values(bot.entities).some((e) => {
      if (e.name !== 'item' || Math.hypot(e.position.x - at.x, e.position.z - at.z) > 5 || e.position.y > at.y + 2 || e.position.y < at.y - 24) return false;
      const item = (e as unknown as { getDroppedItem?: () => { name: string } | null }).getDroppedItem?.();
      return item?.name === 'blaze_rod';
    });
  const unreachable = new Set<string>();
  // Worth a try: not yet missed twice, or close enough now to hit (3 blocks, a sword's reach).
  // Recording 69's bot, its arrows used up, fought the same blazes hovering 3.4 blocks off, a block
  // above it, for 20 s at a time, two a turn for 8 turns, with no swing: within 5 blocks, they were
  // never left be.
  const fresh = (e: Entity) => (misses.get(e.id) ?? 0) < 2 || e.position.distanceTo(bot.entity.position) < 3;
  // One worth stopping a walk for: in sight, or close enough to come at the bot. A bot 11 blocks under
  // its spawner stopped for blazes it could not see, stood there unable to shoot or reach them, and
  // spent its turns so (6 rods in 40 turns) instead of going on up to the spawner.
  const inView = (e: Entity) => fresh(e) && (e.position.distanceTo(bot.entity.position) < 6 || canSee(bot, e));
  const farSpawners = spawnerMisses.get(bot) ?? new Map<string, { n: number; at: number }>();
  spawnerMisses.set(bot, farSpawners);
  /** The nearest fortress spawner not given up on. */
  const fortressIds = blockIds(ctx, FORTRESS_BLOCKS);
  /** Rods lying on firm ground within `radius` blocks, on the bot's own level (see coveredFetch). */
  const rodsLying = (radius: number, near: Vec3 = bot.entity.position) =>
    Object.values(bot.entities).filter((e) => {
      if (e.name !== 'item' || Math.hypot(e.position.x - near.x, e.position.z - near.z) > radius) return false;
      if (Math.abs(e.position.y - bot.entity.position.y) > 1.5) return false;
      const item = (e as unknown as { getDroppedItem?: () => { name: string } | null }).getDroppedItem?.();
      return item?.name === 'blaze_rod' && overGroundAt(ctx, e.position.offset(0, 0.5, 0));
    });

  const pickSpawner = (range: number): Vec3 | undefined => {
    const me = bot.entity.position;
    const avoid = zonesToAvoid(bot).filter((z) => z.always);
    return bot
      .findBlocks({ matching: blockIds(ctx, ['spawner']), maxDistance: range, count: 8 })
      .filter((p) => {
        const miss = farSpawners.get(p.toString());
        if (!fortressSpawner(bot, fortressIds, p, avoid)) return false;
        if (nearCrowdLeft(crowdsLeftOf(bot), p)) return false;
        return !miss || miss.n < 2 || Date.now() - miss.at > SPAWNER_MISS_MS;
      })
      .sort((a, b) => a.distanceTo(me) - b.distanceTo(me))[0];
  };
  /** The nearest fortress spawner within r blocks, crowds left by it or not: a camp is for crowds. */
  const spawnerNear = (r: number): Vec3 | undefined => {
    const me = bot.entity.position;
    const avoid = zonesToAvoid(bot).filter((z) => z.always);
    return bot
      .findBlocks({ matching: blockIds(ctx, ['spawner']), maxDistance: r, count: 4 })
      .filter((p) => fortressSpawner(bot, fortressIds, p, avoid))
      .sort((a, b) => a.distanceTo(me) - b.distanceTo(me))[0];
  };
  // Fighting blazes is this skill's job: the fight and flee reflexes leave lone blazes to it (they
  // still step in at low health, for a creeper or a wither skeleton, or to dig in from a volley),
  // instead of stopping it each time one comes close, after which the next turn starts it over.
  let release = claim(bot, 'mob:blaze');
  // Where blazes died, shot from afar by this skill or the reflexes: a rod drops there, and a player
  // walks over for it. A bot shot five dead 18 to 25 blocks off, picked up only what lay within 8
  // blocks, and had no rods.
  // Kept from call to call: a turn's call often ends (its time up, a reflex) just after a kill, and
  // the rod lies 5 minutes before it despawns. Two of five kills in a run were never walked over to so.
  const diedAt = new Map<Vec3, number>();
  /** Death spots passed over for a crowd there: kept for a later call, once it has gone. */
  const heldDeaths: Vec3[] = [];
  const deaths: Vec3[] = (blazeDeaths.get(bot) ?? [])
    .filter((d) => Date.now() - d.at < 240_000 && d.p.distanceTo(bot.entity.position) < 64)
    .map((d) => {
      diedAt.set(d.p, d.at);
      return d.p;
    });
  const overGround = (e: Entity) => overGroundAt(ctx, e.position);
  // Declared before blazeLoop() is called below: a const declared after that call is not there yet
  // when blazeLoop uses it. Side run 2's bot, walled in 21 blocks from a spawner at full health with
  // no bow, failed three turns at once on that, was sent to "move on" and climbed out among as many as 13 blazes.
  const witherSkeletonWithin = (r: number) => Object.values(bot.entities).some((e) => e.name === 'wither_skeleton' && e.position.distanceTo(bot.entity.position) < r);
  const onDead = (e: Entity) => {
    if (e.name === 'blaze' && e.position.distanceTo(bot.entity.position) < 48) {
      const p = e.position.clone();
      deaths.push(p);
      diedAt.set(p, Date.now());
      log.debug(`killBlazes: a blaze died at ${e.position.floored()} (${overGround(e) ? 'over ground' : 'over lava or a drop'}), ${e.position.distanceTo(bot.entity.position).toFixed(1)} blocks off`);
    }
  };
  watchBlazeDeaths(bot);
  killingBlazes.add(bot);
  bot.on('entityDead', onDead);
  try {
    return await blazeLoop();
  } finally {
    release();
    killingBlazes.delete(bot);
    bot.removeListener('entityDead', onDead);
    blazeDeaths.set(
      bot,
      [...deaths, ...heldDeaths].map((p) => ({ p, at: diedAt.get(p) ?? Date.now() })),
    );
  }

  /**
   * The blaze to fight now, if any. With a bow, one in sight up to 32 blocks off (one behind a wall
   * means walking round to see it first). Away from the spawner's level (under its fortress, or far
   * off), only one in view: go on up to the spawner for the rest, where they can be seen and shot or
   * reached.
   */
  /**
   * Off to 40 blocks from a crowd of blazes left (see crowdsLeftOf) and wait there for them to despawn
   * (they do with the bot 32 blocks or more off), as a player does. Returns undefined to go on: a
   * blaze came after it, the crowd is gone, or its 5 minutes are up; else the note to end the call on.
   */
  async function waitOffCrowd(z: { p: Vec3; at: number }, mustGetOff = false): Promise<string | undefined | false> {
    if (bot.entity.position.distanceTo(z.p) < CROWD_ZONE) {
      ctx.log(`${mustGetOff ? 'the other spawner far off' : 'no other spawner'}: off to 40 blocks from the blazes left at ${fmt(z.p)}`);
      await gotoGoal(ctx, new goals.GoalInvert(new goals.GoalNear(z.p.x, z.p.y, z.p.z, CROWD_ZONE)), Math.min(25_000, timeLeft(ctx) - 8000)).catch(() => {});
    }
    // Under 33 blocks from them still (no way off found), they never despawn: no use waiting there.
    // With `mustGetOff`, false then, for the caller to go elsewhere.
    if (mustGetOff && bot.entity.position.distanceTo(z.p) < 33 && !pickBlaze()) return false;
    const until = z.at + SPAWNER_MISS_MS;
    const held = () => crowdsLeftOf(bot).includes(z);
    while (Date.now() < until && held() && timeLeft(ctx) > 10_000 && !pickBlaze()) await sleepCtx(ctx, 500);
    if (pickBlaze() || Date.now() >= until || !held()) return undefined;
    return `; waiting ${Math.round(bot.entity.position.distanceTo(z.p))} blocks from the blazes left at ${fmt(z.p)} for them to despawn (${Math.round((until - Date.now()) / 1000)} s to go): call again`;
  }
  function pickBlaze(): Entity | undefined {
    // Snowballs as no bow (see hasBow): the walls by the spawner, not shots from the open.
    const shooter = hasBow();
    const home = pickSpawner(48);
    const here = bot.entity.position;
    const offLevel = home !== undefined && (Math.abs(home.y + 1 - here.y) > 4 || home.distanceTo(here) > 16);
    // One out of sight goes on the list only when close (it comes at the bot): a bot picked one 17
    // blocks off behind the fortress wall, found nowhere to see it from, and stood 20 s for nothing.
    const near = (e: Entity) => e.position.distanceTo(here) < 8 || canSee(bot, e);
    // A blaze shot over lava drops its rod into the lava. With a bow, one over solid ground first, as
    // a player waits for it to drift over the fortress floor; one over lava only once it is close
    // (it is shooting at the bot then). A bot shot five dead 19 to 28 blocks off and had no rods.
    if (shooter) {
      const ground = nearestBlaze(ctx, 32, (e) => fresh(e) && canSee(bot, e) && overGround(e));
      if (ground) return ground;
      const close = nearestBlaze(ctx, 14, (e) => fresh(e) && canSee(bot, e));
      if (close) return close;
    }
    // With only a sword, one it can walk up to: over the floor and no higher than it reaches, within
    // 12 blocks. A sword-only stage bot went after blazes 13 blocks off and more, over lava or high up,
    // and could not get within reach of them, turn after turn.
    if (!shooter) return nearestBlaze(ctx, 12, (e) => fresh(e) && near(e) && overGround(e) && e.position.y - here.y < 3.5 && e.position.y - here.y > -2.5);
    return nearestBlaze(ctx, 24, (e) => (offLevel ? inView(e) : fresh(e)) && near(e) && (!shooter || e.position.distanceTo(here) < 14 || overGround(e)));
  }

  /**
   * A blaze worth stopping a walk for: with a bow, one in view within 20 blocks; with only a sword, one
   * it would go and fight (see pickBlaze). A sword-only stage bot stopped its walk to the spawner for
   * blazes it then left be, and went round that loop until its turn ran out.
   */
  function blazeToStopFor(): boolean {
    return hasBow() ? Boolean(nearestBlaze(ctx, 20, inView)) : Boolean(pickBlaze());
  }

  /**
   * A bow with arrows, to hold a spawner's blazes off from the open. Snowballs hit blazes too (3 a
   * hit, seven to a blaze), but too few and too short for that: with only those, walls by the spawner
   * as with a sword (see campBy), the reflexes striking through a window with the sword. Recording 67 carried
   * 32 snowballs, left the spawner's crowd as a bot with a bow does, sat in perch walls for 7 of its 10
   * minutes at the fortress and killed no blaze; bots with a sword in camp walls got 10 and 9 rods.
   */
  function hasBow(): boolean {
    return launcher(ctx)?.item === 'bow';
  }

  /**
   * A spot to wall in beside the spawner, two or three blocks from its cage and on its level: floor
   * under it, room for the bot, and a box that can go up round it (see boxPlan). The nearest to the
   * spawner's level first, then to the bot.
   */
  function campStand(sp: Vec3): Vec3 | undefined {
    const me = bot.entity.position;
    const out: Vec3[] = [];
    for (let dx = -3; dx <= 3; dx++) {
      for (let dz = -3; dz <= 3; dz++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) < 2) continue;
        for (let dy = -1; dy <= 1; dy++) {
          const p = sp.offset(dx, dy, dz);
          if (!standable(bot.blockAt(p.offset(0, -1, 0))) || !passable(bot.blockAt(p)) || !passable(bot.blockAt(p.offset(0, 1, 0)))) continue;
          if (!boxPlan(bot, ctx.mcData, p).ok) continue;
          out.push(p);
        }
      }
    }
    const score = (p: Vec3) => Math.abs(p.y - sp.y) * 4 + p.distanceTo(sp) + p.distanceTo(me) / 4;
    return out.sort((a, b) => score(a) - score(b))[0];
  }

  /**
   * No bow: wall in beside the spawner and let the reflexes hit the blazes that come within reach of
   * the walls (see campWalls). The note to end the turn on, or undefined if no walls went up.
   */
  async function campBy(sp: Vec3, fromWalls = false): Promise<string | undefined> {
    // Not without the blocks to keep the walls up: 10 to 13 for them, one for each window shut and
    // wall mended, and a covered way out (COVER_RESERVE in all). A test bot boxed its way out from 21
    // blazes, came back to camp with too few, opened windows at three blazes it could not shut, and
    // burned to death in its walls, the mend failing for want of a block. More from the rock first,
    // away from the blazes, as a player tops up before going back in.
    if (fillerCount(ctx) < COVER_RESERVE) {
      const had = fillerCount(ctx);
      // Not out of walls it is in for more, whoever calls: a test bot walled in by the reflexes on
      // the rock 21 blocks from the spawner, with 5 blocks, dug a block out of its own walls for
      // more, was in the open on the rock 30 s later and burned to death there.
      if (fromWalls) {
        ctx.log(`${had} blocks: too few to camp by the spawner at ${fmt(sp)}; staying in these walls`);
        return undefined;
      }
      if (shelterOf(bot)) {
        ctx.log(`${had} blocks: too few to camp by the spawner at ${fmt(sp)}; staying in the reflexes' ${shelterOf(bot)?.type === 'hole' ? 'hole' : 'walls'} till they come out`);
        return `; ${had} blocks, too few to wall in by the spawner at ${fmt(sp)} (the walls take 10 to 13, and windows, mends and a covered way out more): staying in the reflexes' ${shelterOf(bot)?.type === 'hole' ? 'hole' : 'walls'} till they come out, then more from the rock away from the blazes`;
      }
      ctx.log(`${had} blocks: too few to camp by the spawner at ${fmt(sp)}; more from the rock first, away from the blazes`);
      if (nearestBlaze(ctx, 24)) await backOff(ctx, 40);
      if (!nearestBlaze(ctx, 16)) await walkUntil(ctx, () => Boolean(nearestBlaze(ctx, 12)), (c) => restockFiller(c, COVER_RESERVE + 16)).catch(() => checkAbort(ctx));
      if (fillerCount(ctx) < COVER_RESERVE) {
        return `; ${fillerCount(ctx)} blocks, too few to wall in by the spawner at ${fmt(sp)} (the walls take 10 to 13, and windows, mends and a covered way out more): more from the rock away from the blazes first`;
      }
    }
    const stand = campStand(sp);
    if (!stand) {
      ctx.log(`no spot to wall in beside the spawner at ${fmt(sp)}`);
      return undefined;
    }
    walkingToCamp(bot, true);
    try {
      return await campAt(sp, stand, fromWalls);
    } finally {
      walkingToCamp(bot, false);
    }
  }

  async function campAt(sp: Vec3, stand: Vec3, fromWalls: boolean): Promise<string | undefined> {
    const h0 = bot.health;
    let stuck = false;
    if (!feetCell(bot).equals(stand)) {
      ctx.log(`to ${fmt(stand)}, beside the spawner at ${fmt(sp)}, to wall in there${fromWalls ? ", out of the reflexes' walls" : ''}`);
      if (fromWalls) {
        // Out through the side facing it: the walls are this code's now (see handOverShelter).
        handOverShelter(bot);
        const f = feetCell(bot);
        const dx = stand.x - f.x;
        const dz = stand.z - f.z;
        const side = Math.abs(dx) >= Math.abs(dz) ? new Vec3(Math.sign(dx), 0, 0) : new Vec3(0, 0, Math.sign(dz));
        for (const p of [f.plus(side), f.plus(side).offset(0, 1, 0)]) await digAt(ctx, p).catch(() => {});
      }
      // Nor standing in the blazes' fire while the pathfinder thinks: recording 72's bot, out of its
      // walls 8 blocks from a spawner and 3 over it, stood 10 s in one place (the pathfinder's time
      // to think) going from 20 health to 12 alight, was sent on to the spawner and back to the walk,
      // and was walled in by the reflexes at 9. Hurt or alight and not 1.5 blocks on after 2.5 s: stop.
      const from = bot.entity.position.clone();
      const t0 = Date.now();
      const standing = () => {
        stuck ||= Date.now() - t0 > 2500 && bot.entity.position.distanceTo(from) < 1.5 && (bot.health < h0 - 1 || isOnFire(bot));
        return stuck;
      };
      // There, feet on the spot: walls up at once, not when the walk says it is over. Nor on into the
      // cage's blazes once they hit it near the spawner with room for walls where it stands: up there
      // (see below). Bench job1239's bot stood 3 s on its spot 2 blocks from a spawner, the walk still
      // going, while 5 blazes a block off took it from 20 health to 10, burning; it dug in at 8 and was
      // at 2 in its hole. Two other bots that walked in so had their walls up in 3 s and got rods.
      const arrived = () => bot.entity.onGround && feetCell(bot).equals(stand);
      const hitNear = () => bot.health < h0 - 2 && feetCell(bot).distanceTo(sp) <= 6 && boxPlan(bot, ctx.mcData, feetCell(bot)).ok;
      await walkUntil(ctx, () => arrived() || bot.health < Math.min(12, h0 - 4) || standing() || hitNear(), (c) => gotoGoal(c, new goals.GoalBlock(stand.x, stand.y, stand.z), Math.min(15_000, timeLeft(ctx) - 8000))).catch((e: Error) => {
        checkAbort(ctx);
        log.debug(`campAt: walk to ${fmt(stand)}: ${e.message}`);
      });
      log.debug(`campAt: walk over at ${fmt(feetCell(bot))} after ${((Date.now() - t0) / 1000).toFixed(1)} s, health ${bot.health.toFixed(1)}${arrived() ? ', on the spot' : hitNear() ? ', hit near the spawner' : ''}`);
    }
    const feet = feetCell(bot);
    if (feet.distanceTo(sp) > 4.5 || !boxPlan(bot, ctx.mcData, feet).ok) {
      ctx.log(`could not get to ${fmt(stand)} beside the spawner (at ${fmt(feet)}${stuck ? ', not moving under fire' : ''})`);
      // Hurt on the way or stuck there, and near enough the spawner for blazes to come up to walls:
      // walls up where it stands, as a player who cannot get through does, not on again into the fire.
      const hurt = stuck || bot.health < h0 - 2;
      if (hurt && feet.distanceTo(sp) <= 12 && boxPlan(bot, ctx.mcData, feet).ok) {
        const r = await campWalls(bot, ctx.signal);
        if (r.ok) {
          return `; could not get to ${fmt(stand)} beside the spawner at ${fmt(sp)} (${stuck ? 'stood under fire' : 'hurt on the way'}, health ${Math.round(bot.health)}/20): walled in where it stood at ${fmt(feet)}, ${Math.round(feet.distanceTo(sp))} blocks from it, as a camp${hasBow() ? '' : ' with no bow'}: the reflexes hit each blaze that comes within reach of the walls through a window; call again to go on`;
        }
        ctx.log(`could not wall in where it stood: ${r.note}`);
      }
      return undefined;
    }
    const r = await campWalls(bot, ctx.signal);
    if (!r.ok) {
      ctx.log(`could not wall in by the spawner: ${r.note}`);
      return undefined;
    }
    return `; walled in at ${fmt(feet)} beside the spawner at ${fmt(sp)}${hasBow() ? '' : ' with no bow'}: the reflexes hit each blaze that comes within reach of the walls through a window opened at it, and keep the walls up while blazes come (${Math.round(CAMP_MS / 60_000)} minutes at most); call again to go on`;
  }

  /**
   * A blaze rod lying within 20 blocks, on firm ground and in view, not tried for already: one to run
   * over for between shots. Not from inside a shelter, nor hurt or alight, nor with a blaze right on
   * the bot (one within 5 blocks is fought first).
   */
  function rodToFetch(): Entity | undefined {
    if (bot.health < 14 || shelterOf(bot) || isOnFire(bot)) return undefined;
    const here = bot.entity.position;
    // Not with a blaze that can shoot it on the way: a bot fetching a rod 18 blocks off with one 6
    // blocks away went from 20 health to 11 on the walk, alight, and died hiding (6 rods). Shoot it first.
    if (nearestBlaze(ctx, 10) || nearestBlaze(ctx, 20, (e) => canSee(bot, e))) return undefined;
    return Object.values(bot.entities)
      .filter((e) => {
        if (e.name !== 'item' || dashed.has(e.id)) return false;
        const dy = e.position.y - here.y;
        if (Math.hypot(e.position.x - here.x, e.position.z - here.z) > 20 || dy > 3 || dy < -8) return false;
        const item = (e as unknown as { getDroppedItem?: () => { name: string } | null }).getDroppedItem?.();
        return item?.name === 'blaze_rod' && overGroundAt(ctx, e.position.offset(0, 0.5, 0)) && canSee(bot, e);
      })
      .sort((a, b) => a.position.distanceTo(here) - b.position.distanceTo(here))[0];
  }

  /**
   * Rods lying close by on firm ground, grabbed before falling back from a crowd, while healthy and
   * not alight, and only as long as nothing hurts on the way: a player at a spawner in the open does
   * not leave them. A bot there shot 11 blazes dead from its walls, came out to 9 more and walked off,
   * turn after turn, with the rods lying 8 to 14 blocks away: no rods after 7 turns.
   */
  /**
   * Rods lying among a crowd: boxed over to under cover (see coveredFetch), then a covered way back
   * out of the spawner's range, rather than a walk out into the blazes for them or away without them.
   */
  async function fetchUnderCover(them: string): Promise<string | undefined> {
    const rods = rodsLying(24);
    const lying = rods.length;
    // Enough blocks to get to the nearest on open ground and still wall in there.
    const here = feetCell(bot);
    const steps = Math.min(...rods.map((e) => Math.abs(itemCell(e).x - here.x) + Math.abs(itemCell(e).z - here.z)));
    // Only one a few steps off: on an open floor each step is walled and roofed anew, and a test bot
    // boxed 30 steps (some 120 blocks) towards 6 rods 10 blocks off, winding round, for 1 of them.
    if (!lying || steps > COVER_FETCH_STEPS || fillerCount(ctx) < COVER_RESERVE + COVER_STEP_BLOCKS * steps || timeLeft(ctx) < 30_000 || bot.health < 14 || isOnFire(bot)) return undefined;
    release();
    const f = await coveredFetch(ctx, ['blaze_rod'], 24, 2 * steps + 4).catch((err: Error) => {
      checkAbort(ctx);
      return { got: 0, steps: 0, why: err.message };
    });
    const blazes = Object.values(bot.entities).filter((e) => e.name === 'blaze' && e.position.distanceTo(bot.entity.position) < 24);
    const left = crowdToLeave(bot.entity.position, pickSpawner(32), blazes);
    let out = { steps: 0, why: 'no blocks or time left for it' };
    if (fillerCount(ctx) >= 10 && timeLeft(ctx) > 8000 && blazes.length) {
      out = await coveredWay(ctx, left.from).catch((err: Error) => {
        checkAbort(ctx);
        return { steps: 0, why: err.message };
      });
      if (out.steps > 0 && left.blazes) noteCrowdLeft(bot, left.from);
    }
    release = claim(bot, 'mob:blaze');
    return (
      `; boxed a way over to ${lying} blaze rod${lying > 1 ? 's' : ''} lying among ${them}, walled in as it went: picked up ${f.got} in ${f.steps} steps (${f.why})` +
      `, then ${out.steps} steps back out under cover (${out.why})${out.why === 'the time limit' ? ': call again to go on along it' : ''}`
    );
  }

  async function grabRodsNear(radius: number): Promise<void> {
    if (bot.health < 16 || isOnFire(bot) || shelterOf(bot)) return;
    const from = bot.health;
    const hurt = () => bot.health < Math.max(12, from - 3) || isOnFire(bot);
    for (let i = 0; i < 3 && !hurt() && timeLeft(ctx) > 15_000; i++) {
      const here = bot.entity.position;
      const rod = Object.values(bot.entities)
        .filter((e) => {
          if (e.name !== 'item' || dashed.has(e.id) || e.position.distanceTo(here) > radius) return false;
          const item = (e as unknown as { getDroppedItem?: () => { name: string } | null }).getDroppedItem?.();
          return item?.name === 'blaze_rod' && overGroundAt(ctx, e.position.offset(0, 0.5, 0));
        })
        .sort((a, b) => a.position.distanceTo(here) - b.position.distanceTo(here))[0];
      if (!rod) return;
      dashed.add(rod.id);
      ctx.log(`a blaze rod lies ${Math.round(rod.position.distanceTo(here))} blocks off: grabbing it before falling back`);
      await walkUntil(ctx, hurt, (c) => fetchDrops(c, rod.position.clone(), ['blaze_rod'], 1.5)).catch(() => checkAbort(ctx));
    }
  }

  async function blazeLoop(): Promise<string> {
    const retreatedAt = () => lastRetreat.get(bot) ?? 0;
    let restocked = 0;
    // No way found 33 blocks or more off a crowd left (see waitOffCrowd): on to the far spawner.
    let cannotWaitOff = false;
    while (got() < want) {
      checkAbort(ctx);
      if (timeLeft(ctx) < 10_000) {
        note = '; stopped to stay within the time limit';
        break;
      }
      // In camp walls by a spawner with no bow (see campBy): the reflexes do the fighting from them,
      // between turns; nothing for this code to do in there.
      const camp = shelterOf(bot);
      if (camp?.camp && Date.now() - camp.since < CAMP_MS && !hasBow()) {
        note = `; in the walls at ${fmt(camp.origin)} by the spawner (health ${Math.round(bot.health)}/20): the reflexes hit each blaze that comes within reach of them through a window; call again to go on`;
        break;
      }
      // Blocks for walling in (10 to 13 a time) and bridging: from the rock, while no blaze is about.
      if (fillerCount(ctx) < 16 && Date.now() - restocked > 60_000 && !nearestBlaze(ctx, 24)) {
        restocked = Date.now();
        await walkUntil(ctx, () => blazeToStopFor(), (c) => restockFiller(c, 40)).catch(() => checkAbort(ctx));
      }
      // Walled in or down a covered hole by the reflexes and still hurt: heal there, as a player
      // does, rather than walk out (a bot at 6 health walked out of its walls into 16 blazes, dead).
      if (shelterOf(bot) && bot.health < 16) {
        const h0 = bot.health;
        while (shelterOf(bot) && bot.health < 16 && timeLeft(ctx) > 12_000) {
          if (bot.food < 18) await eat(ctx).catch(() => {});
          await sleepCtx(ctx, 1000);
        }
        ctx.log(`healed in the shelter: health ${Math.round(h0)} → ${Math.round(bot.health)}/20`);
        if (bot.health < 16) {
          note = `; healing in the reflexes' shelter (health ${Math.round(bot.health)}/20): call again to go on`;
          break;
        }
      }
      // A crowd (two spawners, or blazes left to gather): a player falls back out of their range and
      // takes on the ones that follow one at a time, instead of standing in four volleys at once.
      const crowdNow = () => Object.values(bot.entities).filter((e) => e.name === 'blaze' && e.position.distanceTo(bot.entity.position) < 20).length;
      // Healed enough to go, walled or dug in with a crowd about: off through the rock, away from them
      // (see slipAway), and keep clear of that crowd for a while as when leaving one in the open.
      const hidIn = shelterOf(bot)?.type;
      // A covered way out begun on an earlier call, stopped for time: on along it.
      const begun = coveringOut.get(bot);
      if (begun && Date.now() - begun.at < 180_000 && feetCell(bot).distanceTo(begun.end) <= 1 && fillerCount(ctx) >= 10) {
        coveringOut.delete(bot);
        release();
        const way = await coveredWay(ctx, begun.from).catch((err) => {
          checkAbort(ctx);
          return { steps: 0, why: (err as Error).message };
        });
        release = claim(bot, 'mob:blaze');
        note = `; on along the covered way out from the blazes at ${fmt(begun.from)}: ${way.steps} more steps (${way.why})${way.why === 'the time limit' ? ': call again to go on' : ''}`;
        break;
      }
      // The reflexes' walls close by the spawner, with no bow: kept as a camp (see campBy) rather
      // than left by the rock, as the blazes there come within reach of them.
      // Further off (blazes keep coming while the bot is within 16 blocks of the spawner, and those
      // that lose sight of it hover 20 blocks off, out of reach): healed, over to the spawner and walls
      // up beside it, rather than off through the rock as with a bow.
      if (hidIn === 'box' && !hasBow() && !shelterOf(bot)?.camp) {
        const sp = spawnerNear(24);
        // Or further off with too few blocks to wall in again beside it (see campBy): blazes
        // come up to walls there as well, making for where they last saw the bot, and these walls
        // cost nothing more to keep (a window's block comes back as it is opened). Left to the
        // reflexes, they come down at full health 90 s on, the crowd still outside: a test bot with
        // 16 blocks, walled in 10 blocks from the spawner, came out to 11 blazes and two wither
        // skeletons, was walled in again at 3 health, came out again and burned to death.
        const off = sp ? feetCell(bot).distanceTo(sp) : Infinity;
        // However few: a window's block comes back as it is opened, and with none in hand the reflexes
        // open no window. A test bot with 3 left after the reflexes' walls went up 10 blocks from the
        // spawner was walked out of them for more, lost 5 health to the blazes on the way, and burned
        // to death on the rock. And however far, within 24 blocks: another, walled in by the reflexes
        // 21 blocks off with 12, had them taken down at full health 30 s later with blazes about, was
        // walled in again at once, and had 7 left; kept as a camp, they stay up while blazes are near.
        const few = fillerCount(ctx) < COVER_RESERVE;
        // But not as a camp further off with a crowd about, where the ground is not far under the
        // walls: down to it and into the rock for more blocks (see dropOutOfWalls, below). Recording
        // 73's bot, with 12 blocks, kept its walls on its own bridge 13 blocks from the spawner as a
        // camp for 8 minutes, and no blaze came within reach of them.
        const downFirst = off > 5 && few && netherCrowd(bot) >= 4 && bot.health >= 16 && 'landing' in dropPlan(ctx);
        if (sp && (off <= 5 || (few && !downFirst))) {
          const r = await campWalls(bot, ctx.signal);
          if (r.ok) {
            note =
              off <= 5
                ? `; kept the reflexes' walls at ${fmt(feetCell(bot))}, beside the spawner at ${fmt(sp)}, as a camp with no bow: the reflexes hit each blaze that comes within reach of them through a window; call again to go on`
                : `; ${fillerCount(ctx)} blocks, too few to wall in again beside the spawner at ${fmt(sp)}: kept the reflexes' walls at ${fmt(feetCell(bot))}, ${Math.round(off)} blocks from it, as a camp with no bow: the reflexes hit each blaze that comes within reach of them through a window; call again to go on`;
            break;
          }
        } else if (sp && bot.health >= 16 && !witherSkeletonWithin(20) && !angryPiglins(bot).length && !nearCrowdLeft(crowdsLeftOf(bot), sp)) {
          // Not back to a crowd it left less than 5 minutes ago (see crowdsLeftOf): a test bot that
          // had boxed its way 22 blocks off from 28 blazes, walled in by the reflexes there, healed and
          // walked back past 20 of them 2 minutes later, lost 10 health on the way and burned to death.
          // Not out past wither skeletons on the ground (that is slipAway's, below): a test bot,
          // walled in by the reflexes 21 blocks off with 37 blazes and 2 wither skeletons about,
          // walked out of its walls back to the spawner at 20 health and was dead in 14 s. With
          // blazes alone the walk cost 2 to 4 health: another made it through 32 and then 34, and
          // had 5 rods from its camp walls 24 minutes in. Not with zombified piglins after it (see
          // angryPiglins): they come at it on the way, and through the blazes' fire.
          const camped = await campBy(sp, true);
          if (camped) {
            note = camped;
            break;
          }
          if (!shelterOf(bot)) continue;
        }
      }
      // Wither skeletons count with the blazes, and the other mobs after the bot (see netherCrowd):
      // recording 55's bot came out of its walls to 2 of each and was killed.
      if ((hidIn === 'box' || hidIn === 'hole') && netherCrowd(bot) >= 4 && bot.health >= 16) {
        const n0 = crowdNow();
        const them = describeCrowd(bot);
        // Rods lying out among them: over to those under cover first, then out.
        const fetched = hidIn === 'box' ? await fetchUnderCover(them) : undefined;
        if (fetched) {
          note = fetched;
          break;
        }
        release();
        // Taken before the bot moves: what it leaves, and whether that is a crowd of blazes to keep
        // away from for a while (see crowdToLeave), or walkers alone.
        const left = crowdToLeave(bot.entity.position, pickSpawner(32), crowdEntities(bot, 24));
        const keepAway = left.blazes ? ' (too many at once; they despawn with the bot 32 blocks off): another spawner 40 blocks or more from them, or this one in 5 minutes' : ': call again to go on';
        const leaving = () => {
          if (left.spawner) farSpawners.set(left.spawner.toString(), { n: 2, at: Date.now() });
          if (left.blazes) noteCrowdLeft(bot, left.from);
        };
        const went = await slipAway(ctx).catch((err) => {
          checkAbort(ctx);
          log.debug(`slipAway: ${(err as Error).message}`);
          return 0;
        });
        // No rock round the walls to tunnel off into (on its own pillar, on a bridge one wide): a way
        // out walled in as it goes, off out of the spawner's range. Waiting in the walls only grew the
        // crowd: recording 53's bot stayed 10 minutes on its pillar while 2 blazes became 19.
        const coverNow = shelterOf(bot)?.type;
        if (went < 8 && (coverNow === 'box' || coverNow === 'hole') && fillerCount(ctx) >= 20) {
          const way = await coveredWay(ctx, left.from).catch((err) => {
            checkAbort(ctx);
            return { steps: 0, why: (err as Error).message };
          });
          release = claim(bot, 'mob:blaze');
          if (way.steps > 0) {
            leaving();
            const onAlong = way.why === 'the time limit' ? ': call again to go on along it' : left.blazes ? ': another spawner 40 blocks or more from them, or this one in 5 minutes' : ': call again to go on';
            note = `; boxed a way out ${way.steps} steps from ${them} round the reflexes' ${coverNow === 'hole' ? 'hole' : 'walls'}${left.spawner ? ` by the spawner at ${fmt(left.spawner)}` : ''}, walled in as it went (${way.why}${left.blazes ? '; too many at once, and they despawn with the bot 32 blocks off' : ''})${onAlong}`;
            break;
          }
          release();
        }
        // Too few blocks for that, and ground not far under the walls: down to it and into the rock.
        if (went < 8 && coverNow === 'box' && fillerCount(ctx) < 20) {
          const down = await dropOutOfWalls(ctx).catch((err: Error) => {
            checkAbort(ctx);
            return { went: 0, note: `the way down out of the walls failed (${err.message})` };
          });
          if (down) {
            release = claim(bot, 'mob:blaze');
            if (down.went >= 8) leaving();
            note = `; ${down.note}${down.went >= 8 ? ` from ${them}${keepAway}` : ': call again to go on'}`;
            break;
          }
        }
        release = claim(bot, 'mob:blaze');
        if (went >= 8) {
          leaving();
          note = `; tunnelled ${went} blocks away from ${them} round the reflexes' ${hidIn === 'hole' ? 'hole' : 'walls'}${left.spawner ? ` by the spawner at ${fmt(left.spawner)}` : ''}${keepAway}`;
          break;
        }
        if (!shelterOf(bot)) continue;
      }
      // Walled in by the reflexes with a crowd outside: stay in, eating, while they fight from the
      // walls, until they take them down (at full health) or the crowd thins. Backing off from in
      // there dug through the walls, the mend-box reflex sealed them again and broke the turn off,
      // five turns running in a stage run.
      if (shelterOf(bot)?.type === 'box' && crowdNow() >= 4) {
        const t0 = Date.now();
        const n0 = crowdNow();
        while (shelterOf(bot) && crowdNow() >= 4 && timeLeft(ctx) > 12_000) {
          if (bot.food < 18) await eat(ctx).catch(() => {});
          await sleepCtx(ctx, 1000);
        }
        ctx.log(`waited ${Math.round((Date.now() - t0) / 1000)} s in the reflexes' walls with ${n0} blazes about (${crowdNow()} now, health ${Math.round(bot.health)}/20)`);
        if (shelterOf(bot)) {
          note = `; walled in by the reflexes with ${crowdNow()} blazes about (health ${Math.round(bot.health)}/20): they fight from the walls; call again to go on`;
          break;
        }
        continue;
      }
      const crowd = crowdNow();
      // Far too many: a spawner keeps making blazes while a player is within 16 blocks of it, and
      // those that drift off no longer count against its cap, so hiding near it only grows the crowd
      // (a bot hid by one for four minutes; 4 blazes became 16, and they killed it). Leave it: they
      // despawn once the bot is 32 blocks or more off. Another spawner, or this one in a few minutes.
      // No bow, by the spawner: into walls beside it (see campBy), not back from them in the open.
      if (crowd >= 4 && !hasBow()) {
        const sp = spawnerNear(12);
        const camped = sp && (await campBy(sp));
        if (camped) {
          note = camped;
          break;
        }
      }
      // Rods lying out among them: boxed over to under cover, and out again the same way.
      if (crowd >= 4 && rodsLying(24).length) {
        const fetched = await fetchUnderCover(`${crowd} blazes`);
        if (fetched) {
          note = fetched;
          break;
        }
      }
      if (crowd >= 4) await grabRodsNear(12);
      if (crowd >= 7) {
        const home = pickSpawner(32);
        if (home) farSpawners.set(home.toString(), { n: 2, at: Date.now() });
        noteCrowdLeft(bot, home ?? bot.entity.position);
        ctx.log(`${crowd} blazes within 20 blocks: leaving ${home ? `the spawner at ${fmt(home)}` : 'them'} for a few minutes`);
        release();
        // Not out among them without a box's worth of blocks: two test bots walked off from 13 and
        // 26 blazes with 10 blocks, were cornered at the floor's edge, and burned to death there
        // ("box 12 blocks needed, 10 carried").
        if (fillerCount(ctx) < COVER_RESERVE && timeLeft(ctx) > 20_000) await restockFiller(ctx, COVER_RESERVE + 8).catch(() => fillerCount(ctx));
        await backOff(ctx, 40);
        release = claim(bot, 'mob:blaze');
        note = `; left ${crowd} blazes${home ? ` round the spawner at ${fmt(home)}` : ''} (too many at once; they despawn with the bot 32 blocks off): another spawner 40 blocks or more from them, or this one in 5 minutes`;
        break;
      }
      if (crowd >= 4 && Date.now() - retreatedAt() > 60_000) {
        ctx.log(`${crowd} blazes within 20 blocks: falling back to take them one at a time`);
        release();
        await backOff(ctx, 24);
        release = claim(bot, 'mob:blaze');
        lastRetreat.set(bot, Date.now());
        continue;
      }
      if (bot.health < 14 && !shelterOf(bot)) {
        // As a player does: back off out of the blazes' range (they shoot from 20 blocks or more and
        // set the bot alight, and there is no water here to put it out), heal, then go back in.
        // Meanwhile the reflexes look after any blaze that follows.
        release();
        // Further each time it is hurt where it rests (a blaze out of range of the first back-off
        // still in sight of it, setting it alight).
        for (const range of [28, 44, 60]) {
          await backOff(ctx, range);
          const rest = await restUp(ctx, 18, 40);
          if (!/hurt while resting/.test(rest) || timeLeft(ctx) < 15_000) break;
          ctx.log(`${rest.replace(/^Rested: /, 'resting: ')}: backing off further`);
        }
        release = claim(bot, 'mob:blaze');
        if (bot.health < 12) {
          note = `; stopped with health ${Math.round(bot.health)}/20: back off out of sight of the blazes and rest before fighting on`;
          break;
        }
      }
      // Rods dropped by a blaze the reflexes killed.
      if (Object.values(bot.entities).some((e) => e.name === 'item' && e.position.distanceTo(bot.entity.position) < 12)) {
        await pickUpNearby(ctx, 12, ['blaze_rod']).catch(() => {});
      }
      // A rod lying in sight on firm ground: a player runs over for it between shots, more blazes about
      // or not, while healthy. Round a spawner there is always another in view, and a bot that waited
      // for a moment with none shot blazes dead there through a 30-turn run and never fetched a rod.
      const rod = rodToFetch();
      if (rod && timeLeft(ctx) > 15_000) {
        dashed.add(rod.id);
        ctx.log(`a blaze rod lies ${Math.round(rod.position.distanceTo(bot.entity.position))} blocks off: running over for it`);
        // Back to the fight (or the hide reflex) at the first fireball: alight, or 3 health down.
        const from = bot.health;
        await walkUntil(ctx, () => bot.health < Math.max(12, from - 3) || isOnFire(bot), (c) => fetchDrops(c, rod.position.clone(), ['blaze_rod'], 1.5)).catch(() => checkAbort(ctx));
        continue;
      }
      // Rods lying where a crowd is (round the spawner): boxed over to under cover, not walked out to.
      const crowdAtRods = (() => {
        const rods = rodsLying(24);
        return rods.length > 0 && Object.values(bot.entities).filter((e) => e.name === 'blaze' && rods.some((r) => r.position.distanceTo(e.position) < 16)).length >= 3;
      })();
      if (crowdAtRods && !pickBlaze()) {
        const n0 = Object.values(bot.entities).filter((e) => e.name === 'blaze' && e.position.distanceTo(bot.entity.position) < 32).length;
        const fetched = await fetchUnderCover(`${n0} blazes`);
        if (fetched) {
          note = fetched;
          break;
        }
      }
      // And where one died further off, unless another blaze is in sight to shoot first. Not where a
      // crowd hangs about (4 or more within 16 blocks: as many as it falls back from, below), nor in
      // the zone of one left lately: the rods there are for a covered way (above), or for later. A
      // benchmark bot walked back six times in 8 minutes to the same 2 drops by a spawner among 10 to
      // 19 blazes, turned back by them each time, and got no rods in 20 turns. Three is not a crowd
      // there: a spawner keeps about that many by it, and another, holding back from 7 drops with 3
      // blazes about, left the spawner without them (the rods 2 blocks below it, out of the covered
      // way's reach, which keeps to its own floor).
      while (deaths.length && !pickBlaze() && timeLeft(ctx) > 15_000) {
        const at = deaths.shift()!;
        const crowd = Object.values(bot.entities).filter((e) => e.name === 'blaze' && e.position.distanceTo(at) < 16).length;
        if (crowd >= 4 || nearCrowdLeft(crowdsLeftOf(bot), at)) {
          log.debug(`killBlazes: not walking to the drop at ${at.floored()}: ${crowd >= 4 ? `${crowd} blazes within 16 blocks of it` : 'a crowd left there lately'}`);
          heldDeaths.push(at);
          continue;
        }
        await walkUntil(ctx, () => Boolean(pickBlaze()), (c) => fetchDrops(c, at, ['blaze_rod'])).catch(() => checkAbort(ctx));
        // Cut short by a blaze come into view, the rod still lying there and not near its 5 minutes:
        // kept to walk on to after that fight, as a player does, three walks at most. Side run 19's
        // bot shot a blaze dead 18 blocks off, set out for its rod, stopped for another blaze 8 blocks
        // off that it could not reach, and with the spot off its list went 40 blocks away to wait out
        // a crowd, the rod left lying.
        const tries = (rodWalks.get(at) ?? 0) + 1;
        rodWalks.set(at, tries);
        if (pickBlaze() && tries < 3 && rodLiesAt(at) && Date.now() - (diedAt.get(at) ?? Date.now()) < 270_000) {
          log.debug(`killBlazes: the walk to the drop at ${at.floored()} was cut short by a blaze, the rod still lying there: back to it after the fight`);
          deaths.unshift(at);
        }
      }
      // With a bow, any one in sight up to 32 blocks off: fightEntity shoots it. With only a sword (or
      // snowballs, which fightEntity throws at it till it is in reach), one it can walk up to.
      const blaze = pickBlaze();
      if (blaze) {
        const d = Math.round(blaze.position.distanceTo(bot.entity.position));
        const h0 = bot.health;
        const r = await fightEntity(ctx, blaze, Math.min(20, (timeLeft(ctx) - 6000) / 1000));
        ctx.log(`blaze ${d} blocks off: ${r}`);
        if (/^Killed/.test(r)) kills++;
        // One hovering out of reach (over lava or a drop): leave it after two tries.
        else misses.set(blaze.id, (misses.get(blaze.id) ?? 0) + 1);
        await pickUpNearby(ctx, 8, ['blaze_rod']);
        // Twice now with one it could neither see nor reach, by a spawner it cannot see: it is outside
        // the spawner's room. In beside the cage and walls up there, bow or not, as a player goes in
        // through the wall rather than stand outside it (see blindFightsOf).
        if (blindFight(r, h0, bot.health)) {
          const blind = blindFightsOf(bot);
          blind.push(Date.now());
          const sp = pickSpawner(16);
          if (blind.length >= 2 && sp && !spawnerInSight(bot, sp) && timeLeft(ctx) > 25_000) {
            // Not in among a crowd it cannot see, bow or not: left for a few minutes as from seven (they
            // despawn with the bot 32 blocks off), and walked in on beside fewer. Recording 85's bot,
            // with a bow, fell back from 6 blazes round a spawner in its room and 81 s later, back by it
            // (the crowd is fallen back from again only after a minute) and done with a second fight
            // with one it could not see, walked in beside the cage among them: its walls were refused
            // 6 s with blazes in their cells, it went from 18 health to 9 alight, found no way out and
            // burned to death.
            const n = crowdNow();
            if (n >= 4) {
              blind.length = 0;
              blindFights.set(bot, []);
              farSpawners.set(sp.toString(), { n: 2, at: Date.now() });
              noteCrowdLeft(bot, sp);
              ctx.log(`${n} blazes within 20 blocks: leaving the spawner at ${fmt(sp)} for a few minutes, not in beside it among them (out of sight in its room)`);
              release();
              if (fillerCount(ctx) < COVER_RESERVE && timeLeft(ctx) > 20_000) await restockFiller(ctx, COVER_RESERVE + 8).catch(() => fillerCount(ctx));
              await backOff(ctx, 40);
              release = claim(bot, 'mob:blaze');
              note = `; left ${n} blazes round the spawner at ${fmt(sp)}, out of sight in its room (too many to wall in beside it among; they despawn with the bot 32 blocks off): another spawner 40 blocks or more from them, or this one in 5 minutes`;
              break;
            }
            ctx.log(`${blind.length} fights with blazes out of sight and reach, the spawner at ${fmt(sp)} out of sight: in beside it`);
            blind.length = 0;
            blindFights.set(bot, []);
            const camped = await campBy(sp);
            if (camped) {
              note = camped;
              break;
            }
          }
        }
        if (/^Killed/.test(r) && d > 6 && !deaths.length) {
          const p = blaze.position.clone();
          deaths.push(p);
          diedAt.set(p, Date.now());
        }
        continue;
      }
      // Just fell back from a crowd: hold this ground a while and take on the ones that follow,
      // rather than walk straight back into all of them.
      if (Date.now() - retreatedAt() < 20_000) {
        await sleepCtx(ctx, 400);
        continue;
      }
      const me = bot.entity.position;
      const spawner = pickSpawner(128);
      // A crowd of blazes left less than 5 minutes ago nearer than the spawner picked, that one 48
      // blocks or more off: off to 40 blocks from the crowd and wait there for it to despawn (see
      // waitOffCrowd), then back to its spawner, as a player who knows the way there does, rather than
      // set off across the Nether for the far one. Recording 88's bot, by two spawners 105 blocks
      // apart, twice left a crowd at one and set off for the other, 101 and 73 blocks off; 3 and 5
      // minutes later, the crowd gone, it was sent back to the first, 77 and 88 blocks off by then.
      // Over five runs and two benches, 11 of 14 such walks never came within 16 blocks of the far
      // spawner.
      if (spawner && !cannotWaitOff && spawner.distanceTo(me) > FAR_SPAWNER) {
        const far = spawner.distanceTo(me);
        const zone = crowdsLeftOf(bot)
          // Near enough to tell when they are gone (see crowdGone): within 48 blocks once off them.
          .filter((z) => z.p.distanceTo(me) < far && z.p.distanceTo(me) < 52)
          .sort((a, b) => a.p.distanceTo(me) - b.p.distanceTo(me))[0];
        if (zone) {
          ctx.log(`the spawner at ${fmt(spawner)} is ${Math.round(far)} blocks off: waiting off the blazes left at ${fmt(zone.p)} for them to despawn instead`);
          const waited = await waitOffCrowd(zone, true);
          if (waited === false) {
            cannotWaitOff = true;
            ctx.log(`no way found 32 blocks or more from the blazes left at ${fmt(zone.p)}: on to the spawner at ${fmt(spawner)}`);
            continue;
          }
          if (waited) {
            note = waited;
            break;
          }
          // Gone: their spawner, passed over while they were there, is the one to go back to.
          if (!crowdsLeftOf(bot).includes(zone)) {
            for (const p of bot.findBlocks({ matching: blockIds(ctx, ['spawner']), maxDistance: 128, count: 8 })) {
              if (p.distanceTo(zone.p) < 8 && farSpawners.delete(p.toString())) ctx.log(`the blazes left at ${fmt(zone.p)} are gone: back to the spawner at ${fmt(p)}`);
            }
          }
          await sleepCtx(ctx, 250);
          continue;
        }
      }
      if (!spawner) {
        // Walk on through the fortress: to its far end, where the corridors go on.
        // Corridor floors (bricks with room to stand) near its own level, not a wall across the lava.
        const floor = (p: Vec3) => passable(bot.blockAt(p.offset(0, 1, 0))) && passable(bot.blockAt(p.offset(0, 2, 0)));
        // The floor test runs inside the search, so the 600 found are all floors: filtered after it,
        // the 600 nearest bricks were all walls and footings to a bot under the fortress, and it gave
        // up 7 blocks below the floors, then went back and forth with findFortress for 14 turns.
        const isFloor = (b: { position: Vec3 }) => floor(b.position);
        // Not at the fortress yet: out on its own bridge over the lava sea, the fortress in sight further
        // on (findFortress stopped short of it, and the plan came here with its bricks in sight). Over
        // to its nearest floor first, on a bridge of its own as findFortress goes (see approach): the walk
        // on through the fortress does not bridge over a drop, and found no way. Recording 75's bot, on
        // a perch at the end of its bridge 21 blocks over the lava sea and 40 blocks from the fortress,
        // walked for its far floors 90 blocks off: for 38 s its walk went up and down a stair of its own
        // on the perch, a way to the cavern's roof, and it came down off the stair's top past the
        // one-wide step below, fell 28 blocks into the lava and burned to death.
        const nearestFloor = bot.findBlocks({ matching: blockIds(ctx, ['nether_bricks']), maxDistance: 96, count: 1, useExtraInfo: isFloor })[0];
        // Or near its floors but on none, where the last walk on through it got no nearer (see stuckAt).
        const offFloors = stuckAt !== undefined && me.distanceTo(stuckAt) < 1.5 && !fortressIds.includes(bot.blockAt(feetCell(bot).offset(0, -1, 0))?.type ?? -1);
        stuckAt = undefined;
        if (nearestFloor && (nearestFloor.distanceTo(me) > OFF_FORTRESS || offFloors)) {
          // Not back over to floors by a crowd of blazes it left less than 5 minutes ago (see
          // crowdsLeftOf): another of the fortress's floors, or wait off them for the blazes to
          // despawn. Bench job1239's bot left 8 to 11 blazes by a spawner, and each call after came
          // back over to the same floor, "not at the fortress yet", saw them and left again: 6 calls
          // in a row, the crowd never out of its 32 blocks long enough to despawn, and no blaze killed.
          const zones = crowdsLeftOf(bot);
          const zone = zones.find((z) => z.p.distanceTo(nearestFloor) < CROWD_ZONE);
          const target = zone
            ? bot.findBlocks({ matching: blockIds(ctx, ['nether_bricks']), maxDistance: 96, count: 1, useExtraInfo: (b: { position: Vec3 }) => isFloor(b) && !nearCrowdLeft(zones, b.position) })[0]
            : nearestFloor;
          if (zone && !target) {
            const waited = await waitOffCrowd(zone);
            if (!waited) continue;
            note = waited;
            break;
          }
          // A walk a blaze broke off is taken up again after the fight, up to three times a floor; never
          // the walk on through the fortress from out here.
          const key = target!.toString();
          const tries = offFortressTries.get(key) ?? 0;
          if (tries < 3) {
            offFortressTries.set(key, tries + 1);
            ctx.log(`not at the fortress yet: over to its nearest floor${zone ? ' away from the blazes left at ' + fmt(zone.p) : ''} at ${fmt(target!)}, ${Math.round(target!.distanceTo(me))} blocks off`);
            let reached = false;
            await walkUntil(ctx, () => blazeToStopFor(), async (c) => {
              reached = await approach(c, target!, { stand: true });
            }).catch(() => {});
            if (reached || blazeToStopFor()) continue;
          }
          note = `; not at the fortress yet and could not get over to its nearest floor at ${fmt(target!)} (${Math.round(target!.distanceTo(bot.entity.position))} blocks off): findFortress() to go on toward it`;
          break;
        }
        // Onward: the farthest floor at its level that it hasn't been within 12 blocks of.
        const walked = walkedOf(bot);
        walked.push({ p: me.clone(), at: Date.now() });
        const zones = crowdsLeftOf(bot);
        const far = bot
          .findBlocks({ matching: blockIds(ctx, ['nether_bricks']), maxDistance: 96, count: 3000, useExtraInfo: isFloor })
          .filter((p) => !explored.has(p.toString()) && Math.abs(p.y + 1 - me.y) <= 6 && !walked.some((w) => w.p.distanceTo(p) < 12) && !nearCrowdLeft(zones, p))
          .sort((a, b) => b.distanceTo(me) - a.distanceTo(me))
          .slice(0, 3);
        if (!far.length) {
          // None at its own level: the fortress is over or under it. Throwing here made a bot alternate
          // a 1 s failure with a walk for 25 turns, 30 blocks from a fortress above it.
          const other = bot
            .findBlocks({ matching: blockIds(ctx, FORTRESS_BLOCKS), maxDistance: 96, count: 3000, useExtraInfo: isFloor })
            .filter((p) => !explored.has(p.toString()) && !walked.some((w) => w.p.distanceTo(p) < 12) && !nearMissedFloor(bot, p) && !nearCrowdLeft(zones, p))
            .sort((a, b) => a.distanceTo(me) - b.distanceTo(me))[0];
          if (!other && zones.length) {
            // Nowhere else to go but back to the crowd it left: wait for them to despawn, out of their
            // reach, as a player does.
            const waited = await waitOffCrowd(zones.at(-1)!);
            if (!waited) continue;
            note = waited;
            break;
          }
          if (!other) {
            if (kills || got()) break;
            // All of it walked over in the last 10 minutes and still no spawner: say so, rather than
            // send the planner to findFortress(), which finds this same fortress and stops at once.
            const missed = floorMissesOf(bot).filter((m) => m.p.distanceTo(me) < 96);
            if (missed.length) {
              throw new SkillError(
                `No blaze spawner in the part of this fortress the bot can walk; the floors at ${missed.map((m) => fmt(m.p)).join(', ')} are ${missed.every((m) => m.p.y < me.y) ? 'below' : 'out of reach'} with no way down found: findFortress('<another direction>') to come at it from another side, or another fortress`,
              );
            }
            if (bot.findBlocks({ matching: blockIds(ctx, FORTRESS_BLOCKS), maxDistance: 96, count: 1 }).length) {
              markFortressDone(bot, me);
              throw new SkillError(
                'Walked this fortress over and found no blaze spawner within 96 blocks: findFortress(\'<another direction>\') to look for another part of it or another fortress',
              );
            }
            throw new SkillError('No blaze, blaze spawner or fortress nearby: findFortress() first');
          }
          explored.add(other.toString());
          const dy = Math.round(other.y + 1 - me.y);
          ctx.log(`no corridor at this level: to the fortress floor at ${fmt(other)}, ${Math.abs(dy)} blocks ${dy > 0 ? 'up' : 'down'}`);
          let reached = false;
          await walkUntil(ctx, () => blazeToStopFor(), async (c) => {
            reached = await approach(c, other, { stand: true });
          }).catch(() => {});
          // Not reached, with no blaze to stop for: leave that floor and the ground round it, in this call
          // and the next ones, and try another part of the fortress.
          if (!reached && !blazeToStopFor()) floorMissesOf(bot).push({ p: other.clone(), at: Date.now() });
          if (!reached && !nearestBlaze(ctx, 20, fresh) && ++levelMisses >= 2) {
            note = `; could not reach the fortress floors ${dy > 0 ? 'above' : 'below'} (nearest at ${fmt(other)})`;
            break;
          }
          continue;
        }
        for (const p of far) explored.add(p.toString());
        const to = far[0]!;
        walked.push({ p: to.clone(), at: Date.now() });
        ctx.log(`no spawner in sight: on through the fortress to ${fmt(to)}`);
        const left = () => Math.hypot(to.x + 0.5 - bot.entity.position.x, to.z + 0.5 - bot.entity.position.z);
        const before = left();
        await walkUntil(ctx, () => blazeToStopFor(), (c) => gotoGoal(c, new goals.GoalNear(to.x, to.y + 1, to.z, 3), Math.min(30_000, timeLeft(ctx) - 8000))).catch(() => checkAbort(ctx));
        // In the bridge-end test a walk with no way on put 2 blocks of column under the bot in 30 s.
        if (!blazeToStopFor() && before - left() < 2) stuckAt = bot.entity.position.clone();
        continue;
      }
      // Close, and on its level: within 7 blocks but 5 or 6 under it, the bot could see few of the
      // blazes that spawned and waited there, out of the fight.
      // No bow and close by on its level: straight to a spot beside it and walls up there (see campBy),
      // the reflexes leaving the blazes on the way to it. Run from in the open by the flee reflex,
      // three blazes or more about, a sword-only stage bot never got nearer than 10 blocks in 4 turns.
      if (!hasBow() && spawner.distanceTo(me) <= 24 && Math.abs(spawner.y + 1 - me.y) <= 4 && timeLeft(ctx) > 25_000) {
        const camped = await campBy(spawner);
        if (camped) {
          note = camped;
          break;
        }
      }
      if (spawner.distanceTo(me) > 7 || Math.abs(spawner.y + 1 - me.y) > 4) {
        ctx.log(`to the spawner at ${fmt(spawner)}, ${Math.round(spawner.distanceTo(me))} blocks off`);
        // Through the rock if it is far, the last blocks on foot; stay a few blocks off the cage.
        // Through the rock if it is far or well above or below (the pathfinder alone found no way up 11
        // blocks to one), the last blocks on foot.
        if (spawner.distanceTo(me) > 16 || Math.abs(spawner.y + 1 - me.y) > 4) {
          await walkUntil(ctx, () => blazeToStopFor(), (c) => approach(c, spawner)).catch(() => checkAbort(ctx));
          // Stopped by a reflex (walls up for a blaze, a magma cube to fight): the action ends here,
          // the walk not counted as the spawner out of reach. Counted, two such stops in a minute had a
          // benchmark bot pass over a spawner 84 blocks off for 5 minutes ("no spawner in sight").
          checkAbort(ctx);
        }
        if (blazeToStopFor()) continue;
        await walkUntil(ctx, () => blazeToStopFor(), (c) => gotoGoal(c, new goals.GoalNear(spawner.x, spawner.y, spawner.z, 5), Math.min(20_000, timeLeft(ctx) - 8000))).catch(() => checkAbort(ctx));
        checkAbort(ctx);
        if (blazeToStopFor()) continue;
        // Blazes only spawn with a player within 16 blocks of the spawner.
        const left = bot.entity.position.distanceTo(spawner);
        if (left > 12) {
          const miss = farSpawners.get(spawner.toString());
          const expired = !miss || Date.now() - miss.at > SPAWNER_MISS_MS;
          farSpawners.set(spawner.toString(), { n: expired ? 1 : miss.n + 1, at: Date.now() });
          if (unreachable.has(spawner.toString())) {
            note = `; could not get near the spawner at ${fmt(spawner)} (${Math.round(left)} blocks off)`;
            break;
          }
          unreachable.add(spawner.toString());
          continue;
        }
      }
      // Blazes spawn within a few blocks of the spawner while a player is near, 10 to 40 s apart:
      // wait out the longest gap, as a player at a spawner does.
      if (timeLeft(ctx) < 15_000) {
        // Reached it with the turn all but used up: say so, not "no blaze came" after no wait at all
        // (a bot that read that walked off to another spawner).
        note = `; reached the spawner at ${fmt(spawner)} with no time left to wait there: killBlazes() again waits by it`;
        break;
      }
      if (!hasBow()) {
        const camped = await campBy(spawner);
        if (camped) {
          note = camped;
          break;
        }
      }
      ctx.log(`waiting by the spawner at ${fmt(spawner)}`);
      const waitUntil = Date.now() + Math.min(40_000, timeLeft(ctx) - 8000);
      // Until there is one to fight by the same test as the fight's: one out of view under the
      // spawner's level ended the wait at once, and the loop came straight back here, 5 times a second.
      while (Date.now() < waitUntil && !pickBlaze()) await sleepCtx(ctx, 400);
      if (!pickBlaze()) {
        const away = Object.values(bot.entities).filter((e) => e.name === 'blaze' && !fresh(e)).length;
        note = away
          ? `; waited by the spawner at ${fmt(spawner)}, but the ${away} blaze${away === 1 ? '' : 's'} there kept out of reach`
          : `; waited by the spawner at ${fmt(spawner)} but no blaze came`;
        break;
      }
    }
    return `Killed ${kills} blaze${kills === 1 ? '' : 's'}: +${got()} blaze rods (have ${countItem(bot, 'blaze_rod')})${note}`;
  }
}

export const NETHER_SKILLS: SkillDef[] = [
  {
    name: 'findFortress',
    signature: "findFortress(direction = 'ahead')",
    description:
      'In the Nether: travel one way (north/east/south/west, or ahead) until a nether fortress is in sight, then go to it. Long trips take several calls.',
    keywords: ['nether', 'fortress', 'find', 'explore', 'blaze', 'bricks'],
    source: 'base',
    run: (ctx, direction) => findFortress(ctx, direction),
  },
  {
    name: 'killBlazes',
    signature: 'killBlazes(n = 1)',
    description: 'In a nether fortress: wait by a blaze spawner and fight blazes until n more blaze rods are in the inventory; stops when health is low.',
    keywords: ['blaze', 'rod', 'fight', 'kill', 'spawner', 'fortress', 'nether'],
    source: 'base',
    run: (ctx, n) => killBlazes(ctx, n),
  },
];
