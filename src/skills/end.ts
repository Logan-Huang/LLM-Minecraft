// The End: shooting the end crystals off their pillars (they heal the dragon), then fighting the
// dragon when it comes down to perch on the fountain in the middle of the island.

import pathfinderPkg from 'mineflayer-pathfinder';
import type { Bot } from 'mineflayer';
import type { Entity } from 'prismarine-entity';
import { Vec3 } from 'vec3';
import { ARROW, lookSent, placeUnderFeet, SNOWBALL, solveArcs, type Arc, type Projectile } from '../bot/aim.js';
import { breathAt, breathOver, clearLine, cloudRadius, outOfCloud } from '../bot/breath.js';
import { aimPoint, CHARGING, clearOfHead, dragonParts, dragonPhase, gap, headDir, HOLDING, LANDING, SITTING, STRAFING, TAKEOFF, touched, type Box } from '../bot/dragon.js';
import { claim } from '../bot/claims.js';
import { allowDropDig, dropIfDug, fallCost } from '../bot/digGuard.js';
import { countItem } from '../bot/inventory.js';
import { log } from '../log/logger.js';
import { dimensionOf } from '../goals/curriculum.js';
import { bestFood, eat, equipBest } from './base.js';
import { abortable, checkAbort, gotoGoal, sleepCtx, timeLeft, withDrops } from './helpers.js';
import { fmt, standable, tunnel } from './progression.js';
import { SkillError, type SkillContext, type SkillDef } from './types.js';

const { goals } = pathfinderPkg;

function inEnd(ctx: SkillContext): void {
  const dim = dimensionOf(ctx.bot);
  if (dim !== 'the_end') throw new SkillError(`Only in the End (you are in the ${dim})`);
}

/** On the obsidian platform a player arrives on through an End portal (five by five at 100, 48, 0), or on a pillar of its own on it. */
export function onArrivalPlatform(bot: Bot): boolean {
  const p = bot.entity.position;
  if (Math.abs(p.x - 100.5) > 3 || Math.abs(p.z - 0.5) > 3 || p.y < 48.9 || p.y > 56) return false;
  return bot.blockAt(new Vec3(Math.floor(p.x), 48, Math.floor(p.z)))?.name === 'obsidian';
}

/**
 * Off the arrival platform onto the island, as a player does on coming through: toward the middle,
 * stepping down off its edge where the island is a few blocks below it (drops of up to safeDrop,
 * not the walks' 3), else bridging west from it at its own height (the island lies west of it).
 * The walks alone found no way off seed 12345's platform, the island 5 blocks below its west edge:
 * two late-chain bots shot at crystals 69 blocks off from it, turn after turn, and one was killed
 * there by the dragon's breath. '' if the bot is not on it.
 */
export async function offArrivalPlatform(ctx: SkillContext): Promise<string> {
  const { bot } = ctx;
  if (!onArrivalPlatform(bot)) return '';
  const island = new goals.GoalNearXZ(70, 0, 8);
  const walk = () =>
    withDrops(bot, () => gotoGoal(ctx, island, Math.min(20_000, timeLeft(ctx) - 6000))).catch((e: Error) => {
      checkAbort(ctx);
      log.debug(`offArrivalPlatform: walk: ${e.message}`);
    });
  if (timeLeft(ctx) > 10_000) await walk();
  let bridged = '';
  for (let i = 0; i < 3 && onArrivalPlatform(bot) && timeLeft(ctx) > 12_000; i++) {
    bridged = await tunnel(ctx, 'west', 8).catch((e: Error) => {
      checkAbort(ctx);
      return e.message;
    });
    log.debug(`offArrivalPlatform: ${bridged}`);
  }
  const at = fmt(bot.entity.position.floored());
  if (onArrivalPlatform(bot)) return `still on the arrival platform at ${at}${bridged ? ` (${bridged})` : ''}`;
  return `off the arrival platform${bridged ? ', bridging west,' : ''} onto the island at ${at}`;
}

function entities(ctx: SkillContext, name: string): Entity[] {
  const me = ctx.bot.entity.position;
  return Object.values(ctx.bot.entities)
    .filter((e) => e.name === name && e.isValid !== false)
    .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me));
}

/** What the bot can shoot or throw: a bow with arrows, else snowballs or eggs. */
export function launcher(ctx: SkillContext): { item: string; p: Projectile; charge: number } | undefined {
  const has = (n: string) => countItem(ctx.bot, n) > 0;
  if (has('bow') && (has('arrow') || has('spectral_arrow') || has('tipped_arrow'))) return { item: 'bow', p: ARROW, charge: 1100 };
  if (has('snowball')) return { item: 'snowball', p: SNOWBALL, charge: 0 };
  if (has('egg')) return { item: 'egg', p: SNOWBALL, charge: 0 };
  return undefined;
}

/** Shoot or throw at a point: aim above it by as much as it will drop on the way. False if out of range. */
export async function shootAt(ctx: SkillContext, target: Vec3): Promise<boolean> {
  const { bot } = ctx;
  const l = launcher(ctx);
  if (!l) throw new SkillError('Nothing to shoot or throw: a bow with arrows, snowballs or eggs');
  const eye = bot.entity.position.offset(0, 1.62, 0);
  const dx = target.x - eye.x;
  const dz = target.z - eye.z;
  const dist = Math.hypot(dx, dz);
  // The flat shot if nothing is in its way, else the lob over it (onto a crystal on a tall pillar
  // the flat one hits the pillar's edge).
  const blockers: string[] = [];
  const clear = (arc: Arc): boolean => {
    let px = 0;
    let py = 0;
    for (const [x, y] of arc.path) {
      const steps = Math.ceil(Math.hypot(x - px, y - py) / 0.4);
      for (let i = 1; i <= steps; i++) {
        const h = px + ((x - px) * i) / steps;
        const v = py + ((y - py) * i) / steps;
        const at = new Vec3(eye.x + (dx / (dist || 1)) * h, eye.y + v, eye.z + (dz / (dist || 1)) * h);
        if (at.distanceTo(target) < 1.5) return true;
        // An arrow is half a block across: keep that much clear of edges above and below.
        for (const dy of [-0.3, 0, 0.3]) {
          const b = bot.blockAt(at.offset(0, dy, 0).floored());
          if (b?.boundingBox === 'block') {
            blockers.push(`${b.name} at ${fmt(b.position)} (pitch ${((arc.pitch * 180) / Math.PI).toFixed(1)})`);
            return false;
          }
        }
      }
      px = x;
      py = y;
    }
    return true;
  };
  const arcs = solveArcs(l.p, dist, target.y - eye.y);
  const sol = arcs.find(clear);
  if (!sol) {
    ctx.log(arcs.length ? `No clear shot: ${blockers.join('; ')}` : `Out of range (${dist.toFixed(0)} blocks out, ${(target.y - eye.y).toFixed(0)} up)`);
    return false;
  }
  const item = bot.inventory.items().find((i) => i.name === l.item)!;
  await abortable(ctx, bot.equip(item, 'hand'));
  const yaw = Math.atan2(-dx, -dz);
  await abortable(ctx, bot.look(yaw, sol.pitch, true));
  bot.activateItem();
  if (l.charge) {
    await sleepCtx(ctx, l.charge);
    await abortable(ctx, bot.look(yaw, sol.pitch, true));
    bot.deactivateItem();
  }
  // See it land (a lob can be in the air for several seconds), within reason.
  await sleepCtx(ctx, Math.min(sol.ticks * 50 + 400, 4000, Math.max(0, timeLeft(ctx) - 3000)));
  return true;
}

/**
 * The first block an arrow on `arc` from `eye` towards `target` would hit before it gets there, if
 * any. An arrow meets blocks along its centre line, so a small margin is kept and no more. From a
 * window a block high the arc rises over the line of sight: a blaze well above it is in sight, and
 * the arrow hits the wall over the window (a bot in its walls shot 35 arrows for one blaze, 46 for
 * none, and ran out of its 64 with one rod).
 */
export function arcBlocker(bot: Pick<Bot, 'blockAt'>, eye: Vec3, target: Vec3, arc: Arc): string | undefined {
  const dx = target.x - eye.x;
  const dz = target.z - eye.z;
  const dist = Math.hypot(dx, dz) || 1;
  let px = 0;
  let py = 0;
  for (const [x, y] of arc.path) {
    const steps = Math.ceil(Math.hypot(x - px, y - py) / 0.25);
    for (let i = 1; i <= steps; i++) {
      const h = px + ((x - px) * i) / steps;
      const v = py + ((y - py) * i) / steps;
      const at = new Vec3(eye.x + (dx / dist) * h, eye.y + v, eye.z + (dz / dist) * h);
      if (at.distanceTo(target) < 1) return undefined;
      for (const o of [-0.1, 0, 0.1]) {
        const q = at.offset(0, o, 0);
        const b = bot.blockAt(q.floored());
        if (b?.boundingBox !== 'block') continue;
        // Arrows hit what a block's shape fills, along their centre line: past the post of a fence
        // or over a slab they go on.
        const shapes = (b as unknown as { shapes?: number[][] }).shapes ?? [[0, 0, 0, 1, 1, 1]];
        const [x, y, z] = [q.x - b.position.x, q.y - b.position.y, q.z - b.position.z];
        if (!shapes.length || shapes.some((sh) => x >= sh[0]! && x <= sh[3]! && y >= sh[1]! && y <= sh[4]! && z >= sh[2]! && z <= sh[5]!)) {
          return `${b.name} at ${fmt(b.position)}`;
        }
      }
    }
    px = x;
    py = y;
  }
  return undefined;
}

/** Mobs an arrow must not hit: one hit turns them (zombified piglins: every one nearby) on the bot. */
export const DONT_HIT = new Set(['zombified_piglin', 'piglin', 'enderman', 'iron_golem', 'wolf', 'villager', 'wandering_trader', 'llama', 'trader_llama', 'bee', 'panda', 'polar_bear', 'goat']);

/**
 * The first mob not to be hit that stands in the line of fire from `eye` to `to`: within a block of
 * the line, nearer than the target. At a fortress a bot shooting a blaze turned a zombified piglin
 * on itself, and three of them killed it in eight seconds; a player waits for the piglin to move.
 * With `beyond`, also one up to that far past the target, within 1.5 blocks of the line carried on
 * and in the open from the target (`open`): an arrow that misses a blaze flies on, and a zombified
 * piglin it hits there turns every other one about on the shooter.
 */
export function inLineOfFire(
  mobs: Array<{ id: number; name?: string; position: Vec3; height?: number }>,
  eye: Vec3,
  to: Vec3,
  targetId?: number,
  opts: { beyond?: number; open?: (from: Vec3, to: Vec3) => boolean } = {},
): string | undefined {
  const d = to.minus(eye);
  const len2 = d.dot(d);
  if (len2 < 1e-6) return undefined;
  const len = Math.sqrt(len2);
  for (const m of mobs) {
    if (m.id === targetId || !DONT_HIT.has(m.name ?? '')) continue;
    // Where the line passes the mob: a block either side of its middle, from below its feet to over
    // its head (an arrow's arc rises over the straight line), counts as in the way.
    const h = m.height ?? 1.8;
    const c = m.position.offset(0, h / 2, 0);
    const t = c.minus(eye).dot(d) / len2;
    if (t <= 0) continue;
    const p = eye.plus(d.scaled(t));
    const side = Math.hypot(p.x - c.x, p.z - c.z);
    const past = t * len - len;
    if (past <= -0.5) {
      if (side < 1 && p.y > m.position.y - 0.5 && p.y < m.position.y + h + 0.8) return m.name;
      continue;
    }
    // Past the target a miss drops further under the line the further it goes (about 3 blocks in 20
    // after a level shot of 25), and it can go a little wide of a blaze bobbing about.
    if (!opts.beyond || past > opts.beyond) continue;
    if (side < 1.5 && p.y > m.position.y - 0.5 && p.y < m.position.y + h + 0.8 + 0.15 * Math.max(0, past) && (!opts.open || opts.open(to, c))) return `${m.name} past the target`;
  }
  return undefined;
}

const heldShots = new WeakMap<object, { why: string; at: number }>();

/**
 * Shoot at something flying (the dragon): draw the bow while watching how it moves, then aim where
 * it will be when the arrow gets there, as a player leads a moving target. False if out of range,
 * or if a mob not to be hit (a zombified piglin) is in the way: the draw is put down, not let go.
 */
export async function shootMoving(ctx: SkillContext, e: Entity, aim: Vec3): Promise<boolean> {
  const { bot } = ctx;
  const l = launcher(ctx);
  if (!l) throw new SkillError('Nothing to shoot or throw: a bow with arrows, snowballs or eggs');
  const item = bot.inventory.items().find((i) => i.name === l.item)!;
  await abortable(ctx, bot.equip(item, 'hand'));
  const p0 = e.position.clone();
  const t0 = Date.now();
  const toward = (p: Vec3) => {
    const eye = bot.entity.position.offset(0, 1.62, 0);
    return { eye, dx: p.x - eye.x, dz: p.z - eye.z, dist: Math.hypot(p.x - eye.x, p.z - eye.z) };
  };
  const first = toward(e.position.plus(aim));
  // A block between the target and a mob past it stops a miss short of the mob.
  const open = (from: Vec3, to: Vec3) => {
    const v = to.minus(from);
    const n = v.norm();
    if (n < 0.75) return true;
    try {
      return !(bot.world as unknown as { raycast: (f: Vec3, dir: Vec3, range: number, m?: (b: { boundingBox?: string }) => boolean) => unknown }).raycast(from, v.scaled(1 / n), n - 0.5, (b) => b.boundingBox === 'block');
    } catch {
      return true;
    }
  };
  const blocking = () => inLineOfFire(Object.values(bot.entities) as never, bot.entity.position.offset(0, 1.62, 0), target, e.id, { beyond: 24, open });
  let target = e.position.plus(aim);
  // Said once in 5 s at most: a fight from a window tries again every second or so.
  const held = (why: string) => {
    const last = heldShots.get(bot);
    if (!last || last.why !== why || Date.now() - last.at > 5000) ctx.log(`held the shot: ${why} in the way`);
    heldShots.set(bot, { why, at: Date.now() });
    return false;
  };
  const inWay = blocking();
  if (inWay) return held(`a ${inWay}`);
  // A block in the arrow's way as things stand (the wall over a window, with the target high up):
  // not worth drawing for.
  const arc0 = solveArcs(l.p, first.dist, target.y - first.eye.y)[0];
  const wall0 = arc0 && arcBlocker(bot, first.eye, target, arc0);
  if (wall0) return held(wall0);
  await abortable(ctx, bot.look(Math.atan2(-first.dx, -first.dz), 0, true));
  if (l.charge) bot.activateItem();
  // Watch it for the draw (a bow), or a moment (a snowball).
  await sleepCtx(ctx, l.charge || 300);
  if (!bot.entities[e.id]) {
    if (l.charge) bot.deactivateItem();
    return false;
  }
  const ticks = Math.max(1, (Date.now() - t0) / 50);
  const v = e.position.minus(p0).scaled(1 / ticks);
  // Where it will be when the arrow arrives: the flight time depends on the distance, which
  // depends on where it will be; a few rounds settle it.
  target = e.position.plus(aim);
  let sol: Arc | undefined;
  for (let i = 0; i < 4; i++) {
    const t = toward(target);
    sol = solveArcs(l.p, t.dist, target.y - t.eye.y)[0];
    if (!sol) break;
    target = e.position.plus(aim).plus(v.scaled(sol.ticks));
  }
  const t = toward(target);
  if (!sol) {
    if (l.charge) bot.deactivateItem();
    return false;
  }
  // Something walked into the line while the bow was drawn, or a block is in the arrow's way (the
  // wall over a window): put the draw down (a change of hotbar slot ends it without a shot; the
  // caller takes the sword back up).
  const walkedIn = blocking();
  const wall = walkedIn ? undefined : arcBlocker(bot, t.eye, target, sol);
  if (walkedIn || wall) {
    if (l.charge) bot.setQuickBarSlot((bot.quickBarSlot + 1) % 9);
    return held(walkedIn ? `a ${walkedIn}` : wall!);
  }
  await abortable(ctx, bot.look(Math.atan2(-t.dx, -t.dz), sol.pitch, true));
  // Letting go of a bow sends no rotation: the arrow flies along the look the server last had.
  if (l.charge) await abortable(ctx, lookSent(bot as never));
  if (l.charge) bot.deactivateItem();
  else bot.activateItem();
  return true;
}

const BUILD_BLOCKS = ['cobblestone', 'cobbled_deepslate', 'dirt', 'netherrack', 'end_stone', 'stone', 'deepslate', 'blackstone', 'andesite', 'diorite', 'granite', 'tuff'];

function buildBlocks(ctx: SkillContext): number {
  return ctx.bot.inventory.items().filter((i) => BUILD_BLOCKS.includes(i.name)).reduce((n, i) => n + i.count, 0);
}

async function waitFor(ctx: SkillContext, ok: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (ok()) return true;
    await sleepCtx(ctx, 50);
  }
  return ok();
}

/** A cloud round the bot level with its body: one's half-block height from the feet to the head. */
function breathLevel(bot: Bot): boolean {
  const c = breathAt(bot);
  const y = bot.entity.position.y;
  return Boolean(c && c.position.y > y - 0.6 && c.position.y < y + 1.9);
}

/**
 * Caught by the dragon's breath up on a tower, where there is no stepping aside: dig down out of it,
 * three blocks and on while the cloud is level with the bot (it hurts only what is in its half-block
 * height). False if there was no breath. With `fired`, the time a fireball was fired at the bot up
 * there: down four at once, before it lands (1 to 3 s later, where the bot's middle was): the game
 * puts its cloud on anyone within 4 blocks of where it lands. Then wait for it to land, on down while
 * its cloud is level with the bot. The late-chain bot that killed the dragon stood on its tower top by
 * a cage as one came down there: the dig began only once it stood in the cloud, and it took three hits
 * of 4 on the way down, 17 health to 5. Then, with a cloud on the column between the feet and `top`
 * (the top of the climb), a SkillError: a cloud lasts 30 s from its landing, growing from 3 blocks
 * round to 7, and the bot neither climbs back into it nor waits under it on a one-wide tower, where
 * the dragon can strafe it again. The caller gets down (see offOwnTower) and opens the cage later.
 */
async function outOfBreath(ctx: SkillContext, ground: number, top: number, fired?: number): Promise<boolean> {
  const { bot } = ctx;
  const cloud = breathAt(bot);
  if (!cloud && fired === undefined) return false;
  ctx.log?.(cloud ? `The dragon's breath landed on the tower at ${fmt(bot.entity.position)}: going down out of it` : `A fireball fired at the bot up its tower at ${fmt(bot.entity.position)}: going down out from under it`);
  await digTowerDown(ctx, Math.max(ground, Math.floor(bot.entity.position.y) - (fired === undefined ? 3 : 4)));
  for (let n = 0; n < 40 && bot.entity.position.y > ground + 0.5; n++) {
    if (breathLevel(bot)) await digTowerDown(ctx, Math.max(ground, Math.floor(bot.entity.position.y) - 1));
    else if (fired !== undefined && Date.now() < fired + 4000) await sleepCtx(ctx, 100);
    else break;
  }
  const at = bot.entity.position;
  for (let y = Math.floor(at.y); y <= top + 1; y += 2) {
    if (breathOver(bot, new Vec3(at.x, y, at.z), 1)) throw new SkillError(`The dragon's breath lies over the tower at ${fmt(at.floored())}, ${y - Math.floor(at.y)} blocks up: open the cage once it is gone`);
  }
  return true;
}

/** Jump and put a block underfoot, again and again, until the feet are at y `top`. */
async function towerTo(ctx: SkillContext, top: number, ground?: number, watch?: FireballWatch): Promise<void> {
  const { bot } = ctx;
  let dodged = 0;
  try {
    for (let n = 0; n < 80 && bot.entity.position.y < top - 0.05; n++) {
      checkAbort(ctx);
      const inc = ground !== undefined && bot.entity.position.y > ground + 2.5 ? watch?.take() : undefined;
      if (ground !== undefined && (breathAt(bot) || inc)) {
        if (++dodged > 3) throw new SkillError(`The dragon's breath kept landing on the tower at ${fmt(bot.entity.position)}`);
        bot.setControlState('jump', false);
        await outOfBreath(ctx, ground, top, inc?.at);
        continue;
      }
      const cell = bot.entity.position.floored();
      const below = bot.blockAt(cell.offset(0, -1, 0));
      if (below?.boundingBox !== 'block') throw new SkillError(`Nothing solid to build up from at ${fmt(cell)}`);
      if (bot.blockAt(cell.offset(0, 2, 0))?.boundingBox === 'block') throw new SkillError(`No room to build up at ${fmt(cell)}`);
      const item = bot.inventory.items().find((i) => BUILD_BLOCKS.includes(i.name));
      if (!item) throw new SkillError('Ran out of blocks to build up with');
      if (bot.heldItem?.type !== item.type) await abortable(ctx, bot.equip(item, 'hand'));
      await abortable(ctx, bot.look(bot.entity.yaw, -Math.PI / 2, true));
      await waitFor(ctx, () => bot.entity.onGround, 1500);
      bot.setControlState('jump', true);
      const high = await waitFor(ctx, () => bot.entity.position.y >= cell.y + 1.05, 1000);
      bot.setControlState('jump', false);
      if (!high) continue;
      await abortable(ctx, placeUnderFeet(bot as never, below, new Vec3(0, 1, 0))).catch(() => {});
      await waitFor(ctx, () => bot.entity.onGround, 1500);
    }
  } finally {
    bot.setControlState('jump', false);
  }
}

/**
 * Dig the tower it stands on back down, a block at a time, to feet at y `bottom`. Each dig waits for
 * the fall onto the next block: the dig is over before the next physics tick, with the bot still
 * "on the ground" on the block just dug, and a wait for onGround alone let the loop run out its 80
 * rounds at once. It came down one block of 18, left the rest to the next walk, and a late-chain bot
 * died 14 blocks up its tower (see `passableEntities` in createBot).
 */
async function digTowerDown(ctx: SkillContext, bottom: number, keep = 8): Promise<void> {
  const { bot } = ctx;
  for (let n = 0; n < 80 && bot.entity.position.y > bottom + 0.5; n++) {
    checkAbort(ctx);
    const y = bot.entity.position.y;
    const under = bot.blockAt(bot.entity.position.floored().offset(0, -1, 0));
    if (!under || under.boundingBox !== 'block') {
      // Falling (or about to): a tick at least before looking again. Held up at the same height (by
      // the edge of a block beside the column): stop, and leave the rest to the walk that follows.
      await sleepCtx(ctx, 50);
      await waitFor(ctx, () => bot.entity.onGround, 1500);
      if (bot.entity.onGround && bot.entity.position.y > y - 0.5) return;
      continue;
    }
    // A gap in the tower under this block (the dragon breaks the blocks it flies through): down onto
    // what is left of it, or the island, where the fall leaves `keep` health; else stay up (and the
    // caller says so). A late-chain bot up its tower by a cage was refused "a drop of 6 blocks" by the
    // dig guard, fought the dragon from up there for two turns and was killed by its breath on the top.
    const drop = dropIfDug((p) => bot.blockAt(p), bot.entity.position, under.position);
    if (drop > 3) {
      if (fallCost(drop) > bot.health - keep) {
        log.debug(`digTowerDown: a drop of ${drop} under ${fmt(under.position)} at health ${Math.round(bot.health)}: staying up`);
        return;
      }
      log.debug(`digTowerDown: a gap in the tower under ${fmt(under.position)}: a drop of ${drop}`);
      allowDropDig(bot, under.position, 5000);
    }
    try {
      await abortable(ctx, bot.tool.equipForBlock(under, {}));
    } catch {
      /* by hand */
    }
    try {
      await abortable(ctx, bot.dig(under));
    } finally {
      if (drop > 3) allowDropDig(bot);
    }
    // Down a block and on the next one (out of the loop when held up: see above).
    await waitFor(ctx, () => bot.entity.onGround && bot.entity.position.y < y - 0.5, drop > 3 ? 4000 : 1500);
  }
}

/** Blocks the End is made of: what is under a tower of the bot's own (end stone it builds with aside). */
const END_GROUND = ['end_stone', 'obsidian', 'bedrock'];

/** Feet height on the End's own ground under `at` (blocks the bot put down skipped), up to 64 down. */
function islandUnder(bot: Bot, at: Vec3): number | undefined {
  for (let y = at.y - 1; y >= at.y - 64; y--) {
    const b = bot.blockAt(new Vec3(at.x, y, at.z));
    if (!b) return undefined;
    if (b.boundingBox === 'block' && END_GROUND.includes(b.name)) return y + 1;
  }
  return undefined;
}

/** A side cell to step off onto at the feet, with ground within 3 below it. */
function stepOff(bot: Bot): boolean {
  const feet = bot.entity.position.floored();
  const free = (p: Vec3) => bot.blockAt(p)?.boundingBox !== 'block';
  return [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => {
    const cell = feet.offset(dx!, 0, dz!);
    if (!free(cell) || !free(cell.offset(0, 1, 0))) return false;
    for (let d = 1; d <= 4; d++) if (!free(cell.offset(0, -d, 0))) return true;
    return false;
  });
}

/**
 * Up a tower of its own with no way to step off it (one a cage's opening left standing, its lower
 * blocks broken by the dragon flying through it): dig it down to the island first, a drop where a
 * block is gone. A late-chain bot, refused the dig down by the dig guard, fought from 18 blocks up
 * its tower ("nowhere to step to" from fireballs) until the dragon's breath landed on the top and
 * killed it. '' if not up one.
 */
export async function offOwnTower(ctx: SkillContext): Promise<string> {
  const { bot } = ctx;
  if (!bot.entity.onGround) return '';
  const feet = bot.entity.position.floored();
  const under = bot.blockAt(feet.offset(0, -1, 0));
  if (!under || END_GROUND.includes(under.name)) return '';
  const ground = islandUnder(bot, feet);
  if (ground === undefined || feet.y - ground <= 3 || stepOff(bot)) return '';
  const from = feet.y;
  await digTowerDown(ctx, ground).catch((e: Error) => {
    checkAbort(ctx);
    log.debug(`offOwnTower: ${e.message}`);
  });
  const now = Math.floor(bot.entity.position.y);
  const at = fmt(bot.entity.position.floored());
  if (now - ground > 3) return `still ${now - ground} blocks up a tower of its own at ${at}`;
  return `came down ${from - now} blocks off a tower of its own to ${at}`;
}

/** Crystals whose cage has a window broken in it, and the side it faces (a unit step in x or z). */
const opened = new Map<number, { sx: number; sz: number }>();

/**
 * Open a crystal's cage: build a tower on the island side of its pillar up to the crystal, break a
 * 3x3 window in the bars there, and dig the tower back down. Not standing next to it: an end
 * crystal explodes when hit, hard enough to kill. destroyCrystals then shoots it through the window.
 */
export async function openCage(ctx: SkillContext, c: Entity): Promise<string> {
  const { bot } = ctx;
  const cx = Math.floor(c.position.x);
  const cy = Math.floor(c.position.y);
  const cz = Math.floor(c.position.z);
  // The side facing the middle of the island: land under the tower, not the void.
  const ang = Math.atan2(-cz, -cx);
  const [sx, sz] = Math.abs(Math.cos(ang)) >= Math.abs(Math.sin(ang)) ? [Math.sign(Math.cos(ang)), 0] : [0, Math.sign(Math.sin(ang))];
  // The cage's bars ring the crystal 2 blocks out; the tower goes just outside them.
  const col = new Vec3(cx + sx * 3, cy, cz + sz * 3);
  let ground: number | undefined;
  for (let y = cy; y > cy - 60; y--) {
    const b = bot.blockAt(new Vec3(col.x, y - 1, col.z));
    if (!b) break;
    if (b.boundingBox === 'block') {
      ground = y;
      break;
    }
  }
  if (ground === undefined) throw new SkillError(`No ground beside the caged crystal at ${fmt(c.position)} to build up from`);
  // Back down to the island at the end, not to the top of a tower left there before (see offOwnTower).
  const base = Math.min(ground, islandUnder(bot, new Vec3(col.x, ground, col.z)) ?? ground);
  if (buildBlocks(ctx) < cy - ground + 2) throw new SkillError(`Need ${cy - ground + 2} blocks to build up to the caged crystal at ${fmt(c.position)} (have ${buildBlocks(ctx)})`);
  await gotoGoal(ctx, new goals.GoalBlock(col.x, ground, col.z), Math.min(20_000, timeLeft(ctx) - 30_000));
  // Up the tower this digs down out of the dragon's breath itself (outOfBreath): the leave-breath
  // reflex gives it a little longer before stopping it.
  const release = claim(bot, 'breath-tower');
  try {
    return await upAndOpen(ctx, c, ground, { cx, cy, cz, sx, sz }, base);
  } finally {
    release();
  }
}

/** openCage's climb, window and way back down. */
async function upAndOpen(ctx: SkillContext, c: Entity, ground: number, at: { cx: number; cy: number; cz: number; sx: number; sz: number }, base = ground): Promise<string> {
  const { bot } = ctx;
  // Fireballs fired at the bot up there: down out from under each before it lands (see outOfBreath).
  const watch = new FireballWatch(bot);
  try {
    return await upAndOpenWatched(ctx, c, ground, at, base, watch);
  } finally {
    watch.dispose();
  }
}

async function upAndOpenWatched(ctx: SkillContext, c: Entity, ground: number, at: { cx: number; cy: number; cz: number; sx: number; sz: number }, base: number, watch: FireballWatch): Promise<string> {
  const { bot } = ctx;
  const { cx, cy, cz, sx, sz } = at;
  const climb = async () => {
    await towerTo(ctx, cy, ground, watch);
    if (bot.entity.position.y < cy - 0.5) throw new SkillError(`Could not build up to the caged crystal at ${fmt(c.position)}`);
  };
  await climb();
  // The window: the bars between the tower and the crystal, three wide and three high.
  let broken = 0;
  let dodged = 0;
  for (let k = -1; k <= 1; k++) {
    for (let dy = -1; dy <= 1; dy++) {
      checkAbort(ctx);
      const inc = watch.take();
      if (breathAt(bot) || inc) {
        if (++dodged > 3) throw new SkillError(`The dragon's breath kept landing on the tower by the cage at ${fmt(c.position)}`);
        await outOfBreath(ctx, ground, cy, inc?.at);
        await climb();
      }
      const p = new Vec3(cx + sx * 2 + (sz !== 0 ? k : 0), cy + dy, cz + sz * 2 + (sx !== 0 ? k : 0));
      const b = bot.blockAt(p);
      if (b?.name !== 'iron_bars' || !bot.canDigBlock(b)) continue;
      try {
        await abortable(ctx, bot.tool.equipForBlock(b, {}));
      } catch {
        /* by hand */
      }
      // A dig the server ignores (out of reach, or the block changed) never finishes on its own. And
      // one is put down as a fireball is fired: a second counts (it lands 1 to 3 s later).
      let timer: NodeJS.Timeout | undefined;
      let poll: NodeJS.Timeout | undefined;
      const dug = await Promise.race([
        bot.dig(b).then(
          () => true,
          () => false,
        ),
        new Promise<boolean>((r) => (timer = setTimeout(() => r(false), 3000))),
        new Promise<boolean>((r) => (poll = setInterval(() => watch.pending() && r(false), 50))),
      ]);
      clearTimeout(timer);
      clearInterval(poll);
      checkAbort(ctx);
      if (!dug) {
        bot.stopDigging();
        // The same bar again after the way down and back up (or the next, if it was not that).
        if (watch.pending()) dy--;
        continue;
      }
      broken++;
    }
  }
  opened.set(c.id, { sx, sz });
  await digTowerDown(ctx, base);
  const up = Math.round(bot.entity.position.y - base);
  return `opened the cage at ${fmt(c.position)} (${broken} bars)${up > 1 ? `; still ${up} blocks up the tower` : ''}`;
}

/** A crystal inside an iron cage: projectiles can't get at it. */
function caged(ctx: SkillContext, c: Entity): boolean {
  const p = c.position.floored();
  for (const [dx, dy, dz] of [[2, 0, 0], [-2, 0, 0], [0, 0, 2], [0, 0, -2], [0, 2, 0]]) {
    if (ctx.bot.blockAt(p.offset(dx!, dy!, dz!))?.name === 'iron_bars') return true;
  }
  return false;
}

/**
 * Watching for the dragon's fireballs: at the end of each strafe it fires one at the bot's middle as
 * it is then, which lands about 2 s later and leaves a cloud 3 blocks round (4 health at once through
 * iron armour). Seen as it is fired (or, unseen, from the strafe ending in sight: the game puts the
 * dragon back to circling the moment it fires), with the way it flies, for a step off its line, as a
 * player sidesteps one; and any draw of the bow put down for it.
 */
export class FireballWatch {
  private incoming: { at: number; dir: { x: number; z: number }; from: Vec3 } | undefined;
  private lastFired = 0;
  private lastPhase: number | undefined;
  private drawing: AbortController | undefined;
  private readonly timer: ReturnType<typeof setInterval>;
  constructor(private readonly bot: Bot) {
    bot.on('entitySpawn', this.fired);
    this.timer = setInterval(() => this.phase(), 200);
  }
  private readonly fired = (e: Entity) => {
    if (e.name !== 'dragon_fireball') return;
    const me = this.bot.entity?.position;
    if (!me || e.position.distanceTo(me) > 96) return;
    this.lastFired = Date.now();
    this.incoming = { at: Date.now(), dir: { x: me.x - e.position.x, z: me.z - e.position.z }, from: e.position.clone() };
    this.drawing?.abort('a fireball on its way');
  };
  /**
   * A strafe that ended in sight, no fireball seen: one fired from where the dragon was. Not when one
   * was seen in the last 5 s: the phase change can come after it (a bench bot stepped twice for one).
   */
  private phase(): void {
    const me = this.bot.entity?.position;
    const dragon = Object.values(this.bot.entities ?? {}).find((e) => e.name === 'ender_dragon');
    if (!me || !dragon) return;
    const phase = dragonPhase(dragon);
    const d = dragon.position;
    if (this.lastPhase === STRAFING && phase === HOLDING && Date.now() - this.lastFired > 5000 && d.distanceTo(me) < 64) {
      this.lastFired = Date.now();
      this.incoming = { at: Date.now(), dir: { x: me.x - d.x, z: me.z - d.z }, from: d.clone() };
      this.drawing?.abort('a fireball on its way');
    }
    this.lastPhase = phase;
  }
  /** One fired at the bot in the last 2.5 s and not yet stepped from (each is given once). */
  take(): { at: number; dir: { x: number; z: number }; from: Vec3 } | undefined {
    const inc = this.incoming;
    this.incoming = undefined;
    return inc && Date.now() - inc.at < 2500 ? inc : undefined;
  }
  /** One fired at the bot in the last 2.5 s and not yet taken. */
  pending(): boolean {
    return Boolean(this.incoming && Date.now() - this.incoming.at < 2500);
  }
  /**
   * After a step out of the way of the fireball fired at `at`, stand there until it has come down
   * (3.5 s after it was fired), unless another is fired or the bot is in the dragon's breath: going
   * straight on with the fight took a bench bot back over the spot it was aimed at as it landed, and
   * its cloud took 4 health.
   */
  async holdUntilLanded(ctx: SkillContext, at: number): Promise<void> {
    while (Date.now() < at + 3500 && !this.pending() && !breathAt(this.bot, 0.8)) await sleepCtx(ctx, 150);
  }
  /** A context for a shot: its signal also ends as a fireball is fired (the draw put down). */
  draw(ctx: SkillContext): SkillContext {
    this.drawing = new AbortController();
    return { ...ctx, signal: AbortSignal.any([ctx.signal, this.drawing.signal]) };
  }
  dispose(): void {
    clearInterval(this.timer);
    this.bot.off('entitySpawn', this.fired);
  }
}

/**
 * destroyCrystals(): shoot every end crystal in sight off its pillar with a bow (or snowballs or
 * eggs), standing well back from each pillar and trying other sides when a shot misses. Crystals in
 * iron cages are left for later (projectiles can't get through the bars).
 */
export async function destroyCrystals(ctx: SkillContext): Promise<string> {
  const { bot } = ctx;
  inEnd(ctx);
  let destroyed = 0;
  const skipped = new Set<number>();
  const cagedIds = new Set<number>();
  const notes: string[] = [];
  const off = await offArrivalPlatform(ctx);
  if (off) notes.push(off);
  const down = await offOwnTower(ctx);
  if (down) notes.push(down);
  // Its fireballs leave clouds about the island: this steps out of them itself (and the walks go
  // round them), so the leave-breath reflex needn't stop the shooting.
  const release = claim(bot, 'breath');
  // And out of their way as they are fired (see FireballWatch): a bench bot standing to shoot the
  // crystals was hit by one, 20 health to 16, where in the fight it stepped out of the way of all 4.
  const watch = new FireballWatch(bot);
  let dodges = 0;
  const dodge = async (): Promise<boolean> => {
    const inc = watch.take();
    if (!inc) return false;
    const me = bot.entity.position;
    // Up a pillar of its own (to open a cage) there is nowhere to step.
    const spot = bot.entity.onGround ? dodgeSpot(bot, inc.dir, 6) : undefined;
    log.debug(`destroyCrystals: fireball fired from ${fmt(inc.from.floored())} at ${fmt(me.floored())}: ${spot ? `sidestep to ${fmt(spot.floored())}` : 'nowhere to step to'}`);
    if (!spot) return false;
    dodges++;
    const startedIn = breathAt(bot, 1);
    await gotoGoal(ctx, new goals.GoalNearXZ(Math.floor(spot.x), Math.floor(spot.z), 1), 2500, {
      stopIf: () => (!startedIn && breathAt(bot, 1) ? "the dragon's breath is in the way" : undefined),
    }).catch(() => {});
    await watch.holdUntilLanded(ctx, inc.at);
    return true;
  };
  try {
    for (;;) {
      checkAbort(ctx);
      if (timeLeft(ctx) < 10_000) break;
      if (!launcher(ctx)) break;
      const cloud = breathAt(bot, 0.6);
      if (cloud) {
        const out = outOfCloud(bot, cloud, 3);
        await gotoGoal(ctx, new goals.GoalNearXZ(Math.round(out.x), Math.round(out.z), 1), 5000).catch(() => {});
        await sleepCtx(ctx, 250);
        continue;
      }
      if (await dodge()) continue;
      let c = entities(ctx, 'end_crystal').find((e) => !skipped.has(e.id) && !cagedIds.has(e.id));
      if (c && !opened.has(c.id) && caged(ctx, c)) {
        cagedIds.add(c.id);
        continue;
      }
      if (!c) {
        // Only caged ones left: open one, as players do, if there is the time, the health and the blocks.
        const cage = entities(ctx, 'end_crystal').find((e) => cagedIds.has(e.id) && !opened.has(e.id) && !skipped.has(e.id));
        if (!cage || timeLeft(ctx) < 45_000 || bot.health < 14 || !bot.inventory.items().some((i) => /_pickaxe$/.test(i.name))) break;
        try {
          notes.push(await openCage(ctx, cage));
          cagedIds.delete(cage.id);
        } catch (err) {
          checkAbort(ctx);
          notes.push(`could not open the cage at ${fmt(cage.position)}: ${(err as Error).message}`);
          skipped.add(cage.id);
          // Left up its tower: down before anything else (see offOwnTower).
          const left = await offOwnTower(ctx);
          if (left) notes.push(left);
          continue;
        }
        c = cage;
      }
      const window = opened.get(c.id);
      let hit = false;
      let stepped = 0;
      for (let attempt = 0; attempt < 5 && !hit && timeLeft(ctx) > 15_000; attempt++) {
        // A spot on the island side of the pillar (beyond it is the void), further out and a little
        // to one side each try: from further off the line to the top of a tall pillar is flatter.
        // An opened cage: straight out from its window, through which the shot has to go.
        const toCentre = window ? Math.atan2(window.sz, window.sx) : Math.atan2(-c.position.z, -c.position.x);
        const away = toCentre + (window ? [0, 0.12, -0.12, 0.06, -0.06] : [0, 0.45, -0.45, 0.8, -0.8])[attempt]!;
        const r = 18 + attempt * 6;
        const spot = c.position.offset(Math.cos(away) * r, 0, Math.sin(away) * r);
        if (breathOver(bot, new Vec3(spot.x, bot.entity.position.y, spot.z), 1.5) && attempt < 4) continue;
        await gotoGoal(ctx, new goals.GoalNearXZ(Math.round(spot.x), Math.round(spot.z), 3), Math.min(20_000, timeLeft(ctx) - 6000)).catch(() => {});
        // A shot put down for a fireball (or one fired as it got there): out of its way, then the
        // same spot again (not counted as a miss), up to three times for a crystal.
        const shot = () => shootAt(watch.draw(ctx), c!.position.offset(0, 1, 0)).catch((err) => {
          if (ctx.signal.aborted) throw err;
          return false;
        });
        const again = async () => {
          if (!(await dodge())) return false;
          if (stepped++ < 3) attempt--;
          return true;
        };
        if (await again()) continue;
        if (!(await shot())) {
          await again();
          continue;
        }
        await sleepCtx(ctx, 300);
        hit = !bot.entities[c.id] || c.isValid === false;
        if (!hit && (await again())) continue;
        if (!hit && timeLeft(ctx) > 9000 && (await shot())) {
          await sleepCtx(ctx, 300);
          hit = !bot.entities[c.id] || c.isValid === false;
        }
      }
      if (hit) destroyed++;
      else skipped.add(c.id);
    }
  } finally {
    watch.dispose();
    release();
  }
  const left = entities(ctx, 'end_crystal').length;
  const ammo = launcher(ctx) ? '' : '; out of arrows, snowballs and eggs';
  const cagedNote = cagedIds.size ? `; ${cagedIds.size} in iron cages (call again to open one: it builds up beside it and breaks a window in the bars)` : '';
  const done = notes.length ? `; ${notes.join('; ')}` : '';
  const stepped = dodges ? `; stepped out of the way of ${dodges} fireball${dodges > 1 ? 's' : ''}` : '';
  return `Destroyed ${destroyed} end crystal${destroyed === 1 ? '' : 's'}; ${left} left in sight${cagedNote}${stepped}${done}${ammo}`;
}

/** Phases the game syncs to clients (entity data 16): 5 to 7 sit on the fountain; 8 charges at a player. */
export { dragonPhase };

/** Nothing solid on the line between two points (a player's look stops at the first block it meets). */
function clearSight(bot: Bot, from: Vec3, to: Vec3): boolean {
  const d = to.distanceTo(from);
  if (d < 0.05) return true;
  const world = bot.world as unknown as { raycast?: (from: Vec3, dir: Vec3, range: number) => unknown };
  return typeof world.raycast !== 'function' || !world.raycast(from, to.minus(from).scaled(1 / d), d);
}

/** Reach for a hit, from the eye to the box of the part hit: the fight reflex's STRIKE_REACH, vanilla's 3 with a little spare. */
export const REACH = 2.9;

/**
 * Which way the perched dragon's head points, from the cloud of its flame: one that first showed up
 * while it was breathing (phase 5), 6 to 12 blocks from its middle (the flame's centre is about 9
 * out). `seen` keeps the phase each cloud was first seen in.
 */
export function flameDir(bot: Bot, dragon: Vec3, phase: number | undefined, seen: Map<number, number | undefined>): { id: number; dir: Vec3 } | undefined {
  let best: { id: number; dir: Vec3 } | undefined;
  for (const e of Object.values(bot.entities)) {
    if (e.name !== 'area_effect_cloud') continue;
    if (!seen.has(e.id)) seen.set(e.id, phase);
    if (seen.get(e.id) !== 5 || phase !== 5) continue;
    const dx = e.position.x - dragon.x;
    const dz = e.position.z - dragon.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 6 || dist > 12) continue;
    if (!best || e.id > best.id) best = { id: e.id, dir: new Vec3(dx / dist, 0, dz / dist) };
  }
  return best;
}

/** The part of the dragon to hit from an eye at `eye`, in reach: the head if it can be, else the body. */
export function partInReach(eye: Vec3, parts: { head?: Box; body: Box }, reach = REACH): 'head' | 'body' | undefined {
  if (parts.head && gap(eye, parts.head) <= reach) return 'head';
  if (gap(eye, parts.body) <= reach) return 'body';
  return undefined;
}

/**
 * Coming down onto the perch (`top` the top bedrock of the fountain's pillar, `d` the dragon): plan
 * for where it will sit, right under that, while it is still well out, or the bot is under there
 * already, or anywhere down in the pit round the pillar (over to the pillar along the pit floor, not
 * up over the rim with it near). Planned for the lower of the two seats it takes, level with the top
 * bedrock, where the pit is not below its head and neck: only right beside the pillar is.
 */
export function landingPlan(me: Vec3, d: Vec3, top: Vec3): boolean {
  const seat = new Vec3(top.x + 0.5, top.y, top.z + 0.5);
  const inPit = me.y <= top.y - 2.5 && Math.hypot(me.x - seat.x, me.z - seat.z) < 4.5;
  return Math.hypot(d.x - top.x, d.z - top.z) >= 20 || clearOfHead(me, seat, 0.05) || inPit;
}

/**
 * Where to stand to hit the dragon on its perch, as a player does, in reach and out of harm: where
 * its head and neck can't touch (below them all, the empty exit portal under the perch, whichever
 * way it turns; or clear of them as it faces now), out of any cloud of breath and of the flame it
 * breathes in front of it (5 blocks round a point 9 blocks out), with a part of it in reach. The
 * head if that can be, else the body; nearest the bot first, the safe pit before anywhere else.
 * `fwd` is the way its head points, when known; not known, the body's box is taken 2 blocks round
 * its middle (it lies half a block towards the head) and only spots near the middle count.
 */
export function perchSpot(
  bot: Bot,
  d: Vec3,
  fwd: { x: number; z: number } | undefined,
  phase: number | undefined,
  opts: { facingFixed?: boolean } = {},
): { at: Vec3; part: 'head' | 'body'; under: boolean } | undefined {
  const me = bot.entity.position;
  const sitting = phase === undefined || SITTING.has(phase);
  const parts = fwd ? dragonParts(d, fwd, sitting) : undefined;
  const body: Box = parts?.body ?? { min: new Vec3(d.x - 2, d.y, d.z - 2), max: new Vec3(d.x + 2, d.y + 3, d.z + 2) };
  const flame = fwd ? { x: d.x + fwd.x * 9, z: d.z + fwd.z * 9 } : undefined;
  let best: { at: Vec3; part: 'head' | 'body'; under: boolean; score: number } | undefined;
  const cx = Math.floor(d.x);
  const cz = Math.floor(d.z);
  // Feet two blocks or more below its middle: on the ground or in the pit, never up the pillar to
  // where it sits (a bench bot pillared up beside the fountain for a spot on top, the dragon still
  // high as it came down, and stood on its own blocks in the pit when it landed).
  for (let y = Math.floor(d.y) - 6; y <= Math.floor(d.y) - 2; y++) {
    for (let x = cx - 7; x <= cx + 7; x++) {
      for (let z = cz - 7; z <= cz + 7; z++) {
        const feet = new Vec3(x + 0.5, y, z + 0.5);
        const off = Math.hypot(feet.x - d.x, feet.z - d.z);
        if (off > 7) continue;
        // Out from under it only while the way it faces is fixed (it breathes ahead of it), and
        // only for its head: sitting otherwise it turns to face a player near it, and its head and
        // neck sweep round from 1.5 to 8 blocks out.
        const under = clearOfHead(feet, d);
        if (!under && !(opts.facingFixed && parts && !touched(feet, parts, 0.6))) continue;
        if (sitting && (flame ? Math.hypot(feet.x - flame.x, feet.z - flame.z) < 5.6 : off > 3.4)) continue;
        const eye = feet.offset(0, 1.62, 0);
        const part = partInReach(eye, { head: parts?.head, body }, REACH - 0.1);
        if (!part || (!under && part !== 'head') || !aimPoint(eye, part === 'head' ? parts!.head : body, (a, b) => clearSight(bot, a, b))) continue;
        if (breathOver(bot, feet, 0.8)) continue;
        if (!standable(bot.blockAt(new Vec3(x, y - 1, z))) || bot.blockAt(new Vec3(x, y, z))?.boundingBox !== 'empty' || bot.blockAt(new Vec3(x, y + 1, z))?.boundingBox !== 'empty') continue;
        const score = (part === 'head' ? 0 : 6) + (under ? 0 : 4) + Math.hypot(feet.x - me.x, feet.z - me.z) * 0.3 + Math.abs(feet.y - me.y) * 0.3;
        if (!best || score < best.score) best = { at: new Vec3(x, y, z), part, under, score };
      }
    }
  }
  return best && { at: best.at, part: best.part, under: best.under };
}

/** A point `dist` blocks to the side of the line from the dragon to the bot. */
export function sidestep(me: Vec3, dragon: Vec3, dist: number): Vec3 {
  const dx = me.x - dragon.x;
  const dz = me.z - dragon.z;
  const n = Math.hypot(dx, dz) || 1;
  return new Vec3(me.x + (-dz / n) * dist, me.y, me.z + (dx / n) * dist);
}

/**
 * Where to step to out of a dragon fireball's way: `dir` the way it flies (from where it was fired
 * to the bot), about `dist` blocks from where the bot stands now (where it is aimed), on ground to
 * stand on (a block below, two clear above, within 2 up or down) with no breath there or on the way.
 * Straight off its line to either side first, the side further from any cloud; failing those, slant
 * ways (60 and 120 degrees off its line), then a block further or nearer, then 4 blocks any way. A
 * cloud the bot already stands in (or at the edge of) does not bar a way out of it, only a way
 * further in: in a bench run, with an earlier fireball's cloud 2 blocks off, every line to the side
 * began in it, and the bot stood where the next was aimed ("nowhere to step to") and lost 8 health.
 * Undefined if none will do.
 */
export function dodgeSpot(
  bot: { entity: { position: Vec3 }; entities: Record<string, Entity>; blockAt: (p: Vec3) => { boundingBox: string } | null },
  dir: { x: number; z: number },
  dist: number,
): Vec3 | undefined {
  const me = bot.entity.position;
  const n = Math.hypot(dir.x, dir.z) || 1;
  const [ux, uz] = [dir.x / n, dir.z / n];
  const solid = (p: Vec3) => bot.blockAt(p)?.boundingBox === 'block';
  const ground = (x: number, z: number): Vec3 | undefined => {
    for (const dy of [0, 1, -1, 2, -2]) {
      const p = new Vec3(Math.floor(x), Math.floor(me.y) + dy, Math.floor(z));
      if (solid(p.offset(0, -1, 0)) && !solid(p) && !solid(p.offset(0, 1, 0))) return p.offset(0.5, 0, 0.5);
    }
    return undefined;
  };
  const clouds = Object.values(bot.entities).filter((e) => e.name === 'area_effect_cloud');
  const covers = (c: Entity, p: Vec3, margin: number) => Math.hypot(c.position.x - p.x, c.position.z - p.z) <= cloudRadius(c) + margin && c.position.y >= p.y - 1.5 && c.position.y <= p.y + 2;
  // The clouds over the bot now: a way out of them is fine, a way further in is not.
  const mine = clouds.filter((c) => covers(c, me, 1));
  const others = clouds.filter((c) => !mine.includes(c));
  const lineClear = (to: Vec3) => {
    const steps = Math.ceil(Math.hypot(to.x - me.x, to.z - me.z));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const p = new Vec3(me.x + (to.x - me.x) * t, me.y, me.z + (to.z - me.z) * t);
      if (others.some((c) => covers(c, p, 1))) return false;
    }
    return mine.every((c) => Math.hypot(c.position.x - to.x, c.position.z - to.z) > Math.hypot(c.position.x - me.x, c.position.z - me.z));
  };
  // Turned `deg` degrees from its way, to the left (side 1) or the right (side -1).
  const tries: Array<Array<[number, number]>> = [
    [[90, dist]],
    [[60, dist], [120, dist]],
    [[90, dist + 1], [90, dist - 1]],
    [[60, dist + 1], [120, dist + 1], [60, dist - 1], [120, dist - 1]],
    [[30, 4], [90, 4], [150, 4], [180, 4]],
  ];
  for (const group of tries) {
    const options: { at: Vec3; clear: number }[] = [];
    for (const [deg, d] of group) {
      for (const side of deg === 180 ? [1] : [1, -1]) {
        const a = (deg * Math.PI * side) / 180;
        const [vx, vz] = [ux * Math.cos(a) - uz * Math.sin(a), ux * Math.sin(a) + uz * Math.cos(a)];
        const at = ground(me.x + vx * d, me.z + vz * d);
        if (!at || breathOver(bot as never, at, 1.5) || !lineClear(at)) continue;
        options.push({ at, clear: Math.min(99, ...clouds.map((c) => Math.hypot(c.position.x - at.x, c.position.z - at.z) - cloudRadius(c))) });
      }
    }
    options.sort((a, b) => b.clear - a.clear);
    if (options.length) return options[0]!.at;
  }
  return undefined;
}

/** The dragon's health as the server last sent it (entity data 9), out of 200. */
function dragonHealth(dragon: Entity): number | undefined {
  const md = (dragon as unknown as { metadata?: unknown[] }).metadata;
  const v = Array.isArray(md) ? md[9] : undefined;
  return typeof v === 'number' ? v : undefined;
}

/** The top of the bedrock fountain in the middle of the island, where the dragon perches. */
function fountain(ctx: SkillContext): Vec3 | undefined {
  const { bot, mcData } = ctx;
  const id = mcData.blocksByName.bedrock!.id;
  const found = bot.findBlocks({ matching: id, maxDistance: 96, count: 64 }).filter((p) => Math.abs(p.x) <= 3 && Math.abs(p.z) <= 3);
  if (!found.length) return undefined;
  return found.reduce((a, b) => (b.y > a.y ? b : a));
}

/**
 * A spot `radius` blocks from the fountain, as near the bot's own bearing as it can be, that is
 * not under the dragon's breath and can be walked to in a straight line without going through
 * any. Undefined when every way is covered.
 */
export function ringSpot(bot: { entity: { position: Vec3 }; entities: Record<string, Entity> }, top: Vec3, radius: number): Vec3 | undefined {
  const me = bot.entity.position;
  const base = Math.hypot(me.x - top.x, me.z - top.z) > 1 ? Math.atan2(me.z - top.z, me.x - top.x) : 0;
  for (const step of [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6]) {
    const a = base + (step * Math.PI) / 6;
    const spot = new Vec3(top.x + Math.cos(a) * radius, me.y, top.z + Math.sin(a) * radius);
    if (!breathOver(bot as never, spot, 1.5) && clearLine(bot as never, me, spot)) return spot;
  }
  return undefined;
}

/**
 * fightDragon(): wait beside the fountain in the middle of the island; when the dragon comes down to
 * perch, hit it (a sword swing at full strength each time), and shoot it with a bow when it flies
 * within range. Moves out of its purple breath. Stops when the dragon is dead or health is low.
 */
export async function fightDragon(ctx: SkillContext): Promise<string> {
  const { bot } = ctx;
  inEnd(ctx);
  const off = [await offArrivalPlatform(ctx), await offOwnTower(ctx)].filter(Boolean).join('; ');
  // Just through the portal, the dragon may not be in sight yet: a late-chain bot called this 0.2 s
  // after it got there and was told "the dragon is gone (dead?)".
  await waitFor(ctx, () => entities(ctx, 'ender_dragon').length > 0, 5000);
  const found = fountain(ctx);
  const top = found ?? new Vec3(0, 64, 0);
  let hits = 0;
  let shots = 0;
  let note = '';
  try {
    await equipBest(ctx, 'weapon');
  } catch {
    /* fists */
  }
  let lastSwing = 0;
  let closest = Infinity;
  let headSide = 1;
  let headTries = 0;
  let healthAtTry: number | undefined;
  let headHits = 0;
  let bodyHits = 0;
  let bodyFrom: number | undefined;
  let pitLogged = false;
  let retreats = 0;
  let lastPhase: number | undefined;
  const seenClouds = new Map<number, number | undefined>();
  // Its fireballs (see FireballWatch; 6 of 10 strafes that ended in sight hit bench bots standing
  // to shoot): the draw put down and a step off its line, as a player sidesteps one.
  const watch = new FireballWatch(bot);
  let dodges = 0;
  let flameLogged: number | undefined;
  // This loop steps out of the breath itself; the reflex only steps in if it doesn't. And it keeps
  // under the perched dragon's middle or out of reach of its head itself (the dragon-head reflex).
  const release = claim(bot, 'breath');
  const releaseHead = claim(bot, 'dragon-head');
  // Walking somewhere else: stop at the edge of a cloud rather than walk through it. Not at once
  // for a walk that sets off within that margin of one (it would stop before its first step, and
  // the step out of the breath below only takes the bot to 0.8 from it).
  const intoBreath = () => {
    const startedIn = breathAt(bot, 1);
    return () => (!startedIn && breathAt(bot, 1) ? "the dragon's breath is in the way" : undefined);
  };
  // Where it sits on the fountain: its middle a block over the top bedrock (where it is, if no
  // fountain was found). Some perches it sits level with the top bedrock instead: coming down, it is
  // planned for there, the lower, where the pit round the pillar is no longer below its head and neck
  // (a bench bot waiting 4 blocks out in the pit for a dragon coming down was hit by its head as it
  // sat down level with the bedrock, and twice more getting out of the way).
  const perchY = found ? found.y + 1 : Infinity;
  const lowPerchY = found ? found.y : Infinity;
  let lastHp = bot.health;
  let whyLogged = 0;
  let phaseSince = Date.now();
  try {
    while (timeLeft(ctx) > 6000) {
      checkAbort(ctx);
      const dragon = entities(ctx, 'ender_dragon')[0];
      if (!dragon) {
        note = '; the dragon is gone (dead?)';
        break;
      }
      if (bot.health <= 10) {
        // As a player does: back well off the fountain, out of any breath, eat, and wait there for the
        // health to come back (it does with food at 18 or more), then go back in.
        retreats++;
        const me = bot.entity.position;
        const off = Math.hypot(me.x - top.x, me.z - top.z);
        if (off < 20 || breathAt(bot, 1.5)) {
          const k = off > 1 ? 24 / off : 0;
          const spot = off > 1 ? new Vec3(top.x + (me.x - top.x) * k, me.y, top.z + (me.z - top.z) * k) : top.offset(24, 0, 0);
          await gotoGoal(ctx, new goals.GoalNearXZ(Math.round(spot.x), Math.round(spot.z), 2), 8000).catch(() => {});
        }
        const until = Date.now() + Math.min(45_000, timeLeft(ctx) - 8000);
        while (Date.now() < until && bot.health < 16) {
          checkAbort(ctx);
          if (bot.food < 20 && bestFood(ctx)) await eat(ctx).catch(() => {});
          else if (bot.food < 18) break; // nothing to eat: no healing to wait for
          const cloud = breathAt(bot, 1.5);
          if (cloud) {
            const away = outOfCloud(bot, cloud, 3);
            await gotoGoal(ctx, new goals.GoalNearXZ(Math.round(away.x), Math.round(away.z), 1), 4000).catch(() => {});
          }
          await sleepCtx(ctx, 500);
        }
        if (bot.health < 12) {
          note = `; backed off with health ${Math.round(bot.health)}/20${bot.food < 18 && !bestFood(ctx) ? ' and nothing to eat' : ''}`;
          break;
        }
        await equipBest(ctx, 'weapon').catch(() => {});
        continue;
      }
      const me = bot.entity.position;
      // Its breath leaves clouds that hurt (the one it breathes while perched is 10 blocks across):
      // step out of them, well clear of the edge. Not too wide a margin: the spot to hit its head
      // from while it breathes is 1.5 blocks from the edge of the flame.
      const cloud = breathAt(bot, 0.8);
      if (cloud) {
        const away = outOfCloud(bot, cloud, 3);
        await gotoGoal(ctx, new goals.GoalNearXZ(Math.round(away.x), Math.round(away.z), 1), 4000).catch(() => {});
        continue;
      }
      const d = dragon.position;
      const inc = watch.take();
      if (inc) {
        const spot = dodgeSpot(bot, inc.dir, 6);
        log.debug(`fightDragon: fireball fired from ${fmt(inc.from.floored())} at ${fmt(me.floored())}: ${spot ? `sidestep to ${fmt(spot.floored())}` : 'nowhere to step to'}`);
        if (spot) {
          dodges++;
          await gotoGoal(ctx, new goals.GoalNearXZ(Math.floor(spot.x), Math.floor(spot.z), 1), 2500, { stopIf: intoBreath() }).catch(() => {});
          await equipBest(ctx, 'weapon').catch(() => {});
          await watch.holdUntilLanded(ctx, inc.at);
        }
        continue;
      }
      closest = Math.min(closest, d.distanceTo(me));
      const low = Math.hypot(d.x - top.x, d.z - top.z) < 8 && d.y < top.y + 6;
      // The game tells clients its phase: its head only hurts while it isn't sitting (landing,
      // taking off, charging). Low over the fountain but not sitting: keep well clear of it.
      const phase = dragonPhase(dragon);
      if (phase !== lastPhase) {
        phaseSince = Date.now();
        log.debug(`fightDragon: dragon phase ${lastPhase ?? '-'} -> ${phase ?? '?'} at ${fmt(d.floored())}, bot ${Math.round(Math.hypot(me.x - d.x, me.z - d.z))} blocks off`);
        lastPhase = phase;
      }
      const perched = phase !== undefined ? SITTING.has(phase) : low;
      // Coming down onto the perch: right under where it will sit (beside the pillar) is safe, its head
      // and neck coming down round it. In there while it is still well out, or from anywhere in the
      // pit; not over the rim with it near (its head, ahead of it as it came in, hit a bench bot
      // walking in 4 blocks from the fountain): keep clear then, and go in once it sits.
      const landing = phase === LANDING && (found ? landingPlan(me, d, top) : Math.hypot(d.x - top.x, d.z - top.z) >= 20);
      // Taking off from the perch: its head goes up and away, and its wings sweep a box from 2 below
      // its middle up, over the pit floor (feet a block below the ground round it) but not over the
      // ground round the pit. Stay in the pit till it is off (bench bots climbing out as it rose were
      // hit by a wing).
      if (phase === TAKEOFF && found !== undefined && me.y <= top.y - 2.5 && Math.hypot(me.x - (top.x + 0.5), me.z - (top.z + 0.5)) < 2.6) {
        await sleepCtx(ctx, 150);
        continue;
      }
      if ((low && !perched && !landing) || phase === CHARGING || (phase === LANDING && !landing && Math.hypot(me.x - d.x, me.z - d.z) < 12)) {
        const near = Math.hypot(me.x - d.x, me.z - d.z);
        if (near < 12) {
          // Out from the fountain (taking off), or sideways off its line (charging).
          const off = Math.hypot(me.x - top.x, me.z - top.z) || 1;
          const away =
            phase === CHARGING
              ? sidestep(me, d, 6)
              : new Vec3(top.x + ((me.x - top.x) / off) * 16, me.y, top.z + ((me.z - top.z) / off) * 16);
          await gotoGoal(ctx, new goals.GoalNearXZ(Math.round(away.x), Math.round(away.z), 2), 3000, { stopIf: intoBreath() }).catch(() => {});
          continue;
        }
      }
      if (perched || landing) {
        // As a player does, with vanilla reach (3 blocks from the eye to the box of the part hit):
        // the head takes full damage, the rest of it a quarter plus one, but the head and neck hurt
        // whoever they touch, and the head is out of reach from anywhere they don't. Stand in the
        // empty exit portal under the perch, a block below the ground round it and below them
        // whichever way it turns, and hit its body overhead; the head only from a spot clear of them.
        // Which way it faces: the flame cloud shows it while it breathes; otherwise a guess from its
        // yaw, and if a few head hits do nothing, the other way.
        const flame = flameDir(bot, d, phase, seenClouds);
        if (flame && flameLogged !== flame.id) {
          flameLogged = flame.id;
          const guess = Math.atan2(Math.cos(dragon.yaw), Math.sin(dragon.yaw));
          const seen = Math.atan2(flame.dir.z, flame.dir.x);
          log.debug(`fightDragon: flame cloud ${Math.round((Math.abs(((seen - guess + 3 * Math.PI) % (2 * Math.PI)) - Math.PI) * 180) / Math.PI)} deg off the yaw's head guess`);
        }
        const yawDir = headDir(dragon.yaw);
        const fwd = flame ? flame.dir : headSide !== 0 ? { x: yawDir.x * headSide, z: yawDir.z * headSide } : undefined;
        // Coming down: where it will sit, over the fountain; sitting: where it is, no higher than that.
        const dd = landing && found ? new Vec3(top.x + 0.5, lowPerchY, top.z + 0.5) : new Vec3(d.x, Math.min(d.y, perchY), d.z);
        // The way it faces is fixed while it breathes (the flame shows it), 10 s; otherwise it turns
        // to face a player near it, and only right under its middle is out of its head's way. Under
        // it again before the 10 s are up.
        const facingFixed = phase === 5 && flame !== undefined && Date.now() - phaseSince < 8000;
        const parts = fwd ? dragonParts(dd, fwd, true) : undefined;
        const body: Box = parts?.body ?? { min: new Vec3(dd.x - 2, dd.y, dd.z - 2), max: new Vec3(dd.x + 2, dd.y + 3, dd.z + 2) };
        const eye = me.offset(0, 1.62, 0);
        const part = landing ? undefined : partInReach(eye, { head: parts?.head, body });
        const under = clearOfHead(me, dd, 0.05);
        const safe = under || (facingFixed && part === 'head' && parts !== undefined && !touched(me, parts, 0.3));
        // Where the bot is from it: how far ahead of it (its head side) and to the side.
        const r = Math.hypot(me.x - dd.x, me.z - dd.z);
        const rel = fwd ? { along: (me.x - dd.x) * fwd.x + (me.z - dd.z) * fwd.z, side: (me.z - dd.z) * fwd.x - (me.x - dd.x) * fwd.z } : undefined;
        const ahead = rel !== undefined && rel.along > 0 && Math.abs(rel.side) < 4.5;
        const hurt = bot.health < lastHp - 1.5;
        lastHp = bot.health;
        if (hurt) {
          log.debug(
            `fightDragon: hurt to ${bot.health.toFixed(1)} at ${fmt(me.floored())} (phase ${phase}, dragon at ${fmt(d.floored())}), ${r.toFixed(1)} blocks from its middle${rel ? `, ${rel.along.toFixed(1)} ahead of it and ${rel.side.toFixed(1)} to the side` : ''}${parts && touched(me, parts, 0) ? ', in its head or neck' : ''}${under ? ', under it' : ''}`,
          );
        }
        // Out from under it and in its head's way: sideways out of its line at once if ahead of it
        // (straight back would keep the bot in it), else back. When it got the bot, or while it
        // scans (it turns to face whoever is near, so its head comes round onto a player 3 to 8
        // blocks off, and its next flame lands 4 to 14 blocks ahead of it): well out, 15 blocks,
        // then in again once it stops turning (attacking, then breathing for 10 s). From close in
        // (under 5.5 blocks) in is quicker out of its reach than out.
        if (!under && !landing && r >= 2 && ((hurt && r < 10) || (phase === 6 && r >= 5.5 && r < 15))) {
          const s = rel && rel.side >= 0 ? 1 : -1;
          const away =
            ahead && fwd
              ? new Vec3(me.x - fwd.z * s * (6 - Math.abs(rel!.side)) + fwd.x * 2, me.y, me.z + fwd.x * s * (6 - Math.abs(rel!.side)) + fwd.z * 2)
              : new Vec3(dd.x + ((me.x - dd.x) / r) * (phase === 6 ? 16 : Math.min(16, r + 4)), me.y, dd.z + ((me.z - dd.z) / r) * (phase === 6 ? 16 : Math.min(16, r + 4)));
          if (hurt || Date.now() - whyLogged > 2000) {
            whyLogged = Date.now();
            log.debug(`fightDragon: out of its head's way (${hurt ? 'hurt' : 'it is turning to face the bot'}): ${ahead ? 'sideways' : 'back'} to ${fmt(away.floored())}`);
          }
          await gotoGoal(ctx, new goals.GoalNearXZ(Math.round(away.x), Math.round(away.z), 1), 3000, { stopIf: intoBreath() }).catch(() => {});
          continue;
        }
        if (!under && !landing && phase === 6 && r >= 15) {
          await sleepCtx(ctx, 200);
          continue;
        }
        const b = part === 'head' ? parts!.head : body;
        const aim = part ? aimPoint(eye, b, (from, to) => clearSight(bot, from, to)) : undefined;
        if (part && aim && safe && !breathAt(bot, 0.5)) {
          if (Date.now() - lastSwing > 650) {
            const mid = b.min.plus(b.max).scaled(0.5);
            await abortable(ctx, bot.lookAt(aim, true));
            const before = dragonHealth(dragon);
            // Each part is its own entity: the dragon's id plus one for the head, three for the body.
            // Given where it is, so the sweep guard sees what an enderman beside it would catch.
            const hit = { id: dragon.id + (part === 'head' ? 1 : 3), name: 'ender_dragon', position: new Vec3(mid.x, b.min.y, mid.z), width: b.max.x - b.min.x, height: b.max.y - b.min.y, isValid: true };
            bot.attack(hit as unknown as Entity);
            lastSwing = Date.now();
            hits++;
            if (part === 'head') {
              headHits++;
              headTries++;
              if (headTries % 4 === 0) {
                const now = dragonHealth(dragon);
                // Hits that do nothing: the head is the other way (unless the flame showed which way).
                if (!flame && now !== undefined && healthAtTry !== undefined && now >= healthAtTry) headSide = headSide === 1 ? -1 : 0;
                healthAtTry = now;
              }
            } else {
              bodyHits++;
              if (before !== undefined) bodyFrom ??= before;
            }
          }
          await sleepCtx(ctx, 100);
          continue;
        }
        const spot = perchSpot(bot, dd, fwd, landing ? 6 : phase, { facingFixed });
        if (Date.now() - whyLogged > 2000) {
          whyLogged = Date.now();
          log.debug(
            `fightDragon: perched (phase ${phase}${facingFixed ? ', facing fixed' : ''}) ${Math.hypot(me.x - dd.x, me.z - dd.z).toFixed(1)} blocks from its middle at ${fmt(me.floored())}: no hit (${[!part && 'nothing in reach', part && !aim && `no clear line to its ${part}`, !safe && 'not out of its head\'s way', breathAt(bot, 0.5) && 'in breath'].filter(Boolean).join(', ') || 'swing not ready'}); spot ${spot ? `${fmt(spot.at)} (${spot.part}${spot.under ? ', under' : ''})` : 'none'}`,
          );
        }
        if (!spot) {
          // Nowhere in reach out of harm (breath over the pit, say): wait outside it, as players do,
          // and go back in once it clears.
          if (Math.hypot(me.x - d.x, me.z - d.z) < 12) {
            const cloud = breathAt(bot, 6);
            const off = Math.hypot(me.x - d.x, me.z - d.z) || 1;
            const away = cloud ? outOfCloud(bot, cloud, 4) : new Vec3(me.x + ((me.x - d.x) / off) * 6, me.y, me.z + ((me.z - d.z) / off) * 6);
            await gotoGoal(ctx, new goals.GoalNearXZ(Math.round(away.x), Math.round(away.z), 1), 3000).catch(() => {});
          }
          await sleepCtx(ctx, 250);
          continue;
        }
        if (spot.at.floored().equals(me.floored())) {
          // There, but not yet steady in reach (still stepping in, or it shifted on the perch).
          await sleepCtx(ctx, 150);
          continue;
        }
        if (spot.under && !pitLogged) {
          pitLogged = true;
          log.debug(`fightDragon: into the pit under the perch at ${fmt(spot.at)} to hit its ${spot.part} (dragon at ${fmt(d.floored())})`);
        }
        const from = me.clone();
        // Walks go round its head and neck (a path cost) as they are when the walk starts: one that
        // set off before it turned is planned again. One that gets the bot hit stops there, for the
        // step out of its head's way above (a late chain's bot walking in took three of its hits in
        // 2 s before its walk stopped for the breath).
        const yaw0 = dragon.yaw;
        const hp0 = bot.health;
        const breathStop = intoBreath();
        const stopIf = () =>
          breathStop() ?? (Math.abs(Math.atan2(Math.sin(dragon.yaw - yaw0), Math.cos(dragon.yaw - yaw0))) > 0.35 ? 'it turned' : bot.health < hp0 - 1.5 ? 'hit' : undefined);
        if (fwd) {
          const toMe = Math.atan2(me.z - dd.z, me.x - dd.x);
          const head = Math.atan2(fwd.z, fwd.x);
          log.debug(`fightDragon: walk in from ${r.toFixed(1)} out, its head (by its yaw) ${Math.round((Math.abs(((toMe - head + 3 * Math.PI) % (2 * Math.PI)) - Math.PI) * 180) / Math.PI)} deg off the way to the bot (phase ${phase})`);
        }
        const walked = await gotoGoal(ctx, new goals.GoalBlock(spot.at.x, spot.at.y, spot.at.z), 5000, { stopIf }).then(
          () => 'there',
          (err) => {
            if (/it turned/.test((err as Error).message)) return 'turned';
            log.debug(`fightDragon: walk to ${fmt(spot.at)} stopped: ${(err as Error).message}`);
            return 'stopped';
          },
        );
        // No way in, and where it stands its head can reach: off out of its reach, as a player would.
        if (walked === 'stopped' && bot.entity.position.distanceTo(from) < 0.5 && !clearOfHead(bot.entity.position, dd, 0.05) && Math.hypot(me.x - d.x, me.z - d.z) < 10) {
          const off = Math.hypot(me.x - d.x, me.z - d.z) || 1;
          const away = new Vec3(d.x + ((me.x - d.x) / off) * 10, me.y, d.z + ((me.z - d.z) / off) * 10);
          await gotoGoal(ctx, new goals.GoalNearXZ(Math.round(away.x), Math.round(away.z), 1), 3000).catch(() => {});
        }
        continue;
      }
      // Flying: shoot it, leading it, while it is in range (a full-strength arrow carries a long way);
      // otherwise wait a little way off the fountain.
      if (launcher(ctx)?.item === 'bow' && d.distanceTo(me) < 64 && Date.now() - lastSwing > 1200) {
        // A fireball fired while the bow is drawn puts the draw down (the step out of its way first).
        if (await shootMoving(watch.draw(ctx), dragon, new Vec3(0, 2, 0)).catch(() => false)) shots++;
        lastSwing = Date.now();
        try {
          await equipBest(ctx, 'weapon');
        } catch {
          /* fists */
        }
        continue;
      }
      // Not right by the fountain: when it lands there it breathes over everything in front of it.
      // Its fireballs leave clouds where they land, often where the bot stood: go round them.
      const off = Math.hypot(me.x - top.x, me.z - top.z);
      if (off > 16 || off < 11) {
        const spot = ringSpot(bot, top, 13);
        if (spot) await gotoGoal(ctx, new goals.GoalNearXZ(Math.round(spot.x), Math.round(spot.z), 2), 6000, { stopIf: intoBreath() }).catch(() => {});
      }
      await sleepCtx(ctx, 250);
    }
  } finally {
    watch.dispose();
    release();
    releaseHead();
  }
  const left = entities(ctx, 'ender_dragon')[0];
  const hp = left ? dragonHealth(left) : undefined;
  const came = Number.isFinite(closest) ? `; it came within ${Math.round(closest)} blocks` : '';
  const backed = retreats ? `; backed off to heal ${retreats} time${retreats > 1 ? 's' : ''}` : '';
  const where = hits ? ` (${headHits} on its head, ${bodyHits} on its body)` : '';
  const stepped = dodges ? `; stepped out of the way of ${dodges} fireball${dodges > 1 ? 's' : ''}` : '';
  if (bodyHits >= 8 && bodyFrom !== undefined && hp !== undefined && Number(hp) >= bodyFrom && !headHits) log.debug(`fightDragon: ${bodyHits} body hits and its health never went down from ${bodyFrom}`);
  return `${off ? `${off[0]!.toUpperCase()}${off.slice(1)}; then: ` : ''}Fought the dragon at the fountain ${fmt(top)}: ${hits} swings${where}, ${shots} shots${hp !== undefined ? `; its health ${Math.round(Number(hp))}/200` : ''}${came}${stepped}${backed}${note}`;
}

export const END_SKILLS: SkillDef[] = [
  {
    name: 'destroyCrystals',
    signature: 'destroyCrystals()',
    description: 'In the End: shoot the end crystals off the pillars with a bow (or snowballs or eggs), from well back; reports caged ones.',
    keywords: ['end', 'crystal', 'pillar', 'shoot', 'bow', 'dragon', 'heal'],
    source: 'base',
    run: (ctx) => destroyCrystals(ctx),
  },
  {
    name: 'fightDragon',
    signature: 'fightDragon()',
    description: 'In the End: wait by the fountain and hit the dragon when it perches there (shoot it with a bow when it flies near); dodges its breath; at low health backs off, eats and heals, then goes in again.',
    keywords: ['dragon', 'fight', 'kill', 'end', 'perch', 'fountain'],
    source: 'base',
    run: (ctx) => fightDragon(ctx),
  },
];
