// Built-in skills for the later milestones, where the raw Mineflayer calls are easy to get wrong:
// using an item on a block (lighting a portal, filling an End portal frame), filling a bucket,
// throwing an eye of ender and reading where it flew, and sleeping in a bed.

import type { Bot } from 'mineflayer';
import type { Block } from 'prismarine-block';
import type { Entity } from 'prismarine-entity';
import { Vec3 } from 'vec3';
import pathfinderPkg from 'mineflayer-pathfinder';
import { placeAt } from './base.js';
import { abortable, abortableWithin, checkAbort, findPlacementSpots, goNear, gotoGoal, isPlaceableAt, isSolid, isUnreachable, markUnreachable, resolveItemName, sleepCtx, stopMotion, timeLeft, toVec3 } from './helpers.js';
import { SkillError, type SkillContext, type SkillDef } from './types.js';
import { headUnderWater, isWaterBlock, readAir } from '../bot/water.js';
import { countItem } from '../bot/inventory.js';
import { log } from '../log/logger.js';

const { goals } = pathfinderPkg;

function fmt(p: { x: number; y: number; z: number }): string {
  return `(${Math.floor(p.x)}, ${Math.floor(p.y)}, ${Math.floor(p.z)})`;
}

async function equipNamed(ctx: SkillContext, name: string): Promise<void> {
  const { bot } = ctx;
  if (bot.heldItem?.name === name) return;
  const item = bot.inventory.items().find((i) => i.name === name);
  if (!item) throw new SkillError(`No ${name} in inventory`);
  await abortable(ctx, bot.equip(item, 'hand'));
}

const isLiquid = (b: Block | null) => Boolean(b && (b.name === 'water' || b.name === 'lava' || b.name === 'bubble_column'));

/** useItemOn(item, pos): hold the item and use it on the block at pos (right-click its top face). */
export async function useItemOn(ctx: SkillContext, itemName: string, a: unknown, b?: unknown, c?: unknown): Promise<string> {
  const { bot } = ctx;
  const name = resolveItemName(ctx, itemName);
  const pos = toVec3(a, b, c).floored();
  const block = bot.blockAt(pos);
  if (!block) throw new SkillError(`The block at ${fmt(pos)} is not loaded; go closer first`);
  if (block.name === 'air' || block.name === 'cave_air') throw new SkillError(`There is only air at ${fmt(pos)}; give the position of the block to use the item on`);
  await goNear(ctx, pos, 3);
  await equipNamed(ctx, name);
  const before = bot.inventory.items().reduce((n, i) => (i.name === name ? n + i.count : n), 0);
  if (isLiquid(block)) {
    await abortable(ctx, bot.lookAt(pos.offset(0.5, 0.5, 0.5), true));
    bot.activateItem();
    await sleepCtx(ctx, 300);
    bot.deactivateItem();
  } else {
    await abortableWithin(ctx, bot.activateBlock(block), 5000, `using ${name} on ${block.name}`);
  }
  await sleepCtx(ctx, 400);
  const after = bot.inventory.items().reduce((n, i) => (i.name === name ? n + i.count : n), 0);
  const now = bot.blockAt(pos)?.name;
  const above = bot.blockAt(pos.offset(0, 1, 0))?.name;
  const props = bot.blockAt(pos)?.getProperties?.() ?? {};
  const extra = name === 'ender_eye' && block.name === 'end_portal_frame' ? `, frame has an eye: ${String((props as Record<string, unknown>).eye)}` : '';
  return `used ${name} on ${block.name} at ${fmt(pos)}: block is now ${now}, above it ${above}${extra}; ${name} ${before} → ${after}`;
}

/** What a bucket's aim goes through: the server's ray for an empty bucket stops at any block's outline. */
const SEE_THROUGH = new Set(['air', 'cave_air', 'void_air', 'light', 'water', 'lava', 'bubble_column']);
const FACES = [new Vec3(0, 1, 0), new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1), new Vec3(0, -1, 0)];

/** Nothing but air and liquid on the line from `from` to `to` (inside `target`, which ends it). */
export function lineClear(blockAt: (p: Vec3) => { name: string } | null, from: Vec3, to: Vec3, target: Vec3): boolean {
  const steps = Math.max(1, Math.ceil(from.distanceTo(to) / 0.05));
  const step = to.minus(from).scaled(1 / steps);
  let cur = from.clone();
  let last = '';
  for (let i = 0; i <= steps; i++, cur = cur.plus(step)) {
    const cell = cur.floored();
    if (cell.equals(target)) return true;
    const key = cell.toString();
    if (key === last) continue;
    last = key;
    if (!SEE_THROUGH.has(blockAt(cell)?.name ?? '')) return false;
  }
  return true;
}

/**
 * A point inside the liquid at `p` that the eye sees along a clear line, within the bucket's reach:
 * near a face of it that opens on air or liquid, nearest the eye first. None, if rock is in the way.
 */
export function scoopAim(blockAt: (p: Vec3) => { name: string } | null, eye: Vec3, p: Vec3, reach = 4.3): Vec3 | undefined {
  const c = p.offset(0.5, 0.5, 0.5);
  return FACES.filter((f) => SEE_THROUGH.has(blockAt(p.plus(f))?.name ?? ''))
    .map((f) => c.plus(f.scaled(0.4)))
    .sort((a, b) => a.distanceTo(eye) - b.distanceTo(eye))
    .find((a) => a.distanceTo(eye) <= reach && lineClear(blockAt, eye, a, p));
}

/**
 * Somewhere to fill a bucket from the source at `p`: in reach of it along a clear line, or beside it in
 * a tunnel the walk digs (feet or head), which opens it. Standing within 2 blocks was not enough: a
 * recording's bot, in its mine by a covered aquifer, scooped at four sources through rock ("nothing
 * happened" each time) and walked up to them for 15 s each.
 */
class GoalScoop extends goals.GoalNear {
  constructor(
    private readonly bot: Bot,
    private readonly p: Vec3,
  ) {
    super(p.x, p.y, p.z, 4);
  }
  override isEnd(node: Parameters<InstanceType<typeof goals.GoalNear>['isEnd']>[0]): boolean {
    const dx = this.p.x - node.x;
    const dy = this.p.y - node.y;
    const dz = this.p.z - node.z;
    if ((dy === 0 || dy === 1) && Math.abs(dx) + Math.abs(dz) === 1) return true;
    if (dx * dx + dz * dz > 25 || Math.abs(dy) > 5) return false;
    return Boolean(scoopAim((q) => this.bot.blockAt(q), new Vec3(node.x + 0.5, node.y + 1.62, node.z + 0.5), this.p));
  }
}

/** fillBucket(liquid = 'water'): fill an empty bucket from the nearest source block. */
export async function fillBucket(ctx: SkillContext, liquid = 'water'): Promise<string> {
  const { bot, mcData } = ctx;
  const kind = String(liquid).toLowerCase().includes('lava') ? 'lava' : 'water';
  const full = `${kind}_bucket`;
  if (!bot.inventory.items().some((i) => i.name === 'bucket')) throw new SkillError('No empty bucket (3 iron ingots in a V shape make one)');
  const id = mcData.blocksByName[kind]!.id;
  const here = bot.entity.position;
  const blockAt = (q: Vec3) => bot.blockAt(q);
  const airSide = (p: Vec3) => FACES.some((f) => /^(cave_|void_)?air$/.test(bot.blockAt(p.plus(f))?.name ?? ''));
  const found = bot
    .findBlocks({ matching: (blk: Block) => blk.type === id && Number(blk.getProperties().level ?? blk.metadata) === 0, maxDistance: 48, count: 400 })
    .map((p) => ({ p, open: isOpenAbove(bot, p), side: airSide(p) }));
  // Water it could not get to before (up a cliff, behind a wall) is left out.
  const sources = rankSources(here, found.filter((s) => !isUnreachable(bot, s.p)));
  if (!found.length) {
    const back = kind === 'water' ? ': go back to water seen before ("water (overworld)" under Places you know), or explore' : '';
    throw new SkillError(`No ${kind} source block within 48 blocks${back}`);
  }
  if (!sources.length) throw new SkillError(`The ${kind} within 48 blocks could not be reached; explore to find more`);
  const eye = () => bot.entity.position.offset(0, 1.62, 0);
  const scoop = async (p: Vec3): Promise<boolean> => {
    const aim = scoopAim(blockAt, eye(), p);
    if (!aim) return false;
    await equipNamed(ctx, 'bucket');
    await abortable(ctx, bot.lookAt(aim, true));
    bot.activateItem();
    for (let i = 0; i < 10 && !bot.inventory.items().some((it) => it.name === full); i++) await sleepCtx(ctx, 100);
    bot.deactivateItem();
    return bot.inventory.items().some((it) => it.name === full);
  };
  const errors: string[] = [];
  let walks = 0;
  // A source that takes a dive to reach: stop the walk while there is air enough to get back, before
  // the surface reflex calls the whole action off, and leave that pool be. Recording 48's bot, deep
  // in a cave, swam for the same source 8 blocks into a flooded passage in 15 turns running (6
  // minutes); the reflex pulled it out at air 11-12 each time (once it was back to air with 3 left),
  // and as the action was called off nothing marked the pool.
  const lowAir = () => (headUnderWater(bot) && readAir(bot) >= 0 && readAir(bot) <= 15 ? 'ran low on air under water on the way' : undefined);
  const leavePool = (p: Vec3) => {
    const me = bot.entity.position;
    for (const s of found) if (s.p.distanceTo(p) <= 8 || s.p.distanceTo(me) <= 6) markUnreachable(bot, s.p);
  };
  // Walks of 15 s, one after another while each brings the bot 4 blocks or more nearer and the
  // action has time left: a walk that ran out of time still gaining ground says the water is far,
  // not out of reach. Recording 73's bot, on a mountainside with the nearest water 30 to 60 blocks
  // off and down in the rock, ran out of time on each walk on its way there ("on its way, got 16
  // blocks from the start"), marked that pool out of reach, explored, and set off for the next:
  // 28 turns and 10 minutes for one bucket of water.
  let onWay: string | undefined;
  // A search that ran out of time is the pathfinder's own error, not a SkillError ("Took to long to
  // decide path to goal!"): the way is too long or tangled to plan in one go, which says nothing of
  // whether the water can be got to. Recording 85's bot, on the surface at y 94 to 103 with the
  // nearest water 40 to 50 blocks down in caves, had six walks in three calls end so, marked each
  // pool out of reach and went on to the next. It now goes on in short walks of 8 blocks along the
  // straight line to the water, each cheap to plan (as explore does), and plans the whole way again
  // from nearer.
  const searchOut = (err: unknown) => (err as Error)?.name === 'Timeout' || /to+ long to decide path/i.test((err as Error)?.message ?? '');
  const legsTo = async (p: Vec3): Promise<number> => {
    const start = bot.entity.position.distanceTo(p);
    for (let i = 0; i < 6 && timeLeft(ctx) > 15_000; i++) {
      const me = bot.entity.position.clone();
      const v = p.offset(0.5, 0.5, 0.5).minus(me);
      const d = v.norm();
      if (d <= 7 || scoopAim(blockAt, eye(), p)) break;
      const t = me.plus(v.scaled(Math.min(8, d - 4) / d));
      try {
        await gotoGoal(ctx, new goals.GoalNear(t.x, t.y, t.z, 2), 12_000, { stopIf: lowAir });
      } catch (err) {
        checkAbort(ctx);
        if (/ran low on air/.test((err as Error).message)) throw err;
      }
      if (bot.entity.position.distanceTo(me) < 2) break;
    }
    return start - bot.entity.position.distanceTo(p);
  };
  const walkOn = async (p: Vec3): Promise<void> => {
    let searched = 0;
    for (let leg = 1; ; leg++) {
      const before = bot.entity.position.distanceTo(p);
      try {
        return await gotoGoal(ctx, new GoalScoop(bot, p), 15_000, { stopIf: lowAir });
      } catch (err) {
        checkAbort(ctx);
        if (searchOut(err) && searched < 2 && timeLeft(ctx) > 15_000) {
          searched++;
          const got = await legsTo(p);
          const off = bot.entity.position.distanceTo(p);
          log.debug(`fillBucket: no way to the ${kind} at ${fmt(p)} planned in time; ${Math.round(got)} blocks nearer in short walks, ${Math.round(off)} off`);
          if (scoopAim(blockAt, eye(), p)) return;
          if (got >= 4 && searched < 2 && timeLeft(ctx) >= 20_000) continue;
          if (got >= 4) {
            throw Object.assign(new SkillError(`On the way to the ${kind} at ${fmt(p)}, ${Math.round(off)} blocks off (${Math.round(got)} nearer in short walks, the whole way too long to plan at once), when this action's time ran out: call fillBucket('${kind}') again to go on`), { onWay: true });
          }
          throw err;
        }
        const left = bot.entity.position.distanceTo(p);
        if (!(err instanceof SkillError) || !/took longer than/.test(err.message) || before - left < 4) throw err;
        if (scoopAim(blockAt, eye(), p)) return;
        if (leg >= 4 || timeLeft(ctx) < 20_000) {
          throw Object.assign(new SkillError(`On the way to the ${kind} at ${fmt(p)}, ${Math.round(left)} blocks off (${Math.round(before - left)} nearer in the last 15 s), when this action's time ran out: call fillBucket('${kind}') again to go on`), { onWay: true });
        }
        log.debug(`fillBucket: walk to the ${kind} at ${fmt(p)} ran out of time ${Math.round(before - left)} blocks nearer, ${Math.round(left)} off: walking on`);
      }
    }
  };
  for (const { p } of sources) {
    if (timeLeft(ctx) < 6000 || errors.length >= 4) break;
    // Still under water from the last try: no more walks under water this call.
    if (headUnderWater(bot) && readAir(bot) <= 15) break;
    // A pool a walk found no way to (marked below): not the next source of it either. Recording 47's
    // bot walked 15 s to one source of a pool down in the rock, then 15 s to the one beside it, in
    // two turns running.
    if (isUnreachable(bot, p)) continue;
    try {
      // In sight and reach already: scoop from here, as a player would, before walking anywhere.
      if (scoopAim(blockAt, eye(), p) && (await scoop(p))) return `filled a bucket with ${kind} at ${fmt(p)}`;
      if (walks >= 2) break;
      walks++;
      try {
        await walkOn(p);
      } catch (err) {
        // Under water when the walk stopped (low air, or a reflex cut the action short there).
        if (headUnderWater(bot) && readAir(bot) <= 15) leavePool(p);
        checkAbort(ctx);
        if ((err as { onWay?: boolean }).onWay) {
          onWay = (err as Error).message;
          break;
        }
        if (/ran low on air/.test((err as Error).message)) {
          // A source in reach from where it stopped (in the flooded way itself) will do, as a player
          // would scoop the water round them before swimming back.
          for (const s of found) {
            if (s.p.distanceTo(eye()) <= 5 && scoopAim(blockAt, eye(), s.p) && (await scoop(s.p))) return `filled a bucket with ${kind} at ${fmt(s.p)}, under water`;
          }
          errors.push(`${fmt(p)}: ${(err as Error).message}; left that pool be`);
          continue;
        }
        if (!scoopAim(blockAt, eye(), p)) {
          for (const s of found) if (s.p.distanceTo(p) <= 4) markUnreachable(bot, s.p);
          throw err;
        }
      }
      if (!scoopAim(blockAt, eye(), p)) {
        markUnreachable(bot, p);
        errors.push(`${fmt(p)}: rock between it and the bot at ${fmt(bot.entity.position.floored())}`);
        continue;
      }
      if (await scoop(p)) return `filled a bucket with ${kind} at ${fmt(p)}`;
      markUnreachable(bot, p);
      errors.push(`${fmt(p)}: nothing happened`);
    } catch (err) {
      checkAbort(ctx);
      markUnreachable(bot, p);
      errors.push(`${fmt(p)}: ${(err as Error).message}`);
    }
  }
  if (onWay) throw new SkillError(errors.length ? `${onWay} (before that: ${errors.join('; ')})` : onWay);
  // Out of time before trying any (the bucket was crafted in the same action): say so, so the next
  // turn just tries again rather than reading an empty failure.
  if (!errors.length) {
    throw new SkillError(`Out of time for this action before reaching the ${kind} (nearest source at ${fmt(sources[0]!.p)}): call fillBucket('${kind}') again`);
  }
  throw new SkillError(`Could not fill the bucket (${errors.join('; ')})`);
}

/**
 * Liquid sources, cheapest to get to first. Not by straight-line distance: from the surface, cave
 * water 18 blocks down is "nearer" than a pond 25 blocks off, but means digging a stair down to
 * it (run 14 went down to y 2 after an aquifer and never filled the bucket). So a block of height
 * to go down counts as 2.5 blocks of walking and one to climb as 1.5, past the first block either
 * way (a pond's surface is a block below the bank). Ones with air over them come first: the
 * bucket can't reach one under a block. Then ones with air beside them (`side`): the inside of a
 * covered pocket is seen from nowhere until a wall of it is dug open.
 */
export function rankSources<T extends { p: Vec3; open: boolean; side?: boolean }>(here: Vec3, sources: T[]): T[] {
  const cost = (s: T) => {
    const flat = Math.hypot(s.p.x - here.x, s.p.z - here.z);
    const down = Math.max(0, Math.floor(here.y) - s.p.y - 1);
    const up = Math.max(0, s.p.y - Math.floor(here.y) - 1);
    return flat + 2.5 * down + 1.5 * up;
  };
  return sources
    .map((s) => ({ s, c: cost(s) }))
    .sort((a, b) => Number(b.s.open) - Number(a.s.open) || Number(b.s.side ?? false) - Number(a.s.side ?? false) || a.c - b.c)
    .map((x) => x.s);
}

function isOpenAbove(bot: Bot, p: Vec3): boolean {
  const above = bot.blockAt(p.offset(0, 1, 0));
  return Boolean(above && (above.name === 'air' || above.name === 'cave_air'));
}

// --- eyes of ender ------------------------------------------------------------------------------

export interface EyeThrow {
  from: { x: number; z: number };
  dx: number;
  dz: number;
}

const throwsByBot = new WeakMap<Bot, EyeThrow[]>();

/** Where two throws' lines cross, if they are far enough apart and not nearly parallel. */
export function triangulate(a: EyeThrow, b: EyeThrow): { x: number; z: number } | undefined {
  const apart = Math.hypot(a.from.x - b.from.x, a.from.z - b.from.z);
  const cross = a.dx * b.dz - a.dz * b.dx; // sin of the angle between them
  if (apart < 20 || Math.abs(cross) < Math.sin((5 * Math.PI) / 180)) return undefined;
  // a.from + t*a.d = b.from + s*b.d
  const t = ((b.from.x - a.from.x) * b.dz - (b.from.z - a.from.z) * b.dx) / cross;
  if (t < 0) return undefined; // behind the first throw
  return { x: Math.round(a.from.x + t * a.dx), z: Math.round(a.from.z + t * a.dz) };
}

export function compass(dx: number, dz: number): string {
  const names = ['south', 'south-west', 'west', 'north-west', 'north', 'north-east', 'east', 'south-east'];
  // Minecraft: +z is south, +x is east. atan2(-dx, dz) is 0 for south, growing clockwise seen from above.
  const angle = Math.atan2(-dx, dz);
  const i = Math.round(angle / (Math.PI / 4));
  return names[((i % 8) + 8) % 8]!;
}

/**
 * Where an item seen at `p`, perhaps still falling, comes to rest: the cell over the first block
 * under it with a top (or water, which it floats on), within 24 blocks down.
 */
export function restingPlace(bot: Bot, p: Vec3): Vec3 {
  const c = p.floored();
  for (let dy = 0; dy < 24; dy++) {
    const b = bot.blockAt(c.offset(0, -dy, 0));
    if (!b) break;
    if (/water/.test(b.name)) return c.offset(0, -dy + 1, 0);
    if (b.boundingBox === 'block') return c.offset(0, -dy + 1, 0);
  }
  return c;
}

/**
 * Swim out to an item floating on water and pick it up: look at it, hold forward, and jump to keep
 * the head up (and to climb a step on the way). Gives up when it gets no closer for 4 s. One that sank
 * (an eye drops from a few blocks up and goes down to the bottom of a sea before it floats up again,
 * half a block a second) is waited for over it, head up, for as long as it keeps moving up or down:
 * both late-chain bots swam out over their first eye, sunk 9 blocks down, and left it there.
 * One a mob takes (a dolphin picks up an item in the water and tosses it out again a moment later, a
 * new item where it lands) is gone from where it lay but not in the bag: the swim goes on to where it
 * was tossed, up to 4 times. A late-chain bot waited over its sunk eye with dolphins about, the eye
 * went, and the throw counted it picked up with one eye fewer in the bag.
 */
export async function swimToDrop(ctx: SkillContext, drop: Entity, maxMs: number): Promise<void> {
  const { bot } = ctx;
  const until = Date.now() + maxMs;
  const inWater = () => (bot.entity as unknown as { isInWater?: boolean }).isInWater === true;
  const itemName = droppedName(drop);
  const had = itemName ? countItem(bot, itemName) : 0;
  let best = Infinity;
  let bestAt = Date.now();
  let lastY = drop.position.y;
  let movedAt = Date.now();
  let waited = false;
  let takenBy: string | undefined;
  let handoffs = 0;
  const onCollect = (collector: Entity | undefined, collected: Entity | undefined) => {
    if (collected?.id === drop.id && collector && collector.id !== bot.entity.id) takenBy = collector.name ?? 'a mob';
  };
  bot.on('playerCollect', onCollect);
  stopMotion(ctx);
  try {
    while (Date.now() < until) {
      checkAbort(ctx);
      if (!bot.entities[drop.id]) {
        if (!itemName || handoffs >= 4) break;
        // The bag's count comes a moment after the item goes.
        await sleepCtx(ctx, 300);
        if (countItem(bot, itemName) > had) break;
        // Gone, not into the bag: taken by a mob. Watch for it tossed out again close by (a dolphin
        // lets go of it within a few seconds), and swim on to that one. Not every take is seen (a
        // dolphin took a tossed eye again with no word of it), so a short look even then.
        const taker = takenBy;
        const next = await tossedAgain(ctx, itemName, drop.position.clone(), Math.min(taker ? 10_000 : 5000, until - Date.now()));
        if (!next) {
          if (taker) throw new SkillError(`a ${taker} took the ${itemName.replace(/_/g, ' ')} and did not let it go close by`);
          break;
        }
        log.debug(`swimToDrop: ${taker ? `a ${taker}` : 'something'} took the drop; it was let go ${next.position.distanceTo(bot.entity.position).toFixed(1)} blocks off: swimming on to it`);
        drop = next;
        takenBy = undefined;
        handoffs++;
        best = Infinity;
        bestAt = Date.now();
        lastY = drop.position.y;
        movedAt = Date.now();
        continue;
      }
      const p = bot.entity.position;
      const d = drop.position;
      const flat = Math.hypot(d.x - p.x, d.z - p.z);
      if (Math.abs(d.y - lastY) > 0.2) {
        lastY = d.y;
        movedAt = Date.now();
      }
      const sunk = flat < 1.5 && p.y - d.y > 0.8 && isWaterBlock(bot.blockAt(d.floored()));
      if (flat < best - 0.5) {
        best = flat;
        bestAt = Date.now();
      } else if (sunk && Date.now() - movedAt < 5000) {
        bestAt = Date.now();
        if (!waited) log.debug(`swimToDrop: over the drop, ${(p.y - d.y).toFixed(1)} blocks down in the water: waiting for it to come up`);
        waited = true;
      } else if (Date.now() - bestAt > 4000) {
        throw new SkillError(
          sunk
            ? `the eye sank ${(p.y - d.y).toFixed(0)} blocks under the water and stopped there (at ${d.floored()})`
            : `no headway swimming to the eye on the water (${flat.toFixed(1)} blocks off, at ${p.floored()})`,
        );
      }
      await bot.lookAt(new Vec3(d.x, p.y + 1.62, d.z), true);
      bot.setControlState('forward', flat > 0.3);
      bot.setControlState('sprint', false);
      const collided = (bot.entity as unknown as { isCollidedHorizontally?: boolean }).isCollidedHorizontally === true;
      bot.setControlState('jump', inWater() || headUnderWater(bot) || collided);
      await sleepCtx(ctx, 100);
    }
    if (bot.entities[drop.id] && waited) {
      const d = drop.position;
      throw new SkillError(`the eye sank under the water and was still coming up (${(bot.entity.position.y - d.y).toFixed(0)} blocks down, at ${d.floored()}) when the time ran out`);
    }
    if (takenBy && itemName && countItem(bot, itemName) <= had) throw new SkillError(`a ${takenBy} took the ${itemName.replace(/_/g, ' ')}`);
  } finally {
    bot.removeListener('playerCollect', onCollect);
    stopMotion(ctx);
  }
}

function droppedName(e: Entity): string | undefined {
  return (e as Entity & { getDroppedItem?: () => { name: string } | null }).getDroppedItem?.()?.name;
}

/**
 * An item a mob took, let go again: a dolphin holds one a few seconds before it tosses it out (a
 * new item), sometimes longer while it swims about. Looks within 24 blocks of where it was taken
 * and of the bot.
 */
async function tossedAgain(ctx: SkillContext, name: string, from: Vec3, ms: number): Promise<Entity | undefined> {
  const { bot } = ctx;
  const until = Date.now() + ms;
  for (;;) {
    const e = Object.values(bot.entities).find(
      (x) => x.name === 'item' && droppedName(x) === name && (x.position.distanceTo(from) < 24 || x.position.distanceTo(bot.entity.position) < 24),
    );
    if (e || Date.now() >= until) return e;
    await sleepCtx(ctx, 250);
  }
}

/**
 * throwEnderEye(): throw an eye of ender and watch it fly. Returns which way it went, whether it went
 * down (the stronghold is right here), whether it was picked up again, and where the last two throws
 * cross.
 */
export async function throwEnderEye(ctx: SkillContext): Promise<Record<string, unknown>> {
  const { bot } = ctx;
  if (!bot.inventory.items().some((i) => i.name === 'ender_eye')) throw new SkillError('No eye of ender in inventory');
  await equipNamed(ctx, 'ender_eye');
  // Look up into the air: used on an End portal frame the eye would go into the frame instead.
  await abortable(ctx, bot.look(bot.entity.yaw, 0.9, true));
  const start = bot.entity.position.clone();
  let eye: Entity | undefined;
  const onSpawn = (e: Entity) => {
    if (!eye && e.name === 'eye_of_ender' && e.position.distanceTo(start) < 4) eye = e;
  };
  bot.on('entitySpawn', onSpawn);
  const samples: Vec3[] = [];
  try {
    bot.activateItem();
    for (let i = 0; i < 20 && !eye; i++) await sleepCtx(ctx, 100);
    if (!eye) throw new SkillError('The eye was not thrown (nothing flew off). Try again from an open spot.');
    // It flies for about 4 seconds, then drops or breaks.
    for (let i = 0; i < 45 && bot.entities[eye.id]; i++) {
      samples.push(eye.position.clone());
      await sleepCtx(ctx, 100);
    }
  } finally {
    bot.removeListener('entitySpawn', onSpawn);
  }
  if (samples.length < 3) throw new SkillError('Lost sight of the eye straight away; try again');
  const first = samples[0]!;
  const last = samples.at(-1)!;
  const dx = last.x - first.x;
  const dz = last.z - first.z;
  const flat = Math.hypot(dx, dz);
  const peak = Math.max(...samples.map((p) => p.y));
  const wentDown = flat < 3 || last.y < peak - 1.5;
  const result: Record<string, unknown> = { from: fmt(start), flewBlocks: Math.round(flat * 10) / 10 };
  if (flat >= 0.5) {
    const t: EyeThrow = { from: { x: start.x, z: start.z }, dx: dx / flat, dz: dz / flat };
    result.direction = compass(t.dx, t.dz);
    result.vector = { dx: Math.round(t.dx * 100) / 100, dz: Math.round(t.dz * 100) / 100 };
    const list = throwsByBot.get(bot) ?? [];
    const prev = list.at(-1);
    list.push(t);
    throwsByBot.set(bot, list.slice(-10));
    if (prev) {
      const where = triangulate(prev, t);
      result.estimate = where ? { x: where.x, z: where.z, note: 'where this throw and the previous one cross (rough)' } : 'previous throw too close or too parallel to cross';
    }
  }
  result.wentDown = wentDown;
  if (wentDown) result.note = 'The eye went down here: the stronghold is close, probably below. Dig down nearby.';

  // Pick the eye up again if it dropped. It drops from where it hung in the air, a few blocks up, and
  // the server sends a dropped item's place about once a second: the walk goes to where it comes to
  // rest, the first block with a top under it, not to where it was first seen. A walk to that spot in
  // the air finds no way there: in the stronghold runs 6 of the 8 eyes that dropped were left lying,
  // the walk giving up ("Took to long to decide path to goal!", or out of time after hundreds of plans).
  await sleepCtx(ctx, 400);
  const seen = Object.values(bot.entities).find((e) => e.name === 'item' && e.position.distanceTo(last) < 5 && droppedName(e) === 'ender_eye');
  result.eyeDropped = Boolean(seen);
  if (seen && timeLeft(ctx) > 8000) {
    let drop: Entity = seen;
    // Back in the bag, not just gone from where it lay: a mob can take it (a dolphin in the sea).
    const had = countItem(bot, 'ender_eye');
    const back = () => countItem(bot, 'ender_eye') > had;
    let takenBy: string | undefined;
    const onCollect = (collector: Entity | undefined, collected: Entity | undefined) => {
      if (collected?.id === drop.id && collector && collector.id !== bot.entity.id) takenBy = collector.name ?? 'a mob';
    };
    bot.on('playerCollect', onCollect);
    try {
      const rest = restingPlace(bot, drop.position);
      const onWater = () => isWaterBlock(bot.blockAt(restingPlace(bot, drop.position).offset(0, -1, 0)));
      // Within a block of it is close enough to pick it up; its own block may be one the bot cannot
      // stand in (leaves, a slope's edge).
      let walkErr: Error | undefined;
      await gotoGoal(ctx, new goals.GoalNear(rest.x, rest.y, rest.z, 1), Math.min(20_000, timeLeft(ctx) - 3000)).catch((e: Error) => {
        checkAbort(ctx);
        walkErr = e;
      });
      for (let i = 0; i < 6 && bot.entities[drop.id]; i++) await sleepCtx(ctx, 250);
      // Taken from the water on the way (a dolphin plays with an item there and tosses it out again
      // a moment later): out to where it was tossed.
      if (!bot.entities[drop.id] && !back() && takenBy) {
        const again = await tossedAgain(ctx, 'ender_eye', drop.position.clone(), Math.min(10_000, timeLeft(ctx) - 8000));
        if (again) {
          log.debug(`throwEnderEye: a ${takenBy} took the eye; it let it go ${again.position.distanceTo(bot.entity.position).toFixed(1)} blocks off`);
          drop = again;
          takenBy = undefined;
        }
      }
      // Floating on a lake: out to it at the surface, as a player swims for it. The walk there goes
      // down to the bottom, or is turned down for it: in a stronghold run an eye that came down on a
      // lake was left there, "Stopped walking: the route went down under water".
      if (bot.entities[drop.id] && onWater() && timeLeft(ctx) > 5000) {
        await swimToDrop(ctx, drop, Math.min(40_000, timeLeft(ctx) - 3000)).catch((e: Error) => {
          checkAbort(ctx);
          walkErr = e;
        });
        for (let i = 0; i < 6 && bot.entities[drop.id]; i++) await sleepCtx(ctx, 250);
      }
      // Still lying there (it landed after the walk began, somewhere else, or a block beside it is
      // not near enough): onto where it lies now.
      else if (bot.entities[drop.id] && timeLeft(ctx) > 6000) {
        const now = restingPlace(bot, drop.position);
        await gotoGoal(ctx, new goals.GoalNear(now.x, now.y, now.z, 0), Math.min(8000, timeLeft(ctx) - 3000)).catch(() => checkAbort(ctx));
        for (let i = 0; i < 6 && bot.entities[drop.id]; i++) await sleepCtx(ctx, 250);
      }
      if (!back() && takenBy) throw new SkillError(`a ${takenBy} took it`);
      if (!back() && walkErr) throw walkErr;
      result.pickedUp = back() || (bot.entities[drop.id] ? 'no: it still lay where it dropped' : 'no: it went from where it lay, but not into the bag');
    } catch (err) {
      checkAbort(ctx);
      result.pickedUp = `no: ${(err as Error).message}`;
    } finally {
      bot.removeListener('playerCollect', onCollect);
    }
  } else if (!seen) {
    result.note = `${result.note ? `${result.note} ` : ''}The eye broke.`;
  }
  return result;
}

// --- beds ---------------------------------------------------------------------------------------

const SIDES = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];

/**
 * A test for cells within 2 blocks of a nether portal, for portal blocks within `radius` (and 4 up
 * or down) of `center`. A bed set down there is no bed to carry on: dug up in the morning it drops
 * as an item, and an item that touches a portal goes through it. Recording 83's bot, out of its
 * portal at y -54 at night, set its bed down a block from the portal, slept, broke the bed and did
 * not get it back, with 6 slots free in its bag.
 */
function portalNear(bot: Bot, center: Vec3, radius: number): (p: Vec3) => boolean {
  const portals: Vec3[] = [];
  const r = radius + 2;
  for (let dx = -r; dx <= r; dx++) {
    for (let dz = -r; dz <= r; dz++) {
      for (let dy = -4; dy <= 4; dy++) {
        const p = center.offset(dx, dy, dz);
        if (bot.blockAt(p)?.name === 'nether_portal') portals.push(p);
      }
    }
  }
  return (p: Vec3) => portals.some((q) => Math.abs(q.x - p.x) <= 2 && Math.abs(q.y - p.y) <= 2 && Math.abs(q.z - p.z) <= 2);
}

/**
 * Where a bed fits, nearest first: a free cell on solid ground for its foot, a free cell beside it for
 * its head, and room to stand behind the foot. A bed's head goes the way the player faces, so placed
 * from there it lies along that line (placed from anywhere else it can point into a wall, and the
 * server refuses it).
 */
export function bedSpots(bot: Bot, radius = 4): Array<{ foot: Vec3; stand: Vec3 }> {
  const feet = bot.entity.position.floored();
  const byPortal = portalNear(bot, feet, radius + 1);
  const fluid = (b: Block | null) => Boolean(b && /water|lava/.test(b.name));
  const free = (p: Vec3) => {
    const b = bot.blockAt(p);
    return isPlaceableAt(b) && !fluid(b) && !fluid(bot.blockAt(p.offset(0, 1, 0)));
  };
  const open = (p: Vec3) => {
    const b = bot.blockAt(p);
    return Boolean(b && b.boundingBox === 'empty' && !fluid(b));
  };
  // The server will not let a player sleep with a solid block over either half ("obstructed").
  const roofed = (p: Vec3) => bot.blockAt(p.offset(0, 1, 0))?.boundingBox === 'block';
  const out: Array<{ foot: Vec3; stand: Vec3; score: number }> = [];
  for (let dx = -radius; dx <= radius; dx++) {
    for (let dz = -radius; dz <= radius; dz++) {
      for (let dy = -2; dy <= 2; dy++) {
        const foot = feet.offset(dx, dy, dz);
        if (!free(foot) || roofed(foot) || byPortal(foot) || !isSolid(bot.blockAt(foot.offset(0, -1, 0)))) continue;
        for (const dir of SIDES) {
          const head = foot.plus(dir);
          const stand = foot.minus(dir);
          if (head.equals(feet) || head.equals(feet.offset(0, 1, 0)) || byPortal(head)) continue;
          if (!free(head) || roofed(head) || !open(stand) || !open(stand.offset(0, 1, 0)) || !isSolid(bot.blockAt(stand.offset(0, -1, 0)))) continue;
          const score = stand.distanceTo(feet) + Math.abs(dy) * 2 + (isSolid(bot.blockAt(head.offset(0, -1, 0))) ? 0 : 3);
          out.push({ foot, stand, score });
        }
      }
    }
  }
  return out.sort((a, b) => a.score - b.score).map(({ foot, stand }) => ({ foot, stand }));
}

/**
 * Dig a bed's room out of the wall at the bot's feet: two cells in a line from it, two high (the
 * server refuses sleep under a solid block), on solid floor, with nothing to let water or lava in.
 * True if a room was cleared.
 */
async function digBedRoom(ctx: SkillContext): Promise<boolean> {
  const { bot } = ctx;
  const { digAt, digSafety } = await import('./progression.js');
  const feet = bot.entity.position.floored();
  const fluid = (p: Vec3) => /water|lava/.test(bot.blockAt(p)?.name ?? '');
  const keep = /ore|obsidian|spawner|chest|furnace|table|_bed|portal|bedrock|torch/;
  const clear = (p: Vec3) => bot.blockAt(p)?.boundingBox === 'empty' && !fluid(p);
  const cellOk = (p: Vec3) => {
    const b = bot.blockAt(p);
    if (!b || fluid(p) || fluid(p.offset(0, 1, 0))) return false;
    if (clear(p)) return true;
    return isSolid(b) && b.diggable !== false && !keep.test(b.name) && digSafety(bot, p).ok;
  };
  const up = (p: Vec3) => p.offset(0, 1, 0);
  const byPortal = portalNear(bot, feet, 2);
  for (const dir of [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)]) {
    const foot = feet.plus(dir);
    const head = foot.plus(dir);
    const cells = [foot, up(foot), head, up(head)];
    if (byPortal(foot) || byPortal(head)) continue;
    if (!isSolid(bot.blockAt(foot.offset(0, -1, 0))) || !isSolid(bot.blockAt(head.offset(0, -1, 0))) || !cells.every(cellOk)) continue;
    try {
      ctx.log(`no room for the bed: digging it a space at (${foot.x}, ${foot.y}, ${foot.z})`);
      for (const p of cells) if (!clear(p)) await digAt(ctx, p);
      if (cells.every(clear)) return true;
    } catch (err) {
      checkAbort(ctx);
      ctx.log(`bed space: ${(err as Error).message}`);
    }
  }
  return false;
}

/**
 * sleepInBed(): sleep in the nearest bed (placing one from inventory if there is none) to skip the
 * night. A bed it put down is picked up again in the morning and carried on, as a player does.
 */
async function sleepInBed(ctx: SkillContext): Promise<string> {
  const { bot, mcData } = ctx;
  if (bot.isSleeping) {
    // Put to bed by an earlier action that was stopped: lie on until morning, as before.
    const woke = new Promise<void>((r) => bot.once('wake', () => r()));
    await abortableWithin(ctx, woke, Math.max(1000, Math.min(15_000, timeLeft(ctx) - 3000)), 'waiting for morning').catch((err) => {
      checkAbort(ctx);
      if (bot.isSleeping) throw err;
    });
    return `was in bed already and slept on; it is ${bot.time.isDay ? 'day' : 'still night'} now. A bed set down for the night is still there: dig it to carry it on.`;
  }
  const bedIds = Object.values(mcData.blocksByName)
    .filter((b) => b.name.endsWith('_bed'))
    .map((b) => b.id);
  let bed = bot.findBlock({ matching: bedIds, maxDistance: 32 });
  let placed = false;
  if (!bed) {
    const item = bot.inventory.items().find((i) => i.name.endsWith('_bed'));
    if (!item) throw new SkillError('No bed within 32 blocks and none in inventory (3 wool of one colour + 3 planks make one)');
    const errors: string[] = [];
    // Close by if there is room; else walk to open ground further off, as a player would (a bot in
    // a cramped spot at dusk lost its night to "no spot within 4 blocks").
    let spots = bedSpots(bot);
    if (!spots.length) spots = bedSpots(bot, 12);
    // Down a mine there is often no two-block floor anywhere: dig one out of the wall, as a player
    // does (recording 38 lost a night to "no spot within 12 blocks" at y 49).
    if (!spots.length && (await digBedRoom(ctx))) spots = bedSpots(bot, 2);
    // Stand behind the foot, facing the way the bed is to lie; any free spot only if none has room.
    const tries: Array<{ foot: Vec3; stand?: Vec3 }> = spots.length ? spots.slice(0, 5) : findPlacementSpots(ctx).slice(0, 3).map((foot) => ({ foot }));
    for (const { foot, stand } of tries) {
      try {
        if (stand && !bot.entity.position.floored().equals(stand)) await gotoGoal(ctx, new goals.GoalBlock(stand.x, stand.y, stand.z), stand.distanceTo(bot.entity.position) > 6 ? 25_000 : 15_000);
        await placeAt(ctx, item.name, foot);
        bed = bot.findBlock({ matching: bedIds, maxDistance: 6 });
        if (bed) {
          placed = true;
          break;
        }
      } catch (err) {
        checkAbort(ctx);
        errors.push((err as Error).message);
      }
    }
    if (!bed) {
      const why = spots.length ? errors.slice(0, 3).join('; ') : `no spot within 12 blocks with room for a bed (2 blocks long, dry, on solid ground)${errors.length ? `; ${errors[0]}` : ''}`;
      throw new SkillError(`Could not place the bed (${why}). Move to open dry ground and try again.`);
    }
  }
  await goNear(ctx, bed.position, 2);
  // A bed just placed reaches the bot one half at a time; mineflayer refuses "half a bed".
  const isBed = (p: Vec3) => Boolean(bot.blockAt(p)?.name.endsWith('_bed'));
  const sides = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
  for (let i = 0; i < 15 && !sides.some((d) => isBed(bed!.position.plus(d))); i++) await sleepCtx(ctx, 100);
  const pickUp = async (): Promise<string> => {
    if (!placed) return '';
    const b = bot.blockAt(bed!.position);
    if (!b?.name.endsWith('_bed')) return '';
    try {
      // Room for it first: recording 85's bot, its bag full after a night at y -56, broke its bed and
      // left it lying 0.4 blocks from its feet (62:54).
      const { makeRoom } = await import('./progression.js');
      await makeRoom(ctx, b.name);
      await abortableWithin(ctx, bot.dig(b, true), 5000, 'picking the bed up');
      const hasBed = () => bot.inventory.items().some((it) => it.name.endsWith('_bed'));
      for (let i = 0; i < 24 && !hasBed(); i++) {
        // The bed drops from its head half, a block on from the half found, and can roll further:
        // walk onto the drop itself (one bot left its bed lying there after a night's sleep).
        if (i === 3 || i === 12) {
          const drop = Object.values(bot.entities).find(
            (e) => e.name === 'item' && e.position.distanceTo(bed!.position) < 6 && Boolean((e as Entity & { getDroppedItem?: () => { name: string } | null }).getDroppedItem?.()?.name.endsWith('_bed')),
          );
          if (drop) await gotoGoal(ctx, new goals.GoalNear(drop.position.x, drop.position.y, drop.position.z, 0.3), 5000).catch(() => {});
          else await goNear(ctx, bed!.position, 0).catch(() => {});
        }
        await sleepCtx(ctx, 150);
      }
      if (hasBed()) return ' Picked the bed up again to carry it on.';
      // Say where the bed went, for the logs: still lying near, or gone from sight (a portal, lava, a drop).
      const lying = Object.values(bot.entities).find(
        (e) => e.name === 'item' && e.position.distanceTo(bed!.position) < 16 && Boolean((e as Entity & { getDroppedItem?: () => { name: string } | null }).getDroppedItem?.()?.name.endsWith('_bed')),
      );
      log.debug(
        `sleepInBed: the bed broken at ${bed!.position} was not picked up; ${lying ? `it lies at ${lying.position.floored()}, ${lying.position.distanceTo(bot.entity.position).toFixed(1)} blocks from the bot at ${bot.entity.position.floored()}` : 'no bed lying within 16 blocks'}`,
      );
      return ' Broke the bed but did not get it back.';
    } catch (err) {
      checkAbort(ctx);
      return ` Could not pick the bed up: ${(err as Error).message}`;
    }
  };
  // When the server turns the bed down it says why on the action bar ("You may not rest now; there
  // are monsters nearby", "...the bed is too far away", "This bed is obstructed"), while mineflayer
  // only times out with "bot is not sleeping". Keep what it said.
  let said = '';
  const onBar = (m: unknown) => {
    said = String(m);
  };
  const onMsg = (text: string, position?: string) => {
    if (position === 'game_info' || /\b(rest|sleep|bed)\b/i.test(text)) said = text;
  };
  bot.on('actionBar', onBar);
  bot.on('messagestr', onMsg);
  try {
    for (let attempt = 1; ; attempt++) {
      said = '';
      try {
        await abortableWithin(ctx, bot.sleep(bot.blockAt(bed.position) ?? bed), 5000, 'getting into bed');
        break;
      } catch (err) {
        checkAbort(ctx);
        const raw = (err as Error).message;
        const msg = /not sleeping/.test(raw) && said ? said : raw;
        if (attempt < 2 && /half bed/.test(msg)) {
          await sleepCtx(ctx, 500);
          continue;
        }
        // Too far by the server's count: step right up to it and try once more.
        if (attempt < 2 && /too far/i.test(msg)) {
          await goNear(ctx, bed.position, 1).catch(() => {});
          continue;
        }
        const why = /monsters (are )?nearby/i.test(msg)
          ? 'monsters are close: deal with them or move away first'
          : /not night|only at night|sleep only/i.test(msg)
            ? 'it is not night yet'
            : /obstructed/i.test(msg)
              ? 'the bed is obstructed (a block over it): set it down somewhere open'
              : /not sleeping/.test(raw)
                ? 'the server did not put the bot to bed and gave no reason'
                : msg;
        throw new SkillError(`Could not sleep: ${why}.${await pickUp()}`);
      }
    }
  } finally {
    bot.off('actionBar', onBar);
    bot.off('messagestr', onMsg);
  }
  // With every player in bed the night is skipped in about 5 seconds.
  const woke = new Promise<void>((r) => bot.once('wake', () => r()));
  await abortableWithin(ctx, woke, Math.max(1000, Math.min(15_000, timeLeft(ctx) - 8000)), 'waiting for morning').catch((err) => {
    checkAbort(ctx);
    if (!bot.isSleeping) return;
    throw err;
  });
  const at = fmt(bed.position);
  const day = bot.time.isDay ? 'day' : 'still night';
  return `slept in the bed at ${at}; it is ${day} now.${await pickUp()}`;
}

export const ADVANCED_SKILLS: SkillDef[] = [
  {
    name: 'useItemOn',
    signature: 'useItemOn(item, pos)',
    description:
      'Hold an item and use it on the block at {x,y,z} (its top face): flint_and_steel on a portal frame\'s bottom obsidian, ender_eye on an end_portal_frame, a bucket on water or lava, bone_meal...',
    keywords: ['use', 'light', 'portal', 'flint', 'steel', 'ender', 'eye', 'frame', 'activate', 'bucket'],
    source: 'base',
    run: useItemOn,
  },
  {
    name: 'fillBucket',
    signature: "fillBucket(liquid = 'water')",
    description: 'Fill an empty bucket from the nearest water (or lava) source block within 48 blocks.',
    keywords: ['bucket', 'water', 'lava', 'fill'],
    source: 'base',
    run: fillBucket,
  },
  {
    name: 'throwEnderEye',
    signature: 'throwEnderEye()',
    description:
      'Throw an eye of ender towards the stronghold: {direction, vector, wentDown, estimate (where two throws cross), pickedUp}. It drops back 4 times in 5, or breaks.',
    keywords: ['eye', 'ender', 'stronghold', 'throw', 'find', 'end', 'portal'],
    source: 'base',
    run: throwEnderEye,
  },
  {
    name: 'sleepInBed',
    signature: 'sleepInBed()',
    description: 'Sleep in the nearest bed (or place one from inventory, and pick it up again after) to skip the night; only at night with no monsters close.',
    keywords: ['sleep', 'bed', 'night', 'spawn', 'respawn'],
    source: 'base',
    run: sleepInBed,
  },
];
