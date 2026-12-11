// The End: shooting the end crystals off their pillars (they heal the dragon), then fighting the
// dragon when it comes down to perch on the fountain in the middle of the island.

import pathfinderPkg from 'mineflayer-pathfinder';
import type { Entity } from 'prismarine-entity';
import { Vec3 } from 'vec3';
import { ARROW, SNOWBALL, solveArcs, type Arc, type Projectile } from '../bot/aim.js';
import { countItem } from '../bot/inventory.js';
import { dimensionOf } from '../goals/curriculum.js';
import { equipBest } from './base.js';
import { abortable, checkAbort, gotoGoal, sleepCtx, timeLeft } from './helpers.js';
import { fmt } from './progression.js';
import { SkillError, type SkillContext, type SkillDef } from './types.js';

const { goals } = pathfinderPkg;

function inEnd(ctx: SkillContext): void {
  const dim = dimensionOf(ctx.bot);
  if (dim !== 'the_end') throw new SkillError(`Only in the End (you are in the ${dim})`);
}

function entities(ctx: SkillContext, name: string): Entity[] {
  const me = ctx.bot.entity.position;
  return Object.values(ctx.bot.entities)
    .filter((e) => e.name === name && e.isValid !== false)
    .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me));
}

/** What the bot can shoot or throw: a bow with arrows, else snowballs or eggs. */
function launcher(ctx: SkillContext): { item: string; p: Projectile; charge: number } | undefined {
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
        for (const dy of [-0.3, 0, 0.3]) if (bot.blockAt(at.offset(0, dy, 0).floored())?.boundingBox === 'block') return false;
      }
      px = x;
      py = y;
    }
    return true;
  };
  const sol = solveArcs(l.p, dist, target.y - eye.y).find(clear);
  if (!sol) return false;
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
 * Shoot at something flying (the dragon): draw the bow while watching how it moves, then aim where
 * it will be when the arrow gets there, as a player leads a moving target. False if out of range.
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
  let target = e.position.plus(aim);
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
  await abortable(ctx, bot.look(Math.atan2(-t.dx, -t.dz), sol.pitch, true));
  if (l.charge) bot.deactivateItem();
  else bot.activateItem();
  return true;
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
  for (;;) {
    checkAbort(ctx);
    if (timeLeft(ctx) < 10_000) break;
    if (!launcher(ctx)) break;
    const c = entities(ctx, 'end_crystal').find((e) => !skipped.has(e.id) && !cagedIds.has(e.id));
    if (!c) break;
    if (caged(ctx, c)) {
      cagedIds.add(c.id);
      continue;
    }
    let hit = false;
    for (let attempt = 0; attempt < 5 && !hit && timeLeft(ctx) > 15_000; attempt++) {
      // A spot on the island side of the pillar (beyond it is the void), further out and a little
      // to one side each try: from further off the line to the top of a tall pillar is flatter.
      const toCentre = Math.atan2(-c.position.z, -c.position.x);
      const away = toCentre + [0, 0.45, -0.45, 0.8, -0.8][attempt]!;
      const r = 18 + attempt * 6;
      const spot = c.position.offset(Math.cos(away) * r, 0, Math.sin(away) * r);
      await gotoGoal(ctx, new goals.GoalNearXZ(Math.round(spot.x), Math.round(spot.z), 3), Math.min(20_000, timeLeft(ctx) - 6000)).catch(() => {});
      if (!(await shootAt(ctx, c.position.offset(0, 1, 0)))) continue;
      await sleepCtx(ctx, 300);
      hit = !bot.entities[c.id] || c.isValid === false;
      if (!hit && timeLeft(ctx) > 9000 && (await shootAt(ctx, c.position.offset(0, 1, 0)))) {
        await sleepCtx(ctx, 300);
        hit = !bot.entities[c.id] || c.isValid === false;
      }
    }
    if (hit) destroyed++;
    else skipped.add(c.id);
  }
  const left = entities(ctx, 'end_crystal').length;
  const ammo = launcher(ctx) ? '' : '; out of arrows, snowballs and eggs';
  const cagedNote = cagedIds.size ? `; ${cagedIds.size} in iron cages (pillar up beside it, break the bars, then hit it and drop away: it explodes)` : '';
  return `Destroyed ${destroyed} end crystal${destroyed === 1 ? '' : 's'}; ${left} left in sight${cagedNote}${ammo}`;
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
 * fightDragon(): wait beside the fountain in the middle of the island; when the dragon comes down to
 * perch, hit it (a sword swing at full strength each time), and shoot it with a bow when it flies
 * within range. Moves out of its purple breath. Stops when the dragon is dead or health is low.
 */
export async function fightDragon(ctx: SkillContext): Promise<string> {
  const { bot } = ctx;
  inEnd(ctx);
  const top = fountain(ctx) ?? new Vec3(0, 64, 0);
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
  while (timeLeft(ctx) > 6000) {
    checkAbort(ctx);
    const dragon = entities(ctx, 'ender_dragon')[0];
    if (!dragon) {
      note = '; the dragon is gone (dead?)';
      break;
    }
    if (bot.health <= 8) {
      note = `; stopped with health ${Math.round(bot.health)}/20: eat and back off`;
      break;
    }
    const me = bot.entity.position;
    // Its breath leaves clouds that hurt: step out of them.
    const cloud = entities(ctx, 'area_effect_cloud').find((e) => e.position.distanceTo(me) < 4);
    if (cloud) {
      const away = me.minus(cloud.position).normalize().scaled(7).plus(me);
      await gotoGoal(ctx, new goals.GoalNearXZ(Math.round(away.x), Math.round(away.z), 1), 4000).catch(() => {});
      continue;
    }
    const d = dragon.position;
    closest = Math.min(closest, d.distanceTo(me));
    const perched = Math.hypot(d.x - top.x, d.z - top.z) < 8 && d.y < top.y + 6;
    if (perched) {
      if (Math.hypot(me.x - d.x, me.z - d.z) > 4) {
        await gotoGoal(ctx, new goals.GoalNear(d.x, top.y, d.z, 3), 4000).catch(() => {});
      }
      if (Date.now() - lastSwing > 650) {
        await abortable(ctx, bot.lookAt(d.offset(0, 1.5, 0), true));
        bot.attack(dragon);
        lastSwing = Date.now();
        hits++;
      }
      await sleepCtx(ctx, 100);
      continue;
    }
    // Flying: shoot it, leading it, while it is in range (a full-strength arrow carries a long way);
    // otherwise wait a little way off the fountain.
    if (launcher(ctx)?.item === 'bow' && d.distanceTo(me) < 64 && Date.now() - lastSwing > 1200) {
      if (await shootMoving(ctx, dragon, new Vec3(0, 2, 0)).catch(() => false)) shots++;
      lastSwing = Date.now();
      try {
        await equipBest(ctx, 'weapon');
      } catch {
        /* fists */
      }
      continue;
    }
    if (Math.hypot(me.x - top.x, me.z - top.z) > 10 || Math.hypot(me.x - top.x, me.z - top.z) < 5) {
      await gotoGoal(ctx, new goals.GoalNearXZ(top.x + 7, top.z, 2), 6000).catch(() => {});
    }
    await sleepCtx(ctx, 250);
  }
  const health = (entities(ctx, 'ender_dragon')[0] as unknown as { metadata?: unknown[] } | undefined)?.metadata;
  const hp = Array.isArray(health) ? health.find((v, i) => i === 9 && typeof v === 'number') : undefined;
  const came = Number.isFinite(closest) ? `; it came within ${Math.round(closest)} blocks` : '';
  return `Fought the dragon at the fountain ${fmt(top)}: ${hits} swings, ${shots} shots${hp !== undefined ? `; its health ${Math.round(Number(hp))}/200` : ''}${came}${note}`;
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
    description: 'In the End: wait by the fountain and hit the dragon when it perches there (shoot it with a bow when it flies near); dodges its breath; stops at low health.',
    keywords: ['dragon', 'fight', 'kill', 'end', 'perch', 'fountain'],
    source: 'base',
    run: (ctx) => fightDragon(ctx),
  },
];
