import { createRequire } from 'node:module';
import type { Bot } from 'mineflayer';

/**
 * A block cache for the pathfinder's search, one synchronous step of it at a time.
 *
 * Each step of a search (`AStar.compute`, about 40 ms of a tick) looks up the same cells many times
 * over: the pathfinder's own moves read the cells round each node it opens, and the bot's cost hooks
 * (lava beside, drops, water overhead, edges...) read them again. Each `bot.blockAt` builds a new
 * block object from the chunk (its state, biome, light and block entity), and in a profile of a walk
 * on a fortress's open ground those lookups took about two thirds of the search: it opened 7103 nodes
 * in its 10 s, 710 a second, and never got to a rod 14 blocks off (test:rod-walk).
 *
 * While a step runs, `bot.blockAt` answers from a cache that lives for that step only: nothing in the
 * world changes in the middle of one (the server's packets wait for it), so nothing in it goes stale.
 * Outside a search it is the plain `bot.blockAt`.
 */
const require = createRequire(import.meta.url);
type Compute = (this: { movements?: { bot?: Bot } }) => unknown;
// Keyed by a number within 512 blocks of the bot (a small integer, quick to look up), else by text.
type Cache = { ox: number; oz: number; near: Map<number, unknown>; far: Map<string, unknown> };
const caches = new WeakMap<Bot, Cache>();
let installed = false;

function wrapCompute(): void {
  if (installed) return;
  installed = true;
  const AStar = require('mineflayer-pathfinder/lib/astar.js') as { prototype: { compute: Compute } };
  const compute = AStar.prototype.compute;
  AStar.prototype.compute = function (this: { movements?: { bot?: Bot } }) {
    const bot = this.movements?.bot;
    if (!bot || caches.has(bot)) return compute.call(this);
    const p = bot.entity?.position;
    caches.set(bot, { ox: Math.floor(p?.x ?? 0), oz: Math.floor(p?.z ?? 0), near: new Map(), far: new Map() });
    try {
      return compute.call(this);
    } finally {
      caches.delete(bot);
    }
  };
}

/** Serve `bot.blockAt` from a per-step cache while the bot's pathfinder searches (see above). */
export function installSearchBlockCache(bot: Bot): void {
  wrapCompute();
  const blockAt = bot.blockAt.bind(bot);
  (bot as unknown as { blockAt: (p: { x: number; y: number; z: number }, extraInfos?: boolean) => unknown }).blockAt = (p, extraInfos = true) => {
    const cache = caches.get(bot);
    if (!cache || !p) return blockAt(p as never, extraInfos);
    const x = Math.floor(p.x) - cache.ox + 512;
    const y = Math.floor(p.y) + 256;
    const z = Math.floor(p.z) - cache.oz + 512;
    if (x >= 0 && x < 1024 && y >= 0 && y < 1024 && z >= 0 && z < 1024) {
      const k = (x << 20) | (y << 10) | z;
      let b = cache.near.get(k);
      if (b === undefined) {
        b = blockAt(p as never, extraInfos);
        cache.near.set(k, b);
      }
      return b;
    }
    const k = `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
    let b = cache.far.get(k);
    if (b === undefined) {
      b = blockAt(p as never, extraInfos);
      cache.far.set(k, b);
    }
    return b;
  };
}
