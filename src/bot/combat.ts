// Critical hits, the way players land them: jump just before the weapon has recharged, and the hit
// lands on the way down for half as much damage again. mineflayer-pvp times the swings to the
// weapon's cooldown (and raises the shield between them); this only adds the jump.

import type { Bot } from 'mineflayer';
import type { Entity } from 'prismarine-entity';
import type { Vec3 } from 'vec3';

/**
 * While a fight chases its target (mineflayer-pvp follows it with the pathfinder), no digging, no
 * towers and no blocks put down on the way: each takes the sword out of the hand for a pickaxe or a
 * block, and the next swings land with that. A benchmark bot in a soul sand valley at 12 health went
 * after a skeleton and two magma cubes over uneven ground, holding netherrack, soul sand or a pickaxe
 * in 14 of its last 40 fight ticks, and was killed. Recording 60's fights held something else in 74
 * of 592. Returns a function that puts the walk's ways back; only those still as set here, and only
 * when the last fight holding them ends (a walk cut off by the fight puts back its own).
 */
const NO_BLOCKS: number[] = [];
const chaseHolds = new WeakMap<object, { n: number; canDig: boolean; towers: boolean; blocks: number[] }>();
export function holdChaseMoves(bot: Bot): () => void {
  const m = (bot as unknown as { pathfinder?: { movements?: { canDig: boolean; allow1by1towers: boolean; scafoldingBlocks: number[] } } }).pathfinder?.movements;
  if (!m) return () => {};
  let h = chaseHolds.get(m);
  if (!h) {
    h = { n: 0, canDig: m.canDig, towers: m.allow1by1towers, blocks: m.scafoldingBlocks };
    chaseHolds.set(m, h);
  }
  const held = h;
  held.n++;
  m.canDig = false;
  m.allow1by1towers = false;
  m.scafoldingBlocks = NO_BLOCKS;
  let done = false;
  return () => {
    if (done) return;
    done = true;
    if (--held.n > 0) return;
    chaseHolds.delete(m);
    if (m.canDig === false) m.canDig = held.canDig;
    if (m.allow1by1towers === false) m.allow1by1towers = held.towers;
    if (m.scafoldingBlocks === NO_BLOCKS) m.scafoldingBlocks = held.blocks;
  };
}

/**
 * mineflayer-pvp's chase goal (a GoalFollow) is aimed at the cell the target stood in, and moves on
 * only when the target goes more than its range (2) from there. A mob knocked back a block or two
 * by a hit that then stands still (a drowned throwing tridents, a skeleton) is left out of sword
 * reach with the goal met: the trident-shore check's bot stood 18 s 3.8 blocks from one on the
 * beach, one swing in all, while its tridents took it from 20 health to 8. True when the bot is
 * standing still under such a goal, the target past `reach` and out of the goal's cell.
 */
export function staleChase(bot: Bot, target: Entity, reach = 3.5): boolean {
  const pf = (bot as unknown as { pathfinder?: { goal?: unknown; isMoving?: () => boolean } }).pathfinder;
  const g = pf?.goal as { entity?: Entity; x?: number; y?: number; z?: number; rangeSq?: number } | null | undefined;
  if (!g || g.entity !== target || typeof g.rangeSq !== 'number' || pf?.isMoving?.()) return false;
  const p = target.position.floored();
  if (p.x === g.x && p.y === g.y && p.z === g.z) return false;
  return target.position.distanceTo(bot.entity.position) > reach;
}

/** Ticks from the jump to the hit: the bot is past the top of the jump and falling by then. */
const LEAD_TICKS = [7, 8, 9];

/** Jump for critical hits while mineflayer-pvp fights. Returns a function that stops it. */
export function startCriticalHits(bot: Bot): () => void {
  let jumping = false;
  const tick = () => {
    const pvp = (bot as unknown as { pvp?: { target?: { position: { distanceTo(p: unknown): number } }; timeToNextAttack?: number } }).pvp;
    const target = pvp?.target;
    const ticks = pvp?.timeToNextAttack;
    if (jumping || !target || typeof ticks !== 'number' || !LEAD_TICKS.includes(ticks)) return;
    const e = bot.entity as unknown as { onGround: boolean; isInWater?: boolean; isInLava?: boolean };
    if (!e.onGround || e.isInWater || e.isInLava) return;
    if (target.position.distanceTo(bot.entity.position) > 3.4) return;
    // Room to jump: nothing solid above the head.
    if (bot.blockAt(bot.entity.position.offset(0, 2.1, 0))?.boundingBox === 'block') return;
    // Not where a jump could carry it into lava or off an edge.
    if (riskyFooting(bot) || dropNear(bot, bot.entity.position.floored())) return;
    jumping = true;
    bot.setControlState('jump', true);
    setTimeout(() => {
      bot.setControlState('jump', false);
      jumping = false;
    }, 80);
  };
  bot.on('physicsTick', tick);
  return () => {
    bot.removeListener('physicsTick', tick);
    if (jumping) bot.setControlState('jump', false);
  };
}

/** Lava within 3 blocks, or a drop of 3 or more under or beside the bot: no jumping or chasing here. */
export function riskyFooting(bot: Bot): boolean {
  return riskyAt(bot, bot.entity.position.floored());
}

/** riskyFooting for a spot the bot could stand at (its feet block). */
export function riskyAt(bot: Bot, feet: Vec3): boolean {
  return lavaNear(bot, feet) || cliffEdge(bot, feet, 3);
}

/** Lava within 3 blocks of a feet block, from 2 below to 1 above. */
export function lavaNear(bot: Bot, feet: Vec3): boolean {
  for (let dx = -3; dx <= 3; dx++) {
    for (let dz = -3; dz <= 3; dz++) {
      for (let dy = -2; dy <= 1; dy++) {
        if (bot.blockAt(feet.offset(dx, dy, dz))?.name === 'lava') return true;
      }
    }
  }
  return false;
}

/**
 * A drop of `depth` blocks or more under the bot's feet block or any of the eight beside it: standing
 * there, one knock-back is a fall (an enderman knocked a bot off a ledge 50 blocks up in the Nether).
 */
export function cliffEdge(bot: Bot, feet: Vec3, depth = 4): boolean {
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      if ((dx || dz) && bot.blockAt(feet.offset(dx, 0, dz))?.boundingBox !== 'empty') continue; // a wall: nothing to fall into
      let open = 0;
      for (let dy = -1; dy >= -depth; dy--) {
        const b = bot.blockAt(feet.offset(dx, dy, dz));
        if (b?.boundingBox !== 'empty' || b.name === 'water') break;
        open++;
      }
      if (open === depth) return true;
    }
  }
  return false;
}

/**
 * A drop of `depth` or more within `r` blocks across of the feet block (cells with a wall at feet
 * level left out): too near an edge to jump for a critical hit. A knock-back's 0.4 blocks a tick
 * fades to nothing in under a block on the ground, but in the air, through a jump's dozen ticks, it
 * carries about three. A bot holding ground against two wither skeletons on a floor 15 blocks up,
 * jumping for critical hits with its shield up, was hit 3 blocks from the edge and went over it 2 s
 * later, a critical hit's jump the last thing logged; it fell to 8 health among magma cubes, which
 * killed it.
 */
export function dropNear(bot: Bot, feet: Vec3, r = 3, depth = 3): boolean {
  for (let dx = -r; dx <= r; dx++) {
    for (let dz = -r; dz <= r; dz++) {
      if ((dx || dz) && bot.blockAt(feet.offset(dx, 0, dz))?.boundingBox !== 'empty') continue;
      let open = 0;
      for (let dy = -1; dy >= -depth; dy--) {
        const b = bot.blockAt(feet.offset(dx, dy, dz));
        if (b?.boundingBox !== 'empty' || b.name === 'water') break;
        open++;
      }
      if (open === depth) return true;
    }
  }
  return false;
}

/**
 * Open air under the feet block, or beside it, down to lava `depth` or more blocks below (scanning up
 * to `scan` blocks): a slip, a knock-back or a bad step there is a fall into lava. Vines and the like
 * count as air. A bot crossing a huge warped fungus's cap 23 blocks over the Nether's lava sea
 * stepped into a gap in it and fell in.
 */
export function lavaDropEdge(bot: Bot, feet: Vec3, depth = 3, scan = 48): boolean {
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      if ((dx || dz) && bot.blockAt(feet.offset(dx, 0, dz))?.boundingBox !== 'empty') continue;
      let open = 0;
      for (let dy = -1; dy >= -scan; dy--) {
        const b = bot.blockAt(feet.offset(dx, dy, dz));
        if (!b) break;
        if (b.name === 'lava') {
          if (open >= depth) return true;
          break;
        }
        if (b.boundingBox !== 'empty' || b.name === 'water') break;
        open++;
      }
    }
  }
  return false;
}

const FLYERS = new Set(['blaze', 'ghast', 'phantom', 'vex', 'bee', 'allay', 'breeze']);

export function isFlyer(e: { name?: string }): boolean {
  return FLYERS.has(e.name ?? '');
}

/**
 * Which way to face, seen from above, to block the most arrows from a mob in the direction (dx, dz),
 * as a unit vector (x, z). The game takes an arrow on the shield when the point where it entered the
 * player's box is within 90 degrees of where the head points: not where it was shot from. The box is
 * square, so an arrow from off its axes can enter the side face behind its middle, and that one gets
 * through with the head turned straight at the archer: a test bot on its pillar, facing a crossbow
 * piglin 20 degrees off the box's axis, took one bolt in four through its raised shield. Faced along
 * the box's diagonal on the archer's side, both faces an arrow from that side can enter are covered,
 * end to end. Arrows go up to 10 degrees astray, so from an archer near an axis some come in from the
 * other side of it and get through the face there; facing the archer instead lets through the back
 * half of the side face on both sides, as many or more. Only right on an axis is it the archer.
 */
export function shieldFacing(dx: number, dz: number): { x: number; z: number } {
  if (Math.abs(dx) < 1e-6 || Math.abs(dz) < 1e-6) {
    const l = Math.hypot(dx, dz) || 1;
    return { x: dx / l, z: dz / l };
  }
  return { x: Math.sign(dx) * Math.SQRT1_2, z: Math.sign(dz) * Math.SQRT1_2 };
}

/**
 * The shield, the way a player holds it against a blaze or a ghast: raised and facing it while
 * standing (a raised shield takes the fireballs, fire and all), lowered for each swing and while
 * walking, since the bot walks at a crouch with it up.
 */
export class ShieldGuard {
  private up = false;
  constructor(private readonly bot: Bot) {}

  private has(): boolean {
    return this.bot.inventory.slots[45]?.name === 'shield';
  }

  /**
   * Face the mob with the shield raised. With `arrows`, against a mob shooting from where it stands,
   * turned the way that blocks the most of its arrows (see shieldFacing), still looking at it.
   */
  raise(target: { position: Vec3; height?: number }, arrows = false): void {
    if (!this.has()) return;
    const mid = target.position.offset(0, (target.height ?? 1) / 2, 0);
    if (arrows) {
      const eye = this.bot.entity.position.offset(0, (this.bot.entity as unknown as { eyeHeight?: number }).eyeHeight ?? 1.62, 0);
      const f = shieldFacing(mid.x - eye.x, mid.z - eye.z);
      const pitch = Math.atan2(mid.y - eye.y, Math.hypot(mid.x - eye.x, mid.z - eye.z));
      void this.bot.look(Math.atan2(-f.x, -f.z), pitch, true).catch(() => {});
    } else void this.bot.lookAt(mid, true).catch(() => {});
    if (!this.up) {
      this.bot.activateItem(true);
      this.up = true;
    }
  }

  lower(): void {
    if (!this.up) return;
    this.up = false;
    try {
      this.bot.deactivateItem();
    } catch {
      /* not connected */
    }
  }
}

/**
 * mineflayer-pvp swings on a tick counter that stops for good when one of its swings fails part-way
 * (the counter is left below zero and is only reset by a new target), and it swings only on physics
 * ticks, from its own idea of the target. Watch for swings, its own and those the caller makes by hand
 * (swung()); when the mob has been in reach for a second and none has come for 1.5 s, hit it by hand
 * and restart the counter. One wither skeleton killed a bot in iron armour by a blaze spawner while
 * mineflayer-pvp swung once in 12 s and this watch, which then waited for mineflayer-pvp to have a
 * target, never stepped in.
 */
export class PvpWatch {
  private last = Date.now();
  private reachSince?: number;
  stalls = 0;
  /** Swings mineflayer-pvp made since the watch started. */
  pvpSwings = 0;
  private readonly onSwing = () => {
    this.last = Date.now();
    this.pvpSwings++;
  };

  constructor(private readonly bot: Bot) {
    (bot as unknown as NodeJS.EventEmitter).on('attackedTarget', this.onSwing);
  }

  /** Call when (re)starting mineflayer-pvp on a target. */
  started(): void {
    this.last = Date.now();
  }

  /** Call after hitting the target by hand. */
  swung(): void {
    this.last = Date.now();
  }

  /** Swing by hand if no swing has come for a while with the target in reach. Returns true if it did. */
  async check(target: { position: Vec3; height?: number }): Promise<boolean> {
    const pvp = (this.bot as unknown as { pvp?: { target?: unknown; timeToNextAttack?: number } }).pvp;
    const mid = target.position.offset(0, (target.height ?? 1) / 2, 0);
    if (this.bot.entity.position.offset(0, 1.62, 0).distanceTo(mid) > 3) {
      this.reachSince = undefined;
      return false;
    }
    // In reach for a second (it swings on the next tick once a chase ends) and no swing for 1.5 s.
    this.reachSince ??= Date.now();
    if (Date.now() - this.reachSince < 1000 || Date.now() - this.last < 1500) return false;
    this.last = Date.now();
    this.stalls++;
    await this.bot.lookAt(mid, true).catch(() => {});
    this.bot.attack(target as Entity);
    // About a sword's recharge before its next swing.
    if (pvp?.target) pvp.timeToNextAttack = 12;
    return true;
  }

  /** What mineflayer-pvp is doing, for a debug line. */
  state(): string {
    const pvp = (this.bot as unknown as { pvp?: { target?: { id?: number }; timeToNextAttack?: number } }).pvp;
    return `pvp ${pvp?.target ? `#${pvp.target.id} next ${pvp.timeToNextAttack}` : 'idle'}, ${this.pvpSwings} pvp swings, last swing ${((Date.now() - this.last) / 1000).toFixed(1)}s ago`;
  }

  dispose(): void {
    (this.bot as unknown as NodeJS.EventEmitter).removeListener('attackedTarget', this.onSwing);
  }
}

/** How far below its own feet a floor may be for the bot to follow a flyer down to it. */
const MAX_CHASE_DROP = 5;

/**
 * A flying mob over lava, the void or a long drop: chasing it walks the bot off an edge. A floor a few
 * blocks down (a fortress spawner room below the stairs) is fine: the pathfinder steps or digs down.
 */
export function unsafeToChase(bot: Bot, target: { name?: string; position: { x: number; y: number; z: number } }): boolean {
  if (!FLYERS.has(target.name ?? '')) return false;
  const base = bot.entity.position.floored();
  const tx = Math.floor(target.position.x);
  const tz = Math.floor(target.position.z);
  // What lies under it, from its height down to a little below the bot.
  for (let y = Math.floor(target.position.y); y >= base.y - MAX_CHASE_DROP - 1; y--) {
    const b = bot.blockAt(base.offset(tx - base.x, y - base.y, tz - base.z));
    if (!b) return true;
    if (b.name === 'lava') return true;
    if (b.boundingBox === 'block') return y < base.y - MAX_CHASE_DROP;
  }
  return true;
}

/**
 * Where to stand to hit a flyer that can't be chased: a safe spot (as safeFooting) within 4 blocks
 * of the point under it and no more than 5 below or 2 above the bot, the one whose eyes are nearest
 * to it. A player steps under a blaze rather than watching it from across the room.
 */
export function standNear(bot: Bot, target: { position: Vec3; height?: number }): Vec3 | undefined {
  const base = bot.entity.position.floored();
  const aim = target.position.offset(0, (target.height ?? 1.8) / 2, 0);
  const tx = Math.floor(target.position.x);
  const tz = Math.floor(target.position.z);
  let best: Vec3 | undefined;
  let bestD = Infinity;
  for (let dx = -4; dx <= 4; dx++) {
    for (let dz = -4; dz <= 4; dz++) {
      for (let dy = -MAX_CHASE_DROP; dy <= 2; dy++) {
        const p = base.offset(tx - base.x + dx, dy, tz - base.z + dz);
        const d = p.offset(0.5, 1.62, 0.5).distanceTo(aim);
        if (d >= bestD) continue;
        if (bot.blockAt(p)?.boundingBox !== 'empty' || bot.blockAt(p.offset(0, 1, 0))?.boundingBox !== 'empty') continue;
        const floor = bot.blockAt(p.offset(0, -1, 0));
        if (floor?.boundingBox !== 'block' || floor.name === 'magma_block') continue;
        if (riskyAt(bot, p)) continue;
        best = p;
        bestD = d;
      }
    }
  }
  return best;
}

/** Is the line from `eye` to `aim` clear of blocks? */
export function clearShot(bot: Bot, eye: Vec3, aim: Vec3): boolean {
  const dist = eye.distanceTo(aim);
  if (dist < 1) return true;
  try {
    const hit = (bot.world as unknown as { raycast: (from: Vec3, dir: Vec3, range: number) => unknown }).raycast(eye, aim.minus(eye).normalize(), dist);
    return !hit;
  } catch {
    return false;
  }
}

/**
 * In sight for a shot from `eye`: the ray to its upper body (where the senses look) or to its middle
 * (where the arrow is aimed) is clear. The fight and the spot to fight from both go by this: when
 * they went by different heights and eyes, a spot "in sight" was the one the bot stood on, it saw
 * nothing from there, and stood 25 s by a blaze 3.4 blocks off without a shot or a step.
 */
export function shotInSight(bot: Bot, eye: Vec3, target: { position: Vec3; height?: number }): boolean {
  const h = target.height ?? 1.8;
  return clearShot(bot, eye, target.position.offset(0, h * 0.8, 0)) || clearShot(bot, eye, target.position.offset(0, h * 0.5, 0));
}

/**
 * A spot within `radius` of the bot, on firm ground away from lava and edges, from which the target
 * is in plain sight: the nearest to the bot, or undefined (its own block judged from its eye, which is
 * rarely in the middle). A blaze over the lava behind a fortress wall can't be shot from where the
 * bot stands, and it won't come round (one bot stood 20 s at a time facing a wall, shield up, with a
 * bow and 64 arrows).
 */
export function vantage(bot: Bot, target: { position: Vec3; height?: number }, radius = 6): Vec3 | undefined {
  const base = bot.entity.position.floored();
  let best: Vec3 | undefined;
  let bestD = Infinity;
  for (let dx = -radius; dx <= radius; dx++) {
    for (let dz = -radius; dz <= radius; dz++) {
      for (let dy = -2; dy <= 2; dy++) {
        const p = base.offset(dx, dy, dz);
        const d = Math.abs(dx) + Math.abs(dz) + 2 * Math.abs(dy);
        if (d >= bestD) continue;
        if (bot.blockAt(p)?.boundingBox !== 'empty' || bot.blockAt(p.offset(0, 1, 0))?.boundingBox !== 'empty') continue;
        const floor = bot.blockAt(p.offset(0, -1, 0));
        if (floor?.boundingBox !== 'block' || floor.name === 'magma_block') continue;
        if (riskyAt(bot, p)) continue;
        const eye = p.equals(base) ? bot.entity.position.offset(0, 1.62, 0) : p.offset(0.5, 1.62, 0.5);
        if (!shotInSight(bot, eye, target)) continue;
        best = p;
        bestD = d;
      }
    }
  }
  return best;
}

/**
 * The nearest spot within `radius` where a fight won't end in lava or over an edge: standable, room
 * for the body, no lava within 3 blocks and no deep drop beside it. Undefined if there is none.
 */
export function safeFooting(bot: Bot, radius = 5): Vec3 | undefined {
  const base = bot.entity.position.floored();
  let best: Vec3 | undefined;
  let bestD = Infinity;
  for (let dx = -radius; dx <= radius; dx++) {
    for (let dz = -radius; dz <= radius; dz++) {
      for (let dy = -1; dy <= 1; dy++) {
        const p = base.offset(dx, dy, dz);
        const d = p.distanceTo(base);
        if (d >= bestD) continue;
        if (bot.blockAt(p)?.boundingBox !== 'empty' || bot.blockAt(p.offset(0, 1, 0))?.boundingBox !== 'empty') continue;
        const floor = bot.blockAt(p.offset(0, -1, 0));
        if (floor?.boundingBox !== 'block' || floor.name === 'magma_block') continue;
        if (riskyAt(bot, p)) continue;
        best = p;
        bestD = d;
      }
    }
  }
  return best;
}
