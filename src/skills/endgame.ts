// The way to the End: ender pearls from endermen, the stronghold found by following thrown eyes, the
// End portal filled with eyes.

import pathfinderPkg from 'mineflayer-pathfinder';
import type { Bot } from 'mineflayer';
import type { Entity } from 'prismarine-entity';
import { Vec3 } from 'vec3';
import { claim } from '../bot/claims.js';
import { cliffEdge, riskyFooting, safeFooting } from '../bot/combat.js';
import { stareAt } from '../bot/gaze.js';
import { countItem } from '../bot/inventory.js';
import { dimensionOf } from '../goals/curriculum.js';
import { throwEnderEye, useItemOn, compass } from './advanced.js';
import { fightEntity } from './base.js';
import { restUp } from './survival.js';
import { approach } from './nether.js';
import { blockIds, checkAbort, gotoGoal, sleepCtx, timeLeft, walkUntil } from './helpers.js';
import { digDown, fmt, pickUpNearby, tunnel } from './progression.js';
import { SkillError, type SkillContext, type SkillDef } from './types.js';

const { goals } = pathfinderPkg;

function nearest(ctx: SkillContext, name: string, range: number, ok: (e: Entity) => boolean = () => true): Entity | undefined {
  const me = ctx.bot.entity.position;
  return Object.values(ctx.bot.entities)
    .filter((e) => e.name === name && e.position.distanceTo(me) <= range && ok(e))
    .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me))[0];
}

/** Walk up to `blocks` along a unit direction, tunnelling where there is no walking route. */
async function travel(ctx: SkillContext, dx: number, dz: number, blocks: number): Promise<number> {
  const { bot } = ctx;
  const from = bot.entity.position.clone();
  const t = from.offset(dx * blocks, 0, dz * blocks);
  try {
    await gotoGoal(ctx, new goals.GoalXZ(Math.round(t.x), Math.round(t.z)), Math.min(35_000, timeLeft(ctx) - 8000));
  } catch {
    checkAbort(ctx);
    if (timeLeft(ctx) > 10_000) {
      const dir = Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 'east' : 'west') : dz > 0 ? 'south' : 'north';
      await tunnel(ctx, dir, 12).catch(() => '');
    }
  }
  const moved = bot.entity.position.minus(from);
  return moved.x * dx + moved.z * dz;
}

/** Walks about a warped forest in a row with no enderman found, by bot (kept across turns). */
const emptyWalks = new WeakMap<object, number>();

/** A spot of warped nylium 8 to 32 blocks off with room to stand, picked at random: somewhere new in the forest. */
export function forestSpot(ctx: SkillContext, me: Vec3): Vec3 | undefined {
  const { bot } = ctx;
  const spots = bot
    .findBlocks({ matching: blockIds(ctx, ['warped_nylium']), maxDistance: 32, count: 200 })
    .filter((p) => p.distanceTo(me) > 8 && bot.blockAt(p.offset(0, 1, 0))?.boundingBox === 'empty' && bot.blockAt(p.offset(0, 2, 0))?.boundingBox === 'empty' && !cliffEdge(bot, p.offset(0, 1, 0)));
  return spots[Math.floor(Math.random() * spots.length)];
}

/** An enderman that has turned on someone (the game's "creepy" flag: it shakes and screams). */
export function angry(bot: Bot, e: Entity): boolean {
  const keys = (bot.registry?.entitiesByName?.enderman as { metadataKeys?: string[] } | undefined)?.metadataKeys;
  const i = keys?.indexOf('creepy') ?? -1;
  return i >= 0 && (e.metadata as unknown[] | undefined)?.[i] === true;
}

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
async function provoke(ctx: SkillContext, target: Entity): Promise<void> {
  const { bot } = ctx;
  const near = () => !bot.entities[target.id] || target.position.distanceTo(bot.entity.position) <= 4;
  // A stare needs a clear line to its head (under the trees of a warped forest most have none), and
  // one at a time: a bot that stared at three, which turned angry but didn't come at once, had all
  // three on it together a minute later.
  if (angry(bot, target) || !inView(bot, target)) return;
  const me = bot.entity.position;
  if (Object.values(bot.entities).some((e) => e.id !== target.id && e.name === 'enderman' && e.position.distanceTo(me) < 32 && angry(bot, e))) return;
  if (riskyFooting(bot)) {
    const spot = safeFooting(bot, 5);
    if (spot) await gotoGoal(ctx, new goals.GoalBlock(spot.x, spot.y, spot.z), 3000).catch(() => {});
  }
  const stareUntil = Date.now() + 2000;
  while (Date.now() < stareUntil && !near()) {
    await stareAt(bot, target).catch(() => {});
    await sleepCtx(ctx, 100);
  }
  const comeBy = Date.now() + 5000;
  while (Date.now() < comeBy && !near()) await sleepCtx(ctx, 250);
}

/** Walk up to a calm enderman and hit it once, which turns it on the bot. */
async function walkUpAndHit(ctx: SkillContext, target: Entity): Promise<void> {
  const { bot } = ctx;
  const close = () => !target.isValid || angry(bot, target) || target.position.distanceTo(bot.entity.position) < 3;
  if (!close()) {
    const p = target.position.clone();
    await walkUntil(ctx, close, (c) => gotoGoal(c, new goals.GoalNear(p.x, p.y, p.z, 2), Math.min(12_000, timeLeft(ctx) - 8000))).catch(() => {});
  }
  if (!target.isValid || angry(bot, target) || target.position.distanceTo(bot.entity.position) > 3.5) return;
  await bot.lookAt(target.position.offset(0, (target.height ?? 2.9) * 0.6, 0), true).catch(() => {});
  bot.attack(target);
  await sleepCtx(ctx, 300);
}

/**
 * huntEndermen(n = 12): fight endermen until n more ender pearls are in the inventory. Endermen are
 * common in warped forests in the Nether and walk about at night in the Overworld. Heads for a warped
 * forest in sight when none is near.
 */
export async function huntEndermen(ctx: SkillContext, n = 12): Promise<string> {
  const { bot } = ctx;
  const want = Math.max(1, Math.floor(Number(n) || 12));
  const start = countItem(bot, 'ender_pearl');
  const got = () => countItem(bot, 'ender_pearl') - start;
  let kills = 0;
  let note = '';
  const misses = new Map<number, number>();
  // One way per call when looking about, rather than back and forth.
  const dir = Math.random() < 0.5 ? 1 : -1;
  const range = () => (dimensionOf(bot) === 'the_nether' ? 40 : 30);
  const fresh = (e: Entity) => (misses.get(e.id) ?? 0) < 2;
  // One the bot can get at from here: angry (it comes), about level with the bot, or close and in
  // clear view (a stare brings it). Not one down among the fungi below a ledge: walk down to those.
  const level = (e: Entity) => Math.abs(e.position.y - bot.entity.position.y) < 3;
  const reachable = (e: Entity) => {
    const d = e.position.distanceTo(bot.entity.position);
    return angry(bot, e) ? d < 24 : (level(e) && d < 24) || (d < 16 && inView(bot, e));
  };
  // Walks stop for an enderman the bot can get at: the loop goes for it.
  const seen = () => Boolean(nearest(ctx, 'enderman', range(), (e) => fresh(e) && reachable(e)));
  // Fighting endermen is this skill's job: the reflexes leave them to it (as killBlazes does blazes)
  // rather than stop it each time one turns on the bot, after which the next turn starts it over.
  let release = claim(bot, 'mob:enderman');
  try {
    return await hunt();
  } finally {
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
      const target = nearest(ctx, 'enderman', 16, (e) => fresh(e) && angry(bot, e)) ?? nearest(ctx, 'enderman', 24, (e) => fresh(e) && reachable(e));
      if (target) {
        emptyWalks.delete(bot);
        const d = Math.round(target.position.distanceTo(bot.entity.position));
        const dy = target.position.y - bot.entity.position.y;
        // Out of sword reach (a few blocks off, or down on a fungus top): a stare brings it over.
        if (d > 3 || Math.abs(dy) > 1.5) await provoke(ctx, target);
        // Still calm (no clear view for a stare, or another angry one about): walk up and hit it, as
        // a player would, rather than wait for one that never comes.
        if (target.isValid && !angry(bot, target)) await walkUpAndHit(ctx, target);
        const r = await fightEntity(ctx, target, Math.min(25, (timeLeft(ctx) - 6000) / 1000));
        ctx.log(`enderman ${d} blocks off: ${r}`);
        if (/^Killed/.test(r)) kills++;
        // One out of reach (up a cliff, across lava): leave it after two tries, or at once if it
        // never turned on the bot (a calm one never comes, so waiting by it again gets nowhere).
        else misses.set(target.id, (misses.get(target.id) ?? 0) + (target.isValid && !angry(bot, target) ? 2 : 1));
        await pickUpNearby(ctx, 8, ['ender_pearl']);
        continue;
      }
      // Some in range but none to get at from here (down below a ledge, say): go down to the nearest.
      const below = nearest(ctx, 'enderman', range(), fresh);
      if (below) {
        const from = bot.entity.position.clone();
        const p = below.position.clone();
        ctx.log(`walking over to an enderman ${Math.round(p.distanceTo(from))} blocks off (${Math.round(p.y - from.y)} up)`);
        await walkUntil(ctx, seen, (c) => gotoGoal(c, new goals.GoalNear(p.x, p.y, p.z, 3), Math.min(20_000, timeLeft(ctx) - 8000))).catch(() => {});
        // Got nowhere towards it: leave that one.
        if (bot.entity.position.distanceTo(p) > from.distanceTo(p) - 2) misses.set(below.id, (misses.get(below.id) ?? 0) + 1);
        continue;
      }
      const dim = dimensionOf(bot);
      if (dim === 'the_nether') {
        // Warped forests: blue-green ground, full of endermen.
        const me = bot.entity.position;
        const forest = bot
          .findBlocks({ matching: blockIds(ctx, ['warped_nylium']), maxDistance: 128, count: 16 })
          .sort((a, b) => a.distanceTo(me) - b.distanceTo(me))[0];
        if (forest && forest.distanceTo(me) > 12) {
          ctx.log(`making for the warped forest at ${fmt(forest)}, ${Math.round(forest.distanceTo(me))} blocks off`);
          await walkUntil(ctx, seen, (c) => gotoGoal(c, new goals.GoalNear(forest.x, forest.y + 1, forest.z, 4), Math.min(35_000, timeLeft(ctx) - 8000))).catch(() => {});
          continue;
        }
        if (forest && (emptyWalks.get(bot) ?? 0) < 12) {
          // In the forest with none in sight: they spawn all over it, so walk about in it and look,
          // rather than leave it (and walk all the way back next time round). After a dozen empty
          // walks (across turns), try somewhere else.
          emptyWalks.set(bot, (emptyWalks.get(bot) ?? 0) + 1);
          const spot = forestSpot(ctx, me);
          if (spot) await walkUntil(ctx, seen, (c) => gotoGoal(c, new goals.GoalNear(spot.x, spot.y + 1, spot.z, 2), Math.min(15_000, timeLeft(ctx) - 8000))).catch(() => {});
          const waitUntil = Date.now() + 1500;
          while (Date.now() < waitUntil && !seen()) await sleepCtx(ctx, 250);
          continue;
        }
        emptyWalks.delete(bot);
        ctx.log(forest ? 'no endermen in this warped forest for a while: travelling on' : 'no warped forest within 128 blocks: travelling on');
        let moved = 0;
        await walkUntil(ctx, seen, async (c) => (moved = await travel(c, 1, 0, 40))).catch(() => {});
        if (seen()) continue;
        if (moved < 4) {
          note = '; no endermen or warped forest in sight here';
          break;
        }
        continue;
      }
      // In the Overworld: look about (they spawn in the dark, so caves by day, everywhere at night).
      const day = dim === 'overworld' && bot.time.timeOfDay < 12500;
      let moved = 0;
      await walkUntil(ctx, seen, async (c) => (moved = await travel(c, dir, 0, 32))).catch(() => {});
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
}
const trails = new WeakMap<Bot, EyeTrail>();
/** Blocks between throws: few enough eyes lost (one in five breaks), often enough not to overshoot far. */
const STRIDE = 220;

/**
 * findStronghold(): throw an eye of ender, follow it about 220 blocks, throw again, and so on; when an
 * eye goes down, or points back the way it came, the stronghold is close and the bot digs down to it
 * until the End portal is in sight. Long trips take several calls.
 */
export async function findStronghold(ctx: SkillContext): Promise<string> {
  const { bot, mcData } = ctx;
  if (dimensionOf(bot) !== 'overworld') throw new SkillError('Strongholds are in the Overworld; go back through the nether portal first');
  const frameId = mcData.blocksByName.end_portal_frame!.id;
  const frameInSight = () => bot.findBlocks({ matching: frameId, maxDistance: 128, count: 1 })[0];
  const log: string[] = [];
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
    let trail = trails.get(bot);
    const me = bot.entity.position;
    if (trail?.near) {
      const d = Math.hypot(trail.near.x - me.x, trail.near.z - me.z);
      if (d > 16) {
        const moved = await travel(ctx, (trail.near.x - me.x) / d, (trail.near.z - me.z) / d, Math.min(d, 64));
        log.push(`walked ${Math.round(moved)} blocks towards (${trail.near.x}, ${trail.near.z})`);
        continue;
      }
      // Right above it: the portal room lies deep, usually below y 40.
      if (me.y > 0) {
        log.push(await digDown(ctx, Math.max(-40, Math.floor(me.y) - 40)));
        continue;
      }
      trail.near = undefined; // nothing here after all: throw again
    }
    if (!trail || Math.hypot(me.x - trail.lastThrow.x, me.z - trail.lastThrow.z) >= STRIDE || (trail.dx === 0 && trail.dz === 0)) {
      if (countItem(bot, 'ender_eye') < 1) throw new SkillError('No eyes of ender left to throw');
      const r = await throwEnderEye(ctx);
      const v = r.vector as { dx: number; dz: number } | undefined;
      if (r.wentDown || !v) {
        trails.set(bot, { dx: trail?.dx ?? 0, dz: trail?.dz ?? 0, lastThrow: me.clone(), near: { x: Math.round(me.x), z: Math.round(me.z) } });
        log.push('the eye went down here');
        continue;
      }
      if (trail && trail.dx * v.dx + trail.dz * v.dz < 0) {
        // It points back: the stronghold is between this throw and the last.
        const near = { x: Math.round((me.x + trail.lastThrow.x) / 2), z: Math.round((me.z + trail.lastThrow.z) / 2) };
        trails.set(bot, { dx: v.dx, dz: v.dz, lastThrow: me.clone(), near });
        log.push(`the eye flew back ${compass(v.dx, v.dz)}: the stronghold is between here and the last throw`);
        continue;
      }
      trail = { dx: v.dx, dz: v.dz, lastThrow: me.clone() };
      trails.set(bot, trail);
      log.push(`the eye flew ${compass(v.dx, v.dz)}${r.pickedUp === true ? ' (picked it up again)' : r.eyeDropped ? '' : ' (it broke)'}`);
    }
    const moved = await travel(ctx, trail.dx, trail.dz, 64);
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
  if (!nearest) throw new SkillError('No End portal frame within 64 blocks: findStronghold() first');
  if (nearest.distanceTo(bot.entity.position) > 5) {
    try {
      await gotoGoal(ctx, new goals.GoalNear(nearest.x, nearest.y + 1, nearest.z, 2), Math.max(5000, Math.min(20_000, timeLeft(ctx) - 15_000)));
    } catch {
      checkAbort(ctx);
      await approach(ctx, nearest);
    }
  }
  const frames = bot.findBlocks({ matching: frameId, maxDistance: 24, count: 12 });
  if (!frames.length) throw new SkillError(`Could not get to the End portal at ${fmt(nearest)} yet; call fillEndPortal() again`);
  const hasEye = (p: Vec3) => String(bot.blockAt(p)?.getProperties().eye) === 'true';
  let placed = 0;
  for (const p of frames) {
    checkAbort(ctx);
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
  const empty = frames.filter((p) => !hasEye(p)).length;
  const open = bot.findBlock({ matching: mcData.blocksByName.end_portal!.id, maxDistance: 24 });
  if (open) return `Placed ${placed} eyes: the End portal is open at ${fmt(open.position)}. enterPortal() jumps in.`;
  return `Placed ${placed} eyes; ${empty} of ${frames.length} frames are still empty${countItem(bot, 'ender_eye') ? '' : ' and there are no eyes left'}`;
}

/**
 * travelTo(x, y, z): go to a place that may be far off (a portal, a base): in legs of up to 64
 * blocks, walking where there is a way and tunnelling where there is none, then the last few blocks
 * on foot. Long trips take several calls; each says how far is left.
 */
export async function travelTo(ctx: SkillContext, x: unknown, y: unknown, z: unknown): Promise<string> {
  const { bot } = ctx;
  const tx = Number(x);
  const ty = Number(y);
  const tz = Number(z);
  if (![tx, ty, tz].every(Number.isFinite)) throw new SkillError('travelTo needs three numbers: x, y, z');
  const start = bot.entity.position.clone();
  let stalls = 0;
  while (timeLeft(ctx) > 12_000) {
    checkAbort(ctx);
    const me = bot.entity.position;
    const d = Math.hypot(tx - me.x, tz - me.z);
    if (d <= 24) {
      await gotoGoal(ctx, new goals.GoalNear(tx, ty, tz, 2), Math.min(30_000, timeLeft(ctx) - 4000)).catch(() => {});
      if (bot.entity.position.distanceTo(new Vec3(tx, ty, tz)) <= 4) return `Arrived at (${Math.round(tx)}, ${Math.round(ty)}, ${Math.round(tz)})`;
      // Close, but at another level (under the ground, up a cliff): tunnel the rest.
      if (await approach(ctx, new Vec3(tx, ty, tz))) return `Arrived at (${Math.round(tx)}, ${Math.round(ty)}, ${Math.round(tz)})`;
      break;
    }
    const moved = await travel(ctx, (tx - me.x) / d, (tz - me.z) / d, Math.min(64, d - 16));
    stalls = moved < 4 ? stalls + 1 : 0;
    if (stalls >= 2) break;
  }
  const p = bot.entity.position;
  const left = Math.round(Math.hypot(tx - p.x, tz - p.z));
  return `Travelled ${Math.round(Math.hypot(p.x - start.x, p.z - start.z))} blocks towards (${Math.round(tx)}, ${Math.round(ty)}, ${Math.round(tz)}); ${left} left: call travelTo again`;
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
