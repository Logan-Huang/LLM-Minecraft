/**
 * Crouch at the edge of a deep drop, as a player does: on the ground, the step the bot is taking
 * would go over a drop deeper than the pathfinder may jump down, or onto lava, so hold sneak, which
 * keeps a player from walking off an edge (prismarine-physics clips the move the same way). Whatever
 * is moving the bot: the pathfinder on stale ground, a fight's footwork, a knock-back while standing.
 * A bot on top of a pillar it had just built over the Nether's lava sea walked off its west side,
 * 64 blocks up, and died in the lava.
 */
import { createRequire } from 'node:module';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { log } from '../log/logger.js';

const fmtPos = (p: Vec3) => `(${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)})`;

const require = createRequire(import.meta.url);

type BlockLike = { name: string; boundingBox: string } | null;

/** Ways in that a player means to walk into, whatever is under them. */
const WAYS_IN = new Set(['end_portal', 'nether_portal']);

/**
 * Whether a step to x/z of `p` at foot level `feetY` goes over a drop: nothing to stand on within
 * `maxDrop` blocks under that foot level (so a fall of more than that), or lava before any floor.
 * A block at foot level there (a wall, a step up) is no drop. Water breaks a fall: no drop either.
 */
export function deepDropAt(blockAt: (p: Vec3) => BlockLike, p: { x: number; z: number }, feetY: number, maxDrop: number): boolean {
  const x = Math.floor(p.x);
  const z = Math.floor(p.z);
  const y = Math.floor(feetY + 0.01);
  const foot = blockAt(new Vec3(x, y, z));
  if (!foot) return false;
  if (foot.name === 'lava') return true;
  if (foot.boundingBox === 'block' || WAYS_IN.has(foot.name) || foot.name === 'water') return false;
  for (let dy = 1; dy <= maxDrop + 1; dy++) {
    const b = blockAt(new Vec3(x, y - dy, z));
    if (!b || b.name === 'lava') return true;
    if (b.boundingBox === 'block' || b.name === 'water' || WAYS_IN.has(b.name)) return false;
  }
  return true;
}

/**
 * The foot level of a bot standing at height `y`, as the pathfinder counts it: on soul sand (7/8
 * high), mud or a slab the bot stands in the top of its floor's own cell, and that cell's level is the
 * floor's, not the feet's; its feet are counted a cell up (see feetCell in senses.ts). Measured from
 * the floor's level, a step up out of soul sand onto the next block of it was a drop: under the step
 * the floor's level is open. Side run 10's bot, with no pickaxe, stood on a soul sand floor one block
 * thick over an open cave where two of its tunnels met, the next soul sand a step up ahead; every
 * jump up it was refused as a jump over the cave, and it stood still through travelTo after travelTo.
 */
export function standLevel(y: number): number {
  const f = Math.floor(y + 0.01);
  return y - f > 0.3 ? f + 1 : y;
}

/** How far ahead of the bot's centre to look: past the half-width of its feet, and a tick or two of a sprint. */
const AHEAD = [0.4, 0.7, 1.0];

/**
 * Whether the bot, at `pos` moving along `dir` (a unit vector on the ground), is about to step over
 * a deep drop (see deepDropAt).
 */
export function edgeAhead(blockAt: (p: Vec3) => BlockLike, pos: Vec3, dir: { x: number; z: number }, maxDrop: number): boolean {
  // Standing over the drop already (the centre past the edge), the next step is what counts all the same.
  const feetY = standLevel(pos.y);
  return AHEAD.some((a) => deepDropAt(blockAt, { x: pos.x + dir.x * a, z: pos.z + dir.z * a }, feetY, maxDrop));
}

/** Where the bot stood, and whether on the ground, at a moment (see holdEdge). */
export type Footing = { x: number; y: number; z: number; onGround: boolean };

export function footing(bot: Bot): Footing | undefined {
  const e = bot.entity as unknown as { position?: Vec3; onGround?: boolean } | undefined;
  if (!e?.position) return undefined;
  return { x: e.position.x, y: e.position.y, z: e.position.z, onGround: Boolean(e.onGround) };
}

/** Whether a block to stand on is under any part of the feet of a bot standing at `pos` (0.6 across). */
export function footSupported(blockAt: (p: Vec3) => BlockLike, pos: { x: number; y: number; z: number }): boolean {
  const y = Math.floor(pos.y - 0.01);
  for (let x = Math.floor(pos.x - 0.3); x <= Math.floor(pos.x + 0.3 - 1e-9); x++) {
    for (let z = Math.floor(pos.z - 0.3); z <= Math.floor(pos.z + 0.3 - 1e-9); z++) {
      const b = blockAt(new Vec3(x, y, z));
      if (b && b.boundingBox === 'block' && b.name !== 'lava' && b.name !== 'water') return true;
    }
  }
  return false;
}

/**
 * Whether a bot dropping straight down from `pos` (its feet 0.6 across) comes to rest within `maxDrop`
 * blocks: a block under any part of its feet, or water, before that depth, and no lava under any part
 * of them before it.
 */
export function landsWithin(blockAt: (p: Vec3) => BlockLike, pos: { x: number; y: number; z: number }, maxDrop: number): boolean {
  const y0 = Math.floor(pos.y - 0.01);
  for (let dy = 0; dy <= maxDrop; dy++) {
    let floor = false;
    for (let x = Math.floor(pos.x - 0.3); x <= Math.floor(pos.x + 0.3 - 1e-9); x++) {
      for (let z = Math.floor(pos.z - 0.3); z <= Math.floor(pos.z + 0.3 - 1e-9); z++) {
        const b = blockAt(new Vec3(x, y0 - dy, z));
        if (!b || b.name === 'lava') return false;
        if (b.boundingBox === 'block' || b.name === 'water') floor = true;
      }
    }
    if (floor) return true;
  }
  return false;
}

/**
 * Put the bot back where it stood (`before`, on the ground) when something moved it across, with no
 * tick of physics between, off its footing and over a deep drop or lava: the pathfinder's full stop
 * does that, as it stops (every stop of an action or a reflex, see haltBot) and at the points of its
 * paths, to put the bot in the middle of its block ("the server will not tell the difference"). A bot
 * crouched at an edge (see guardEdges) stands with its middle past it, over the drop, so the middle of
 * its block is out over the drop. Side run 12's bot, back for food, walked at its portal across a
 * doorway open two blocks down to lava; it hung crouched at the edge until its turn ran out, the stop
 * put it in the middle of the hole, and it burned to death two blocks from the portal. A player who
 * lets go of the keys at an edge stays where they are. Returns whether it put the bot back.
 *
 * In the air too: the stop zeroes the bot's speed and puts it over the middle of whatever block it is
 * over, so a bot coming down a step one block high, its feet just past the step's far edge, was put
 * over the open cell beyond and dropped straight down it. Recording 78's bot, sprinting after a drop
 * into the hole where it had just dug coal, beside its own shaft 25 blocks deep, was moved 0.35 over
 * the shaft at once, in the air, fell to the bottom and died. Put back where it was, it comes down on
 * the edge of the step's floor. A bot over a drop from where it was (going down it anyway) is let be.
 */
export function holdEdge(bot: Bot, before: Footing | undefined): boolean {
  try {
    const e = bot.entity as unknown as { position?: Vec3; onGround?: boolean; isInWater?: boolean } | undefined;
    const p = e?.position;
    if (!before || !p) return false;
    if (Math.abs(p.y - before.y) > 1e-6) return false;
    const moved = Math.hypot(p.x - before.x, p.z - before.z);
    if (moved < 0.01 || moved > 0.75) return false;
    const blockAt = (q: Vec3) => bot.blockAt(q) as BlockLike;
    const m = bot.pathfinder?.movements as unknown as { maxDropDown?: number } | undefined;
    const maxDrop = Math.max(3, m?.maxDropDown ?? 3);
    if (before.onGround) {
      if (footSupported(blockAt, p)) return false;
      if (!deepDropAt(blockAt, p, standLevel(p.y), maxDrop)) return false;
    } else {
      if (e?.isInWater) return false;
      if (landsWithin(blockAt, p, maxDrop) || !landsWithin(blockAt, before, maxDrop)) return false;
    }
    p.x = before.x;
    p.z = before.z;
    return true;
  } catch {
    return false;
  }
}

/**
 * The pathfinder's full stop lets go of the keys (bot.clearControlStates) and then puts the bot in the
 * middle of its block; called outside the physics tick (a stop from a block update or a finished dig,
 * between ticks) holdEdge's watch on the tick never sees the move. Look at the bot's footing at each
 * let-go of the keys and, once the code that let go has run, put it back if it was moved off its
 * footing over a deep drop. Recording 73's bot, walking through a basalt delta 20 blocks over the lava
 * sea, came down off a hop onto the edge of a block with its middle just past it; a tick later it was
 * in the middle of the open cell beside it (moved 0.45 at once, on the ground), fell 20 blocks into
 * the lava, and burned to death with all it had.
 */
export function guardRecentre(bot: Bot): void {
  // The physics plugin that holds the keys is put on the bot after createBot returns.
  if (typeof bot.clearControlStates !== 'function') {
    bot.once('login', () => guardRecentre(bot));
    return;
  }
  const clear = bot.clearControlStates.bind(bot);
  (bot as unknown as { clearControlStates: () => void }).clearControlStates = () => {
    const before = footing(bot);
    clear();
    if (!before) return;
    queueMicrotask(() => {
      if (holdEdge(bot, before)) log.debug(`edge: a full stop would have put the bot over the drop; kept at ${fmtPos(bot.entity.position)}`);
    });
  };
}

/**
 * Keep a crouched bot on its floor, as the game does. A player crouching can't step off the block
 * under them; prismarine-physics clips the step the same way, but it takes any block whose edge the
 * bot's feet only touch as something to stand on, where its own collisions (and the game's) need the
 * feet over it. A bot pushed along a wall's face, its feet touching the floor beside only at its edge,
 * steps past the end of the wall into the open cell beyond and falls, crouched. Recording 82's bot,
 * crouched at a cliff's edge on the way down a mountainside, went round the corner of a dirt bank on
 * the edge of a 25-block drop and fell to its death. Here a tick that took a crouched bot on the
 * ground (at `firm`, where it stood on a floor) wholly off any floor, at the same height, over a drop
 * deeper than the pathfinder takes, is undone: it stays where it stood, its speed across stopped.
 * Returns whether it put the bot back.
 */
export function keepCrouched(bot: Bot, firm: Footing | undefined): boolean {
  try {
    const e = bot.entity as unknown as { position?: Vec3; velocity?: Vec3; isInWater?: boolean } | undefined;
    const p = e?.position;
    if (!firm || !p || e?.isInWater || !bot.getControlState('sneak')) return false;
    if (Math.abs(p.y - firm.y) > 1e-6) return false;
    const moved = Math.hypot(p.x - firm.x, p.z - firm.z);
    if (moved < 1e-6 || moved > 0.75) return false;
    const blockAt = (q: Vec3) => bot.blockAt(q) as BlockLike;
    if (footSupported(blockAt, p)) return false;
    const m = bot.pathfinder?.movements as unknown as { maxDropDown?: number } | undefined;
    if (landsWithin(blockAt, p, Math.max(3, m?.maxDropDown ?? 3))) return false;
    p.x = firm.x;
    p.z = firm.z;
    if (e?.velocity) {
      e.velocity.x = 0;
      e.velocity.z = 0;
    }
    return true;
  } catch {
    return false;
  }
}

/** Where the bot stands now if it is on the ground with a floor under its feet (see keepCrouched). */
function firmFooting(bot: Bot): Footing | undefined {
  const f = footing(bot);
  if (!f?.onGround) return undefined;
  try {
    return footSupported((q) => bot.blockAt(q) as BlockLike, f) ? f : undefined;
  } catch {
    return undefined;
  }
}

/** Hold sneak at deep edges for as long as the bot runs. */
export function guardEdges(bot: Bot): void {
  guardRecentre(bot);
  let held = false;
  const release = () => {
    if (held && bot.getControlState('sneak')) bot.setControlState('sneak', false);
    held = false;
  };
  // Where this tick's physics left the bot, before the pathfinder's listener (which may stop it in
  // full, see holdEdge) has run.
  let stepped: Footing | undefined;
  // Where the bot stood on a floor at the end of the last tick (see keepCrouched).
  let firm: Footing | undefined;
  const ee = bot as unknown as { prependListener?: (event: string, fn: () => void) => void };
  if (typeof ee.prependListener === 'function')
    ee.prependListener.call(bot, 'physicsTick', () => {
      if (keepCrouched(bot, firm)) log.debug(`edge: a crouched step went off the floor over the drop; kept at ${fmtPos(bot.entity.position)}`);
      stepped = footing(bot);
    });
  // Moved by the server: where it stood before is no guide.
  bot.on('forcedMove', () => (firm = undefined));
  bot.on('physicsTick', () => {
    if (holdEdge(bot, stepped)) log.debug(`edge: the pathfinder's stop would have put the bot over the drop; kept at ${fmtPos(bot.entity.position)}`);
    stepped = undefined;
    firm = firmFooting(bot);
    try {
      const e = bot.entity as unknown as { position: Vec3; velocity: Vec3; onGround: boolean; yaw: number } | undefined;
      if (!e?.position || bot.health <= 0 || !e.onGround) return release();
      const v = e.velocity;
      const speed = Math.hypot(v.x, v.z);
      let dir: { x: number; z: number } | undefined;
      if (speed > 0.02) dir = { x: v.x / speed, z: v.z / speed };
      else if (bot.getControlState('forward')) dir = { x: -Math.sin(e.yaw), z: -Math.cos(e.yaw) };
      if (!dir) return release();
      const m = bot.pathfinder?.movements as unknown as { maxDropDown?: number } | undefined;
      const maxDrop = Math.max(3, m?.maxDropDown ?? 3);
      if (edgeAhead((p) => bot.blockAt(p) as BlockLike, e.position, dir, maxDrop)) {
        if (!bot.getControlState('sneak')) {
          bot.setControlState('sneak', true);
          held = true;
        }
      } else release();
    } catch {
      /* a world not loaded yet: nothing to guard */
    }
  });
  bot.on('death', () => {
    held = false;
  });
}

/** One tick of a simulated jump, as prismarine-physics steps it. */
type Sim = { pos: Vec3; vel?: Vec3; onGround: boolean; isInWater: boolean; isInLava?: boolean; control?: Record<string, boolean> };

/**
 * Whether a tick of a jump is in the air over a deep drop (see deepDropAt), measured from the foot
 * level it took off from: on the way up a step the step's own block stands at that level, so that is
 * no drop; a crevice crossed on the way is.
 */
export function airborneOverDrop(blockAt: (p: Vec3) => BlockLike, s: Sim, startY: number, maxDrop: number): boolean {
  return !s.onGround && !s.isInWater && deepDropAt(blockAt, s.pos, Math.min(s.pos.y, standLevel(startY)), maxDrop);
}

/** The pathfinder's jump tests, on its physics helper. */
type JumpPhysics = {
  bot: Bot;
  getReached(path: Vec3[]): (s: Sim) => boolean;
  getController(next: Vec3, jump: boolean, sprint: boolean, jumpAfter?: number): (s: Sim, tick: number) => void;
  simulateUntil(goal: (s: Sim) => boolean, controller: (s: Sim, tick: number) => void, ticks: number, state?: Sim): Sim;
  canSprintJump(path: Vec3[], jumpAfter?: number): boolean;
  canWalkJump(path: Vec3[], jumpAfter?: number): boolean;
};

/** Nothing pressed: the bot going on through the air at the speed it has. */
const coast = (s: Sim) => {
  if (!s.control) return;
  for (const k of ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak']) s.control[k] = false;
};

/**
 * Whether the bot, in the air at a simulated state, ends up deeper than the pathfinder may drop (or in
 * lava, or still falling after 2 s) when it lets go of the keys there. The pathfinder takes a point of
 * its path as reached within a block of its height, in the air on the way down a step, and then goes
 * on to the next point or lets go: either way the bot keeps its speed through the air. Followed until
 * it comes to rest, not just to where its feet first touch: it can touch the very edge of a step for a
 * tick and go on over it. Recording 62's bot jumped down a step one block high in its own staircase
 * (its head against the step's ceiling) with a shaft it had dug just past the step: the step's point
 * was reached in the air, its feet touched the far edge of the step's floor for a tick, and it went on
 * 27 blocks down the shaft.
 */
export function coastsOverDrop(sim: Pick<JumpPhysics, 'simulateUntil'>, state: Sim, startY: number, maxDrop: number): boolean {
  if (state.onGround || state.isInWater) return false;
  let low = state.pos.y;
  let still = 0;
  const end = sim.simulateUntil(
    (s) => {
      low = Math.min(low, s.pos.y);
      if (s.isInWater || startY - low > maxDrop + 0.5) return true;
      still = s.onGround && (!s.vel || Math.hypot(s.vel.x, s.vel.z) < 0.01) ? still + 1 : 0;
      return still >= 2;
    },
    coast,
    40,
    state,
  );
  if (end.isInLava) return true;
  if (end.isInWater) return false;
  return startY - low > maxDrop + 0.5 || !end.onGround;
}

let jumpsGuarded = false;

/**
 * No jump over a deep drop: the pathfinder sprint-jumps (or walk-jumps) wherever its simulation says
 * the jump gets to the next point of the path, and takes a point as reached while still in the air.
 * When the point after it needs a block broken or placed, it stops the bot dead where it is, in the
 * air, and puts it back over the middle of that block. A bot crossing the basalt deltas jumped along
 * the edge of a crevice, stopped in mid-air over it and fell 27 blocks. Here a jump whose flight passes
 * over a drop deeper than the pathfinder may take is no jump: it walks, crouched at the edge (see
 * guardEdges), or finds another way. Steps up and the short gaps it may jump stay as they were.
 */
export function guardJumps(): void {
  if (jumpsGuarded) return;
  jumpsGuarded = true;
  const Physics = require('mineflayer-pathfinder/lib/physics.js') as { prototype: Record<string, unknown> };
  for (const [name, sprint] of [
    ['canSprintJump', true],
    ['canWalkJump', false],
  ] as const) {
    Physics.prototype[name] = function (this: JumpPhysics, path: Vec3[], jumpAfter = 0): boolean {
      const reached = this.getReached(path);
      const bot = this.bot;
      const startY = bot.entity.position.y;
      const m = bot.pathfinder?.movements as unknown as { maxDropDown?: number } | undefined;
      const maxDrop = Math.max(3, m?.maxDropDown ?? 3);
      const blockAt = (p: Vec3) => bot.blockAt(p, false) as BlockLike;
      const seen = new Map<string, boolean>();
      let over = false;
      const state = this.simulateUntil(
        (s) => {
          if (!over) {
            const k = `${Math.floor(s.pos.x)},${Math.floor(Math.min(s.pos.y, standLevel(startY)) + 0.01)},${Math.floor(s.pos.z)},${s.onGround || s.isInWater}`;
            let v = seen.get(k);
            if (v === undefined) seen.set(k, (v = airborneOverDrop(blockAt, s, startY, maxDrop)));
            over = v;
          }
          return reached(s);
        },
        this.getController(path[0]!, true, sprint, jumpAfter),
        20,
      );
      return reached(state) && !over && !coastsOverDrop(this, state, startY, maxDrop);
    };
  }
  // The pathfinder's straight-line test, as it is but for the landing: no sprint (or walk) down a step
  // whose point is reached in the air with the bot going on past its floor over a drop. It then walks,
  // and comes down on the step at walking speed, or the pathfinder looks for another way.
  Physics.prototype.canStraightLine = function (this: JumpPhysics, path: Vec3[], sprint = false): boolean {
    const reached = this.getReached(path);
    const startY = this.bot.entity.position.y;
    const m = this.bot.pathfinder?.movements as unknown as { maxDropDown?: number } | undefined;
    const maxDrop = Math.max(3, m?.maxDropDown ?? 3);
    const state = this.simulateUntil(reached, this.getController(path[0]!, false, sprint), 200);
    if (reached(state)) return !coastsOverDrop(this, state, startY, maxDrop);
    if (sprint ? this.canSprintJump(path, 0) : this.canWalkJump(path, 0)) return false;
    for (let i = 1; i < 7; i++) if (sprint ? this.canSprintJump(path, i) : this.canWalkJump(path, i)) return true;
    return false;
  };
}
