// A bow and arrows for the End, made as a player makes them: string from spiders (or cobwebs cut with
// a sword), flint from gravel, feathers from chickens, and sticks. The End crystals on the pillars
// are shot down with them, and the dragon is shot as it flies past.

import type { Bot } from 'mineflayer';
import pathfinderPkg from 'mineflayer-pathfinder';
import type { Entity } from 'prismarine-entity';
import { Vec3 } from 'vec3';
import { countItem } from '../bot/inventory.js';
import { log } from '../log/logger.js';
import { inPlainSight } from '../bot/sightings.js';
import { craftItem, equipBest, explore, fightEntity, mineBlock, placeAt } from './base.js';
import { abortableWithin, checkAbort, gotoGoal, nearestBlock, sleepCtx, timeLeft } from './helpers.js';
import { breakGravelOnce, fmt, pickUpNearby } from './progression.js';
import { goToSeen } from './survival.js';
import { SkillError, type SkillContext, type SkillDef } from './types.js';

const { goals } = pathfinderPkg;

/** Mobs the hunt went for and could not kill, by entity id (per bot, across calls). */
const huntMisses = new WeakMap<object, Map<number, number>>();
function missesOf(bot: object): Map<number, number> {
  let m = huntMisses.get(bot);
  if (!m) huntMisses.set(bot, (m = new Map()));
  return m;
}

/** The nearest of these mobs not already missed twice (one up a cliff or across water, say). */
function nearestMob(ctx: SkillContext, names: string[], range: number, ok: (e: Entity) => boolean = () => true): Entity | undefined {
  const me = ctx.bot.entity.position;
  const misses = missesOf(ctx.bot);
  return Object.values(ctx.bot.entities)
    .filter((e) => e.name !== undefined && names.includes(e.name) && e.position.distanceTo(me) <= range && (misses.get(e.id) ?? 0) < 2 && ok(e))
    .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me))[0];
}

/** Solid rock (not leaves) somewhere in the 40 blocks over a spot: a cave, or under an overhang. */
export function roofedOver(bot: Bot, at: { x: number; y: number; z: number }): boolean {
  const x = Math.floor(at.x);
  const z = Math.floor(at.z);
  for (let y = Math.floor(at.y) + 2; y <= Math.floor(at.y) + 40; y++) {
    const b = bot.blockAt(new Vec3(x, y, z));
    if (!b) return false;
    if (b.boundingBox === 'block' && !/leaves|glass/.test(b.name)) return true;
  }
  return false;
}

/**
 * A spider worth going after from where the bot is: in plain sight, or out under the sky as the bot
 * is (behind a hill, say). Not one down in a cave under the bot on the surface: recording 55's bot,
 * out for string at night, went after one, dug 24 blocks down, never reached it, and spent a turn
 * climbing out of the night it had to hunt in.
 */
export function spiderToHunt(bot: Bot, e: Entity): boolean {
  if (inPlainSight(bot, e)) return true;
  return roofedOver(bot, bot.entity.position) || !roofedOver(bot, e.position);
}

/**
 * Kill one of these mobs (walking closer first when it is far off) and pick up what it drops. One
 * still far off after the walk is left for now: a bot went for chickens on the far side of hills,
 * tunnelled 60 cobblestone a turn towards them, and killed none in six turns.
 */
async function huntOne(ctx: SkillContext, target: Entity, drops: string[]): Promise<boolean> {
  const { bot } = ctx;
  const misses = missesOf(bot);
  const missed = () => {
    misses.set(target.id, (misses.get(target.id) ?? 0) + 1);
    return false;
  };
  if (target.position.distanceTo(bot.entity.position) > 12) {
    const p = target.position;
    await gotoGoal(ctx, new goals.GoalNear(p.x, p.y, p.z, 4), Math.min(15_000, timeLeft(ctx) - 8000)).catch(() => {});
    if (!target.isValid || target.position.distanceTo(bot.entity.position) > 12) return missed();
  }
  const r = await fightEntity(ctx, target, Math.min(15, (timeLeft(ctx) - 6000) / 1000)).catch((err: Error) => err.message);
  await pickUpNearby(ctx, 6, drops).catch(() => {});
  return /^Killed/.test(r) || missed();
}

/**
 * A stone shovel for a run of gravel, as a player takes one to it: by hand each block takes 0.9 s, with
 * the shovel 0.25 s, and 8 flint want about 80 of them (recording 41's bot, bare-handed, broke
 * 12 to 22 in a 51 s turn). Made only from what is in the bag; with no stone or sticks the gravel
 * is broken by hand as before.
 */
async function shovelForGravel(ctx: SkillContext): Promise<void> {
  const { bot } = ctx;
  if (bot.inventory.items().some((i) => i.name.endsWith('_shovel')) || timeLeft(ctx) < 25_000) return;
  if (!['cobblestone', 'cobbled_deepslate', 'blackstone'].some((n) => countItem(bot, n) >= 1)) return;
  try {
    log.debug(`flint: ${await craftItem(ctx, 'stone_shovel', 1)}`);
  } catch (err) {
    checkAbort(ctx);
    log.debug(`flint: no shovel, by hand then: ${(err as Error).message}`);
  }
}

/**
 * Flint: break gravel until `want` flint are in hand. Gravel drops flint one time in ten; like a
 * player, it places a gravel block beside it and breaks it again (a miss gives the gravel back),
 * and mines gravel nearby when it carries none.
 */
export async function flintFromGravel(ctx: SkillContext, want: number): Promise<string> {
  const { bot } = ctx;
  let broken = 0;
  let refusals = 0;
  if (want - countItem(bot, 'flint') >= 2) await shovelForGravel(ctx);
  // Drops that land out of reach are left lying, and swept up when the gravel runs out and at the end.
  const sweep = () => pickUpNearby(ctx, 4, ['flint', 'gravel']).catch(() => checkAbort(ctx));
  while (countItem(bot, 'flint') < want) {
    checkAbort(ctx);
    if (timeLeft(ctx) < 10_000) break;
    if (countItem(bot, 'gravel') < 1) {
      await sweep();
      if (countItem(bot, 'gravel') >= 1 || countItem(bot, 'flint') >= want) continue;
      await mineBlock(ctx, 'gravel', 3).catch((err: Error) => {
        checkAbort(ctx);
        if (countItem(bot, 'gravel') < 1) throw new SkillError(`No gravel to break for flint: ${err.message}`);
      });
      continue;
    }
    if (await breakGravelOnce(ctx, false)) {
      broken++;
      refusals = 0;
    } else if (++refusals >= 4) throw new SkillError('The server refused gravel at 4 spots next to the bot in a row; move somewhere more open');
  }
  if (timeLeft(ctx) > 4000) await sweep();
  return `flint ${countItem(bot, 'flint')}/${want} (broke ${broken} gravel)`;
}

/**
 * Which way the grass is, as an explore() direction: the mean offset of grass blocks within 48, if
 * it leans clearly one way. Chickens (and the other farm animals) spawn on grass.
 */
export function towardsGrass(bot: Bot, ids: number[]): string {
  const me = bot.entity.position;
  const grass = bot.findBlocks({ matching: ids, maxDistance: 48, count: 400 });
  if (grass.length < 20) return 'random';
  const dx = grass.reduce((n, p) => n + p.x - me.x, 0) / grass.length;
  const dz = grass.reduce((n, p) => n + p.z - me.z, 0) / grass.length;
  if (Math.hypot(dx, dz) < 8) return 'random';
  const ew = Math.abs(dx) > Math.abs(dz) * 0.4 ? (dx > 0 ? 'east' : 'west') : '';
  const ns = Math.abs(dz) > Math.abs(dx) * 0.4 ? (dz > 0 ? 'south' : 'north') : '';
  return `${ns}${ew}`;
}

/**
 * Feathers: hunt chickens until `want` feathers are in hand. None in sight: back to ones seen on the
 * way, else out over the grass, 64 blocks a look, for as long as the action has time. A bot that
 * looked twice 40 blocks off at random, saw none and gave up set the bow aside in 3 of 4 tries.
 * A chicken in sight that it has given up on (missed twice: up a cliff, over water) is no reason not
 * to look further: goToSeen answered "in sight already" at once, the loop went straight round, and
 * 1.5 million turns of it in 20 s held up everything else until the server dropped the bot.
 */
async function feathers(ctx: SkillContext, want: number): Promise<string> {
  const { bot } = ctx;
  let kills = 0;
  let looked = 0;
  while (countItem(bot, 'feather') < want && timeLeft(ctx) > 10_000) {
    checkAbort(ctx);
    // Never round without letting the rest run (the physics, the connection, the reflexes).
    await sleepCtx(ctx, 50);
    // As far as the server says where mobs are: a player sees a chicken across a valley.
    const chicken = nearestMob(ctx, ['chicken'], 96);
    if (!chicken) {
      if (timeLeft(ctx) < 20_000) {
        if (looked) return `feathers ${countItem(bot, 'feather')}/${want}: no chickens in sight after ${looked} look(s) round (they live on grass, near villages and in plains)`;
        break;
      }
      looked++;
      // Back to chickens seen on the way, before a look round.
      const back = await goToSeen(ctx, 'chicken').catch((err: Error) => {
        checkAbort(ctx);
        return err instanceof SkillError ? '' : Promise.reject(err);
      });
      if (!back || !nearestMob(ctx, ['chicken'], 96)) {
        const ids = ['grass_block', 'short_grass', 'tall_grass'].map((n) => ctx.mcData.blocksByName[n]?.id).filter((id): id is number => id !== undefined);
        await explore(ctx, towardsGrass(bot, ids), 64);
      }
      continue;
    }
    if (await huntOne(ctx, chicken, ['feather', 'chicken'])) kills++;
  }
  return `feathers ${countItem(bot, 'feather')}/${want} (killed ${kills} chicken${kills === 1 ? '' : 's'})`;
}

/** Craft as many arrows as the flint, feathers and sticks (made from planks or logs) allow, up to `crafts` batches of 4. */
async function craftArrows(ctx: SkillContext, crafts: number): Promise<number> {
  const { bot } = ctx;
  const k = Math.min(crafts, countItem(bot, 'flint'), countItem(bot, 'feather'));
  if (k <= 0) return 0;
  if (countItem(bot, 'stick') < k) await craftItem(ctx, 'stick', k - countItem(bot, 'stick'));
  const before = countItem(bot, 'arrow');
  await craftItem(ctx, 'arrow', Math.min(k, countItem(bot, 'stick')) * 4);
  return countItem(bot, 'arrow') - before;
}

/**
 * makeArrows(n = 32): flint, feathers and sticks, then arrows (each craft makes 4). Takes several
 * calls for a full stack; each says how far it got.
 */
export async function makeArrows(ctx: SkillContext, n = 32): Promise<string> {
  const { bot } = ctx;
  const want = Math.max(1, Math.min(128, Math.floor(Number(n) || 32)));
  const crafts = () => Math.ceil(Math.max(0, want - countItem(bot, 'arrow')) / 4);
  const parts: string[] = [];
  let made = await craftArrows(ctx, crafts());
  if (crafts() > 0 && countItem(bot, 'flint') < crafts()) parts.push(await flintFromGravel(ctx, crafts()));
  if (crafts() > 0 && countItem(bot, 'feather') < crafts() && timeLeft(ctx) > 10_000) parts.push(await feathers(ctx, crafts()));
  if (crafts() > 0 && timeLeft(ctx) > 6000) made += await craftArrows(ctx, crafts());
  const left = crafts();
  return `Arrows: ${countItem(bot, 'arrow')}/${want}${made ? ` (made ${made})` : ''}${parts.length ? `; ${parts.join('; ')}` : ''}${left ? `; ${left} more craft${left === 1 ? '' : 's'} to go: call makeArrows(${want}) again` : ''}`;
}

/**
 * getString(n = 3): string for a bow. Cuts cobwebs within 24 blocks with a sword (they drop string),
 * otherwise kills spiders; spiders roam at night, and keep to caves and dark places by day.
 */
export async function getString(ctx: SkillContext, n = 3): Promise<string> {
  const { bot } = ctx;
  const want = Math.max(1, Math.floor(Number(n) || 3));
  let webs = 0;
  let spiders = 0;
  let looked = 0;
  while (countItem(bot, 'string') < want && timeLeft(ctx) > 10_000) {
    checkAbort(ctx);
    // Never round without letting the rest run (see feathers): a look that comes back at once.
    await sleepCtx(ctx, 50);
    const web = nearestBlock(ctx, ['cobweb'], 24);
    if (web) {
      const p = web.position;
      await gotoGoal(ctx, new goals.GoalNear(p.x, p.y, p.z, 2), Math.min(15_000, timeLeft(ctx) - 8000)).catch(() => {});
      await equipBest(ctx, 'weapon').catch(() => {});
      const b = bot.blockAt(p);
      if (b?.name === 'cobweb' && bot.canDigBlock(b)) {
        await abortableWithin(ctx, bot.dig(b, true), 6000, 'Cutting the cobweb', () => bot.stopDigging()).catch(() => {});
        webs++;
        await pickUpNearby(ctx, 4, ['string']);
        continue;
      }
    }
    // At night across the open ground, as far as the server says where mobs are (a player sees a
    // spider's eyes a long way off in the dark), and on looking for as long as the action has time:
    // recording 55's bot looked 40 blocks round and twice 40 blocks off at random each call, found no
    // spider all night ("no spiders or cobwebs in sight", turn after turn), and set the bow aside the
    // next day. test/integration/spiders.ts hunts through a night.
    const night = !(bot.time.timeOfDay < 12_500 || bot.time.timeOfDay > 23_500);
    const spider = nearestMob(ctx, ['spider', 'cave_spider'], night ? 64 : 40, (e) => spiderToHunt(bot, e));
    if (spider) {
      log.debug(`getString: after the ${spider.name} at ${fmt(spider.position.floored())}, ${spider.position.distanceTo(bot.entity.position).toFixed(0)} blocks off`);
      if (await huntOne(ctx, spider, ['string', 'spider_eye'])) spiders++;
      continue;
    }
    if (night ? timeLeft(ctx) < 20_000 : looked >= 2) break;
    looked++;
    log.debug(`getString: no spider in sight from ${fmt(bot.entity.position.floored())}: looking elsewhere`);
    await explore(ctx, 'random', night ? 48 : 40);
  }
  const day = bot.time.timeOfDay < 12_500 || bot.time.timeOfDay > 23_500;
  const tip = countItem(bot, 'string') < want ? (day ? '; spiders come out at night (by day they are in caves and dark places)' : '; no spiders or cobwebs in sight') : '';
  return `String: ${countItem(bot, 'string')}/${want} (killed ${spiders} spider${spiders === 1 ? '' : 's'}, cut ${webs} cobweb${webs === 1 ? '' : 's'})${tip}`;
}

export const RANGED_SKILLS: SkillDef[] = [
  {
    name: 'makeArrows',
    signature: 'makeArrows(n = 32)',
    description: 'Make arrows: flint from gravel (placed and broken again until it drops), feathers from chickens, sticks; 4 per craft. Several calls for a full stack.',
    keywords: ['arrow', 'arrows', 'flint', 'feather', 'chicken', 'gravel', 'bow', 'shoot', 'end', 'crystal'],
    source: 'base',
    run: (ctx, n) => makeArrows(ctx, n as number),
  },
  {
    name: 'getString',
    signature: 'getString(n = 3)',
    description: 'Get string for a bow (3): cuts cobwebs nearby with a sword, or kills spiders (about at night; in caves by day).',
    keywords: ['string', 'spider', 'cobweb', 'bow', 'wool'],
    source: 'base',
    run: (ctx, n) => getString(ctx, n as number),
  },
];
