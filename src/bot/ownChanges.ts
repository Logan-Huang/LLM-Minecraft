/**
 * No new search for a block the walk itself dug or put down as it planned, while the search for its
 * way has not ended.
 *
 * mineflayer-pathfinder throws its path away and searches again whenever a block near the path
 * changes ('block_updated'), and that takes in the blocks its own path digs and puts down: the change
 * it planned for. On easy ground a search ends within a tick and nothing shows. On hard ground it
 * runs for seconds, and while it runs the bot follows the best part-way path found so far ('partial'),
 * digging and putting down blocks as that path says; each such block then threw the unfinished search
 * away, and a new one began. On the rod-walk ground (a blaze rod on a wall top 14 blocks from a
 * floating perch, `npm run test:rod-walk`) no search got to its end: the walk started over at its own
 * blocks every second or two, put down and dug out the same few blocks by the perch over and over,
 * 800 plans in 40 s, and was still 13 blocks from the rod at the end (`--events`).
 *
 * So while the last plan was part-way, the pathfinder's block-update listener passes over a change at
 * a cell it was digging (now with no collision box and no liquid) or putting a block into (now a full
 * block), once, within 30 s, and the search goes on. Once a search has ended, every change starts it
 * over as before: the pathfinder plans each move against the world as it is at the search, so a whole
 * plan holds moves that the blocks it digs and puts down on the way make wrong (a block to put down
 * where one now is, one to dig that is gone), and starting over is what puts them right. Passing over
 * those too, a tower got no higher after its first blocks (tower-place: 3 rounds up of 13, against
 * 10 of 10), and a tunnel under a lava sea stood 8 s at a time "placing" (portal-lava: 0 of 3, against
 * 3 of 3). Any other change near the path, a dig or block of the bot's own outside the pathfinder's
 * plan included, still starts a new search.
 */
import type { Bot } from 'mineflayer';
import type { Vec3 } from 'vec3';
import { log } from '../log/logger.js';

type Cell = { x: number; y: number; z: number };
type BlockLike = { position: Vec3; name: string; boundingBox?: string } | null;
type Listener = (oldBlock: BlockLike, newBlock: BlockLike) => void;

const HOLD_MS = 30_000;
const key = (p: Cell) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;

/** Whether a block update is the change the pathfinder's own dig or placement at that cell made. */
export function isPlannedChange(own: Map<string, { at: number; dig: boolean }>, oldBlock: BlockLike, newBlock: BlockLike, now = Date.now()): boolean {
  if (!oldBlock || !newBlock) return false;
  const k = key(oldBlock.position);
  const o = own.get(k);
  if (!o) return false;
  if (now - o.at > HOLD_MS) {
    own.delete(k);
    return false;
  }
  const liquid = /water|lava/.test(newBlock.name);
  const ok = o.dig ? newBlock.boundingBox === 'empty' && !liquid : newBlock.boundingBox === 'block';
  if (ok) own.delete(k);
  return ok;
}

export function installOwnChangeFilter(bot: Bot): void {
  const pf = bot.pathfinder as Partial<Bot['pathfinder']> | undefined;
  const listeners = (bot.listeners('blockUpdate') as Listener[]).filter((f) => /block_updated/.test(String(f)));
  if (!pf || listeners.length !== 1) {
    log.debug(`ownChanges: not installed (${listeners.length} pathfinder block listeners)`);
    return;
  }
  const own = new Map<string, { at: number; dig: boolean }>();
  const b = bot as unknown as {
    dig: (block: { position: Vec3 }, ...rest: unknown[]) => Promise<void>;
    placeBlock: (ref: { position: Vec3 }, face: Vec3, ...rest: unknown[]) => Promise<void>;
  };
  const dig = b.dig.bind(bot);
  b.dig = (block, ...rest) => {
    if (block?.position && pf.isMining?.()) own.set(key(block.position), { at: Date.now(), dig: true });
    return dig(block, ...rest);
  };
  const place = b.placeBlock.bind(bot);
  b.placeBlock = (ref, face, ...rest) => {
    if (ref?.position && face && pf.isBuilding?.()) own.set(key(ref.position.plus(face)), { at: Date.now(), dig: false });
    return place(ref, face, ...rest);
  };
  // Whether the search now running has not ended: its last plan was part-way.
  let searching = false;
  bot.on('path_update', ((r: { status?: string }) => (searching = r.status === 'partial')) as never);
  for (const e of ['path_reset', 'goal_updated', 'path_stop']) bot.on(e as never, (() => (searching = false)) as never);
  const reset = listeners[0]!;
  bot.removeListener('blockUpdate', reset as never);
  bot.on('blockUpdate', ((oldBlock: BlockLike, newBlock: BlockLike) => {
    if (isPlannedChange(own, oldBlock, newBlock) && searching) return;
    reset(oldBlock, newBlock);
  }) as never);
}
