// Bartering with piglins: a gold ingot handed to an adult piglin is looked over for about six seconds
// and paid for with something from the game's barter table, thrown toward the player. Per ingot
// (the 26.1 server's loot table, weights out of 469): ender pearls 2.1% (2 to 4), string 4.3% (3 to
// 9), a fire resistance potion 1.7% and a splash one 1.7%, spectral arrows 8.5% (6 to 12), obsidian
// 8.5%, crying obsidian, leather, soul sand, nether bricks, gravel and blackstone 8.5% each, and a few
// others. About 0.064 pearls an ingot: twelve pearls would take some 190 ingots, so the hunt for
// endermen stays the way to pearls, and gold carried spare is traded when piglins are in sight.
//
// As a player does it: in the Nether, wearing a piece of gold armour (piglins go for a player with
// none), walk up to a piglin it can see, hold out an ingot and use it on the piglin (right click),
// one ingot to one piglin at a time. Babies take gold and give nothing back; a piglin holding gold in
// its off hand is still looking one over and takes no more. Never hit one: one blow and every piglin
// about turns on the player. Nothing is dug here: breaking gold ore near piglins angers every one
// within 16 blocks, seen or not, and the bot's walks, tunnels and digs keep off it (src/bot/piglinGuard.ts);
// opening a chest or barrel angers those that see it.

import pathfinderPkg from 'mineflayer-pathfinder';
import type { Bot } from 'mineflayer';
import type { Entity } from 'prismarine-entity';
import { countItem, formatDelta, inventoryCounts, inventoryDelta } from '../bot/inventory.js';
import { inPlainSight } from '../bot/sightings.js';
import { wearsGold } from '../reflex/senses.js';
import { log } from '../log/logger.js';
import { checkAbort, gotoGoal, sleepCtx, timeLeft } from './helpers.js';
import { pickUpNearby } from './progression.js';
import { SkillError, type SkillContext, type SkillDef } from './types.js';

const { goals } = pathfinderPkg;

/** Piglin metadata, by minecraft-data 26.1's key order for the piglin: the baby flag. */
const BABY = 17;
/** How long a piglin looks a gold ingot over before it pays (119 ticks), and a little more. */
export const ADMIRE_MS = 6_000;
/** Within this, eyes to the piglin's middle, the bot uses an ingot on it: a player's reach is 3. */
export const HAND_REACH = 2.8;

/** What can be seen of a piglin, for the choice of whom to hand an ingot. */
export interface PiglinView {
  id: number;
  name: string;
  distance: number;
  baby: boolean;
  /** Gold in its off hand: it is looking an ingot over and takes no more. */
  admiring: boolean;
  seen: boolean;
}

export function viewPiglin(bot: Bot, e: Entity): PiglinView {
  const meta = (e as unknown as { metadata?: unknown[] }).metadata ?? [];
  const off = (e as unknown as { equipment?: Array<{ name?: string } | null | undefined> }).equipment?.[1];
  return {
    id: e.id,
    name: e.name ?? '',
    distance: e.position.distanceTo(bot.entity.position),
    baby: meta[BABY] === true,
    admiring: /gold/.test(off?.name ?? ''),
    seen: inPlainSight(bot, { position: e.position, height: e.height ?? 1.95 }),
  };
}

/**
 * The piglins to hand an ingot, nearest first: adults (not brutes: they never trade), in plain sight,
 * within `range`, not looking one over and not handed one in the last ADMIRE_MS (the off hand shows
 * the ingot only once the server says so). `tried` are those a hand-over came to nothing with.
 */
export function barterTargets(views: PiglinView[], given: Map<number, number>, tried: Set<number>, now: number, range = 24): PiglinView[] {
  return views
    .filter((v) => v.name === 'piglin' && !v.baby && !v.admiring && v.seen && v.distance <= range)
    .filter((v) => !tried.has(v.id) && now - (given.get(v.id) ?? -Infinity) > ADMIRE_MS)
    .sort((a, b) => a.distance - b.distance);
}

/**
 * Piglins the bot could not get to or that took no ingot, by bot, with the time: left alone for
 * MISS_MS, so a plan that trades when piglins are in sight does not walk at one across a lava sea
 * turn after turn.
 */
const missed = new WeakMap<Bot, Map<number, number>>();
export const MISS_MS = 5 * 60_000;

function missedNow(bot: Bot, now = Date.now()): Set<number> {
  const m = missed.get(bot);
  if (!m) return new Set();
  for (const [id, t] of m) if (now - t > MISS_MS) m.delete(id);
  return new Set(m.keys());
}

function noteMiss(bot: Bot, id: number): void {
  let m = missed.get(bot);
  if (!m) missed.set(bot, (m = new Map()));
  m.set(id, Date.now());
}

/** Adult piglins in plain sight within `range` blocks that would take an ingot now. */
export function piglinsToTrade(bot: Bot, range = 24): PiglinView[] {
  const views = Object.values(bot.entities)
    .filter((e) => e.name === 'piglin' && e !== bot.entity && e.isValid !== false)
    .map((e) => viewPiglin(bot, e));
  return barterTargets(views, new Map(), missedNow(bot), Date.now(), range);
}

/**
 * Hand up to `ingots` gold ingots, one at a time, to adult piglins in plain sight, and pick up what they
 * throw back. In the Nether only, with gold armour on. Returns what came of it.
 */
export async function barterWithPiglins(ctx: SkillContext, ingots = 8): Promise<string> {
  const { bot } = ctx;
  if (!/nether/.test(String(bot.game.dimension))) {
    throw new SkillError('piglins trade in the Nether only (in the Overworld they turn into zombified piglins)');
  }
  if (!wearsGold(bot)) throw new SkillError('no gold armour on: piglins go for a player wearing none. Put on a golden helmet first.');
  const carried = countItem(bot, 'gold_ingot');
  if (carried === 0) throw new SkillError('no gold ingots carried (nine gold nuggets make one)');
  const want = Math.max(1, Math.min(Math.floor(Number(ingots) || 8), carried));
  const before = inventoryCounts(bot);
  const health0 = bot.health;
  const given = new Map<number, number>();
  const tried = missedNow(bot);
  const walks = new Map<number, number>();
  const weapon = bot.heldItem?.name;
  let gave = 0;
  let lastGift = 0;
  let why = '';
  while (gave < want && timeLeft(ctx) > ADMIRE_MS + 4_000) {
    checkAbort(ctx);
    // A piglin that hits it means one is angry with it: no more trading here.
    if (bot.health < health0 - 3) {
      why = `stopped at ${bot.health.toFixed(1)} health (from ${health0.toFixed(1)})`;
      break;
    }
    const views = Object.values(bot.entities)
      .filter((e) => e.name === 'piglin' && e.isValid !== false)
      .map((e) => [e, viewPiglin(bot, e)] as const);
    const next = barterTargets(views.map(([, v]) => v), given, tried, Date.now())[0];
    if (!next) {
      // Those handed one are still looking theirs over: their pay comes after, so wait and pick it up.
      if (given.size && Date.now() - lastGift < ADMIRE_MS + 1_500) {
        await sleepCtx(ctx, 1_000);
        await pickUpNearby(ctx, 6).catch(() => undefined);
        continue;
      }
      why = given.size ? 'no other piglin to trade with in sight' : 'no adult piglin in plain sight within 24 blocks';
      break;
    }
    const e = views.find(([, v]) => v.id === next.id)![0];
    const eye = bot.entity.position.offset(0, 1.62, 0);
    const mid = e.position.offset(0, (e.height ?? 1.95) / 2, 0);
    if (eye.distanceTo(mid) > HAND_REACH) {
      const n = (walks.get(e.id) ?? 0) + 1;
      walks.set(e.id, n);
      if (n > 3) {
        tried.add(e.id);
        noteMiss(bot, e.id);
        continue;
      }
      try {
        await gotoGoal(ctx, new goals.GoalNear(e.position.x, e.position.y, e.position.z, 2), 12_000);
      } catch (err) {
        checkAbort(ctx);
        log.debug(`barter walk to piglin ${e.id}: ${(err as Error).message}`);
        tried.add(e.id);
        noteMiss(bot, e.id);
      }
      continue;
    }
    const gold = bot.inventory.items().find((i) => i.name === 'gold_ingot');
    if (!gold) break;
    if (bot.heldItem?.name !== 'gold_ingot') await bot.equip(gold, 'hand');
    const c0 = countItem(bot, 'gold_ingot');
    await bot.lookAt(mid, true);
    await bot.activateEntity(e);
    await sleepCtx(ctx, 400);
    if (countItem(bot, 'gold_ingot') < c0) {
      gave++;
      lastGift = Date.now();
      given.set(e.id, lastGift);
      ctx.log(`handed a gold ingot to a piglin ${next.distance.toFixed(1)} blocks off (${gave} of ${want})`);
    } else {
      tried.add(e.id);
      noteMiss(bot, e.id);
    }
  }
  // The last piglin's pay comes some six seconds after its ingot.
  while (given.size && Date.now() - lastGift < ADMIRE_MS + 1_500 && timeLeft(ctx) > 2_000) {
    await sleepCtx(ctx, 1_000);
    await pickUpNearby(ctx, 6).catch(() => undefined);
  }
  if (given.size) await pickUpNearby(ctx, 10).catch(() => undefined);
  if (weapon && weapon !== 'gold_ingot' && bot.heldItem?.name !== weapon) {
    const w = bot.inventory.items().find((i) => i.name === weapon);
    if (w) await bot.equip(w, 'hand').catch(() => undefined);
  }
  const got = inventoryDelta(before, inventoryCounts(bot));
  delete got.gold_ingot;
  const gains = Object.fromEntries(Object.entries(got).filter(([, n]) => n > 0));
  const msg = `handed ${gave} gold ingot${gave === 1 ? '' : 's'} to ${given.size} piglin${given.size === 1 ? '' : 's'}; got back ${Object.keys(gains).length ? formatDelta(gains) : 'nothing yet'}${why ? ` (${why})` : ''}`;
  if (gave === 0) throw new SkillError(msg);
  return msg;
}

export const BARTER_SKILLS: SkillDef[] = [
  {
    name: 'barterWithPiglins',
    signature: 'barterWithPiglins(ingots = 8)',
    description:
      'In the Nether, wearing gold armour: hand gold ingots one at a time to adult piglins in plain sight and pick up what they throw back (sometimes ender pearls, string, fire resistance potions, spectral arrows, obsidian). Never hits one.',
    keywords: ['piglin', 'barter', 'trade', 'gold', 'ingot', 'pearl', 'potion', 'fire', 'resistance'],
    source: 'base',
    run: (ctx, n) => barterWithPiglins(ctx, n as number | undefined),
  },
  {
    name: 'piglinsToTrade',
    signature: 'piglinsToTrade(range = 24)',
    description: 'Adult piglins in plain sight within range that would take a gold ingot now (a list, nearest first).',
    keywords: ['piglin', 'barter', 'trade', 'gold'],
    source: 'base',
    run: (ctx, range) => piglinsToTrade(ctx.bot, range as number | undefined),
  },
];
