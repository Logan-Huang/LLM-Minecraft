import type { Block } from 'prismarine-block';
import type { Entity } from 'prismarine-entity';
import { Vec3 } from 'vec3';
import pathfinderPkg from 'mineflayer-pathfinder';
import { haltBot } from '../bot/halt.js';
import { slowDigsBarred, withSlowDigs } from '../bot/slowDigs.js';
import { refreshScaffolding } from '../bot/scaffold.js';
import { log } from '../log/logger.js';
import { headUnderWater, isWaterBlock, readAir } from '../bot/water.js';
import { countItem, familyOf, normalizeName } from '../bot/inventory.js';
import { feetCell } from '../reflex/senses.js';
import { crouchForHeat } from '../bot/heat.js';
import type { Bot } from 'mineflayer';
import { SkillError, type SkillContext } from './types.js';

const { goals } = pathfinderPkg;
type Goal = InstanceType<typeof goals.GoalNear> | InstanceType<typeof goals.GoalXZ> | object;

export function checkAbort(ctx: SkillContext): void {
  if (ctx.signal.aborted) {
    const r = ctx.signal.reason;
    throw r instanceof Error ? r : new Error(typeof r === 'string' && r ? `Action stopped: ${r}` : 'Action stopped');
  }
}

export const timeLeft = (ctx: SkillContext) => ctx.deadline - Date.now();

/**
 * Run a walk that stops early, without failing, once `stop()` holds (checked four times a second):
 * a mob worth fighting came close, say, and the caller's fight loop takes it from there, as a
 * player turns to face one rather than walk on being shot at.
 */
export async function walkUntil(ctx: SkillContext, stop: () => boolean, walk: (c: SkillContext) => Promise<unknown>): Promise<void> {
  if (stop()) return;
  const ac = new AbortController();
  const pass = () => ac.abort(ctx.signal.reason);
  if (ctx.signal.aborted) pass();
  else ctx.signal.addEventListener('abort', pass, { once: true });
  const timer = setInterval(() => {
    if (!ac.signal.aborted && stop()) ac.abort(new SkillError('stopped walking: something to deal with came close'));
  }, 250);
  try {
    await walk({ ...ctx, signal: ac.signal });
  } catch (err) {
    if (ctx.signal.aborted || !ac.signal.aborted) throw err;
    haltBot(ctx.bot);
  } finally {
    clearInterval(timer);
    ctx.signal.removeEventListener('abort', pass);
  }
}

/** Await `p`, but reject as soon as the action is stopped (running `onAbort` to halt the bot). */
/**
 * Like abortable(), but also gives up after `ms` (calling onStop either way). `extend`, asked when
 * the time is up, can give more ms to wait first (0 or less: give up now).
 */
export function abortableWithin<T>(ctx: SkillContext, p: Promise<T>, ms: number, what: string, onStop?: () => void, extend?: () => number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    const fire = () => {
      const more = extend?.() ?? 0;
      if (more > 0) {
        timer = setTimeout(fire, more);
        return;
      }
      try {
        onStop?.();
      } catch {
        /* best effort */
      }
      reject(new SkillError(`${what} took longer than ${Math.round(ms / 1000)}s`));
    };
    timer = setTimeout(fire, Math.max(0, ms));
  });
  p.catch(() => {});
  return Promise.race([abortable(ctx, p, onStop), timeout]).finally(() => clearTimeout(timer));
}

export function abortable<T>(ctx: SkillContext, p: Promise<T>, onAbort?: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const handler = () => {
      try {
        onAbort?.();
      } catch {
        /* best effort */
      }
      const r = ctx.signal.reason;
      reject(r instanceof Error ? r : new Error(typeof r === 'string' && r ? `Action stopped: ${r}` : 'Action stopped'));
    };
    if (ctx.signal.aborted) {
      p.catch(() => {});
      handler();
      return;
    }
    ctx.signal.addEventListener('abort', handler, { once: true });
    p.then(
      (v) => {
        ctx.signal.removeEventListener('abort', handler);
        resolve(v);
      },
      (e) => {
        ctx.signal.removeEventListener('abort', handler);
        reject(e);
      },
    );
  });
}

export function sleepCtx(ctx: SkillContext, ms: number): Promise<void> {
  return abortable(ctx, new Promise<void>((r) => setTimeout(r, ms)));
}

export function stopMotion(ctx: SkillContext): void {
  haltBot(ctx.bot);
}

const STUCK_MS = 20_000;

/** Steps under water in a row that a route may take: about 5 s of swimming, with breath to turn back. */
export const MAX_UNDERWATER_STEPS = 10;

/**
 * The longest run of steps on a planned path with the head under water (the cell over each step's
 * feet holds water). The pathfinder knows nothing of breath: it took a bot up a flooded shaft for a
 * tree, with no air for longer than the breath lasted, and the bot drowned.
 */
export function longestUnderwater(bot: Pick<Bot, 'blockAt'>, path: Array<{ x: number; y: number; z: number }>): number {
  let run = 0;
  let longest = 0;
  // Water at head height with air right over it is a swim at the surface (the feet sit in the top
  // water block while it floats): it can breathe there. A bot respawned at sea refused every way
  // to land when those counted.
  const air = (b: { name?: string } | null) => !b || /^(air|cave_air|void_air)$/.test(b.name ?? '');
  for (const n of path) {
    const x = Math.floor(n.x);
    const y = Math.floor(n.y);
    const z = Math.floor(n.z);
    if (isWaterBlock(bot.blockAt(new Vec3(x, y + 1, z))) && !air(bot.blockAt(new Vec3(x, y + 2, z)))) longest = Math.max(longest, ++run);
    else run = 0;
  }
  return longest;
}

export { headUnderWater } from '../bot/water.js';

/**
 * Open water ahead on the way to `to`, and where to climb out on the far side: the first column
 * along the line within 6 blocks with water at the top (something to stand or swim in over it),
 * the bank where that surface ends (up to `maxBlocks` on), and a spot on it level with the surface
 * or one block over it, as far to either side as 3 blocks. The pathfinder never jumps out of water
 * onto a bank, so it has no way across a lake whose banks stand over the water: recording 47's bot,
 * sent to sheep across one, went down into it and along the bottom, five times out of air.
 */
export function lakeCrossing(
  bot: Pick<Bot, 'blockAt' | 'entity'>,
  to: Vec3,
  maxBlocks = 48,
): { surfaceY: number; start: number; width: number; exit: Vec3 } | undefined {
  const from = bot.entity.position;
  const dist = Math.hypot(to.x - from.x, to.z - from.z);
  if (dist < 3) return undefined;
  const hx = (to.x - from.x) / dist;
  const hz = (to.z - from.z) / dist;
  const at = (x: number, y: number, z: number) => bot.blockAt(new Vec3(x, y, z));
  const open = (b: ReturnType<typeof at>) => !b || (b.boundingBox === 'empty' && !isWaterBlock(b) && b.name !== 'lava');
  const solid = (b: ReturnType<typeof at>) => !!b && b.boundingBox === 'block';
  const y0 = Math.floor(from.y);
  const col = (k: number, side = 0) => [Math.floor(from.x + hx * k - hz * side), Math.floor(from.z + hz * k + hx * side)] as const;
  let surfaceY: number | undefined;
  let start = -1;
  const far = Math.min(maxBlocks, dist + 6);
  for (let k = 0; k <= far; k += 0.5) {
    const [x, z] = col(k);
    if (surfaceY === undefined) {
      if (k > 6) return undefined;
      // From up to three blocks over the feet, through water all the way up: a bot that went down
      // into the lake before its walk was turned down as too far under water is under the surface
      // (a stronghold run's bot, at y 60 under a surface at 62, ten calls running).
      for (let y = y0 + 3; y >= y0 - 4; y--) {
        if (y > y0 + 1 && !(k === 0 || k === 0.5)) continue;
        if (y > y0 + 1 && ![...Array(y - y0 - 1).keys()].every((i) => isWaterBlock(at(x, y0 + 1 + i, z)))) continue;
        if (isWaterBlock(at(x, y, z)) && open(at(x, y + 1, z))) {
          surfaceY = y;
          start = k;
          break;
        }
      }
      continue;
    }
    if (isWaterBlock(at(x, surfaceY, z)) && open(at(x, surfaceY + 1, z))) continue;
    // The far bank: somewhere to stand on it, out of the water, that a swimmer can climb onto.
    for (const side of [0, 1, -1, 2, -2, 3, -3]) {
      for (const step of [0, 1]) {
        const [ex, ez] = col(k + step, side);
        for (const y of [surfaceY + 1, surfaceY + 2]) {
          if (solid(at(ex, y - 1, ez)) && open(at(ex, y, ez)) && open(at(ex, y + 1, ez))) {
            return { surfaceY, start, width: Math.round(k - start), exit: new Vec3(ex, y, ez) };
          }
        }
      }
    }
    return undefined;
  }
  return undefined;
}

/**
 * Swim across open water at the surface to the far bank, as a player does: look across, hold
 * forward, and jump to keep the head above water and to climb out at the bank. Says how it went, or
 * undefined when there is no such crossing on the way to `to` (see lakeCrossing).
 */
export async function swimAcross(ctx: SkillContext, to: Vec3, maxMs = 40_000): Promise<string | undefined> {
  const { bot } = ctx;
  const plan = lakeCrossing(bot, to);
  if (!plan) return undefined;
  const aim = plan.exit.offset(0.5, 0, 0.5);
  const flat = (p: Vec3) => Math.hypot(aim.x - p.x, aim.z - p.z);
  const started = Date.now();
  const until = started + Math.min(maxMs, timeLeft(ctx) - 2000, 8000 + plan.width * 1500 + plan.start * 600);
  let best = flat(bot.entity.position);
  let bestAt = Date.now();
  const inWater = () => (bot.entity as unknown as { isInWater?: boolean }).isInWater === true;
  stopMotion(ctx);
  try {
    while (Date.now() < until) {
      checkAbort(ctx);
      const p = bot.entity.position;
      const d = flat(p);
      if (d <= 1.3 && bot.entity.onGround && !inWater()) {
        return `Swam across ${plan.width} blocks of water at the surface to the bank at ${plan.exit} in ${((Date.now() - started) / 1000).toFixed(1)}s`;
      }
      if (d < best - 0.7) {
        best = d;
        bestAt = Date.now();
      } else if (Date.now() - bestAt > 4000) {
        throw new SkillError(`no headway swimming to the bank at ${plan.exit} (${d.toFixed(1)} blocks off, at ${p.floored()})`);
      }
      await bot.lookAt(new Vec3(aim.x, p.y + 1.62, aim.z), true);
      bot.setControlState('forward', true);
      bot.setControlState('sprint', false);
      const collided = (bot.entity as unknown as { isCollidedHorizontally?: boolean }).isCollidedHorizontally === true;
      bot.setControlState('jump', inWater() || headUnderWater(bot as Bot) || (collided && d < 3));
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new SkillError(`the swim to the bank at ${plan.exit} took too long (at ${bot.entity.position.floored()})`);
  } finally {
    bot.setControlState('forward', false);
    bot.setControlState('jump', false);
  }
}

/**
 * Swim at the surface straight over to `stand` (the cell for the feet on a bank), however far, as a
 * player crosses the sea without a boat: look at it, hold forward, jump to keep the head up and to
 * climb out. Done once out of the water on the ground, at `stand` or on land met on the way (then the
 * walk goes on from there); fails when no headway is made for 4 s. The pathfinder's way over open
 * water goes down under it, and the walk refuses a long swim under water (see gotoGoal). Up against
 * a bank with no headway for 1.5 s, it calls `atBank` (twice at most), which may cut a step into it
 * (see swimAshore) and says whether it did.
 */
export async function swimOver(ctx: SkillContext, stand: Vec3, maxMs: number, atBank?: () => Promise<boolean>): Promise<string> {
  const { bot } = ctx;
  const aim = stand.offset(0.5, 0, 0.5);
  const flat = (p: Vec3) => Math.hypot(aim.x - p.x, aim.z - p.z);
  const inWater = () => (bot.entity as unknown as { isInWater?: boolean }).isInWater === true;
  const started = Date.now();
  const from = bot.entity.position.floored();
  let best = flat(bot.entity.position);
  let bestAt = Date.now();
  let swam = false;
  let cuts = 0;
  stopMotion(ctx);
  try {
    while (Date.now() - started < maxMs) {
      checkAbort(ctx);
      const p = bot.entity.position;
      const d = flat(p);
      swam ||= inWater();
      const out = bot.entity.onGround && !inWater();
      const took = `${Math.round(Math.hypot(p.x - from.x, p.z - from.z))} blocks in ${((Date.now() - started) / 1000).toFixed(1)}s`;
      if (out && d <= 1.3) return `swam over to ${stand} (${took})`;
      if (out && swam && d > 3) return `landed at ${p.floored()} on the way to ${stand}, ${Math.round(d)} blocks short (${took})`;
      const collided = (bot.entity as unknown as { isCollidedHorizontally?: boolean }).isCollidedHorizontally === true;
      if (d < best - 0.7) {
        best = d;
        bestAt = Date.now();
      } else if (atBank && cuts < 2 && swam && collided && inWater() && !headUnderWater(bot as Bot) && Date.now() - bestAt > 1500) {
        // Up against a bank it can't get out over: the caller may cut a step into it, the bot held
        // up at the surface while it digs.
        cuts++;
        bot.setControlState('forward', false);
        bot.setControlState('jump', true);
        if (await atBank()) {
          best = flat(bot.entity.position);
          bestAt = Date.now();
        }
        continue;
      } else if (Date.now() - bestAt > 4000) {
        throw new SkillError(`no headway swimming over to ${stand} (${d.toFixed(1)} blocks off, at ${p.floored()})`);
      }
      await bot.lookAt(new Vec3(aim.x, p.y + 1.62, aim.z), true);
      bot.setControlState('forward', true);
      bot.setControlState('sprint', false);
      bot.setControlState('jump', inWater() || headUnderWater(bot as Bot) || (collided && swam));
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new SkillError(`the swim over to ${stand} took longer than ${Math.round(maxMs / 1000)}s (at ${bot.entity.position.floored()}, ${flat(bot.entity.position).toFixed(0)} blocks off)`);
  } finally {
    bot.setControlState('forward', false);
    bot.setControlState('jump', false);
  }
}

/** Where a goal is, for a straight line to it: its block, its column, or the entity it follows. */
function goalPoint(bot: Bot, goal: Goal): Vec3 | undefined {
  const g = goal as { x?: number; y?: number; z?: number; entity?: { position?: Vec3 } };
  if (g.entity?.position) return g.entity.position;
  if (typeof g.x === 'number' && typeof g.z === 'number') return new Vec3(g.x, typeof g.y === 'number' ? g.y : bot.entity.position.y, g.z);
  return undefined;
}

/** Hold jump until the bot's head is out of the water (or `ms` passes). */
export async function surface(ctx: SkillContext, ms: number): Promise<void> {
  const { bot } = ctx;
  const until = Date.now() + ms;
  bot.setControlState('jump', true);
  try {
    while (headUnderWater(bot) && Date.now() < until && !ctx.signal.aborted) await new Promise((r) => setTimeout(r, 100));
  } finally {
    bot.setControlState('jump', false);
  }
}

/**
 * Punch out fire within reach, as a player does: it goes out at a touch. Fire on netherrack never
 * burns out by itself, and the pathfinder won't walk through it, so a patch of it on a one-block
 * bridge or in a tunnel shuts the way. Returns how many went out.
 */
export async function putOutFire(ctx: SkillContext, reach = 4.5): Promise<number> {
  const { bot, mcData } = ctx;
  const ids = ['fire', 'soul_fire'].map((n) => mcData.blocksByName[n]?.id).filter((x): x is number => x !== undefined);
  const eye = bot.entity.position.offset(0, 1.62, 0);
  const fires = bot
    .findBlocks({ matching: ids, maxDistance: Math.ceil(reach) + 1, count: 16 })
    .filter((p) => eye.distanceTo(p.offset(0.5, 0.5, 0.5)) <= reach)
    .sort((a, b) => eye.distanceTo(a) - eye.distanceTo(b));
  let out = 0;
  for (const p of fires) {
    checkAbort(ctx);
    const b = bot.blockAt(p);
    if (!b || !ids.includes(b.type) || !bot.canDigBlock(b)) continue;
    try {
      await abortableWithin(ctx, bot.dig(b, true), 2000, 'Putting out fire', () => bot.stopDigging());
      out++;
    } catch {
      /* out of sight after all */
    }
  }
  return out;
}

/**
 * How far the bot may drop on purpose: as far as leaves it at 14 health or more (a fall of n blocks
 * costs n - 3), 8 blocks at most; under 5, none worth it.
 */
export function safeDrop(bot: Bot, keep = 11): number {
  const d = Math.min(8, Math.floor(bot.health) - keep);
  return d >= 5 ? d : 0;
}

/**
 * Run `fn` with the pathfinder allowed to drop safeDrop() blocks instead of 3, as
 * a player jumps down a few blocks to the forest floor below a ledge rather than look for stairs.
 * `keep`: the health a drop leaves at the least, plus the 3 a fall takes for nothing.
 */
export async function withDrops<T>(bot: Bot, fn: () => Promise<T>, keep = 11): Promise<T> {
  const m = bot.pathfinder.movements as unknown as { maxDropDown: number } | undefined;
  const d = safeDrop(bot, keep);
  if (!m || d <= m.maxDropDown) return fn();
  const old = m.maxDropDown;
  m.maxDropDown = d;
  try {
    return await fn();
  } finally {
    m.maxDropDown = old;
  }
}

/**
 * On a perch: on the ground, with nothing to stand on within 4 blocks under any side of the block it
 * stands on, nor under that block: every way off is a drop of more than 3 blocks, which the pathfinder
 * never takes (walls at the feet, which a walk can dig through, aside).
 */
export function perched(bot: Bot): boolean {
  if (!bot.entity?.onGround) return false;
  const f = bot.entity.position.floored();
  const open = (p: Vec3) => {
    const b = bot.blockAt(p);
    return Boolean(b && b.boundingBox === 'empty' && b.name !== 'lava' && b.name !== 'water');
  };
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
    for (let k = 1; k <= 4; k++) if (!open(f.offset(dx, -k, dz))) return false;
  }
  for (let k = 2; k <= 4; k++) if (!open(f.offset(0, -k, 0))) return false;
  return true;
}

/** A climb out of the ground under way (no second one from its own steps), or when the last one gave up. */
const climbingOut = new WeakSet<Bot>();
const climbFailedAt = new WeakMap<Bot, number>();

/**
 * Down a hole the bot dug (a shaft for ore, a low tunnel off its foot; see dugIn) with the place it is
 * going to out under the sky and further across than it is deep: up and out first, then over the
 * top, as a player leaves a mine, even to a place well below the hilltop (water down in a valley).
 * Left to the pathfinder, the walk digs on at the bot's own level, and every block dug starts its
 * search over: recording 49's bot, 20 blocks down its iron mine, tunnelled 9 blocks towards water in
 * the valley 35 blocks off in 15 s, then 39 blocks of an explore in 57 s. A goal with no height (a
 * heading) counts as out under the sky. The Overworld only.
 */
async function outOfTheGround(ctx: SkillContext, goal: Goal): Promise<void> {
  const { bot } = ctx;
  if (climbingOut.has(bot) || !/overworld/.test(String(bot.game?.dimension ?? ''))) return;
  if (Date.now() - (climbFailedAt.get(bot) ?? 0) < 60_000 || timeLeft(ctx) < 20_000) return;
  // With a pickaxe only. By hand the walk finds no way through stone at once, and the skills that
  // called it climb out themselves, a few blocks a call (7.5 s a block): started here, the climb ran
  // out a whole call for a block in the cavex test and left the walk none.
  if (!bot.inventory.items().some((i) => i.name.endsWith('_pickaxe'))) return;
  const to = goalPoint(bot, goal);
  if (!to) return;
  const me = bot.entity.position;
  const across = Math.hypot(to.x - me.x, to.z - me.z);
  if (across < 8) return;
  const g = goal as { y?: unknown };
  const heading = typeof g.y !== 'number';
  // Further down than across: that way is down (stairs, a shaft), not up and over.
  if (!heading && me.y - to.y > across) return;
  const { dugIn, skyOver, climbUp } = await import('./progression.js');
  const hole = dugIn(bot);
  if (!hole || hole.depth < 4 || hole.depth > 32 || across < hole.depth) return;
  if (!heading && !skyOver(bot, to)) return;
  climbingOut.add(bot);
  const y0 = me.y;
  try {
    const r = await climbUp(ctx, hole.top + 4).catch((err: Error) => {
      checkAbort(ctx);
      return `could not climb: ${err.message}`;
    });
    log.debug(`gotoGoal: ${hole.depth} blocks down in the ground, ${Math.round(across)} across to (${Math.round(to.x)}, ${Math.round(to.y)}, ${Math.round(to.z)}); out first: ${r}`);
  } finally {
    climbingOut.delete(bot);
  }
  if (bot.entity.position.y - y0 < 2) climbFailedAt.set(bot, Date.now());
}

const climbingDown = new WeakSet<Bot>();
const treeFailedAt = new WeakMap<Bot, number>();

/**
 * High up in a tree (see upATree), with somewhere to go that is off it: down the trunk first (see
 * downFromTree), as a player climbs down before walking off. The pathfinder drops 3 blocks at most and
 * does not climb vines, so from a giant jungle tree's canopy it finds no way, or walks off a branch.
 */
async function downOutOfTree(ctx: SkillContext, goal: Goal): Promise<void> {
  const { bot } = ctx;
  if (climbingDown.has(bot) || Date.now() - (treeFailedAt.get(bot) ?? 0) < 60_000 || timeLeft(ctx) < 20_000) return;
  const { upATree, downFromTree, trunkColumns } = await import('./progression.js');
  // 8 or more up; or 4 or more, standing in the shaft of a trunk dug partway down (a call or two ago).
  const feet = bot.entity.position.floored();
  const inShaft = () => trunkColumns(bot, 0).some((t) => t.x === feet.x && t.z === feet.z && t.y === feet.y - 1);
  const up = upATree(bot) ?? (upATree(bot, 4) && inShaft() ? upATree(bot, 4) : undefined);
  if (!up) return;
  const to = goalPoint(bot, goal);
  if (!to) return;
  const me = bot.entity.position;
  const g = goal as { y?: unknown };
  // Up in the same tree (a log to chop over the head, the next branch): no.
  if (typeof g.y === 'number' && to.y > up.ground + 3 && Math.hypot(to.x - me.x, to.z - me.z) < 8) return;
  climbingDown.add(bot);
  const y0 = me.y;
  let r: string;
  try {
    r = await downFromTree(ctx).catch((err: Error) => {
      checkAbort(ctx);
      return `could not get down: ${err.message}`;
    });
    log.debug(`gotoGoal: up a tree ${up.height} blocks over the ground on the way to (${Math.round(to.x)}, ${Math.round(to.y)}, ${Math.round(to.z)}); down first: ${r}`);
  } finally {
    climbingDown.delete(bot);
  }
  if (y0 - bot.entity.position.y < 2) {
    treeFailedAt.set(bot, Date.now());
    return;
  }
  // Partway down the trunk when the time ran short (a log takes 3 s by hand): stop here, in the shaft,
  // for the next call to dig on. Walking on with what time is left, the pathfinder built back up out
  // of the shaft to the leaves, and the next call started over from the top.
  if (upATree(bot, 4)) throw new SkillError(`${r}; call again to dig on down`);
}

const offColumn = new WeakSet<Bot>();

/**
 * On top of a column one block wide with a drop of 4 or more all round (see onHighColumn), in the
 * Overworld, with somewhere to go off it: down the column first, as a player digs down a pillar
 * before walking on. The pathfinder drops 3 blocks at most, and from such a column it found no way
 * at all: recording 60's bot, on a 13-block column the pathfinder had built out of a river, failed
 * every walk at once, and the tunnel behind travelTo bridged 70 blocks out through the air.
 */
async function downOffColumn(ctx: SkillContext, goal: Goal): Promise<void> {
  const { bot } = ctx;
  if (offColumn.has(bot) || timeLeft(ctx) < 15_000 || !/overworld/.test(String(bot.game?.dimension ?? ''))) return;
  const { onHighColumn, offPillar } = await import('./nether.js');
  if (!onHighColumn(bot)) return;
  const to = goalPoint(bot, goal);
  const me = bot.entity.position;
  // Somewhere on the column itself or just by its top: no.
  if (to && Math.hypot(to.x - me.x, to.z - me.z) < 3 && to.y > me.y - 4) return;
  offColumn.add(bot);
  try {
    const down = await offPillar(ctx, 40).catch((err: Error) => {
      checkAbort(ctx);
      log.debug(`gotoGoal: could not get down the column: ${err.message}`);
      return 0;
    });
    log.debug(`gotoGoal: on a column at ${bot.entity.position.floored()}${to ? ` on the way to (${Math.round(to.x)}, ${Math.round(to.y)}, ${Math.round(to.z)})` : ''}; down ${down} blocks first`);
  } finally {
    offColumn.delete(bot);
  }
}

/**
 * pathfinder.goto, but a search the pathfinder cut short for the tick with no move found yet (a
 * "partial" plan with an empty path) is not taken for the end: the pathfinder goes on with that
 * search on the next ticks, and goto took the empty path for arrival. Recording 69's bot, on the
 * lowest block of a pillar of its own 5 blocks over the fortress floor by a spawner, had every walk
 * to the spawner end so in a tenth of a second ("Found no way there"), for 2 minutes.
 */
function pathGoto(bot: Bot, goal: Goal): Promise<void> {
  return new Promise((resolve, reject) => {
    const fail = (name: string, message: string) => {
      const err = new Error(message);
      err.name = name;
      return err;
    };
    const listening: Array<[string, (...args: never[]) => void]> = [];
    const done = (err?: Error) => {
      for (const [event, fn] of listening) bot.removeListener(event as never, fn as never);
      // On the next turn of the event loop, as goto does: the pathfinder tidies up first.
      setTimeout(() => (err ? reject(err) : resolve()), 0);
    };
    listening.push(
      ['goal_reached', () => done()],
      [
        'path_update',
        ((r: { status?: string; path?: unknown[] }) => {
          if (!r.path?.length) {
            if (r.status !== 'partial') done();
          } else if (r.status === 'noPath') done(fail('NoPath', 'No path to the goal!'));
          else if (r.status === 'timeout') done(fail('Timeout', 'Took to long to decide path to goal!'));
        }) as (...args: never[]) => void,
      ],
      [
        'goal_updated',
        ((g: unknown) => {
          if (g !== goal) done(fail('GoalChanged', 'The goal was changed before it could be completed!'));
        }) as (...args: never[]) => void,
      ],
      ['path_stop', () => done(fail('PathStopped', 'Path was stopped before it could be completed! Thus, the desired goal was not reached.'))],
    );
    for (const [event, fn] of listening) bot.on(event as never, fn as never);
    bot.pathfinder.setGoal(goal as never);
  });
}

/** What a walk leaves of its action's time, to report back in (see gotoGoal). */
export const WALK_RESERVE_MS = 3000;

/**
 * Walk to a pathfinder goal. Stops 3 s before the action's deadline (SkillError) if not there yet,
 * and stops and swims up if the route runs under water and the bot is running out of air.
 * `stopIf` is checked four times a second: a reason from it stops the walk (SkillError). With no
 * way there and fire within reach, it puts the fire out and tries once more. `forAir`: the walk is
 * itself the way to air (swimming through a flooded cave to a pocket), so low air doesn't stop it.
 * Down a hole it dug, it climbs out first (see outOfTheGround) unless `noClimb`.
 */
export async function gotoGoal(
  ctx: SkillContext,
  goal: Goal,
  maxMs = Infinity,
  opts: { stopIf?: () => string | undefined; firedOut?: boolean; forAir?: boolean; longSwim?: boolean; slowDigs?: boolean; drops?: boolean; swum?: boolean; noClimb?: boolean; noBuild?: boolean; landed?: boolean } = {},
): Promise<void> {
  checkAbort(ctx);
  const { bot } = ctx;
  if (!opts.forAir && !opts.noClimb) await downOutOfTree(ctx, goal);
  if (!opts.forAir && !opts.noClimb) await downOffColumn(ctx, goal);
  if (!opts.forAir && !opts.noClimb) await outOfTheGround(ctx, goal);
  // Up on a perch, the goal below it: jump down, with health to spare, as a player does. The search
  // without drops finds no first move and runs to its time limit. Recording 69's bot stood so on the
  // lowest block of a pillar of its own, open air under it, 5 blocks over the stair rail beside a
  // blaze spawner, and for 2 minutes every walk to the spawner failed; it left 7 blazes there.
  if (!opts.drops && !opts.forAir && safeDrop(bot) > 3) {
    const to = goalPoint(bot, goal);
    if (to && to.y < bot.entity.position.y - 1 && perched(bot)) {
      log.debug(`gotoGoal: on a perch at ${bot.entity.position.floored()}, the goal ${Math.round(bot.entity.position.y - to.y)} blocks down: with drops of up to ${safeDrop(bot)} blocks`);
      return withDrops(bot, () => gotoGoal(ctx, goal, maxMs, { ...opts, drops: true }));
    }
  }
  const started = Date.now();
  const barred0 = slowDigsBarred(bot);
  refreshScaffolding(bot, ctx.mcData);
  const stuckDigMs = opts.slowDigs ? 50_000 : 25_000;
  const budget = Math.min(maxMs, timeLeft(ctx) - WALK_RESERVE_MS);
  if (budget <= 0) throw new SkillError('No time left in this action to walk anywhere; continue next turn.');
  // No blocks put down on the way (no towers, no bridges): for a walk to get blocks, not spend them.
  // Recording 59's bot, with its last 11 netherrack on its bridge over the lava sea, set off for rock
  // up in the cavern's wall to dig more, and the pathfinder spent all 11 on a pillar towards it: on a
  // pillar one block wide over open air with none left, every way failed in no time for 282 turns.
  const moves = bot.pathfinder.movements as unknown as { scafoldingBlocks: number[]; allow1by1towers: boolean } | undefined;
  const kept = opts.noBuild && moves ? { blocks: moves.scafoldingBlocks, towers: moves.allow1by1towers } : undefined;
  if (kept && moves) {
    moves.scafoldingBlocks = [];
    moves.allow1by1towers = false;
  }
  let drowning = false;
  let halted = false;
  let rejectWatch: (e: Error) => void = () => {};
  const watchStop = new Promise<never>((_, reject) => (rejectWatch = reject));
  watchStop.catch(() => {});
  const halt = (err: SkillError) => {
    if (halted) return;
    halted = true;
    stopMotion(ctx);
    rejectWatch(err);
  };
  let anchor = bot.entity.position.clone();
  let anchorAt = Date.now();
  let stillSince = Date.now();
  let stillLogged = 0;
  // One block dug, or one put down, for far longer than it takes: the server is not letting it
  // happen (a dig undone, a jump-place with no room to jump). Recording 65's bot stood 24 s at a
  // time "digging" a cobbled deepslate block a diamond pickaxe breaks in half a second, and 24 s
  // "placing" on a pillar it could not jump up, many times over at a fortress. A dig that finishes
  // starts the count again (a column of gravel dug from below is the same block many times over).
  let oneBlock: { what: string; since: number } | undefined;
  const onDug = () => (oneBlock = undefined);
  bot.on('diggingCompleted', onDug);
  // Down in a lake with a way across it at the surface: swim that instead (see swimAcross), before
  // the air runs low enough for the surface reflex to call the whole action off.
  let crossing: boolean | undefined;
  // Standing still on magma (or a campfire) while the pathfinder searches: crouched, as a player waits
  // there, it does not burn (see crouchForHeat). Up again the moment it walks off (a key pressed).
  const heat = () => {
    const v = bot.entity.velocity;
    const pf = bot.pathfinder as Partial<typeof bot.pathfinder>;
    const still = Boolean(v) && bot.entity.onGround && !pf.isMining?.() && !pf.isBuilding?.() && Math.hypot(v.x, v.z) < 0.03;
    if (still && crouchForHeat(bot)) log.debug(`gotoGoal: crouched on a hot floor at ${bot.entity.position.floored()} while the way is searched`);
  };
  heat();
  const watch = setInterval(() => {
    heat();
    const air = readAir(bot);
    if (!opts.forAir && air >= 0 && air <= 8 && headUnderWater(bot)) {
      drowning = true;
      halt(new SkillError('Stopped walking: the route went under water and the bot was running out of air. Try another direction.'));
      return;
    }
    if (!opts.forAir && !opts.longSwim && !opts.swum && air >= 0 && air <= 16 && headUnderWater(bot)) {
      const to = goalPoint(bot, goal);
      crossing ??= !!to && !!lakeCrossing(bot, to);
      if (crossing) {
        drowning = true;
        halt(new SkillError('Stopped walking: the route went down under water.'));
        return;
      }
    }
    const why = opts.stopIf?.();
    if (why) {
      halt(new SkillError(`Stopped walking: ${why}`));
      return;
    }
    // Digging or placing blocks on the way legitimately keeps the bot in place. A step to another
    // level, standing, is progress too: a stair dug by hand is 1.4 blocks a step (one across, one
    // up), 8 s a block of stone, and the punch test's bot was stopped 50 s in on its first step, 3
    // runs in 4.
    const pos = bot.entity.position;
    if (pos.distanceTo(anchor) > 1.5 || (bot.entity.onGround && Math.abs(Math.floor(pos.y + 0.01) - Math.floor(anchor.y + 0.01)) >= 1)) {
      anchor = bot.entity.position.clone();
      anchorAt = Date.now();
      stillSince = Date.now();
    } else if (Date.now() - stillSince > stuckDigMs) {
      // Digging or building on the spot, but not for ever: one block takes 9.4 s at most with a
      // diamond pickaxe (obsidian), and a few blocks round a corner well under 25 s. By hand, stone
      // takes 7.5 s a block and a step up through it three blocks: recording 39's bot, its pickaxe
      // broken in rock, was stopped 24 s into each step it punched, three blocks dug, turn after turn.
      halt(new SkillError(`Stuck: digging or building on one spot for ${stuckDigMs / 1000}s at ${bot.entity.position.floored()} and getting nowhere. Try another direction or clear the way.`));
    } else if (bot.pathfinder.isMining() || bot.pathfinder.isBuilding()) {
      anchorAt = Date.now();
      const dig = (bot as unknown as { targetDigBlock?: Block & { name: string; position: Vec3 } }).targetDigBlock;
      const mining = bot.pathfinder.isMining();
      const what = mining ? `digging${dig ? ` ${dig.name} at ${dig.position}` : ''}` : 'placing';
      if (oneBlock?.what !== what) oneBlock = { what, since: Date.now() };
      // Five times the dig's own time (in the air or in water it is five times slower), 6 s at least;
      // a block put down takes a second at most (the server's answer is given 5 s; see placeBlock).
      let limit = mining ? Infinity : 8000;
      if (mining && dig) {
        try {
          limit = Math.max(6000, bot.digTime(dig) * 5 + 2000);
        } catch {
          /* no estimate: leave it to the stall limit */
        }
      }
      if (Date.now() - oneBlock.since > limit && Date.now() - stillSince > limit) {
        halt(new SkillError(`Stuck: ${what} for ${Math.round((Date.now() - oneBlock.since) / 1000)}s at ${bot.entity.position.floored()} and it does not take. Try another direction or clear the way.`));
        return;
      }
      // What holds it there, now and then: a bot stood 20 s at a time "moving" toward a fortress floor.
      if (Date.now() - stillSince > 8000 && Date.now() - stillLogged > 8000) {
        stillLogged = Date.now();
        log.debug(`gotoGoal: ${Math.round((Date.now() - stillSince) / 1000)} s in one place ${what} (held ${bot.heldItem?.name ?? 'nothing'})`);
      }
    } else if (Date.now() - anchorAt > STUCK_MS) {
      // Where it was trying to step, and what is there, for the log.
      const next = (bot.pathfinder as unknown as { path?: Array<{ x: number; y: number; z: number }> }).path?.[0];
      const at = next ? new Vec3(Math.floor(next.x), Math.floor(next.y), Math.floor(next.z)) : undefined;
      const cells = at ? [at.offset(0, -1, 0), at, at.offset(0, 1, 0)].map((p) => bot.blockAt(p)?.name ?? '?').join('/') : '';
      log.debug(`gotoGoal: stuck at ${bot.entity.position.floored()} (on ${bot.blockAt(bot.entity.position.offset(0, -0.2, 0).floored())?.name ?? '?'}); next step ${at ? `${at} (below/feet/head: ${cells})` : 'none'}`);
      halt(new SkillError(`Stuck: no progress for ${STUCK_MS / 1000}s at ${bot.entity.position.floored()}. Try another direction or clear the way.`));
    }
  }, 250);
  // pathfinder.goto() also resolves when it finds no move at all (an empty path: boxed in, or the
  // goal cut off), as if the bot had arrived. Only a goal_reached event, or standing at the goal,
  // counts as getting there.
  let reached = false;
  const onReached = () => (reached = true);
  bot.on('goal_reached', onReached);
  const plans = watchPlans(bot);
  // A planned route with a long swim under water: refuse it before the bot is in it.
  // How far the search got before it found no way: a few hundred places means the bot is shut in
  // (a tree's crown left floating, a pillar), not that the goal is cut off.
  let searched = Infinity;
  const onPath = (r: { status?: string; visitedNodes?: number; path?: Array<{ x: number; y: number; z: number }> }) => {
    if (r.status === 'noPath') searched = r.visitedNodes ?? Infinity;
    if (opts.forAir || opts.longSwim || halted) return;
    const run = longestUnderwater(bot, r.path ?? []);
    if (run > MAX_UNDERWATER_STEPS) {
      halt(new SkillError(`The way there goes ${run} blocks under water with no air on the way, too far to swim. Go round, dig another way, or try somewhere else.`));
    }
  };
  bot.on('path_update', onPath as never);
  // That empty-path resolve leaves the goal set, and a search still running ("partial") goes on in
  // the background: a walk that "found no way there" then set off on its own a moment later and dug
  // while the next skill dug, each dig cancelling the other ("Digging aborted" every block or two
  // down a shaft beside a ravine). Drop the goal as soon as the walk is over, before any retry.
  const walkGoal = grounded(bot, goal);
  const dropGoal = () => {
    try {
      if (bot.pathfinder.goal === walkGoal) bot.pathfinder.setGoal(null);
    } catch {
      /* plugin not loaded */
    }
  };
  try {
    // A block the walk is digging when its time is up: finish it first, as a player does, if the
    // action has the time. Cut short, a dig is lost: side run 12's bot, its pickaxes worn out 3
    // blocks over its portal, started on cobbled deepslate (17.5 s by hand) in walk after walk of 6 to
    // 12 s to the portal's doorways, and never got one block out in 37 minutes.
    const deadline = started + budget;
    let extendedFor: number | undefined;
    const finishDig = () => {
      const dig = (bot as unknown as { targetDigBlock?: Block }).targetDigBlock;
      if (!dig || !oneBlock?.what.startsWith('digging') || oneBlock.since > deadline || extendedFor === oneBlock.since) return 0;
      let left = 0;
      try {
        left = bot.digTime(dig) - (Date.now() - oneBlock.since) + 750;
      } catch {
        return 0;
      }
      if (left <= 0 || left > 20_000 || left > timeLeft(ctx) - 2000) return 0;
      extendedFor = oneBlock.since;
      log.debug(`gotoGoal: out of time with ${dig.name} half dug: ${Math.round(left / 100) / 10} s more to finish it`);
      return left;
    };
    const walk = abortableWithin(ctx, pathGoto(bot, walkGoal), budget, 'Walking there', () => stopMotion(ctx), finishDig);
    await Promise.race([walk, watchStop]);
    dropGoal();
  } catch (err) {
    dropGoal();
    if (drowning) await surface(ctx, Math.max(0, Math.min(10_000, timeLeft(ctx) - 1000)));
    // Water in the way with no way out of it that the pathfinder knows (it never jumps out of water
    // onto a bank): across at the surface, then on from the far bank.
    const remaining = maxMs === Infinity ? Math.min(timeLeft(ctx) - 3000, 60_000) : maxMs - (Date.now() - started);
    if (!opts.swum && !opts.forAir && !opts.longSwim && !ctx.signal.aborted && remaining > 8000 && /under water|no path|took longer than|^stuck/i.test((err as Error).message)) {
      const to = goalPoint(bot, goal);
      const swam = to ? await swimAcross(ctx, to, remaining - 3000).catch((e: Error) => (checkAbort(ctx), `could not swim across: ${e.message}`)) : undefined;
      if (swam) log.debug(`gotoGoal: ${(err as Error).message.slice(0, 80)}; ${swam}`);
      if (swam?.startsWith('Swam')) {
        const left = maxMs === Infinity ? Infinity : maxMs - (Date.now() - started);
        if (left > 2000) return gotoGoal(ctx, goal, left, { ...opts, swum: true });
        return;
      }
    }
    if (err instanceof SkillError && /^(Stuck|Walking there took)/.test(err.message)) throw new SkillError(`${err.message} (${plans.describe()})`);
    // Up on a perch with only drops of more than 3 blocks off it: jump down, as a player does, with
    // health to spare. Recording 28 came back from a death onto the crown of a tree whose trunk it
    // had cut at the start, 6 blocks up, and spent 450 turns there: every walk "No path to the goal!".
    const left = maxMs === Infinity ? Math.min(timeLeft(ctx) - 3000, 60_000) : maxMs - (Date.now() - started);
    if (!opts.drops && (err as Error).name === 'NoPath' && searched < 1500 && safeDrop(bot) > 3 && left > 4000) {
      log.debug(`gotoGoal: no way from ${bot.entity.position.floored()} after ${searched} places: trying with drops of up to ${safeDrop(bot)} blocks`);
      return withDrops(bot, () => gotoGoal(ctx, goal, left, { ...opts, drops: true }));
    }
    throw err;
  } finally {
    plans.stop();
    clearInterval(watch);
    bot.removeListener('diggingCompleted', onDug);
    bot.removeListener('goal_reached', onReached);
    bot.removeListener('path_update', onPath as never);
    if (kept && moves) {
      moves.scafoldingBlocks = kept.blocks;
      moves.allow1by1towers = kept.towers;
    }
  }
  checkAbort(ctx);
  // The pathfinder counts the goal reached by the block the bot's feet are in, mid-jump too. A walk
  // out of a one-block hole jumps, is "reached" in the air, lets go of the keys and drops back in:
  // the bridge-up test's bot, dug up through its bridge's support into a hole in the deck, ended
  // there in 4 runs of 24 and the next step, seeing it a block too low, gave up. Wait to land, and if
  // that is not at the goal, walk again, once.
  if (reached && !opts.landed && !steady(bot)) {
    const until = Date.now() + 1500;
    while (!steady(bot) && Date.now() < until) await sleepCtx(ctx, 50);
    if (!atGoal(bot, goal)) {
      const left = maxMs === Infinity ? Math.min(timeLeft(ctx) - 3000, 60_000) : maxMs - (Date.now() - started);
      log.debug(`gotoGoal: reached in the air, came down at ${feetCell(bot)}, not at the goal: walking again`);
      if (left > 2000) return gotoGoal(ctx, goal, left, { ...opts, landed: true });
    }
  }
  if (!reached && !atGoal(bot, goal)) {
    // Fire in the way (it never burns out on netherrack): put it out and try once more.
    if (!opts.firedOut && timeLeft(ctx) > 6000 && (await putOutFire(ctx).catch(() => 0)) > 0) {
      const left = maxMs === Infinity ? Infinity : maxMs - (Date.now() - started);
      if (left > 1000) return gotoGoal(ctx, goal, left, { ...opts, firedOut: true });
    }
    const left = maxMs === Infinity ? Math.min(timeLeft(ctx) - 3000, 60_000) : maxMs - (Date.now() - started);
    log.debug(`gotoGoal: no way from ${bot.entity.position.floored()} (${plans.describe()}; searched ${searched}, drops ${opts.drops ? 'on' : `off, ${safeDrop(bot)} safe`}, ${Math.round(left)} ms left)`);
    // No way without digging through rock it has no tool for: the slow way, by hand, is still a way.
    if (!opts.slowDigs && slowDigsBarred(bot) > barred0 && left > 8000) {
      log.debug(`gotoGoal: no way from ${bot.entity.position.floored()} without digging rock by hand: trying with that`);
      return withSlowDigs(bot, () => gotoGoal(ctx, goal, left, { ...opts, slowDigs: true }));
    }
    throw new SkillError(`Found no way there from ${bot.entity.position.floored()} (boxed in, or the spot is cut off). Try somewhere else or dig out first.`);
  }
}

/**
 * What the pathfinder made of a walk, for the message when the bot stood still: run 19, after a
 * death, stood 13 minutes with every walk "no progress" or "took longer than 30s", and nothing said
 * whether there was no way, a way that would not take, or a search that never ended.
 */
export function watchPlans(bot: Bot): { describe: () => string; stop: () => void } {
  let n = 0;
  let status = '';
  let moves = 0;
  const onPath = (r: { status?: string; path?: unknown[] }) => {
    n++;
    status = r.status ?? '?';
    moves = r.path?.length ?? 0;
  };
  bot.on('path_update', onPath as never);
  // Why the pathfinder threw its path away and planned again, by reason: recording 49's bot stood 57 s
  // in a mangrove swamp on an explore, 525 plans, and moved 1 block.
  const resets = new Map<string, number>();
  // Which block changes those were: side run 13 stood 26 s on a coal walk, "block updated 38", a dirt
  // dig started over and never finished, and nothing said what kept changing. The pathfinder starts
  // over on a change of block type near its path, inside the blockUpdate event, so a listener put in
  // front of it has the change in hand when the reset comes.
  type Changed = { position: { x: number; y: number; z: number }; type: number; name: string } | null;
  let lastChange = '';
  const changes = new Map<string, number>();
  const onBlock = (o: Changed, b: Changed) => {
    if (o && b && o.type !== b.type) lastChange = `${o.name}→${b.name} at (${Math.floor(o.position.x)}, ${Math.floor(o.position.y)}, ${Math.floor(o.position.z)})`;
  };
  bot.prependListener('blockUpdate', onBlock as never);
  const onReset = (reason: string) => {
    resets.set(reason, (resets.get(reason) ?? 0) + 1);
    if (reason === 'block_updated' && lastChange) changes.set(lastChange, (changes.get(lastChange) ?? 0) + 1);
    lastChange = '';
  };
  bot.on('path_reset', onReset as never);
  // What it was doing while the walk ran, and how far it got: read after a walk has been stopped,
  // the pathfinder always says "standing" (recording 46's notes read so on walks that had moved).
  const doingNow = () => {
    const pf = bot.pathfinder as Partial<Bot['pathfinder']> | undefined;
    return pf?.isMining?.() ? `digging ${bot.targetDigBlock?.name ?? '(nothing being dug)'}` : pf?.isBuilding?.() ? 'placing a block' : pf?.isMoving?.() ? 'on its way' : 'standing';
  };
  const start = bot.entity.position.clone();
  let doing = doingNow();
  let far = 0;
  const look = setInterval(() => {
    doing = doingNow();
    far = Math.max(far, bot.entity.position.distanceTo(start));
  }, 500);
  return {
    describe: () => {
      const moved = Math.max(far, bot.entity.position.distanceTo(start));
      const what = [...changes].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([c, k]) => `${c}${k > 1 ? ` ×${k}` : ''}`).join(', ');
      const why = [...resets].sort((a, b) => b[1] - a[1]).map(([r, k]) => `${r.replace(/_/g, ' ')} ${k}${r === 'block_updated' && what ? `: ${what}` : ''}`).join(', ');
      return `pathfinder: ${n ? `${n} plan${n === 1 ? '' : 's'}, the last ${status} with ${moves} moves` : 'no plan yet'}${why ? ` (started over: ${why})` : ''}; ${doing}, ${moved < 1 ? 'had not moved' : `got ${Math.round(moved)} blocks from the start`}`;
    },
    stop: () => {
      clearInterval(look);
      bot.removeListener('path_update', onPath as never);
      bot.removeListener('path_reset', onReset as never);
      bot.removeListener('blockUpdate', onBlock as never);
    },
  };
}

/**
 * The goal as the pathfinder is given it: the cell the bot is in while in the air is not the end.
 * The pathfinder counts the goal reached by that cell, and a plan made mid-jump starts there: a walk
 * up out of a one-block hole in the bridge-up test's deck, the cell over the hole within the goal's
 * range, was "reached" at the top of the jump with no plan left, the keys let go, and the bot fell
 * back in; the next walk did the same. Now the plan from mid-jump goes on to the deck beside it.
 *
 * Falling into a cell with a block under it is another matter: the bot lands there. Side run 13's
 * bot dug the dirt under its own feet to bare the side of a coal ore beside that cell; the plan made
 * as it dropped into the hole could not end in it, so it jumped and put a block back in the hole to
 * stand on, and the next plan dug it out again: 20 times in 26 s, on two coal ores in a row ("block
 * updated 38"), and the coal was not got.
 */
export function grounded(bot: Bot, goal: Goal): Goal {
  const isEnd = (goal as { isEnd?: (p: Vec3) => boolean }).isEnd;
  if (typeof isEnd !== 'function') return goal;
  const g = Object.create(goal) as Goal & { isEnd: (p: Vec3) => boolean };
  g.isEnd = (node: Vec3) => {
    if (!isEnd.call(g, node)) return false;
    if (steady(bot)) return true;
    const p = bot.entity.position.floored();
    const f = feetCell(bot);
    const here = (node.x === p.x && node.y === p.y && node.z === p.z) || (node.x === f.x && node.y === f.y && node.z === f.z);
    if (!here) return true;
    return landsIn(bot, node);
  };
  return g;
}

/** Falling (not on the way up) into this cell, with a full block under it to land on. */
function landsIn(bot: Bot, cell: Vec3): boolean {
  if ((bot.entity.velocity?.y ?? 0) > 0) return false;
  return bot.blockAt(new Vec3(cell.x, cell.y - 1, cell.z))?.boundingBox === 'block';
}

const CLIMBABLE = new Set(['ladder', 'vine', 'scaffolding', 'twisting_vines', 'twisting_vines_plant', 'weeping_vines', 'weeping_vines_plant', 'cave_vines', 'cave_vines_plant']);

/** On something: the ground, in water or lava, or on a ladder or vines. Not mid-jump or falling. */
function steady(bot: Bot): boolean {
  const e = bot.entity as unknown as { onGround?: boolean; isInWater?: boolean; isInLava?: boolean };
  if (e.onGround || e.isInWater || e.isInLava) return true;
  const at = bot.blockAt(bot.entity.position.floored());
  return !!at && CLIMBABLE.has(at.name);
}

/**
 * Standing at the goal: judged by the cell the feet stand in (a block up on soul sand or a slab),
 * and only once on something. A bot in a hole one block under the goal's level is not there.
 */
export function atGoal(bot: Bot, goal: Goal): boolean {
  const isEnd = (goal as { isEnd?: (p: Vec3) => boolean }).isEnd;
  if (typeof isEnd !== 'function') return true;
  return steady(bot) && isEnd.call(goal, feetCell(bot));
}

export function toVec3(a: unknown, b?: unknown, c?: unknown): Vec3 {
  if (a && typeof a === 'object') {
    const o = a as { x?: unknown; y?: unknown; z?: unknown };
    if ([o.x, o.y, o.z].every((v) => typeof v === 'number' && Number.isFinite(v))) {
      return new Vec3(o.x as number, o.y as number, o.z as number);
    }
  }
  if ([a, b, c].every((v) => typeof v === 'number' && Number.isFinite(v))) {
    return new Vec3(a as number, b as number, c as number);
  }
  throw new SkillError(`Expected coordinates (x, y, z) or {x, y, z}, got ${JSON.stringify([a, b, c])}`);
}

function suggest(names: string[], query: string): string {
  const q = query.replace(/s$/, '');
  const hits = names.filter((n) => n.includes(q) || q.includes(n)).slice(0, 8);
  return hits.length ? ` Did you mean: ${hits.join(', ')}?` : '';
}

const ORE_SHORTHAND = new Set(['coal', 'iron', 'gold', 'copper', 'diamond', 'emerald', 'lapis', 'redstone']);

/** Block names to search for when the LLM asks to mine `name` (handles families and shorthand). */
export function resolveBlockNames(ctx: SkillContext, name: string): string[] {
  const { mcData } = ctx;
  const all = Object.keys(mcData.blocksByName);
  let n = normalizeName(name);
  if (['log', 'logs', 'wood', 'tree', 'trees'].includes(n)) {
    return all.filter((b) => b.endsWith('_log') && !b.startsWith('stripped_'));
  }
  // Deep down, stone is deepslate: its cobbled form makes tools and furnaces just as well.
  if (n === 'cobblestone' || n === 'stone') return ['stone', 'cobblestone', 'deepslate', 'cobbled_deepslate'];
  if (n === 'dirt') return ['dirt', 'grass_block'];
  if (n.startsWith('raw_')) n = n.slice(4);
  if (ORE_SHORTHAND.has(n)) n = `${n}_ore`;
  if (n.endsWith('_ore') && mcData.blocksByName[`deepslate_${n}`]) return [n, `deepslate_${n}`];
  if (mcData.blocksByName[n]) return [n];
  if (n.endsWith('s') && mcData.blocksByName[n.slice(0, -1)]) return [n.slice(0, -1)];
  const fam = familyOf(n);
  if (fam) {
    const names = all.filter(fam);
    if (names.length) return names;
  }
  throw new SkillError(`Unknown block "${name}".${suggest(all, n)}`);
}

export function blockIds(ctx: SkillContext, names: string[]): number[] {
  return names.map((n) => ctx.mcData.blocksByName[n]?.id).filter((id): id is number => id !== undefined);
}

/** Map a log/wood name to its planks. */
function planksFor(logName: string): string {
  return logName
    .replace(/^stripped_/, '')
    .replace(/_(log|wood|stem|hyphae)$/, '_planks')
    .replace(/^bamboo_block$/, 'bamboo_planks');
}

/** Item name for crafting, resolving families ("planks" → the planks your logs make). */
export function resolveItemName(ctx: SkillContext, name: string): string {
  const { bot, mcData } = ctx;
  const all = Object.keys(mcData.itemsByName);
  let n = normalizeName(name);
  const aliases: Record<string, string> = {
    sticks: 'stick',
    table: 'crafting_table',
    workbench: 'crafting_table',
    wood_pickaxe: 'wooden_pickaxe',
    wood_axe: 'wooden_axe',
    wood_sword: 'wooden_sword',
    wood_shovel: 'wooden_shovel',
    wood_hoe: 'wooden_hoe',
    gold_pickaxe: 'golden_pickaxe',
    gold_axe: 'golden_axe',
    gold_sword: 'golden_sword',
    eye_of_ender: 'ender_eye',
    eyes_of_ender: 'ender_eye',
  };
  n = aliases[n] ?? n;
  const logs = bot.inventory
    .items()
    .filter((i) => /_(log|wood|stem|hyphae)$/.test(i.name) || i.name === 'bamboo_block')
    .sort((a, b) => b.count - a.count);
  if (['planks', 'plank', 'wood_planks', 'wooden_planks'].includes(n)) {
    if (!logs.length) throw new SkillError('Need logs to craft planks (1 log → 4 planks). Mine some logs first.');
    return planksFor(logs[0]!.name);
  }
  if (n.endsWith('_planks') && mcData.itemsByName[n] && logs.length && !logs.some((l) => planksFor(l.name) === n)) {
    return planksFor(logs[0]!.name); // asked for oak planks but only has birch logs
  }
  if (mcData.itemsByName[n]) return n;
  if (n.endsWith('s') && mcData.itemsByName[n.slice(0, -1)]) return n.slice(0, -1);
  throw new SkillError(`Unknown item "${name}".${suggest(all, n)}`);
}

/**
 * Blocks a placed block can replace (vanilla's minecraft:replaceable tag, minus lava and fire).
 * Flowers, saplings and torches have no collision box but are NOT replaceable: placing into them
 * is refused by the server.
 */
const REPLACEABLE = new Set([
  'air', 'cave_air', 'void_air', 'water', 'short_grass', 'grass', 'tall_grass', 'fern', 'large_fern',
  'dead_bush', 'bush', 'short_dry_grass', 'tall_dry_grass', 'leaf_litter', 'seagrass', 'tall_seagrass',
  'snow', 'vine', 'glow_lichen', 'resin_clump', 'crimson_roots', 'warped_roots', 'nether_sprouts',
  'hanging_roots', 'light', 'structure_void',
  // A growth on a block's face, as glow lichen: the game puts a placed block in its cell. Recording
  // 75's bot, in the deep dark at y 7, had a stair step and a tunnel step refused 9 times in 18
  // turns ("occupied by sculk_vein").
  'sculk_vein',
  // A block goes into a fire cell as into air: a bot that would not put one there burned to death
  // inside its walls, a fireball's fire in the window it was shutting.
  'fire', 'soul_fire',
]);

export function isPlaceableAt(block: Block | null): boolean {
  return Boolean(block && REPLACEABLE.has(block.name));
}

export function isSolid(block: Block | null): boolean {
  return Boolean(block && block.boundingBox === 'block' && !block.name.includes('leaves'));
}

function isLeaves(block: Block | null): boolean {
  return Boolean(block && block.name.includes('leaves'));
}

/**
 * Free spots around the bot (not its own column) with something under them to place against, best
 * first. Solid ground first; leaves only when there is nothing else (up a tree), since a block sits
 * on leaves just as well.
 */
/** Things that don't stop a block going in: drops, orbs, arrows and other thrown things. */
const NON_BLOCKING = /^(?:item|experience_orb|arrow|spectral_arrow|trident|snowball|egg|ender_pearl|potion|fishing_bobber|\w*fireball|wither_skull|area_effect_cloud|marker|lightning_bolt)$/;

/**
 * Whether a block at `pos` would overlap the bot's own body or a mob's: the server refuses to place
 * it there. The bot is 0.6 wide, so standing off the middle of its block it reaches into the next
 * one: in a 1x2 tunnel the one free cell beside it was refused three times running.
 */
/**
 * Whether a mob really died, as the server says (its death), rather than went out of the bot's world:
 * an enderman that teleports off past the tracking range, or a mob that despawns, is gone from
 * bot.entities as surely as a dead one, and a fight that took that for a kill went looking for drops
 * that were never there. Call stop() when done.
 */
export function watchDeath(bot: Bot, target: Entity): { died: () => boolean; stop: () => void } {
  let died = false;
  const onDead = (e: Entity) => {
    if (e.id === target.id) died = true;
  };
  bot.on('entityDead', onDead);
  return { died: () => died, stop: () => bot.removeListener('entityDead', onDead) };
}

export function blockedByEntity(bot: Bot, pos: Vec3): Entity | undefined {
  for (const e of Object.values(bot.entities)) {
    if (e !== bot.entity && NON_BLOCKING.test(e.name ?? '')) continue;
    const w = (e.width || 0.6) / 2;
    const h = e.height || 1.8;
    const at = e.position;
    if (pos.x < at.x + w && pos.x + 1 > at.x - w && pos.z < at.z + w && pos.z + 1 > at.z - w && pos.y < at.y + h && pos.y + 1 > at.y) return e;
  }
  return undefined;
}

export function findPlacementSpots(ctx: SkillContext): Vec3[] {
  const { bot } = ctx;
  const feet = bot.entity.position.floored();
  const candidates: Array<{ pos: Vec3; score: number }> = [];
  for (let dx = -2; dx <= 2; dx++) {
    for (let dz = -2; dz <= 2; dz++) {
      for (let dy = -1; dy <= 1; dy++) {
        if (Math.abs(dx) + Math.abs(dz) === 0) continue; // own column
        const pos = feet.offset(dx, dy, dz);
        const here = bot.blockAt(pos);
        if (!isPlaceableAt(here) || here?.name === 'water') continue;
        const under = bot.blockAt(pos.offset(0, -1, 0));
        const onLeaves = isLeaves(under);
        if (!isSolid(under) && !onLeaves) continue;
        if (blockedByEntity(bot, pos)) continue;
        const dist = Math.abs(dx) + Math.abs(dz);
        candidates.push({ pos, score: Math.abs(dy) * 3 + (dist === 1 ? 0 : dist) + (onLeaves ? 20 : 0) });
      }
    }
  }
  candidates.sort((a, b) => a.score - b.score);
  return candidates.map((c) => c.pos);
}

/**
 * The nearest spot to stand on solid ground (not leaves) within `radius` blocks sideways and 12
 * down, with room to put a block beside it: for when the bot is up a tree or in a pit and there's
 * nowhere to put a block next to it. Never the bot's own spot.
 */
export function findGround(ctx: SkillContext, radius = 6, up = 2): Vec3 | undefined {
  const { bot } = ctx;
  const feet = bot.entity.position.floored();
  const open = (p: Vec3) => {
    const b = bot.blockAt(p);
    return isPlaceableAt(b) && b?.name !== 'water';
  };
  const sides = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
  let best: { pos: Vec3; score: number } | undefined;
  for (let dx = -radius; dx <= radius; dx++) {
    for (let dz = -radius; dz <= radius; dz++) {
      if (dx === 0 && dz === 0) continue;
      for (let dy = up; dy >= -12; dy--) {
        const pos = feet.offset(dx, dy, dz);
        if (!open(pos) || !open(pos.offset(0, 1, 0))) continue;
        if (!isSolid(bot.blockAt(pos.offset(0, -1, 0)))) continue;
        // Real ground, not the top of a trunk: a free cell on solid ground right next to it.
        const roomy = sides.some((d) => open(pos.plus(d)) && isSolid(bot.blockAt(pos.plus(d).offset(0, -1, 0))));
        if (roomy) {
          const score = Math.abs(dx) + Math.abs(dz) + Math.abs(dy) * 0.5;
          if (!best || score < best.score) best = { pos, score };
        }
        break; // the highest spot in this column
      }
    }
  }
  return best?.pos;
}

export function have(ctx: SkillContext, name: string): number {
  return countItem(ctx.bot, name);
}

export function nearestBlock(ctx: SkillContext, names: string[], maxDistance = 32): Block | null {
  const ids = blockIds(ctx, names);
  if (!ids.length) return null;
  return ctx.bot.findBlock({ matching: ids, maxDistance });
}

// Spots a walk could not reach, kept for a while per bot, so the next try picks another one (a
// player who can't climb to a pond goes to the next one, instead of walking at the same cliff).
const unreachable = new WeakMap<Bot, Map<string, number>>();
const UNREACHABLE_MS = 10 * 60_000;

export function markUnreachable(bot: Bot, pos: Vec3): void {
  let spots = unreachable.get(bot);
  if (!spots) unreachable.set(bot, (spots = new Map()));
  spots.set(pos.floored().toString(), Date.now() + UNREACHABLE_MS);
}

export function isUnreachable(bot: Bot, pos: Vec3): boolean {
  const until = unreachable.get(bot)?.get(pos.floored().toString());
  return until !== undefined && until > Date.now();
}

export async function goNear(ctx: SkillContext, pos: Vec3, range = 2): Promise<void> {
  if (ctx.bot.entity.position.distanceTo(pos.offset(0.5, 0.5, 0.5)) <= range + 0.5) return;
  await gotoGoal(ctx, new goals.GoalNear(pos.x, pos.y, pos.z, range));
}

/** Blocks that fall when what holds them up is dug away. */
export const FALLS = /^(sand|red_sand|gravel|suspicious_sand|suspicious_gravel|\w+_concrete_powder)$/;

/**
 * Waits, up to 1.5 s, for sand or gravel over `pos` to stop falling into it (no falling block near
 * it, nothing more resting over it), or for one to have landed in it. A block only starts to fall a
 * tick or two after what held it up is dug, and takes another six or so to come down one block.
 */
export async function fallsSettled(ctx: SkillContext, pos: Vec3): Promise<void> {
  const { bot } = ctx;
  const centre = pos.offset(0.5, 0.5, 0.5);
  const start = Date.now();
  await sleepCtx(ctx, 150);
  while (Date.now() - start < 1500) {
    const falling = Object.values(bot.entities).some((e) => e.name === 'falling_block' && e.position.distanceTo(centre) < 4);
    if (!falling && !FALLS.test(bot.blockAt(pos.offset(0, 1, 0))?.name ?? '')) return;
    if (!falling && FALLS.test(bot.blockAt(pos)?.name ?? '')) return;
    await sleepCtx(ctx, 100);
  }
}
