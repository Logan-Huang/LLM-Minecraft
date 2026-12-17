/**
 * Blocks the pathfinder puts where the bot is standing.
 *
 * The pathfinder climbs a step it has to build by stepping aside, putting a block in the cell it
 * left and jumping onto it. Its search for a path often runs over several ticks; each time a fuller
 * result comes in it drops from the front the steps it takes as done, and it takes the step aside as
 * done when the bot is nearer the next step than that step is (mineflayer-pathfinder's
 * pathFromPlayer). The bot, still in the cell, then put the block into it: the server turns down a
 * block put into a player, the pathfinder planned the same again, and so on. Recording 82's bot,
 * walking back to its death spot, jumped and stood for 8 s at a time without its block going in
 * ("Stuck: placing for 8s ... and it does not take", 11 to 21 failed placements a walk) and was shot
 * by a skeleton; a pearls bench bot failed 50 placements on one walk to a warped forest in the Nether. So: no block
 * planned into the cells the bot stands in when the search starts, but by a tower step (a block put
 * under the bot as it jumps), and a placement into the bot's own cells that still comes fails at
 * once, without a packet the server would turn down.
 *
 * And a tower block (put under the bot as it jumps) is sent only once the server has the bot's feet
 * above its cell, with the look snapped to the block's top, not turned: mineflayer's placeBlock turns
 * the head at most 0.15 rad a tick before it sends, and from straight ahead to straight down that is
 * half a jump.
 */
import type { Bot } from 'mineflayer';
import type { Vec3 } from 'vec3';
import { log } from '../log/logger.js';

/** A player's box: 0.6 wide, 1.8 high, feet at `pos`. */
const HALF_WIDTH = 0.3;
const HEIGHT = 1.8;

/** Whether a player's box with its feet at `pos` takes up any of the block cell at `cell` (touching is not taking up). */
export function boxInCell(pos: { x: number; y: number; z: number }, cell: { x: number; y: number; z: number }): boolean {
  return (
    pos.x - HALF_WIDTH < cell.x + 1 &&
    pos.x + HALF_WIDTH > cell.x &&
    pos.z - HALF_WIDTH < cell.z + 1 &&
    pos.z + HALF_WIDTH > cell.z &&
    pos.y < cell.y + 1 &&
    pos.y + HEIGHT > cell.y
  );
}

/** Where the bot stood when the pathfinder last began a search, by bot. */
const planStarts = new WeakMap<object, { x: number; y: number; z: number }>();

/** Note where the bot stands each time the pathfinder begins a search (its getPathTo). Once a bot. */
export function trackPlanStart(bot: Bot): void {
  const pf = (bot as unknown as { pathfinder?: { getPathTo: (...a: unknown[]) => unknown } }).pathfinder;
  if (!pf || planStarts.has(bot)) return;
  const getPathTo = pf.getPathTo;
  planStarts.set(bot, bot.entity?.position?.clone?.() ?? { x: NaN, y: NaN, z: NaN });
  pf.getPathTo = (...a: unknown[]) => {
    if (bot.entity?.position) planStarts.set(bot, bot.entity.position.clone());
    return getPathTo(...a);
  };
}

/** Whether `cell` is one the bot's box was in when the pathfinder began its search. */
export function inPlanStart(bot: object, cell: { x: number; y: number; z: number }): boolean {
  const s = planStarts.get(bot);
  return Boolean(s) && boxInCell(s!, cell);
}

/** Ticks to wait for the feet to clear the cell: two jumps. */
export const TOWER_WAIT_TICKS = 24;

type PlaceBot = {
  entity: { position: Vec3; onGround: boolean };
  getControlState(k: 'jump'): boolean;
  once(event: 'physicsTick', f: () => void): unknown;
  removeListener(event: 'physicsTick', f: () => void): unknown;
  placeBlock(ref: unknown, face: Vec3): Promise<void>;
  _placeBlockWithOptions?: (ref: unknown, face: Vec3, o: object) => Promise<void>;
  heldItem?: { name: string } | null;
  blockAt?: (p: Vec3) => { name: string } | null;
};

/** The next physics tick, resumed after mineflayer has sent that tick's position. */
function nextTick(bot: PlaceBot): Promise<void> {
  return new Promise((resolve) => bot.once('physicsTick', resolve));
}

/**
 * Wrap `bot.placeBlock` for a block into a cell the bot's box is in. With jump held (a tower step):
 * wait (up to TOWER_WAIT_TICKS) for a tick whose position, already sent, has the box out of the cell,
 * then place with the look snapped. With jump not held, on the ground: fail at once, as the server
 * would. Any other placement is as before. An error is what the pathfinder takes as a failed
 * placement: it plans again from where the bot is.
 */
export function installTowerPlace(bot: Bot | PlaceBot): void {
  const b = bot as PlaceBot;
  const original = b.placeBlock.bind(b);
  const place = async (ref: unknown, face: Vec3) => {
    const cell = (ref as { position: Vec3 }).position.plus(face);
    if (!boxInCell(b.entity.position, cell)) return original(ref, face);
    if (!b.getControlState('jump')) {
      if (b.entity.onGround) throw new Error(`Not putting a block at ${cell}: the bot is standing in that cell`);
      return original(ref, face);
    }
    if (!b._placeBlockWithOptions) return original(ref, face);
    // Called from a promise after the tick: the position the server has is the bot's position now.
    for (let i = 0; boxInCell(b.entity.position, cell); i++) {
      if (i >= TOWER_WAIT_TICKS) throw new Error(`Tower block at ${cell}: the feet did not get above the cell in ${TOWER_WAIT_TICKS} ticks`);
      if (!b.getControlState('jump') && b.entity.onGround) throw new Error(`Tower block at ${cell}: no longer jumping`);
      await nextTick(b);
    }
    return b._placeBlockWithOptions(ref, face, { swingArm: 'right', forceLook: true });
  };
  // Why placements fail, for the logs: the pathfinder drops the error and only plans again, and
  // recording 84's walks in a mine started over 57 to 164 times a walk on "place error" with nothing
  // to say what the error was. One line in 3 s at most, with the count of the rest.
  const failed = { n: 0, at: 0 };
  // What was in hand as the placement went out: the error is read later, and recording 89's lines
  // named a pickaxe at that point (27 of 33 such lines) with no way to tell whether it was held
  // when the packet was sent or equipped since (the pathfinder starts a dig once its path resets).
  let sentWith: string | undefined;
  const genericPlace = (b as { _genericPlace?: (...a: unknown[]) => Promise<unknown> })._genericPlace;
  if (genericPlace) {
    (b as { _genericPlace?: (...a: unknown[]) => Promise<unknown> })._genericPlace = (...a: unknown[]) => {
      sentWith = b.heldItem?.name ?? 'nothing';
      return genericPlace.apply(b, a);
    };
  }
  b.placeBlock = async (ref: unknown, face: Vec3) => {
    sentWith = undefined;
    try {
      return await place(ref, face);
    } catch (err) {
      failed.n++;
      if (Date.now() - failed.at > 3000) {
        const cell = (ref as { position: Vec3 }).position.plus(face);
        const p = b.entity.position;
        const there = b.blockAt?.(cell)?.name ?? '?';
        const more = failed.n > 1 ? ` (and ${failed.n - 1} more since the last such line)` : '';
        log.debug(
          `placeBlock: ${sentWith ?? 'not sent'} (now ${b.heldItem?.name ?? 'nothing'}) into ${cell} (${there}) from (${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}) failed: ${String((err as Error)?.message ?? err).slice(0, 120)}${more}`,
        );
        failed.at = Date.now();
        failed.n = 0;
      }
      throw err;
    }
  };
}
