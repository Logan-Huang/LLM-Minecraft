// Built-in skills for the middle of the game, where a plan needs many careful block-by-block steps:
// digging down to diamond level without falling into lava, tunnelling, finding diamonds, making
// obsidian from lava, building and lighting a nether portal, and stepping through portals.
//
// They all dig only where it is safe: a block with lava (or water) next to it is left alone, a
// drop deeper than 3 blocks is not taken, and long jobs stop before the action's time limit and say
// how far they got, so the next turn can carry on.

import type { Bot } from 'mineflayer';
import type { Block } from 'prismarine-block';
import type { Item } from 'prismarine-item';
import { Vec3 } from 'vec3';
import pathfinderPkg from 'mineflayer-pathfinder';
import { countItem } from '../bot/inventory.js';
import { dropJunk, freeSlots, pileDistance } from '../bot/housekeeping.js';
import { log } from '../log/logger.js';
import { explore, mineBlock, placeAt } from './base.js';
import { markAvoid, zonesToAvoid } from '../bot/danger.js';
import { abortable, abortableWithin, checkAbort, FALLS, fallsSettled, gotoGoal, headUnderWater, resolveBlockNames, blockIds, sleepCtx, surface, swimOver, timeLeft, watchPlans } from './helpers.js';
import { isWaterBlock, readAir } from '../bot/water.js';
import { blockInSight, sightOf } from '../bot/sightings.js';
import { lavaRunsIn } from '../bot/lavaFlow.js';
import { burnAhead } from '../bot/burns.js';
import { feetCell } from '../reflex/senses.js';
import { guardingPiglin } from '../bot/piglinGuard.js';
import { SkillError, type SkillContext, type SkillDef } from './types.js';

const { goals } = pathfinderPkg;

export const AIRS = new Set(['air', 'cave_air', 'void_air']);
const FLUIDS = new Set(['lava', 'water', 'bubble_column']);
const UNBREAKABLE = new Set([
  'bedrock',
  'barrier',
  'end_portal_frame',
  'end_portal',
  'end_gateway',
  'nether_portal',
  'reinforced_deepslate',
  'command_block',
  'spawner',
]);
const SIDES = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
const SIX = [...SIDES, new Vec3(0, 1, 0), new Vec3(0, -1, 0)];
/** North, east, south, west as x/z steps (mineflayer yaw 0 faces north, -z). */
export const COMPASS: Record<string, Vec3> = { north: new Vec3(0, 0, -1), east: new Vec3(1, 0, 0), south: new Vec3(0, 0, 1), west: new Vec3(-1, 0, 0) };
export const COMPASS_ORDER = ['north', 'east', 'south', 'west'];

export function fmt(p: { x: number; y: number; z: number }): string {
  return `(${Math.floor(p.x)}, ${Math.floor(p.y)}, ${Math.floor(p.z)})`;
}

const nameAt = (bot: Bot, p: Vec3) => bot.blockAt(p)?.name ?? 'unloaded';

/** Air or something the bot walks through (grass, flowers, torches, snow layers). */
export function passable(b: Block | null): boolean {
  if (!b) return false;
  if (FLUIDS.has(b.name)) return false;
  return AIRS.has(b.name) || b.boundingBox === 'empty';
}

/**
 * Solid enough to stand on. Not pointed dripstone: a stalactite under the block about to be dug
 * read as the floor, and in recording 42 the bot's stairs broke into a cave 24 blocks deep; the
 * stalactite, its block gone, fell after it and killed it a second after its water bucket broke
 * the fall.
 */
export function standable(b: Block | null): boolean {
  return Boolean(b && b.boundingBox === 'block' && !FLUIDS.has(b.name) && b.name !== 'magma_block' && b.name !== 'pointed_dripstone' && !b.name.includes('powder_snow'));
}

/**
 * Can the block at p be broken without letting lava or water in, or digging out something that must
 * stay (bedrock, portals, spawners)? Lava anywhere next to it, or water above or beside it, says no.
 */
export function digSafety(bot: Bot, p: Vec3, opts: { water?: boolean } = {}): { ok: boolean; why?: string } {
  const b = bot.blockAt(p);
  if (!b) return { ok: false, why: `${fmt(p)} is not loaded` };
  if (FLUIDS.has(b.name)) return { ok: false, why: `${b.name} at ${fmt(p)}` };
  if (UNBREAKABLE.has(b.name)) return { ok: false, why: `${b.name} at ${fmt(p)} cannot be dug` };
  // Gold ore (and gold blocks, gilded blackstone, chests) with a piglin within 16 blocks: breaking it
  // turns every piglin round about on the bot, seen or not (see piglinGuard.ts).
  const pig = guardingPiglin(bot, p, 2, b.name);
  if (pig) return { ok: false, why: `${b.name} at ${fmt(p)} with a piglin ${pig.position.distanceTo(p).toFixed(0)} blocks off (breaking it angers them)` };
  for (const d of SIX) {
    const n = nameAt(bot, p.plus(d));
    if (n === 'lava') return { ok: false, why: `lava next to ${fmt(p)}` };
    // One block of a lit portal's frame gone puts it out. Recording 47's first walk in the Nether
    // tunnelled out through the side of the portal it came in by; back for food 10 minutes later, it
    // stood at a dead frame, turn after turn. The pathfinder's walks keep off it too (createBot).
    if (n === 'nether_portal' && b.name === 'obsidian') return { ok: false, why: `${fmt(p)} is in the frame of a lit nether portal` };
    if ((n === 'water' || n === 'bubble_column') && d.y >= 0 && !opts.water) return { ok: false, why: `water next to ${fmt(p)}` };
  }
  return { ok: true };
}

/**
 * Can the bot step into the open cell at p without lava running in on it? Lava in it, beside it or
 * over it says no (not under it: lava does not run up). digSafety looks at cells to be dug; an open
 * one, a pocket in the rock, was taken as it was, and side run 6's tunnel in the Nether went on into
 * one by a lava pool and the lava ran in on it (dead, with its bow, its diamond and its flint and
 * steel).
 */
export function openSafety(bot: Bot, p: Vec3): { ok: boolean; why?: string } {
  if (nameAt(bot, p) === 'lava') return { ok: false, why: `lava in ${fmt(p)}` };
  for (const d of SIX) if (d.y >= 0 && nameAt(bot, p.plus(d)) === 'lava') return { ok: false, why: `lava next to ${fmt(p)}` };
  return { ok: true };
}

/**
 * Two free slots for what is about to be mined, if the bag has fewer (one fills with the stone dug
 * on the way): junk into lava, into a hole, or on the floor (the auto-drop reflex waits for a free moment, and may have found nowhere to put it: in
 * recording 28 five obsidian, cast and mined over two turns, were left on the ground for want of a
 * slot). Returns what went.
 */
export async function makeRoom(ctx: SkillContext, item?: string, spare: string[] = []): Promise<string[]> {
  const { bot } = ctx;
  if (freeSlots(bot) >= 2) return [];
  // Room on a stack of it already: nothing to do.
  if (item && bot.inventory.items().some((i) => i.name === item && i.count < (i.stackSize ?? 64))) return [];
  const { digJunkHole } = await import('../reflex/behaviours.js');
  const drop = (tight: boolean) =>
    dropJunk(bot, 2, { hole: () => digJunkHole(ctx), pile: true, tight, spare: item ? [item, ...spare] : spare }).catch((e: Error) => {
      checkAbort(ctx);
      log.debug(`makeRoom: ${e.message}`);
      return [] as string[];
    });
  const dropped = await drop(false);
  // Still under 2 free (the junk was a few over what is kept): a stack of the bulk as well, or the
  // stone dug on the way to the block fills the one slot freed (see TIGHT_KEEP).
  if (freeSlots(bot) < 2) dropped.push(...(await drop(true)));
  if (dropped.length) log.debug(`makeRoom: dropped ${dropped.join(', ')}`);
  return dropped;
}

/**
 * Dig the block at p (with the best tool), again if sand or gravel falls into its place. Throws if
 * it is not safe to dig (see digSafety). Air and walk-through blocks are left as they are.
 */
export async function digAt(ctx: SkillContext, p: Vec3, opts: { water?: boolean } = {}): Promise<void> {
  const { bot } = ctx;
  for (let i = 0; i < 20; i++) {
    checkAbort(ctx);
    const b = bot.blockAt(p);
    if (!b) throw new SkillError(`${fmt(p)} is not loaded`);
    if (passable(b) && b.name !== 'scaffolding') return;
    if (opts.water && b.name === 'water') return;
    const safe = digSafety(bot, p, opts);
    if (!safe.ok) throw new SkillError(`Not digging ${b.name} at ${fmt(p)}: ${safe.why}`);
    // A step or two short (water from the mould pushed the bot back; recording 33 failed a turn on
    // obsidian 5.1 blocks off): step up to it, as a player does, before calling it out of reach.
    const eyeTo = () => bot.entity.position.offset(0, 1.62, 0).distanceTo(p.offset(0.5, 0.5, 0.5));
    if (!bot.canDigBlock(b) && i === 0 && eyeTo() < 8) {
      await gotoGoal(ctx, new goals.GoalNear(p.x, p.y, p.z, 2), 5000).catch((e: Error) => {
        checkAbort(ctx);
        log.debug(`digAt ${fmt(p)}: the step closer did not take: ${e.message}`);
      });
      continue;
    }
    if (!bot.canDigBlock(b)) throw new SkillError(`${b.name} at ${fmt(p)} is out of reach (${eyeTo().toFixed(1)} blocks)`);
    try {
      await abortable(ctx, bot.tool.equipForBlock(b, {}));
    } catch {
      /* dig with whatever is in hand */
    }
    // The game's own estimate: obsidian takes 9.4 s with a diamond pickaxe, five times that in water or mid-air.
    const expected = bot.digTime(b);
    if (expected > 40_000) {
      const e = bot.entity as unknown as { isInWater?: boolean; onGround?: boolean };
      const why = e.isInWater ? 'standing in water' : !e.onGround ? 'not standing on the ground' : 'the tool in hand does not speed it up';
      throw new SkillError(`Digging ${b.name} at ${fmt(p)} would take ${Math.round(expected / 1000)}s (${why})`);
    }
    const limit = Math.max(20_000, expected * 1.5 + 3000);
    const above = nameAt(bot, p.offset(0, 1, 0));
    await abortableWithin(ctx, bot.dig(b, true), limit, `Digging ${b.name} at ${fmt(p)}`, () => bot.stopDigging());
    // Sand or gravel above slides down into the hole: wait for it to land (or the column to be
    // done), then dig what came down, as a player does, before stepping in under it. Only then: a
    // wait after every block was a fifth of a second for each block of a tunnel through netherrack.
    // A wait of 120 ms saw the hole still open, with the gravel on its way down, and the bot stepped
    // in under it: recording 68's bot, digging to lava at y -53 for obsidian, was buried 8 times in
    // 92 s, 6 of its turns cut short by the unbury reflex.
    if (FALLS.test(above)) await fallsSettled(ctx, p);
  }
  throw new SkillError(`${fmt(p)} keeps filling up (a column of sand or gravel?)`);
}

/** Step to the middle of the block the bot stands on, so it drops cleanly down a 1x1 shaft. */
export async function centre(ctx: SkillContext): Promise<void> {
  const { bot } = ctx;
  const feet = bot.entity.position.floored();
  const target = feet.offset(0.5, 0, 0.5);
  for (let i = 0; i < 30; i++) {
    const p = bot.entity.position;
    const dx = target.x - p.x;
    const dz = target.z - p.z;
    if (Math.hypot(dx, dz) < 0.15) break;
    await bot.look(Math.atan2(-dx, -dz), bot.entity.pitch, true);
    bot.setControlState('forward', true);
    bot.setControlState('sneak', true);
    await sleepCtx(ctx, 50);
  }
  bot.setControlState('forward', false);
  bot.setControlState('sneak', false);
}

/** Wait until the bot stands on the ground at or below y (after dropping into a hole it dug). */
async function landed(ctx: SkillContext, y: number, ms = 2500): Promise<boolean> {
  const { bot } = ctx;
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (bot.entity.onGround && bot.entity.position.y <= y + 0.05) return true;
    await sleepCtx(ctx, 50);
  }
  return false;
}

/**
 * Sand or gravel (see FALLS) with air, a plant or water under it, or only more of it down to such a
 * gap: ground that falls away when a block beside or over it is dug. Generated in caves, gravel hangs
 * over the air below it until something touches it. In side run 16's dripstone cave the stairs down
 * took such a block as the floor of their next step: digging the step out over it, the bot let it
 * fall into the cave, and the walk on to the step, with no floor there now, ended with the bot's own
 * floor gone too, the stalactite under it with it. The bot fell 14 blocks and the stalactite after it.
 */
function loose(bot: Bot, p: Vec3): boolean {
  for (let d = 0; d < 8; d++) {
    const b = bot.blockAt(p.offset(0, -d, 0));
    if (!b) return true;
    if (FALLS.test(b.name)) continue;
    return passable(b) || FLUIDS.has(b.name);
  }
  return true;
}

/**
 * How far the bot would fall into the air below p (0 when p itself is solid), and what it lands on.
 * Infinity when it lands in lava or water too shallow to break the fall... or nowhere in 8 blocks.
 * Sand or gravel over a gap (see loose) is no floor: it falls with the bot, so the fall is to what
 * holds it up.
 */
function dropBelow(bot: Bot, p: Vec3): { depth: number; onto: string } {
  for (let d = 0; d < 8; d++) {
    const b = bot.blockAt(p.offset(0, -d, 0));
    if (!b) return { depth: Infinity, onto: 'unloaded' };
    if (b.name === 'lava') return { depth: Infinity, onto: 'lava' };
    if (FALLS.test(b.name) && loose(bot, b.position)) continue;
    if (standable(b)) return { depth: d, onto: b.name };
    if (FLUIDS.has(b.name)) return { depth: d, onto: b.name };
  }
  return { depth: Infinity, onto: 'nothing' };
}

/** Is digging straight down from feet safe for the next blocks (no lava, no deep drop, no water)? */
function shaftSafe(bot: Bot, feet: Vec3): boolean {
  const below = feet.offset(0, -1, 0);
  const b = bot.blockAt(below);
  if (!b || !standable(b) || !digSafety(bot, below).ok) return false;
  // Where it lands after digging `below`: needs solid ground within 2 more blocks, and no lava in the
  // 3x3 column for 3 blocks further down (a cave roof breaking into a lava lake).
  const fall = dropBelow(bot, below.offset(0, -1, 0));
  if (fall.depth > 2 || fall.onto === 'water') return false;
  for (let dy = 1; dy <= 4; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        if (nameAt(bot, below.offset(dx, -dy, dz)) === 'lava') return false;
      }
    }
  }
  return true;
}

/** Which way the bot faces, as a compass name. */
export function facing(bot: Bot): string {
  const yaw = bot.entity.yaw;
  const dx = -Math.sin(yaw);
  const dz = -Math.cos(yaw);
  if (Math.abs(dx) > Math.abs(dz)) return dx > 0 ? 'east' : 'west';
  return dz > 0 ? 'south' : 'north';
}

/** The way a bot's staircase or tunnel goes, kept between calls so it doesn't zigzag. */
export const heading = new WeakMap<Bot, string>();

/**
 * The directions in the order given, but those whose next cell is nearer junk the bot dropped (a
 * covered junk hole beside its shaft) later: digging on past it, the bot picks the junk back up
 * through the rock. Recording 53's bot did, three times in a minute, and in a test the shaft's
 * sidestep over a cave went 4 blocks straight past the hole and brought back 1664 cobblestone.
 * Junk 4 blocks off or more makes no difference.
 */
export function junkLast(bot: Bot, feet: Vec3, names: string[]): string[] {
  const off = (n: string) => Math.min(4, pileDistance(bot, feet.plus(COMPASS[n]!)));
  return [...names].sort((a, b) => off(b) - off(a));
}

/**
 * One step of a staircase: clear the three blocks in front (head height, feet height, one below) and
 * step down into it. Turns to the next direction when that way has lava, water or a deep drop.
 */
export async function stairStep(ctx: SkillContext, down: boolean): Promise<string> {
  const { bot } = ctx;
  const feet = bot.entity.position.floored();
  const first = heading.get(bot) ?? facing(bot);
  const order = junkLast(bot, feet, [0, 1, 3, 2].map((k) => COMPASS_ORDER[(COMPASS_ORDER.indexOf(first) + k) % 4]!));
  const why: string[] = [];
  for (const dirName of order) {
    const d = COMPASS[dirName]!;
    const front = feet.plus(d);
    const next = down ? front.offset(0, -1, 0) : front;
    const cells = down ? [front.offset(0, 1, 0), front, next] : [front.offset(0, 1, 0), front];
    const unsafe = cells.map((c) => (passable(bot.blockAt(c)) ? { ok: true } : digSafety(bot, c))).find((s) => !s.ok);
    if (unsafe) {
      why.push(`${dirName}: ${unsafe.why}`);
      continue;
    }
    const fall = dropBelow(bot, next.offset(0, -1, 0));
    if (fall.depth > 2 || FLUIDS.has(fall.onto)) {
      why.push(`${dirName}: ${fall.onto === 'lava' ? 'lava below' : FLUIDS.has(fall.onto) ? 'water below' : 'a deep drop'}`);
      continue;
    }
    for (const c of cells) await digAt(ctx, c);
    heading.set(bot, dirName);
    await gotoGoal(ctx, new goals.GoalBlock(next.x, next.y - fall.depth, next.z), 8000);
    return dirName;
  }
  throw new SkillError(`No safe way ${down ? 'down' : 'on'} from ${fmt(feet)} (${why.join('; ')}). Move a few blocks away and try again.`);
}

/** Torches every few steps underground: mobs don't spawn in the light, and the way back is lit. */
async function lightTheWay(ctx: SkillContext, at: Vec3): Promise<void> {
  const { bot } = ctx;
  if (countItem(bot, 'torch') < 2) return;
  // Not in the Nether: its mobs come whatever the light, so a torch there costs a stop and a torch for nothing.
  if (String(bot.game?.dimension).includes('nether')) return;
  const b = bot.blockAt(at);
  if (!b || !AIRS.has(b.name)) return;
  if ((b as unknown as { skyLight?: number }).skyLight && (b as unknown as { skyLight: number }).skyLight > 7) return;
  if (!standable(bot.blockAt(at.offset(0, -1, 0)))) return;
  // Not near a mob spawner: a blaze spawner (or any other) only works in the dark, and the bot may
  // want what comes out of it.
  const spawner = ctx.mcData.blocksByName.spawner?.id;
  if (spawner !== undefined && bot.findBlocks({ matching: spawner, maxDistance: 20, count: 1 }).length) return;
  try {
    await placeAt(ctx, 'torch', at);
  } catch {
    /* no torch this time */
  }
}

const GROUND = /^(grass_block|dirt|coarse_dirt|podzol|rooted_dirt|stone|deepslate|andesite|diorite|granite|tuff|sand|red_sand|gravel|sandstone|red_sandstone|terracotta|\w+_terracotta|snow_block|moss_block|mud|clay|calcite|netherrack|end_stone)$/;

/** In or over water (a lake, a river, the sea): digging down here would flood the hole. */
export function wet(bot: Bot): boolean {
  const feet = bot.entity.position.floored();
  return [feet, feet.offset(0, 1, 0), feet.offset(0, -1, 0)].some((p) => FLUIDS.has(nameAt(bot, p)));
}

/**
 * Where a way down was flooded: digDown found water on every side of its stairs, or broke into a
 * flooded cave. The ore bench's first iron spot (17 December), on an island in a frozen sea, climbed
 * out of such a pocket and ended on the sea; the next dig down walked back to dry ground on the
 * island, over the same pocket, and dug into the water again. A player digs down somewhere else.
 */
const wetWaysDown = new WeakMap<Bot, Array<{ x: number; z: number; dim: string }>>();
/** How far from a flooded way down the next one is dug. */
export const WET_WAY_R = 16;
const dimOf = (bot: Bot) => String(bot.game?.dimension ?? 'overworld');

export function noteWetWayDown(bot: Bot, p: Vec3): void {
  const list = wetWaysDown.get(bot) ?? [];
  const dim = dimOf(bot);
  if (!list.some((w) => w.dim === dim && Math.hypot(w.x - p.x, w.z - p.z) < 4)) list.push({ x: Math.floor(p.x), z: Math.floor(p.z), dim });
  while (list.length > 12) list.shift();
  wetWaysDown.set(bot, list);
  log.debug(`digDown: a flooded way down noted at ${fmt(p)}`);
}

/** The flooded way down within WET_WAY_R blocks across of `p`, if any. */
export function nearWetWayDown(bot: Bot, p: Vec3): { x: number; z: number } | undefined {
  const dim = dimOf(bot);
  return wetWaysDown.get(bot)?.find((w) => w.dim === dim && Math.hypot(w.x + 0.5 - p.x, w.z + 0.5 - p.z) < WET_WAY_R);
}

/**
 * The nearest dry ground within `radius` blocks across and 8 up or down: a solid block with two of
 * air above it and no water or lava beside them, so a hole dug there stays dry. With `avoidWet`, none
 * within WET_WAY_R of a way down found flooded (noteWetWayDown). Column by column, in
 * rings out from the bot, the first such block going down each column. (It used to take the 400
 * nearest ground blocks and keep the dry ones; underground all 400 lay inside the rock, and a bot on
 * a cave floor by an underground lake was told there was no dry ground within 48 blocks.)
 */
export function dryGround(bot: Bot, from: Vec3, radius = 48, avoidWet = false): Vec3 | undefined {
  const c = from.floored();
  const ok = (p: Vec3): boolean => {
    if (avoidWet && nearWetWayDown(bot, p)) return false;
    // Room to stand: air, or a snow layer or plants (snowy plains, a meadow), which a player walks through.
    if (!GROUND.test(nameAt(bot, p)) || !passable(bot.blockAt(p.offset(0, 1, 0))) || !passable(bot.blockAt(p.offset(0, 2, 0)))) return false;
    // Nor ice beside it: a frozen lake's water lies just under the ice.
    for (const d of SIDES) {
      for (const dy of [0, 1]) {
        const n = nameAt(bot, p.plus(d).offset(0, dy, 0));
        if (FLUIDS.has(n) || /^(frosted_)?ice$/.test(n)) return false;
      }
    }
    return true;
  };
  let best: Vec3 | undefined;
  let bestD = Infinity;
  for (let r = 0; r <= radius; r++) {
    // Nothing on a later ring can beat one found by more than the ring's width.
    if (best && r > bestD + 1) break;
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
        for (let dy = 8; dy >= -8; dy--) {
          const p = c.offset(dx, dy, dz);
          if (!ok(p)) continue;
          const d = p.offset(0.5, 1, 0.5).distanceTo(from);
          if (d < bestD) {
            best = p;
            bestD = d;
          }
          break;
        }
      }
    }
  }
  return best;
}

/**
 * The dry ground at the surface nearest the column of `near` (across only), within `radius`, and
 * at least `margin` blocks from any water or lava for 4 blocks down: somewhere to come ashore on
 * the way to a place out over (or under) the sea or a lake, and to dig down from without the shaft
 * opening into the water at its side. The ground is looked for from 12 over `near.y` down to 12 under
 * it, the first ground block with room to stand on it from the top of each column.
 */
export function dryShore(bot: Bot, near: Vec3, radius = 40, margin = 2): Vec3 | undefined {
  const c = near.floored();
  const fluidNear = (p: Vec3): boolean => {
    for (let dy = -4; dy <= 1; dy++) {
      for (let dx = -margin; dx <= margin; dx++) {
        for (let dz = -margin; dz <= margin; dz++) {
          if (FLUIDS.has(nameAt(bot, p.offset(dx, dy, dz)))) return true;
        }
      }
    }
    return false;
  };
  let best: Vec3 | undefined;
  let bestD = Infinity;
  for (let r = 0; r <= radius; r++) {
    if (best && r > bestD + 1) break;
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
        for (let dy = 12; dy >= -12; dy--) {
          const p = c.offset(dx, dy, dz);
          const b = bot.blockAt(p);
          if (!b) break;
          // Down through the air, plants and trees to the column's top: water there is the sea, and
          // anything else under the top is rock, not the shore (a cave's floor).
          if (passable(b) || WOOD.test(b.name)) continue;
          if (FLUIDS.has(b.name) || !GROUND.test(b.name)) break;
          if (!passable(bot.blockAt(p.offset(0, 1, 0))) || !passable(bot.blockAt(p.offset(0, 2, 0)))) break;
          if (!fluidNear(p)) {
            const d = Math.hypot(dx, dz);
            if (d < bestD) {
              best = p;
              bestD = d;
            }
          }
          break;
        }
      }
    }
  }
  return best;
}

/**
 * Standing on ice or a thin floor over water (a frozen lake or river): a shaft or stairs down from
 * here only open into the water. A bot on a frozen lake sidestepped across the ice, tunnel after
 * tunnel, and every way down ended in "water below".
 */
export function overWater(bot: Bot): boolean {
  const feet = bot.entity.position.floored();
  const fall = dropBelow(bot, feet.offset(0, -2, 0));
  // Ice turns to water when broken; packed and blue ice do not.
  return /^(frosted_)?ice$/.test(nameAt(bot, feet.offset(0, -1, 0))) || (fall.depth <= 1 && FLUIDS.has(fall.onto));
}

/**
 * Walk to the nearest dry ground within `radius` (see dryGround). A swim on the way comes up for air
 * whenever the air runs low and goes on, as a player does: the walk's own guard stopped a bot in a
 * cave full of falling water at y 44 on the way out, turn after turn, and it never left (recording 38).
 */
function inWater(bot: Bot): boolean {
  return Boolean((bot.entity as unknown as { isInWater?: boolean }).isInWater);
}

/**
 * The lip of a bank one block over the water, just ahead of a bot at the surface swimming toward
 * `aim`: the block to cut a step into, or undefined for none. A player gets out over such a lip with
 * a jump; the bot's physics lifts it 0.9 of the 1.1 blocks and it falls back: the sea-portal test's
 * bot swam 60 blocks to the far shore and bobbed at the bank's foot until the swim gave up. The lip
 * must stand on the bank's own block at the water's level, with room over it to step into, and be
 * no harder than stone.
 */
export function bankLip(bot: Bot, aim: Vec3): Vec3 | undefined {
  const p = bot.entity.position;
  const at = (v: Vec3) => bot.blockAt(v);
  let w = p.floored();
  if (at(w)?.name !== 'water') w = w.offset(0, -1, 0);
  for (let i = 0; i < 2 && at(w.offset(0, 1, 0))?.name === 'water'; i++) w = w.offset(0, 1, 0);
  if (at(w)?.name !== 'water' || at(w.offset(0, 1, 0))?.name === 'water') return undefined;
  const dx = aim.x - p.x;
  const dz = aim.z - p.z;
  const len = Math.hypot(dx, dz);
  if (len < 0.5) return undefined;
  for (const reach of [0.8, 1.3]) {
    const c = new Vec3(Math.floor(p.x + (dx / len) * reach), w.y, Math.floor(p.z + (dz / len) * reach));
    if (c.x === w.x && c.z === w.z) continue;
    const lip = at(c.offset(0, 1, 0));
    if (!standable(at(c)) || !standable(lip) || !passable(at(c.offset(0, 2, 0)))) continue;
    if (!lip || lip.hardness === null || lip.hardness < 0 || lip.hardness > 3) return undefined;
    return c.offset(0, 1, 0);
  }
  return undefined;
}

/**
 * Swim over to `stand` at the surface (see swimOver), cutting a step into a bank one block over the
 * water when it can't get out over it (see bankLip): the lip dug from the water, the bot steps up
 * into the cut from the surface and on up to the land, as a player does.
 */
export function swimAshore(ctx: SkillContext, stand: Vec3, maxMs: number): Promise<string> {
  return swimOver(ctx, stand, maxMs, async () => {
    const lip = bankLip(ctx.bot, stand.offset(0.5, 0, 0.5));
    if (!lip) return false;
    const r = await digAt(ctx, lip).then(
      () => 'cut',
      (e: Error) => (checkAbort(ctx), e.message),
    );
    log.debug(`swimAshore: a step into the bank at ${fmt(lip)}: ${r}`);
    return r === 'cut';
  });
}

/**
 * Out of the water onto the bank at `stand` (the cell for the feet), as a player climbs out: face it,
 * forward and jump while in the water or below it, and let go of forward once over it (a bank one
 * block wide is easily hopped over). True once on dry ground.
 */
export async function scrambleOnto(ctx: SkillContext, stand: Vec3, ms: number): Promise<boolean> {
  const { bot } = ctx;
  const end = Date.now() + ms;
  // On the bank's level and dry for 0.3 s, with the bank under its middle: a bot jumping at a bank
  // stands on its edge for a tick at a time, and can stand on its lip with its middle still over the
  // water (pond runs took either for out, and the dig down that came next started in the water).
  const out = () =>
    !inWater(bot) && bot.entity.onGround && bot.entity.position.y >= stand.y - 0.2 && standable(bot.blockAt(bot.entity.position.floored().offset(0, -1, 0)));
  let outSince = 0;
  try {
    while (Date.now() < end) {
      checkAbort(ctx);
      if (!out()) outSince = 0;
      else if (!outSince) outSince = Date.now();
      else if (Date.now() - outSince >= 300) return true;
      const p = bot.entity.position;
      const over = Math.hypot(stand.x + 0.5 - p.x, stand.z + 0.5 - p.z) < 0.3;
      if (!over) await bot.lookAt(stand.offset(0.5, 1.2, 0.5), true);
      bot.setControlState('forward', !over);
      bot.setControlState('jump', inWater(bot) || stand.y > p.y + 0.1 || Boolean((bot.entity as unknown as { isCollidedHorizontally?: boolean }).isCollidedHorizontally));
      bot.setControlState('sprint', false);
      await sleepCtx(ctx, 50);
    }
    return out();
  } finally {
    bot.clearControlStates();
  }
}

export async function toDryLand(ctx: SkillContext, radius = 48, avoidWet = false): Promise<string> {
  const { bot } = ctx;
  const spot = dryGround(bot, bot.entity.position, radius, avoidWet);
  if (!spot) {
    const w = avoidWet ? nearWetWayDown(bot, bot.entity.position) : undefined;
    const why = w ? ` but by the flooded way down at x ${w.x}, z ${w.z}` : '';
    throw new SkillError(`No dry ground within ${radius} blocks${why}; explore() away from the water first`);
  }
  const goal = new goals.GoalBlock(spot.x, spot.y + 1, spot.z);
  let breaths = 0;
  let noPath = 0;
  let swam = '';
  let scrambled = false;
  // Out in open water under the sky (the sea, a lake): over to it at the surface, as a player swims,
  // breathing all the way. The walk's way through water goes down along the bottom: a bot 30 blocks
  // out in the sea-portal test's sea, 10 deep, drowned on it.
  if (inWater(bot) && skyOver(bot, bot.entity.position.offset(0, 1, 0)) && timeLeft(ctx) > 8000) {
    const r = await swimAshore(ctx, spot.offset(0, 1, 0), Math.min(45_000, timeLeft(ctx) - 4000)).catch((e: Error) => (checkAbort(ctx), `could not: ${e.message}`));
    log.debug(`toDryLand: at the surface: ${r}`);
    if (r.startsWith('swam over')) return `Swam to dry ground at ${fmt(spot.offset(0, 1, 0))}`;
    if (r.startsWith('landed')) swam = ` (${r.replace(/ \(.*\)$/, '')})`;
  }
  for (;;) {
    let low = false;
    const lowAir = () => {
      const air = readAir(bot);
      if (!headUnderWater(bot) || air < 0 || air > 8) return undefined;
      low = true;
      return 'low on air';
    };
    try {
      await gotoGoal(ctx, goal, Infinity, { forAir: true, longSwim: true, stopIf: lowAir });
      break;
    } catch (err) {
      // No way found from where it bobbed up to (one test run of three): once more from where it is now.
      if (!low && /No path/i.test((err as Error).message) && noPath++ < 1) {
        await sleepCtx(ctx, 500);
        continue;
      }
      // Down a column of water (a flooded shaft) the pathfinder finds no way out: up it first,
      // holding jump as a player swims up. Then to the bank: the pathfinder swims but won't climb out
      // onto one, so near it, push onto it as a player does, facing it, forward and jump. Recording
      // 40, back for its portal 120 blocks under a pond, spent four turns in the pond.
      if (!low && !scrambled && inWater(bot) && timeLeft(ctx) > 6000) {
        scrambled = true;
        const from = bot.entity.position.floored();
        if (headUnderWater(bot)) {
          const y0 = bot.entity.position.y;
          await surface(ctx, Math.min(12_000, timeLeft(ctx) - 4000));
          swam = ` (swam ${Math.round(bot.entity.position.y - y0)} blocks up first)`;
        }
        const stand = spot.offset(0, 1, 0);
        const p = bot.entity.position;
        if (Math.hypot(stand.x + 0.5 - p.x, stand.z + 0.5 - p.z) > 2.5) {
          await gotoGoal(ctx, new goals.GoalNear(stand.x, stand.y, stand.z, 1), Math.min(15_000, timeLeft(ctx) - 4000), { longSwim: true }).catch((e: Error) => {
            checkAbort(ctx);
            log.debug(`toDryLand: swim to ${fmt(stand)}: ${e.message}`);
          });
        }
        const out = await scrambleOnto(ctx, stand, 5000);
        log.debug(`toDryLand: no way to ${fmt(stand)} from the water at ${fmt(from)}${swam}; scrambled onto the bank: ${out ? 'out' : `not out, at ${fmt(bot.entity.position.floored())}`}`);
        if (out) break;
        continue;
      }
      if (!low || breaths >= 4) throw err;
    }
    breaths++;
    // Up for air, and tread water until the bar is full again.
    await surface(ctx, Math.max(0, Math.min(8000, timeLeft(ctx) - 2000)));
    if (headUnderWater(bot)) throw new SkillError(`Out of air on the way to dry ground at ${fmt(spot.offset(0, 1, 0))}, with rock over the water: try another direction`);
    bot.setControlState('jump', true);
    try {
      for (let i = 0; i < 40 && readAir(bot) < 19; i++) await sleepCtx(ctx, 100);
    } finally {
      bot.setControlState('jump', false);
    }
  }
  return `Walked to dry ground at ${fmt(spot.offset(0, 1, 0))}${swam}${breaths ? ` (up for air ${breaths} time${breaths > 1 ? 's' : ''} on the way)` : ''}`;
}

/**
 * digDown(y): go down to level y, straight down where the next blocks are safe and in a staircase
 * where they are not (lava or a cave underneath). Returns how far it got; call again to continue.
 */
/**
 * The deep dark's sculk sensors and shriekers within `range`: there the bot's own digging and steps
 * set the shriekers off, and the fourth shriek calls up a warden (run 16 tunnelled into one and died
 * to its boom). A player who sees sculk turns back and mines elsewhere.
 */
export function sculkNear(ctx: SkillContext, range = 10): Vec3 | undefined {
  const ids = blockIds(ctx, SCULK);
  const at = ids.length ? ctx.bot.findBlock({ matching: ids, maxDistance: range })?.position : undefined;
  // Kept away from from now on: walks, the lava search and explore go round it.
  if (at) markAvoid(ctx.bot, at, DEEP_DARK, 24);
  return at;
}
const SCULK = ['sculk_shrieker', 'sculk_sensor', 'calibrated_sculk_sensor'];
const DEEP_DARK = 'the deep dark (its shriekers call up a warden)';

/** One block straight down: dig the block underfoot and drop into the hole (see shaftSafe). */
async function shaftStep(ctx: SkillContext, feet: Vec3): Promise<void> {
  await centre(ctx);
  await digAt(ctx, feet.offset(0, -1, 0));
  if (!(await landed(ctx, feet.y - 1))) {
    // Still standing on the edge of the hole: step into it.
    await gotoGoal(ctx, new goals.GoalBlock(feet.x, feet.y - 1, feet.z), 4000).catch(() => {});
  }
}

export async function digDown(ctx: SkillContext, targetY = -50): Promise<string> {
  const { bot } = ctx;
  const ty = Math.max(-60, Math.floor(Number(targetY)));
  const start = bot.entity.position.floored();
  if (start.y <= ty) return `Already at y ${start.y} (target ${ty})`;
  let shaft = 0;
  let stairs = 0;
  const parts: string[] = [];
  let note = '';
  let lastTorch = start.y;
  let sidesteps = 0;
  // Not where a way down was flooded before: dry ground away from it (see noteWetWayDown).
  const flooded = nearWetWayDown(bot, bot.entity.position);
  const pre = wet(bot) || overWater(bot) || flooded ? `${await toDryLand(ctx, 48, true)}${flooded ? ` (away from the flooded way down at x ${flooded.x}, z ${flooded.z})` : ''}. ` : '';
  while (bot.entity.position.y > ty + 0.5) {
    checkAbort(ctx);
    if (timeLeft(ctx) < 6000) {
      note = ' (stopped to stay within the time limit; call again to go on)';
      break;
    }
    const feet = bot.entity.position.floored();
    const sculk = sculkNear(ctx);
    if (sculk) {
      note = ` (stopped: the deep dark's sculk at ${fmt(sculk)}; a warden comes when it shrieks, so dig down somewhere else)`;
      break;
    }
    if (wet(bot)) {
      // Broke into a flooded cave: get out onto dry rock before going on.
      log.debug(`digDown: wet at ${fmt(bot.entity.position)} after ${shaft} down, ${stairs} stairs`);
      noteWetWayDown(bot, bot.entity.position);
      parts.push(await toDryLand(ctx, 24));
      continue;
    }
    if (shaft + stairs < 3) log.debug(`digDown: at ${fmt(bot.entity.position)}, ${shaftSafe(bot, feet) ? 'straight down' : `stairs (${heading.get(bot) ?? facing(bot)})`}`);
    if (shaftSafe(bot, feet)) {
      await shaftStep(ctx, feet);
      shaft++;
    } else {
      try {
        await stairStep(ctx, true);
      } catch (err) {
        // A cave under every side: walk on over its roof, the way a player looks for solid rock to dig
        // in, rather than drop in. Another direction each time a tunnel gets nowhere.
        // Water on three sides or more: a flooded pocket, as in a frozen sea. The next dig down starts
        // away from it.
        if (err instanceof SkillError && (err.message.match(/: water (next to|at|below|ahead)/g) ?? []).length >= 3) noteWetWayDown(bot, bot.entity.position);
        if (!(err instanceof SkillError) || !/No safe way down/.test(err.message) || sidesteps >= 4) throw err;
        const from = COMPASS_ORDER.indexOf(heading.get(bot) ?? facing(bot));
        const dir = junkLast(bot, bot.entity.position.floored(), [0, 1, 2, 3].map((k) => COMPASS_ORDER[(from + k) % 4]!))[sidesteps % 4]!;
        sidesteps++;
        const r = await tunnel(ctx, dir, 8);
        parts.push(`over a cave: ${r}`);
        continue;
      }
      stairs++;
      if (lastTorch - bot.entity.position.y >= 6) {
        await lightTheWay(ctx, feet);
        lastTorch = bot.entity.position.y;
      }
    }
  }
  const end = bot.entity.position.floored();
  const wetNote = parts.length ? ` (${parts.join('; ')})` : '';
  return `${pre}Dug down from y ${start.y} to y ${end.y} at ${fmt(end)} (${shaft} straight down, ${stairs} stair steps)${wetNote}${note}`;
}

/**
 * Throwaway blocks to bridge, step and stand on: the one list for every skill that counts them or
 * places them. Two lists that differed by basalt left recording 50's bot out on its bridge over the
 * lava sea with 8 basalt: the Nether search counted them as blocks (so never walked back to rock for
 * more) and the tunnel would not lay them, so it turned back and forth there for six minutes.
 */
export const FILLER_BLOCKS = /^(netherrack|cobblestone|cobbled_deepslate|dirt|blackstone|basalt|nether_bricks|andesite|diorite|granite|tuff|nether_wart_block|warped_wart_block|soul_soil)$/;
/** Blocks to stand on that a mine gives back as it is dug (stone gives cobblestone, and so on). */
const STEP_BLOCKS = FILLER_BLOCKS;

/** The stone a stone pickaxe is made of. */
const TOOL_STONE = /^(cobblestone|cobbled_deepslate|blackstone)$/;
/**
 * Kept back from the Nether's bridges and steps: enough for five stone pickaxes. A tunnelling leg there
 * digs a hundred netherrack a call and more, and a stone pickaxe lasts 131: recording 80's bot, on its
 * way back to its portal 378 blocks off with six kept (two pickaxes), had worn out the last stone pickaxe
 * it could make 5 minutes into the walk, and dug on by hand, 5 to 13 blocks a call, for 12 calls.
 */
export const TOOL_STONE_KEPT = 15;

/**
 * The block to build with (bridges, steps, plugs): any other throwaway block first, and in the
 * Nether, where no cobblestone is to be had, the stone a stone pickaxe is made of only beyond
 * TOOL_STONE_KEPT, unless `any` (out of danger, any block will do). Side run 6's bridges there took
 * the first block in its bag, 55 cobbled deepslate and 18 cobblestone with netherrack beside them; its
 * last stone pickaxe then wore out on a ledge with no stone left for another, and netherrack dug by
 * hand gives nothing.
 */
export function buildBlock(bot: Bot, any = false): Item | undefined {
  const items = bot.inventory.items().filter((i) => FILLER_BLOCKS.test(i.name));
  const other = items.find((i) => !TOOL_STONE.test(i.name));
  if (other) return other;
  if (any || spareBuildStone(bot) > 0) return items.sort((a, b) => b.count - a.count)[0];
  return undefined;
}

/** How much of the stone for pickaxes is free to build with (all of it out of the Nether). */
function spareBuildStone(bot: Bot): number {
  const stone = bot.inventory.items().reduce((n, i) => n + (TOOL_STONE.test(i.name) ? i.count : 0), 0);
  return String(bot.game?.dimension ?? '').includes('nether') ? Math.max(0, stone - TOOL_STONE_KEPT) : stone;
}

/** How many blocks there are to build with, as buildBlock hands them out (not `any`). */
export function buildBlockCount(bot: Bot): number {
  const other = bot.inventory.items().reduce((n, i) => n + (FILLER_BLOCKS.test(i.name) && !TOOL_STONE.test(i.name) ? i.count : 0), 0);
  return other + spareBuildStone(bot);
}

/** A side the bot could walk out of its cell on: room for feet and head, and a floor under them. */
function canStepOut(bot: Bot, feet: Vec3): boolean {
  return SIDES.some((d) => passable(bot.blockAt(feet.plus(d))) && passable(bot.blockAt(feet.plus(d).offset(0, 1, 0))) && standable(bot.blockAt(feet.plus(d).offset(0, -1, 0))));
}

const WOOD = /_log$|_wood$|_leaves$|_stem$|_hyphae$|mushroom_block$|^vine$|^mangrove_roots$/;
const rock = (b: Block | null) => b?.boundingBox === 'block' && !WOOD.test(b.name);

/** Nothing solid but trees over `p` for 30 blocks, all of it loaded: out under the sky. */
export function skyOver(bot: Pick<Bot, 'blockAt'>, p: Vec3): boolean {
  const q = p.floored();
  for (let dy = 1; dy <= 30; dy++) {
    const b = bot.blockAt(q.offset(0, dy, 0));
    if (!b) return q.y + dy > 319;
    if (rock(b)) return false;
  }
  return true;
}

/**
 * How far down in the ground the bot stands: at the foot of a shaft open to the sky, or in a low
 * tunnel under rock, with the ground it came down from `depth` blocks over its feet (`top`: the level
 * to stand at up there). Undefined out in the open, under a roof or a tree, in water, in a pit under
 * 3 deep, or in a cave with a high roof (a climb there is a staircase, and a walk may find the way
 * out). Recording 49's bot, 20 blocks down its own iron mine under a hill, tunnelled for the water in
 * the valley 35 blocks off and then for 39 blocks of an explore, 57 s, both at its own level.
 */
export function dugIn(bot: Pick<Bot, 'blockAt' | 'entity'>): { top: number; depth: number } | undefined {
  const feet = bot.entity.position.floored();
  const at = (dx: number, dy: number, dz: number) => bot.blockAt(feet.offset(dx, dy, dz));
  if (FLUIDS.has(at(0, 0, 0)?.name ?? '') || FLUIDS.has(at(0, 1, 0)?.name ?? '')) return undefined;
  let over = 0;
  let highest = 0;
  for (let dy = 2; dy <= 40; dy++) {
    const b = at(0, dy, 0);
    if (!b) break;
    if (rock(b)) {
      over++;
      highest = dy;
    }
  }
  if (over >= 3) {
    if (![2, 3, 4].some((dy) => rock(at(0, dy, 0)))) return undefined;
    return { top: feet.y + highest + 1, depth: highest + 1 };
  }
  if (over > 0) return undefined;
  // Standing in a tree is not standing in a hole, though the leaves over it are a place to step out
  // on under the sky: the spider check's bot, on a giant jungle tree's branch at y 116 under its
  // canopy, was "7 blocks down in the ground" and climbed up on top of the leaves, where no walk
  // led down again.
  if (WOOD.test(at(0, -1, 0)?.name ?? '')) return undefined;
  // Open overhead: a shaft, if the first place beside it to step out on under the sky is 3 or more up.
  for (let dy = 0; dy <= 32; dy++) {
    for (const d of SIDES) {
      const q = feet.offset(d.x, dy, d.z);
      if (!standable(bot.blockAt(q.offset(0, -1, 0))) || !passable(bot.blockAt(q)) || !passable(bot.blockAt(q.offset(0, 1, 0)))) continue;
      if (!skyOver(bot, q.offset(0, 1, 0))) continue;
      return dy >= 3 ? { top: feet.y + dy, depth: dy } : undefined;
    }
  }
  return undefined;
}

const LOG = /_log$|_wood$|_stem$|_hyphae$/;
/** Tree blocks a bot stands on: logs and leaves, not vines. */
const TREE_SOLID = /_log$|_wood$|_stem$|_hyphae$|_leaves$|mushroom_block$/;

/**
 * High up in a tree: standing on leaves or logs (or vines) with the ground, the first block under the
 * feet that is neither tree nor air, `height` blocks or more down. The pathfinder drops 3 blocks at
 * most and does not climb vines, so from the top of a giant jungle tree, or its canopy, no walk
 * leads down. `ground`: the level of the ground's top face.
 */
export function upATree(bot: Pick<Bot, 'blockAt' | 'entity'>, height = 8): { ground: number; height: number } | undefined {
  const feet = bot.entity.position.floored();
  const under = bot.blockAt(feet.offset(0, -1, 0));
  if (!under || !WOOD.test(under.name)) return undefined;
  for (let dy = 2; dy <= 64; dy++) {
    const b = bot.blockAt(feet.offset(0, -dy, 0));
    if (!b) return undefined;
    if (b.boundingBox === 'empty' && !FLUIDS.has(b.name)) continue;
    if (WOOD.test(b.name)) continue;
    const ground = feet.y - dy + 1;
    return feet.y - ground >= height ? { ground, height: feet.y - ground } : undefined;
  }
  return undefined;
}

/**
 * A column of logs within `r` blocks that goes down unbroken to the ground (a trunk, not a branch),
 * its top a place to stand (two passable or leaf blocks over it) no higher than the feet. Nearest
 * first, the bot's own column before any.
 */
export function trunkColumns(bot: Pick<Bot, 'blockAt' | 'entity'>, r = 8): Vec3[] {
  const feet = bot.entity.position.floored();
  const out: { top: Vec3; d: number }[] = [];
  const open = (b: Block | null) => passable(b) || /_leaves$|^vine$/.test(b?.name ?? '');
  for (let dx = -r; dx <= r; dx++) {
    for (let dz = -r; dz <= r; dz++) {
      // The highest log at or under the feet in this column with room to stand on it: level with the
      // bot's floor, logs over it will do too (dug into from the side, as off a branch beside the
      // trunk); further down, nothing but air, leaves or vines over it.
      let top: Vec3 | undefined;
      for (let dy = -1; dy >= -24; dy--) {
        const p = feet.offset(dx, dy, dz);
        const b = bot.blockAt(p);
        if (!b) break;
        const room = (q: Block | null) => open(q) || (dy === -1 && LOG.test(q?.name ?? ''));
        if (LOG.test(b.name) && room(bot.blockAt(p.offset(0, 1, 0))) && room(bot.blockAt(p.offset(0, 2, 0)))) {
          top = p;
          break;
        }
      }
      if (!top) continue;
      // Logs all the way down, then ground (leaves on the way will do: each is a drop of one too).
      let ok = false;
      for (let y = top.y - 1; y >= top.y - 64; y--) {
        const b = bot.blockAt(new Vec3(top.x, y, top.z));
        if (!b) break;
        if (TREE_SOLID.test(b.name)) continue;
        ok = standable(b) && !WOOD.test(b.name);
        break;
      }
      if (ok) out.push({ top, d: Math.hypot(dx, dz) + (feet.y - 1 - top.y) * 0.5 });
    }
  }
  return out.sort((a, b) => a.d - b.d).map((o) => o.top);
}

/**
 * Down out of a tall tree as a player gets down one: onto the top of the trunk and dig straight down
 * it, a log at a time, dropping one block each (they are wood to keep, too). The spider check's bot
 * twice got up on a giant jungle tree, once climbing on top of its canopy, and spent three calls
 * there "looking elsewhere" from the same spot; another time it walked off at 19 blocks and lived on 4
 * health, and once it died of the fall.
 */
export async function downFromTree(ctx: SkillContext): Promise<string> {
  const { bot } = ctx;
  const up = upATree(bot, 6);
  if (!up) return 'Not up a tree';
  const y0 = Math.floor(bot.entity.position.y);
  let column: Vec3 | undefined;
  for (const top of trunkColumns(bot).slice(0, 4)) {
    const feet = bot.entity.position.floored();
    if (feet.x === top.x && feet.z === top.z && feet.y === top.y + 1) {
      column = top;
      break;
    }
    try {
      await gotoGoal(ctx, new goals.GoalBlock(top.x, top.y + 1, top.z), 15_000, { noClimb: true });
    } catch (err) {
      checkAbort(ctx);
      log.debug(`downFromTree: no way onto the trunk at ${fmt(top)}: ${(err as Error).message}`);
      continue;
    }
    const at = bot.entity.position.floored();
    if (at.x === top.x && at.z === top.z && at.y === top.y + 1) {
      column = top;
      break;
    }
  }
  if (!column) return `Up a tree ${up.height} blocks over the ground at ${fmt(bot.entity.position.floored())}, and no way onto a trunk to dig down`;
  let dug = 0;
  while (timeLeft(ctx) > 6000) {
    checkAbort(ctx);
    const feet = bot.entity.position.floored();
    const under = feet.offset(0, -1, 0);
    const b = bot.blockAt(under);
    if (!b || !TREE_SOLID.test(b.name)) break;
    // A drop of one, onto the next log, or onto the ground under the last.
    try {
      await digAt(ctx, under);
    } catch (err) {
      checkAbort(ctx);
      log.debug(`downFromTree: dig at ${fmt(under)}: ${(err as Error).message}`);
      break;
    }
    dug++;
    const until = Date.now() + 2000;
    while (Date.now() < until && !(bot.entity.onGround && bot.entity.position.y < feet.y - 0.5)) await sleepCtx(ctx, 50);
  }
  const now = bot.entity.position.floored();
  const left = upATree(bot, 4);
  return `${left ? 'Partway down' : 'Down'} out of the tree: dug down the trunk from y ${y0} to y ${now.y} (${dug} log${dug === 1 ? '' : 's'})${left ? `, still ${left.height} blocks over the ground` : ''}`;
}

/**
 * One block straight up, as a player gets out of a deep mine: dig the block over the head, jump,
 * and put a block under the feet at the top of the jump. One block dug a step where the staircase
 * digs three (recording 28 took four turns to climb from y -58 to y 3 by the staircase). Only in a
 * shaft of solid rock, with every side of the block overhead solid (nothing walks in, nothing to
 * fall off) or, at the top of a shaft open to the sky, every side of the one the feet go up into,
 * nothing over it that falls, and no lava or water beside it. 'no' if it is not the place
 * for it (nothing was done), 'failed' if the dig or the jump did not take. open: anywhere, walls or
 * none round it (a pillar up in the open, as to a bridge overhead: see towerUp in nether.ts).
 */
/**
 * A block for a pillar step: one to build with, else gravel or sand, which stays put on the block
 * under the feet as a player pillars with it (pillarStep goes up only from solid ground). Recording
 * 83's bot, with no pickaxe at y 58 under 40 blocks of rock, carried 27 gravel and 9 dirt; its pillar
 * steps took the netherrack and the dirt it had, never the gravel.
 */
function pillarBlock(bot: Bot): Item | undefined {
  return buildBlock(bot, true) ?? bot.inventory.items().find((i) => /^(gravel|sand|red_sand)$/.test(i.name));
}

export async function pillarStep(ctx: SkillContext, feet: Vec3, opts: { open?: boolean } = {}): Promise<'up' | 'no' | 'failed'> {
  const { bot } = ctx;
  const head = feet.offset(0, 2, 0);
  const below = bot.blockAt(feet.offset(0, -1, 0));
  const block = pillarBlock(bot);
  const no = (why: string) => (log.debug(`pillarStep: not up from ${fmt(feet)}: ${why}`), 'no' as const);
  if (!block) return no('no blocks');
  if (!bot.entity.onGround) return no('not on the ground');
  // Magma is no place to stop (standable), but it is a floor to build up from, the way off it: recording
  // 71's bot, on a spit of land in the lava sea, stood on magma where every leg's tunnel was stopped by
  // lava ahead, and its pillar up to y 41 went 0 blocks there ("nothing to stand on").
  if (!standable(below) && below?.name !== 'magma_block') return no(`nothing to stand on (${below?.name})`);
  if (!passable(bot.blockAt(feet)) || !passable(bot.blockAt(feet.offset(0, 1, 0)))) return no('in a block');
  if (FALLS.test(nameAt(bot, head)) || FALLS.test(nameAt(bot, head.offset(0, 1, 0)))) return no('sand or gravel over its head');
  const walled = (p: Vec3) => SIDES.every((d) => bot.blockAt(p.plus(d))?.boundingBox === 'block');
  // The top of a shaft open to the sky: the last step up leaves the bot flush with the ground round
  // it (walls at its new feet), with nothing to fall off. Without it the climb started a staircase
  // into the wall a block lower (the mine-out test).
  if (!opts.open && !walled(head) && !(walled(feet.offset(0, 1, 0)) && skyOver(bot, head))) return no('the top of the shaft');
  if (!passable(bot.blockAt(head)) && !digSafety(bot, head).ok) return no(`${nameAt(bot, head)} over its head not safe to dig: ${digSafety(bot, head).why ?? ''}`);
  try {
    if (!passable(bot.blockAt(head))) await digAt(ctx, head);
  } catch (err) {
    checkAbort(ctx);
    log.debug(`pillarStep: could not dig ${fmt(head)}: ${(err as Error).message}`);
    return 'failed';
  }
  if (!passable(bot.blockAt(head))) return 'failed';
  const { placeUnderFeet } = await import('../bot/aim.js');
  try {
    const item = pillarBlock(bot);
    if (!item) return 'no';
    if (bot.heldItem?.type !== item.type) await abortable(ctx, bot.equip(item, 'hand'));
    await abortable(ctx, bot.look(bot.entity.yaw, -Math.PI / 2, true));
    await waitFor(ctx, () => bot.entity.onGround, 1000);
    bot.setControlState('jump', true);
    const high = await waitFor(ctx, () => bot.entity.position.y >= feet.y + 1.05, 1000);
    bot.setControlState('jump', false);
    if (!high) return 'failed';
    await abortable(ctx, placeUnderFeet(bot as never, below!, new Vec3(0, 1, 0))).catch((err: Error) => {
      checkAbort(ctx);
      log.debug(`pillarStep: the block under ${fmt(feet)} did not go down: ${err.message}`);
    });
    await waitFor(ctx, () => bot.entity.onGround, 1500);
  } finally {
    bot.setControlState('jump', false);
  }
  return bot.entity.position.y > feet.y + 0.5 ? 'up' : 'failed';
}

/**
 * About how long digging the solid blocks at `ps` takes with the best tool carried (the game's own
 * estimate), in ms; a block that would take over 40 s counts as 40 s (digAt refuses it anyway).
 */
function digMs(bot: Bot, ps: Vec3[]): number {
  let ms = 0;
  for (const p of ps) {
    const b = bot.blockAt(p);
    if (!b || passable(b)) continue;
    const tool = bot.pathfinder?.bestHarvestTool(b);
    ms += Math.min(40_000, b.digTime(tool ? tool.type : null, false, false, false, [], bot.entity?.effects ?? {}));
  }
  return ms;
}

/**
 * climbUp(y = 64): back up to level y (or open sky, whichever comes first) the way a player leaves a
 * mine: straight up through solid rock, a block under the feet each jump, and a staircase for the
 * rest (through caves, round gravel, and the last few blocks, so it can walk out at the top): dig the
 * step ahead and the head room, put a block down where a step is missing, turn where lava, water or
 * falling gravel is in the way. Call again to go on.
 */
/**
 * Places near the bot, on foot and in the open, from which climbUp can take a step: a floor to
 * stand on, two cells of room, and beside it a block at the height of its feet to step up onto, with
 * room over that dug or open (see the step in climbUp). Highest first, then fewest blocks to dig,
 * then nearest. For a bot in an open cave with nothing to build with, where no way from its own cell
 * has a block to step onto. Side run 17's bot, back at its bed at y -53 after a death with nothing on
 * it, stood on a bump in a cave floor, the floor one lower every way round it and the cave's walls
 * 3 blocks off: every climb failed at once ("nothing to step on every way"), every tunnel stopped at
 * "a gap ahead" (the one-block step down), and it went round those and a pickaxe it had no wood
 * for, 70 turns a minute for 9 minutes. `been`: cells it has stood in on this climb, not stepped
 * back up into. Pure: it looks, and moves nothing.
 */
export function stepSpots(bot: Bot, feet: Vec3, radius = 8, been: (p: Vec3) => boolean = () => false): { stand: Vec3; dir: string; digs: number }[] {
  const out: { stand: Vec3; dir: string; digs: number; dist: number }[] = [];
  for (let dy = 4; dy >= -3; dy--) {
    for (let dx = -radius; dx <= radius; dx++) {
      for (let dz = -radius; dz <= radius; dz++) {
        if (!dx && !dz && !dy) continue;
        const c = feet.offset(dx, dy, dz);
        if (!standable(bot.blockAt(c.offset(0, -1, 0))) || !passable(bot.blockAt(c)) || !passable(bot.blockAt(c.offset(0, 1, 0)))) continue;
        if (!openSafety(bot, c).ok || !openSafety(bot, c.offset(0, 1, 0)).ok) continue;
        let best: { dir: string; digs: number } | undefined;
        for (const dir of COMPASS_ORDER) {
          const floor = c.plus(COMPASS[dir]!);
          if (!standable(bot.blockAt(floor)) || /lava|water/.test(nameAt(bot, floor)) || FALLS.test(nameAt(bot, floor.offset(0, 3, 0)))) continue;
          // Not back up onto where it has stood this climb (the bump it stood on, in that cave).
          if (been(floor.offset(0, 1, 0))) continue;
          const cells = [c.offset(0, 2, 0), floor.offset(0, 1, 0), floor.offset(0, 2, 0)];
          if (!cells.every((q) => passable(bot.blockAt(q)) || digSafety(bot, q).ok)) continue;
          const digs = cells.filter((q) => !passable(bot.blockAt(q))).length;
          if (!best || digs < best.digs) best = { dir, digs };
        }
        if (best) out.push({ stand: c, ...best, dist: Math.hypot(dx, dz) });
      }
    }
  }
  return out.sort((a, b) => b.stand.y - a.stand.y || a.digs - b.digs || a.dist - b.dist).map(({ stand, dir, digs }) => ({ stand, dir, digs }));
}

/** On foot to the best of stepSpots that a walk gets to (no blocks put down): the way to step from there, or undefined. */
async function walkToStep(ctx: SkillContext, feet: Vec3, been: Set<string>): Promise<string | undefined> {
  const { bot } = ctx;
  const spots = stepSpots(bot, feet, 8, (p) => been.has(p.toString())).slice(0, 3);
  for (const s of spots) {
    if (timeLeft(ctx) < 15_000) return undefined;
    try {
      await gotoGoal(ctx, new goals.GoalBlock(s.stand.x, s.stand.y, s.stand.z), 12_000, { noBuild: true });
    } catch (err) {
      checkAbort(ctx);
      log.debug(`climbUp: no walk to the step at ${fmt(s.stand)}: ${(err as Error).message}`);
      continue;
    }
    if (bot.entity.position.floored().equals(s.stand)) {
      log.debug(`climbUp: nothing to step on at ${fmt(feet)}; walked to ${fmt(s.stand)} to step ${s.dir} from there (${s.digs} blocks to dig)`);
      return s.dir;
    }
  }
  return undefined;
}

export async function climbUp(ctx: SkillContext, targetY = 64): Promise<string> {
  const { bot } = ctx;
  const ty = Math.min(300, Math.floor(Number(targetY) || 64));
  const start = bot.entity.position.floored();
  if (start.y >= ty) return `Already at y ${start.y} (target ${ty})`;
  let dirName = heading.get(bot) ?? facing(bot);
  let turns = 0;
  let steps = 0;
  let sidesteps = 0;
  let lastTorch = start.y;
  let note = '';
  let pillars = 0;
  let pillarFails = 0;
  let lastWasPillar = false;
  let swamTried = false;
  let swam = '';
  let spotWalks = 0;
  const been = new Set<string>();
  // Sky light says so, and nothing solid overhead: the light the bot was sent can be stale (rock
  // filled in after the chunk was lit), and a climb that stopped there stopped in the rock.
  const sky = (p: Vec3) => {
    if (((bot.blockAt(p) as unknown as { skyLight?: number } | null)?.skyLight ?? 0) < 14) return false;
    for (let dy = 1; dy <= 48; dy++) {
      const b = bot.blockAt(p.offset(0, dy, 0));
      if (!b) return true;
      if (b.boundingBox === 'block' && !/_leaves$|glass/.test(b.name)) return false;
    }
    return true;
  };
  const stopForTime = () => (note = ' (stopped to stay within the time limit; call again to go on)');
  while (bot.entity.position.y < ty - 0.5) {
    checkAbort(ctx);
    const feet = bot.entity.position.floored();
    been.add(feet.toString());
    // Time for the next dig too: deepslate by hand is 15 s a block, and a climb that started one with
    // 10 s left ran past the action's minute and was stopped ("Action timed out"), its report of how
    // far it got lost. Side run 12's bot, its pickaxes worn out 3 blocks over its portal at y -52,
    // climbed 4 blocks a minute that way and was sent back down after each climb, for 37 minutes.
    if (timeLeft(ctx) < 6000 + digMs(bot, [feet.offset(0, 2, 0)])) {
      stopForTime();
      break;
    }
    // Out under the sky, unless straight up out of a shaft into the bottom of a hole: on up, then.
    if (sky(feet.offset(0, 1, 0)) && steps > 0 && (!lastWasPillar || canStepOut(bot, feet))) {
      note = ' (open sky overhead)';
      break;
    }
    if (pillarFails < 2 && ty - feet.y > 4) {
      const r = await pillarStep(ctx, feet);
      if (r === 'up') {
        steps++;
        pillars++;
        turns = 0;
        lastWasPillar = true;
        lastTorch = bot.entity.position.y;
        continue;
      }
      if (r === 'failed') pillarFails++;
    }
    lastWasPillar = false;
    // Sand or gravel over the bot's own head: every step up digs out the block under it. Tunnel a
    // couple of blocks aside, as a player does, and climb from there. Run 18 threw "no safe way up"
    // here every way, every turn, 200 turns running.
    if (FALLS.test(nameAt(bot, feet.offset(0, 3, 0))) && !passable(bot.blockAt(feet.offset(0, 2, 0)))) {
      if (sidesteps >= 4) throw new SkillError(`No safe way up from ${fmt(feet)}: ${nameAt(bot, feet.offset(0, 3, 0))} overhead and ${sidesteps} tunnels aside did not get out from under it. Tunnel further on (8 blocks or more) and try again.`);
      sidesteps++;
      const r = await tunnel(ctx, dirName, 3);
      log.debug(`climbUp: ${nameAt(bot, feet.offset(0, 3, 0))} over the bot at ${fmt(feet)}: ${r}`);
      // Same way on while the tunnel goes (a gravel bed can be wide); another way where it won't.
      if (bot.entity.position.floored().equals(feet)) dirName = COMPASS_ORDER[(COMPASS_ORDER.indexOf(dirName) + 1) % 4]!;
      continue;
    }
    const d = COMPASS[dirName]!;
    const floor = feet.plus(d);
    const cells = [feet.offset(0, 2, 0), floor.offset(0, 1, 0), floor.offset(0, 2, 0)];
    // Sand or gravel resting on the top of the step: it comes down into it, and onto the bot (run
    // 15 climbed into a gravel bed that buried it four times and killed it). Another way.
    const falls = [floor.offset(0, 3, 0)].find((p) => FALLS.test(nameAt(bot, p)));
    const unsafe =
      (falls ? { ok: false, why: `${nameAt(bot, falls)} over ${fmt(falls.offset(0, -1, 0))}` } : undefined) ??
      cells.map((c) => (passable(bot.blockAt(c)) ? { ok: true, why: '' } : digSafety(bot, c))).find((r) => !r.ok);
    const filler = buildBlock(bot);
    const stepOk = standable(bot.blockAt(floor)) || (Boolean(filler) && passable(bot.blockAt(floor)) && !/lava|water/.test(nameAt(bot, floor)));
    if (unsafe || !stepOk) {
      if (++turns >= 4 && !swamTried && /water/.test(unsafe?.why ?? '')) {
        // Water every way up: a lake or the sea over the mine. A player digs up into it and swims.
        swamTried = true;
        const r = await swimUp(ctx);
        log.debug(`climbUp: water every way at ${fmt(feet)}: ${r ?? 'no way to swim up from here'}`);
        if (r) {
          swam = `; ${r}`;
          steps++;
          turns = 0;
          continue;
        }
      }
      // Nothing to step on and nothing to build with, in an open cave: on foot to a place by its wall
      // that has a step (see stepSpots). The tunnel aside below lays blocks over gaps, with none.
      if (turns >= 4 && !filler && spotWalks < 4) {
        spotWalks++;
        const dir = await walkToStep(ctx, feet, been);
        if (dir) {
          dirName = dir;
          turns = 0;
          continue;
        }
      }
      if (turns >= 4) {
        // Every way up shut here (water or lava over the next step): a few blocks aside and up from
        // there, as a player does, rather than hand it back. Recording 34 was told to tunnel on, did
        // not, and spent its last turns 60 blocks down with no wood, water every way up.
        if (sidesteps < 3) {
          sidesteps++;
          turns = 0;
          const r = await tunnel(ctx, dirName, 4).catch((err: Error) => {
            checkAbort(ctx);
            return err.message;
          });
          log.debug(`climbUp: ${unsafe?.why ?? 'nothing to step on'} every way at ${fmt(feet)}; tunnelled ${dirName}: ${r}`);
          dirName = COMPASS_ORDER[(COMPASS_ORDER.indexOf(dirName) + 1) % 4]!;
          swamTried = false;
          continue;
        }
        throw new SkillError(`No safe way up from ${fmt(feet)} (${unsafe?.why ?? 'nothing to step on'} every way, and ${sidesteps} tunnels aside). Tunnel further on (8 blocks or more) and try again.`);
      }
      dirName = COMPASS_ORDER[(COMPASS_ORDER.indexOf(dirName) + 1) % 4]!;
      continue;
    }
    if (timeLeft(ctx) < 4000 + digMs(bot, cells)) {
      stopForTime();
      break;
    }
    try {
      if (!standable(bot.blockAt(floor))) {
        // Over a cave: the step needs something to lean on, so first a block under it, against the floor.
        if (passable(bot.blockAt(floor.offset(0, -1, 0)))) await placeAt(ctx, filler!.name, floor.offset(0, -1, 0));
        await placeAt(ctx, filler!.name, floor);
      }
      for (const c of cells) await digAt(ctx, c);
    } catch (err) {
      checkAbort(ctx);
      // This way won't take a step (nothing to build against, a block that won't break): turn.
      if (++turns >= 4) throw new SkillError(`No way up from ${fmt(feet)} (${(err as Error).message}). Tunnel a few blocks on and try again.`);
      dirName = COMPASS_ORDER[(COMPASS_ORDER.indexOf(dirName) + 1) % 4]!;
      continue;
    }
    await gotoGoal(ctx, new goals.GoalBlock(floor.x, floor.y + 1, floor.z), 5000).catch((err: Error) => {
      checkAbort(ctx);
      log.debug(`climbUp: the step onto ${fmt(floor)} from ${fmt(feet)} did not take: ${err.message}`);
    });
    // The pathfinder would not take it: take it as a player does, with a jump.
    if (bot.entity.position.y <= feet.y + 0.5 && standable(bot.blockAt(floor)) && cells.every((c) => passable(bot.blockAt(c)))) {
      const up = await hopOnto(ctx, floor);
      log.debug(`climbUp: hopped onto ${fmt(floor)} by hand: ${up ? 'up' : 'still down'}`);
    }
    if (bot.entity.position.y > feet.y + 0.5) {
      steps++;
      turns = 0;
      heading.set(bot, dirName);
      if (bot.entity.position.y - lastTorch >= 6) {
        await lightTheWay(ctx, feet);
        lastTorch = bot.entity.position.y;
      }
    } else if (++turns >= 4) {
      throw new SkillError(`Could not climb from ${fmt(feet)}: the steps did not take. Tunnel a few blocks on and try again.`);
    } else dirName = COMPASS_ORDER[(COMPASS_ORDER.indexOf(dirName) + 1) % 4]!;
  }
  const end = bot.entity.position.floored();
  return `Climbed from y ${start.y} to y ${end.y} at ${fmt(end)} (${steps} steps${pillars ? `, ${pillars} of them straight up` : ''}${swam})${note}`;
}

const isWaterAt = (bot: Bot, p: Vec3) => /^(water|bubble_column)$/.test(nameAt(bot, p));

/**
 * The way up through a lake or the sea over the bot, if there is one: up to 4 blocks of rock over its
 * head that it can dig standing where it is, then water, 16 deep at most, then air. None of the rock
 * but the top block may have water beside it (the water would be in before the digging was done:
 * digging under water takes five times as long), there must be no lava next to any of it, nor sand
 * or gravel in it. Undefined where there is no such way (a pocket of water shut in the rock has no
 * air over it). Pure: it looks, and digs nothing.
 */
export function swimWay(bot: Bot, feet: Vec3): { rock: Vec3[]; water: number; top: Vec3 } | undefined {
  const at = (dy: number) => feet.offset(0, dy, 0);
  const rock: Vec3[] = [];
  let dy = 2;
  for (; dy <= 5 && !isWaterAt(bot, at(dy)); dy++) {
    const b = bot.blockAt(at(dy));
    if (!b) return undefined;
    if (passable(b)) continue;
    if (UNBREAKABLE.has(b.name) || FALLS.test(b.name) || b.name === 'lava') return undefined;
    rock.push(at(dy));
  }
  if (!isWaterAt(bot, at(dy))) return undefined;
  const first = dy;
  while (dy < first + 16 && isWaterAt(bot, at(dy))) dy++;
  const top = at(dy);
  const tb = bot.blockAt(top);
  if (!tb || !passable(tb) || FLUIDS.has(tb.name) || !passable(bot.blockAt(top.offset(0, 1, 0)))) return undefined;
  for (let y = 2; y < dy; y++) if (SIX.some((d) => nameAt(bot, at(y).plus(d)) === 'lava')) return undefined;
  for (const p of rock.slice(0, -1)) if (SIDES.some((d) => isWaterAt(bot, p.plus(d)))) return undefined;
  return { rock, water: dy - first, top };
}

/**
 * Dig up into the water over the bot and swim to the air above it (see swimWay), as a player does
 * under a lake. Recording 40, climbing out of its mine for a bow, found water every way up at y 55
 * and set the bow aside; recording 34 spent its last turns 60 blocks down, water every way up.
 * Returns what it did, or undefined if there is no such way here or the air is short.
 */
export async function swimUp(ctx: SkillContext): Promise<string | undefined> {
  const { bot } = ctx;
  const feet = bot.entity.position.floored();
  const way = swimWay(bot, feet);
  if (!way) return undefined;
  const air = readAir(bot);
  if (air >= 0 && air < 15) return undefined;
  const eye = bot.entity.position.offset(0, 1.62, 0);
  if (way.rock.some((p) => eye.distanceTo(p.offset(0.5, 0.5, 0.5)) > 4.4)) return undefined;
  bot.pathfinder.setGoal(null);
  bot.clearControlStates();
  for (const p of way.rock) {
    checkAbort(ctx);
    const b = bot.blockAt(p);
    if (!b || passable(b)) continue;
    await abortable(ctx, bot.tool.equipForBlock(b, {})).catch(() => {});
    await abortableWithin(ctx, bot.dig(b, true), 12_000, `Digging ${b.name} at ${fmt(p)}`, () => bot.stopDigging());
  }
  const y0 = bot.entity.position.y;
  bot.setControlState('jump', true);
  const t0 = Date.now();
  try {
    while (Date.now() - t0 < 12_000) {
      checkAbort(ctx);
      await sleepCtx(ctx, 100);
      if (bot.entity.position.y >= way.top.y - 0.8 && !headUnderWater(bot)) break;
    }
  } finally {
    bot.setControlState('jump', false);
  }
  const p = bot.entity.position;
  return `dug ${way.rock.length} block(s) up into water ${way.water} deep and swam up ${Math.round(p.y - y0)} blocks${headUnderWater(bot) ? ', head still under water' : ' to the air'}`;
}

/**
 * One step up onto the block `floor` (next to the bot's feet, one higher), as a player takes it: face
 * it, jump, and walk on until standing on it. Not through the pathfinder: run 19, after a death, stood
 * 13 minutes in a hole one block deep with every pathfinder walk "no progress", and one jump took it
 * out. True when the bot ends up higher than it started.
 */
export async function hopOnto(ctx: SkillContext, floor: Vec3): Promise<boolean> {
  const { bot } = ctx;
  const y0 = bot.entity.position.y;
  bot.pathfinder.setGoal(null);
  bot.clearControlStates();
  await bot.lookAt(floor.offset(0.5, 1 + 1.62, 0.5), true);
  bot.setControlState('forward', true);
  bot.setControlState('jump', true);
  const t0 = Date.now();
  try {
    while (Date.now() - t0 < 1500) {
      await sleepCtx(ctx, 50);
      const p = bot.entity.position;
      const on = Math.floor(p.x) === floor.x && Math.floor(p.z) === floor.z && p.y >= floor.y + 0.99;
      if (on && bot.entity.onGround) break;
      // Over the edge already: stop jumping, so as to land on it rather than hop on past.
      if (p.y >= floor.y + 1.1) bot.setControlState('jump', false);
    }
  } finally {
    bot.setControlState('jump', false);
    bot.setControlState('forward', false);
  }
  return bot.entity.position.y > y0 + 0.5;
}

/**
 * One straight step into the cleared block ahead, on the same level with a floor under it, as a
 * player walks on down a tunnel: face its middle and walk until standing in it. Not through the
 * pathfinder: a path worked out for every block held the Nether search to about a block a second
 * (benchmark job588: 36 to 69 blocks a 55-second turn with a diamond pickaxe in netherrack). False
 * when it did not get there in time (soul sand, a mob in the way), for the caller to walk it.
 */
export async function stepAhead(ctx: SkillContext, to: Vec3, ms = 1500): Promise<boolean> {
  const { bot } = ctx;
  bot.pathfinder.setGoal(null);
  const mid = to.offset(0.5, 0, 0.5);
  const t0 = Date.now();
  try {
    while (Date.now() - t0 < ms) {
      checkAbort(ctx);
      const p = bot.entity.position;
      const dx = mid.x - p.x;
      const dz = mid.z - p.z;
      if (Math.floor(p.x) === to.x && Math.floor(p.z) === to.z && Math.abs(p.y - to.y) < 0.5 && Math.hypot(dx, dz) < 0.35) return true;
      // Off the level (a fall, a hop onto something): not a straight step any more.
      if (Math.abs(p.y - to.y) > 1.2) return false;
      await bot.look(Math.atan2(-dx, -dz), 0, true);
      bot.setControlState('forward', true);
      await sleepCtx(ctx, 50);
    }
    return false;
  } finally {
    bot.setControlState('forward', false);
  }
}

/** Lava falling (its level 8 or more, as the game marks lava with nothing under it to rest on): a fall's own cells. */
export function fallingLava(b: Block | null): boolean {
  if (b?.name !== 'lava') return false;
  const props = (b as Block & { getProperties?: () => Record<string, unknown> }).getProperties?.();
  const level = Number(props?.level ?? b.metadata ?? 0);
  return level >= 8;
}

/**
 * tunnel(direction, length): dig a 1x2 tunnel straight on (north, east, south, west or 'ahead'),
 * bridging small gaps with throwaway blocks, lighting it with torches, and stopping at lava, water
 * or deep drops. Returns how far it got.
 */
/**
 * Put blocks into the lava beside (or in) cells about to be dug, from the bot's own throwaway blocks:
 * up to 6, not in the bot's own cells. True if it placed any. Lava that keeps coming (a fall from
 * above) stays the caller's to stop at: with any of it falling, none is put in. A block in a fall
 * only moves where it spreads: a blaze bench bot, its fortress search walking south over an open
 * floor, came to a lavafall right on its line that ran down a hole in the floor; it put blocks into
 * the fall and the hole under it, the lava spread over the floor round it, and it burned to death.
 */
export async function plugLava(ctx: SkillContext, cells: Vec3[], own: Vec3[]): Promise<boolean> {
  const { bot } = ctx;
  const lava = new Map<string, Vec3>();
  for (const c of cells) {
    for (const n of [c, ...SIX.map((d) => c.plus(d))]) {
      if (nameAt(bot, n) === 'lava' && !own.some((o) => o.equals(n))) lava.set(n.toString(), n);
    }
  }
  const fall = [...lava.values()].find((n) => fallingLava(bot.blockAt(n)));
  if (fall) {
    log.debug(`plugLava: lava falling at ${fmt(fall)}, none put in`);
    return false;
  }
  let placed = 0;
  for (const n of [...lava.values()].slice(0, 6)) {
    const filler = buildBlock(bot, true);
    if (!filler) break;
    if (bot.entity.position.offset(0, 1.62, 0).distanceTo(n.offset(0.5, 0.5, 0.5)) > 4.4) continue;
    await placeAt(ctx, filler.name, n).then(
      () => placed++,
      (err) => {
        checkAbort(ctx);
        log.debug(`plugLava ${fmt(n)}: ${(err as Error).message}`);
      },
    );
  }
  if (placed) log.debug(`plugLava: ${placed} of ${lava.size} lava cells by ${cells.map(fmt).join(', ')} blocked`);
  return placed > 0;
}

/**
 * Whether a bridge may go out over lava here, for a caller that asked for one (see `overLava` in
 * tunnel): nothing near that shoots, as a fireball's knock-back off a bridge one block wide is a fall
 * into the lava (no blaze within 32 blocks, no ghast within 64), and health for a slip (10 or more).
 */
export function lavaBridgeOk(bot: Bot): boolean {
  return bot.health >= 10 && !fireballerNear(bot);
}

/**
 * A blaze within 32 blocks or a ghast within 64, seen or not: what shoots fireballs whose knock-back
 * throws a bot off a bridge one block wide (see lavaBridgeOk, and the perch walls in the reflexes).
 */
export function fireballerNear(bot: Bot): boolean {
  const me = bot.entity?.position;
  if (!me) return false;
  return Object.values(bot.entities).some((e) => (e.name === 'ghast' && e.position.distanceTo(me) < 64) || (e.name === 'blaze' && e.position.distanceTo(me) < 32));
}

/**
 * The sides of the cell at foot level `cell`, across the way `d`, that are open over a drop: nothing
 * at foot or head level there and nothing in the 5 blocks under it. The reflexes' perch walls count
 * such a side as one a fireball's knock throws the bot over (see perchDrop).
 */
export function railSides(bot: Bot, cell: Vec3, d: Vec3): Vec3[] {
  const across = d.x !== 0 ? [new Vec3(0, 0, 1), new Vec3(0, 0, -1)] : [new Vec3(1, 0, 0), new Vec3(-1, 0, 0)];
  return across
    .map((a) => cell.plus(a))
    .filter((s) => {
      if (bot.blockAt(s)?.boundingBox !== 'empty' || bot.blockAt(s.offset(0, 1, 0))?.boundingBox !== 'empty') return false;
      for (let i = 1; i <= 5; i++) if (bot.blockAt(s.offset(0, -i, 0))?.boundingBox !== 'empty') return false;
      return true;
    });
}

/**
 * Blocks a bridge's rails leave in the bag at least, over the caller's `keep`: walls round the bot
 * (13 at most) if a rail cannot be put down after all, and a few for the floor.
 */
const RAIL_KEEP = 16;

/**
 * Rails along a bridge: a block at foot level on each open side of `cell` (see railSides), on a block
 * put first beside the floor under it where there is nothing to put it against, as a player crossing
 * the lava sea in sight of blazes or ghasts walls the bridge's sides. A fireball's knock stops against
 * the rail instead of throwing the bot into the lava, and the reflexes' perch walls (see perchShooter)
 * have no reason to go up. On recording 76's terrain, copied to a test server, a bot with a sword and
 * no bow, bridging the sea at y 41 with a blaze from a fortress 18 to 26 blocks off, was walled in on
 * its bridge three calls running, and got 3 blocks on in 8 calls. Returns the blocks put down.
 */
async function railCell(ctx: SkillContext, cell: Vec3, d: Vec3, keep: number): Promise<number> {
  const { bot } = ctx;
  let put = 0;
  const place = async (at: Vec3) => {
    const f = buildBlock(bot);
    if (!f) throw new SkillError('no blocks');
    await placeAt(ctx, f.name, at);
    put++;
  };
  for (const s of railSides(bot, cell, d)) {
    if (buildBlockCount(bot) <= keep + RAIL_KEEP) break;
    try {
      const r = await place(s).then(
        () => '',
        (e: Error) => (checkAbort(ctx), e.message),
      );
      if (/Nothing solid next to/.test(r)) {
        await place(s.offset(0, -1, 0));
        await place(s);
      } else if (r) throw new Error(r);
    } catch (err) {
      checkAbort(ctx);
      log.debug(`tunnel: rail at ${fmt(s)}: ${(err as Error).message}`);
    }
  }
  if (put) log.debug(`tunnel: ${put} rail block${put === 1 ? '' : 's'} by ${fmt(cell)}, a ${Object.values(bot.entities).some((e) => e.name === 'ghast' && e.position.distanceTo(bot.entity.position) < 64) ? 'ghast' : 'blaze'} near`);
  return put;
}

/**
 * On the edge of a block with the floor of its own cell open (a walk stopped it there, its middle out
 * over the gap): a block put into that floor, against the block it stands on, or else a step onto the
 * middle of that block, as a player shuffles back onto their block before bridging on. The tunnel
 * bridges from the floor of the bot's own cell, and with that open its next floor block had nothing
 * to go against. On recording 76's terrain, copied to a test server, a walk across the far shore of
 * the lava sea left the bot so at (-364, 45, 46), and every call after stopped at once: "Nothing
 * solid next to (-363, 44, 46) to place against", 0 blocks, to the end of the run; another run was
 * left so on a perch at the near shore.
 */
async function ownFloor(ctx: SkillContext): Promise<void> {
  const { bot } = ctx;
  if (!bot.entity.onGround) return;
  const feet = feetCell(bot);
  const under = feet.offset(0, -1, 0);
  if (standable(bot.blockAt(under))) return;
  const p = bot.entity.position;
  let on: Vec3 | undefined;
  for (let x = Math.floor(p.x - 0.3); x <= Math.floor(p.x + 0.3 - 1e-9) && !on; x++) {
    for (let z = Math.floor(p.z - 0.3); z <= Math.floor(p.z + 0.3 - 1e-9) && !on; z++) {
      if ((x !== under.x || z !== under.z) && standable(bot.blockAt(new Vec3(x, under.y, z)))) on = new Vec3(x, under.y, z);
    }
  }
  if (!on) return;
  const f = buildBlock(bot);
  const b = bot.blockAt(under);
  if (f && Math.abs(on.x - under.x) + Math.abs(on.z - under.z) === 1 && (passable(b) || b?.name === 'lava')) {
    const r = await placeAt(ctx, f.name, under).catch((e: Error) => (checkAbort(ctx), e.message));
    log.debug(`tunnel: on the edge of ${fmt(on)}, its own floor ${fmt(under)} open: ${standable(bot.blockAt(under)) ? 'a block put into it' : r}`);
    if (standable(bot.blockAt(under))) return;
  }
  await gotoGoal(ctx, new goals.GoalBlock(on.x, on.y + 1, on.z), 4000, { noBuild: true }).catch(() => checkAbort(ctx));
  log.debug(`tunnel: on the edge of ${fmt(on)}, its own floor ${fmt(under)} open: stepped onto it, at ${fmt(bot.entity.position)}`);
}

export async function tunnel(ctx: SkillContext, direction = 'ahead', length = 16, stopNear?: string[], opts: { maxDrop?: number; keep?: number; overLava?: boolean; stopOk?: (p: Vec3) => boolean } = {}): Promise<string> {
  const { bot } = ctx;
  let dirName = String(direction).toLowerCase();
  if (!COMPASS[dirName]) dirName = heading.get(bot) ?? facing(bot);
  const d = COMPASS[dirName]!;
  const want = Math.max(1, Math.min(64, Math.floor(Number(length) || 16)));
  const ids = stopNear?.length ? blockIds(ctx, stopNear) : [];
  await ownFloor(ctx);
  let dug = 0;
  let note = '';
  for (; dug < want; dug++) {
    checkAbort(ctx);
    if (timeLeft(ctx) < 5000) {
      note = ' (stopped to stay within the time limit)';
      break;
    }
    // Ore in sight as a player sees it (see blockInSight), within 10 blocks: until the code of 17
    // December any within 6 blocks, through the rock.
    if (ids.length && blockInSight(bot, ids, 10, { count: 40, tries: 40, keep: opts.stopOk })) {
      note = ` (stopped: ${stopNear!.join('/')} in sight)`;
      break;
    }
    // Sculk ahead or beside: stop. Away from it, on: a player who comes on the deep dark turns back
    // and mines on the other way. Stopped at any sculk within 10 blocks, the ore A/B bench's
    // diamond search at y -50 (the code of 17 December 01:40, bench spot 4) climbed back to y 1 each
    // time to look elsewhere, dug down again close by and met the same sculk: two climbs and two digs
    // down, 4 of its 16 turns, and no diamonds.
    const sculk = sculkNear(ctx);
    if (sculk && feetCell(bot).plus(d).distanceTo(sculk) <= feetCell(bot).distanceTo(sculk)) {
      note = ` (stopped: the deep dark's sculk at ${fmt(sculk)}; a warden comes when it shrieks)`;
      break;
    }
    // On soul sand or a slab, the cell over the floor (see feetCell): from the floor's own cell the
    // tunnel was dug and bridged a block too low.
    const feet = feetCell(bot);
    const front = feet.plus(d);
    const cells = [front.offset(0, 1, 0), front];
    const own = [feet, feet.offset(0, 1, 0)];
    // Not on toward lava it got out of lately (see burnAhead): the caller turns, as a player who has
    // just climbed out of lava that ran in through the roof digs on some other way.
    const burnt = burnAhead(bot, feet, front);
    if (burnt) {
      note = ` (stopped: lava ran in on the bot by ${fmt(burnt)} lately; go another way)`;
      break;
    }
    // The cells ahead, dug or open, and the bot's own: lava that has come over or beside the cells it
    // stands in since the last step (a pool in a cave over the tunnel spilling down) is stopped too.
    const check = () =>
      [...cells.map((c) => (passable(bot.blockAt(c)) ? openSafety(bot, c) : digSafety(bot, c))), ...own.map((c) => openSafety(bot, c))].find((s) => !s.ok);
    let unsafe = check();
    // Lava beside the next cells: a block put into it first, as a player stops it before digging
    // on. Recording 53's bot, on its way back to its portal for food, set off for it 78 times in 22
    // minutes and each time stopped at once, "lava next to" the first cell of its tunnel.
    if (unsafe && /^lava /.test(unsafe.why ?? '') && (await plugLava(ctx, [...cells, ...own], own))) unsafe = check();
    if (unsafe) {
      note = ` (stopped: ${unsafe.why})`;
      break;
    }
    const floor = front.offset(0, -1, 0);
    // Sand or gravel still falling through the floor: it lands before the floor is looked at.
    if (!standable(bot.blockAt(floor)) && Object.values(bot.entities).some((e) => e.name === 'falling_block' && Math.floor(e.position.x) === floor.x && Math.floor(e.position.z) === floor.z && Math.abs(e.position.y - floor.y) < 4)) {
      await fallsSettled(ctx, floor);
    }
    // Sand or gravel over a gap for the floor (see loose): it falls when the cell over it is dug, or
    // the next one, with the bot on it. A player keeps off gravel hung over a cave. In side run 16's
    // dripstone cave a layer of it hung over a drop of 12 blocks; walking on along it, the bot went
    // down with it.
    if (FALLS.test(nameAt(bot, floor)) && loose(bot, floor)) {
      note = ` (stopped: loose ${nameAt(bot, floor)} over a drop ahead at ${fmt(floor)})`;
      break;
    }
    if (!standable(bot.blockAt(floor))) {
      const fall = dropBelow(bot, floor);
      // A gap, or water level with the floor (a hole in the ice of a frozen lake, an underground
      // pool): a block put down makes the floor, as a player bridges it.
      if (fall.depth > 0 || FLUIDS.has(fall.onto)) {
        // No bridge out over a drop deeper than `maxDrop` (see travel in endgame.ts): high over the
        // ground that is a bridge through the air, not a tunnel.
        if (opts.maxDrop !== undefined && fall.depth > opts.maxDrop) {
          note = ` (stopped: a drop of ${Number.isFinite(fall.depth) ? fall.depth : 'over 7'} ahead at ${fmt(floor)})`;
          break;
        }
        const filler = buildBlock(bot);
        // Over lava only where the caller asked for it (`overLava`: a short way to a place it knows,
        // as a player bridges a lava inlet to get back to its portal) and nothing near shoots (see
        // lavaBridgeOk); the walk crouches at the bridge's edges (see guardEdges). Recording 71's bot,
        // back for food on a spit in a lava lake 16 blocks from its portal, the lava two blocks under
        // the floor between, spent three turns there: every leg stopped at "lava ahead".
        const toLava = fall.onto === 'lava' || nameAt(bot, floor) === 'lava';
        if (!filler || (toLava && !(opts.overLava && lavaBridgeOk(bot)))) {
          note = ` (stopped: ${fall.onto === 'lava' ? 'lava' : fall.depth === 0 ? 'water' : 'a gap'} ahead at ${fmt(floor)})`;
          break;
        }
        if (toLava) log.debug(`tunnel: bridging over lava at ${fmt(floor)}`);
        // The last `keep` blocks not laid in a bridge (see WALL_KEEP in nether.ts).
        if (opts.keep !== undefined && buildBlockCount(bot) <= opts.keep) {
          note = ` (stopped: a gap ahead at ${fmt(floor)}, the last ${buildBlockCount(bot)} blocks kept for walls)`;
          break;
        }
        await placeAt(ctx, filler.name, floor);
      }
    }
    for (const c of cells) await digAt(ctx, c);
    // A blaze or ghast near in the Nether: rails on the open sides of the bot's own cell and the next
    // (see railCell).
    if (/nether/.test(String(bot.game?.dimension ?? '')) && fireballerNear(bot)) {
      await railCell(ctx, feet, d, opts.keep ?? 0);
      await railCell(ctx, front, d, opts.keep ?? 0);
    }
    try {
      if (!(await stepAhead(ctx, front))) await gotoGoal(ctx, new goals.GoalBlock(front.x, front.y, front.z), 6000);
    } catch (err) {
      // The step did not take: say how far the tunnel got rather than lose it in the error.
      checkAbort(ctx);
      if (!dug || !(err instanceof SkillError)) throw err;
      note = ` (stopped: ${err.message})`;
      break;
    }
    heading.set(bot, dirName);
    if (dug % 8 === 4) await lightTheWay(ctx, feet);
  }
  const end = bot.entity.position.floored();
  return `Tunnelled ${dug} blocks ${dirName} to ${fmt(end)}${note}`;
}

/**
 * Mine a way to a block a walk could not get to (ore sealed in rock, a route the pathfinder gave up
 * on): straight at it, a stair step down or a tunnel step across, until it is within reach. A player
 * digs to an ore in sight rather than hunt for a way round. Not upwards: three or more blocks up is
 * left to the walk. True once the block is within reach.
 */
export async function digTowards(ctx: SkillContext, target: Vec3, ms: number, maxSteps = 24): Promise<boolean> {
  const { bot } = ctx;
  const end = Date.now() + ms;
  const centre = target.offset(0.5, 0.5, 0.5);
  const within = () => bot.entity.position.offset(0, 1.62, 0).distanceTo(centre) <= 4.3;
  let stuck = 0;
  for (let steps = 0; !within() && steps < maxSteps && stuck < 2; steps++) {
    checkAbort(ctx);
    if (Date.now() > end - 2000 || timeLeft(ctx) < 5000) break;
    const feet = bot.entity.position.floored();
    const dx = target.x - feet.x;
    const dz = target.z - feet.z;
    const dy = target.y - feet.y;
    if (dy >= 3) break;
    const dirName = Math.abs(dx) >= Math.abs(dz) ? (dx > 0 ? 'east' : 'west') : dz > 0 ? 'south' : 'north';
    heading.set(bot, dirName);
    try {
      // Straight down where that is safe, then across: a stair step digs three blocks for one down
      // (4.5 s a step in deepslate), a shaft one (0.7 s), and the tunnel across is needed either way.
      if (dy <= -2 && shaftSafe(bot, feet)) await shaftStep(ctx, feet);
      else if (dy <= -2) await stairStep(ctx, true);
      else {
        const r = await tunnel(ctx, dirName, 1);
        if (/stopped: (?!to stay)/.test(r)) break;
      }
    } catch (err) {
      checkAbort(ctx);
      log.debug(`digTowards ${fmt(target)}: ${(err as Error).message}`);
      break;
    }
    stuck = bot.entity.position.floored().equals(feet) ? stuck + 1 : 0;
  }
  return within();
}

const PICK_TIER = ['wooden_pickaxe', 'golden_pickaxe', 'stone_pickaxe', 'iron_pickaxe', 'diamond_pickaxe', 'netherite_pickaxe'];
function bestPickaxe(bot: Bot): number {
  return Math.max(-1, ...bot.inventory.items().map((i) => PICK_TIER.indexOf(i.name)));
}

/** Ore blocks of these names within range that can be dug out safely (no lava next to them). */
function reachableOres(ctx: SkillContext, names: string[], range: number): Vec3[] {
  const { bot } = ctx;
  const me = bot.entity.position;
  const ids = blockIds(ctx, names);
  const ok = oreFree(ctx);
  return bot
    .findBlocks({ matching: ids, maxDistance: range, count: 64 })
    // Only ore in sight (see sightOf): until the code of 17 December any within range, through rock.
    .filter((p) => sightOf(bot, p, ids)?.equals(p) && ok(p))
    .sort((a, b) => a.distanceTo(me) - b.distanceTo(me));
}

/**
 * Ore that may be dug: no lava next to it, and outside the places always kept away from. In the deep
 * dark's that is only where no sculk is within 9 blocks of it (a sensor hears 8): the zone kept off
 * round sculk found is 24 blocks, for walks, and an ore 15 blocks from the sculk on the far side of
 * the bot is a player's to take. The same rule stops the branch mine for ore in sight (tunnel's
 * stopOk): stopped for ore that was then not dug, getDiamonds tunnelled 0 blocks at a time, each time
 * stopping for the same ore, to the end of its call (the sculk-turn check, before this).
 */
function oreFree(ctx: SkillContext): (p: Vec3) => boolean {
  const { bot } = ctx;
  const keepOff = zonesToAvoid(bot).filter((z) => z.always);
  const sculk = blockIds(ctx, SCULK);
  return (p) =>
    digSafety(bot, p).ok &&
    !keepOff.some((z) => z.pos.distanceTo(p) <= z.radius && (z.why !== DEEP_DARK || Boolean(sculk.length && bot.findBlock({ point: p, matching: sculk, maxDistance: 9 }))));
}

/**
 * getDiamonds(n = 3): make sure there are n diamonds. Goes down to diamond level (y -50) first, then
 * mines the nearest diamond ore it can reach safely, tunnelling on when none is in sight. Each call
 * does as much as the time allows and says what is left.
 */
export async function getDiamonds(ctx: SkillContext, n = 3): Promise<string> {
  const { bot } = ctx;
  const want = Math.max(1, Math.floor(Number(n) || 3));
  const have = () => countItem(bot, 'diamond');
  if (have() >= want) return `Have ${have()} diamonds`;
  if (bestPickaxe(bot) < PICK_TIER.indexOf('iron_pickaxe')) throw new SkillError('Diamond ore needs an iron pickaxe or better');
  const names = resolveBlockNames(ctx, 'diamond');
  const parts: string[] = [];
  for (let round = 0; round < 4 && have() < want; round++) {
    checkAbort(ctx);
    if (timeLeft(ctx) < 8000) break;
    const ores = reachableOres(ctx, names, 40);
    const y = bot.entity.position.y;
    if (!ores.length && y > -40) {
      parts.push(await digDown(ctx, -50));
      if (/sculk/.test(parts.at(-1) ?? '') && timeLeft(ctx) > 20_000) parts.push(await awayFromSculk(ctx, names));
      continue;
    }
    if (ores.length) {
      try {
        parts.push(await mineBlock(ctx, 'diamond', want - have()));
      } catch (err) {
        checkAbort(ctx);
        parts.push(`mining: ${(err as Error).message}`);
        parts.push(await branchOn(ctx, 12, names));
      }
      continue;
    }
    parts.push(await branchOn(ctx, 24, names));
    if (/sculk/.test(parts.at(-1) ?? '') && timeLeft(ctx) > 20_000) parts.push(await awayFromSculk(ctx, names));
  }
  return `${parts.join('. ')}. Diamonds: ${have()}/${want}`;
}

/**
 * The branch mine on, looking out for `names`: ahead, and where that is stopped at once (water or lava
 * beside the next cell, a drop) a turn to the left or the right, then back along its own tunnel, as a
 * player turns their branch mine; with every way stopped, 6 blocks down or up to mine on from there.
 * Ahead only, side run 16's bot at y -47 to -50 (17 December, 07:11 to 07:27) tunnelled 0 blocks in
 * 551 calls in a row, a call every 1 to 2 s, stopped by water or lava by the next cell.
 */
async function branchOn(ctx: SkillContext, length: number, names: string[]): Promise<string> {
  const { bot } = ctx;
  const first = COMPASS_ORDER.indexOf(heading.get(bot) ?? facing(bot));
  const side = Math.random() < 0.5 ? 1 : 3;
  const ways = [0, side, 4 - side, 2].map((k) => COMPASS_ORDER[(first + k) % 4]!);
  const done: string[] = [];
  for (const way of ways) {
    const r = await tunnel(ctx, way, length, names, { stopOk: oreFree(ctx) });
    done.push(r);
    // On, or stopped for something other than the way (ore in sight, the time, sculk): no turn.
    if (!/^Tunnelled [01] blocks/.test(r) || /in sight\)|time limit|sculk/.test(r) || timeLeft(ctx) < 8000) return done.join('; ');
  }
  // Boxed in at this depth: down a few blocks where diamonds are commoner, or else up a few.
  const y = Math.floor(bot.entity.position.y);
  try {
    if (y - 6 >= -58) {
      const r = await digDown(ctx, y - 6);
      if (Math.floor(bot.entity.position.y) <= y - 3) return `${done.join('; ')}; every way stopped: ${r}`;
      done.push(r);
    }
  } catch (err) {
    checkAbort(ctx);
    done.push(`down: ${(err as Error).message}`);
  }
  if (timeLeft(ctx) < 10_000) return done.join('; ');
  try {
    return `${done.join('; ')}; every way stopped: ${await climbUp(ctx, y + 6)}`;
  } catch (err) {
    checkAbort(ctx);
    return `${done.join('; ')}; up: ${(err as Error).message}`;
  }
}

/**
 * Stopped by the deep dark's sculk down a mine: a tunnel straight away from it at the same depth, as a
 * player turns their branch mine round (the next one digs on that way), looking out for `names` on the
 * way. Only where that gets 4 blocks or fewer, away from it altogether: explore goes up and round its
 * marked ground.
 */
async function awayFromSculk(ctx: SkillContext, names: string[]): Promise<string> {
  const { bot } = ctx;
  const s = sculkNear(ctx, 12);
  if (s) {
    const p = bot.entity.position;
    const dx = p.x - (s.x + 0.5);
    const dz = p.z - (s.z + 0.5);
    const dir = Math.abs(dx) >= Math.abs(dz) ? (dx >= 0 ? 'east' : 'west') : dz >= 0 ? 'south' : 'north';
    const r = await tunnel(ctx, dir, 24, names, { stopOk: oreFree(ctx) });
    if (!/Tunnelled [0-4] blocks/.test(r) || timeLeft(ctx) < 20_000) return `away from the deep dark: ${r}`;
    return `away from the deep dark: ${r}; ${await explore(ctx, 'random', 48)}`;
  }
  return explore(ctx, 'random', 48);
}

// --- flint and steel ------------------------------------------------------------------------------

/** Cells where the server refused a block, by bot, until when: they are left for a minute. */
const refusedSpots = new WeakMap<object, Map<string, number>>();
function refused(bot: Bot, p: Vec3): boolean {
  const t = refusedSpots.get(bot)?.get(p.toString());
  return t !== undefined && t > Date.now();
}
export function markRefused(bot: Bot, p: Vec3, ms = 60_000): void {
  const m = refusedSpots.get(bot) ?? new Map<string, number>();
  refusedSpots.set(bot, m);
  m.set(p.toString(), Date.now() + ms);
}

/**
 * Does a body stand in the cell (the bot's own reaches into the next one when it is off-centre: it is
 * 0.6 wide), or a mob? The server refuses a block there.
 */
export function occupied(bot: Bot, p: Vec3): boolean {
  const near = Object.values(bot.entities).filter((e) => e !== bot.entity && e.position.distanceTo(p) < 4 && !['object', 'orb', 'projectile', 'other'].includes(String(e.type)));
  return [bot.entity, ...near].some((e) => {
    const w = (e.width ?? 0.6) / 2;
    const h = e.height ?? 1.8;
    return e.position.x + w > p.x && e.position.x - w < p.x + 1 && e.position.z + w > p.z && e.position.z - w < p.z + 1 && e.position.y + h > p.y && e.position.y < p.y + 1;
  });
}

/** Find a free spot next to the bot (air with solid ground under it, not where it stands or a body reaches). */
export function spotBeside(bot: Bot): Vec3 | undefined {
  const feet = bot.entity.position.floored();
  for (const d of SIDES) {
    const p = feet.plus(d);
    if (refused(bot, p) || occupied(bot, p)) continue;
    if (AIRS.has(nameAt(bot, p)) && AIRS.has(nameAt(bot, p.offset(0, 1, 0))) && standable(bot.blockAt(p.offset(0, -1, 0)))) return p;
  }
  return undefined;
}

/**
 * Place a gravel block beside the bot and break it again, for flint (a miss gives the gravel back).
 * False if the server refused the block: that spot is left for a minute and the next call tries
 * another. A bot beside its new portal failed four turns in a row, a second each, on one such spot.
 */
export async function breakGravelOnce(ctx: SkillContext, fetch = true): Promise<boolean> {
  const { bot } = ctx;
  const spot = (await spotBesideOrMove(ctx)) ?? (await digSpotBeside(ctx));
  if (!spot) throw new SkillError('No free spot next to the bot, or dry ground within 12 blocks, to place gravel on; explore to dry land');
  const held = () => countItem(bot, 'flint') + countItem(bot, 'gravel');
  const before = held();
  try {
    await placeAt(ctx, 'gravel', spot);
  } catch (err) {
    checkAbort(ctx);
    log.debug(`gravel at ${fmt(spot)} refused: ${(err as Error).message}`);
    markRefused(bot, spot);
    return false;
  }
  // The drop lands in the next cell, inside the pickup reach of a bot that stays where it is: wait
  // for it (block drops can be picked up after half a second), and walk over only if it does not come.
  // Walking over every one made a cycle 2 s; 8 flint at one in ten takes about 80 of them.
  // Counted against the bag before the gravel went down: the server's word on the placed block comes
  // before the one on the stack it left, so a count taken after placing was one too many, and every
  // wait ran its whole second (timed over 38 blocks: place 0.26 s, dig 0.37, wait 0.99, then 0.35 more).
  // With `fetch` off, one that does not come is left for the caller to sweep up later: about one in
  // four lands out of reach, and walking over for each put the bot off the middle of its cell, so
  // the next block took a step back first (a second each).
  await digAt(ctx, spot);
  if (!(await waitFor(ctx, () => held() >= before, fetch ? 1000 : 700)) && fetch) await pickUpNearby(ctx, 3, ['flint', 'gravel']);
  return true;
}

/**
 * A free spot next to the bot to set a block down on, walking to the nearest dry one within 12
 * blocks that has one when there is none here (in water, up a tree, boxed in).
 */
export async function spotBesideOrMove(ctx: SkillContext): Promise<Vec3 | undefined> {
  const { bot } = ctx;
  const here = spotBeside(bot);
  if (here && !inWater(bot)) return here;
  // In the water, out onto dry ground first, as a player swims to the bank and steps out: a walk
  // to a spot on the bank finds no way up out of the water (the pathfinder swims but won't climb out
  // onto one), and from deeper down the search below, 4 up or down, misses the bank altogether. Side
  // run 12's bot, flint wanted, was in a lake 5 blocks under its bank twice and failed its turn there
  // with "no free spot" each time, the air reflex taking it out after.
  if (inWater(bot) && timeLeft(ctx) > 12_000) {
    const out = await toDryLand(ctx, 24).catch((err: Error) => {
      checkAbort(ctx);
      return `not out: ${err.message}`;
    });
    log.debug(`spotBesideOrMove: in the water: ${out}`);
    if (!inWater(bot)) {
      const dry = spotBeside(bot);
      if (dry) return dry;
    }
  }
  const feet = bot.entity.position.floored();
  const free = (p: Vec3) => !refused(bot, p) && AIRS.has(nameAt(bot, p)) && AIRS.has(nameAt(bot, p.offset(0, 1, 0))) && standable(bot.blockAt(p.offset(0, -1, 0)));
  let best: Vec3 | undefined;
  for (let dx = -12; dx <= 12; dx++)
    for (let dz = -12; dz <= 12; dz++)
      for (let dy = -4; dy <= 4; dy++) {
        const p = feet.offset(dx, dy, dz);
        if ((best && p.distanceTo(feet) >= best.distanceTo(feet)) || !free(p) || !SIDES.some((d) => free(p.plus(d)))) continue;
        best = p;
      }
  if (!best) return here;
  await gotoGoal(ctx, new goals.GoalBlock(best.x, best.y, best.z), Math.min(15_000, timeLeft(ctx) - 4000)).catch(() => {});
  checkAbort(ctx);
  return spotBeside(bot);
}

/**
 * Boxed in (down a shaft it dug, rock on every side): dig out one block beside the feet, as a player
 * makes room, and set the gravel down in that. Only rock that is quick to dig, on firm ground, with
 * nothing above it that would fall in, and no water or lava next to it. Recordings 42 (just after
 * its climb to the surface) and 43 (down a hole it had dug into a gravel bed) each failed three turns
 * in three seconds on "no free spot" and set the bow aside.
 */
export async function digSpotBeside(ctx: SkillContext): Promise<Vec3 | undefined> {
  const { bot } = ctx;
  const feet = bot.entity.position.floored();
  // One dug out already (rock over it, so spotBeside passes it by): set the gravel down in that.
  const roofed = (p: Vec3) => {
    const above = nameAt(bot, p.offset(0, 1, 0));
    return !refused(bot, p) && !occupied(bot, p) && AIRS.has(nameAt(bot, p)) && standable(bot.blockAt(p.offset(0, -1, 0))) && !FALLS.test(above) && !FLUIDS.has(above);
  };
  const dug = SIDES.map((d) => feet.plus(d)).find(roofed);
  if (dug) return dug;
  for (const d of SIDES) {
    const p = feet.plus(d);
    const b = bot.blockAt(p);
    const above = nameAt(bot, p.offset(0, 1, 0));
    if (!b || refused(bot, p) || occupied(bot, p) || b.boundingBox !== 'block' || FALLS.test(b.name) || FALLS.test(above) || FLUIDS.has(above)) continue;
    if (!standable(bot.blockAt(p.offset(0, -1, 0))) || !digSafety(bot, p).ok) continue;
    if (b.hardness === null || b.hardness === undefined || b.hardness > 3 || !bot.canDigBlock(b)) continue;
    try {
      await digAt(ctx, p);
    } catch (err) {
      checkAbort(ctx);
      log.debug(`digSpotBeside ${fmt(p)}: ${(err as Error).message}`);
      continue;
    }
    if (roofed(p)) return p;
  }
  return undefined;
}

/** Walk over item drops within `radius` blocks to pick them up. */
export async function pickUpNearby(ctx: SkillContext, radius = 4, names?: string[], opts: { noBuild?: boolean } = {}): Promise<void> {
  const { bot } = ctx;
  const me = bot.entity.position;
  // Not one afloat over water two or more deep, from dry ground: a player does not swim out after a
  // flint (the walk sinks the bot, the drop drifts). Side run 12's bot, breaking gravel by a lake, was
  // at the lake's bottom five turns running; in the lake flint check the code before walked in after
  // drops that had fallen into the lake as soon as its gravel ran out.
  const water = (p: Vec3) => isWaterBlock(bot.blockAt(p));
  const dry = !inWater(bot);
  let afloat = 0;
  const drops = Object.values(bot.entities).filter((e) => {
    if (e.name !== 'item' || e.position.distanceTo(me) > radius) return false;
    const item = names && (e as unknown as { getDroppedItem?: () => { name: string } | null }).getDroppedItem?.();
    if (names && item && !names.includes(item.name)) return false;
    const c = e.position.floored();
    if (dry && water(c) && water(c.offset(0, -1, 0))) {
      afloat++;
      return false;
    }
    return true;
  });
  if (afloat) log.debug(`pickUpNearby: ${afloat} drop(s) afloat on deep water left be`);
  for (const d of drops.slice(0, 6)) {
    if (timeLeft(ctx) < 4000) break;
    await gotoGoal(ctx, new goals.GoalNear(d.position.x, d.position.y, d.position.z, 0.3), 5000, { noBuild: opts.noBuild }).catch(() => {});
  }
  await sleepCtx(ctx, 250);
}

/**
 * makeFlintAndSteel(): craft a flint and steel (1 iron ingot + 1 flint). Flint drops from gravel one
 * time in ten: like a player, it places a gravel block from the inventory and breaks it again until
 * flint drops, and mines gravel nearby when it carries none.
 */
export async function makeFlintAndSteel(ctx: SkillContext): Promise<string> {
  const { bot } = ctx;
  if (countItem(bot, 'flint_and_steel') > 0) return 'Already have a flint and steel';
  if (countItem(bot, 'iron_ingot') < 1) throw new SkillError('A flint and steel needs 1 iron ingot (have none)');
  let broken = 0;
  let refusals = 0;
  while (countItem(bot, 'flint') < 1) {
    checkAbort(ctx);
    if (timeLeft(ctx) < 8000) return `No flint yet after breaking ${broken} gravel; call again to go on`;
    if (countItem(bot, 'gravel') < 1) {
      await mineBlock(ctx, 'gravel', 4).catch((err) => {
        checkAbort(ctx);
        if (countItem(bot, 'flint') < 1 && countItem(bot, 'gravel') < 1) throw err;
      });
      broken += 4;
      continue;
    }
    if (await breakGravelOnce(ctx)) {
      broken++;
      refusals = 0;
    } else if (++refusals >= 4) throw new SkillError('The server refused gravel at 4 spots next to the bot in a row; move somewhere more open');
  }
  await craftFromInventory(ctx, 'flint_and_steel');
  if (!(await carried(ctx, 'flint_and_steel'))) throw new SkillError('Crafted a flint and steel, but it is not in the bag (full?): make room and call again');
  return `Crafted a flint and steel (broke ${broken} gravel for the flint)`;
}

/** Craft one item whose recipe fits the 2x2 inventory grid (no table needed). */
async function craftFromInventory(ctx: SkillContext, name: string): Promise<void> {
  const { bot, mcData } = ctx;
  const id = mcData.itemsByName[name]!.id;
  const recipe = bot.recipesFor(id, null, 1, null)[0];
  if (!recipe) throw new SkillError(`Missing ingredients for ${name}`);
  await abortable(ctx, bot.craft(recipe, 1, undefined));
}

/**
 * The carried item of that name to take in hand: in the bag, or in the off hand; one still on the
 * cursor (between the two clicks of a move, or a craft's result with the bag full) is put into the bag
 * first. Counted in all those places, a carried item can be missing from the bag alone for a moment:
 * recording 61's bot built its portal frame, then found no flint and steel in the bag to light it
 * ("Invalid item object in equip"), with one in its inventory a turn later.
 */
export async function carried(ctx: SkillContext, name: string): Promise<Item | undefined> {
  const { bot } = ctx;
  for (let tries = 0; tries < 5; tries++) {
    const inBag = bot.inventory.items().find((i) => i.name === name);
    if (inBag) return inBag;
    const off = bot.inventory.slots[45];
    if (off?.name === name) return off;
    const cursor = (bot.inventory as unknown as { selectedItem?: Item | null }).selectedItem;
    if (cursor?.name === name) {
      const empty = bot.inventory.firstEmptyInventorySlot();
      if (empty !== null) await abortable(ctx, bot.clickWindow(empty, 0, 0)).catch(() => checkAbort(ctx));
    }
    await sleepCtx(ctx, 250);
  }
  return undefined;
}

// --- obsidian -------------------------------------------------------------------------------------

/** Use the item in hand looking at a point (buckets: fill, or empty against the face looked at). */
async function useLookingAt(ctx: SkillContext, itemName: string, point: Vec3, eye?: Vec3): Promise<void> {
  const { bot } = ctx;
  const item = bot.inventory.items().find((i) => i.name === itemName);
  if (!item) throw new SkillError(`No ${itemName} in inventory`);
  if (bot.heldItem?.name !== itemName) await abortable(ctx, bot.equip(item, 'hand'));
  if (eye) {
    // From the eye the line was checked from, not whatever eye height the bot last had.
    const d = point.minus(eye);
    await abortable(ctx, bot.look(Math.atan2(-d.x, -d.z), Math.atan2(d.y, Math.hypot(d.x, d.z)), true));
  } else {
    await abortable(ctx, bot.lookAt(point, true));
  }
  // The use goes along the look the server last had: wait for this one to be sent.
  const { lookSent } = await import('../bot/aim.js');
  await abortable(ctx, lookSent(bot as never));
  bot.activateItem();
  await sleepCtx(ctx, 120);
  bot.deactivateItem();
}

/**
 * The cell a full bucket empties into, looking from `eye` along `dir`: the last open cell the line
 * passes through before the first solid block it meets within reach. The game's own line for a full
 * bucket goes through fluids and stops at the first block, and the fluid goes in front of the face
 * it hits. Undefined when the line meets nothing within reach (or starts inside a block).
 */
export function bucketCell(solid: (p: Vec3) => boolean, eye: Vec3, dir: Vec3, reach = 5): Vec3 | undefined {
  const len = dir.norm();
  if (len < 1e-9) return undefined;
  const d = dir.scaled(1 / len);
  let cell = eye.floored();
  if (solid(cell)) return undefined;
  const axes = ['x', 'y', 'z'] as const;
  const step = axes.map((a) => Math.sign(d[a]));
  const tDelta = axes.map((a) => (d[a] === 0 ? Infinity : Math.abs(1 / d[a])));
  const tMax = axes.map((a, i) => (d[a] === 0 ? Infinity : ((step[i]! > 0 ? cell[a] + 1 - eye[a] : eye[a] - cell[a]) / Math.abs(d[a]))));
  for (;;) {
    const i = tMax[0]! <= tMax[1]! && tMax[0]! <= tMax[2]! ? 0 : tMax[1]! <= tMax[2]! ? 1 : 2;
    if (tMax[i]! > reach) return undefined;
    const next = cell.offset(i === 0 ? step[0]! : 0, i === 1 ? step[1]! : 0, i === 2 ? step[2]! : 0);
    tMax[i] = tMax[i]! + tDelta[i]!;
    if (solid(next)) return cell;
    cell = next;
  }
}

/**
 * A point to look at so that a full bucket, used from `eye` (and from the eye crouched, in case the
 * server has the bot crouching), empties into `into` and nowhere else: the floor of the cell first,
 * then spots across it and its walls. Undefined when no line from here puts it there.
 */
export function pourAim(solid: (p: Vec3) => boolean, eye: Vec3, into: Vec3): Vec3 | undefined {
  const points: Vec3[] = [];
  for (const [x, z] of [[0.5, 0.5], [0.3, 0.5], [0.7, 0.5], [0.5, 0.3], [0.5, 0.7], [0.3, 0.3], [0.7, 0.7], [0.3, 0.7], [0.7, 0.3]]) points.push(into.offset(x!, 0.05, z!));
  // The inside faces of its walls, half way up.
  for (const [x, z] of [[0.05, 0.5], [0.95, 0.5], [0.5, 0.05], [0.5, 0.95]]) points.push(into.offset(x!, 0.5, z!));
  const eyes = [eye, eye.offset(0, -0.35, 0)];
  return points.find((p) => eyes.every((e) => bucketCell(solid, e, p.minus(e))?.equals(into)));
}

/** Wait until the bot stands still on the ground: a look worked out mid-fall misses (see makeObsidian). */
async function settle(ctx: SkillContext, ms = 2000): Promise<boolean> {
  const { bot } = ctx;
  bot.clearControlStates();
  return waitFor(ctx, () => {
    const v = bot.entity.velocity;
    return bot.entity.onGround && Math.abs(v.y) < 0.1 && Math.hypot(v.x, v.z) < 0.03;
  }, ms);
}

async function waitFor(ctx: SkillContext, cond: () => boolean, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (cond()) return true;
    await sleepCtx(ctx, 50);
  }
  return cond();
}

/** Water against p from above or a side (what digSafety holds against digging it). */
function waterBy(bot: Bot, p: Vec3): boolean {
  return SIX.some((d) => d.y >= 0 && (nameAt(bot, p.plus(d)) === 'water' || nameAt(bot, p.plus(d)) === 'bubble_column'));
}

/**
 * Fill the empty bucket again from the water poured on a cast: the source in the notch first, then
 * any other within reach, nearest first, looked at from where the bot stands, up to four tries
 * (back to the stand first if the water pushed it off). True once the water bucket is back.
 */
async function scoopWater(ctx: SkillContext, m: Mould): Promise<boolean> {
  const { bot } = ctx;
  if (countItem(bot, 'water_bucket') > 0) return true;
  if (countItem(bot, 'bucket') === 0) return false;
  const id = ctx.mcData.blocksByName.water!.id;
  const tried: string[] = [];
  for (let i = 0; i < 4; i++) {
    if (i === 2 && bot.entity.position.floored().distanceTo(m.stand) >= 1) {
      await gotoGoal(ctx, new goals.GoalBlock(m.stand.x, m.stand.y, m.stand.z), 4000).catch(() => {});
    }
    if (i) await settle(ctx, 1000);
    const eye = bot.entity.position.offset(0, 1.62, 0);
    const sources = bot
      .findBlocks({ matching: (b: Block) => b.type === id && Number(b.getProperties().level ?? 0) === 0, maxDistance: 6, count: 8 })
      .filter((p) => eye.distanceTo(p.offset(0.5, 0.5, 0.5)) <= 4.5)
      .sort((a, b) => (a.equals(m.notch) ? -1 : b.equals(m.notch) ? 1 : eye.distanceTo(a) - eye.distanceTo(b)));
    const src = sources[i % Math.max(1, sources.length)];
    if (!src) break;
    // The top of the water, a little in from its middle: the bucket's line passes flowing water by
    // and takes the first source it meets.
    tried.push(`${fmt(src)}${src.equals(m.notch) ? ' (the notch)' : ''}`);
    await useLookingAt(ctx, 'bucket', src.offset(0.5, i % 2 ? 0.8 : 0.4, 0.5));
    if (await waitFor(ctx, () => countItem(bot, 'water_bucket') > 0, 800)) return true;
  }
  log.debug(`makeObsidian: the water would not go back in the bucket (tried ${tried.join(', ') || 'no source in reach'}; at ${fmt(bot.entity.position)}, held ${bot.heldItem?.name ?? 'nothing'})`);
  return false;
}

export interface Mould {
  /** Where the bot stands. */
  stand: Vec3;
  /** The notch in the wall at the bot's feet level, and the hole below it that holds the lava. */
  notch: Vec3;
  cast: Vec3;
  /** The wall at the back of the notch: water is poured against its face. */
  back: Vec3;
}

/**
 * A spot for an obsidian mould near the bot: the bot stands at `stand` facing a wall; a notch dug at
 * feet level into the wall and a hole below it make a cup with rock on every side but the bot's, so
 * poured lava stays in one block and water poured on top can only run towards the bot.
 */
export function findMould(bot: Bot, radius = 5): Mould | undefined {
  const me = bot.entity.position.floored();
  // Ordinary rock or earth: obsidian, ancient debris and the like take far too long to dig out.
  const solidSafe = (p: Vec3) => {
    const b = bot.blockAt(p);
    return standable(b) && (b!.hardness ?? 0) < 10 && digSafety(bot, p).ok;
  };
  const solid = (p: Vec3) => standable(bot.blockAt(p)) && nameAt(bot, p) !== 'lava';
  const options: Array<{ m: Mould; d: number }> = [];
  for (let dx = -radius; dx <= radius; dx++) {
    for (let dz = -radius; dz <= radius; dz++) {
      for (let dy = -2; dy <= 2; dy++) {
        const stand = me.offset(dx, dy, dz);
        if (!passable(bot.blockAt(stand)) || !passable(bot.blockAt(stand.offset(0, 1, 0))) || !standable(bot.blockAt(stand.offset(0, -1, 0)))) continue;
        // Not a cell the lava is about to run back into: the one the bucket was just filled from, at
        // the edge of the lake (recording 63 stood in it and burned).
        if (lavaRunsIn((q) => bot.blockAt(q), stand)) continue;
        for (const d of SIDES) {
          const notch = stand.plus(d);
          const cast = notch.offset(0, -1, 0);
          const back = notch.plus(d);
          const side = new Vec3(d.z, 0, -d.x);
          const top = notch.offset(0, 1, 0);
          if (!solidSafe(notch) || !solidSafe(cast)) continue;
          // The notch is two blocks high, so the bot can see down into the cup and the back wall.
          if (!passable(bot.blockAt(top)) && !solidSafe(top)) continue;
          // Nothing over the notch that falls once the block under it is dug: gravel or sand drops
          // into the cup, onto the lava and the water poured on it. Recording 48's cup filled with
          // gravel between the two buckets; the water went under it, and the empty bucket sent the
          // bot after more, 15 turns into a flooded passage.
          if (FALLS.test(nameAt(bot, top.offset(0, 1, 0)))) continue;
          if (![back, notch.plus(side), notch.minus(side), cast.plus(d), cast.plus(side), cast.minus(side), cast.offset(0, -1, 0)].every(solid)) continue;
          options.push({ m: { stand, notch, cast, back }, d: stand.distanceTo(me) });
        }
      }
    }
  }
  return options.sort((a, b) => a.d - b.d)[0]?.m;
}

/** Lava source blocks with open air above, nearest first (the bucket can reach them from the side). */
function lavaSources(ctx: SkillContext, range = 40): Vec3[] {
  const { bot, mcData } = ctx;
  const id = mcData.blocksByName.lava!.id;
  const me = bot.entity.position;
  // The open-air test runs inside the search, so that a lake's sunken sources, which fill the first 80
  // places found, do not hide the ones on its surface (a bot at y -54 over a lava lake found "none
  // with air above it" turn after turn).
  return bot
    .findBlocks({
      matching: (b: Block) => b.type === id && Number(b.getProperties().level ?? b.metadata) === 0,
      useExtraInfo: (b: Block) => AIRS.has(nameAt(bot, b.position.offset(0, 1, 0))),
      maxDistance: range,
      count: 80,
    })
    .sort((a, b) => a.distanceTo(me) - b.distanceTo(me));
}

/**
 * Where to stand to fill a bucket from the lava source at `p`: somewhere dry within the bucket's reach
 * with a clear line from the eye to the lava's surface (from inside a tunnel the bucket would hit the
 * tunnel wall; in the middle of a lake there is no shore at all), nearest to the bot. Failing that, a
 * spot to cut out of the rock beside it (`dig`), as a player cuts a ledge into a cave wall over a lava
 * lake: a bot at y -54 saw 32 sources in a lake that ran up to the cave walls, with no dry floor
 * beside any of them, and gave up.
 */
export function lavaStandFor(bot: Bot, p: Vec3): { stand: Vec3; dig: boolean } | undefined {
  const me = bot.entity.position;
  // Rock that can be cut away without letting lava or water in (not obsidian and the like).
  const cuttable = (q: Vec3) => {
    const b = bot.blockAt(q);
    return passable(b) || (standable(b) && (b!.hardness ?? 0) >= 0 && (b!.hardness ?? 0) < 10 && digSafety(bot, q).ok);
  };
  const clear = (from: Vec3, to: Vec3, target: Vec3, cut: Vec3[]) => {
    const steps = Math.ceil(from.distanceTo(to) / 0.2);
    for (let i = 1; i < steps; i++) {
      const at = from.plus(to.minus(from).scaled(i / steps)).floored();
      if (at.equals(target)) return true;
      if (cut.some((c) => c.equals(at))) continue;
      const b = bot.blockAt(at);
      if (!passable(b) && b?.name !== 'lava') return false;
    }
    return true;
  };
  for (const dig of [false, true]) {
    let best: Vec3 | undefined;
    let bestCost = Infinity;
    for (let dx = -3; dx <= 3; dx++) {
      for (let dz = -3; dz <= 3; dz++) {
        // From the shore (one up) or a ledge over the lake (up to three up), within the bucket's reach.
        for (const dy of [1, 2, 3]) {
          if (!dx && !dz) continue;
          const q = p.offset(dx, dy, dz);
          const head = q.offset(0, 1, 0);
          if (!standable(bot.blockAt(q.offset(0, -1, 0)))) continue;
          const open = passable(bot.blockAt(q)) && passable(bot.blockAt(head));
          if (!open && !(dig && cuttable(q) && cuttable(head))) continue;
          const eye = q.offset(0.5, 1.62, 0.5);
          const aim = p.offset(0.5, 0.9, 0.5);
          // Clear from anywhere the bot may stand in the cell, not just its middle: from a cell
          // diagonal to the lava the middle's line runs exactly through the corner between the two
          // blocks beside it, where the sampled points never fall into either, while the bucket's
          // own line, from a bot a little off the middle, hits one. Recording 41's bot was left with
          // an empty bucket from three diagonal cells in a row, a solid block on both sides of each,
          // and filled it at the first source it stood straight beside.
          const eyes = [eye, ...[[-0.25, -0.25], [-0.25, 0.25], [0.25, -0.25], [0.25, 0.25]].map(([x, z]) => eye.offset(x!, 0, z!))];
          if (eye.distanceTo(aim) > 4.2 || !eyes.every((e) => clear(e, aim, p, dig ? [q, head] : []))) continue;
          const cuts = [q, head].filter((c) => !passable(bot.blockAt(c))).length;
          const cost = q.distanceTo(me) + Math.hypot(dx, dz) + 3 * cuts;
          if (cost < bestCost) {
            bestCost = cost;
            best = q;
          }
        }
      }
    }
    if (best) return { stand: best, dig };
  }
  return undefined;
}

/** Lava sources a bucket could not be filled from, standing next to them: not worth another try. */
const lavaFailed = new WeakMap<Bot, Set<string>>();

/** Fill an empty bucket from the nearest lava source the bot can stand next to. */
/** Fill an empty bucket with lava from a source within `range` blocks, digging to it if far down. */
export async function fetchLava(ctx: SkillContext, range = 64): Promise<string> {
  const { bot } = ctx;
  const errors: string[] = [];
  let bad = lavaFailed.get(bot);
  if (!bad) lavaFailed.set(bot, (bad = new Set()));
  // Not lava on a warden's ground (the deep dark), whatever the gear.
  const keepOff = zonesToAvoid(bot).filter((z) => z.always);
  const sources = lavaSources(ctx, range).filter((q) => !bad!.has(q.toString()) && !keepOff.some((z) => z.pos.distanceTo(q) <= z.radius));
  const reachable = sources.map((p) => ({ p, stand: lavaStandFor(bot, p)?.stand })).filter((c) => c.stand);
  if (!reachable.length && sources.length) {
    throw new SkillError(`No lava to fill the bucket with (${sources.length} lava source${sources.length === 1 ? '' : 's'} in sight, none with a dry spot within reach)`);
  }
  // Lava far down through the rock is dug to, as a player does, not walked to: the pathfinder's search
  // for a way there does not finish in time. Run 19 lost 17 minutes to that, and the obsidian check at
  // its spot showed why: lava 26 blocks down, "700 plans, the last partial, standing" in 35 s.
  const dugFor = new Map<string, number>(); // source -> how far off the bot was before digging to it
  const onTheWay = (p: Vec3) => `dug towards the lava at ${fmt(p)}, ${Math.round(bot.entity.position.distanceTo(p))} blocks off now (call again to go on)`;
  const digTo = async (p: Vec3, stand: Vec3): Promise<string | undefined> => {
    dugFor.set(p.toString(), bot.entity.position.distanceTo(p));
    const there = await digTowards(ctx, stand, Math.min(45_000, timeLeft(ctx) - 12_000), 64).catch((e: Error) => {
      checkAbort(ctx);
      log.debug(`fetchLava: digging towards ${fmt(stand)} failed: ${e.message}`);
      return false;
    });
    log.debug(`fetchLava: dug towards ${fmt(stand)} for the lava at ${fmt(p)}: ${there ? 'there' : 'not there yet'}`);
    return timeLeft(ctx) >= 12_000 ? undefined : onTheWay(p);
  };
  for (const { p, stand } of reachable.slice(0, 6) as Array<{ p: Vec3; stand: Vec3 }>) {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (timeLeft(ctx) < 8000) break;
      if ((attempt > 0 || bot.entity.position.y - stand.y > 4) && !dugFor.has(p.toString()) && timeLeft(ctx) > 20_000) {
        const far = await digTo(p, stand);
        if (far) return far;
      }
      try {
        await gotoGoal(ctx, new goals.GoalBlock(stand.x, stand.y, stand.z), Math.max(15_000, Math.min(30_000, timeLeft(ctx) - 25_000)));
        // In the middle of the cell, where the line to the lava was found clear (see lavaStandFor).
        await centre(ctx);
        await useLookingAt(ctx, 'bucket', p.offset(0.5, 0.9, 0.5));
        if (await waitFor(ctx, () => countItem(bot, 'lava_bucket') > 0, 800)) return `filled a bucket with lava at ${fmt(p)}`;
        // Aimed just over the surface (a source is 0.89 high), the line can pass over it, or reach its
        // surface only past the bucket's reach: once more, into the middle of the block. In recording
        // 32 three sources in a row left the bucket empty, next to the one just taken.
        await useLookingAt(ctx, 'bucket', p.offset(0.5, 0.5, 0.5));
        if (await waitFor(ctx, () => countItem(bot, 'lava_bucket') > 0, 800)) return `filled a bucket with lava at ${fmt(p)}`;
        log.debug(`fetchLava: bucket empty at ${fmt(p)} (${nameAt(bot, p)} level ${bot.blockAt(p)?.getProperties().level}) from ${fmt(bot.entity.position)}`);
        errors.push(`${fmt(p)}: the bucket stayed empty`);
        bad.add(p.toString());
      } catch (err) {
        checkAbort(ctx);
        const msg = (err as Error).message;
        // A search that ran out of time is the pathfinder's own error, not a SkillError ("Took to long
        // to decide path to goal!"): recording 85's bot, at y -54 with lava 20 to 40 blocks off across
        // the deepslate, had every walk end so, gave up on the lava each call, and tunnelled on.
        const walkFailed = (err instanceof SkillError && /took longer than|^Stuck|Found no way|No time left/.test(msg)) || (err as Error).name === 'Timeout' || /took to+ long to decide/i.test(msg);
        // A walk through rock that ran out of time or found no way: dig the rest of the way, once.
        if (attempt === 0 && !dugFor.has(p.toString()) && walkFailed && stand.distanceTo(bot.entity.position) <= 40 && timeLeft(ctx) > 20_000) continue;
        // Dug a good way towards it and the last of the walk did not take: that is progress, to go on
        // with next time, not a reason to look for lava elsewhere (a bot tunnelled 31 blocks off).
        const before = dugFor.get(p.toString());
        if (walkFailed && before !== undefined && bot.entity.position.distanceTo(p) < before - 2) return onTheWay(p);
        if (bot.entity.position.distanceTo(p) < 6) bad.add(p.toString());
        errors.push(`${fmt(p)}: ${msg}`);
      }
      break;
    }
  }
  throw new SkillError(`No lava to fill the bucket with (${errors.slice(0, 3).join('; ') || `no lava source within ${range} blocks with air above it`})`);
}

/**
 * makeObsidian(n = 10): cast obsidian in a mould, the way players do it with two buckets: dig a
 * one-block cup into a wall, pour lava into it, pour water on top (the lava turns to obsidian), take
 * the water back, mine the obsidian (diamond pickaxe), and again. Needs a diamond pickaxe, a water
 * bucket and a second, empty bucket, and lava within 40 blocks.
 */
export async function makeObsidian(ctx: SkillContext, n = 10): Promise<string> {
  const { bot } = ctx;
  const want = Math.max(1, Math.floor(Number(n) || 10));
  const have = () => countItem(bot, 'obsidian');
  const start = have();
  if (have() >= want) return `Have ${have()} obsidian`;
  if (bestPickaxe(bot) < PICK_TIER.indexOf('diamond_pickaxe')) throw new SkillError('Obsidian can only be mined with a diamond pickaxe');
  const buckets = () => countItem(bot, 'bucket') + countItem(bot, 'water_bucket') + countItem(bot, 'lava_bucket');
  if (buckets() < 2) throw new SkillError(`Casting obsidian needs two buckets, one of them full of water (have ${buckets()}); craft another bucket from 3 iron ingots`);
  if (countItem(bot, 'water_bucket') < 1) throw new SkillError('No water bucket: fill one first (fillBucket("water"))');
  const notes: string[] = [];
  let mould: Mould | undefined;
  while (have() < want) {
    checkAbort(ctx);
    if (timeLeft(ctx) < 20_000) {
      notes.push('stopped to stay within the time limit');
      break;
    }
    if (countItem(bot, 'lava_bucket') < 1) {
      notes.push(await fetchLava(ctx));
      // Still digging its way to the lava: that is progress, to go on with next time.
      if (countItem(bot, 'lava_bucket') < 1) break;
      // A cast takes some 20 s (the obsidian alone is 9.4 s to mine): with the lava fetched late, keep
      // it for the next call. Recording 40 began one with less left and ran over the 60 s limit.
      if (timeLeft(ctx) < 20_000) {
        notes.push('lava in the bucket for the next cast; stopped to stay within the time limit');
        break;
      }
    }
    // The mould: near where the lava was, dug out the first time.
    if (!mould || bot.entity.position.distanceTo(mould.stand) > 12) {
      mould = findMould(bot);
      if (!mould) throw new SkillError('No wall nearby to dig a mould into (need solid rock with no lava or water next to it); move to a tunnel or cave wall');
    }
    const m = mould;
    await gotoGoal(ctx, new goals.GoalBlock(m.stand.x, m.stand.y, m.stand.z), 15_000);
    await digAt(ctx, m.notch.offset(0, 1, 0));
    await digAt(ctx, m.notch);
    await digAt(ctx, m.cast);
    // Lava into the cup, poured standing still in the middle of the stand, along a line checked to
    // end in the cup. Recording 50's bot dropped a block into its stand and poured on arriving, still
    // in the air: the look was worked out from the eye up there and the server followed it from the
    // eye on the ground, lower down, where it met the stand's own floor. The lava went in at the
    // bot's feet (health 20 to 9).
    await centre(ctx);
    await settle(ctx);
    const eye = bot.entity.position.offset(0, 1.62, 0);
    const opaque = (q: Vec3) => {
      const name = nameAt(bot, q);
      return !AIRS.has(name) && !FLUIDS.has(name);
    };
    const aim = pourAim(opaque, eye, m.cast);
    if (!aim) throw new SkillError(`No line from ${fmt(bot.entity.position)} that pours the lava into the mould at ${fmt(m.cast)} and nowhere else; kept the lava`);
    await useLookingAt(ctx, 'lava_bucket', aim, eye);
    if (!(await waitFor(ctx, () => nameAt(bot, m.cast) === 'lava', 1000))) {
      throw new SkillError(`Pouring the lava into the mould at ${fmt(m.cast)} did not work (${nameAt(bot, m.cast)} there now)`);
    }
    // Water against the back wall of the notch: it lands on the lava, which sets to obsidian.
    await settle(ctx);
    await useLookingAt(ctx, 'water_bucket', m.back.offset(0.5, 0.5, 0.5).minus(m.back.minus(m.notch).scaled(0.5)));
    const set = await waitFor(ctx, () => nameAt(bot, m.cast) === 'obsidian', 2000);
    // Take the water back from the notch (a source block there; flowing water elsewhere drains).
    await scoopWater(ctx, m);
    if (!set) throw new SkillError(`The lava in the mould at ${fmt(m.cast)} did not set to obsidian (${nameAt(bot, m.cast)})`);
    await waitFor(ctx, () => !FLUIDS.has(nameAt(bot, m.notch)), 2000);
    const before = have();
    const room = await makeRoom(ctx, 'obsidian');
    if (room.length) notes.push(`made room: dropped ${room.join(', ')}`);
    // Water still on it (the bucket would not take it back): dig it all the same. The water runs
    // into the cup and out towards the bot, and that is all. Recording 61 left two casts in the
    // ground so ("water next to"), each with its water bucket, and spent 7 minutes on the next.
    const wet = waterBy(bot, m.cast) && digSafety(bot, m.cast, { water: true }).ok;
    if (wet) log.debug(`makeObsidian: water still by the cast at ${fmt(m.cast)} (${nameAt(bot, m.notch)} in the notch): digging it wet`);
    await digAt(ctx, m.cast, { water: wet });
    // The block drops into the cup: step down into it to pick it up, then back out.
    await waitFor(ctx, () => have() > before, 500);
    if (have() <= before) {
      await gotoGoal(ctx, new goals.GoalBlock(m.cast.x, m.cast.y, m.cast.z), 6000).catch(() => {});
      await waitFor(ctx, () => have() > before, 1000);
      await gotoGoal(ctx, new goals.GoalBlock(m.stand.x, m.stand.y, m.stand.z), 6000).catch(() => {});
    }
    if (wet) {
      // One more go at the water, from the stand; if it stays, the next cast goes in a dry mould.
      if (!(await scoopWater(ctx, m))) mould = undefined;
    }
  }
  const made = have() - start;
  return `Cast ${made} obsidian (have ${have()}/${want})${notes.length ? `; ${notes.join('; ')}` : ''}`;
}

// --- nether portal --------------------------------------------------------------------------------

interface PortalPlan {
  frame: Vec3[];
  corners: Vec3[];
  inside: Vec3[];
  stand: Vec3;
  /** A bottom frame block: flint and steel on its top face lights the portal. */
  light: Vec3;
}

/** The portal's blocks for a frame standing two blocks in front of `stand`, across direction d. */
function portalPlan(stand: Vec3, d: Vec3): PortalPlan {
  const across = new Vec3(d.z, 0, -d.x);
  const base = stand.plus(d.scaled(2)).offset(0, -1, 0);
  const at = (i: number, j: number) => base.plus(across.scaled(i - 1)).offset(0, j, 0);
  const frame = [at(1, 0), at(2, 0), at(0, 1), at(0, 2), at(0, 3), at(3, 1), at(3, 2), at(3, 3), at(1, 4), at(2, 4)];
  const corners = [at(0, 0), at(3, 0), at(0, 4), at(3, 4)];
  const inside: Vec3[] = [];
  for (const i of [1, 2]) for (const j of [1, 2, 3]) inside.push(at(i, j));
  return { frame, corners, inside, stand, light: at(1, 0) };
}

/** Can this plan be built here: nothing in the way that cannot be dug, no lava or water about, ground under the bottom? */
function portalSiteOk(bot: Bot, plan: PortalPlan, d: Vec3): string | undefined {
  const cells = [...plan.frame, ...plan.corners, ...plan.inside, plan.stand.plus(d), plan.stand.plus(d).offset(0, 1, 0)];
  for (const c of cells) {
    const b = bot.blockAt(c);
    if (!b) return `${fmt(c)} not loaded`;
    if (b.name === 'obsidian' && plan.frame.some((f) => f.equals(c))) continue;
    if (passable(b)) continue;
    const s = digSafety(bot, c);
    if (!s.ok) return s.why;
  }
  for (const c of [plan.frame[0]!, plan.frame[1]!]) {
    if (!standable(bot.blockAt(c.offset(0, -1, 0)))) return `nothing solid under the bottom of the frame at ${fmt(c)}`;
  }
  return undefined;
}

/**
 * buildNetherPortal(): build a nether portal frame (10 obsidian, corners of any block) two blocks in
 * front of the bot, clearing the space first, and light it with a flint and steel.
 */
export async function buildNetherPortal(ctx: SkillContext): Promise<string> {
  const { bot, mcData } = ctx;
  const portalId = mcData.blocksByName.nether_portal!.id;
  const lit = bot.findBlock({ matching: portalId, maxDistance: 16 });
  if (lit) return `A lit nether portal is already at ${fmt(lit.position)}`;
  // A frame already up and out (built and then not lit, or a ghast's blast): light it, rather than ask
  // for 10 obsidian more. Recording 61's bot built its frame, missed the flint and steel to light it,
  // and failed 390 turns running on "A portal frame needs 10 obsidian (have 0)" 2 blocks from it.
  if (deadPortalFrame(bot, mcData.blocksByName.obsidian!.id, bot.entity.position.floored(), 12, Math.min(2, countItem(bot, 'obsidian')))) return relightPortal(ctx);
  if (countItem(bot, 'obsidian') < 10) throw new SkillError(`A portal frame needs 10 obsidian (have ${countItem(bot, 'obsidian')})`);
  if (countItem(bot, 'flint_and_steel') < 1) throw new SkillError('No flint and steel to light the portal (makeFlintAndSteel())');
  const filler = () => bot.inventory.items().find((i) => /^(cobblestone|cobbled_deepslate|dirt|netherrack|stone|deepslate)$/.test(i.name));
  if (!filler() ) throw new SkillError('Need 2 throwaway blocks (cobblestone or dirt) for the top corners of the frame');
  // Pick a way to face where the whole frame fits, starting with the way the bot faces.
  const stand = bot.entity.position.floored();
  const first = COMPASS_ORDER.indexOf(facing(bot));
  let plan: PortalPlan | undefined;
  let d: Vec3 | undefined;
  const why: string[] = [];
  for (let k = 0; k < 4; k++) {
    const name = COMPASS_ORDER[(first + k) % 4]!;
    const dir = COMPASS[name]!;
    const p = portalPlan(stand, dir);
    const bad = portalSiteOk(bot, p, dir);
    if (!bad) {
      plan = p;
      d = dir;
      break;
    }
    why.push(`${name}: ${bad}`);
  }
  if (!plan || !d) throw new SkillError(`No room for a portal here (${why.join('; ')}). Move to open, flat ground or a wide tunnel.`);
  // Clear the way to the frame and the inside, then build the frame bottom to top.
  for (const c of [plan.stand.plus(d), plan.stand.plus(d).offset(0, 1, 0), ...plan.inside]) await digAt(ctx, c);
  const order = [plan.frame[0]!, plan.frame[1]!, plan.corners[0]!, plan.corners[1]!, plan.frame[2]!, plan.frame[5]!, plan.frame[3]!, plan.frame[6]!, plan.frame[4]!, plan.frame[7]!, plan.corners[2]!, plan.corners[3]!, plan.frame[8]!, plan.frame[9]!];
  const frameSet = new Set(plan.frame.map((f) => f.toString()));
  for (const c of order) {
    checkAbort(ctx);
    if (timeLeft(ctx) < 6000) return `Portal frame partly built at ${fmt(plan.light)}; call again to finish`;
    const isFrame = frameSet.has(c.toString());
    const b = bot.blockAt(c);
    if (isFrame && b?.name === 'obsidian') continue;
    if (!isFrame && standable(b)) continue; // a corner that is already solid will do
    if (!passable(b)) await digAt(ctx, c);
    const item = isFrame ? 'obsidian' : filler()?.name;
    if (!item) throw new SkillError('Ran out of throwaway blocks for the frame corners');
    await gotoGoal(ctx, new goals.GoalBlock(plan.stand.x, plan.stand.y, plan.stand.z), 8000).catch(() => {});
    await placeAt(ctx, item, c);
  }
  // Gravel or sand that fell in from over the inside once it was dug out (the top of the frame shuts
  // the way in after it): dug out again. Recording 82's frame, 55 blocks down in gravel, had two
  // gravel blocks on its bottom and did not light.
  await clearFallenInside(ctx, plan.inside);
  // Light it from inside the frame's bottom.
  await gotoGoal(ctx, new goals.GoalBlock(plan.stand.x, plan.stand.y, plan.stand.z), 8000).catch(() => {});
  const fs = await carried(ctx, 'flint_and_steel');
  if (!fs) throw new SkillError(`Built the frame at ${fmt(plan.light)}, but found no flint and steel to light it (relightPortal() lights it once there is one)`);
  await abortable(ctx, bot.equip(fs, 'hand'));
  const bottom = bot.blockAt(plan.light)!;
  await abortableWithin(ctx, bot.activateBlock(bottom, new Vec3(0, 1, 0) as never), 5000, 'lighting the portal');
  const ok = await waitFor(ctx, () => Boolean(bot.findBlock({ matching: portalId, maxDistance: 8 })), 2000);
  if (!ok) throw new SkillError(`Built the frame at ${fmt(plan.light)} but it did not light (is every frame block obsidian, and the inside empty?)`);
  return `Built and lit a nether portal at ${fmt(plan.inside[0]!)}`;
}

/** Blocks that fall: dug out of a portal's inside after they have fallen in from over it. */
const FALLEN = new Set(['gravel', 'sand', 'red_sand', 'suspicious_gravel', 'suspicious_sand']);

/** Dig out of a portal's inside what has fallen in: a falling block still on its way first lands. */
async function clearFallenInside(ctx: SkillContext, inside: Vec3[]): Promise<void> {
  const { bot } = ctx;
  const falling = () => Object.values(bot.entities).some((e) => e.name === 'falling_block' && inside.some((c) => Math.floor(e.position.x) === c.x && Math.floor(e.position.z) === c.z && e.position.distanceTo(c) < 8));
  if (falling()) await waitFor(ctx, () => !falling(), 3000);
  // The bottom first: digging one lets the ones over it fall to the bottom.
  for (let round = 0; round < 6; round++) {
    const c = [...inside].sort((a, b) => a.y - b.y).find((v) => FALLEN.has(bot.blockAt(v)?.name ?? ''));
    if (!c) return;
    checkAbort(ctx);
    await digAt(ctx, c);
    await waitFor(ctx, () => !falling(), 2000);
  }
}

/** A nether portal frame with nothing lit inside: its 10 frame cells, the 6 inside, and which frame cells lack obsidian. */
export interface DeadFrame {
  frame: Vec3[];
  inside: Vec3[];
  missing: Vec3[];
  /** Inside cells with gravel or sand fallen in, to dig out before it can be lit. */
  fallen: Vec3[];
  /** A bottom frame block with obsidian, to light from (its top face is inside the frame). */
  light: Vec3;
}

const FRAME_FILL = new Set(['air', 'cave_air', 'void_air', 'fire', 'soul_fire', 'nether_portal']);

/**
 * The frame of a 2-wide, 3-high nether portal within `radius` of `near` that is out (a ghast's
 * blast puts the portal blocks out; a dug frame block too), with at most `maxMissing` frame cells
 * short of obsidian and nothing in the way inside but gravel or sand fallen in. The fullest frame first, then the nearest. The
 * portals a player builds, and those the game makes on the far side, are this size.
 */
export function deadPortalFrame(bot: Pick<Bot, 'blockAt' | 'findBlocks'>, obsidianId: number, near: Vec3, radius = 12, maxMissing = 2): DeadFrame | undefined {
  const up = new Vec3(0, 1, 0);
  const seen = new Set<string>();
  let best: (DeadFrame & { score: number; dist: number }) | undefined;
  const blocks = bot.findBlocks({ matching: obsidianId, maxDistance: radius, count: 400, point: near });
  for (const o of blocks) {
    for (const a of [new Vec3(1, 0, 0), new Vec3(0, 0, 1)]) {
      // o as each of the 10 frame cells in turn: the inside's bottom-left cell it gives.
      const roles = [
        o.plus(up),
        o.plus(up).minus(a),
        o.minus(up.scaled(3)),
        o.minus(up.scaled(3)).minus(a),
        ...[0, 1, 2].map((j) => o.plus(a).minus(up.scaled(j))),
        ...[0, 1, 2].map((j) => o.minus(a.scaled(2)).minus(up.scaled(j))),
      ];
      for (const i0 of roles) {
        const key = `${i0.x},${i0.y},${i0.z},${a.x}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const inside = [0, 1].flatMap((i) => [0, 1, 2].map((j) => i0.plus(a.scaled(i)).plus(up.scaled(j))));
        const insideNames = inside.map((c) => bot.blockAt(c)?.name ?? 'unloaded');
        if (!insideNames.every((n) => FRAME_FILL.has(n) || FALLEN.has(n))) continue;
        // Not all of it: a block of gravel in a ring of obsidian is no frame.
        if (insideNames.filter((n) => FALLEN.has(n)).length > 3) continue;
        const frame = [
          i0.minus(up),
          i0.minus(up).plus(a),
          i0.plus(up.scaled(3)),
          i0.plus(up.scaled(3)).plus(a),
          ...[0, 1, 2].map((j) => i0.minus(a).plus(up.scaled(j))),
          ...[0, 1, 2].map((j) => i0.plus(a.scaled(2)).plus(up.scaled(j))),
        ];
        const names = frame.map((c) => bot.blockAt(c)?.name ?? 'unloaded');
        if (names.includes('unloaded')) continue;
        const missing = frame.filter((_, k) => names[k] !== 'obsidian');
        if (missing.length > maxMissing) continue;
        // Lit already: not dead.
        if (inside.some((c) => bot.blockAt(c)?.name === 'nether_portal')) continue;
        const light = frame.slice(0, 2).find((_, k) => names[k] === 'obsidian') ?? frame[0]!;
        const score = 10 - missing.length;
        const dist = i0.distanceTo(near);
        const fallen = inside.filter((_, k) => FALLEN.has(insideNames[k]!));
        if (!best || score > best.score || (score === best.score && dist < best.dist)) best = { frame, inside, missing, fallen, light, score, dist };
      }
    }
  }
  if (!best) return undefined;
  const { score: _s, dist: _d, ...frame } = best;
  return frame;
}

/**
 * relightPortal(): light again a nether portal near the bot that has gone out, as a player does
 * with the flint and steel carried for it: a ghast's fireball puts the portal out, and a frame
 * block dug out takes it down. Up to 2 frame blocks short are put back from the obsidian carried.
 */
export async function relightPortal(ctx: SkillContext, near?: Vec3): Promise<string> {
  const { bot, mcData } = ctx;
  const portalId = mcData.blocksByName.nether_portal!.id;
  const lit = bot.findBlock({ matching: portalId, maxDistance: 16 });
  if (lit) return `A lit nether portal is already at ${fmt(lit.position)}`;
  const frame = deadPortalFrame(bot, mcData.blocksByName.obsidian!.id, (near ?? bot.entity.position).floored(), 12, Math.min(2, countItem(bot, 'obsidian')));
  if (!frame) {
    const short = deadPortalFrame(bot, mcData.blocksByName.obsidian!.id, (near ?? bot.entity.position).floored(), 12, 2);
    throw new SkillError(short ? `The portal frame at ${fmt(short.inside[0]!)} is ${short.missing.length} obsidian short (have ${countItem(bot, 'obsidian')})` : 'No portal frame near here to light again');
  }
  if (countItem(bot, 'flint_and_steel') < 1) throw new SkillError(`No flint and steel to light the portal frame at ${fmt(frame.inside[0]!)} again (makeFlintAndSteel())`);
  for (const c of frame.missing) {
    checkAbort(ctx);
    if (!passable(bot.blockAt(c))) await digAt(ctx, c);
    await placeAt(ctx, 'obsidian', c);
  }
  if (frame.fallen.length) await clearFallenInside(ctx, frame.inside);
  const fs = await carried(ctx, 'flint_and_steel');
  if (!fs) throw new SkillError(`No flint and steel found to light the portal frame at ${fmt(frame.inside[0]!)} (makeFlintAndSteel())`);
  const bottom = bot.blockAt(frame.light)!;
  if (bot.entity.position.offset(0, 1.62, 0).distanceTo(frame.light.offset(0.5, 1, 0.5)) > 4) {
    await gotoGoal(ctx, new goals.GoalNear(frame.inside[0]!.x, frame.inside[0]!.y, frame.inside[0]!.z, 3), 10_000).catch(() => {});
  }
  await abortable(ctx, bot.equip(fs, 'hand'));
  await abortableWithin(ctx, bot.activateBlock(bottom, new Vec3(0, 1, 0) as never), 5000, 'lighting the portal');
  const ok = await waitFor(ctx, () => Boolean(bot.findBlock({ matching: portalId, maxDistance: 8 })), 2000);
  if (!ok) throw new SkillError(`Lit the frame at ${fmt(frame.inside[0]!)} but no portal came (is every frame block obsidian, and the inside empty?)`);
  const fixed = [frame.missing.length ? `put back ${frame.missing.length} obsidian` : '', frame.fallen.length ? `dug out ${frame.fallen.length} gravel or sand fallen in` : ''].filter(Boolean);
  return `Lit the nether portal at ${fmt(frame.inside[0]!)} again${fixed.length ? ` (${fixed.join(', ')})` : ''}`;
}

/**
 * enterPortal(): walk into the nearest nether or End portal and wait to be taken through. A nether
 * portal near the bot that has gone out is lit again first (relightPortal).
 */
export async function enterPortal(ctx: SkillContext): Promise<string> {
  const { bot, mcData } = ctx;
  const ids = [mcData.blocksByName.nether_portal!.id, mcData.blocksByName.end_portal!.id];
  const from = String(bot.game.dimension);
  let portal = bot.findBlock({ matching: ids, maxDistance: 32 });
  // Gone out (a blast, a dug frame block): lit again, if its frame is here. Recording 47, back at its
  // Nether portal for food with the frame one block short, walked there and stood, turn after turn.
  if (!portal && !String(bot.game.dimension).includes('end') && deadPortalFrame(bot, mcData.blocksByName.obsidian!.id, bot.entity.position.floored(), 12, 2)) {
    const lit = await relightPortal(ctx);
    ctx.log(lit);
    portal = bot.findBlock({ matching: ids, maxDistance: 32 });
  }
  if (!portal) throw new SkillError('No portal within 32 blocks');
  const p = portal.position;
  // Taken off again however the call ends: a call that failed left both on, and recording 46's bot,
  // 18 failed calls at its portal, had Node warning of a leak at 11.
  let check = () => {};
  const changed = new Promise<void>((resolve) => {
    check = () => {
      if (String(bot.game.dimension) !== from) resolve();
    };
    bot.on('spawn', check);
    bot.on('respawn', check);
  });
  try {
    return await throughPortal(ctx, portal, from, changed);
  } finally {
    bot.removeListener('spawn', check);
    bot.removeListener('respawn', check);
  }
}

async function throughPortal(ctx: SkillContext, portal: Block, from: string, changed: Promise<void>): Promise<string> {
  const { bot, mcData } = ctx;
  const ids = [mcData.blocksByName.nether_portal!.id, mcData.blocksByName.end_portal!.id];
  const p = portal.position;
  if (portal.name === 'end_portal') {
    // It lies over the room's lava pit, where the pathfinder won't step: stand on a frame beside it
    // and walk forward off the frame into it, as a player jumps in.
    const frameId = mcData.blocksByName.end_portal_frame!.id;
    const frame = bot.findBlocks({ matching: frameId, maxDistance: 32, count: 12 }).sort((a, b) => a.distanceTo(p) - b.distanceTo(p))[0];
    if (!frame) throw new SkillError('No End portal frame to step in from');
    await gotoGoal(ctx, new goals.GoalBlock(frame.x, frame.y + 1, frame.z), 20_000);
    const centre = bot.findBlocks({ matching: portal.type, maxDistance: 6, count: 9 }).reduce((acc, q) => acc.plus(q), new Vec3(0, 0, 0));
    const n = bot.findBlocks({ matching: portal.type, maxDistance: 6, count: 9 }).length || 1;
    const target = centre.scaled(1 / n).offset(0.5, 0, 0.5);
    await abortable(ctx, bot.lookAt(new Vec3(target.x, bot.entity.position.y + 1.6, target.z), true));
    bot.setControlState('forward', true);
    try {
      await abortableWithin(ctx, changed, 6000, 'jumping into the End portal');
    } finally {
      bot.setControlState('forward', false);
    }
  } else {
    // The feet go in the portal's bottom row: a cell higher up is one no player can stand in (its head
    // would be in the frame, or it falls), and the pathfinder finds no way there. Recording 40, back
    // from a death, stood by the middle row of its portal (the nearest portal block) for three and a
    // half minutes, every try "Found no way there", then went off up to the surface.
    await leavePortal(ctx, ids[0]!, from);
    if (String(bot.game.dimension) !== from) return arrived(ctx);
    const me = bot.entity.position;
    const bottom = bot
      .findBlocks({ matching: ids[0]!, maxDistance: 32, count: 64 })
      .filter((q) => bot.blockAt(q.offset(0, -1, 0))?.type !== ids[0])
      .sort((a, b) => a.offset(0.5, 0, 0.5).distanceTo(me) - b.offset(0.5, 0, 0.5).distanceTo(me))[0];
    const q = bottom ?? p;
    // Under it with lava between (the rock under the Nether's lava sea): out from under first.
    if (q.y - me.y >= 4 && timeLeft(ctx) > 30_000) {
      const { lavaOverhead, outFromUnderLava } = await import('./nether.js');
      if (lavaOverhead(bot, q.y)) log.debug(`enterPortal: ${await outFromUnderLava(ctx, q).catch((e: Error) => (checkAbort(ctx), e.message))}`);
    }
    const plans = watchPlans(bot);
    try {
      await gotoGoal(ctx, new goals.GoalBlock(q.x, q.y, q.z), 12_000);
    } catch (err) {
      // The pathfinder counts the portal as reached only when standing in it; being whisked away first is fine.
      if (String(bot.game.dimension) !== from) return arrived(ctx);
      checkAbort(ctx);
      // Walk in another way, as a player does. Recording 46's bot came back to its portal deep down
      // and stood beside it, 20 s a call, "pathfinder: 6 plans, the last success with 4 moves;
      // standing", for 12 minutes. The same spot, copied into a test server with the same bag, let
      // a fresh bot in within 10 s, so why its pathfinder never set off is not known.
      log.debug(`enterPortal: the walk to ${fmt(q)} failed (${(err as Error).message}); at ${fmt(bot.entity.position)} on ground ${bot.entity.onGround}, in water ${Boolean((bot.entity as unknown as { isInWater?: boolean }).isInWater)}; ${plans.describe()}`);
      // Still off across a drop (the walk builds no bridge over one): over to it on a bridge of its own
      // first, as the tunnels go (see approach), out over lava too if nothing near shoots (see
      // tunnel). Recording 62's bot, back for food 24 blocks from its portal on the far side of a
      // 10-block drop, found no way there, and the step in below then walked it blind off the edge
      // and into lava, where it died.
      const me2 = bot.entity.position;
      // Well over it, close across: down in front of a doorway (see downToDoorway).
      if (me2.y - q.y >= 4 && Math.hypot(q.x + 0.5 - me2.x, q.z + 0.5 - me2.z) <= 4 && timeLeft(ctx) > 20_000) {
        log.debug(`enterPortal: ${await downToDoorway(ctx, q, ids[0]!).catch((e: Error) => (checkAbort(ctx), e.message))}`);
        if (String(bot.game.dimension) !== from) return arrived(ctx);
      }
      if (Math.hypot(q.x + 0.5 - me2.x, q.z + 0.5 - me2.z) > 4 && timeLeft(ctx) > 20_000) {
        const { approach } = await import('./nether.js');
        const got = await approach(ctx, q.offset(0, -1, 0), { stand: true, overLava: true }).catch((e: Error) => {
          checkAbort(ctx);
          log.debug(`enterPortal: over to the portal: ${e.message}`);
          return false;
        });
        if (String(bot.game.dimension) !== from) return arrived(ctx);
        log.debug(`enterPortal: over to the portal at ${fmt(q)}: ${got ? 'there' : 'not there'}, at ${fmt(bot.entity.position)}`);
      }
      await stepInto(ctx, q, ids[0]!, from);
    } finally {
      plans.stop();
    }
  }
  if (String(bot.game.dimension) === from) {
    await abortableWithin(ctx, changed, Math.min(15_000, timeLeft(ctx) - 2000), 'waiting in the portal');
  }
  return arrived(ctx);
}

/**
 * Down to a doorway of the portal whose bottom row `q` is in, from well over it and close across: over
 * to the column in front of the nearer doorway at its own level (bridging), then down that column to
 * the doorway (see buildDown), as a player comes down beside the portal and not onto its frame.
 * Recording 69's bot, back for food, built down toward its portal, ran out of time 17 blocks over it
 * and 1 across, and the walk from there found no way down; with the step in failed too, the trip home
 * was given up 17 blocks short. Built straight down from there, the column stops on top of the frame,
 * 4 over the doorway, where the walk found no way either and dug at the frame's corner.
 */
async function downToDoorway(ctx: SkillContext, q: Vec3, portalId: number): Promise<string> {
  const { bot } = ctx;
  const { netherLeg, buildDown } = await import('./nether.js');
  const isPortal = (c: Vec3) => bot.blockAt(c)?.type === portalId;
  const across = isPortal(q.offset(1, 0, 0)) || isPortal(q.offset(-1, 0, 0)) ? new Vec3(0, 0, 1) : new Vec3(1, 0, 0);
  const me = bot.entity.position;
  const door = [q.plus(across), q.minus(across)].sort((a, b) => Math.hypot(a.x + 0.5 - me.x, a.z + 0.5 - me.z) - Math.hypot(b.x + 0.5 - me.x, b.z + 0.5 - me.z))[0]!;
  const y = Math.floor(me.y);
  for (const [axis, pos, neg] of [['x', 'east', 'west'], ['z', 'south', 'north']] as const) {
    const left = door[axis] + 0.5 - bot.entity.position[axis];
    if (Math.abs(left) >= 0.8) await netherLeg(ctx, left > 0 ? pos : neg, Math.round(Math.abs(left)), y).catch(() => 0);
  }
  const at = bot.entity.position;
  if (Math.hypot(door.x + 0.5 - at.x, door.z + 0.5 - at.z) > 0.8) return `could not get over the doorway ${fmt(door)} (at ${fmt(at)})`;
  const down = await buildDown(ctx, door.y, Math.min(60_000, timeLeft(ctx) - 15_000));
  return `built down ${down} blocks to the doorway ${fmt(door)}, now at ${fmt(bot.entity.position)}`;
}

async function arrived(ctx: SkillContext): Promise<string> {
  const { bot } = ctx;
  await sleepCtx(ctx, 3000); // chunks of the new dimension arrive
  const at = bot.entity.position.floored();
  return `Went through the portal: now in ${String(bot.game.dimension).replace('minecraft:', '')} at ${fmt(at)}`;
}

/**
 * Out of the nether portal the bot stands in, for a second, before it walks back in. A player who
 * has come through a portal is not taken again while it stays in it: each tick inside starts the
 * game's half-second portal cooldown over, so it has to step out first. Recording 55's bot, back in
 * the Overworld through its portal for food, called for the Nether again from where it came out and
 * stood there three turns running ("waiting in the portal took longer than 15s"), then climbed away.
 */
async function leavePortal(ctx: SkillContext, portalId: number, from: string): Promise<void> {
  const { bot } = ctx;
  const isPortal = (c: Vec3) => bot.blockAt(c)?.type === portalId;
  const f = bot.entity.position.floored();
  const cell = isPortal(f) ? f : isPortal(f.offset(0, 1, 0)) ? f.offset(0, 1, 0) : null;
  if (!cell) return;
  const across = isPortal(cell.offset(1, 0, 0)) || isPortal(cell.offset(-1, 0, 0)) ? new Vec3(0, 0, 1) : new Vec3(1, 0, 0);
  const me = bot.entity.position;
  const outs = [f.plus(across), f.minus(across)].sort((a, b) => a.offset(0.5, 0, 0.5).distanceTo(me) - b.offset(0.5, 0, 0.5).distanceTo(me));
  const tried: string[] = [];
  for (const s of outs) {
    checkAbort(ctx);
    try {
      for (const c of [s.offset(0, 1, 0), s]) await digAt(ctx, c, { water: true });
      const until = Date.now() + 2500;
      const target = s.offset(0.5, 0, 0.5);
      try {
        while (Date.now() < until && String(bot.game.dimension) === from && isPortal(bot.entity.position.floored())) {
          checkAbort(ctx);
          await bot.lookAt(new Vec3(target.x, bot.entity.position.y + 1.6, target.z), true);
          bot.setControlState('forward', true);
          await sleepCtx(ctx, 100);
        }
      } finally {
        bot.setControlState('forward', false);
      }
      const at = bot.entity.position.floored();
      if (!isPortal(at) && !isPortal(at.offset(0, 1, 0))) {
        await sleepCtx(ctx, 1000);
        log.debug(`enterPortal: stepped out of the portal to ${fmt(at)} first`);
        return;
      }
      tried.push(`${fmt(s)}: still in it`);
    } catch (err) {
      checkAbort(ctx);
      tried.push(`${fmt(s)}: ${(err as Error).message}`);
    }
  }
  log.debug(`enterPortal: could not step out of the portal at ${fmt(cell)} (${tried.join('; ')})`);
}

/**
 * Into the nether portal's bottom row at q without the pathfinder: through a doorway beside it,
 * across the portal, opened up two high if it is not (water beside it may run in: it does no harm
 * here), then a step in, the jump key held where the floor is lower. The nearest doorway first.
 */
export async function stepInto(ctx: SkillContext, q: Vec3, portalId: number, from: string): Promise<void> {
  const { bot } = ctx;
  const isPortal = (c: Vec3) => bot.blockAt(c)?.type === portalId;
  const along = isPortal(q.offset(1, 0, 0)) || isPortal(q.offset(-1, 0, 0)) ? new Vec3(1, 0, 0) : new Vec3(0, 0, 1);
  const across = along.x ? new Vec3(0, 0, 1) : new Vec3(1, 0, 0);
  const bottoms = [q, q.plus(along), q.minus(along)].filter(isPortal);
  const me = bot.entity.position;
  const doors = bottoms
    .flatMap((b) => [b.plus(across), b.minus(across)].map((s) => ({ b, s })))
    .sort((u, v) => u.s.offset(0.5, 0, 0.5).distanceTo(me) - v.s.offset(0.5, 0, 0.5).distanceTo(me));
  const tried: string[] = [];
  for (const { b, s } of doors) {
    checkAbort(ctx);
    if (timeLeft(ctx) < 8000) break;
    try {
      // Near enough to dig first: recording 55's bot, up a staircase 12 blocks over its portal,
      // failed three turns with "out of reach" on every doorway.
      if (bot.entity.position.offset(0, 1.62, 0).distanceTo(s.offset(0.5, 1, 0.5)) > 4) {
        await gotoGoal(ctx, new goals.GoalNear(s.x, s.y, s.z, 2), 10_000).catch((e: Error) => log.debug(`enterPortal: near the doorway ${fmt(s)}: ${e.message}`));
        if (String(bot.game.dimension) !== from) return;
      }
      // Head height first: the bot may be standing on it, and drops into the doorway.
      for (const c of [s.offset(0, 1, 0), s]) await digAt(ctx, c, { water: true });
      // No floor in the doorway: a block put in first, as a player fills a gap before stepping across
      // it; with none to put in, the next doorway. Side run 12's bot, back for food, came to its portal
      // in the basalt deltas by a doorway open two blocks down to lava, walked at it blind and hung
      // crouched at the edge (see guardEdges) until its turn ran out; the stop then put it in the
      // middle of the hole (see holdEdge), and it burned to death two blocks from the portal.
      const floor = s.offset(0, -1, 0);
      if (!standable(bot.blockAt(floor))) {
        const filler = buildBlock(bot, true);
        if (!filler) {
          tried.push(`${fmt(s)}: no floor, and no block to put in`);
          continue;
        }
        log.debug(`enterPortal: no floor in the doorway ${fmt(s)}: ${await placeAt(ctx, filler.name, floor)}`);
        if (String(bot.game.dimension) !== from) return;
      }
      await gotoGoal(ctx, new goals.GoalBlock(s.x, s.y, s.z), 6000).catch((e: Error) => log.debug(`enterPortal: to the doorway ${fmt(s)}: ${e.message}`));
      if (String(bot.game.dimension) !== from) return;
      // The step in is blind (no pathfinder): only from the doorway or beside it. Recording 62's bot,
      // 23 blocks off with both walks failed, held the key down from there and walked off a 10-block
      // drop into lava.
      const at = bot.entity.position;
      if (Math.hypot(s.x + 0.5 - at.x, s.z + 0.5 - at.z) > 1.5 || at.y < s.y - 0.5 || at.y > s.y + 2) {
        tried.push(`${fmt(s)}: did not get to it (at ${fmt(at)})`);
        continue;
      }
      const target = b.offset(0.5, 0, 0.5);
      const until = Date.now() + 5000;
      try {
        while (Date.now() < until && String(bot.game.dimension) === from && !bot.entity.position.floored().equals(b)) {
          checkAbort(ctx);
          await bot.lookAt(new Vec3(target.x, bot.entity.position.y + 1.6, target.z), true);
          bot.setControlState('forward', true);
          bot.setControlState('jump', bot.entity.position.y < b.y - 0.1);
          await sleepCtx(ctx, 100);
        }
      } finally {
        bot.setControlState('forward', false);
        bot.setControlState('jump', false);
      }
      if (bot.entity.position.floored().equals(b) || String(bot.game.dimension) !== from) {
        log.debug(`enterPortal: in through the doorway at ${fmt(s)}`);
        return;
      }
      tried.push(`${fmt(s)}: did not get in (at ${fmt(bot.entity.position)})`);
    } catch (err) {
      checkAbort(ctx);
      tried.push(`${fmt(s)}: ${(err as Error).message}`);
    }
  }
  throw new SkillError(`Could not get into the portal at ${fmt(q)}: ${tried.join('; ') || 'no time left'}`);
}

export const PROGRESSION_SKILLS: SkillDef[] = [
  {
    name: 'digDown',
    signature: 'digDown(y = -50)',
    description:
      'Go down to level y: straight down where it is safe, in a staircase around lava, caves and water. Stops before the time limit; call again to continue.',
    keywords: ['dig', 'down', 'descend', 'deep', 'staircase', 'diamond', 'level'],
    source: 'base',
    run: digDown,
  },
  {
    name: 'climbUp',
    signature: 'climbUp(y = 64)',
    description:
      'Go back up to level y (or open sky) in a staircase: out of a mine to the surface, for wood, animals or the sky. Stops before the time limit; call again to continue.',
    keywords: ['climb', 'up', 'surface', 'ascend', 'staircase', 'out', 'mine'],
    source: 'base',
    run: climbUp,
  },
  {
    name: 'tunnel',
    signature: "tunnel(direction = 'ahead', length = 16)",
    description: 'Dig a 1x2 tunnel north/east/south/west (or on the way you face), lit with torches; stops at lava, water and drops.',
    keywords: ['tunnel', 'strip', 'mine', 'branch', 'dig'],
    source: 'base',
    run: (ctx, direction, length) => tunnel(ctx, direction, length),
  },
  {
    name: 'getDiamonds',
    signature: 'getDiamonds(n = 3)',
    description: 'Get n diamonds: dig down to diamond level, mine the nearest safe diamond ore, tunnel on when none is in sight. Needs an iron pickaxe.',
    keywords: ['diamond', 'ore', 'mine', 'deep'],
    source: 'base',
    run: getDiamonds,
  },
  {
    name: 'makeFlintAndSteel',
    signature: 'makeFlintAndSteel()',
    description: 'Craft a flint and steel: places and breaks gravel from the inventory (or mines gravel) until flint drops. Needs 1 iron ingot.',
    keywords: ['flint', 'steel', 'gravel', 'lighter', 'portal', 'fire'],
    source: 'base',
    run: makeFlintAndSteel,
  },
  {
    name: 'makeObsidian',
    signature: 'makeObsidian(n = 10)',
    description:
      'Cast n obsidian with two buckets: lava into a one-block mould dug in a wall, water on top, mine it with the diamond pickaxe. Needs a water bucket, an empty bucket and lava within 40 blocks.',
    keywords: ['obsidian', 'lava', 'water', 'bucket', 'portal', 'cast'],
    source: 'base',
    run: makeObsidian,
  },
  {
    name: 'buildNetherPortal',
    signature: 'buildNetherPortal()',
    description: 'Build a nether portal frame (10 obsidian + 2 throwaway blocks) two blocks in front of the bot, clearing the space, and light it.',
    keywords: ['portal', 'nether', 'obsidian', 'build', 'light'],
    source: 'base',
    run: buildNetherPortal,
  },
  {
    name: 'enterPortal',
    signature: 'enterPortal()',
    description: 'Walk into the nearest nether or End portal (32 blocks) and wait to be taken through. A nether portal near the bot that has gone out is lit again first (relightPortal).',
    keywords: ['portal', 'nether', 'end', 'enter', 'travel', 'dimension'],
    source: 'base',
    run: enterPortal,
  },
  {
    name: 'relightPortal',
    signature: 'relightPortal()',
    description: 'Light again a nether portal within 12 blocks that has gone out (a ghast blast, a dug frame block): puts back up to 2 missing frame obsidian from the bag, then uses the flint and steel.',
    keywords: ['portal', 'nether', 'light', 'relight', 'flint', 'obsidian'],
    source: 'base',
    run: (ctx) => relightPortal(ctx),
  },
];
