// Places a player learns to keep away from: the mouth of a cave full of skeletons, a ravine where
// the bot was swarmed. Without this a bot that died there walked straight back, for its items and
// then for the stone around it, and died there five times in four minutes. A player stays away
// until they have a weapon and armour, and goes for stone and wood somewhere else meanwhile.

import type { Bot } from 'mineflayer';
import type { Vec3 } from 'vec3';

export interface DangerZone {
  pos: Vec3;
  radius: number;
  dimension: string;
  /** When it was last marked; it is forgotten 15 minutes after that. */
  at: number;
  /** What happened there, for the planner: "swarmed by 3 skeletons and a creeper". */
  why: string;
  /** Times marked. */
  count: number;
  /** Kept away from even with a sword and armour (a warden: no gear a player makes stands up to it). */
  always?: boolean;
  /**
   * A mob spawner's ground (kept away from too, while it spawns): gear dropped there is still worth a
   * trip back with a sword and armour, as a warden's or a bastion's is not.
   */
  spawner?: boolean;
}

export const DANGER_MS = 15 * 60_000;
const RADIUS = 20;
const zones = new WeakMap<Bot, DangerZone[]>();
/** Mob deaths not yet in a zone: a second one near the first makes it one. */
const mobDeaths = new WeakMap<Bot, Array<{ pos: Vec3; at: number; dimension: string; why: string }>>();

function dimensionOf(bot: Bot): string {
  return String(bot.game?.dimension ?? 'overworld').replace(/^minecraft:/, '');
}

function live(bot: Bot, now = Date.now()): DangerZone[] {
  const list = (zones.get(bot) ?? []).filter((z) => now - z.at < DANGER_MS);
  zones.set(bot, list);
  return list;
}

/** Remember a dangerous place (or make the one already there bigger news). */
export function markDanger(bot: Bot, pos: Vec3, why: string, dimension = dimensionOf(bot), now = Date.now()): DangerZone {
  const list = live(bot, now);
  const near = list.find((z) => z.dimension === dimension && z.pos.distanceTo(pos) <= z.radius);
  if (near) {
    near.at = now;
    near.count++;
    // Not over a keep-away zone's own reason: recording 85's zombie spawner became "slain by Zombie",
    // and the death note then took it for a warden's ground.
    if (!near.always) near.why = why;
    return near;
  }
  const z: DangerZone = { pos: pos.clone(), radius: RADIUS, dimension, at: now, why, count: 1 };
  list.push(z);
  return z;
}

/**
 * Somewhere to keep away from whatever the gear: a warden's ground. It has 500 health, hits for 30,
 * and its sonic boom goes through walls from 15 blocks off; it lives in the deep dark, and the
 * shriekers there call it up again. A player who meets one leaves and mines somewhere else.
 */
export function markAvoid(bot: Bot, pos: Vec3, why: string, radius = 48, dimension = dimensionOf(bot), now = Date.now()): DangerZone {
  const list = live(bot, now);
  const near = list.find((z) => z.dimension === dimension && z.always && z.pos.distanceTo(pos) <= z.radius);
  if (near) {
    near.at = now;
    near.count++;
    return near;
  }
  const z: DangerZone = { pos: pos.clone(), radius, dimension, at: now, why, count: 1, always: true };
  list.push(z);
  return z;
}

/** Gear dropped in this zone is lost for good: no sword or armour a player makes gets it back (a warden, a bastion). */
export function noGearHelps(z: DangerZone | undefined): boolean {
  return Boolean(z?.always && !z.spawner);
}

/** Forget the zone round pos (a spawner that has been broken). */
export function forgetZone(bot: Bot, pos: Vec3, dimension = dimensionOf(bot)): void {
  const list = zones.get(bot);
  if (list) zones.set(bot, list.filter((z) => !(z.dimension === dimension && z.pos.distanceTo(pos) <= 2)));
}

/** The zones that apply to this bot now: all of them until it is geared, then only the `always` ones. */
export function zonesToAvoid(bot: Bot, now = Date.now()): DangerZone[] {
  const list = dangerZones(bot, now);
  return geared(bot) ? list.filter((z) => z.always) : list;
}

/**
 * A death to mobs. One alone is bad luck; a second within 30 blocks inside 15 minutes means the
 * place itself is the trouble. Returns the zone when this death made or renewed one.
 */
export function noteMobDeath(bot: Bot, pos: Vec3, why: string, dimension = dimensionOf(bot), now = Date.now()): DangerZone | undefined {
  const known = dangerAt(bot, pos, dimension, now);
  if (known) return markDanger(bot, pos, why, dimension, now);
  const list = (mobDeaths.get(bot) ?? []).filter((d) => now - d.at < DANGER_MS);
  const earlier = list.find((d) => d.dimension === dimension && d.pos.distanceTo(pos) <= 30);
  list.push({ pos: pos.clone(), at: now, dimension, why });
  mobDeaths.set(bot, list);
  if (!earlier) return undefined;
  return markDanger(bot, earlier.pos.plus(pos).scaled(0.5), `died there twice (${why})`, dimension, now);
}

export function dangerZones(bot: Bot, now = Date.now()): DangerZone[] {
  const dim = dimensionOf(bot);
  return live(bot, now).filter((z) => z.dimension === dim);
}

export function dangerAt(bot: Bot, pos: Vec3, dimension = dimensionOf(bot), now = Date.now()): DangerZone | undefined {
  return live(bot, now).find((z) => z.dimension === dimension && z.pos.distanceTo(pos) <= z.radius);
}

const WEAPON = /_(sword|axe)$/;
const ARMOUR = /_(helmet|chestplate|leggings|boots)$/;

/** Ready to go back: a sword or an axe that isn't wood or gold, and at least two pieces of armour. */
export function geared(bot: Bot): boolean {
  const items = bot.inventory.items();
  const weapon = items.some((i) => WEAPON.test(i.name) && !/^(wooden|golden)_/.test(i.name));
  const worn = [5, 6, 7, 8].filter((s) => bot.inventory.slots[s] && ARMOUR.test(bot.inventory.slots[s]!.name)).length;
  const carried = items.filter((i) => ARMOUR.test(i.name)).length;
  return weapon && worn + carried >= 2;
}

/** One line for the planner, or nothing (nothing once geared: then it can face what is there). */
export function describeDanger(bot: Bot, now = Date.now()): string | undefined {
  const here = bot.entity?.position;
  const list = zonesToAvoid(bot, now);
  if (!here || !list.length) return undefined;
  const parts = list.map((z) => {
    const d = Math.round(z.pos.distanceTo(here));
    const mins = Math.max(1, Math.round((DANGER_MS - (now - z.at)) / 60_000));
    return `(${Math.round(z.pos.x)}, ${Math.round(z.pos.y)}, ${Math.round(z.pos.z)}) within ${z.radius}, ${d} blocks away: ${z.why} (for ${mins} more min)`;
  });
  return list.every((z) => z.always)
    ? `Places to keep away from: ${parts.join('; ')}. ${list.some((z) => /warden|brute/.test(z.why)) ? 'Nothing a player makes stands up to that: work' : 'Work'} somewhere else.`
    : `Dangerous places: ${parts.join('; ')}. Keep away until you have a sword and armour; get stone and wood elsewhere.`;
}

/** Extra cost for the pathfinder to step on a block inside a zone while the bot isn't geared. */
export function dangerStepCost(bot: Bot): (block: { position?: Vec3 } | null) => number {
  let checked = 0;
  let armed = false;
  return (block) => {
    // The pathfinder passes a stub with no position for a block in a chunk not yet loaded: reading
    // it ended recording 70, just through its portal into the Nether by a danger zone it had marked.
    if (!block?.position) return 0;
    const list = zones.get(bot);
    if (!list || !list.length) return 0;
    const now = Date.now();
    if (now - checked > 2000) {
      checked = now;
      armed = geared(bot);
    }
    const dim = dimensionOf(bot);
    for (const z of list) {
      if (armed && !z.always) continue;
      if (z.dimension === dim && now - z.at < DANGER_MS && z.pos.distanceTo(block.position) <= z.radius) return 8;
    }
    return 0;
  };
}
