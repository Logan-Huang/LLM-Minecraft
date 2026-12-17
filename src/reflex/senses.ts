// What the reflexes look at every tick: health, liquids, fire, and which mobs are a threat.

import type { Bot } from 'mineflayer';
import type { IndexedData } from 'minecraft-data';
import type { Block } from 'prismarine-block';
import type { Entity } from 'prismarine-entity';
import { Vec3 } from 'vec3';
import { isHostile } from '../bot/observe.js';
import { headUnderWater, isWaterBlock, readAir } from '../bot/water.js';

export type ThreatKind = 'melee' | 'ranged' | 'explosive' | 'avoid';

const RANGED = new Set(['skeleton', 'stray', 'bogged', 'parched', 'pillager', 'witch', 'blaze', 'breeze', 'evoker', 'illusioner', 'guardian']);
/** Too dangerous to fight in melee with early gear: always run. */
const AVOID = new Set(['warden', 'ravager', 'ghast', 'wither', 'elder_guardian', 'piglin_brute', 'creaking', 'giant']);
const EXPLOSIVE = new Set(['creeper']);
/** Leave these alone unless they attack first (spiders only in daylight). */
const NEUTRAL = new Set(['enderman', 'zombified_piglin', 'piglin', 'wolf', 'bee', 'polar_bear', 'iron_golem', 'llama', 'trader_llama', 'panda', 'goat', 'dolphin']);
/** Neutral mobs that hit hard enough to finish off a badly hurt bot that walks past them. */
/**
 * Big neutral mobs that are slower than a sprinting player: once one turns on the bot, outrun it
 * rather than trade blows (a polar bear has 30 health, an iron golem 100 and hits for up to 21).
 */
export const OUTRUN = new Set(['polar_bear', 'iron_golem', 'panda', 'zombified_piglin']);
const HEAVY_NEUTRAL = new Set(['polar_bear', 'iron_golem', 'wolf', 'panda', 'goat', 'zombified_piglin', 'piglin', 'enderman', 'bee']);

/** The nearest heavy-hitting neutral mob within `range`, if any (they're not in the threat list until they attack). */
export function heavyNeutralNear(bot: Bot, range: number): Entity | undefined {
  const me = bot.entity.position;
  let best: { e: Entity; d: number } | undefined;
  for (const e of Object.values(bot.entities)) {
    if (e === bot.entity || !e.position || !e.name || !HEAVY_NEUTRAL.has(e.name)) continue;
    const d = e.position.distanceTo(me);
    if (d <= range && (!best || d < best.d)) best = { e, d };
  }
  return best?.e;
}

/** Never a reflex target: bosses and things the LLM should plan for. */
const IGNORE = new Set(['ender_dragon', 'end_crystal', 'shulker', 'strider']);

export interface Threat {
  entity: Entity;
  name: string;
  kind: ThreatKind;
  dist: number;
  visible: boolean;
  /** It hurt the bot in the last few seconds. */
  attackedUs: boolean;
  /** Close and aware enough that a reflex should act. */
  engage: boolean;
}

export interface Sense {
  now: number;
  health: number;
  food: number;
  /** 0..20, 20 = full air. */
  oxygen: number;
  inLava: boolean;
  onFire: boolean;
  inWater: boolean;
  headInWater: boolean;
  onGround: boolean;
  threats: Threat[];
  engaged: Threat[];
  /** The LLM's code is running. */
  acting: boolean;
  /** The agent is waiting out a usage limit. */
  paused: boolean;
  /** The running action is already fighting with mineflayer-pvp. */
  pvpBusy: boolean;
  /** Health the wither effect will still take (a wither skeleton's hit keeps hurting for 10 s). */
  withering: number;
}

/** The eyes are under water, as the game counts it for air (see headUnderWater). */
export function headInWater(bot: Bot): boolean {
  return headUnderWater(bot);
}

/** Water, water plants (seagrass, kelp) and waterlogged blocks. */
export function isWater(b: Block | null | undefined): boolean {
  return isWaterBlock(b);
}

export function isLava(b: Block | null | undefined): boolean {
  return b?.name === 'lava';
}

/**
 * Lava anywhere in the bot's body box (0.6 wide, 1.8 tall), as the server counts it. The block
 * under the bot's centre can be water or air while the edge of its box is in lava beside it:
 * the server burns it there all the same.
 */
export function touchingLava(bot: Bot, at?: Vec3): boolean {
  const p = at ?? bot.entity.position;
  const w = 0.3 - 0.001;
  for (let x = Math.floor(p.x - w); x <= Math.floor(p.x + w); x++)
    for (let z = Math.floor(p.z - w); z <= Math.floor(p.z + w); z++)
      for (let y = Math.floor(p.y + 0.001); y <= Math.floor(p.y + 1.8 - 0.001); y++)
        if (isLava(bot.blockAt(new Vec3(x, y, z)))) return true;
  return false;
}

/**
 * Lava about to run onto the bot: beside its feet or head (the cells it stands in are air, so lava
 * level with them runs in), or just over its head (it falls in). Diagonal cells do not run in. Nor
 * does lava falling past its side with nothing under it down to the bot's floor (a lavafall beside a
 * bridge): flowing lava that can go down goes down, not sideways, and a block put in such a fall
 * spreads it at that height instead. The fortress benchmark's bot (job762, run 3), on its own bridge
 * one wide beside a lavafall, put a block in the fall at head height; the fall spread over the bridge,
 * ran into the walls the bot then put up round itself, and it burned to death in them.
 */
export function lavaComing(bot: Bot): Vec3[] {
  const feet = bot.entity.position.floored();
  const cells: Vec3[] = [];
  for (const dy of [0, 1])
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) cells.push(feet.offset(dx, dy, dz));
  const over = feet.offset(0, 2, 0);
  cells.push(over);
  return cells.filter((q) => isLava(bot.blockAt(q)) && (q === over || !fallsPast(bot, q, feet.y)));
}

/** Flowing (not source) lava at q with only air or lava under it down to the level under floorY: it falls on past. */
export function fallsPast(bot: Bot, q: Vec3, floorY: number): boolean {
  const b = bot.blockAt(q) as (Block & { getProperties?: () => Record<string, unknown> }) | null;
  const level = Number(b?.getProperties?.().level ?? 0);
  if (!level) return false; // a source (or not known): it spreads every way
  for (let y = q.y - 1; y >= floorY - 1; y--) {
    const u = bot.blockAt(new Vec3(q.x, y, q.z));
    if (!u || !(isLava(u) || u.boundingBox === 'empty')) return false;
  }
  return true;
}

/** Entity flag 0x01 in metadata index 0 means "on fire". */
export function isOnFire(bot: Bot): boolean {
  const meta = (bot.entity as unknown as { metadata?: Record<number, unknown> }).metadata;
  const flags = meta?.[0];
  return typeof flags === 'number' && (flags & 1) === 1;
}

/** Forget the "on fire" flag (stale after death: the respawned player isn't burning). */
export function clearFireFlag(bot: Bot): void {
  const meta = (bot.entity as unknown as { metadata?: Record<number, unknown> } | undefined)?.metadata;
  if (meta && typeof meta[0] === 'number') meta[0] = (meta[0] as number) & ~1;
}

/** Can the bot's eyes see the entity's upper body (no full block in between)? */
export function canSee(bot: Bot, e: Entity): boolean {
  const eye = bot.entity.position.offset(0, 1.62, 0);
  const target = e.position.offset(0, (e.height ?? 1.8) * 0.8, 0);
  const dist = eye.distanceTo(target);
  if (dist < 1) return true;
  const dir = target.minus(eye).normalize();
  try {
    const hit = (bot.world as unknown as { raycast: (from: Vec3, dir: Vec3, range: number) => Block | null }).raycast(eye, dir, dist);
    return !hit;
  } catch {
    return true;
  }
}

/** A piece of gold armour on: piglins leave a player wearing one alone (until it hits one). */
export function wearsGold(bot: Bot): boolean {
  const slots = bot.inventory?.slots;
  return [5, 6, 7, 8].some((i) => /^golden_/.test(slots?.[i]?.name ?? ''));
}

function isNeutralNow(bot: Bot, name: string, e: Entity): boolean {
  // Piglins go for a player with no gold on, from the moment they see one. Recording 71's bot, back
  // in the Nether after losing its golden helmet to a blaze, stood by its portal at 5 health with a
  // piglin about, left alone by the reflexes as a neutral mob, and was killed by it with one blow.
  if (name === 'piglin') return wearsGold(bot);
  if (NEUTRAL.has(name)) return true;
  if (name === 'spider') {
    // Spiders don't attack in bright light. Without light data, go by the time of day.
    if (!bot.time.isDay) return false;
    const b = bot.blockAt(e.position.floored());
    const sky = (b as unknown as { skyLight?: number } | null)?.skyLight;
    return sky === undefined || sky >= 10;
  }
  return false;
}

/** Projectiles a mob shoots at its target. */
export const SHOTS = new Set(['arrow', 'spectral_arrow', 'trident', 'small_fireball', 'fireball', 'wind_charge', 'breeze_wind_charge']);

/** Mobs that draw a bow or wind a crossbow before each shot. */
export const DRAWERS = new Set(['skeleton', 'stray', 'bogged', 'parched', 'pillager', 'piglin']);

/**
 * Is this mob drawing its bow or winding its crossbow with its face toward a bot standing at `feet`?
 * What a player sees before the shot: the bow pulled back, the crossbow wound, the head turned their
 * way. A skeleton draws for a second before it lets go, and a piglin winds its crossbow for more than
 * a second: time to raise a shield, which blocks only a quarter of a second after it goes up. The
 * server sends the mob's hands as its living entity flags (1: an item in use) and, for a crossbow
 * mob, a winding flag of its own; `keys` names the mob's metadata fields in order.
 * Within 35 degrees, seen from above: one aiming at another mob is no shot at the bot.
 */
export function drawingAt(e: Entity, feet: Vec3, keys: readonly string[] | undefined): boolean {
  if (!DRAWERS.has(e.name ?? '') || !keys) return false;
  const meta = (e as unknown as { metadata?: unknown[] }).metadata;
  if (!meta) return false;
  const flags = keys.indexOf('living_entity_flags');
  const winding = keys.indexOf('is_charging_crossbow');
  const drawing = (flags >= 0 && (Number(meta[flags] ?? 0) & 1) === 1) || (winding >= 0 && meta[winding] === true);
  if (!drawing) return false;
  const tx = feet.x - e.position.x;
  const tz = feet.z - e.position.z;
  const ht = Math.hypot(tx, tz);
  if (ht < 1.5) return true;
  const yaw = (e as unknown as { headYaw?: number }).headYaw ?? e.yaw;
  return (-Math.sin(yaw) * tx - Math.cos(yaw) * tz) / ht >= Math.cos((35 * Math.PI) / 180);
}

/**
 * A ghast showing its shooting face: charging a fireball, which it does only at a target in its sight
 * (the last half second before the shot), as a player sees it.
 */
export function ghastCharging(bot: Bot, e: Entity): boolean {
  if (e.name !== 'ghast') return false;
  const keys = (bot.registry?.entitiesByName?.ghast as { metadataKeys?: string[] } | undefined)?.metadataKeys;
  const i = keys?.indexOf('is_charging') ?? -1;
  return ((e.metadata ?? []) as unknown[])[i >= 0 ? i : 16] === true;
}

/**
 * Was a projectile that just spawned at `from`, moving along `vel`, aimed at a bot standing at `feet`?
 * Within `range` blocks (24 unless said: arrows and blaze charges), and heading (seen from above)
 * within about 25 degrees of the bot. A projectile spawned with no speed yet (some versions send it
 * a tick later) counts if it is that close.
 */
export function aimedAt(from: Vec3, vel: Vec3, feet: Vec3, range = 24): boolean {
  const tx = feet.x - from.x;
  const tz = feet.z - from.z;
  const ty = feet.y + 1 - from.y;
  if (Math.hypot(tx, ty, tz) > range) return false;
  const hv = Math.hypot(vel.x, vel.z);
  const ht = Math.hypot(tx, tz);
  if (hv < 1e-3 || ht < 1.5) return true;
  return (vel.x * tx + vel.z * tz) / (hv * ht) > 0.9;
}

/**
 * How much of a fight one mob is, for counting how many at once are too many. A blaze (fireballs that
 * set the bot alight) or a wither skeleton (withering) is worth two zombies. A slime or magma cube
 * goes by its size: a big one splits into small ones that die to one sword hit (4 health) and tiny
 * ones (1), and running from a swarm of those cost one bot its last seven turns at a fortress.
 */
/**
 * Blazes and wither skeletons within 20 blocks: four or more of them together is a crowd that walls
 * stay up against, and that a healed bot in its walls tunnels away from (see slipAway), as with four
 * blazes. Recording 55's bot, walled in at a fortress, took its walls down at 19 health with 2 blazes
 * and 2 wither skeletons outside and was killed 14 s later.
 * In the Nether the other mobs that come at the bot count too: skeletons, piglin brutes, hoglins,
 * zombified piglins after it (see angryPiglins) and magma cubes (half for a small one, none for a
 * tiny one). Side run 10's bot took its walls down at full health 30 s after they went up, 2 blazes,
 * a skeleton, an angry zombified piglin and magma cubes outside (only 2 blazes and wither skeletons:
 * no crowd), and was dead 17 s later.
 */
export function netherCrowd(bot: Bot, range = 20): number {
  return crowdMobs(bot, range).reduce((n, m) => n + m.weight, 0);
}

/** The mobs netherCrowd counts, for which way is away from them. */
export function crowdEntities(bot: Bot, range = 20): Entity[] {
  return crowdMobs(bot, range).map((m) => m.entity);
}

const CROWD_MOBS = new Set(['skeleton', 'piglin_brute', 'hoglin', 'zoglin']);

function crowdMobs(bot: Bot, range: number): Array<{ name: string; weight: number; entity: Entity }> {
  const me = bot.entity.position;
  const nether = /nether/.test(String(bot.game?.dimension ?? ''));
  const angry = nether ? new Set(angryPiglins(bot, range).map((e) => e.id)) : new Set<number>();
  const out: Array<{ name: string; weight: number; entity: Entity }> = [];
  for (const e of Object.values(bot.entities)) {
    const name = e.name ?? '';
    if (e === bot.entity || e.position.distanceTo(me) >= range || isDying(e)) continue;
    let weight = 0;
    if (name === 'blaze' || name === 'wither_skeleton') weight = 1;
    else if (!nether) continue;
    else if (CROWD_MOBS.has(name) || (name === 'zombified_piglin' && angry.has(e.id))) weight = 1;
    else if (name === 'magma_cube') weight = cubeSize(e) >= 4 ? 1 : cubeSize(e) === 2 ? 0.5 : 0;
    if (weight > 0) out.push({ name, weight, entity: e });
  }
  return out;
}

/** The crowd netherCrowd counts, for a message: "3 blazes, a skeleton and a magma cube". */
export function describeCrowd(bot: Bot, range = 20): string {
  const counts = new Map<string, number>();
  for (const m of crowdMobs(bot, range)) counts.set(m.name, (counts.get(m.name) ?? 0) + 1);
  const parts = [...counts].sort((a, b) => b[1] - a[1]).map(([name, n]) => {
    const what = name.replace(/_/g, ' ');
    return n === 1 ? `a ${what}` : `${n} ${what}${what.endsWith('s') ? '' : 's'}`;
  });
  return parts.length <= 1 ? (parts[0] ?? 'no mobs') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/** Mobs that hit the bot, by entity id: when (see noteHitBy). */
const hitsBy = new WeakMap<Bot, Map<number, { at: number; name: string }>>();

/** Note a hit on the bot by `source` (the reflexes call this on each one). */
export function noteHitBy(bot: Bot, source: { id: number; name?: string }, now = Date.now()): void {
  const m = hitsBy.get(bot) ?? new Map<number, { at: number; name: string }>();
  hitsBy.set(bot, m);
  m.set(source.id, { at: now, name: source.name ?? '' });
  if (m.size > 100) m.delete(m.keys().next().value!);
}

/**
 * Zombified piglins within `range` that are after the bot: with one of them having hit it in the last
 * `ms`, all of them about (one hurt turns every other within some 35 blocks on whoever hurt it, and
 * they stay angry long after). Side run 5's bot, walled in by a spawner, came out to wall in beside it
 * 34 s after a zombified piglin hit it; two of them and the blazes had it from 18 health to dead in 8 s.
 */
export function angryPiglins(bot: Bot, range = 24, ms = 60_000, now = Date.now()): Entity[] {
  const m = hitsBy.get(bot);
  if (!m || ![...m.values()].some((h) => h.name === 'zombified_piglin' && now - h.at < ms)) return [];
  const me = bot.entity.position;
  return Object.values(bot.entities).filter((e) => e.name === 'zombified_piglin' && !isDying(e) && e.position.distanceTo(me) < range);
}

export function threatWeight(t: { name: string; entity: { metadata?: unknown[] } }): number {
  if (t.name === 'blaze' || t.name === 'wither_skeleton') return 2;
  if (t.name === 'magma_cube' || t.name === 'slime') {
    // By their health: a small one has 4 (one sword hit), a tiny one 1, a big one 16.
    const size = cubeSize(t.entity);
    if (size === 1) return 0.1;
    if (size === 2) return 0.25;
  }
  return 1;
}

/** A slime's or magma cube's size. The server sends it only where it differs from the default, 1: none at all is a tiny one. */
export function cubeSize(e: { metadata?: unknown[] }): number {
  const raw = e.metadata?.[16];
  return raw === undefined || raw === null ? 1 : Number(raw);
}

/**
 * A tiny or small magma cube or slime (1 or 4 health): dead at one sword hit. From inside walls, one
 * is hit through a window like a blaze, not waited out with the windows shut (fortresses spawn them
 * too): a stage bot in camp walls by a spawner struck no blaze in 8 minutes, two of them 2 to 3 blocks
 * off, with a small magma cube 2.4 blocks off as the walls went up, and any hostile but a blaze or
 * ghast within 16 blocks kept the windows shut.
 */
export function smallCube(e: { name?: string; metadata?: unknown[] }): boolean {
  return (e.name === 'magma_cube' || e.name === 'slime') && cubeSize(e) <= 2;
}

export function classify(name: string): ThreatKind {
  if (EXPLOSIVE.has(name)) return 'explosive';
  if (AVOID.has(name)) return 'avoid';
  if (RANGED.has(name)) return 'ranged';
  return 'melee';
}

/** Killed and only lying there for its death animation (about a second): marked on 'entityDead' by
 * the reflex controller. mineflayer keeps it in bot.entities until the server removes it. */
export function isDying(e: Entity | undefined): boolean {
  return Boolean(e && (e as Entity & { dying?: number }).dying);
}

/**
 * A drowned holding a trident: it throws it, from up to 10 blocks off and from the water, so it is
 * an archer more than a mob that walks up. The pearls bench's night bot came out of the water onto
 * ice at 16 health and stood there while tridents from the water took it to 8 in 4 s: hit from 10
 * blocks and more, a mob that walks up is no threat to the reflexes (see senseThreats).
 */
export function tridentThrower(e: Entity): boolean {
  if (e.name !== 'drowned') return false;
  const held = (e as unknown as { heldItem?: { name?: string } | null }).heldItem ?? (e as unknown as { equipment?: Array<{ name?: string } | null> }).equipment?.[0];
  return held?.name === 'trident';
}

export function senseThreats(bot: Bot, mcData: IndexedData, attackers: Map<number, number>, now: number): Threat[] {
  const me = bot.entity.position;
  const out: Threat[] = [];
  // With a bow, a blaze shooting from further off is in range too: one knocked back by an
  // arrow kept shooting from 16 to 24 blocks, past where the fight let it go, and lived.
  const items = bot.inventory?.items?.() ?? [];
  const bow = items.some((i) => i.name === 'bow') && items.some((i) => /arrow$/.test(i.name));
  for (const e of Object.values(bot.entities)) {
    if (e === bot.entity || !e.position || !e.name) continue;
    if (isDying(e)) continue;
    const name = e.name;
    if (IGNORE.has(name)) continue;
    const dist = e.position.distanceTo(me);
    if (dist > 24) continue;
    // A big neutral mob stays angry long after its last hit (a polar bear chases until it loses
    // the bot): keep it a threat, and keep further from it, for longer.
    const brute = OUTRUN.has(name);
    const attackedUs = (attackers.get(e.id) ?? 0) > now - (brute ? 40_000 : 8000);
    const hostile = isHostile(e, mcData) || NEUTRAL.has(name);
    if (!hostile && !attackedUs) continue;
    if (!attackedUs && isNeutralNow(bot, name, e)) continue;
    const kind = tridentThrower(e) ? 'ranged' : classify(name);
    const dy = Math.abs(e.position.y - me.y);
    const visible = dist <= 24 ? canSee(bot, e) : false;
    let engage: boolean;
    if (attackedUs) engage = dist <= (kind === 'ranged' ? (bow && visible && name === 'blaze' ? 24 : 16) : brute ? 14 : 10);
    else if (kind === 'melee') engage = dist <= 3 || (dist <= 7 && visible && dy <= 3);
    // Charging an archer across a valley costs more than it saves: only when close or shooting at us.
    // A blaze in sight is always about to shoot: with a bow, shoot it first, as a player does, up to
    // 16 blocks off (one hovering 10 blocks off a bot with a bow was left alone for 45 s).
    else if (kind === 'ranged') engage = dist <= 3 || (dist <= (bow && name === 'blaze' ? 16 : 6) && visible);
    else if (kind === 'explosive') engage = dist <= 4 || (dist <= 7 && visible);
    // A warden finds the bot by sound and smell, not sight, and its sonic boom goes through walls
    // from 15 blocks: one in sensing range at all is one to get away from.
    else if (name === 'warden') engage = true;
    else engage = dist <= 6 || (dist <= 14 && visible);
    out.push({ entity: e, name, kind, dist, visible, attackedUs, engage });
  }
  return out.sort((a, b) => a.dist - b.dist);
}

export function senseAll(
  bot: Bot,
  mcData: IndexedData,
  attackers: Map<number, number>,
  host: { acting: boolean; paused: boolean },
): Sense {
  const now = Date.now();
  const pos = bot.entity.position;
  const feet = bot.blockAt(pos.floored());
  const head = bot.blockAt(pos.offset(0, 1.62, 0).floored());
  const threats = senseThreats(bot, mcData, attackers, now);
  const e = bot.entity as unknown as { isInLava?: boolean; isInWater?: boolean; onGround: boolean };
  return {
    now,
    health: bot.health,
    food: bot.food,
    oxygen: readAir(bot),
    inLava: Boolean(e.isInLava) || isLava(feet) || isLava(head) || touchingLava(bot),
    onFire: isOnFire(bot),
    inWater: Boolean(e.isInWater) || isWater(feet),
    headInWater: headUnderWater(bot),
    onGround: e.onGround,
    threats,
    engaged: threats.filter((t) => t.engage),
    acting: host.acting,
    paused: host.paused,
    pvpBusy: Boolean((bot as unknown as { pvp?: { target?: unknown } }).pvp?.target),
    withering: witherLeft(bot, mcData),
  };
}

/**
 * Health the wither effect will still take: one point every 2 s at level I (every 1 s at II) for
 * what is left of it. Unlike poison it can kill.
 */
export function witherLeft(bot: Bot, mcData: IndexedData): number {
  const id = mcData.effectsByName.Wither?.id ?? mcData.effectsByName.wither?.id;
  const effects = (bot.entity as unknown as { effects?: Record<string, { id: number; amplifier: number; duration: number }> }).effects;
  if (id === undefined || !effects) return 0;
  const w = Object.values(effects).find((e) => e.id === id);
  if (!w || !(w.duration > 0)) return 0;
  return Math.floor(w.duration / Math.max(1, 40 >> Math.max(0, w.amplifier)));
}

/** Full-cube blocks you can stand on (not magma, not leaves you'd fall through, etc.). */
/**
 * The cell the bot's feet are in, for shelters (the block it stands on is the one below). On soul
 * sand (7/8 high), mud or a slab the bot stands inside the top of its floor's cell, and its position
 * floored is the floor itself: walls, holes and pillars were all planned a block too low there. A
 * bot in the soul sand valley, alight with 6 rods, was told "box: not standing on a solid block" and
 * "hole: cannot dig air", and burned to death.
 */
export function feetCell(bot: Bot): Vec3 {
  const p = bot.entity.position;
  const f = p.floored();
  const b = bot.blockAt(f);
  return b && b.boundingBox === 'block' && p.y - f.y > 0.3 ? f.offset(0, 1, 0) : f;
}

export function isStandable(b: Block | null | undefined): boolean {
  if (!b || b.boundingBox !== 'block') return false;
  return !['magma_block', 'cactus', 'powder_snow', 'campfire', 'soul_campfire', 'sweet_berry_bush'].includes(b.name);
}

/**
 * A block a fireball, an arrow or a mob cannot get through: a full cube, or near enough (soul sand's
 * 7/8 height leaves no gap a fireball fits). A nether brick fence counts as a 'block' in the game's
 * data, but fireballs fly between its posts: a bot walled in beside a fortress window of them,
 * counting the fence as its wall, burned to death inside from 19 health with no reflex stirring.
 * Slabs, stairs, panes, bars and walls are not walls either.
 */
export function seals(b: Block | null | undefined): boolean {
  if (!b || b.boundingBox !== 'block') return false;
  const shapes = (b as unknown as { shapes?: number[][] }).shapes;
  if (!shapes?.length) return true;
  return shapes.some(([x0, y0, z0, x1, y1, z1]) => x0! <= 0.01 && z0! <= 0.01 && x1! >= 0.99 && z1! >= 0.99 && y1! - y0! >= 0.8);
}

export function isPassable(b: Block | null | undefined): boolean {
  if (!b) return false;
  if (isLava(b) || b.name === 'fire' || b.name === 'soul_fire' || b.name === 'cobweb' || b.name === 'sweet_berry_bush') return false;
  return b.boundingBox === 'empty';
}

/** Nearest spot within `radius` where the bot can stand dry and safe (no lava next to it). */
export function findSafeSpot(bot: Bot, radius: number, opts: { dry?: boolean; avoidLava?: boolean } = {}): Vec3 | undefined {
  return findSafeSpots(bot, radius, opts, 1)[0];
}

/**
 * The way through the water to the nearest place to breathe, as a player swims out from under an
 * overhang: a search over the cells the bot's body fits through (feet and head cell both open:
 * water, water plants or air), out to the first one with air at head height. The cells from the
 * bot's own to that one, or undefined if there is none within `radius` across (8 down, `radius` up)
 * or `cap` cells. A straight push at the nearest surface snags on the rock between: recording 28
 * drowned 5 blocks from open water, pinned under the roof of a lake.
 */
export function swimRoute(bot: Bot, radius = 16, cap = 30_000): Vec3[] | undefined {
  const start = bot.entity.position.floored();
  const key = (p: Vec3) => `${p.x},${p.y},${p.z}`;
  const prev = new Map<string, Vec3 | undefined>([[key(start), undefined]]);
  const open = (p: Vec3) => isPassable(bot.blockAt(p));
  const breathable = (p: Vec3) => {
    const head = bot.blockAt(p.offset(0, 1, 0));
    return isPassable(head) && !isWater(head);
  };
  // Up first: of two ways as short, the one that rises sooner.
  const dirs = [new Vec3(0, 1, 0), new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1), new Vec3(0, -1, 0)];
  const queue: Vec3[] = [start];
  for (let i = 0; i < queue.length && prev.size < cap; i++) {
    const p = queue[i];
    if (i > 0 && breathable(p)) {
      const route: Vec3[] = [];
      for (let q: Vec3 | undefined = p; q; q = prev.get(key(q))) route.unshift(q);
      return route;
    }
    for (const d of dirs) {
      const q = p.plus(d);
      if (Math.abs(q.x - start.x) > radius || Math.abs(q.z - start.z) > radius || q.y < start.y - 8 || q.y > start.y + radius) continue;
      const k = key(q);
      if (prev.has(k)) continue;
      prev.set(k, p);
      if (open(q) && open(q.offset(0, 1, 0))) queue.push(q);
    }
  }
  return undefined;
}

/** Up to `limit` such spots, nearest first. */
export function findSafeSpots(bot: Bot, radius: number, opts: { dry?: boolean; avoidLava?: boolean; up?: number } = {}, limit = 5): Vec3[] {
  const base = bot.entity.position.floored();
  const found: Array<{ p: Vec3; d: number }> = [];
  for (let dy = -2; dy <= (opts.up ?? 3); dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      for (let dz = -radius; dz <= radius; dz++) {
        const p = base.offset(dx, dy, dz);
        const d = Math.abs(dx) + Math.abs(dz) + Math.abs(dy) * 1.5;
        const feet = bot.blockAt(p);
        const head = bot.blockAt(p.offset(0, 1, 0));
        if (!isPassable(feet) || !isPassable(head) || !isStandable(bot.blockAt(p.offset(0, -1, 0)))) continue;
        if (opts.dry && (isWater(feet) || isWater(head))) continue;
        if (opts.avoidLava !== false && lavaAround(bot, p)) continue;
        found.push({ p, d });
      }
    }
  }
  return found
    .sort((a, b) => a.d - b.d)
    .slice(0, limit)
    .map((f) => f.p);
}

export function lavaAround(bot: Bot, p: Vec3): boolean {
  for (const [dx, dy, dz] of [
    [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0], [0, 1, 0], [1, 1, 0], [-1, 1, 0], [0, 1, 1], [0, 1, -1], [0, 2, 0],
  ] as const) {
    if (isLava(bot.blockAt(p.offset(dx, dy, dz)))) return true;
  }
  return false;
}
