// The reflex layer: fast, code-only reactions that keep the bot alive without asking the LLM.
//
// A 250 ms tick reads the senses and picks the most urgent reflex whose trigger fires. Urgent
// reflexes interrupt the LLM's running action; the rest wait until no action is running (the LLM
// is thinking, or the agent is paused for a usage limit). A reflex holds the ControlLock while it
// runs, so the agent cannot start new code meanwhile, and a more urgent reflex preempts a less
// urgent one. Each reflex leaves a one-line note for the LLM's next turn.
//
// Falls are handled separately on every physics tick (see fall.ts), deaths in deaths.ts.

import type { Bot } from 'mineflayer';
import type { IndexedData } from 'minecraft-data';
import type { Entity } from 'prismarine-entity';
import { Vec3 } from 'vec3';
import type { ControlLock } from '../agent/control.js';
import { breathAt } from '../bot/breath.js';
import { claimed } from '../bot/claims.js';
import { clearOfHead, dragonPhase, fountainTop, inPerchReach, LANDING, SITTING } from '../bot/dragon.js';
import { bestFood, bestWeapon, hitThroughArmour, mildBadFood, witherSkeletonHit } from '../bot/gear.js';
import { ShieldGuard, standNear } from '../bot/combat.js';
import { haltBot } from '../bot/halt.js';
import { ageDeathSpot } from '../bot/deathSpot.js';
import { armourUpgrades, dropJunk, freeSlots, junk, wearBest } from '../bot/housekeeping.js';
import type { DeathRecord } from '../goals/progress.js';
import { log } from '../log/logger.js';
import { isWaterBlock } from '../bot/water.js';
import { watchHurts } from './hurtLog.js';
import {
  angryEndermen,
  pourSpot,
  waterAgainstEndermen,
  WATER_HOLD_MS,
  waterForEndermen,
  boxIn,
  boxPlan,
  coverItem,
  ARCHERS,
  CLIMBERS,
  digIn,
  digJunkHole,
  lootAfterFight,
  digOut,
  fightFromCover,
  coverTargets,
  WINDOW_WALKER,
  bankToClimb,
  rodSortie,
  rodToDashFor,
  SORTIE_NEAR,
  SORTIE_NEAR_HEALTH,
  sealCell,
  shutWindow,
  strikeFromCover,
  strikeTarget,
  eat,
  escapeLava,
  blockLava,
  FIREBALLERS,
  crowdWalker,
  fight,
  fireAround,
  flee,
  hitFromAbove,
  HARD_HITTERS,
  shootFromPillar,
  standMid,
  holeSafeDistance,
  inReachBelow,
  sleep,
  leaveBreath,
  leavePerchReach,
  noStepOff,
  hotFloor,
  leaveFire,
  leaveHotFloor,
  leaveWater,
  pillarPlan,
  pillarUp,
  raisePillar,
  putOutFire,
  ReflexAborted,
  shelterPlan,
  buriedIn,
  canDuelCreeper,
  shutInWithCreeper,
  shaftLid,
  shutIn,
  shutShaft,
  unbury,
  type PillarPlan,
  type ReflexCtx,
  type Shelter,
} from './behaviours.js';
import { angry, digNook, fightFromPit, inNook, nookPlan, nookRoofGap, nookSpot, plugRoof, safeInNook } from '../skills/endgame.js';
import type { SkillContext } from '../skills/types.js';
import { DONT_HIT } from '../skills/end.js';
import { DeathTracker } from './deaths.js';
import { FallGuard } from './fall.js';
import { FireballGuard } from '../bot/deflect.js';
import { aimedAt, angryPiglins, canSee, clearFireFlag, DRAWERS, drawingAt, feetCell, ghastCharging, heavyNeutralNear, isDying, lavaComing, netherCrowd, noteHitBy, OUTRUN, seals, senseAll, senseThreats, SHOTS, smallCube, swimRoute, threatWeight, tridentThrower, type Sense, type Threat } from './senses.js';

/** What the reflexes need from the agent. The Agent class implements it. */
export interface ReflexHost {
  readonly control: ControlLock;
  isActing(): boolean;
  /** True while the agent waits between turns: a usage-limit pause, or a night waited out. */
  isPaused(): boolean;
  /** Why it is paused, for the dig-in note (a usage-limit pause when not given). */
  pauseReason?(): string | undefined;
  interruptAction(reason: string): void;
  note(text: string): void;
  turnNumber(): number;
  recordDeath(d: DeathRecord): void;
  event?(type: string, data: Record<string, unknown>): void;
  /** In the Nether far from the portal with less food than the way back takes (see Agent.shortOfFoodForTheWay). */
  shortOfFoodForTheWay?(): boolean;
}

interface Reflex {
  name: string;
  /** Higher runs first and preempts lower. */
  priority: number;
  /**
   * While it runs, the priority a more urgent reflex must beat to preempt it, if lower than
   * `priority` now (the air got back, say, and what is left is the swim to the bank).
   */
  priorityNow?(s: Sense): number;
  /** May stop the LLM's running action. Otherwise waits until no action runs. */
  urgent: boolean;
  maxMs: number;
  /** A reason string when the reflex should run now. */
  check(s: Sense): string | undefined;
  run(c: ReflexCtx, s: Sense, reason: string): Promise<string | undefined>;
}

export interface ReflexOptions {
  /** Turn off the behaviours (death bookkeeping stays on). */
  enabled?: boolean;
}

const HEALTH_FLEE = 8;
/** Mobs that get up a pillar after the bot (or fly to it): a hit from one up there means the pillar is no shelter. */
/**
 * An angry enderman too close to dig a nook from (2 or 3 s of digging): within 3.5 blocks, within 6
 * at 8 health or less, within 8 at 6 or less, where it closes the gap in under a second and two hits
 * kill. Knocked 4 blocks back by the hit that angered it, one took a bot at 6 health that had started
 * on a nook to 1.6 and then dead within a second; building up, the same scenario was lived through 9
 * times in 10. Another, 4 blocks off a bot at 8 health in an iron chestplate, took it to under 1 in the
 * 2 s the nook took.
 */
export function enderUpon(health: number, dist: number): boolean {
  return dist <= 3.5 || (health <= 8 && dist <= 6) || (health <= 6 && dist <= 8);
}

/**
 * The dragon within 10 blocks (sat on the fountain, or swooping low) while the nearest angry enderman
 * is still more than 8 blocks off: the dragon first, so no digging in from the enderman. Digging in
 * stands the bot still for 2 or 3 s, and the dragon's head and breath are the nearer danger; the
 * dragon fight steps out of their way. A late-chain bot, just hit three times by the perched dragon
 * (20 health to 12) as it stepped out of its head's way, was stopped 5 blocks from it to dig in from an
 * enderman 13 blocks off: two more of the dragon's hits came as it dug (12 to 6), and the breath took it
 * to 3.8.
 */
export function dragonFirst(dragonDist: number | undefined, endermanDist: number): boolean {
  return dragonDist !== undefined && dragonDist <= 10 && endermanDist > 8;
}

const REACH_UP = new Set([...CLIMBERS, 'phantom', 'vex', 'bee', 'enderman', 'slime', 'magma_cube', 'breeze', 'wither', 'ender_dragon']);

/**
 * Nether mobs that come as a pack and hit hard: each counts as two toward a horde (see the hide
 * reflex), so three of them make one. Side run 18's bot, with no gold on, in an iron chestplate with
 * an iron sword and a shield at full health, fought three piglins one at a time; two hoglins came 4 s
 * in, it ran at 13.6 with four on it, was hit to 7.6, could not build up (a piglin in its cell) and
 * was dead 10 s after the fight began.
 */
export const NETHER_PACK = new Set(['piglin', 'piglin_brute', 'hoglin', 'zoglin']);

/**
 * Health counted in hits of 2.5 (a wither skeleton's through iron all over on Easy, where the rules
 * on a pair of them were tried out): the same health in less armour, or on a harder difficulty, is
 * fewer hits from dead. Better armour counts no higher than iron (the withering each hit brings goes
 * through any armour).
 */
export function pairHealth(bot: Bot, health: number): number {
  return health * Math.min(1, 2.5 / Math.max(0.1, hitThroughArmour(bot, witherSkeletonHit(bot))));
}

/** Melee by kind, but they shoot too: a piglin's crossbow, a drowned's trident. */
const SHOOTS_TOO = new Set(['piglin', 'drowned']);

/**
 * A mob on foot below walls put up on top of the bot's own pillar (see pillarBlaze) that neither
 * climbs nor shoots, its head under the bot's feet: it cannot hit through a window up there (a mob's
 * reach is its own box grown sideways, not up), so it keeps no window shut. Recording 49's fortress
 * with a blaze held still near by (scenario `wither-trio-blaze`): up 4 blocks from three wither
 * skeletons at full health, the bot walled in for the blaze in sight, then kept its window shut for
 * the skeletons below and sat there, the blaze and all three alive after 80 s.
 */
export function belowPillarWalls(bot: Bot, sh: Shelter | undefined, t: { name: string; kind: string; entity: Entity }): boolean {
  if (!sh?.pillar || t.kind !== 'melee' || REACH_UP.has(t.name) || SHOOTS_TOO.has(t.name)) return false;
  return t.entity.position.y + (t.entity.height ?? 2) < bot.entity.position.y - 0.25;
}
const TICK_MS = 250;
/**
 * A ghast takes a player for its target only within 4 blocks of its own height (the game's rule for
 * ghasts: their feet no more than 4 apart up or down) and in its sight; then it keeps that target
 * while it sees the player, up to 100 blocks off, and drops it about 3 s out of sight. It shoots only
 * at its target. Here a block's margin on the height and 5 s on the sight.
 */
const GHAST_LEVEL_DY = 5;
const GHAST_FORGET_MS = 5000;
const GHAST_FOLLOW = 100;
/** A ghast seen charging at the bot, or one whose fireball came its way, counts as after it this long. */
const GHAST_SHOT_MS = 30_000;
/** The shelter the reflexes put each bot in, if it is in one. */
const shelters = new WeakMap<object, Shelter | undefined>();

/**
 * The shelter (covered hole, walls, pillar) the reflexes put the bot in, while it is in it: a skill
 * that starts then (the agent waited two minutes and planned anyway) should rest there rather than
 * walk out. A blaze-rod bot at 6 health walked out of its walls into 16 blazes and died.
 */
export function shelterOf(bot: Bot): Shelter | undefined {
  const sh = shelters.get(bot);
  if (!sh || !bot.entity || givenUp.has(sh)) return undefined;
  const p = bot.entity.position;
  const over = Math.abs(p.x - (sh.cover.x + 0.5)) < 1 && Math.abs(p.z - (sh.cover.z + 0.5)) < 1;
  const inside = sh.type === 'pillar' ? p.y >= sh.cover.y + 0.9 : p.y < sh.cover.y;
  return over && inside ? sh : undefined;
}

/**
 * The drop under a perch one block wide that the bot stands on (its own bridge or stair, a tower's
 * top): two sides or more where nothing at foot level stops a knock and nothing within 4 blocks below
 * catches it, the deepest of them, up to 32; 0 when it stands on no such perch. A fortress bridge's
 * fences and walls count as stopping a knock.
 *
 * With safeFall, 0 as well when every such side is a fall of that many blocks or fewer onto firm
 * ground, with no lava, fire or magma on the way down or at the bottom: one it lands from, a few
 * points down (a fall of n blocks costs n - 3), as a player on a bridge over a fortress floor does
 * not wall in for it. A blaze stage bot on its own bridge 7 to 9 blocks over a fortress floor, a
 * spawner 4 blocks below it, was walled in there each time a blaze came into sight: 15 blazes shot
 * from those walls, their rods on the floor below, and each walk down for them cut short by the
 * walls going up again within 2 to 6 s; no rods.
 */
export function perchDrop(bot: Bot, safeFall = 0): number {
  if (!bot.entity?.position || typeof bot.blockAt !== 'function') return 0;
  const feet = feetCell(bot);
  let open = 0;
  let drop = 0;
  let unsafe = false;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
    const side = feet.offset(dx, 0, dz);
    const at = bot.blockAt(side);
    if (!at || at.boundingBox !== 'empty' || bot.blockAt(side.offset(0, 1, 0))?.boundingBox !== 'empty') continue;
    let d = 0;
    let hot = false;
    for (;;) {
      if (d >= 32) break;
      const b = bot.blockAt(side.offset(0, -1 - d, 0));
      if (b?.boundingBox !== 'empty') break;
      // Lava and fire have no collision box: the fall goes on through them.
      if (/lava|fire/.test(b.name)) hot = true;
      d++;
    }
    if (d < 5) continue;
    open++;
    drop = Math.max(drop, d);
    const floor = d < 32 ? bot.blockAt(side.offset(0, -1 - d, 0)) : null;
    if (d > safeFall || hot || !floor || floor.boundingBox !== 'block' || /magma|lava|fire|cactus/.test(floor.name)) unsafe = true;
  }
  return open >= 2 && unsafe ? drop : 0;
}

/**
 * The fall off a perch that is no reason to wall in at this health with only blazes shooting (see
 * perchDrop): one that leaves 10 health or more, of 10 blocks at most. A ghast's blast throws further.
 */
export function safePerchFall(health: number): number {
  return Math.max(0, Math.min(10, Math.floor(health) - 7));
}

/**
 * How long to leave alone a mob that a fight could not get at, nor it at the bot, the nth time in a
 * row (see the fight reflex): 20 s, then a minute, then two.
 */
export function stallLeaveMs(n: number): number {
  return n >= 3 ? 120_000 : n === 2 ? 60_000 : 20_000;
}

/** Each bot's reflex layer, for the agent's code to ask it for camp walls (see campWalls). */
const reflexesOf = new WeakMap<Bot, Reflexes>();

/** How long walls put up by a blaze spawner stay up at most (see campWalls). */
export const CAMP_MS = 8 * 60_000;

/**
 * No window opened in the walls (cover-fight, cover-strike) while a mob on foot is this near: two
 * blocks past the WINDOW_WALKER that shuts one again, so it does not open only to shut.
 */
const COVER_WALKER = WINDOW_WALKER + 2;

/**
 * Snowballs enough for a window fight from walls on a perch one block wide with no arrows (see
 * coverAmmo): a blaze takes seven at 3 a hit, and some miss.
 */
export const PERCH_SNOWBALLS = 8;

/**
 * Something to shoot from a window in walls: a bow or crossbow with arrows, or, in walls on a perch
 * one block wide, PERCH_SNOWBALLS or more snowballs (fightFromCover throws them when there are no
 * arrows). From such walls a blaze hovering 15 to 32 blocks off never comes within sword reach.
 * Recording 77's bot, with no arrows left and 39 snowballs, was walled in on its own bridge over a
 * 32-block drop 10 times in 6 minutes for blazes 18 to 32 blocks off by a fortress's spawner, opened
 * no window, went on a block or two each time, and ran down to 9 blocks. By camp walls beside a
 * spawner it is the sword through a window (cover-strike), as with none: snowballs are too few for
 * a spawner's crowd (see killBlazes).
 */
function coverAmmo(bot: Bot, perch: boolean): 'arrows' | 'snowballs' | undefined {
  const items = bot.inventory.items();
  if (items.some((i) => i.name === 'bow' || i.name === 'crossbow') && items.some((i) => i.name === 'arrow')) return 'arrows';
  if (perch && items.filter((i) => i.name === 'snowball').reduce((n, i) => n + i.count, 0) >= PERCH_SNOWBALLS) return 'snowballs';
  return undefined;
}

/**
 * The agent's code has the reflexes wall the bot in where it stands, beside a blaze spawner, with no
 * bow: from in there the cover-strike reflex hits each blaze that comes within reach of the walls
 * through a window opened at it, and the walls stay up while blazes are about (a camp), for up to
 * CAMP_MS. Out in the open with only a sword, a test bot by a spawner ran from four blazes, walled in
 * 14 blocks off, where none came within reach, and died there with no rods, 13 blazes about.
 */
export async function campWalls(bot: Bot, signal: AbortSignal): Promise<{ ok: boolean; note: string }> {
  const r = reflexesOf.get(bot);
  if (!r) return { ok: false, note: 'no reflexes to keep the walls' };
  return r.campIn(signal);
}

/** Shelters the agent's code has taken over to leave its own way (see handOverShelter). */
const givenUp = new WeakSet<Shelter>();

/**
 * The agent's code leaves the reflexes' shelter its own way (down through the floor of walls on a
 * pillar, say, walling round each step as it goes): from now on the walls are the code's, not to be
 * mended, taken down or waited in by the reflexes. A dig through the floor is not seen as opening
 * the walls (see codeDug): the bot stays over the spot, under the roof, as it goes down.
 */
export function handOverShelter(bot: Bot): void {
  const sh = shelters.get(bot);
  if (sh) givenUp.add(sh);
}

/**
 * The agent's code has dug the bot into a covered hole of its own (see dropOutOfWalls in
 * skills/nether): the reflexes keep it as theirs, as if they had dug it (waited in, not climbed out
 * of into a crowd), so the code's next call sees the bot in a hole. Undefined if there are no
 * reflexes for the bot.
 */
export function adoptHole(bot: Bot, origin: Vec3, cover: Vec3): Shelter | undefined {
  const r = reflexesOf.get(bot);
  if (!r) return undefined;
  return r.adoptHole(origin, cover);
}

/** Bots whose code is walking its own walled way out (see coveredWay in skills/nether), and since when. */
const coveredWalks = new WeakMap<Bot, number>();

/**
 * The agent's code walks a covered way, walling round each step before it takes it: under cover as
 * much as in the reflexes' own walls, so not to be stopped to fight, flee or hide from what is outside
 * them. With the walls handed over and nothing else said, the fight reflex went for blazes 1.4 and 2.9
 * blocks off on the far side of the new walls, and broke the walk off twice in two turns.
 */
export function walkingCovered(bot: Bot, on: boolean): void {
  if (on) coveredWalks.set(bot, Date.now());
  else coveredWalks.delete(bot);
}

/** Bots whose code is walking to a spot beside a blaze spawner to wall in there (see walkingToCamp). */
const campWalks = new WeakMap<Bot, number>();

/**
 * The agent's code walks a few blocks to a spot beside a blaze spawner and walls in there (see
 * campWalls): the blazes are what it goes there for, so the fight, flee and hide reflexes leave the
 * walk and the walls to it for up to 25 s while health is 10 or more. A sword-only stage bot was
 * stopped a second into that walk by the flee reflex (three blazes), and walled in out in the open.
 */
export function walkingToCamp(bot: Bot, on: boolean): void {
  if (on) campWalks.set(bot, Date.now());
  else campWalks.delete(bot);
}

/** How long a skill that handles the dragon's breath itself gets to step out before the reflex does. */
export const BREATH_GRACE_MS = 1200;
/** Up its tower by a cage, where the cage skill digs down out of the breath itself (3 blocks, about 2 s). */
export const PILLAR_BREATH_GRACE_MS = 3000;

export class Reflexes {
  private timer?: NodeJS.Timeout;
  private current?: { reflex: Reflex; abort: AbortController; started: number };
  /** A chain of reflexes holds (or is waiting for) the control lock. */
  private chain = false;
  private lastFlee?: { at: number; safe: boolean; pinned?: boolean; stuck?: boolean; low?: boolean; ids?: number[] };
  /** Health over the last 6 s (sampled each tick by the hide check). */
  private hpSamples: Array<{ at: number; health: number }> = [];
  /** Whether the hide last checked in for burning down (its run plans the shelter the same way). */
  private hideBurning = false;
  /** The hide in hand is for a perch (see perchShooter): walls, whatever the shooter's distance. */
  private hidePerch = false;
  /** The hide in hand is walls on top of the bot's own pillar, against a blaze (see pillarBlaze) or an archer (pillarArcher). */
  private hidePillarBox = false;
  /** That box is against an archer (see pillarArcher), not a blaze. */
  private hidePillarArcher = false;
  /** The cell over the bot's head that shaft-lid checked in to shut. */
  private lidAt?: Vec3;
  private readonly cooldown = new Map<string, number>();
  private readonly attackers = new Map<number, number>();
  /** What each attacker was, kept after it dies (a blaze shot dead is no melee hit). */
  private readonly attackerNames = new Map<number, string>();
  /**
   * Hits from more than 4 blocks off (when each attacker's last such hit came): a shot, whatever
   * the mob (a piglin's crossbow bolt is no blow from below; see meleeHitWithin).
   */
  private readonly farHits = new Map<number, number>();
  /** When raise-pillar last put a block on (hits before then are dealt with). */
  private pillarRaisedAt = 0;
  /** dig-out is getting the bot down off its pillar from a ghast or a blaze in sight of it. */
  private downForShooter = false;
  /** Whether crouchOnPillar holds sneak down. */
  private crouching = false;
  /** Strikes ghast fireballs back at the ghast. */
  readonly fireballs: FireballGuard;
  /** Mobs whose arrows or fireballs were aimed at the bot, hit or miss (when the last one was shot). */
  private readonly shooters = new Map<number, number>();
  /** Ghasts by id, when one last shot at the bot from up to 64 blocks off (shooters counts 24). */
  private readonly ghastShots = new Map<number, number>();
  /** When each mob was last seen drawing a bow or winding a crossbow at the bot (for the log only). */
  private readonly drawSeen = new Map<number, number>();
  /** A shield left raised at the end of one shield-on-pillar run for the next (see there). */
  private shieldHeld?: ShieldGuard;
  private readonly leaveAlone = new Map<number, number>();
  /** Fights that got nowhere with a mob, how many in a row (3 minutes apart at most) and the last (see stallLeave). */
  private readonly stalls = new Map<number, { n: number; at: number }>();
  /** Flyers a fight could neither reach nor shoot: not fought again for a while unless in sword reach. */
  private readonly untouchable = new Map<number, number>();
  /** Rods on the ground the bot has dashed out of its walls for, and how often (see rod-sortie). */
  private readonly dashedFor = new Map<number, number>();
  /** When the reflexes last stopped the agent's code (newest last). */
  private readonly interruptedAt: number[] = [];
  private readonly list: Reflex[];
  private readonly fleeMovements: unknown;
  private readonly deaths: DeathTracker;
  private readonly fall: FallGuard;
  private shelterNow?: Shelter;
  private get shelter(): Shelter | undefined {
    const sh = this.shelterNow;
    return sh && givenUp.has(sh) ? undefined : sh;
  }
  /** Kept where skills can ask too (see shelterOf). */
  private set shelter(v: Shelter | undefined) {
    this.shelterNow = v;
    shelters.set(this.bot, v);
  }
  private corneredAt = 0;
  /** When the last run from walkers alone found no way out on foot (see flee). */
  private noWayAt = 0;
  /** The creeper a duel started on because there was no way back from it (kept up while it runs). */
  private shutInDuel: number | undefined;
  /** When the hide check last saw a horde that running had failed to shake (see hidePlan). */
  private hordeAt = 0;
  /** When the bot stepped into the dragon's breath (for the grace a fighting skill gets). */
  private breathSince?: number;
  /** Since when the bot has stood on magma or a campfire (see the hot-floor reflex). */
  private hotSince?: number;
  private hotLastAt = 0;
  /** The creeper being fought (the flee leaves it to the duel), and when duels are off after one failed. */
  private duelling?: number;
  private creeperDuelBan = 0;
  /** When the bot ran from each creeper, by entity id (see canDuelCreeper's `stalked`). */
  private readonly creeperFlees = new Map<number, number[]>();
  private enabled: boolean;
  /** Recent reflex runs, for tests and logs. */
  readonly history: Array<{ name: string; reason: string; note?: string; error?: string; ms: number }> = [];

  constructor(
    private readonly bot: Bot,
    private readonly mcData: IndexedData,
    private readonly host: ReflexHost,
    opts: ReflexOptions = {},
  ) {
    this.enabled = opts.enabled !== false;
    reflexesOf.set(bot, this);
    const base = bot.pathfinder.movements as unknown as Record<string, unknown>;
    const fm = Object.assign(Object.create(Object.getPrototypeOf(base) as object), base) as Record<string, unknown>;
    fm.canDig = false;
    fm.allow1by1towers = false;
    // Parkour as the shared movements have it: on in the Overworld, off in the Nether and the End.
    Object.defineProperty(fm, 'allowParkour', { get: () => base.allowParkour, enumerable: true, configurable: true });
    this.fleeMovements = fm;

    this.deaths = new DeathTracker(bot, {
      turn: () => host.turnNumber(),
      record: (d) => {
        host.recordDeath(d);
        host.event?.('death', { ...d });
      },
      note: (t) => host.note(t),
      log: (t) => log.fail(t),
    });
    this.fall = new FallGuard(bot, {
      interrupt: (r) => host.interruptAction(`Interrupted by reflex: ${r}`),
      // A reflex running as the bot falls (a fight that knocked it off, a junk throw at the edge)
      // would take the hand or the look from the bucket: stopped (see clutching).
      clutch: (r) => this.current?.abort.abort(r),
      note: (t) => host.note(`Reflex: ${t}`),
      log: (t) => log.reflex(t),
    });
    this.fall.setEnabled(this.enabled);
    // A ghast's fireball coming at the bot: struck back at the ghast (see FireballGuard).
    this.fireballs = new FireballGuard(bot, (t) => log.debug(t));
    this.fireballs.enabled = this.enabled;

    // A mob just killed lies about for its death animation (about a second) before it goes: mark it so
    // the senses don't count it (in the reflex tests the bot killed a creeper with its sword, then ran
    // 5 blocks from the dying body).
    bot.on('entityDead', (e: Entity) => {
      if (e !== bot.entity) (e as Entity & { dying?: number }).dying = Date.now();
    });
    // Each health loss in the debug log, with what hurt the bot as far as it could tell.
    watchHurts(bot, (t) => log.debug(t));
    // Each mob not to be hit that the bot hurt all the same (a stray arrow into a zombified piglin
    // turns every other one about on the bot): in the debug log, to tell it from the other causes.
    bot.on('entityHurt', (e: Entity, source?: Entity) => {
      if (!e || e === bot.entity || source !== bot.entity || !DONT_HIT.has(e.name ?? '') || !bot.entity?.position) return;
      log.debug(`hurt a ${e.name} ${e.position.distanceTo(bot.entity.position).toFixed(1)} blocks off, holding ${bot.heldItem?.name ?? 'nothing'}`);
    });
    bot.on('entityHurt', (e: Entity, source?: Entity) => {
      if (e === bot.entity && source && source !== bot.entity) {
        const at = Date.now();
        this.attackers.set(source.id, at);
        if (source.position.distanceTo(bot.entity.position) > 4) this.farHits.set(source.id, at);
        if (this.farHits.size > 200) this.farHits.delete(this.farHits.keys().next().value!);
        noteHitBy(bot, source);
        if (source.name) this.attackerNames.set(source.id, source.name);
        if (this.attackerNames.size > 200) this.attackerNames.delete(this.attackerNames.keys().next().value!);
      }
    });
    // An archer that keeps missing is still shooting at the bot: count every arrow or fireball
    // aimed this way (one skeleton missed a bot at 4 health for half a minute, and with no hit taken
    // nothing counted it as a threat, so the bot stood in the open). The spawn packet names the
    // shooter; mineflayer's own handler has made the entity, velocity and all, by the time this runs.
    const client = (bot as unknown as { _client?: { on: (ev: string, f: (p: { entityId: number; type: number; objectData?: number }) => void) => void } })._client;
    client?.on('spawn_entity', (packet) => {
      const name = (this.mcData.entities as Record<number, { name: string } | undefined>)[packet.type]?.name;
      if (!name || !SHOTS.has(name) || !packet.objectData) return;
      const owner = bot.entities[packet.objectData];
      const shot = bot.entities[packet.entityId];
      if (!owner || !shot || owner === bot.entity || owner.type === 'player' || !bot.entity) return;
      // A ghast shoots from as far as 64 blocks: its shot marks it as after the bot (see ghastMayTarget).
      if (owner.name === 'ghast' && aimedAt(shot.position, shot.velocity, bot.entity.position, 64)) this.ghastShots.set(owner.id, Date.now());
      if (!aimedAt(shot.position, shot.velocity, bot.entity.position)) return;
      this.pruneShooters();
      this.shooters.set(owner.id, Date.now());
    });
    // A bow drawn or a crossbow wound at the bot, in plain sight, is a shot on its way: count it as
    // one, so the shield is up before the arrow comes (see drawingAt). Test bots on their pillars
    // raised it only at the first arrow, and took that arrow (12 to 10 health) in the quarter of a
    // second the shield needs before it blocks. Looked at again each time the mob moves or turns its
    // head, not only when it starts the draw: a skeleton just come starts drawing before its head is
    // turned to the bot, and the head turn comes as a move.
    const drawCheck = (e: Entity) => {
      if (!bot.entity || e === bot.entity || !DRAWERS.has(e.name ?? '')) return;
      const keys = (this.mcData.entitiesByName as Record<string, { metadataKeys?: string[] } | undefined>)[e.name ?? '']?.metadataKeys;
      if (!drawingAt(e, bot.entity.position, keys)) return;
      const dist = e.position.distanceTo(bot.entity.position);
      if (dist > 24 || !canSee(bot, e)) return;
      const now = Date.now();
      if ((this.drawSeen.get(e.id) ?? 0) < now - 4000) log.debug(`${e.name} drawing at the bot ${dist.toFixed(1)} blocks off`);
      this.drawSeen.set(e.id, now);
      this.pruneShooters();
      this.shooters.set(e.id, now);
    };
    bot.on('entityUpdate', drawCheck);
    bot.on('entityMoved', drawCheck);
    // The agent's own code digging through the walls of a box it stands in (on its way back through
    // the portal for food, say): it is leaving, and the walls are its to open. Mending them stopped
    // the code at the first block, every time: recording 51's bot, out of food in its walls by a
    // blaze spawner, went back for food and was stopped by mend-box 30 s after 30 s.
    const codeDug = (p: Vec3, how: string) => {
      const sh = this.shelter;
      if (!sh || sh.type !== 'box' || this.current || !this.host.isActing()) return;
      if (Math.abs(p.x - sh.origin.x) > 1 || Math.abs(p.z - sh.origin.z) > 1 || p.y < sh.origin.y || p.y > sh.origin.y + 2) return;
      log.debug(`shelter: the agent's code dug ${p} out of the walls at ${sh.origin} (${how}): leaving them to it`);
      this.shelter = undefined;
    };
    const onDug = (b: { position: Vec3 } | null) => {
      if (b?.position) codeDug(b.position, 'dig done');
    };
    bot.on('diggingCompleted', onDug);
    this.keepDigListener = () => {
      const e = bot as unknown as NodeJS.EventEmitter;
      if (typeof e.listeners === 'function' && !e.listeners('diggingCompleted').includes(onDug)) bot.on('diggingCompleted', onDug);
    };
    // 'diggingCompleted' listeners do not last: mineflayer's digging plugin drops them all when the
    // bot dies, and mineflayer-pathfinder drops them all whenever it gives up a path in the middle of
    // a dig (its removeAllListeners('diggingCompleted', fn) takes no second argument, so every
    // listener goes). After that the walls were mended under the code at each try: recording 52's bot
    // was turned back from its walk to the portal for food 30 s after 30 s. So the listener is put
    // back at each spawn and each tick, and a wall cell going to air as the bot ends a dig is seen
    // here too: 'blockUpdate' comes before the dig's own listener, while targetDigBlock is still set
    // (a dig the bot times out itself clears it first, then sets lastDigTime and the block).
    bot.on('spawn', () => this.keepDigListener());
    bot.on('blockUpdate', (old: { position: Vec3; boundingBox?: string } | null, now: { position: Vec3; type?: number } | null) => {
      if (!this.shelter || !old || !now || old.boundingBox !== 'block' || now.type !== 0) return;
      const target = (bot as { targetDigBlock?: { position: Vec3 } | null }).targetDigBlock;
      const last = (bot as { lastDigTime?: number }).lastDigTime;
      const mine = target ? target.position.equals(now.position) : last !== undefined && performance.now() - last < 250;
      if (mine) codeDug(now.position, 'block gone');
    });
    bot.on('death', () => {
      this.current?.abort.abort('the bot died');
      this.shelter = undefined;
      // A new life somewhere else: what failed, hurt or shot at the bot before has nothing to do with
      // it now. A hide that had just failed kept the respawned bot from hiding for 30 s more.
      this.clearCooldowns();
      this.hpSamples = [];
      this.attackers.clear();
      this.shooters.clear();
      this.ghastShots.clear();
    });
    // The server doesn't always resend the "on fire" flag after a respawn: it would read as burning.
    bot.on('spawn', () => clearFireFlag(bot));
    this.list = this.buildList();
  }

  /** Forget every reflex's wait after a failure (each scenario of the reflex tests starts afresh). */
  clearCooldowns(): void {
    this.cooldown.clear();
    this.untouchable.clear();
    this.pillarRaisedAt = 0;
    // And the minute without creeper duels after one went off: creeper-holds-back failed after
    // creeper-shield-tunnel (in that order, on the code before this as well), running from the
    // creeper it should have walked up to.
    this.creeperDuelBan = 0;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      try {
        this.tick();
      } catch (err) {
        log.warn(`Reflex tick failed: ${(err as Error).message}`);
      }
    }, TICK_MS);
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    this.current?.abort.abort('reflexes stopped');
  }

  /** True while a reflex is running (or waiting for the action it interrupted to stop). */
  get busy(): boolean {
    return this.chain || this.current !== undefined;
  }

  /** The reflex running now, if any. */
  get busyWith(): string | undefined {
    return this.current?.reflex.name;
  }

  get sheltered(): Shelter | undefined {
    return this.shelter;
  }

  private sense(): Sense {
    const s = senseAll(this.bot, this.mcData, this.hostileNow(), { acting: this.host.isActing(), paused: this.host.isPaused() });
    s.engaged = s.engaged.filter((t) => this.worthEngaging(t, s.now));
    return s;
  }

  /**
   * Mobs a fight couldn't reach, or that couldn't reach the bot, are ignored for a while, unless they
   * start hitting us (or, for a creeper, get close enough to blow up).
   */
  private worthEngaging(t: Threat, now: number): boolean {
    // A creeper out of sight with the bot shut in all round (a block over its head in its shaft, see
    // shaft-lid): it does not go off at what it cannot see, and a run or a fight would only open the
    // way to the bot.
    if (t.name === 'creeper' && !t.visible && shutIn(this.bot)) return false;
    const out = this.untouchable.get(t.entity.id);
    if (out !== undefined) {
      if (out < now) this.untouchable.delete(t.entity.id);
      else if (t.dist > 4) return false;
    }
    const until = this.leaveAlone.get(t.entity.id);
    if (!until) return true;
    if (t.kind === 'explosive' && t.dist < 5) return true;
    if (until < now) {
      this.leaveAlone.delete(t.entity.id);
      return true;
    }
    return (this.attackers.get(t.entity.id) ?? 0) > now - 3000;
  }

  /** How long to leave a mob alone after a fight with it got nowhere: 20 s, then 60, then 120 (3 minutes apart at most). */
  private stallLeave(id: number, now: number): number {
    for (const [k, v] of this.stalls) if (now - v.at > 180_000) this.stalls.delete(k);
    const n = (this.stalls.get(id)?.n ?? 0) + 1;
    this.stalls.set(id, { n, at: now });
    return stallLeaveMs(n);
  }

  /** Who hit the bot, or shot at it, and when (the later of the two). */
  private hostileNow(): Map<number, number> {
    if (!this.shooters.size) return this.attackers;
    const all = new Map(this.attackers);
    for (const [id, at] of this.shooters) all.set(id, Math.max(at, all.get(id) ?? 0));
    return all;
  }

  private pruneShooters(): void {
    const old = Date.now() - 60_000;
    for (const [id, at] of this.shooters) if (at < old) this.shooters.delete(id);
    for (const [id, at] of this.drawSeen) if (at < old) this.drawSeen.delete(id);
  }

  /** When the dig-out check last saw a ghast or blaze in range of perch walls (see perchShooterNear). */
  private perchShooterAt = 0;
  /** When the dig-out check last saw an archer within 24 blocks (see archerNear there). */
  private archerSeenAt = 0;
  /** Wall cells mend-box stopped the agent's code over, and when (see mend-box). */
  /** When mend-box stopped the agent's code, and in which walls (their origin, "x,y,z"). */
  private mendStops: Array<{ key: string; at: number }> = [];
  /** The walls (origin) mend-box's last check found open while the code ran. */
  private mendGap?: string;
  /** Puts the code's dig listener back if a plugin took it away (see the constructor). */
  private keepDigListener: () => void = () => {};

  /** When the cover-fight check last said what held its window shut (see cover-fight). */
  private coverHeldNoted = 0;

  private threatsNow(): Threat[] {
    const now = Date.now();
    return senseThreats(this.bot, this.mcData, this.hostileNow(), now).map((t) => (t.engage && !this.worthEngaging(t, now) ? { ...t, engage: false } : t));
  }

  /** The most urgent reflex whose trigger fires, ignoring whether code is running. */
  private pick(s: Sense): { reflex: Reflex; reason: string } | undefined {
    let best: { reflex: Reflex; reason: string } | undefined;
    for (const r of this.list) {
      if ((this.cooldown.get(r.name) ?? 0) > s.now) continue;
      if (best && r.priority <= best.reflex.priority) continue;
      const reason = r.check(s);
      if (reason) best = { reflex: r, reason };
    }
    return best;
  }

  private tick(): void {
    const bot = this.bot;
    ageDeathSpot(bot);
    if (!bot.entity || bot.health <= 0) return;
    this.deaths.sample();
    if (!this.enabled) return;
    this.keepDigListener();
    this.watchGhasts(Date.now());
    // In bed the bot lies in the bed's cell with its eyes by the wall beside it: no reflex makes
    // sense there (one dug out the wall, sure it was buried), and a hit wakes it anyway.
    if (bot.isSleeping) return;
    // Out of the shelter (knocked off the pillar, the agent walked off, a death): forget it.
    const sh = this.shelter;
    if (sh && !this.chain) {
      const p = bot.entity.position;
      const out = sh.type === 'pillar' ? p.y < sh.cover.y + 0.5 || bot.blockAt(sh.cover)?.boundingBox !== 'block' : p.y >= sh.cover.y;
      if (out || p.distanceTo(sh.cover) > 6) this.shelter = undefined;
    }
    // Falling with the water bucket coming out: nothing else starts until it is poured or the bot is
    // down (see FallGuard.clutching).
    if (this.fall.clutching) return;
    const s = this.sense();
    this.crouchOnPillar(s);
    const best = this.pick(s);
    if (this.current && Math.floor(s.now / 1000) !== Math.floor((s.now - TICK_MS) / 1000)) {
      log.debug(`tick: running ${this.current.reflex.name}; best=${best?.reflex.name ?? '-'} engaged=${s.engaged.map((t) => `${t.name}@${t.dist.toFixed(1)}${threatWeight(t) === 1 ? '' : `x${threatWeight(t)}`}`).join(',')} health=${s.health}`);
    }
    if (!best) return;
    if (this.chain) {
      // The running chain picks the next reflex itself; just make room for a more urgent one.
      const cur = this.current?.reflex;
      if (this.current && cur && best.reflex !== cur && best.reflex.priority > (cur.priorityNow?.(s) ?? cur.priority)) this.current.abort.abort(`preempted by ${best.reflex.name}`);
      // Running (from blazes, say) with a wither skeleton on its heels, which a bot can't outrun:
      // turn and fight it once the fight is the better choice, rather than take its hits in the back.
      else if (this.current?.reflex.name === 'flee' && best.reflex.name === 'fight' && s.engaged.some((t) => t.name === 'wither_skeleton' && t.dist <= 3)) {
        this.current.abort.abort('turned to fight the wither skeleton');
      }
      return;
    }
    if (!best.reflex.urgent && (s.acting || !this.host.control.isFree())) return;
    void this.runChain(best, s);
  }

  /**
   * Take the control lock once and run reflexes back to back while any trigger fires, so the
   * agent can't slip a new action in between (say) a fight and the flee that preempted it.
   */
  private async runChain(first: { reflex: Reflex; reason: string }, s0: Sense): Promise<void> {
    this.chain = true;
    let release: (() => void) | undefined;
    try {
      if (this.host.isActing()) {
        // Each time mend-box stops the code, the cell it stopped it over (see mend-box's check).
        if (first.reflex.name === 'mend-box' && this.mendGap) this.mendStops.push({ key: this.mendGap, at: Date.now() });
        this.host.interruptAction(`Interrupted by reflex: ${first.reason}`);
        this.interruptedAt.push(Date.now());
        if (this.interruptedAt.length > 10) this.interruptedAt.shift();
      }
      release = await this.host.control.acquire(`reflex:${first.reflex.name}`);
      let job: { reflex: Reflex; reason: string } | undefined = first;
      let s = s0;
      let instant = 0;
      const runs = new Map<string, number>();
      for (let i = 0; job && i < 30; i++) {
        if (!this.bot.entity || this.bot.health <= 0 || !this.timer || this.fall.clutching) break;
        // A reflex that can wait (not a fight, a fall, lava or air running out) and keeps coming back
        // in one chain isn't getting anywhere: let the agent's action have a go. A bot in a pool it
        // could not climb out of was lifted to the surface 30 times in a row, 6 minutes, while the
        // action that would have dug it out waited for the lock.
        const n = (runs.get(job.reflex.name) ?? 0) + 1;
        runs.set(job.reflex.name, n);
        if (!job.reflex.urgent && n > 3) {
          log.warn(`Reflex ${job.reflex.name} ran ${n - 1} times in a row (${job.reason}); resting it for 45 s so the action can go on`);
          this.cooldown.set(job.reflex.name, Date.now() + 45_000);
          break;
        }
        const t0 = Date.now();
        await this.runOne(job.reflex, job.reason, s);
        // A reflex that keeps finishing at once has a trigger it can't act on: rest it a moment
        // instead of spinning (and holding the lock).
        instant = Date.now() - t0 < 100 ? instant + 1 : 0;
        if (instant >= 2) {
          log.warn(`Reflex ${job.reflex.name} keeps finishing at once (${job.reason}); resting it for 3 s`);
          this.cooldown.set(job.reflex.name, Date.now() + 3000);
          instant = 0;
        }
        s = this.sense();
        job = this.pick(s);
      }
    } finally {
      this.releaseShield();
      release?.();
      this.chain = false;
    }
  }

  /** Lower a shield shield-on-pillar left raised for its next run, when that run is not next. */
  private releaseShield(): void {
    this.shieldHeld?.lower();
    this.shieldHeld = undefined;
  }

  private async runOne(r: Reflex, reason: string, s: Sense): Promise<void> {
    if (r.name !== 'shield-on-pillar') this.releaseShield();
    const abort = new AbortController();
    const started = Date.now();
    this.current = { reflex: r, abort, started };
    let note: string | undefined;
    let error: string | undefined;
    try {
      log.reflex(`${r.name}: ${reason}`);
      const timer = setTimeout(() => abort.abort(`${r.name} took longer than ${r.maxMs / 1000}s`), r.maxMs);
      try {
        const c: ReflexCtx = { bot: this.bot, mcData: this.mcData, signal: abort.signal, fleeMovements: this.fleeMovements };
        note = await r.run(c, s, reason);
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      error = err instanceof ReflexAborted ? `stopped: ${err.message}` : (err as Error).message;
      // Don't hammer a reflex that keeps failing.
      if (!(err instanceof ReflexAborted)) this.cooldown.set(r.name, Date.now() + 10_000);
    } finally {
      // A shield that shield-on-pillar left up for its next run stays up through the halt (see the run).
      haltBot(this.bot, { keepShield: this.shieldHeld !== undefined });
      this.current = undefined;
      const ms = Date.now() - started;
      this.history.push({ name: r.name, reason, note, error, ms });
      if (this.history.length > 50) this.history.shift();
      if (note) {
        log.reflex(note);
        this.host.note(`Reflex: ${note}`);
      } else if (error && !error.startsWith('stopped: the bot died')) {
        log.reflex(`${r.name} failed: ${error}`);
      }
      this.host.event?.('reflex', { name: r.name, reason, note, error, ms });
    }
  }

  /**
   * In a covered hole, or on top of a pillar, with nothing hitting the bot up close: mobs can't
   * reach it, so no fighting (beyond hitting down from the pillar) or fleeing.
   */
  /** The code is walking its own covered way out, and nothing has got in to hit it since it began. */
  private codeCovered(): boolean {
    const since = coveredWalks.get(this.bot);
    return since !== undefined && !this.meleeHitWithin(3000, since);
  }

  private inShelter(): boolean {
    if (this.codeCovered()) return true;
    const sh = this.shelter;
    if (!sh) return false;
    const p = this.bot.entity.position;
    const over = Math.abs(p.x - (sh.cover.x + 0.5)) < 1 && Math.abs(p.z - (sh.cover.z + 0.5)) < 1;
    const inside = sh.type === 'pillar' ? p.y >= sh.cover.y + 0.9 : p.y < sh.cover.y;
    // Something got in (or climbed up) and is hitting: fight it after all. Only hits since the
    // shelter was up: a wither skeleton's hit while the pillar went up under it counted, and the bot
    // ran off its finished pillar from the pair at 6 health and died.
    // On a pillar, a mob that can't climb only reaches the bot at the top of a jump: running down
    // into it (two wither skeletons, at 8 health) is far worse than staying up, where the bot hits
    // back and the raise-pillar reflex puts a block more under it. A spider climbing up is another matter.
    // A box whose window (see fightFromCover) has been shut since: hits through it are behind it.
    const after = Math.max(sh.since, sh.sealedAt ?? 0);
    return over && inside && !this.meleeHitWithin(3000, after, sh.type === 'pillar' ? (n) => REACH_UP.has(n) : undefined);
  }

  /** The cells of a box shelter's walls and roof that do not seal (see seals), but its open window. */
  private boxGaps(sh: Shelter): Vec3[] {
    const f = sh.origin;
    const sides = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
    const cells = [...sides.flatMap((d) => [f.plus(d), f.plus(d).offset(0, 1, 0)]), sh.cover];
    return cells.filter((q) => !(sh.window && q.equals(sh.window)) && !seals(this.bot.blockAt(q)));
  }

  /**
   * On top of its own pillar, where nothing but a spider (if anything) has got at it. A spider that
   * climbs up is hit from up there (hit-from-pillar) rather than fought or fled from: either one takes
   * the bot down off the pillar into whatever the pillar was built against.
   */
  private holdingPillar(): boolean {
    const sh = this.shelter;
    if (sh?.type !== 'pillar') return false;
    const p = this.bot.entity.position;
    const over = Math.abs(p.x - (sh.cover.x + 0.5)) < 1 && Math.abs(p.z - (sh.cover.z + 0.5)) < 1;
    return over && p.y >= sh.cover.y + 0.9 && !this.meleeHitWithin(3000, sh.since, (n) => REACH_UP.has(n) && !CLIMBERS.has(n));
  }

  /**
   * Hit in the last 3 s by something other than what the running action's own fight is after. That
   * fight is no reason for the reflexes to stand by then, as a player turns on what is biting them.
   * Side run 16's bot, after a spider for string at night, was shot by a skeleton once and bitten
   * five times in 5 s (19 to 8.9 health) while its hunt kept on, and died 10 s later.
   */
  private hitByOther(now = Date.now()): boolean {
    const target = (this.bot as unknown as { pvp?: { target?: Entity } }).pvp?.target;
    for (const [id, at] of this.attackers) if (now - at < 3000 && id !== target?.id) return true;
    return false;
  }

  /** What hit the bot lately on its pillar, for the debug log: why it does not count as holding it. */
  private pillarHits(): string {
    const now = Date.now();
    const hits = [...this.attackers].filter(([, at]) => now - at < 3000).map(([id, at]) => `${this.bot.entities[id]?.name ?? this.attackerNames.get(id) ?? `#${id}`} ${((now - at) / 1000).toFixed(1)} s ago`);
    const p = this.bot.entity.position;
    return `holding ${this.holdingPillar()}, in shelter ${this.inShelter()}, at ${p.x.toFixed(2)} ${p.y.toFixed(2)} ${p.z.toFixed(2)}, hits: ${hits.join(', ') || 'none'}`;
  }

  /**
   * The nearest archer in sight that has shot at the bot in the last 4 s: a skeleton, or any mob
   * whose shot this was (a piglin's crossbow, a drowned's trident).
   */
  private shootingArcher(now = Date.now()): Threat | undefined {
    return this.threatsNow()
      .filter((t) => (ARCHERS.has(t.name) || SHOOTS_TOO.has(t.name)) && t.visible && t.dist < 24 && (this.shooters.get(t.entity.id) ?? 0) > now - 4000)
      .sort((a, b) => a.dist - b.dist)[0];
  }

  /**
   * What to shoot at from the pillar with a bow and arrows: a mob that shot at the bot lately (a
   * blaze, a skeleton, a piglin's crossbow), first, then wither skeletons (and the like) round it out
   * of sword reach. Nothing while anything is in sword reach, from the middle of the top or its edge:
   * the sword is quicker (hit-from-pillar). Side run 15's bot, up its pillar with a bow and 46 arrows,
   * was shot about 15 times in 20 s by piglins' crossbows 5 to 7 blocks off, ate twice, and died.
   */
  private pillarShots(now = Date.now()): Threat[] {
    const bot = this.bot;
    const items = bot.inventory.items();
    if (!items.some((i) => i.name === 'bow' || i.name === 'crossbow') || !items.some((i) => i.name === 'arrow')) return [];
    const threats = this.threatsNow();
    if (inReachBelow(bot, threats, 2.9, true).length || inReachBelow(bot, threats, 2.9, false, true).length) return [];
    const shooting = (t: Threat) => (this.shooters.get(t.entity.id) ?? 0) > now - 6000;
    // One at the pillar's foot is out of sight behind its top block until the bot leans out to it.
    const me = bot.entity.position;
    const atFoot = (t: Threat) => t.entity.position.y < me.y - 2 && Math.hypot(t.entity.position.x - me.x, t.entity.position.z - me.z) < 2;
    return threats
      .filter((t) => (t.visible || atFoot(t)) && ((HARD_HITTERS.has(t.name) && t.dist < 16) || (shooting(t) && t.dist < 24)))
      .sort((a, b) => Number(shooting(b)) - Number(shooting(a)) || a.dist - b.dist);
  }

  /** Something to shoot from the pillar that is itself shooting at the bot (see pillarShots). */
  private shootBack(now = Date.now()): boolean {
    return this.pillarShots(now).some((t) => (this.shooters.get(t.entity.id) ?? 0) > now - 6000);
  }

  /**
   * Up a pillar with mobs about, crouch, as a player does: a hit's knock-back slides a standing bot
   * most of a block, off a one-block pillar into the mobs, but not a crouching one over the edge.
   * Not while coming down or while the agent's code runs (crouching, it can't step off anything).
   */
  private crouchOnPillar(s: Sense): void {
    const bot = this.bot;
    // Off the middle of the top (leant out over the edge to hit or shoot down), crouched whatever
    // else: let go there, the next step goes over the edge.
    const mid = this.onPillar() ? standMid(bot) : undefined;
    const atEdge = Boolean(mid && Math.hypot(bot.entity.position.x - mid.x, bot.entity.position.z - mid.z) > 0.3);
    const want =
      this.onPillar() &&
      (atEdge ||
        (!s.acting &&
          (!this.current || ['hit-from-pillar', 'shoot-from-pillar', 'raise-pillar', 'eat'].includes(this.current.reflex.name)) &&
          this.threatsNow().some((t) => t.dist < 10 && t.kind !== 'ranged')));
    if (want && !bot.getControlState('sneak')) bot.setControlState('sneak', true);
    else if (!want && this.crouching && bot.getControlState('sneak')) bot.setControlState('sneak', false);
    this.crouching = want;
  }

  /** On top of its pillar (whatever is hitting it). */
  private onPillar(): boolean {
    const sh = this.shelter;
    if (sh?.type !== 'pillar') return false;
    const p = this.bot.entity.position;
    return Math.abs(p.x - (sh.cover.x + 0.5)) < 1 && Math.abs(p.z - (sh.cover.z + 0.5)) < 1 && p.y >= sh.cover.y + 0.9;
  }

  /**
   * Stepping off the top of its pillar (dig-out), not yet down: let it land before a fight or a run
   * takes over. A test bot up its pillar from a piglin pack came down at 19 health, a piglin with a
   * crossbow 6 blocks off; a step toward the edge took it out of the square over the pillar, the
   * fight took over there and stopped the walk, and the bot stood on top with no shelter for the 60 s
   * after, the fight finding no way down and the shield never raised, shot from 19 to 13.
   */
  private gettingDown(): boolean {
    const sh = this.shelter;
    if (sh?.type !== 'pillar' || !sh.leaving || this.current?.reflex.name !== 'dig-out') return false;
    const p = this.bot.entity.position;
    return Math.abs(p.x - (sh.cover.x + 0.5)) < 2.5 && Math.abs(p.z - (sh.cover.z + 0.5)) < 2.5 && p.y >= sh.origin.y + 0.5;
  }

  /**
   * Up its pillar, healed, and nothing about but what shoots at it (a piglin's crossbow, a
   * skeleton): time to come down and see to it (dig-out's "healed up"), not to stand up there behind
   * the shield for as long as the shots come. Test bots up their pillars from a piglin pack, the
   * others dead, stood a minute and more so with one crossbow piglin 6 blocks off, 18 to 20 health.
   * Not with a blaze or a ghast about (dig-out has its own rules for those).
   */
  private onlyShotAt(now = Date.now()): boolean {
    const sh = this.shelter;
    if (sh?.type !== 'pillar' || this.bot.health < 18 || now - sh.since < 30_000 || (this.cooldown.get('dig-out') ?? 0) > now) return false;
    const me = this.bot.entity.position;
    if (Object.values(this.bot.entities).some((e) => FIREBALLERS.has(e.name ?? '') && e.position.distanceTo(me) <= 64)) return false;
    return this.threatsNow().every((t) => t.dist > 8 || t.kind === 'ranged' || (this.shooters.get(t.entity.id) ?? 0) > now - 6000);
  }

  /**
   * Hit by something that isn't shooting from afar (a spider climbing the pillar, say), since
   * `after`; only by mobs `which` accepts, if given.
   */
  private meleeHitWithin(ms: number, after = 0, which?: (name: string) => boolean): boolean {
    const now = Date.now();
    for (const [id, at] of this.attackers) {
      if (now - at > ms || at < after) continue;
      // From more than 4 blocks off: a shot, not a blow. Side run 15's bot, up its hide pillar five
      // high from four piglins, read each crossbow bolt from one 5 to 7 blocks off as a piglin
      // jumping at it: the pillar was raised twice, and no reflex took the piglins for archers.
      if (this.farHits.get(id) === at) continue;
      // One that has died since: what it was when it hit (a blaze shot dead from a window read as a
      // melee hit, and the bot was let out of its walls to fight the rest).
      const name = this.bot.entities[id]?.name ?? this.attackerNames.get(id);
      if (name && which && !which(name)) continue;
      if (!name || !['skeleton', 'stray', 'bogged', 'pillager', 'blaze', 'ghast', 'witch', 'drowned'].includes(name)) return true;
    }
    return false;
  }

  /**
   * A lull in a fight: hurt (10 health or less), not full, food in the bag, and nothing to hit up
   * close: no melee mob within 6 blocks, nothing explosive within 8, no archer within 5, no blaze or
   * ghast about, and no melee hit in the last 2 s. A player eats then, between waves, rather than go
   * on to the next one with no health coming back. Recording 70's bot, at 9.6 health with its food
   * under 18 in a cave, killed a zombie, walked 12 blocks after a skeleton into two more zombies, and
   * died with three cooked beef and five cooked mutton in its bag.
   */
  private lullToEat(s: Sense): boolean {
    if (!s.engaged.length || s.health - s.withering > 10 || s.food >= 20) return false;
    if (s.inLava || s.inWater || s.onFire || !bestFood(this.bot, this.mcData)) return false;
    for (const t of s.threats) {
      if (FIREBALLERS.has(t.name) && t.dist < 24) return false;
      const room = t.kind === 'explosive' || t.kind === 'avoid' ? 8 : ARCHERS.has(t.name) ? 5 : 6;
      if (t.dist < room) return false;
    }
    return !this.meleeHitWithin(2000);
  }

  /** The last run, in the last 20 s, got nowhere: under 2 blocks in it (hit or not), or 4 health lost on the way. */
  private couldNotRun(): boolean {
    const f = this.lastFlee;
    return Boolean(f && Date.now() - f.at < 20_000 && !f.safe && (f.stuck || f.pinned));
  }

  /**
   * Where to hide when cornered at low health: a covered hole if it can be dug before any melee
   * mob gets there (otherwise they drop in after the bot), else a pillar out of their reach.
   */
  private hidePlan(horde = Date.now() - this.hordeAt < 3000, burning = false, perch = false): { type: 'hole' } | { type: 'box' } | { type: 'pillar'; plan: PillarPlan } | undefined {
    const bot = this.bot;
    const feet = feetCell(bot);
    const threats = this.threatsNow();
    // Creepers and the like: running is the only answer. Unless it has just tried to run and got
    // nowhere: then a covered hole beats standing in the open. Recording 59's bot, with no weapon,
    // dug into a cave's roof and dropped 5 blocks into it, two skeletons shooting and creepers about;
    // it ran on the spot nine times in 2 minutes, from 20 health to 4 (at 10 and under, the hole that
    // running and failing calls for was turned down here), and a creeper blew it up there.
    const explosive = threats.some((t) => (t.kind === 'explosive' || t.kind === 'avoid') && t.dist < 10);
    if (explosive && !(this.couldNotRun() && shelterPlan(bot, this.mcData, feetCell(bot)).ok)) return undefined;
    // On a perch one block wide with a ghast or blaze in sight (see perchShooter): walls, however far
    // off it is. The rules below count fireballers within 24 blocks only: a stage bot on a bridge one
    // wide with a ghast 51 blocks off had the hide called and then turned down in its run (no plan),
    // and walked on along the bridge until the next check.
    if (perch && !threats.some((t) => t.name === 'wither_skeleton' && t.dist < 8) && boxPlan(bot, this.mcData, feet).ok) return { type: 'box' };
    // Skeletons walk over once they lose sight of the bot, and drop into an open hole as zombies do.
    // Blazes and ghasts don't: they keep shooting from the air, and a hole is what breaks their line
    // of sight (one bot, boxed in among seven blazes, never dug in because one hovered 3 blocks off).
    const nearest = Math.min(Infinity, ...threats.filter((t) => !FIREBALLERS.has(t.name)).map((t) => t.dist));
    // An archer that can see the bot stands off and strafes (about 11 blocks out) rather than walk
    // up: it is only coming over once the roof is on. So one 6 blocks off doesn't stop the digging
    // (a bot at 4 health stood in the open under a skeleton 10.5 blocks away, as the hole wanted 10.6).
    const nearestWalker = Math.min(Infinity, ...threats.filter((t) => !FIREBALLERS.has(t.name) && t.kind !== 'ranged').map((t) => t.dist));
    const hole = shelterPlan(bot, this.mcData, feet);
    // Archers in sight: a pillar only lifts the bot into their view, with nowhere to go (a bot at 6
    // health built one away from a zombie with two skeletons shooting, and was shot dead on top).
    const archers = threats.filter((t) => ARCHERS.has(t.name) && t.dist < 16 && t.visible).length;
    // Blazes alone, the bot still healthy, with a bow to shoot back: walls rather than a
    // hole, as a player builds a bunker by a spawner and shoots from a window in it (cover-fight). A
    // hole only waits them out: a bot at full health dug in from three to five blazes five times in
    // two and a half minutes, came out to them again each time, and killed none.
    const shooter = bot.inventory.items().some((i) => i.name === 'bow' || i.name === 'crossbow') && bot.inventory.items().some((i) => i.name === 'arrow');
    // (Not ghasts: their fireballs blow walls apart.)
    const onlyBlazes = threats.every((t) => t.name === 'blaze' || t.dist > 16 || t.kind === 'avoid');
    if (shooter && onlyBlazes && bot.health >= 14 && !burning && threats.some((t) => t.name === 'blaze') && boxPlan(bot, this.mcData, feet).ok) return { type: 'box' };
    if (hole.ok) {
      const safe = holeSafeDistance(bot, hole.cells);
      if (nearestWalker >= safe && nearest >= Math.min(safe, 6)) return { type: 'hole' };
      // Shot at as well: dig in all the same unless a walker is right on it. One that follows the
      // bot in is a fight in a hole, which beats arrows on a pillar. Not a horde, though: they would
      // follow it in one after another.
      if (archers && nearestWalker >= 2.5 && !horde) return { type: 'hole' };
    }
    // A wither skeleton close by: walls take seconds to put up, and it hits through the gaps meanwhile
    // (a bot at full health walling in from four blazes was killed by one before the roof was on).
    // Fight it first, or build up out of its reach (three jumps, quicker than walls).
    const witherNear = threats.some((t) => t.name === 'wither_skeleton' && t.dist < 8);
    // Shot at from the air where no hole can be dug (a fortress bridge): wall in where it stands, if
    // nothing that hits up close can get there before the walls are up.
    const nearestMelee = Math.min(Infinity, ...threats.filter((t) => t.kind === 'melee' && !FIREBALLERS.has(t.name)).map((t) => t.dist));
    // Not under four or more at once, though: ten blocks take ten seconds, and a bot at 13 health
    // with four blazes shooting had four of them up when it died. Running is quicker then.
    // Unless it just tried to run and could not move a block: then walls are the only cover left (a
    // bot in a pocket by a spawner, seven blazes round it, ran on the spot until it burned).
    const fireballers = threats.filter((t) => FIREBALLERS.has(t.name) && t.dist < 24).length;
    const pinned = Boolean(this.lastFlee?.pinned && Date.now() - this.lastFlee.at < 20_000);
    // Alight and burning down with the blazes out past 24 blocks (where a bow shoots them from), and
    // no hole to dig: walls all the same. A bot shooting blazes at 25 blocks stood eating, alight,
    // from 9 health to dead in 13 s, the hide turned down for want of a blaze within 24.
    if (!witherNear && (fireballers > 0 || burning) && (fireballers < 4 || pinned) && nearest > 2 && nearestMelee > 8 && boxPlan(bot, this.mcData, feet).ok) return { type: 'box' };
    // A pillar is for getting out of melee reach; against arrows alone it only makes a better target.
    // Against a horde that it could not outrun, though, a spider that climbs up and an archer that
    // shoots are two against the bot up there, where on the ground there are all of them: a bot ran
    // from five mobs at night, was caught by ten (eight zombies, a spider, a skeleton), and fought
    // them from 14 health to dead in 7 s with 145 cobblestone on it, the pillar turned down for the
    // spider and the skeleton.
    const melee = threats.filter((t) => t.kind === 'melee' && t.dist < 10);
    if (!melee.length || (melee.some((t) => CLIMBERS.has(t.name)) && !horde)) return undefined;
    // Spiders alone: they climb straight up after it. Recording 37's bot, five cave spiders on it,
    // spent two seconds failing to put a block down among them, and was at 6 health when it fought.
    if (melee.every((t) => CLIMBERS.has(t.name))) return undefined;
    // Nor with blazes or ghasts about: up there it is in plain view of their fireballs (a bot built
    // one from a wither skeleton with blazes round a spawner and was fireballed from 13 health to 0).
    // Two or more wither skeletons are worse than a blaze or two, though: they can't be outrun, and
    // on the ground they come at it from all sides. Recording 49's bot, a blaze in the air near by,
    // had the pillar turned down for it, ran, was caught, and three skeletons took it from 13 health
    // to dead in 4 s. Up there it is out of their reach and the shield takes the fireballs.
    // One wither skeleton with one blaze as well: up all the same, walls on top for the blaze (see
    // pillarBlaze). On the ground the blaze kept the sword off the skeleton: recording 89's bot ran
    // from the pair on a fortress bridge and was dead 5 s later, and in the scenario made of it
    // (`wither-blaze-bridge`) the old code, with no plan here, died in 1 run of 3: it fought on to 5
    // health, ran, and burned to death running.
    const skelsNear = threats.filter((t) => t.name === 'wither_skeleton' && t.dist < 8).length;
    const skelCrowd = skelsNear >= 2;
    const skelBlaze = skelsNear === 1 && fireballers === 1 && threats.some((t) => t.name === 'blaze' && t.dist < 24);
    const ghast = threats.some((t) => t.name === 'ghast' && t.dist < 48);
    if ((archers && !horde) || (fireballers && !(((skelCrowd && fireballers <= 2) || skelBlaze) && !ghast))) return undefined;
    const pillar = pillarPlan(bot, this.mcData, feet, melee.map((t) => t.entity));
    if (pillar.ok) return { type: 'pillar', plan: pillar.plan };
    // Endermen alone, and no hole or pillar here (a huge fungus's cap, air under it and caps over
    // it): walls and a roof. One hits only what it can see, and cannot take netherrack or stone out of
    // a wall. A pearl hunter on such a cap fought one in the open from 20 health to 7, then ran and died.
    if (threats.every((t) => t.name === 'enderman') && boxPlan(bot, this.mcData, feet).ok) return { type: 'box' };
    return undefined;
  }

  /**
   * A ghast within 64 blocks that could have the bot for its target on coming out (level with it, or
   * after it: see ghastMayTarget), or a blaze within 32, in sight or not. A ghast far above or below
   * the walls has lost the bot (out of its sight) and cannot take it again from there.
   */
  private perchShooterNear(): boolean {
    const me = this.bot.entity.position;
    return Object.values(this.bot.entities).some(
      (e) =>
        (e.name === 'ghast' && e.position.distanceTo(me) <= 64 && (Math.abs(e.position.y - me.y) <= GHAST_LEVEL_DY || this.ghastMayTarget(e))) ||
        (e.name === 'blaze' && e.position.distanceTo(me) <= 32),
    );
  }

  /** Ghasts in range, whether each was seen level with the bot (see GHAST_LEVEL_DY) and when last seen. */
  private readonly ghastWatch = new Map<number, { level: boolean; seenAt: number }>();
  /** When the perch rule last noted a ghast in sight that is not after the bot (for the log). */
  private ghastPassNoted = 0;

  /**
   * Keep up, each tick, which ghasts could have taken the bot for their target: one seen in its sight
   * within GHAST_LEVEL_DY of its height (and GHAST_FOLLOW blocks) could, and keeps it while in sight,
   * until GHAST_FORGET_MS out of it. One seen charging at the bot counts as shooting at it.
   */
  private watchGhasts(now: number): void {
    const bot = this.bot;
    const me = bot.entity.position;
    const here = new Set<number>();
    for (const e of Object.values(bot.entities)) {
      if (e.name !== 'ghast' || e.position.distanceTo(me) > GHAST_FOLLOW) continue;
      here.add(e.id);
      const w = this.ghastWatch.get(e.id) ?? { level: false, seenAt: 0 };
      if (canSee(bot, e)) {
        w.seenAt = now;
        if (Math.abs(e.position.y - me.y) <= GHAST_LEVEL_DY) w.level = true;
        if (ghastCharging(bot, e)) this.ghastShots.set(e.id, now);
      } else if (now - w.seenAt > GHAST_FORGET_MS) w.level = false;
      this.ghastWatch.set(e.id, w);
    }
    for (const id of [...this.ghastWatch.keys()]) if (!here.has(id)) this.ghastWatch.delete(id);
    for (const [id, at] of [...this.ghastShots]) if (!here.has(id) && now - at > GHAST_SHOT_MS) this.ghastShots.delete(id);
  }

  /** Whether this ghast was last seen level with the bot and in its sight since (see watchGhasts). */
  ghastSeenLevel(id: number): boolean {
    return this.ghastWatch.get(id)?.level ?? false;
  }

  /**
   * Could this ghast have the bot for its target (see GHAST_LEVEL_DY)? Seen level with it, and in its
   * sight since; or charging at it or shooting its way lately. Recording 89's bot, on its own bridge
   * one block wide by a fortress, was walled in 13 times in 14 minutes for ghasts 17 to 64 blocks off,
   * dug out by the agent's code after each 30 s wait, and not one fireball came its way: a ghast well
   * above or below a player never takes it for a target.
   */
  private ghastMayTarget(e: Entity, now = Date.now()): boolean {
    if (this.ghastWatch.get(e.id)?.level) return true;
    return now - Math.max(this.shooters.get(e.id) ?? 0, this.ghastShots.get(e.id) ?? 0) < GHAST_SHOT_MS || ghastCharging(this.bot, e);
  }

  /**
   * A hostile mob in the shelter with the bot: in the cells of a box's walls or the bot's own, or in
   * a hole's shaft, where nothing keeps it out and the walls keep the bot in with it.
   */
  private mobInShelter(): Threat | undefined {
    const sh = this.shelter;
    if (!sh || sh.type === 'pillar' || !this.bot.entity) return undefined;
    const p = this.bot.entity.position;
    const o = sh.origin;
    if (Math.abs(p.x - (o.x + 0.5)) > 1 || Math.abs(p.z - (o.z + 0.5)) > 1) return undefined;
    // A box: the bot's own cell and the four wall cells (an open one is a way in), not the corners
    // beside them, which are outside the walls. A skeleton standing in a corner at 1.6 blocks was
    // "in the shelter": hit, knocked back a step, back again, and a bot at 6 health had its every
    // try to eat stopped, once a second for a minute. A hole: its own cell.
    const span = sh.type === 'box' ? 1.6 : 0.9;
    const side = sh.type === 'box' ? 0.7 : 0.9;
    return this.threatsNow()
      .filter((t) => t.kind !== 'avoid' && t.dist <= 2.6)
      .filter((t) => {
        const e = t.entity.position;
        const dx = Math.abs(e.x - (o.x + 0.5));
        const dz = Math.abs(e.z - (o.z + 0.5));
        return ((dx <= span && dz <= side) || (dz <= span && dx <= side)) && e.y >= p.y - 1 && e.y <= p.y + 1.8;
      })
      .sort((a, b) => a.dist - b.dist)[0];
  }

  /** When a blaze was last within 24 blocks of camp walls (see campHolds). */
  private campBlazeAt = 0;
  /** When the cover-strike check last said what kept its windows shut (a debug line, at most every 30 s). */
  private strikeHeldSaid = 0;

  /** A covered hole the agent's code dug, kept as the reflexes' own (see adoptHole). */
  adoptHole(origin: Vec3, cover: Vec3): Shelter {
    const sh: Shelter = { type: 'hole', origin: origin.clone(), cover: cover.clone(), kind: 'emergency', since: Date.now() };
    this.shelter = sh;
    return sh;
  }

  /** Walls put up where the bot stands, for the agent's code (see campWalls). */
  async campIn(signal: AbortSignal): Promise<{ ok: boolean; note: string }> {
    const sh = this.shelter;
    if (sh && this.inShelter()) {
      if (sh.type !== 'box') return { ok: false, note: `already in a ${sh.type}` };
      sh.camp = true;
      sh.kind = 'emergency';
      this.campBlazeAt = Date.now();
      return { ok: true, note: `kept the walls at ${sh.origin.x}, ${sh.origin.y}, ${sh.origin.z} up as a camp` };
    }
    const r = await boxIn({ bot: this.bot, mcData: this.mcData, signal, fleeMovements: this.fleeMovements }, 'emergency');
    if (!r.shelter) return { ok: false, note: r.note };
    r.shelter.camp = true;
    this.shelter = r.shelter;
    this.campBlazeAt = Date.now();
    return { ok: true, note: r.note };
  }

  /**
   * Camp walls (see campWalls) still worth keeping up: under CAMP_MS old, and a blaze within 24 blocks
   * now or in the last minute (one spawns 10 to 40 s after the last while the bot is near).
   */
  private campHolds(now: number): boolean {
    const sh = this.shelter;
    if (!sh?.camp || now - sh.since > CAMP_MS) return false;
    // Nothing to eat in the Nether and hungry: health won't come back in there (see waitForCalm).
    if (this.bot.food < 18 && !bestFood(this.bot, this.mcData) && !mildBadFood(this.bot, this.mcData)) return false;
    // Nor with less food left than the way back to the portal takes: the planner sends the bot home
    // while it has that (see "back for food"), as a player leaves a spawner with food for the walk.
    // Recording 88's bot, 600 blocks from its portal, fought from its camp walls for 3 minutes and
    // ate the last of its food there; sent back at 12 health with nothing to eat, it died on the way.
    if (this.host.shortOfFoodForTheWay?.()) return false;
    const me = this.bot.entity.position;
    if (Object.values(this.bot.entities).some((e) => e.name === 'blaze' && e.position.distanceTo(me) < 24)) this.campBlazeAt = now;
    return now - this.campBlazeAt < 60_000;
  }

  /**
   * Four or more blazes within 20 blocks: a crowd, as `killBlazes` counts one; or four of blazes,
   * wither skeletons and, in the Nether, the other mobs after the bot together (see netherCrowd).
   */
  private blazeCrowd(): boolean {
    return netherCrowd(this.bot) >= 4;
  }

  /**
   * A blaze (32 blocks) or ghast (64) in sight of a bot standing on a perch one block wide over a drop
   * of 5 or more: two sides or more where nothing at foot level stops a knock and nothing within 4
   * blocks below catches it. A fortress bridge's fences and walls count as stopping it. With blazes
   * only in sight, not over a fall onto firm ground it lands from (see safePerchFall).
   */
  private perchShooter(): { name: string; dist: number; drop: number } | undefined {
    const bot = this.bot;
    if (!perchDrop(bot)) return undefined;
    const me = bot.entity.position;
    // Ghasts only if they could be after the bot (see ghastMayTarget): one well above or below it
    // never shoots at it.
    const near = Object.values(bot.entities)
      .filter((e) => (e.name === 'ghast' && e.position.distanceTo(me) <= 64 && this.ghastMayTarget(e)) || (e.name === 'blaze' && e.position.distanceTo(me) <= 32))
      .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me));
    const shooter = near.find((e) => canSee(bot, e));
    if (!shooter) {
      const now = Date.now();
      if (now - this.ghastPassNoted > 15_000) {
        const pass = Object.values(bot.entities).find((e) => e.name === 'ghast' && e.position.distanceTo(me) <= 64 && canSee(bot, e));
        if (pass) {
          this.ghastPassNoted = now;
          const dy = Math.round(pass.position.y - me.y);
          log.debug(`perch: a ghast ${Math.round(pass.position.distanceTo(me))} blocks off in sight, ${Math.abs(dy)} ${dy > 0 ? 'above' : 'below'}, not after the bot (no walls)`);
        }
      }
      return undefined;
    }
    // Blazes only: not for a fall onto firm ground it lands from (see safePerchFall).
    const ghast = shooter.name === 'ghast' || near.some((e) => e.name === 'ghast' && canSee(bot, e));
    const drop = ghast ? perchDrop(bot) : perchDrop(bot, safePerchFall(bot.health));
    return drop ? { name: shooter.name!, dist: Math.round(shooter.position.distanceTo(me)), drop } : undefined;
  }

  /**
   * On top of its hide pillar with a blaze in sight within 24 blocks, and blocks for walls and a
   * roof round the top: how far off the blaze is. Up there no fire can be stepped out of, and the
   * fight with what is below goes on in its sight. Recording 81's bot built up 5 blocks from four
   * wither skeletons in a fortress at 16 health, a blaze 15 blocks off; it was alight from its first
   * second on top, hit three of them dead from there, ate twice, and burned to death in 27 s.
   * Out to 32 blocks with angry zombified piglins about (see pigsAbout): the other way off a blaze in
   * sight is down (dig-out), into them.
   */
  private pillarBlaze(s: Sense): number | undefined {
    const bot = this.bot;
    if (this.shelter?.type !== 'pillar' || !this.holdingPillar() || !s.onGround || s.inWater || s.inLava) return undefined;
    const me = bot.entity.position;
    const range = this.pigsAbout() ? 32 : 24;
    const blaze = Object.values(bot.entities)
      .filter((e) => e.name === 'blaze' && e.position.distanceTo(me) <= range)
      .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me))
      .find((e) => canSee(bot, e));
    if (!blaze || !boxPlan(bot, this.mcData, feetCell(bot)).ok) return undefined;
    return Math.round(blaze.position.distanceTo(me));
  }

  /**
   * Zombified piglins after the bot within 16 blocks: a pack that comes at it as one, from wherever
   * they are, at the pillar's foot or not: one there that last hit the bot over 8 s ago no longer
   * counts as a mob that hits (see senseThreats). Side run 13's bot, up its hide pillar from them by a
   * fortress, was taken down off it twice for a blaze 24 and 26 blocks off that could see it
   * (dig-out), the first time with one at its foot that had hit it 16 s before; down, they were on it
   * at once, and the second time it ran from them, was set alight by the blaze, and died 18 s later.
   */
  /**
   * On top of its hide pillar, holding it, with an archer shooting at it (see shootingArcher), no
   * shield in the off hand or the bag to raise (shield-on-pillar) and no bow and arrows to shoot back
   * (shoot-from-pillar), and blocks for walls and a roof round the top: the archer. A pillar one block
   * wide is out of reach of what walks, not of arrows: with nothing to meet them the bot stood up there
   * and took every one, no reflex running, a skeleton 5 to 9 blocks off taking it from 12 health to
   * dead in 20 s (scenario pillar-archer-no-shield; the runs it lived through left it at 1 to 7.5).
   * Not once healed (onlyShotAt: down to see to it) or on its way down.
   */
  private pillarArcher(s: Sense): Threat | undefined {
    const bot = this.bot;
    if (this.shelter?.type !== 'pillar' || !this.holdingPillar() || !s.onGround || s.inWater || s.inLava) return undefined;
    if (bot.inventory.slots[45]?.name === 'shield' || bot.inventory.items().some((i) => i.name === 'shield')) return undefined;
    if (this.onlyShotAt(s.now) || this.gettingDown() || this.shootBack(s.now)) return undefined;
    const a = this.shootingArcher(s.now);
    if (!a || !boxPlan(bot, this.mcData, feetCell(bot)).ok) return undefined;
    return a;
  }

  private pigsAbout(): boolean {
    return /nether/.test(String(this.bot.game?.dimension ?? '')) && angryPiglins(this.bot, 16).length > 0;
  }

  /**
   * Resolves once no reflex is running and nothing is threatening the bot (or it is in a shelter),
   * or after maxMs. The agent calls this before each turn so it doesn't spend a model call on an
   * observation that the next reflex would make moot.
   */
  async waitForCalm(maxMs: number): Promise<boolean> {
    const start = Date.now();
    let end = start + maxMs;
    let quiet = 0;
    let hideEnd = 0;
    while (Date.now() < Math.max(end, hideEnd)) {
      if (!this.enabled || !this.timer) return true;
      // Hiding at low health: wait for the reflexes to come back out (up to two minutes, five while
      // health is under 14: a bot planned anyway at 6 health after two minutes walled in by a blaze
      // spawner, and its next code walked it out into 16 blazes).
      const hiding = this.shelter?.kind === 'emergency';
      // But in the Nether with nothing to eat and food under 18, health won't come back there and no
      // day comes: 30 s for the fire to go out, then on to plan (back through the portal for food).
      // Recording 51's bot ate its last chicken in its walls by a blaze spawner and stood there 5
      // minutes at 11 health and 17 food.
      // Nor with less food left than the way back to the portal takes (see campHolds): sat out in
      // there, the rest goes too. Recording 88's bot, 600 blocks from its portal with the 48 points
      // the way takes, camped by a spawner and ate it all in its walls in 4 minutes, fighting from them.
      const nether = /nether/.test(String(this.bot.game?.dimension ?? ''));
      const noHeal = nether && this.bot.food < 18 && !bestFood(this.bot, this.mcData) && !mildBadFood(this.bot, this.mcData);
      const starving = nether && (noHeal || Boolean(this.host.shortOfFoodForTheWay?.()));
      // Walled or dug in from a crowd of blazes and healed to 16: 20 s, then the agent's code can
      // tunnel off through the rock (slipAway) before the reflexes open the shelter on them.
      const offAway = (this.shelter?.type === 'box' || this.shelter?.type === 'hole') && this.bot.health >= 16 && this.blazeCrowd();
      // Walls on a one-wide perch (see hidePerch) at 16 health or more: 20 s too, once no window
      // fight from them is going on. They are held while a ghast is within 64 blocks or a blaze
      // within 32, seen or not (see dig-out), and what comes next is the agent's code going on from
      // them either way. Recording 75's bot, at full health on its own stair up to a fortress, a
      // blaze hidden 25 blocks off and a ghast 45 off, waited 100 s and then 92 s in them after its
      // window fight had found nothing in view; each time its next turn went on at once.
      const perchOn = Boolean(this.shelter?.perch) && this.bot.health >= 16;
      hideEnd = hiding ? this.shelter!.since + (starving ? 30_000 : (offAway && !this.shelter!.camp) || perchOn ? 20_000 : this.bot.health < 14 ? 300_000 : 120_000) : 0;
      // A window fight running from them: let it finish (the two minutes at most).
      if (hiding && perchOn && !starving && this.chain) hideEnd = Math.max(hideEnd, Math.min(this.shelter!.since + 120_000, Date.now() + 1000));
      // Camp walls by a spawner (see campWalls): held while blazes come, the reflexes striking them.
      if (hiding && !starving && this.campHolds(Date.now())) hideEnd = Math.max(hideEnd, Date.now() + 1000);
      const s = this.sense();
      // Low on health, or after the last few actions were all cut short, a mob still prowling in
      // sight comes straight back once code starts, and the reflex that follows wastes the model
      // call: wait until none is near, for up to two minutes (one when healthy).
      // Not when health cannot come back (the Nether, nothing to eat, food under 18): waiting gives
      // the mob time to come, and the next code is the way out (back through the portal for food,
      // tunnelling through the rock at low health). Recording 88's bot, at 3.7 health with nothing
      // to eat 143 blocks from its portal, its last walk turned into the rock by two mobs about,
      // stood 64 s in its own tunnel before its next turn, until a piglin came and killed it.
      const weak = s.health <= 6 && !this.inShelter() && !noHeal;
      const harried = this.interruptedAt.filter((t) => s.now - t < 90_000).length >= 3 && !this.inShelter() && !noHeal;
      if (weak || harried) end = Math.max(end, start + (weak ? 120_000 : 60_000));
      const prowling = (weak || harried) && this.threatsNow().some((t) => t.dist < 16 && (t.visible || t.dist < 8) && this.worthEngaging(t, s.now));
      // Nor while falling: in recording 42 the fall reflex cut a dig short 24 blocks up, the next turn
      // began at once, and its code dug and walked in mid-air.
      const calm = !this.chain && !hiding && !this.fall.airborne && (this.inShelter() || (s.engaged.length === 0 && !prowling));
      quiet = calm ? quiet + 1 : 0;
      if (quiet >= (weak || harried ? 12 : 4)) return true;
      await new Promise((r) => setTimeout(r, TICK_MS));
    }
    return false;
  }

  /** Fight or flee? undefined when nothing needs doing. */
  /**
   * The code is on its way to camp walls by a spawner, or putting them up, healthy enough: the walls
   * are the answer to what is about, a wither skeleton by the spot as much as the blazes. A stage bot
   * at its spot beside the spawner, about to wall in at 19 health, was turned to run by a wither
   * skeleton that came within 6 blocks, and flipped between running and fighting among 16 blazes.
   */
  private campWalking(s: Sense): boolean {
    const since = campWalks.get(this.bot);
    return since !== undefined && s.now - since <= 25_000 && s.health - s.withering >= 10;
  }

  /** Blazes judged out of reach (see blazeOutOfReach), and when: judged again after a second. */
  private readonly reachJudged = new Map<number, { at: number; out: boolean }>();

  /**
   * A blaze the bot can neither shoot (no bow and arrows, no snowballs) nor hit from a safe spot
   * near under it: the spot standNear finds, if any, leaves it past sword reach (3.5 blocks from
   * the eyes to its middle).
   */
  private blazeOutOfReach(t: Threat, now: number): boolean {
    if (!this.bot.entity || !t.entity.position) return false;
    const items = this.bot.inventory.items();
    if ((items.some((i) => i.name === 'bow' || i.name === 'crossbow') && items.some((i) => /arrow$/.test(i.name))) || items.some((i) => i.name === 'snowball')) return false;
    const seen = this.reachJudged.get(t.entity.id);
    if (seen && now - seen.at < 1000) return seen.out;
    for (const [id, v] of this.reachJudged) if (now - v.at > 10_000) this.reachJudged.delete(id);
    const spot = standNear(this.bot, t.entity);
    const aim = t.entity.position.offset(0, (t.entity.height ?? 1.8) / 2, 0);
    const out = !spot || spot.offset(0.5, 1.62, 0.5).distanceTo(aim) > 3.5;
    this.reachJudged.set(t.entity.id, { at: now, out });
    return out;
  }

  private combatChoice(s: Sense): { action: 'fight' | 'flee'; why: string; target: Threat; load?: number } | undefined {
    const engaged = s.engaged;
    if (!engaged.length) return undefined;
    if (this.campWalking(s)) return undefined;
    const nearest = engaged[0]!;
    const scary = engaged.find((t) => t.kind === 'explosive' || t.kind === 'avoid');
    const armed = this.bot.inventory.items().some((i) => /_(sword|axe)$/.test(i.name));
    // Bare fists do 1 damage: one zombie is an even fight, two are not. With a shield (it takes
    // fireballs and arrows) and health to spare, two blazes are a fight a player takes at a spawner:
    // running from them in the open only gives them more shots.
    const shielded = this.bot.inventory.items().some((i) => i.name === 'shield') || this.bot.inventory.slots[45]?.name === 'shield';
    const maxFoes = armed ? (shielded && s.health >= 14 ? 4 : 3) : 1;
    const cornered = s.now - this.corneredAt < 10_000 && nearest.dist <= 3;
    // A run from walkers alone found no way out on foot just now (see flee): fight them, with the
    // low-health run and the crowd's run left out, while only walkers are on it.
    const boxedIn = armed && s.now - this.noWayAt < 15_000 && nearest.dist <= 8 && engaged.every((t) => crowdWalker(t));
    // A lone creeper with the gear for it: fight it (and keep at it while the duel runs, hissing or not).
    if (scary?.name === 'creeper' && s.now > this.creeperDuelBan) {
      const ongoing = this.current?.reflex.name === 'fight' && this.duelling === scary.entity.id;
      // One that keeps coming back after the bot ran from it three times in three minutes is fought
      // without the armour, at full health: recording 41's bot, in no armour with a stone sword, ran
      // from creepers 36 times in 4 minutes 22 s one morning and got nothing done.
      const stalked = (this.creeperFlees.get(scary.entity.id) ?? []).filter((t) => s.now - t < 180_000).length >= 3;
      if (canDuelCreeper(this.bot, scary, engaged, s.health, ongoing, stalked)) {
        return { action: 'fight', why: `creeper ${Math.round(scary.dist)} blocks away${stalked && !ongoing ? ', back after three runs from it' : ''}`, target: scary };
      }
    }
    // Nowhere to go but past it, with a sword: stand and knock it back (the duel), ban or not.
    if (scary?.name === 'creeper') {
      const ongoing = this.current?.reflex.name === 'fight' && this.duelling === scary.entity.id && this.shutInDuel === scary.entity.id;
      if (ongoing || shutInWithCreeper(this.bot, scary, engaged)) {
        this.shutInDuel = scary.entity.id;
        return { action: 'fight', why: `creeper ${Math.round(scary.dist)} blocks away and no way back from it`, target: scary };
      }
    }
    // A zombie or the like that keeps up with the bot as it runs from a creeper, hitting it all the
    // way, with the creeper not yet close enough to go off: turn and kill it, as a player does,
    // rather than run on. Recording 48 ran from a creeper 4 to 6 blocks off for 11 s with a zombie 2
    // blocks behind it, from 20 health to dead, and never swung. Closer than 3, the creeper first.
    if (scary?.kind === 'explosive' && armed && cornered && nearest !== scary && nearest.kind === 'melee' && scary.dist > 3) {
      return { action: 'fight', why: `${nearest.name} keeps up while running from the ${scary.name}`, target: nearest };
    }
    if (scary && !(cornered && scary.kind !== 'explosive')) return { action: 'flee', why: `${scary.name} nearby`, target: scary };
    // A big neutral mob that turned on the bot: fists (or anything against an iron golem) lose.
    const brute = engaged.find((t) => OUTRUN.has(t.name) && (!armed || t.name === 'iron_golem'));
    if (brute && !cornered) return { action: 'flee', why: `${brute.name} attacking`, target: brute };
    // In a nook two high from endermen, out of their reach: stay in it (out in the open is where they
    // kill; one fled out of its nook at 2 health and died). One that got in beside the bot (through
    // a roof block it took) is in sword reach: fight it there, as running is no use.
    if (engaged.every((t) => t.name === 'enderman') && inNook(this.bot)) {
      if (safeInNook(this.bot)) return undefined;
      return { action: 'fight', why: `${nearest.name} got into the nook`, target: nearest };
    }
    // Tridents thrown from the water (see tridentThrower): a sword answers them only at a swim, out
    // among more of them, by night. Back from the water out of their throw (10 blocks), as a player
    // walks inland. The pearls bench's night bot, on ice by the water at 16 health, stood 4 s while
    // tridents took it to 8, then ate, ran and fought by turns among 6 drowned until it died. Only
    // when the nearest is that one: one that came up onto the land is in reach, and fought there.
    // Seen is enough, not only one that hit the bot: they miss more than they hit, and a bot that
    // waited for a hit went back to the shore after each miss to swing at one 4 blocks out in the
    // water, and was hit from 20 to 7 in 35 s.
    // In the water by the bank (knocked in, say): the flee climbs out onto it (see bankToClimb),
    // where a fight would swim out after them.
    const thrower =
      tridentThrower(nearest.entity) &&
      (nearest.attackedUs || nearest.visible) &&
      nearest.dist > 3.5 &&
      isWaterBlock(this.bot.blockAt(nearest.entity.position.floored())) &&
      (!s.inWater || bankToClimb(this.bot, engaged.map((t) => t.entity)))
        ? nearest
        : undefined;
    if (thrower && !cornered) return { action: 'flee', why: `${thrower.name} throwing tridents from the water`, target: thrower };
    if (cornered) return { action: 'fight', why: `cornered by ${nearest.name}`, target: nearest };
    if (boxedIn) return { action: 'fight', why: `${nearest.name} ${Math.round(nearest.dist)} blocks away, no way out on foot`, target: nearest };
    // An angry enderman at its side at low health is the hide's (up out of its reach; running is no
    // use), and the hide waits for the ground. Knocked off its feet by the hit, a flee started in that
    // moment, the hide took over a second later, and a second hit came in between (8 health to 0.35 in
    // a test, where the runs with the hide first ended at 4).
    if (!s.onGround && s.health <= 8 && engaged.every((t) => t.name === 'enderman') && engaged.some((t) => t.dist <= 4 && angry(this.bot, t.entity))) return undefined;
    // Alight in the Nether, with no water to put it out, the fire takes about a health a second
    // for several seconds more (and a blaze's next fireball lights it again): count it like withering.
    const burn = s.onFire && !s.inWater && /nether/.test(String(this.bot.game?.dimension ?? '')) ? 4 : 0;
    // A wither skeleton keeps up with a running bot and every hit withers it again: running took one
    // bot from 12 health to 3 over 42 blocks. With a sword, turn and kill it (three or four hits) while
    // health holds, as a player does, unless more than one other mob is on the bot.
    // Two at once is another matter: they come at it from two sides, so the shield takes only one,
    // and a bot at 11 health went down to 3 in five seconds fighting a pair. Below 14 health it gets
    // out of their reach instead (the hide reflex builds up where it can; else it runs).
    // The 14 is for iron all over (a hit of 2.5 on Easy); with less armour each hit takes more, and
    // the health it takes to see the pair off is higher (see pairHealth).
    const skels = engaged.filter((t) => t.name === 'wither_skeleton' && t.dist <= 6);
    const witherSkel = skels[0];
    if (witherSkel && armed && s.health > 6 && engaged.length <= 2 && (skels.length < 2 || pairHealth(this.bot, s.health - s.withering - burn) >= 14)) {
      return { action: 'fight', why: `wither_skeleton ${Math.round(witherSkel.dist)} blocks away`, target: witherSkel };
    }
    if (skels.length >= 2) return { action: 'flee', why: `${skels.length} wither skeletons`, target: witherSkel! };
    if (s.health - s.withering - burn <= HEALTH_FLEE) {
      const why = s.withering > 0 ? `low health (${Math.round(s.health)}/20, withering)` : burn ? `low health (${Math.round(s.health)}/20, burning)` : `low health (${Math.round(s.health)}/20)`;
      return { action: 'flee', why, target: nearest };
    }
    // Archers back off and strafe; chasing one with bare fists just trades health for nothing.
    if (!armed && engaged.every((t) => t.kind === 'ranged')) return { action: 'flee', why: `${nearest.name} shooting and no weapon`, target: nearest };
    // One or two blazes and nothing else, one at arm's length: the hide leaves them to the fight then
    // (walls would shut the close one in with the bot), so kill the close one, four hits of a sword, as
    // a player does. Counting them as a crowd sent a bot at 13 health running from two, one 0.3
    // blocks off: it ran onto a fungus canopy, and a fireball knocked it off, 19 blocks down.
    // Kept up to 5 blocks once the fight with it has begun: a blaze bobs 2.5 to 4 blocks off between
    // swings, and a bot at a spawner swapped between the fight and running from that one four times
    // in 2 s, getting neither done.
    const fireballers = engaged.filter((t) => FIREBALLERS.has(t.name));
    const onIt = (t: Threat) => this.current?.reflex.name === 'fight' && this.duelling === t.entity.id;
    const closeBlaze = fireballers.find((t) => t.name === 'blaze' && t.dist <= (onIt(t) ? 5 : 3.5));
    if (armed && closeBlaze && fireballers.length === engaged.length && fireballers.length <= 2) {
      return { action: 'fight', why: `blaze ${closeBlaze.dist.toFixed(1)} blocks away`, target: closeBlaze };
    }
    // Blazes past sword reach with no bow and arrows or snowballs, and no safe spot near under them
    // to hit them from (over a lava sea, the bot on its bridge): the fight only stands still to be
    // shot, and breaks off after 3.5 s ("out of reach with nothing to shoot it with"), and a run
    // goes back along the bridge, each having cut the code short. Let the code go on, as a player
    // walks on (a moving target is hard to hit, and the bridge's rails take fireballs); the hide
    // walls in from three of them, two under 14 health or one at 12 or less, and the flee above
    // takes low health. A check bot crossing a lava sea with only a sword, two to four blazes over
    // the sea about it, had its travel cut short four calls running, stood in their fire 4 s each
    // time, and got 18 blocks on; let be by the fight, it ran back from two 4 to 16 blocks three
    // calls running. With one blaze over the sea, the rails alone were across in 2 runs of 3, six
    // calls cut short in all by sword fights with a blaze that had hit it, four with the blaze 10 to
    // 16 blocks off (the third run got 22 blocks on in its 6 calls); with this as well, across in 3
    // of 3, one call cut short so, by a blaze it found a spot within reach of.
    if (engaged.every((t) => t.name === 'blaze' && !onIt(t) && t.dist > 3.5 && this.blazeOutOfReach(t, s.now))) return undefined;
    const load = engaged.reduce((n, t) => n + threatWeight(t), 0);
    if (load > maxFoes) return { action: 'flee', why: `${engaged.length} hostile mobs`, target: nearest, load };
    // A running skill that fights these mobs itself (killBlazes at the spawner, huntEndermen): leave
    // the fight to it rather than stop it, which only makes the next turn start it over. Too many of
    // them, or low health, still bring the flee (and the hide) in, above.
    if (s.acting && engaged.every((t) => claimed(this.bot, `mob:${t.name}`))) return undefined;
    return { action: 'fight', why: `${nearest.name} ${nearest.attackedUs ? 'attacking' : `${Math.round(nearest.dist)} blocks away`}`, target: nearest };
  }

  private buildList(): Reflex[] {
    const bot = this.bot;
    const mcData = this.mcData;
    const hasFood = (allowBad: boolean) => Boolean(bestFood(bot, mcData) ?? (allowBad ? bestFood(bot, mcData, true) : undefined));
    // How many blocks of swimming to the nearest air while under water; looked up at most once a second.
    let airSeen: { at: number; moves: number | undefined } = { at: 0, moves: 0 };
    let waterTries: number[] = [];
    // Water to step into within 10 blocks; looked up at most once a second (only while burning).
    let waterSeen = { at: 0, near: false };
    const waterNear = () => {
      if (Date.now() - waterSeen.at > 1000) {
        const id = mcData.blocksByName.water?.id;
        waterSeen = { at: Date.now(), near: id !== undefined && Boolean(bot.findBlock({ matching: id, maxDistance: 10 })) };
      }
      return waterSeen.near;
    };
    // Eating stands still for seconds: not on a floor that burns, unless there is no way off it.
    const burningUnderfoot = () => Boolean(hotFloor(bot)) && (this.cooldown.get('hot-floor') ?? 0) <= Date.now();
    return [
      {
        name: 'escape-lava',
        priority: 100,
        urgent: true,
        maxMs: 15_000,
        check: (s) => (s.inLava ? 'standing in lava' : undefined),
        run: (c) => escapeLava(c),
      },
      {
        // Lava running in beside or over the bot: a block in its way, before it is in lava (where it
        // has 3 s or so to live). See blockLava.
        name: 'block-lava',
        priority: 95,
        urgent: true,
        maxMs: 8000,
        check: (s) => {
          if (s.inLava || (this.cooldown.get('block-lava') ?? 0) > s.now) return undefined;
          const cells = lavaComing(bot);
          return cells.length ? `lava running in at ${cells.map((p) => `(${p.x}, ${p.y}, ${p.z})`).join(', ')}` : undefined;
        },
        run: async (c) => {
          const note = await blockLava(c);
          // Not on and on at lava it cannot stop: a moment for the other reflexes (escape-lava) and the action.
          if (lavaComing(bot).length) this.cooldown.set('block-lava', Date.now() + 5000);
          return note;
        },
      },
      {
        // Sand or gravel fell on it: dig it off before anything else (seconds to live in there).
        name: 'unbury',
        priority: 95,
        urgent: true,
        maxMs: 9000,
        check: () => {
          const b = buriedIn(bot);
          return b ? `buried in ${b.name}` : undefined;
        },
        run: (c) => unbury(c),
      },
      {
        name: 'surface',
        priority: 90,
        // Head above water again, what is left is the swim to the bank: a mob that hits it then is
        // fought or fled as on land. Recording 44's bot had its air back, and spent 18 s trying to
        // climb onto a bank 3 blocks up while a drowned hit it from 16 health to 0 at arm's length.
        priorityNow: (s) => (s.headInWater && s.oxygen < 15 ? 90 : 40),
        urgent: true,
        maxMs: 30_000,
        check: (s) => {
          if (!s.headInWater || s.oxygen >= 20) return undefined;
          if (s.oxygen <= 6) return `running out of air (${s.oxygen}/20)`;
          // How far the air is the way a player swims there (round the rock, under the ledges), not as
          // the crow flies: start for it with half as long again as the swim takes, at about 2 blocks
          // a second, and a second and a half over (a bubble of air lasts 0.75 s). Recording 28 waited
          // for 6 air with the surface 5 blocks off past a ledge, and drowned on the way. No air within
          // 16 blocks (a flooded cave): at about half the bar, as a player turns back while there is
          // as much breath left as it took to get there.
          if (Date.now() - airSeen.at > 1000) {
            const route = swimRoute(bot, 16);
            airSeen = { at: Date.now(), moves: route ? route.length - 1 : undefined };
          }
          if (airSeen.moves === undefined) return s.oxygen <= 13 ? `running low on air (${s.oxygen}/20) with none within 16 blocks` : undefined;
          const need = airSeen.moves * 0.55 + 1;
          return s.oxygen * 0.75 <= need * 1.5 + 1.5 ? `running low on air (${s.oxygen}/20), ${airSeen.moves} blocks of swimming from the nearest air` : undefined;
        },
        run: (c) => leaveWater(c, 'Was running out of air'),
      },
      {
        // A dragon sitting on the fountain (or coming down onto it) hits whoever its head or neck
        // touches, 3 health a hit through iron, twice a second, and turns to face a player near it:
        // out of that reach before anything but lava and air. A late chain's bot, taken by the water
        // reflex from under the perched dragon to a cell 5.7 blocks from its middle, stood there
        // while the head took it from 20 health to dead in 3 s. Not while the dragon fight runs: it
        // keeps under the middle or out of reach itself.
        name: 'dragon-head',
        priority: 78,
        urgent: true,
        maxMs: 9000,
        check: (s) => {
          if (s.inLava || claimed(bot, 'dragon-head')) return undefined;
          if ((this.cooldown.get('dragon-head') ?? 0) > s.now) return undefined;
          const d = Object.values(bot.entities).find((e) => e.name === 'ender_dragon');
          const ph = d ? dragonPhase(d) : undefined;
          if (!d || ph === undefined || !(SITTING.has(ph) || ph === LANDING)) return undefined;
          if (Math.hypot(d.position.x - 0.5, d.position.z - 0.5) > 8) return undefined;
          const top = fountainTop(bot);
          const me = bot.entity.position;
          // Right under where it sits now (the fight's spot) is clear, whichever seat it took.
          if (top === undefined || !inPerchReach(me, top, 0.3) || clearOfHead(me, d.position, 0.05)) return undefined;
          return `the dragon on the fountain, the bot ${Math.hypot(me.x - 0.5, me.z - 0.5).toFixed(1)} blocks from its middle, in reach of its head`;
        },
        run: async (c) => {
          this.cooldown.set('dragon-head', Date.now() + 3000);
          const top = fountainTop(bot);
          return top === undefined ? undefined : leavePerchReach(c, top);
        },
      },
      {
        // Angry endermen upon the bot with a water bucket carried: water at its feet, as a player
        // pours it. An enderman will not step or teleport into water, and the water runs out round the
        // bot, so none comes within reach while their anger passes. One action, so it works with them
        // at its side, where digging a nook takes too long and a pillar is no use. dragon1's bot, two
        // angry endermen at its side and the dragon's breath about, went from 20 health to dead in
        // 10 s in iron armour, the fight cut short by the breath and the pillar refused with an
        // enderman in the cell. Over the nook: that is for one still on its way.
        name: 'enderman-water',
        priority: 77,
        urgent: true,
        maxMs: WATER_HOLD_MS + 8000,
        check: (s) => {
          if (!s.onGround || s.inWater || s.inLava || this.shelter || inNook(bot)) return undefined;
          if ((this.cooldown.get('enderman-water') ?? 0) > s.now) return undefined;
          if (!bot.inventory.items().some((i) => i.name === 'water_bucket')) return undefined;
          // Out of the breath first (the breath reflex): water is no help against it.
          if (breathAt(bot, 0.6)) return undefined;
          const near = angryEndermen(bot, 12);
          if (!near.length) return undefined;
          const d = near[0]!.position.distanceTo(bot.entity.position);
          if (!waterForEndermen(s.health, d, near.length)) return undefined;
          // The pearl hunt fights them on purpose while health holds.
          if (s.acting && claimed(bot, 'mob:enderman') && s.health > 10) return undefined;
          if (!pourSpot(bot)) return undefined;
          return `${near.length} angry enderm${near.length === 1 ? 'an' : 'en'}, the nearest ${d.toFixed(1)} blocks off, at health ${Math.round(s.health)}/20: water at its feet`;
        },
        run: async (c) => {
          this.cooldown.set('enderman-water', Date.now() + 8000);
          return waterAgainstEndermen(c);
        },
      },
      {
        // Angry endermen: running is no use (they teleport after the bot), nor is a pillar (they
        // teleport up beside it). A player gets into a space two high, where an enderman cannot
        // follow, and fights it from there: the nook the pearl hunt digs (8 kills from one, no health
        // lost). A bot caught by one in the open went from 15 health to 6, ran, pillared at 4, was
        // hit up there, ran off the pillar at 2 and died.
        name: 'enderman-nook',
        priority: 76,
        // In the breath, the breath reflex first even once this has begun: the check below leaves it
        // be in a cloud, but a cloud that comes (or is first seen) a moment after, as the bot digs,
        // took a reflex scenario's bot dug in there while the cloud burned it (1 run of 3).
        priorityNow: () => (breathAt(bot, 0.6) ? 60 : 76),
        urgent: true,
        maxMs: 30_000,
        check: (s) => {
          if (this.shelter || !s.onGround || s.inWater || s.inLava || s.health > 14) return undefined;
          // Out of the dragon's breath first (the breath reflex, which this would otherwise stop): a
          // dragon bench bot at 6 health, walking out of a fireball's cloud, was stopped to dig in
          // there, and the cloud took it to 0.6 in 2 s.
          if (breathAt(bot, 0.6)) return undefined;
          // While it is still on its way: digging in takes 2 or 3 s, and one at the bot's side takes
          // 11 health in three (that is the hide reflex's: up out of its reach at once).
          const others = s.engaged.filter((t) => t.name !== 'enderman');
          if (others.length) return undefined;
          const coming = Object.values(bot.entities).filter((e) => e.name === 'enderman' && angry(bot, e) && e.position.distanceTo(bot.entity.position) <= 16);
          const nearest = Math.min(...coming.map((e) => e.position.distanceTo(bot.entity.position)));
          if (!coming.length || (this.cooldown.get('enderman-nook') ?? 0) > s.now || inNook(bot)) return undefined;
          const dragon = Object.values(bot.entities).find((e) => e.name === 'ender_dragon');
          if (dragonFirst(dragon?.position.distanceTo(bot.entity.position), nearest)) return undefined;
          // No room for a nook here (a huge fungus's cap, air under it): walls and a roof where it
          // stands, once the fight in the open has cost 8 health. A pearl hunter on such a cap fought
          // on from 20 health to 7 with no reflex taking it on, then ran (no use: it teleports) and died.
          const feet = feetCell(bot);
          if (!nookPlan(bot, feet).ok && !nookSpot(bot, 4)) {
            if (s.health > 12 || this.hidePlan()?.type === 'pillar' || !boxPlan(bot, mcData, feet).ok) return undefined;
            return `angry enderman ${Math.round(nearest)} blocks off at health ${Math.round(s.health)}/20 and no room for a nook: walling in`;
          }
          if (enderUpon(s.health, nearest)) return undefined;
          // Already in one: the pearl hunt fights from it (and the flee and the fight leave it be).
          // The hunt digs its own as it turns one on the bot: leave that to it while health holds.
          if (s.acting && claimed(bot, 'mob:enderman') && s.health > 10) return undefined;
          return `angry enderman ${Math.round(nearest)} blocks off at health ${Math.round(s.health)}/20: into a space two high, where it cannot follow`;
        },
        run: async (c) => {
          const feet = feetCell(bot);
          if (!nookPlan(bot, feet).ok && !nookSpot(bot, 4)) {
            const r = await boxIn(c, 'emergency');
            this.shelter = r.shelter;
            if (!r.shelter) this.cooldown.set('enderman-nook', Date.now() + 20_000);
            return r.note;
          }
          const sc: SkillContext = { bot, mcData, signal: c.signal, deadline: Date.now() + 28_000, log: (...a: unknown[]) => log.debug(`enderman-nook: ${a.map(String).join(' ')}`) };
          const hp0 = Math.round(bot.health);
          const why = await digNook(sc).catch((err: Error) => err.message);
          if (why) {
            this.cooldown.set('enderman-nook', Date.now() + 20_000);
            return `Could not get into a space two high from an angry enderman (${why}) (health ${Math.round(bot.health)}/20).`;
          }
          const me = bot.entity.position;
          const target = Object.values(bot.entities)
            .filter((e) => e.name === 'enderman' && angry(bot, e))
            .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me))[0];
          const r = target ? await fightFromPit(sc, target, 22_000) : 'no angry enderman left about';
          return `Dug into a nook two high from an angry enderman at health ${hp0}/20: ${r}.`;
        },
      },
      {
        // A creeper over the one-wide shaft the bot is in (digging straight down, say): a block over
        // its head, as a player shuts the hole over them, before it drops in (see shaftLid). Before the
        // fight and the run: in a shaft there is no way back from one that drops in on the bot, and side
        // run 18's bot, its fight reflex on one 5 blocks over it, had it go off on top of it after 3
        // hits, 20 health to 2.
        name: 'shaft-lid',
        priority: 74,
        urgent: true,
        maxMs: 8000,
        check: (s) => {
          if (this.shelter || s.inWater || s.inLava || !s.onGround) return undefined;
          const l = shaftLid(bot);
          if (!l || !coverItem(bot, this.mcData)) return undefined;
          this.lidAt = l.lid;
          return `creeper ${Math.round(l.dist)} blocks off over its shaft`;
        },
        run: async (c, _s, reason) => {
          const lid = this.lidAt;
          if (!lid) return undefined;
          const note = await shutShaft(c, lid, (reason ?? '').replace(/^creeper /, ''));
          if (bot.blockAt(lid)?.boundingBox !== 'block') this.cooldown.set('shaft-lid', Date.now() + 5000);
          return note;
        },
      },
      {
        name: 'hide',
        priority: 75,
        // As the enderman nook: walls going up in a cloud of the dragon's breath yield to the breath reflex.
        priorityNow: () => (!this.shelter && breathAt(bot, 0.6) ? 60 : 75),
        urgent: true,
        maxMs: 30_000,
        check: (s) => {
          // Blazes and ghasts shoot from the air: running in the open only gives them more shots.
          // Against several, or with health down, get out of their sight in a covered hole and heal.
          // A blaze in sight shoots from 20 blocks off: one that close counts, engaged or not.
          const flyers = s.threats.filter((t) => FIREBALLERS.has(t.name) && (t.engage || (t.visible && t.dist < 22)));
          if (this.campWalking(s)) return undefined;
          // Not in the dragon's breath, as with the enderman nook: out of it first.
          if (!this.shelter && breathAt(bot, 0.6)) return undefined;
          // Nor standing in a fire block, alight: leave-fire puts it out first (a punch), unless it is
          // resting. Side run 13's bot, in a blaze's fire with three blazes shooting, was walled in where
          // it stood, in the fire, and burned from 11 health to dead inside its walls in 4 s.
          if (s.onFire && !s.inWater && !s.inLava && fireAround(bot).length && (this.cooldown.get('leave-fire') ?? 0) <= s.now) return undefined;
          // Up its own pillar with a blaze in sight: walls round and over the top (see pillarBlaze).
          const pillarBlaze = this.pillarBlaze(s);
          // Or with an archer shooting at it and nothing to meet the arrows with (see pillarArcher).
          const pillarArcher = pillarBlaze === undefined ? this.pillarArcher(s) : undefined;
          this.hidePillarBox = pillarBlaze !== undefined || pillarArcher !== undefined;
          this.hidePillarArcher = pillarArcher !== undefined;
          if (pillarBlaze !== undefined) return `up its pillar with a blaze ${pillarBlaze} blocks off in sight (health ${Math.round(s.health)}/20): walling in on top`;
          if (pillarArcher) return `up its pillar with a ${pillarArcher.name} ${Math.round(pillarArcher.dist)} blocks off shooting at it, no shield and no bow (health ${Math.round(s.health)}/20): walling in on top`;
          // But one or two with one at arm's length: walling in shuts it in with the bot (a blaze 0.4
          // blocks off was inside the box, and the bot burned from 11 health to dead in 6 s). A player
          // kills it: four hits of a sword. The fight goes on.
          const atArms = flyers.length <= 2 && s.health > 4 && flyers.some((t) => t.name === 'blaze' && t.dist <= 3.5);
          // Two with health under 14 is where the fight gives way to running (combatChoice), and running
          // in the open only gives them more shots: a bot ran from two at 14 health, alight, walled in
          // only at 8, and burned to death inside. Wall or dig in then instead.
          // On a perch one block wide high over a drop (its own tower, a one-wide bridge) with a blaze or
          // ghast in sight, at any health: one fireball's knock puts it over the edge. A stage bot on its
          // tower toward a fortress floor, 33 blocks over the lava sea, was hit there three times by a
          // ghast and set alight by a blaze 23 blocks off, then knocked one block sideways at 12 health,
          // and fell into the lava. Walls stop that.
          const perchShooter = !atArms && !this.shelter && !this.codeCovered() && s.onGround ? this.perchShooter() : undefined;
          const volley = !atArms && (flyers.length >= 3 || (flyers.length >= 2 && s.health < 14) || (flyers.length >= 1 && s.health <= 12) || Boolean(perchShooter));
          // Alight in the Nether and losing health steadily with nothing in view to fight: fireballs
          // from out of sight keep lighting it again. A bot stood resting like that for 45 s, eating,
          // from 10 health to dead. Out of their sight in a covered hole, the fire burns out.
          this.hpSamples.push({ at: s.now, health: s.health });
          while (this.hpSamples.length && s.now - this.hpSamples[0]!.at > 6000) this.hpSamples.shift();
          const lost = Math.max(...this.hpSamples.map((h) => h.health)) - s.health;
          const burningDown = s.onFire && !s.inWater && /nether/.test(String(this.bot.game?.dimension ?? '')) && s.health <= 10 && lost >= 3;
          // Two wither skeletons on it with health under 16: three blocks up is out of their reach
          // (they can't climb, and a sword reaches down to them), as a player does in a fortress.
          // One is a fight at full health (no health lost in 3 of 3), but under 10, counting the
          // withering still to come, a hit or two from dead, and it can't be outrun: up out of its
          // reach too. A bot at 7 withering turned to fight a second one, ran at 5, and died running.
          // Three at once at any health: they took recording 49's bot from 13 health to dead in 4 s.
          // Two with a blaze about at any health too: the blaze makes the fight one to run from, and
          // there is no running from wither skeletons (test bots at full health ran from such a pair
          // into a corner, were caught, and died there in two runs of six).
          // (Blazes in the air as well: up all the same with no more than two of them, see hidePlan.)
          const skels = s.engaged.filter((t) => t.name === 'wither_skeleton' && t.dist <= 8).length;
          // One under 14 not yet being fought: up before it is on the bot. A hit through iron is 3, and
          // the withering it brings takes 5 more over the next 10 s, so a bot at 10 is two hits from
          // dead. Recording 86's bot, at 10 with no helmet, turned to fight one 4 blocks off; a second
          // came, and it was dead 3 s later. Once the fight is on, it is finished (from 10 down, up).
          const onSkel = this.current?.reflex.name === 'fight' && this.duelling !== undefined && this.bot.entities[this.duelling]?.name === 'wither_skeleton';
          // The 16 is for iron all over: side run 13's bot, in an iron chestplate and boots only (a
          // hit of 3.9 where iron all over takes 2.5), fought two at full health, walked into them,
          // was hit from 20 to 12.5 in a second, could not build up with one in its cell, and was
          // dead 19 s later. With less armour, up at once (see pairHealth).
          // One with a blaze about too: health counted in hits as for two, and up before it is on the
          // bot. Recording 89's bot, at 13 health in a gold helmet and an iron chestplate (a hit of 3.9),
          // was fighting a blaze 2 blocks off when one came along a fortress bridge; it ran, the blaze
          // after it, shooting, the skeleton caught it, and it was dead 5 s later. Building up only once
          // under 14 came after the first hit, with the skeleton at its side: hit once or twice more
          // while building, down to 4.7, 0.8 and 0.1 (scenario `wither-blaze-bridge`).
          const witherPair =
            (skels >= 3 ||
              (skels >= 2 && (pairHealth(bot, s.health - s.withering) < 16 || flyers.length > 0)) ||
              (skels >= 1 && (s.health - s.withering < 10 || ((flyers.length ? pairHealth(bot, s.health - s.withering) : s.health - s.withering) < 14 && !onSkel)))) &&
            (flyers.length < 2 || (skels >= 2 && flyers.length <= 2));
          if (this.shelter || this.codeCovered() || !s.onGround || s.inWater || s.inLava) return undefined;
          const ranAndFailed = this.lastFlee && s.now - this.lastFlee.at < 20_000 && !this.lastFlee.safe;
          // Got clear at low health, and what it ran from comes on after it (an angry zombified piglin
          // runs as fast): under cover before it is back, not a fight. A bot alight at 12 health ran 25
          // blocks from one, the fire went out and it turned to fight it at 8, ran again at 7.6 with two
          // more on it, and was dead 8 s later, still in the open.
          const fled = this.lastFlee;
          const chasedBack =
            Boolean(fled?.safe && fled.low && s.now - fled.at < 20_000) &&
            s.health - s.withering <= HEALTH_FLEE + 2 &&
            s.engaged.some((t) => t.kind === 'melee' && t.dist <= 16 && t.name !== 'creeper' && Boolean(fled?.ids?.includes(t.entity.id)));
          // A horde of mobs on the ground (a load of five or more within 8 blocks): up out of their
          // reach at any health, as a player with blocks on them does (see hidePlan), before they are
          // on it. Building up only once running had failed came too late: with five zombies pressed
          // into its cell the server refused the first block three times, and the bot died fighting.
          // Mobs that shoot fireballs and wither skeletons have rules of their own; endermen, slimes and
          // the like reach the top of a pillar anyway (spiders climb it too, but one is hit from up there).
          const hordeMobs = s.engaged.filter((t) => t.dist <= 8 && (t.kind === 'melee' || t.kind === 'ranged') && !FIREBALLERS.has(t.name) && t.name !== 'wither_skeleton' && (!REACH_UP.has(t.name) || CLIMBERS.has(t.name)));
          // A Nether pack counts double here only (see NETHER_PACK): the fight's own load is unchanged.
          const hordeLoad = hordeMobs.reduce((n, t) => n + (NETHER_PACK.has(t.name) ? 2 : threatWeight(t)), 0);
          const hordeNear = Math.min(Infinity, ...hordeMobs.filter((t) => t.kind === 'melee').map((t) => t.dist));
          const horde = hordeLoad >= 5 && (hordeNear >= 2.5 || Boolean(ranAndFailed));
          // Two or more of them on it at low health: they keep up with a bot running from them and hit
          // it all the way (an angry zombified piglin runs as fast). Up out of their reach, or under
          // cover, before running. In the piglin-chase check, 3 angry zombified piglins at a bot at 8
          // health, the runs that ran first ended "still cornered" at 3 health, and 2 of 3 died there.
          // One piglin is enough: it runs as fast as the bot. In the piglin-low check (a bot at 6 health,
          // a piglin with a golden sword 7 blocks off) a bot that ran first went 47 blocks in 12 s with
          // it 5 blocks behind, and was killed building up at the end; one that ran 5 blocks, then
          // built up when it came back, was hit to 1 health while building, 3 runs of 3.
          const packMobs = hordeMobs.filter((t) => t.kind === 'melee' && t.dist <= 10);
          const pack = !horde && s.health - s.withering <= HEALTH_FLEE && (packMobs.length >= 2 || packMobs.some((t) => t.name === 'piglin'));
          if (horde || pack) this.hordeAt = s.now;
          const enderOnly = s.engaged.length > 0 && s.engaged.every((t) => t.name === 'enderman');
          if (enderOnly && inNook(bot)) return undefined; // out of their reach already
          // An angry enderman at its side and health low: running is no use (it keeps up, and
          // teleports), so up out of its reach (three blocks over the highest ground round the pillar:
          // it reaches as high as it is tall) or into a covered hole at once, without running first.
          const enderClose = enderOnly && s.health <= 8 && s.engaged.some((t) => (t.dist <= 4 || enderUpon(s.health, t.dist)) && angry(bot, t.entity));
          // Running failed (the flee stopped after losing 4 health on the way, "so the hide can wall it
          // in") with mobs still on it: cover now, not at 6 health. A bot in a cave at y -1, stopped
          // running at 8 health with three skeletons and a zombie on it and 186 cobblestone in its bag,
          // ran again, was cornered, and went from 8 to dead in 4 s.
          const coverNow = Boolean(ranAndFailed) && s.engaged.length > 0 && s.health <= 10;
          // Could not run a block, and an archer that has hit it is still on it: arrows find it where
          // it stands, at any health, so into a hole while there is health to spare (see hidePlan).
          const shotPinned = this.couldNotRun() && s.engaged.some((t) => ARCHERS.has(t.name) && t.attackedUs);
          if (!burningDown && !enderClose && !horde && !pack && !coverNow && !shotPinned && !chasedBack && ((s.health > 6 && !volley && !witherPair) || (!s.engaged.length && !volley))) return undefined;
          // Running didn't work (or there's no time left to run): dig in where we stand.
          if (!volley && !ranAndFailed && !witherPair && !burningDown && !enderClose && !horde && !pack && !chasedBack && s.health > 4) return undefined;
          this.hideBurning = burningDown;
          this.hidePerch = Boolean(perchShooter);
          const plan = this.hidePlan(horde, burningDown, Boolean(perchShooter));
          if (!plan) {
            if (witherPair && Math.floor(s.now / 1000) !== Math.floor((s.now - TICK_MS) / 1000)) {
              const feet = feetCell(bot);
              const hole = shelterPlan(bot, mcData, feet);
              const melee = this.threatsNow().filter((t) => t.kind === 'melee' && t.dist < 10);
              const pillar = pillarPlan(bot, mcData, feet, melee.map((t) => t.entity));
              log.debug(`hide: ${skels} wither skeletons (health ${Math.round(s.health)}) and no plan: hole ${hole.ok ? 'ok' : hole.why}; pillar ${pillar.ok ? `ok (${pillar.plan.height})` : pillar.why}; threats ${this.threatsNow().map((t) => `${t.name}@${t.dist.toFixed(1)}${t.visible ? '' : '?'}`).join(',')}`);
            }
            if (burningDown && Math.floor(s.now / 1000) !== Math.floor((s.now - TICK_MS) / 1000)) {
              const feet = feetCell(bot);
              const hole = shelterPlan(bot, mcData, feet);
              const box = boxPlan(bot, mcData, feet);
              log.debug(`hide: burning down (health ${Math.round(s.health)}, ${Math.round(lost)} lost) and no plan: hole ${hole.ok ? 'ok' : hole.why}; box ${box.ok ? 'ok' : box.why}`);
            }
            return undefined;
          }
          if (burningDown && !volley && !witherPair) {
            if (plan.type === 'pillar') return undefined;
            return `burning (health ${Math.round(s.health)}/20, ${Math.round(lost)} lost in 6 s) with nothing in view: ${plan.type === 'hole' ? 'digging in' : 'walling in'} out of sight`;
          }
          // Before the flyers: one blaze shooting is less of a threat than a wither skeleton at arm's
          // length that can't be outrun (the blaze-run death above had one blaze in sight).
          if (witherPair) {
            if (plan.type !== 'pillar' && s.health > 6) return undefined;
            return `${skels} wither skeleton${skels === 1 ? '' : 's'} on it (health ${Math.round(s.health)}/20): ${plan.type === 'hole' ? 'digging in' : plan.type === 'box' ? 'walling in' : 'building up out of reach'}`;
          }
          if (volley && plan.type !== 'pillar') {
            if (perchShooter && flyers.length < 3 && !(flyers.length >= 2 && s.health < 14) && !(flyers.length >= 1 && s.health <= 12)) {
              return `on a one-wide perch over a ${perchShooter.drop}-block drop with a ${perchShooter.name} ${perchShooter.dist} blocks off in sight (health ${Math.round(s.health)}/20): ${plan.type === 'hole' ? 'digging in' : 'walling in'} before a fireball knocks it off`;
            }
            return `${flyers.length} ${flyers[0]!.name}${flyers.length === 1 ? '' : 's'} shooting (health ${Math.round(s.health)}/20): ${plan.type === 'hole' ? 'digging in' : 'walling in'} out of sight`;
          }
          if (volley) return undefined; // up a pillar is no cover from something that flies
          if (shotPinned && !horde && !coverNow && s.health > 6) {
            if (plan.type === 'pillar') return undefined; // up a pillar is only a better target for arrows
            return `could not run and still shot at (health ${Math.round(s.health)}/20): ${plan.type === 'hole' ? 'digging in' : 'walling in'}`;
          }
          if (pack && s.health > 2) {
            const names = [...new Set(packMobs.map((t) => t.name))].join(' and ');
            return `${packMobs.length} ${names} on it at low health (${Math.round(s.health)}/20): ${plan.type === 'hole' ? 'digging in' : plan.type === 'box' ? 'walling in' : 'building up out of reach'}`;
          }
          if (chasedBack && s.health > 4) {
            const back = s.engaged.find((t) => fled?.ids?.includes(t.entity.id))!;
            return `${back.name} after it again ${Math.round(back.dist)} blocks off since it ran at low health (${Math.round(s.health)}/20): ${plan.type === 'hole' ? 'digging in' : plan.type === 'box' ? 'walling in' : 'building up out of reach'}`;
          }
          if (horde && s.health > 6) return `${hordeMobs.length} mobs ${ranAndFailed ? 'on it and no outrunning them' : 'closing in'} (health ${Math.round(s.health)}/20): ${plan.type === 'hole' ? 'digging in' : plan.type === 'box' ? 'walling in' : 'building up out of reach'}`;
          return `cornered at low health (${Math.round(s.health)}/20): ${plan.type === 'hole' ? 'digging in' : plan.type === 'box' ? 'walling in' : 'building up out of reach'}`;
        },
        run: async (c, _s, reason) => {
          if (this.hidePillarBox) {
            const pillar = this.shelter;
            if (pillar?.type !== 'pillar') return undefined;
            const r = await boxIn(c, 'emergency');
            // Taken down, the pillar is the shelter again (see dig-out).
            if (r.shelter) {
              r.shelter.pillar = pillar;
              // Against an archer: in while it is about (see dig-out), not out at 14 health into its arrows.
              if (this.hidePillarArcher) r.shelter.archers = true;
              this.shelter = r.shelter;
            } else this.cooldown.set('hide', Date.now() + 30_000);
            return r.note;
          }
          const plan = this.hidePlan(undefined, this.hideBurning, this.hidePerch);
          if (!plan) return undefined;
          const r = plan.type === 'hole' ? await digIn(c, 'emergency') : plan.type === 'box' ? await boxIn(c, 'emergency') : await pillarUp(c, plan.plan, 'emergency');
          // The blaze or ghast it walled in for counts as near from then (see dig-out), though it drifts
          // just past range: a bench bot walled in for a blaze 32 blocks off had them down again 2 s later
          // with it at 33, and walled in again 4 s after that at 31, its next turn cut short at once.
          if (r.shelter && plan.type === 'box' && this.hidePerch) {
            r.shelter.perch = true;
            this.perchShooterAt = Date.now();
          }
          if (r.shelter && /^could not run and still shot at/.test(reason ?? '')) r.shelter.archers = true;
          this.shelter = r.shelter;
          if (!r.shelter) this.cooldown.set('hide', Date.now() + 30_000);
          return r.note;
        },
      },
      {
        // On its pillar with an archer shooting at it: the shield up and facing it, as a player holds
        // it, between swings at the mobs below and bites of food (both come first). Up a pillar among
        // ten mobs, one skeleton's arrows took a bot from 20 health to 12 in 30 s, zombies' jumps
        // with them, its shield never raised.
        // A shield still in the bag goes to the off hand first, as a player swaps it there: a test bot
        // that went up its pillar from a piglin pack before any fight (the fight puts it there) stood
        // 70 s under a crossbow piglin's bolts with its shield in the bag, 20 health to 2.6.
        // Not once it is on its way down (healed, only shooters about: see onlyShotAt): two test bots,
        // a bolt in them a second into the step off (20 or 18.6 health to 17.5 or 16.1), had the step
        // cut short for the shield, and one stood the next 20 s behind it up there.
        // A minute at a time, not 20 s: at each end the shield came down and went up again a second
        // later, and a skeleton's arrow found that second (a test bot on its pillar, 10 to 8 health).
        // It ends sooner by itself once the shots stop for 4 s or the bow or the get-down takes over.
        name: 'shield-on-pillar',
        priority: 44,
        urgent: true,
        maxMs: 60_000,
        check: (s) => {
          const shield = bot.inventory.slots[45]?.name === 'shield' || bot.inventory.items().some((i) => i.name === 'shield');
          if (!this.holdingPillar() || !shield || this.onlyShotAt(s.now) || this.gettingDown()) return undefined;
          // With a bow and arrows for the mob shooting, the bow (shoot-from-pillar): a shield faces one
          // way, and the shots keep coming until it is dead.
          if (this.shootBack(s.now)) return undefined;
          const a = this.shootingArcher(s.now);
          return a ? `${a.name} shooting at the pillar` : undefined;
        },
        run: async (c) => {
          const inBag = bot.inventory.items().find((i) => i.name === 'shield');
          if (inBag && bot.inventory.slots[45]?.name !== 'shield') await bot.equip(inBag, 'off-hand');
          // At the end of its minute with the archer still shooting, the shield stays up for the next
          // run, which comes straight after it in the same chain: lowered and raised again, it blocks
          // nothing for a quarter of a second, and arrows found that gap (scenario shield-angle, an
          // arrow through at a minute's end in 4 runs of 16). The game takes a raise while the shield
          // is up as nothing, so the next run's starts no new wait. The halt after each run leaves it up
          // too (keepShield): a first try had it lowered there, and the next run's guard, sure it was up,
          // never raised it again (7 arrows in, in 4 runs). Any other reflex, or the end of the chain,
          // lowers it (see releaseShield).
          const guard = this.shieldHeld ?? new ShieldGuard(bot);
          this.shieldHeld = undefined;
          try {
            while (this.holdingPillar()) {
              const a = this.shootingArcher();
              if (!a || this.shootBack() || this.onlyShotAt()) break;
              guard.raise(a.entity, true);
              await sleep(150, c.signal);
            }
          } finally {
            const capped = String(c.signal.reason ?? '').includes('took longer than');
            if (capped && this.holdingPillar() && this.shootingArcher() && !this.shootBack() && !this.onlyShotAt() && !this.gettingDown()) {
              this.shieldHeld = guard;
              log.debug('shield-on-pillar: a minute up and the archer still shooting; the shield stays up for the next run');
            } else guard.lower();
          }
          return undefined;
        },
      },
      {
        // Below eating, which the bot needs to heal up there.
        name: 'hit-from-pillar',
        priority: 45,
        urgent: true,
        maxMs: 15_000,
        check: () => {
          if (!this.holdingPillar()) return undefined;
          const threats = this.threatsNow();
          const t = inReachBelow(bot, threats, 2.9, true)[0];
          if (t) return `${t.name} ${t.entity.position.y < bot.entity.position.y - 1 ? 'below' : 'up'} the pillar`;
          const out = inReachBelow(bot, threats, 2.9, false, true)[0];
          return out ? `${out.name} below the pillar, in reach from its edge` : undefined;
        },
        run: async (c) => (await hitFromAbove(c, (reach, lean) => (this.holdingPillar() ? inReachBelow(bot, this.threatsNow(), reach, !lean, lean) : []))).note,
      },
      {
        // Below hitting what is in sword reach, and below the shield against an archer.
        name: 'shoot-from-pillar',
        priority: 43,
        urgent: true,
        maxMs: 15_000,
        check: (s) => {
          if (!this.holdingPillar()) return undefined;
          const t = this.pillarShots(s.now)[0];
          return t ? `${t.name} ${Math.round(t.dist)} blocks off, out of sword reach: the bow from the pillar` : undefined;
        },
        run: async (c) => (await shootFromPillar(c, () => (this.holdingPillar() ? this.pillarShots() : []))).note,
      },
      {
        // Above eating: a mob that reaches the bot up there keeps hitting while it eats.
        name: 'raise-pillar',
        priority: 55,
        urgent: true,
        maxMs: 6000,
        check: (s) => {
          const sh = this.shelter;
          if (sh?.type !== 'pillar' || !this.onPillar() || sh.cover.y - sh.origin.y >= 4 || s.health >= 14) return undefined;
          // Endermen too, though they reach up otherwise (by teleporting): one is 2.9 tall, and with a
          // jump it reaches the top of a pillar three high (a bot on one was hit from 4 health to 2,
          // and died). Five high is past that, and past the blocks it picks up (up to 3 over its feet).
          if (!this.meleeHitWithin(3000, Math.max(sh.since, this.pillarRaisedAt), (n) => !REACH_UP.has(n) || n === 'enderman')) return undefined;
          return `hit up the pillar at ${Math.round(s.health)}/20 by a mob jumping at it`;
        },
        run: async (c) => {
          const sh = this.shelter!;
          const r = await raisePillar(c, sh);
          this.pillarRaisedAt = Date.now();
          if (r.cover && this.shelter === sh) sh.cover = r.cover;
          else this.cooldown.set('raise-pillar', Date.now() + 20_000);
          return r.note;
        },
      },
      {
        name: 'flee',
        priority: 70,
        urgent: true,
        maxMs: 15_000,
        check: (s) => {
          if (this.inShelter() || this.holdingPillar()) return undefined;
          if (s.pvpBusy && s.acting && s.health > 6 && !this.hitByOther(s.now)) return undefined;
          // Not off the top of its pillar from mobs that can't get up there: down among them is what
          // it went up from (test bots on top with wither skeletons below ran off at 2 and 3 health).
          if ((this.onPillar() || this.gettingDown()) && !s.engaged.some((t) => REACH_UP.has(t.name))) {
            if (Math.floor(s.now / 1000) !== Math.floor((s.now - TICK_MS) / 1000) && this.combatChoice(s)?.action === 'flee') log.debug(`flee: not off the top of the pillar (${this.pillarHits()})`);
            return undefined;
          }
          const ch = this.combatChoice(s);
          if (ch?.action === 'flee' && ch.load !== undefined && this.current?.reflex.name !== 'flee') log.debug(`flee: load ${ch.load.toFixed(2)} from ${s.engaged.map((t) => `${t.name}:${threatWeight(t)}`).join(',')}`);
          return ch?.action === 'flee' ? ch.why : undefined;
        },
        run: async (c, _s, reason) => {
          // Creepers it ran from in the last 3 minutes and that are back: run past their follow range.
          const chasers = new Set([...this.creeperFlees].filter(([, ts]) => ts.some((t) => Date.now() - t < 180_000)).map(([id]) => id));
          const r = await flee(c, () => this.threatsNow().filter((t) => t.engage || t.dist < 12 || (t.kind === 'ranged' && t.attackedUs) || (chasers.has(t.entity.id) && t.dist < 22)), reason, chasers);
          if (r.cornered) this.corneredAt = Date.now();
          if (r.noWay) this.noWayAt = Date.now();
          this.lastFlee = { at: Date.now(), safe: r.safe, pinned: r.pinned, stuck: r.stuck, low: /^low health/.test(reason ?? ''), ids: r.targets.map((e) => e.id) };
          for (const e of r.targets) {
            if (e.name !== 'creeper') continue;
            const runs = (this.creeperFlees.get(e.id) ?? []).filter((t) => Date.now() - t < 180_000);
            this.creeperFlees.set(e.id, [...runs, Date.now()]);
          }
          if (this.creeperFlees.size > 32) for (const id of [...this.creeperFlees.keys()].slice(0, 16)) this.creeperFlees.delete(id);
          // Penned in where they can't reach either: let the agent get on with it instead of fleeing
          // on the spot again and again (they count again the moment they come close or hit).
          if (r.stuck) for (const e of r.targets) this.leaveAlone.set(e.id, Date.now() + 30_000);
          // Clear at once, without running and unhurt: it was no danger where it stood (a skeleton
          // fallen into the bot's old hole beside it, in reach of the trigger only now and then). Let
          // it be unless it hits or shoots. One like that stopped a bot at 2 health every turn for
          // ten minutes ("got clear after running 0 blocks"), and the turns waited on it to go.
          else if (r.safe && r.moved < 2 && !r.hurt) for (const e of r.targets) this.leaveAlone.set(e.id, Date.now() + 45_000);
          return r.note;
        },
      },
      {
        name: 'fight',
        priority: 60,
        // In a lull, below the eat reflex: a fight going on gives way to it (see lullToEat).
        priorityNow: (s) => (this.lullToEat(s) ? 45 : 60),
        urgent: true,
        maxMs: 25_000,
        check: (s) => {
          if (this.inShelter() || this.holdingPillar()) return undefined; // mobs on the roof can't get in; don't dig out to them
          if (this.lullToEat(s)) return undefined;
          // The LLM's code is already fighting: let it, unless something else is hitting the bot.
          if (s.pvpBusy && s.acting && !this.hitByOther(s.now)) return undefined;
          const ch = this.combatChoice(s);
          // On top of its pillar, nothing that can't get up there: the fight walks (to shoot, or to close
          // in) and up there a step goes over the edge. A test bot on its pillar four high, a blaze
          // shooting at it, turned to fight it with the bow and walked off the top. The shield and the
          // bow from the pillar deal with what shoots from below or the air.
          if (ch?.action === 'fight' && (this.onPillar() || this.gettingDown()) && !REACH_UP.has(ch.target.name)) {
            if (Math.floor(s.now / 1000) !== Math.floor((s.now - TICK_MS) / 1000)) log.debug(`fight: not from the top of the pillar at a ${ch.target.name} (${ch.why}; ${this.pillarHits()})`);
            return undefined;
          }
          return ch?.action === 'fight' ? ch.why : undefined;
        },
        run: async (c, s) => {
          const ch = this.combatChoice(s) ?? this.combatChoice(this.sense());
          if (!ch) return undefined;
          if (ch.target.name === 'creeper' || ch.target.name === 'blaze' || ch.target.name === 'wither_skeleton') this.duelling = ch.target.entity.id;
          const r = await fight(c, ch.target, () => this.threatsNow()).finally(() => {
            this.duelling = undefined;
          });
          // A creeper duel that did not end in a kill: run from creepers for a while, as before.
          if (ch.target.name === 'creeper' && !r.killed) this.creeperDuelBan = Date.now() + 60_000;
          if (r.outOfReach) this.untouchable.set(r.outOfReach.id, Date.now() + 30_000);
          // One it could not get at while something else hurt it: on to what is hurting it, not back
          // to the same one (it counts again the moment it comes close or hits).
          if (r.stalled && r.lost > 0) this.leaveAlone.set(r.stalled.id, Date.now() + 20_000);
          if (!r.killed && r.lost === 0) {
            // Couldn't get at it (across water, up a cliff) and it isn't hurting us: stop chasing it.
            for (const e of r.targets) this.leaveAlone.set(e.id, Date.now() + 20_000);
            // Nor the walkers by it that had seconds to get at the bot and did not (see fight's
            // penned), and for longer each time it comes to this with the same one: they are still
            // where they could not get at it. Recording 80's bot went for two zombies in a cave by its
            // shaft by turns, 8 fights in 3.5 minutes, each with no swing, on one bucket of water.
            if (r.stalled) {
              const now = Date.now();
              const left = [r.stalled, ...(r.penned ?? [])].map((e) => {
                const ms = this.stallLeave(e.id, now);
                this.leaveAlone.set(e.id, now + ms);
                return `${e.name} #${e.id} ${Math.round(ms / 1000)} s`;
              });
              log.debug(`fight: could not get at it, nor it at the bot: leaving alone ${left.join(', ')}`);
            }
            // A creeper that went off against the shield is worth a word all the same.
            return ch.target.name === 'creeper' ? r.note : undefined;
          }
          // The string, feathers or pearls it dropped, where it is safe to step over for them.
          if (r.killed) r.note += await lootAfterFight(c, r.targets, () => this.threatsNow()).catch((e: Error) => (log.debug(`lootAfterFight: stopped: ${e.message}`), ''));
          return r.note;
        },
      },
      {
        // In its nook with a roof block over the tunnel gone (an enderman took it) and the enderman
        // away for the moment (one looked at within 4 blocks teleports): put the block back before it
        // comes again. A bot fought one that got in through such a gap, it teleported off, and three
        // seconds later it was back through the same gap, and the bot died at the end of its nook.
        name: 'mend-nook',
        priority: 58,
        urgent: true,
        maxMs: 5000,
        check: () => (nookRoofGap(bot) ? 'a roof block over the nook is gone' : undefined),
        run: async (c) => {
          const sc: SkillContext = { bot, mcData, signal: c.signal, deadline: Date.now() + 4500, log: () => {} };
          const put = await plugRoof(sc);
          return put ? `Put the nook's roof back (${put}).` : undefined;
        },
      },
      {
        // The dragon's breath: 3-4 health a second, so out of it before anything else but lava and air.
        // Up a pillar or tower (nowhere to step) it digs down out of it; the cage skill, building up
        // its tower or breaking bars at the top, digs down itself, and is given longer to.
        name: 'leave-breath',
        priority: 70,
        urgent: true,
        maxMs: 8000,
        check: (s) => {
          // Not only on the ground: a fight's jumps (critical hits) would keep it from ever firing.
          if (s.inLava || !breathAt(bot, 0.6)) {
            this.breathSince = undefined;
            return undefined;
          }
          this.breathSince ??= s.now;
          // The cage skill up its tower digs down out of it itself: a little longer for that.
          if (claimed(bot, 'breath-tower') && s.now - this.breathSince < PILLAR_BREATH_GRACE_MS) return undefined;
          // The dragon fight steps out of it itself: give it a moment before stopping the fight. Not
          // with nowhere to step (the fight's walks find no way there).
          if (claimed(bot, 'breath') && !noStepOff(bot) && s.now - this.breathSince < BREATH_GRACE_MS) return undefined;
          return "standing in the dragon's breath";
        },
        run: (c) => leaveBreath(c),
      },
      {
        // Standing in a fire block burns far faster than being alight; eating there only loses food.
        // Only while alight too: a fire block the server put out and the bot's world still shows (it
        // had punched it) read as fire at full health, and stopped four turns running in 9 s, each
        // one at once (an LLM call each). A real fire sets the bot alight within a tick.
        name: 'leave-fire',
        priority: 65,
        urgent: true,
        maxMs: 5000,
        check: (s) => (s.inLava || s.inWater || !s.onFire || !fireAround(bot).length ? undefined : 'standing in fire'),
        run: async (c) => {
          const note = await leaveFire(c);
          if (fireAround(bot).length) this.cooldown.set('leave-fire', Date.now() + 2000);
          return note;
        },
      },
      {
        // Magma burns half a heart every half second. An action that stops on it, then the eat reflex
        // standing still to eat there, burned a bot from 12 health to 0. Crossing it on a path is
        // fine: only a bot that stays on it (or is low on health) is moved off.
        name: 'hot-floor',
        priority: 60,
        urgent: true,
        maxMs: 6000,
        check: (s) => {
          const under = hotFloor(bot);
          const hot = under && !s.inLava && !s.inWater && s.onGround && !bot.getControlState('sneak') ? under : undefined;
          if (under && !hot && Math.floor(s.now / 1000) !== Math.floor((s.now - TICK_MS) / 1000)) {
            log.debug(`hot-floor: on ${under.name} but held back: inLava=${s.inLava} inWater=${s.inWater} onGround=${s.onGround} sneak=${bot.getControlState('sneak')} health=${s.health}`);
          }
          // Not on it just now: off it for good only after a moment. Each burn (every half second)
          // lifts the bot off the block for a tick or two; a timer that started over then never
          // reached its limit, and a bot burned to death on magma in the reflex tests 2 runs in 9.
          // Crouched on it (see crouchForHeat), it does not burn: the count starts over at once, or the
          // time on it before the crouch fired the reflex at the first tick the crouch was let go.
          if (!hot) {
            if (under && s.onGround && bot.getControlState('sneak')) this.hotSince = undefined;
            else if (this.hotSince !== undefined && s.now - this.hotLastAt > 1500) this.hotSince = undefined;
            return undefined;
          }
          this.hotLastAt = s.now;
          // A fight or a run takes the bot off it anyway; but a mob it can't get at (nor run from)
          // is no reason to stand there burning.
          if (s.engaged.length && this.combatChoice(s)) {
            if (Math.floor(s.now / 1000) !== Math.floor((s.now - TICK_MS) / 1000)) log.debug(`hot-floor: on ${hot.name}, left to fight/flee: engaged=${s.engaged.map((t) => `${t.name}@${t.dist.toFixed(1)}`).join(',')}`);
            return undefined;
          }
          this.hotSince ??= s.now;
          const on = s.now - this.hotSince;
          const moving = (bot as unknown as { pathfinder?: { isMoving(): boolean } }).pathfinder?.isMoving() ?? false;
          if (Math.floor(s.now / 1000) !== Math.floor((s.now - TICK_MS) / 1000)) log.debug(`hot-floor: on ${hot.name} for ${on} ms, moving=${moving}, health=${s.health}`);
          if (on >= 4000 || (on >= 1200 && !moving) || (on >= 400 && s.health <= 8)) return `standing on ${hot.name.replace(/_/g, ' ')}`;
          return undefined;
        },
        run: async (c) => {
          const note = await leaveHotFloor(c);
          if (hotFloor(bot)) this.cooldown.set('hot-floor', Date.now() + 3000);
          this.hotSince = undefined;
          return note;
        },
      },
      {
        name: 'put-out-fire',
        priority: 55,
        urgent: true,
        maxMs: 12_000,
        check: (s) => {
          if (!s.onFire || s.inWater || s.inLava || s.engaged.length) return undefined;
          // Only with water to use: in the Nether a bucket just hisses, and stopping the action
          // for nothing (each time a blaze sets the bot alight) does more harm than the fire.
          if (/nether/.test(String(bot.game?.dimension ?? ''))) return undefined;
          if (!bot.inventory.items().some((i) => i.name === 'water_bucket') && !waterNear()) return undefined;
          return 'on fire';
        },
        run: async (c) => {
          if (await putOutFire(c)) return 'Put out the fire.';
          // No bucket and no water in reach: it burns out by itself; don't hold the bot meanwhile.
          this.cooldown.set('put-out-fire', Date.now() + 5000);
          return undefined;
        },
      },
      {
        name: 'eat',
        priority: 50,
        urgent: true,
        maxMs: 8000,
        check: (s) => {
          // Up on a pillar, out of reach of what is below, or walled in, there is time to eat. A bot
          // walled in by a blaze spawner at 7 health and food 17 (too low to heal) sat there 4½
          // minutes without eating, a blaze by the wall counted as a fight; fed, it healed in 10 s.
          // Not in the dragon's breath (3 health a second): out of it first. A bench bot at 10 health in
          // the edge of the flame stopped the dragon fight to eat there, before the fight's own step out,
          // and went from 12.7 to 3.3 in 2 s.
          if ((s.engaged.length && this.shelter?.type !== 'pillar' && !this.inShelter() && !this.lullToEat(s)) || s.food >= 20 || burningUnderfoot() || breathAt(bot, 0.6)) return undefined;
          // Not while a mob below is hitting it up there (one jumping at a pillar it can just reach, with
          // no room to build higher): hit back from the top first (hit-from-pillar). Recording 45's bot
          // ate twice on a pillar three high under a cave roof while a zombie hit it from 8 to dead.
          if (s.engaged.length && this.onPillar() && this.meleeHitWithin(3000, Math.max(this.shelter!.since, this.pillarRaisedAt), (n) => !REACH_UP.has(n))) return undefined;
          // Under water with the air going: out first (a bot ate at 10 health, its air nearly gone in a
          // flooded pocket, and drowned straight after).
          if (s.headInWater && s.oxygen < 15) return undefined;
          if (s.food <= 6 && hasFood(true)) return `starving (food ${s.food}/20)`;
          // Badly hurt, food goes all the way up: only at 20 (with saturation) does health come back
          // fast, a point every half second, against one every 4 s at 18 or 19, and withering takes
          // one every 2 s. A bot on its pillar at 4 health and food 17 withered away there.
          if (s.health - s.withering <= 10 && s.food < 20 && hasFood(false)) {
            return `low health (${Math.round(s.health)}/20${s.withering ? ', withering' : ''}) and food ${s.food}/20`;
          }
          // Nothing better, and food under 18, where health does not come back at all: rotten flesh or
          // raw chicken (a hunger effect at worst) lifts it to 18 or more, as a player eats it in a
          // pinch. Recording 43's bot sat at 6 health and food 17 by a fortress for 9 minutes with 2
          // rotten flesh in its bag.
          // In cover, up to the 14 the walls wait for: recording 54's bot, walled in by blazes, ate one
          // raw chicken at 7 health, healed to 10.4 as its food fell back to 17, and stood there 5
          // minutes with 6 more in its bag, twice, never at 10 again to eat the next.
          // With a bow and arrows, up to the 16 the window fight waits for (see cover-fight): side run
          // 11's bot, walled in by a blaze spawner with 8 raw chicken, sat 6 minutes at 15.9 health and
          // food 17 with 5 blazes round its walls, too hurt to shoot and too well to eat.
          const hp = s.health - s.withering;
          const bowReady = bot.inventory.items().some((i) => i.name === 'bow' || i.name === 'crossbow') && bot.inventory.items().some((i) => i.name === 'arrow');
          const pinch = this.shelter && this.inShelter() ? hp < (bowReady ? 16 : 14) : hp <= 10;
          if (pinch && s.food < 18 && !hasFood(false) && mildBadFood(bot, mcData)) {
            return `low health (${Math.round(s.health)}/20) and food ${s.food}/20, too low to heal: ${mildBadFood(bot, mcData)!.name} will do`;
          }
          return undefined;
        },
        run: (c, s) => eat(c, s.food <= 6 ? true : s.food < 18 ? 'mild' : false),
      },
      {
        name: 'snack',
        priority: 30,
        urgent: false,
        maxMs: 8000,
        check: (s) => {
          if ((s.engaged.length && !this.inShelter()) || s.food >= 20 || !hasFood(false) || burningUnderfoot() || breathAt(bot, 0.6)) return undefined;
          if (s.food <= 14) return `hungry (food ${s.food}/20)`;
          if (s.health < 18 && s.food < 18) return `healing up (health ${Math.round(s.health)}/20)`;
          return undefined;
        },
        run: (c) => eat(c, false),
      },
      {
        name: 'auto-armor',
        priority: 15,
        urgent: false,
        maxMs: 8000,
        check: (s) => {
          if (s.engaged.length) return undefined;
          const up = armourUpgrades(bot);
          if (up.length) return `better armour to wear: ${up.map((u) => u.item.name).join(', ')}`;
          // A shield carried in the bag goes to the off hand, where a player keeps it, ready for the
          // next fight or archer (see shield-on-pillar).
          if (bot.inventory.slots[45]?.name !== 'shield' && bot.inventory.items().some((i) => i.name === 'shield')) return 'a shield in the bag, none in the off hand';
          return undefined;
        },
        run: async () => {
          const done = await wearBest(bot);
          return done.length ? `Put on ${done.join(', ')}.` : undefined;
        },
      },
      {
        name: 'auto-drop',
        priority: 12,
        urgent: false,
        maxMs: 8000,
        // Not in a shelter: walled in or down a hole, what it throws lands at its feet and comes straight
        // back (a bot in a box by a blaze spawner threw the same 50 soul soil out six times in 12 s).
        check: (s) => (!s.engaged.length && !this.shelter && freeSlots(bot) <= 2 && junk(bot).length ? `inventory almost full (${freeSlots(bot)} free slots)` : undefined),
        run: async (c) => {
          const sc: SkillContext = { bot, mcData, signal: c.signal, deadline: Date.now() + 7000, log: (...a: unknown[]) => log.debug(`auto-drop: ${a.map(String).join(' ')}`) };
          const dropped = await dropJunk(bot, 4, { hole: () => digJunkHole(sc), pile: freeSlots(bot) === 0 });
          if (!dropped.length) this.cooldown.set('auto-drop', Date.now() + 60_000);
          // Picked straight back up (dropped where it could only fall back to the bot): leave it a minute.
          else {
            await sleep(1500, c.signal);
            if (freeSlots(bot) <= 2) this.cooldown.set('auto-drop', Date.now() + 60_000);
          }
          return dropped.length ? `Inventory almost full: dropped ${dropped.join(', ')}.` : undefined;
        },
      },
      {
        name: 'leave-water',
        priority: 40,
        urgent: false,
        maxMs: 30_000,
        check: (s) => (s.headInWater && !s.acting ? 'idle under water' : undefined),
        run: async (c) => {
          // Not getting out (a pool with banks too high to reach, a flooded cave): after three tries in
          // two minutes, leave it to the agent for a while rather than lift the bot to the surface
          // every few seconds. Counted as each try starts: one that ran out of time never got to the
          // count after it, and a bot sat in a flooded cave for three tries of 30 s each.
          const now = Date.now();
          waterTries = [...waterTries.filter((t) => now - t < 120_000), now];
          if (waterTries.length >= 3) {
            this.cooldown.set('leave-water', now + 30_000 + 45_000);
            waterTries = [];
          }
          const note = await leaveWater(c, 'Was under water while idle');
          if (/to dry ground/.test(note)) waterTries = [];
          return note;
        },
      },
      {
        name: 'dig-in',
        priority: 20,
        urgent: false,
        maxMs: 90_000,
        check: (s) => {
          if (!s.paused || this.shelter || s.engaged.length || !s.onGround || s.inWater) return undefined;
          // Not while a zombie could follow the bot into the open hole; fight/flee deal with it first.
          const plan = shelterPlan(bot, mcData, bot.entity.position.floored());
          const need = plan.ok ? holeSafeDistance(bot, plan.cells) : 12;
          if (this.threatsNow().some((t) => t.dist < need)) return undefined;
          return this.host.pauseReason?.() ?? 'usage-limit pause: hiding until it ends';
        },
        run: async (c) => {
          const r = await digIn(c, 'pause');
          this.shelter = r.shelter;
          // One try per pause unless it worked; the cooldown stops retries.
          if (!r.shelter) this.cooldown.set('dig-in', Date.now() + 10 * 60_000);
          return r.note;
        },
      },
      {
        // A window left open in the walls (the window fight cut short by another reflex): shut it
        // before anything else, as blazes shoot in through it (see shutWindow).
        name: 'shut-window',
        priority: 66,
        urgent: true,
        maxMs: 5000,
        check: () => {
          const sh = this.shelter;
          if (!sh?.window || sh.type !== 'box' || ['cover-fight', 'cover-strike'].includes(this.current?.reflex.name ?? '')) return undefined;
          const p = bot.entity.position;
          if (Math.abs(p.x - (sh.origin.x + 0.5)) > 1 || Math.abs(p.z - (sh.origin.z + 0.5)) > 1 || p.y >= sh.cover.y) return undefined;
          return bot.blockAt(sh.window)?.boundingBox === 'block' ? undefined : 'a window in the shelter walls is open';
        },
        run: async (c) => {
          const sh = this.shelter;
          if (!sh) return undefined;
          const note = await shutWindow(c, sh);
          if (sh.window) this.cooldown.set('shut-window', Date.now() + 3000);
          return note;
        },
      },
      {
        // A mob in the shelter with the bot (a blaze that floated into a wall cell left open by a dash
        // for a rod): the walls keep it in with the bot now, and the fight stands down in a shelter.
        // Hit it where it is, sword in hand, as a player does. A stage bot stood in its walls with a
        // blaze in the wall cell beside it and was shot from 20 health to dead in 12 s; mending the
        // cell put nothing in it with the blaze there, three times.
        name: 'evict',
        priority: 68,
        urgent: true,
        maxMs: 12_000,
        check: () => {
          const t = this.mobInShelter();
          if (!t || !this.shelter) return undefined;
          const o = this.shelter.origin;
          const e = t.entity.position;
          return `a ${t.name} in the shelter, ${t.dist.toFixed(1)} blocks off (at ${(e.x - o.x - 0.5).toFixed(1)}, ${(e.z - o.z - 0.5).toFixed(1)} from its middle)`;
        },
        run: async (c) => {
          const weapon = bestWeapon(bot);
          if (weapon && bot.heldItem?.type !== weapon.type) await bot.equip(weapon, 'hand').catch(() => {});
          const cooldown = !weapon ? 300 : weapon.name.endsWith('_axe') ? 1100 : 650;
          const hit = new Map<number, string>();
          const end = Date.now() + 11_000;
          while (Date.now() < end && !c.signal.aborted) {
            const t = this.mobInShelter();
            if (!t) break;
            hit.set(t.entity.id, t.name);
            await bot.lookAt(t.entity.position.offset(0, (t.entity.height ?? 1.8) * 0.6, 0), true);
            bot.attack(t.entity);
            await sleep(cooldown, c.signal);
          }
          const killed = [...hit].filter(([id]) => !bot.entities[id] || !bot.entities[id]!.isValid || isDying(bot.entities[id])).map(([, n]) => n);
          return killed.length ? `Killed ${killed.join(', ')} in the shelter with it (health ${Math.round(bot.health)}/20).` : `Hit ${[...hit.values()].join(', ')} in the shelter (health ${Math.round(bot.health)}/20).`;
        },
      },
      {
        // A box whose walls let fire in: a cell that does not seal (a fortress fence the box was built
        // against, a block a ghast blew out). In a shelter the bot neither runs nor fights, so it was
        // left standing in the fire: one walled in beside a fence window burned to death inside, from
        // 19 health, with no reflex stirring. The open window of a fight from cover is shut-window's.
        name: 'mend-box',
        priority: 65,
        urgent: true,
        maxMs: 10_000,
        check: () => {
          const sh = this.shelter;
          // Not while the walls are being opened on purpose: a window to shoot from, or coming out.
          if (sh?.type !== 'box' || sh.leaving || ['cover-fight', 'cover-strike', 'dig-out'].includes(this.current?.reflex.name ?? '')) return undefined;
          const p = bot.entity.position;
          if (Math.abs(p.x - (sh.origin.x + 0.5)) > 1 || Math.abs(p.z - (sh.origin.z + 0.5)) > 1 || p.y >= sh.cover.y) return undefined;
          const gap = this.boxGaps(sh)[0];
          if (!gap) return undefined;
          // The agent's code stopped by this reflex twice in 2 minutes in the same walls: the code is
          // opening them, whether or not its dig was seen (recording 52's bot, out of food, was sent
          // back to its portal a turn every 30 s for over 10 minutes, each stopped within a second by
          // this reflex over the wall cell north or south of it). The walls are the code's, as when its
          // dig is seen (codeDug).
          if (this.host.isActing()) {
            const key = `${sh.origin.x},${sh.origin.y},${sh.origin.z}`;
            const now = Date.now();
            this.mendStops = this.mendStops.filter((m) => now - m.at < 120_000);
            if (this.mendStops.filter((m) => m.key === key).length >= 2) {
              log.debug(`shelter: the agent's code was stopped twice in 2 minutes to mend the walls at ${sh.origin}: leaving them to it`);
              this.mendStops = [];
              this.shelter = undefined;
              return undefined;
            }
            this.mendGap = key;
          }
          return `the shelter wall at ${gap.x}, ${gap.y}, ${gap.z} lets fire in (${bot.blockAt(gap)?.name ?? 'unloaded'})`;
        },
        run: async (c) => {
          const sh = this.shelter;
          if (!sh) return undefined;
          const gaps = this.boxGaps(sh);
          const names = [...new Set(gaps.map((g) => bot.blockAt(g)?.name ?? '?'))].join(', ');
          let mended = 0;
          for (const g of gaps) if (await sealCell(c, g)) mended++;
          if (mended < gaps.length) this.cooldown.set('mend-box', Date.now() + 5000);
          else sh.sealedAt = Date.now();
          return `Mended the shelter walls at ${sh.origin.x}, ${sh.origin.y}, ${sh.origin.z}: ${mended} of ${gaps.length} cell(s) that let fire in (${names}) (health ${Math.round(bot.health)}/20).`;
        },
      },
      {
        // Walled in with blazes about and a rod lying a few steps off on the same floor (one shot from
        // the window): out for it and back in, at full health (see rodSortie). Urgent, as killBlazes
        // only waits in the walls; and once out, nothing short of the hide gets in its way.
        name: 'rod-sortie',
        priority: 31,
        priorityNow: () => 74,
        urgent: true,
        maxMs: 15_000,
        check: (s) => {
          const sh = this.shelter;
          if (!sh || s.paused || sh.kind !== 'emergency' || sh.type !== 'box' || !this.inShelter()) return undefined;
          if (s.health < SORTIE_NEAR_HEALTH || s.onFire || s.inLava || s.now - sh.since < 3000) return undefined;
          // Nothing out there that walks up and hits (a wither skeleton by the door).
          if (this.threatsNow().some((t) => t.name !== 'blaze' && t.kind !== 'avoid' && t.dist < 10)) return undefined;
          const rod = rodToDashFor(bot, sh);
          if (!rod || (this.dashedFor.get(rod.id) ?? 0) >= 2) return undefined;
          // Full health for one across the floor; one lying a step or two past the wall at what the
          // walls heal it to between blazes (see SORTIE_NEAR_HEALTH).
          if (s.health < 18 && rod.position.xzDistanceTo(sh.origin.offset(0.5, 0, 0.5)) > SORTIE_NEAR) return undefined;
          return `a blaze rod ${Math.round(rod.position.distanceTo(bot.entity.position))} blocks off outside the walls (health ${Math.round(s.health)}/20): out for it and back in`;
        },
        run: async (c) => {
          const sh = this.shelter;
          if (!sh) return undefined;
          const rod = rodToDashFor(bot, sh);
          if (!rod) return undefined;
          this.dashedFor.set(rod.id, (this.dashedFor.get(rod.id) ?? 0) + 1);
          if (this.dashedFor.size > 64) this.dashedFor.delete(this.dashedFor.keys().next().value!);
          const r = await rodSortie(c, sh, rod);
          // Out and could not get back in: those walls are no shelter now.
          if (!r.back) this.shelter = undefined;
          return `Dashed out of the walls at ${sh.origin.x}, ${sh.origin.y}, ${sh.origin.z} for a blaze rod: ${r.note} (health ${Math.round(bot.health)}/20).`;
        },
      },
      {
        // Healed inside its walls with blazes still about: shoot them through a window in the walls,
        // rather than come out to all of them at once (see fightFromCover).
        name: 'cover-fight',
        priority: 30,
        urgent: false,
        maxMs: 70_000,
        check: (s) => {
          const sh = this.shelter;
          if (!sh || s.paused || sh.kind !== 'emergency' || sh.type !== 'box' || !this.inShelter()) return undefined;
          // Through a window: something to shoot with (see coverAmmo).
          if (!coverAmmo(bot, Boolean(sh.perch))) return undefined;
          if (s.health < 16 || s.onFire || s.inLava || s.now - sh.since < 3000) return undefined;
          const threats = this.threatsNow();
          // Blazes and ghasts (see coverTargets) only: anything on the ground walks up to the window and
          // hits through it.
          const targets = coverTargets(bot, Boolean(sh.perch));
          // Not a tiny or small magma cube: one hit, if it comes to the window (see smallCube).
          if (!targets.length) return undefined;
          // Within 10 blocks: the fight shuts the window for one within 8 (see fightFromCover), and
          // opens none for one about to come that close. Further off they kept it shut: recording 72's
          // bot, at full health in walls on a bridge 8 blocks from a spawner for 15 minutes (taken
          // down and put up again five times), with a bow and 25 arrows, opened no window while 3
          // blazes became 15; its world saved halfway through had a skeleton 12 blocks off, a hoglin
          // 10.5 and a wither skeleton 14.
          const walker = threats.find((t) => !FIREBALLERS.has(t.name) && t.kind !== 'avoid' && t.dist < COVER_WALKER && !smallCube(t.entity) && !belowPillarWalls(bot, sh, t));
          if (walker) {
            if (s.now - this.coverHeldNoted > 20_000) {
              this.coverHeldNoted = s.now;
              log.debug(`cover-fight: no window with a ${walker.name} ${walker.dist.toFixed(1)} blocks off (${targets.length} blazes or ghasts about)`);
            }
            return undefined;
          }
          const blazes = targets.filter((e) => e.name === 'blaze').length;
          const ghasts = targets.length - blazes;
          const what = [blazes ? `${blazes} blaze${blazes === 1 ? '' : 's'}` : '', ghasts ? `${ghasts} ghast${ghasts === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ');
          return `healed (${Math.round(s.health)}/20) with ${what} about: shooting from a window in the walls`;
        },
        run: async (c) => {
          const sh = this.shelter;
          if (!sh) return undefined;
          const note = await fightFromCover(c, sh, 60_000, () => this.threatsNow().filter((t) => !belowPillarWalls(bot, sh, t)).map((t) => t.entity));
          // Closed to heal: a few seconds before opening up again. None in view from it: let the
          // walls come down as usual rather than open windows again at once.
          if (/closed the window/.test(note)) this.cooldown.set('cover-fight', Date.now() + 5000);
          if (/no blaze or ghast in view|No windows/.test(note)) this.cooldown.set('cover-fight', Date.now() + 120_000);
          return note;
        },
      },
      {
        // No bow: from inside its walls, hit each blaze that comes within reach of them through a
        // window opened at it, and shut it again (see strikeFromCover).
        name: 'cover-strike',
        priority: 30,
        urgent: false,
        maxMs: 70_000,
        check: (s) => {
          const sh = this.shelter;
          if (!sh || s.paused || sh.kind !== 'emergency' || sh.type !== 'box' || !this.inShelter()) return undefined;
          // With a bow and arrows (or snowballs in perch walls: see coverAmmo), cover-fight shoots
          // them, and hits the ones in reach too.
          if (coverAmmo(bot, Boolean(sh.perch))) return undefined;
          if (!bestWeapon(bot) || s.health < 12 || (s.onFire && s.health < 14) || s.inLava || s.now - sh.since < 2000) return undefined;
          // No window with no block to shut it again: a camp bot out of blocks opened three at blazes
          // in reach and shut none of them, and burned to death in its walls (see strikeFromCover).
          if (!coverItem(bot, this.mcData)) return undefined;
          // Not a tiny or small magma cube (see smallCube): that is hit through a window too.
          const walker = this.threatsNow().find((t) => !FIREBALLERS.has(t.name) && t.kind !== 'avoid' && t.dist < COVER_WALKER && !smallCube(t.entity) && !belowPillarWalls(bot, sh, t));
          const t = strikeTarget(bot, sh);
          if (!t) return undefined;
          if (walker) {
            if (s.now - this.strikeHeldSaid > 30_000) {
              this.strikeHeldSaid = s.now;
              log.debug(`cover-strike: a ${t.e.name} in reach of the walls, windows kept shut for a ${walker.name} ${walker.dist.toFixed(1)} blocks off`);
            }
            return undefined;
          }
          return `a ${t.e.name} ${t.e.position.distanceTo(bot.entity.position).toFixed(1)} blocks off, in reach of the walls (health ${Math.round(s.health)}/20): hitting it through a window`;
        },
        run: async (c) => {
          const sh = this.shelter;
          if (!sh) return undefined;
          const note = await strikeFromCover(c, sh, 60_000, () => this.threatsNow().filter((t) => !belowPillarWalls(bot, sh, t)).map((t) => t.entity));
          if (/no blaze within/.test(note)) this.cooldown.set('cover-strike', Date.now() + 5000);
          return note;
        },
      },
      {
        name: 'dig-out',
        priority: 25,
        // Down off a pillar from a ghast or a blaze in sight (see run): not stopped for a bite. Eat
        // took over 2 s into the get-down in the pillar-ghast check, left the bot on a stub of its
        // pillar with its shelter gone, and nothing got it into cover in the 45 s after.
        priorityNow: () => (this.downForShooter ? 55 : 25),
        urgent: false,
        maxMs: 45_000,
        check: (s) => {
          const sh = this.shelter;
          if (!sh || s.paused) return undefined;
          if (sh.kind === 'pause') return 'pause is over';
          // Camp walls by a spawner (see campWalls): up while blazes come, however healed.
          if (sh.camp && this.campHolds(s.now)) return undefined;
          // Up a pillar in the Nether with a ghast or a blaze in sight of it: nothing up there stops a
          // fireball, and a fire on a pillar can't be stepped out of. Down, then into cover on the ground
          // (see run), unless mobs that hit are still at its foot. Recording 40's bot, up a pillar at 3
          // health after an enderman, had eaten back to 9 in 30 s when a ghast set it alight up there:
          // burned to death 6 s later. The pillar-ghast scenario dies the same way without this.
          if (sh.type === 'pillar' && /nether/.test(String(this.bot.game?.dimension ?? ''))) {
            const at = this.bot.entity.position;
            const shooter = Object.values(this.bot.entities).find(
              (e) => ((e.name === 'ghast' && e.position.distanceTo(at) <= 64) || (e.name === 'blaze' && e.position.distanceTo(at) <= 32)) && canSee(this.bot, e),
            );
            // Nor with angry zombified piglins about (see pigsAbout): walls on top instead (pillarBlaze).
            const below = this.threatsNow().some((t) => t.kind === 'melee' && !FIREBALLERS.has(t.name) && t.dist < 6) || this.pigsAbout();
            if (shooter && !below) return `a ${shooter.name} ${Math.round(shooter.position.distanceTo(at))} blocks off sees the pillar: down to cover`;
          }
          // Getting down or out takes a few seconds; zombies circling at 6 blocks are back by then.
          // After 90 s come out anyway, but not at night still badly hurt (no food to heal with).
          // Nor in the Nether with nothing to eat and food under 18: no day comes there, health never
          // will, and staying in only waits; out, it can go back through the portal for food. Today
          // mineflayer reads the Nether's time as day anyway (a 26.1 server sends it no clock for
          // it), so this only keeps it so if that changes.
          const waited = s.now - sh.since > 90_000;
          const hopeless = s.food < 18 && !hasFood(false) && !mildBadFood(this.bot, this.mcData) && /nether/.test(String(this.bot.game?.dimension ?? ''));
          const recovered = s.health >= 14 || (waited && (s.health >= 8 || this.bot.time.isDay || hopeless));
          // A polar bear or wolf next to the shelter only attacks if provoked, but a bot coming down
          // at 3 health can't take the one hit if it is.
          // Archers are no reason to stay in, but blazes and ghasts shoot from 20 blocks: walls that
          // came down at once (they count as ranged) only gave them their shots back.
          // Nor at 20 blocks: they shoot from much further than that (as far as they can see), and blazes
          // that lose sight of a bot in its walls hover about 20 to 23 blocks off; walls taken down
          // with three of them there were walls given up for nothing. Any within 32, seen or not.
          const me = this.bot.entity.position;
          const flyers = Object.values(this.bot.entities).some((e) => FIREBALLERS.has(e.name ?? '') && e.position.distanceTo(me) <= 32);
          // Walls on a perch one block wide: not down while a ghast is within 64 blocks or a blaze within
          // 32, seen or not (the walls hide them), for up to 3 minutes. Down, the bot stands on the perch
          // again in their sight. A stage bot on a bridge one wide had its walls taken down at full
          // health 30 s after they went up, a ghast 23 blocks off; it was hit a second later and fell
          // 38 blocks into the lava.
          // And not the moment the last one is past 64 blocks: recording 55's came down 4 to 27 s after
          // they went up, five times in 3.5 minutes, a ghast hovering 41 to 64 blocks off; the hide put
          // them up again each time it came back in, and the agent's turns got nowhere. Kept 20 s after
          // one was last within range.
          // Walls on top of its pillar against a blaze (see pillarBlaze) likewise: down, the bot is up
          // there in its sight again, and walled in again at the cost of the blocks that fell.
          const held = sh.perch || Boolean(sh.pillar);
          if (held && this.perchShooterNear()) this.perchShooterAt = s.now;
          if (held && s.now - sh.since < 180_000 && s.now - this.perchShooterAt < 20_000) return undefined;
          const clear =
            !flyers &&
            this.threatsNow().every((t) => t.dist > 8 || t.kind === 'ranged' || t.kind === 'avoid') &&
            (s.health >= 14 || !heavyNeutralNear(this.bot, 8));
          // But at 6 health or less two arrows kill: a bot with no food climbed out at 2 health in the
          // day with a skeleton about and was running from it again at once. Wait for the archer to go
          // or burn (up to five minutes in all), as a player does.
          // Gone means gone a while: none within 24 blocks for 20 s. Recording 42's bot, in its hole at
          // 3 health with no food, had a skeleton within 16 at one check and none 5 s later; it climbed
          // out and was shot dead 16 s after, the skeleton 5 to 7 blocks off.
          const archer = this.threatsNow().find((t) => t.kind === 'ranged' && !FIREBALLERS.has(t.name) && t.dist <= 24);
          if (archer) this.archerSeenAt = s.now;
          // Nor, at any health, out of a hole dug because it could not run from the arrows: out, it is
          // where it was, shot at with nowhere to go (a test bot dug in at full health and was out
          // again at once, the skeletons on the rim more than 8 blocks off, past the 8 counted as close).
          const archerNear = (s.health <= 6 || Boolean(sh.archers)) && s.now - sh.since < 300_000 && (archer !== undefined || s.now - this.archerSeenAt < 20_000);
          if (recovered && clear && archerNear && Math.floor(s.now / 10_000) !== Math.floor((s.now - TICK_MS) / 10_000)) {
            log.debug(`dig-out: staying in at health ${Math.round(s.health)}: ${archer ? `a ${archer.name} ${Math.round(archer.dist)} blocks off` : `an archer about ${Math.round((s.now - this.archerSeenAt) / 1000)} s ago`}`);
          }
          if (recovered && clear && !archerNear) return `safe to come out (${Math.round(s.health)}/20)`;
          // Mobs that won't leave: at full health, come out and let fight/flee deal with them. Not
          // off a pillar with wither skeletons round it to shoot: down among them is what it went up
          // from (a test bot came down to three at full health, and they came at it again).
          // With a crowd of blazes round walls or over a hole, not for 90 s: the agent's next turn, 20 s
          // in (see waitForCalm), tunnels off through the rock (slipAway). A stage bot came out of its
          // walls at full health twice in a minute to 3 or 4 blazes, dug in, came out of the hole to 7
          // blazes and a skeleton, ran into wither skeletons, and died among them. Wither skeletons
          // count with the blazes: recording 55's bot took its walls down at 19 health 30 s after they
          // went up, 2 blazes and 2 wither skeletons outside, went from 19.7 to 6 in 3 s, and was
          // dead 14 s later.
          const crowd = (sh.type === 'box' || sh.type === 'hole') && this.blazeCrowd();
          // Camp walls by a spawner past their time (see campHolds) with a crowd still outside: not
          // opened on them at all. The agent's next turn goes off from them under cover (killBlazes:
          // slipAway, coveredWay). Side run 4's bot, with 6 rods from its camp walls, had them taken
          // down at full health the moment their 8 minutes were up, 8 blazes and a wither skeleton
          // round them, and was dead 9 s later with all 6.
          if (sh.camp && crowd) return undefined;
          // Walls on top of its pillar against an archer (see pillarArcher) come down once healed, archer
          // or not: on the pillar again at 18 health it comes down to see to the archer (onlyShotAt), as
          // a bot with a shield does, rather than sit out the archer's five minutes in its walls.
          if (s.health >= 18 && s.now - sh.since > (crowd ? 90_000 : 30_000) && !(sh.type === 'pillar' && this.pillarShots(s.now).length) && !(sh.archers && archerNear && !sh.pillar)) return `healed up (${Math.round(s.health)}/20); mobs still around`;
          return undefined;
        },
        run: async (c, _s, reason) => {
          const sh = this.shelter!;
          // Moved away since (a fight, a death): nothing to undo.
          if (c.bot.entity.position.distanceTo(sh.cover) > 6) {
            this.shelter = undefined;
            return undefined;
          }
          sh.leaving = true;
          this.downForShooter = sh.type === 'pillar' && /sees the pillar/.test(reason ?? '');
          let next: typeof this.shelter;
          try {
            const out = await digOut(c, sh);
            // Walls on top of its pillar: on the pillar again, its reflexes as before (see pillarBlaze).
            if (sh.pillar && c.bot.entity.position.y >= sh.pillar.cover.y + 0.9 && c.bot.entity.position.distanceTo(sh.origin.offset(0.5, 0, 0.5)) < 1) {
              next = sh.pillar;
              return out;
            }
            // Down off a pillar in view of a ghast or a blaze, still hurt: into cover on the ground at
            // once, a hole first (a ghast's fireball blows walls apart), else walls and a roof. A ghast
            // 40 blocks off is no threat to the hide reflex, which looks 24 blocks round.
            if (/sees the pillar/.test(reason ?? '') && c.bot.health < 16) {
              const feet = feetCell(c.bot);
              const r = shelterPlan(c.bot, this.mcData, feet).ok
                ? await digIn(c, 'emergency')
                : boxPlan(c.bot, this.mcData, feet).ok
                  ? await boxIn(c, 'emergency')
                  : undefined;
              if (r?.shelter) {
                next = r.shelter;
                return `${out} / ${r.note}`;
              }
            }
            return out;
          } finally {
            // Still on top when the get-down ended (stopped by another reflex, or no way down found):
            // the pillar is its shelter still, and its reflexes (the shield, hits from the top) with it.
            // Cleared, the bot stood up there with none of them (see gettingDown).
            const p = c.bot.entity.position;
            const onTop = sh.type === 'pillar' && Math.abs(p.x - (sh.cover.x + 0.5)) < 1 && Math.abs(p.z - (sh.cover.z + 0.5)) < 1 && p.y >= sh.cover.y + 0.9;
            if (!next && onTop && this.shelter === sh && c.bot.blockAt(sh.cover)?.boundingBox === 'block') {
              sh.leaving = false;
              next = sh;
              if (!this.downForShooter) this.cooldown.set('dig-out', Date.now() + 10_000);
              log.debug(`dig-out: still on the pillar at ${sh.origin.x} ${sh.origin.y} ${sh.origin.z}; it stays the shelter`);
            }
            this.shelter = next;
            this.downForShooter = false;
          }
        },
      },
    ];
  }
}
