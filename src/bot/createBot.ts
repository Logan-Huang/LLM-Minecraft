import { clearEffectsOnDeath } from './effects.js';
import { trackRiders } from './riders.js';
import mineflayer, { type Bot } from 'mineflayer';
import minecraftData, { type IndexedData } from 'minecraft-data';
import pathfinderPkg from 'mineflayer-pathfinder';
import collectBlockPkg from 'mineflayer-collectblock';
import pvpPkg from 'mineflayer-pvp';
import toolPkg from 'mineflayer-tool';
import type { Config } from '../config.js';
import { Vec3 } from 'vec3';
import type { Block } from 'prismarine-block';
import { cloudCost } from './breath.js';
import { dragonCost } from './dragon.js';
import { cliffEdge, lavaDropEdge } from './combat.js';
import { installFastBlockSearch } from './fastSearch.js';
import { installSearchBlockCache } from './searchCache.js';
import { installOwnChangeFilter } from './ownChanges.js';
import { installGazeGuard } from './gaze.js';
import { installDigWatchdog } from './digWatch.js';
import { log } from '../log/logger.js';
import { installDigGuard } from './digGuard.js';
import { installSweepGuard } from './sweep.js';
import { installHitSightGuard } from './hitSight.js';
import { inPlanStart, installTowerPlace, trackPlanStart } from './towerPlace.js';
import { dangerStepCost } from './danger.js';
import { burnStepCost, isSwim } from './burns.js';
import { pileStepCost } from './housekeeping.js';
import { installToolEconomy } from './toolEconomy.js';
import { scaffoldIds } from './scaffold.js';
import { GUARDED_BY_PIGLINS, guardingPiglin } from './piglinGuard.js';
import { guardDive, headUnderWater, isWaterBlock, sunkWater, trackAir } from './water.js';
import { slowDigCost } from './slowDigs.js';
import { trackSightings } from './sightings.js';
import { trackTrail } from './trail.js';
import { deepDropAt, guardEdges, guardJumps } from './edge.js';
import { installStepUp, type PhysicsLike } from './stepUp.js';
import { endSearchOnArrival } from './halt.js';
import { fixPackedSpeeds } from './velocity.js';
import { installDigAck } from './digAck.js';
import { lavaRunsIn } from './lavaFlow.js';

const { pathfinder, Movements } = pathfinderPkg;

export interface AgentBot {
  bot: Bot;
  mcData: IndexedData;
}

/**
 * minecraft-data for 26.1 gives ores, metal blocks, obsidian and the like the material
 * "incorrect_for_wooden_tool" instead of "mineable/pickaxe", so mineflayer works out their dig time
 * as if no tool helped: iron ore took 4.5 s with a stone pickaxe instead of 1.1 s, obsidian 75 s with
 * a diamond one instead of 9.4 s, and the bot held the dig open that long. Every such block is a
 * pickaxe block in the game, so say so.
 */
export function fixToolData(mcData: IndexedData): number {
  let fixed = 0;
  for (const b of mcData.blocksArray) {
    const m = (b as { material?: string }).material;
    if (m && m.startsWith('incorrect_for_')) {
      (b as { material?: string }).material = 'mineable/pickaxe';
      fixed++;
    }
  }
  return fixed;
}

/**
 * A floor block placed over a drop: mineflayer-pathfinder bridges a gap by placing the block in front
 * of it without sneaking, and when the placement fails it has often stepped off already. Over a hole
 * a block or two deep that costs little; over a chasm, the void or lava it is a death (it walked off
 * a bridge 37 blocks above the Nether's floor). True when there is no floor within 3 blocks under
 * the spot, or lava first.
 */
export function bridgeOverDrop(blockAt: (p: Vec3) => { name: string; boundingBox: string } | null, p: Vec3): boolean {
  for (let dy = 1; dy <= 3; dy++) {
    const b = blockAt(p.offset(0, -dy, 0));
    if (!b || b.name === 'lava') return true;
    if (b.boundingBox === 'block' || b.name === 'water') return false;
  }
  return true;
}

/** How far below a floor block put down over a gap the ground may be, at most, for a bridge to be worth it (see bridgeCost). */
export const SAFE_BRIDGE_DROP = 6;
/** What each block of such a bridge costs over its own: the walk round is often dozens of steps. */
export const HIGH_BRIDGE_COST = 3;
/** Ground that hurts or holds whatever falls onto it. */
const BAD_LANDING = /^(lava|magma_block|pointed_dripstone|campfire|soul_campfire|fire|soul_fire|cactus|sweet_berry_bush|powder_snow|wither_rose)$/;

/**
 * What a floor block put down over a gap costs a walk over its own: 0 with a floor within 3 blocks
 * under it (see bridgeOverDrop), HIGH_BRIDGE_COST with ground 4 to SAFE_BRIDGE_DROP blocks down that
 * does no harm to land on and the bot over 12 health, else 101 (no such bridge). A fall of up to 6
 * blocks costs at most 3 health, as a player bridging over a dip knows. A blaze bench bot on a
 * floating netherrack perch, its rod on a wall top 14 blocks off (11 west, 8 south) across a 5-block
 * drop to soul sand, was let bridge only where ground lay within 3 blocks: its search ran 5 s to a
 * 79-move way round, and every walk to the rod failed (`npm run test:rod-walk`).
 */
export function bridgeCost(blockAt: (p: Vec3) => { name: string; boundingBox: string } | null, p: Vec3, health: number): number {
  if (!bridgeOverDrop(blockAt, p)) return 0;
  if (health <= 12) return 101;
  for (let dy = 1; dy <= SAFE_BRIDGE_DROP; dy++) {
    const b = blockAt(p.offset(0, -dy, 0));
    if (!b || BAD_LANDING.test(b.name)) return 101;
    if (b.name === 'water') return HIGH_BRIDGE_COST;
    if (b.boundingBox === 'block') return dy > 3 ? HIGH_BRIDGE_COST : 0;
  }
  return 101;
}

/**
 * A parkour jump of `dist` blocks from `from` along `dir` that crosses a deep gap: no floor within 3
 * blocks under a column it jumps over, or lava there. A missed jump over a hole is a short drop; over
 * a ravine or off a cliff it is a death (a bot that had just respawned hopped at a cliff edge and
 * fell 50 blocks).
 */
export function parkourOverDrop(blockAt: (p: Vec3) => { name: string; boundingBox: string } | null, from: Vec3, dir: { x: number; z: number }, dist: number): boolean {
  for (let d = 1; d < dist; d++) {
    const gap = from.offset(dir.x * d, -1, dir.z * d);
    if (blockAt(gap)?.name === 'lava' || bridgeOverDrop(blockAt, gap)) return true;
  }
  return false;
}

/**
 * Extra cost of one tower step with nothing solid beside it, at the feet or a block higher: a pillar
 * standing free in the open. A player towers up beside a wall or out of a hole, and seldom builds a
 * free-standing column to reach a spot up a slope. Recording 60's bot, sent to a chicken seen up a
 * slope, walked down to a river and built a 13-block column out of it, and from its top every walk
 * failed. At 6 a step a 13-block column costs as much as a walk of about 80 blocks round.
 */
export const OPEN_TOWER_COST = 6;

/** What a step under the Nether's lava sea costs over its own (see the step costs in configureMovements). */
export const UNDER_SEA_STEP = 4;

/** A tower step from `node` with nothing solid beside it at its level or the next (see OPEN_TOWER_COST). */
export function openTowerStep(physical: (dx: number, dy: number, dz: number) => boolean): boolean {
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
    for (const dy of [0, 1]) if (physical(dx, dy, dz)) return false;
  }
  return true;
}

export function configureMovements(bot: Bot, mcData: IndexedData): InstanceType<typeof Movements> {
  const m = new Movements(bot);
  m.allowSprinting = true;
  m.canDig = true;
  m.allow1by1towers = true;
  m.allowParkour = true;
  m.maxDropDown = 3; // drops of 4+ blocks cause fall damage
  // Players pass through the dragon. Left out of the default list, its box (16 wide, 8 high) counted
  // as an entity in every cell it covered, and the pathfinder digs no block with one standing on it:
  // a late-chain bot 14 blocks up its own tower beside a cage found "no way" down from it while the
  // dragon circled close, stood there 17 s, and was killed by its breath.
  m.passableEntities.add('ender_dragon');
  // The default list has plain fire only: soul fire (all over soul sand valleys), campfires and berry
  // bushes hurt as much to walk through.
  for (const name of ['soul_fire', 'campfire', 'soul_campfire', 'sweet_berry_bush']) {
    const id = mcData.blocksByName[name]?.id;
    if (id !== undefined) m.blocksToAvoid.add(id);
  }
  // Defaults treat water like land and allow jumping into it from any height, so routes run along
  // lake and sea floors, where the bot drowns. Swim only when there is no reasonable dry route.
  (m as unknown as { liquidCost: number }).liquidCost = 12; // present in the JS, missing from the typings
  m.infiniteLiquidDropdownDistance = false;
  // Route around places where mobs swarmed or killed the bot, until it has a weapon and armour.
  (m as unknown as { exclusionAreasStep: Array<(b: { position?: Vec3 } | null) => number> }).exclusionAreasStep.push(dangerStepCost(bot));
  // Throwaway blocks only: cobblestone and cobbled deepslate are needed for tools and furnaces, and
  // the pathfinder would happily tower with the 3 cobblestone meant for a stone pickaxe.
  m.scafoldingBlocks = scaffoldIds(bot, mcData);
  for (const name of ['crafting_table', 'furnace', 'chest', 'barrel', 'blast_furnace']) {
    const id = mcData.blocksByName[name]?.id;
    if (id !== undefined) m.blocksCantBreak.add(id);
  }
  // Rock too slow to dig with what the bot carries is no way through (see slowDigs.ts).
  const breaks = (m as unknown as { exclusionAreasBreak: Array<(b: Block) => number> }).exclusionAreasBreak;
  breaks.push(slowDigCost(bot));
  // Nor gold ore, gold blocks or gilded blackstone with piglins about: breaking one turns every piglin
  // within 16 blocks on the bot, seen or not (see piglinGuard.ts). 100 is "cannot break" to the
  // pathfinder. The block ids first, so the piglin scan runs only for those few blocks.
  const guarded = new Set(Object.values(mcData.blocksByName).filter((b) => GUARDED_BY_PIGLINS.test(b.name)).map((b) => b.id));
  breaks.push((b) => (b?.position && guarded.has(b.type) && guardingPiglin(bot, b.position, 2, b.name) ? 100 : 0));
  // Never through a lit portal's frame: one obsidian block of it gone puts the portal out. A walk
  // let into slow digs when there is no other way (gotoGoal) would take it, 9.4 s with a diamond pickaxe.
  const portal = mcData.blocksByName.nether_portal?.id;
  const obsidian = mcData.blocksByName.obsidian?.id;
  if (portal !== undefined && obsidian !== undefined) {
    const six = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const;
    breaks.push((b) => (b?.type === obsidian && b.position && six.some(([dx, dy, dz]) => bot.blockAt(b.position.offset(dx, dy, dz))?.type === portal) ? 100 : 0));
  }
  // Keep a block's width from lava where there is any other way: a knock-back, a fireball or a
  // flow out of a dug block next to it is death, with everything carried. Bridges over lava count.
  const lava = mcData.blocksByName.lava?.id;
  if (lava !== undefined) {
    // And no route digs a block with lava over it or beside it, which lets the lava run into the
    // tunnel the bot stands in. The pathfinder's own check (dontCreateFlow) is off for good once
    // collectBlock has mined one block: it turns it off for its target and never back on.
    const sides = [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]] as const;
    breaks.push((b) => (b?.position && sides.some(([dx, dy, dz]) => bot.blockAt(b.position.offset(dx, dy, dz))?.type === lava) ? 100 : 0));
    const seen = new Map<string, boolean>();
    let since = Date.now();
    const besideLava = (p: Vec3): boolean => {
      if (Date.now() - since > 3000) {
        seen.clear();
        since = Date.now();
      }
      const k = `${p.x},${p.y},${p.z}`;
      let v = seen.get(k);
      if (v === undefined) {
        v = false;
        for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          // Head height too: lava beside a pit at that level flows down into it once the bot is in.
          for (const dy of [-1, 0, 1]) {
            if ((dx || dz || dy) && bot.blockAt(p.offset(dx, dy, dz))?.type === lava) v = true;
          }
        }
        // Corner to corner too, at body height: a diagonal step (and a swim, which drifts) brushes
        // the corner blocks it passes.
        for (const [dx, dz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) {
          for (const dy of [0, 1]) if (!v && bot.blockAt(p.offset(dx, dy, dz))?.type === lava) v = true;
        }
        seen.set(k, v);
      }
      return v;
    };
    // Swimming, the bot bobs up out of the water and drifts a block or more off its line, so lava
    // beside a swim is a burn every time: a bot swimming for a mountain went into a lava fall at the
    // water's edge twice in a minute, a detour of four swims (12 each) costing more than the 40.
    m.exclusionAreasStep.push((block) => (block?.position && besideLava(block.position) ? (isSwim(block) ? 101 : 40) : 0));
  }
  // Water under rock (a flooded cave or tunnel, with no air over it to come up for): no route digs a
  // block with it overhead, which lets it down into the tunnel the bot stands in, and a swim through
  // it costs extra at each block. Recording 70's bot, 23 blocks down at 2.3 health under a flooded
  // cave, set off on a walk that dug a block under the cave's water: it swam up into the cave, found
  // no air within 16 blocks and drowned with 7 blaze rods. Beside a dig it runs in along the floor: a
  // cost, not a ban (a pocket of water in the rock is how a bucket gets filled down a mine), and so
  // is open water, with air over it. Not while the bot is under water already: digging may be its way
  // out.
  const sunkSeen = new Map<string, boolean>();
  let sunkSince = Date.now();
  const sunkAt = (p: Vec3): boolean => {
    if (Date.now() - sunkSince > 3000) {
      sunkSeen.clear();
      sunkSince = Date.now();
    }
    const k = `${p.x},${p.y},${p.z}`;
    let v = sunkSeen.get(k);
    if (v === undefined) {
      v = sunkWater((x, y, z) => {
        const b = bot.blockAt(new Vec3(x, y, z));
        return !b ? 'air' : isWaterBlock(b) ? 'water' : b.boundingBox === 'block' ? 'solid' : 'air';
      }, p);
      sunkSeen.set(k, v);
    }
    return v;
  };
  const waterSides = [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]] as const;
  breaks.push((b) => {
    if (!b?.position) return 0;
    let cost = 0;
    for (const [dx, dy, dz] of waterSides) {
      const q = b.position.offset(dx, dy, dz);
      if (!isWaterBlock(bot.blockAt(q))) continue;
      if (headUnderWater(bot)) return 0;
      const sunk = sunkAt(q);
      if (sunk && dy === 1) return 100;
      cost = Math.max(cost, sunk ? 30 : 10);
    }
    return cost;
  });
  m.exclusionAreasStep.push((block) => (block?.position && sunkAt(block.position) ? 20 : 0));
  // Junk dropped on the ground is picked straight back up by walking over it.
  m.exclusionAreasStep.push(pileStepCost(bot) as (b: { position: Vec3 }) => number);
  // Lava it has touched lately: well clear of it, wherever there is another way.
  m.exclusionAreasStep.push(burnStepCost(bot) as (b: { position: Vec3 }) => number);
  // Magma burns each step on it: a detour of a few blocks is cheaper (a cost, not a ban: the basalt
  // deltas are full of it). The pathfinder passes the cell the feet move into.
  const magma = mcData.blocksByName.magma_block?.id;
  if (magma !== undefined) {
    m.exclusionAreasStep.push((block) => (block?.position && bot.blockAt(block.position.offset(0, -1, 0))?.type === magma ? 6 : 0));
  }
  // In the Nether, under the lava sea (lava over the cell at the sea's height or below: its top is at
  // y 31) costs each step, wherever there is a way that keeps out from under it. A walk that only
  // wants across goes down to the sea's level and on under it, through rock where a dug block lets
  // the lava in and gravel falls. Recording 76's bot, on its way back from a fortress to its portal
  // for food, went down under the sea to the bedrock, where gravel fell on its head 14 times and took
  // it from 17 health to 1; recording 77's, on the same way back with no pickaxe left, was 23 blocks
  // under its portal's level at (-348, 22, 43) with lava over it every way, and its calls in the
  // last half minute before it was stopped went 0 blocks. A cost, not a ban: out from under it, the way out is under it (outFromUnderLava).
  if (lava !== undefined) {
    const tops = new Map<string, number>();
    let topsAt = Date.now();
    const lavaTop = (x: number, z: number): number => {
      if (Date.now() - topsAt > 3000) {
        tops.clear();
        topsAt = Date.now();
      }
      const k = `${x},${z}`;
      let v = tops.get(k);
      if (v === undefined) {
        v = -Infinity;
        for (let y = 32; y >= 1 && v === -Infinity; y--) if (bot.blockAt(new Vec3(x, y, z))?.type === lava) v = y;
        tops.set(k, v);
      }
      return v;
    };
    m.exclusionAreasStep.push((block) => {
      const p = block?.position;
      if (!p || p.y > 30 || !/nether/.test(String(bot.game?.dimension ?? ''))) return 0;
      return lavaTop(p.x, p.z) >= p.y + 2 ? UNDER_SEA_STEP : 0;
    });
  }
  // In the Nether and the End keep off the edges of cliffs where there is another way (a fall there
  // lands in lava or the void, and a knock-back is all it takes): a small cost, not a ban.
  // Over lava (the Nether's lava sea under a fungus cap or a ledge), much more: a detour of 25 blocks
  // beats a step there.
  const edges = new Map<string, number>();
  let edgesAt = Date.now();
  // Any drop that ends in lava, however short, in any dimension: a bot walking the shore of the
  // Nether's lava sea over magma slipped off a ledge 3 blocks up and could not climb back out.
  m.exclusionAreasStep.push((block) => {
    if (!block?.position) return 0;
    const hell = /nether|end/.test(String(bot.game?.dimension ?? ''));
    if (Date.now() - edgesAt > 3000) {
      edges.clear();
      edgesAt = Date.now();
    }
    const k = block.position.toString();
    let v = edges.get(k);
    // (The long scan down for lava only at an edge: it is costly, and most steps are not at one.)
    if (v === undefined) {
      const p = block.position;
      v = cliffEdge(bot, p, 2) && lavaDropEdge(bot, p, 1, hell ? 48 : 32) ? 25 : hell && cliffEdge(bot, p, 5) ? 4 : 0;
      edges.set(k, v);
    }
    return v;
  });
  // No bridging over chasms, the void or lava (the pathfinder skips a move costing over 100). Holes
  // with a floor close below are fine, a dip with safe ground up to 6 down costs a little more (see
  // bridgeCost), and so are towers: a pillar's floor is the blocks it has yet to place, which the
  // planner can't see, so the check capped every tower at 3 blocks (a bot 8 blocks down a shaft with
  // 40 cobblestone found no way out at all).
  type Pt = { x: number; y: number; z: number };
  let towering = false;
  (m as unknown as { exclusionAreasPlace: Array<(b: { position?: Vec3 } | null) => number> }).exclusionAreasPlace.push((block) =>
    !towering && block?.position ? bridgeCost((p) => bot.blockAt(p), block.position, bot.health ?? 20) : 0,
  );
  // No block planned into the cells the bot stands in when the search begins, but by a tower step:
  // the pathfinder drops the step aside that such a plan starts with (see towerPlace.ts).
  trackPlanStart(bot);
  (m as unknown as { exclusionAreasPlace: Array<(b: { position?: Vec3 } | null) => number> }).exclusionAreasPlace.push((block) =>
    !towering && block?.position && inPlanStart(bot, block.position) ? 101 : 0,
  );
  const mup = m as unknown as { getMoveUp: (node: Pt, neighbors: Array<Pt & { cost: number; toPlace: unknown[] }>) => void };
  const moveUp = mup.getMoveUp;
  mup.getMoveUp = function (this: { getBlock: (n: Pt, dx: number, dy: number, dz: number) => { physical: boolean } }, node, neighbors) {
    const n = neighbors.length;
    towering = true;
    try {
      moveUp.call(this, node, neighbors);
    } finally {
      towering = false;
    }
    // A step that places a block under the bot, standing free in the open, costs more (OPEN_TOWER_COST).
    for (let i = n; i < neighbors.length; i++) {
      const to = neighbors[i]!;
      if (to.toPlace?.length && openTowerStep((dx, dy, dz) => this.getBlock(node, dx, dy, dz).physical)) to.cost += OPEN_TOWER_COST;
    }
  };
  // Parkour only over gaps with a floor close below (see parkourOverDrop).
  const mm = m as unknown as { getMoveParkourForward: (node: Pt, dir: { x: number; z: number }, neighbors: Pt[]) => void };
  // (Plain functions, not bound to `m`: the flee reflex copies these movements with digging off.)
  const parkour = mm.getMoveParkourForward;
  mm.getMoveParkourForward = function (this: unknown, node, dir, neighbors) {
    const n = neighbors.length;
    parkour.call(this, node, dir, neighbors);
    for (let i = neighbors.length - 1; i >= n; i--) {
      const to = neighbors[i]!;
      const dist = Math.max(Math.abs(to.x - node.x), Math.abs(to.z - node.z));
      if (parkourOverDrop((p) => bot.blockAt(p), new Vec3(node.x, node.y, node.z), dir, dist)) neighbors.splice(i, 1);
    }
  };
  // A diagonal jump up only with both corners clear. Past a solid one, under leaves or a ledge that
  // cut the jump short, the bot's body catches on the corner and drops back, and the planner, finding
  // the same move cheapest, plans it again. In recording 41 the bot stood in a hole one block deep by
  // its crafting table, under an oak's leaves, for seven minutes, every walk "stuck" with a plan in
  // hand, while a straight jump up to the north was open (test:corner-jump).
  const mdg = m as unknown as { getMoveDiagonal: (node: Pt, dir: { x: number; z: number }, neighbors: Pt[]) => void };
  const moveDiagonal = mdg.getMoveDiagonal;
  mdg.getMoveDiagonal = function (
    this: { getBlock: (n: Pt, dx: number, dy: number, dz: number) => { physical: boolean; safe: boolean }; maxDropDown?: number },
    node,
    dir,
    neighbors,
  ) {
    if (this.getBlock(node, dir.x, 0, dir.z).physical) {
      for (const [sx, sz] of [[0, dir.z], [dir.x, 0]] as const) {
        for (const dy of [1, 2]) if (!this.getBlock(node, sx, dy, sz).safe) return;
      }
    } else {
      // A step past a solid corner goes round it through the other side's cell: the bot's body is
      // pushed along the corner's face until it is past it, and for a tick it stands wholly in that
      // cell, its feet only touching the floors it comes from and goes to. With no floor there, over
      // a deep drop, it falls. Recording 82's bot, going for sheep down a mountainside, stepped from
      // a ledge past a dirt corner to the cell beyond, with the cell round the corner open 25 blocks
      // down; it fell to its death with all it had.
      const open = (sx: number, sz: number) => this.getBlock(node, sx, 0, sz).safe && this.getBlock(node, sx, 1, sz).safe;
      const a = open(0, dir.z);
      const b = open(dir.x, 0);
      if (a !== b) {
        const [sx, sz] = a ? [0, dir.z] : [dir.x, 0];
        const at = { x: node.x + sx + 0.5, z: node.z + sz + 0.5 };
        if (deepDropAt((p) => bot.blockAt(p), at, node.y, Math.max(3, this.maxDropDown ?? 3))) return;
      }
    }
    moveDiagonal.call(this, node, dir, neighbors);
  };
  // Digging down: the pathfinder takes water any distance below as a landing there (its drop-down
  // move checks infiniteLiquidDropdownDistance, its dig-down move doesn't). In recording 32 the bot,
  // looking for sheep, dug through the roof of a flooded cave, dropped 13 blocks beside the water
  // and lost half its health. Dig down no further than it may drop.
  const mdn = m as unknown as { getMoveDown: (node: Pt, neighbors: Pt[]) => void };
  const moveDown = mdn.getMoveDown;
  // Nor onto pointed dripstone: a stalactite hanging under the block it digs is not a floor (it
  // falls when that block goes, and the bot after it: recording 42), and a stalagmite doubles a fall.
  const dripstone = mcData.blocksByName.pointed_dripstone?.id;
  // And not over a fall of more than 3 blocks, even with drops allowed (see withDrops): the dig guard
  // (digGuard.ts) turns that dig down, the walk plans it again and the dig is turned down again, every
  // tick. A probe's bot at the end of its one-wide bridge, walking with drops of up to 8 to the floor 7
  // below it, did so 497 times in 25 s; off the bridge's side, a drop the guard has no say in, is the
  // way down (test:bridge-drop).
  const waterAt = (p: Pt) => bot.blockAt(new Vec3(p.x, p.y, p.z))?.name === 'water';
  mdn.getMoveDown = function (this: { maxDropDown: number; infiniteLiquidDropdownDistance: boolean }, node, neighbors) {
    const n = neighbors.length;
    moveDown.call(this, node, neighbors);
    for (let i = neighbors.length - 1; i >= n; i--) {
      const to = neighbors[i]!;
      if (
        (!this.infiniteLiquidDropdownDistance && node.y - to.y > this.maxDropDown) ||
        (node.y - to.y > 3 && !waterAt(to)) ||
        (dripstone !== undefined && bot.blockAt(new Vec3(to.x, to.y - 1, to.z))?.type === dripstone)
      )
        neighbors.splice(i, 1);
    }
  };
  // The dragon's breath: walk round the clouds (a cost on every move into one, diagonals and jumps
  // included), as a player does, not through them.
  const inCloud = cloudCost(bot);
  // And round the dragon's head and neck, which hurt whoever they touch.
  const byDragon = dragonCost(bot);
  // And no move that ends where lava is about to run in (see lavaRunsIn): whatever the move, a step,
  // a drop or a jump, the cell its feet end in. (The step costs above see only the cells a move passes
  // through at the top of a drop, not where it lands.)
  const runsIn = new Map<string, boolean>();
  let runsInAt = Date.now();
  const lavaComing = (x: number, y: number, z: number): boolean => {
    if (Date.now() - runsInAt > 1000) {
      runsIn.clear();
      runsInAt = Date.now();
    }
    const k = `${x},${y},${z}`;
    let v = runsIn.get(k);
    if (v === undefined) runsIn.set(k, (v = lavaRunsIn((q) => bot.blockAt(q), new Vec3(x, y, z))));
    return v;
  };
  const mn = m as unknown as { getNeighbors: (node: Pt) => Array<Pt & { cost: number }> };
  const neighbours = mn.getNeighbors;
  // Nor a drop of any kind onto pointed dripstone (the dig-down move is held back above): a stalagmite
  // doubles a fall and adds 2 blocks to it. The stalactite check's bot on side run 16's ground, its
  // stairs down in a geode, took a 2-block drop-down move onto one and lost 6 health.
  const ontoDripstone = (from: Pt, to: Pt) =>
    dripstone !== undefined && to.y < from.y && bot.blockAt(new Vec3(to.x, to.y - 1, to.z))?.type === dripstone;
  mn.getNeighbors = function (this: unknown, node) {
    const out = neighbours.call(this, node).filter((mv) => !lavaComing(mv.x, mv.y, mv.z) && !ontoDripstone(node, mv));
    for (const mv of out) mv.cost += inCloud(mv.x, mv.y, mv.z) + byDragon(mv.x, mv.y, mv.z);
    return out;
  };
  // No parkour jumps in the Nether or the End: a missed one lands in lava or the void (and on the
  // uneven caps of a nether forest's huge fungi they miss).
  const parkourHere = () => {
    const dim = String(bot.game?.dimension ?? '');
    m.allowParkour = !/nether|end/.test(dim);
  };
  parkourHere();
  bot.on('spawn', parkourHere);
  // A hook that throws does so inside the pathfinder's physics tick, where nothing catches it: the
  // process ends. Recording 70 ended that way, a step hook reading the position of a block in a chunk
  // not yet loaded. One that throws now leaves that move out, logged once a minute, and the walk goes on.
  const mh = m as unknown as Record<'exclusionStep' | 'exclusionBreak' | 'exclusionPlace', (b: unknown) => number>;
  for (const k of ['exclusionStep', 'exclusionBreak', 'exclusionPlace'] as const) {
    const hook = mh[k];
    let said = 0;
    mh[k] = function (this: unknown, b: unknown) {
      try {
        return hook.call(this, b);
      } catch (e) {
        if (Date.now() - said > 60_000) {
          said = Date.now();
          log.warn(`A pathfinder ${k} hook failed; that move is left out: ${(e as Error)?.stack ?? String(e)}`);
        }
        return 101;
      }
    };
  }
  bot.pathfinder.setMovements(m);
  bot.pathfinder.thinkTimeout = 10_000;
  // No stepping to the edge before a bridging block, nor back to the middle after it. After such a
  // block the pathfinder walks back to the middle of the block it stands on before it does anything
  // else, and nothing clears that spot: a bot that died bridging away from seven cave spiders
  // (recording 37) respawned 70 blocks away, and its pathfinder never made a plan again (8 minutes
  // of "no plan yet", standing at the spawn). The vanilla server needs neither step to place a block.
  (bot.pathfinder as unknown as { LOSWhenPlacingBlocks: boolean }).LOSWhenPlacingBlocks = false; // in the JS, not the typings
  bot.collectBlock.movements = m;
  // mineflayer-pvp otherwise installs its own default Movements on every attack, undoing all of the above.
  if (bot.pvp) bot.pvp.movements = m;
  return m;
}

export async function createAgentBot(config: Config): Promise<AgentBot> {
  installFastBlockSearch();
  const bot = mineflayer.createBot({
    host: config.mc.host,
    port: config.mc.port,
    username: config.mc.username,
    auth: 'offline',
    ...(config.mc.version ? { version: config.mc.version } : {}),
    checkTimeoutInterval: 60_000,
  });
  // Entity speeds, the bot's own knock-back with them, at the scale 26.1 sends (see velocity.ts).
  fixPackedSpeeds(bot);
  // Digs the server dropped: the block goes back in the bot's world, as the game's client puts it back (see digAck.ts).
  installDigAck(bot);
  trackAir(bot);
  clearEffectsOnDeath(bot);
  trackRiders(bot);
  trackSightings(bot);
  trackTrail(bot);
  bot.loadPlugin(pathfinder);
  endSearchOnArrival(bot);
  bot.loadPlugin(toolPkg.plugin);
  bot.loadPlugin(collectBlockPkg.plugin);
  bot.loadPlugin(pvpPkg.plugin);
  // bot.look only exists once the physics plugin is in, after login.
  bot.once('spawn', () => installGazeGuard(bot));
  // bot.dig too comes with a plugin mineflayer loads after the version is known.
  bot.once('spawn', () => installDigGuard(bot));
  bot.once('spawn', () => installToolEconomy(bot));
  // bot.attack too: a sword's sweep must not catch a zombified piglin beside the target.
  bot.once('spawn', () => installSweepGuard(bot));
  // bot.blockAt too: a cache for it while the pathfinder searches (see searchCache.ts).
  bot.once('spawn', () => installSearchBlockCache(bot));
  // And no hit on a mob behind a wall, which the server would take (see hitSight.ts).
  bot.once('spawn', () => installHitSightGuard(bot));
  // And bot.placeBlock: a tower block goes in once the feet are above its cell (see towerPlace.ts).
  // And an unfinished path search goes on past a block the walk itself dug or put down as planned
  // (see ownChanges.ts). And the game's own step up a low lip under a ceiling, for the bot's moves
  // and the pathfinder's tests of them (see stepUp.ts). One listener for all three: an eleventh on
  // 'spawn' sets off Node's leak warning.
  bot.once('spawn', () => {
    installTowerPlace(bot);
    installOwnChangeFilter(bot);
    installStepUp(bot.physics as unknown as PhysicsLike);
  });
  installDigWatchdog(bot);
  // Which windows open, for the logs: one opened by putting a block against a furnace or table
  // makes the server ignore clicks in the inventory until it is closed.
  bot.on('windowOpen', (w) => log.debug(`window opened: ${w.type} (id ${w.id})`));
  // After the pathfinder's own tick handler, so the crouch applies to the step it has just set up.
  guardEdges(bot);
  guardJumps();
  guardDive(bot);

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => fail(new Error('Timed out after 60s waiting to spawn')), 60_000);
    const fail = (err: Error) => {
      clearTimeout(timer);
      bot.removeListener('spawn', ok);
      reject(err);
    };
    const ok = () => {
      clearTimeout(timer);
      bot.removeListener('error', onError);
      bot.removeListener('kicked', onKicked);
      bot.removeListener('end', onEnd);
      resolve();
    };
    const onError = (err: Error) => fail(new Error(`Could not connect to ${config.mc.host}:${config.mc.port}: ${err.message}`));
    const onKicked = (reason: unknown) => fail(new Error(`Kicked by server: ${JSON.stringify(reason)}`));
    const onEnd = (reason: string) => fail(new Error(`Connection closed before spawning: ${reason}`));
    bot.once('spawn', ok);
    bot.once('error', onError);
    bot.once('kicked', onKicked);
    bot.once('end', onEnd);
  });

  const mcData = minecraftData(bot.version);
  fixToolData(mcData);
  if (bot.registry !== (mcData as unknown)) fixToolData(bot.registry as unknown as IndexedData);
  configureMovements(bot, mcData);
  await bot.waitForChunksToLoad();
  return { bot, mcData };
}
