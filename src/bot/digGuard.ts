// A player doesn't dig out the block under their own feet over a drop they can't see the bottom of.
// The skills dig through mineflayer-collectblock and the pathfinder as well as by hand, so the check
// sits on bot.dig itself: one bot in a big cave mined the ore it stood on and fell 24 blocks.

import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { GUARDED_BY_PIGLINS, piglinInAngerBox } from './piglinGuard.js';

type BlockLike = { name: string; boundingBox: string } | null;

/**
 * How far the bot would fall if the block at `pos` were dug out from under it, or 0 when it isn't
 * standing on that block alone (on top of it, with no other block under its feet), or would land in
 * water. Lava under it counts as a long fall.
 */
export function dropIfDug(blockAt: (p: Vec3) => BlockLike, feet: Vec3, pos: Vec3): number {
  if (Math.abs(feet.y - (pos.y + 1)) > 0.1) return 0;
  const half = 0.3;
  const xs = [Math.floor(feet.x - half), Math.floor(feet.x + half)];
  const zs = [Math.floor(feet.z - half), Math.floor(feet.z + half)];
  if (!xs.includes(pos.x) || !zs.includes(pos.z)) return 0;
  // Another block under its feet still holds it up.
  for (const x of new Set(xs)) {
    for (const z of new Set(zs)) {
      if (x === pos.x && z === pos.z) continue;
      if (blockAt(new Vec3(x, pos.y, z))?.boundingBox === 'block') return 0;
    }
  }
  for (let y = pos.y - 1; y >= pos.y - 40; y--) {
    const b = blockAt(new Vec3(pos.x, y, pos.z));
    if (!b) return 0; // not loaded: no telling
    if (b.name === 'water' || b.name === 'bubble_column') return 0;
    if (b.name === 'lava') return 99;
    if (b.boundingBox === 'block') return pos.y - y;
  }
  return 99;
}

/** The health a fall of `drop` blocks takes: n - 3 for n blocks; lava or no ground in sight, all of it. */
export function fallCost(drop: number): number {
  return drop >= 99 ? Infinity : Math.max(0, drop - 3);
}

/** A drop the code has looked at first, per bot: the block to dig and until when. */
const planned = new WeakMap<object, { key: string; until: number }>();
const keyOf = (p: Vec3) => `${p.x},${p.y},${p.z}`;

/**
 * Let the guard pass digs of the block at `pos` under the bot's feet for the next `ms`, or, with no
 * `pos`, no longer: a drop the code has looked at first, as a player looks down before jumping (see
 * dropOutOfWalls: its own bridge's ground under it, and health to take the fall). Without it the
 * guard turned down every such drop: the first runs of the way down out of the reflexes' walls on a
 * bridge failed 3 turns of 3 on "Not digging the netherrack the bot stands on".
 */
export function allowDropDig(bot: object, pos?: Vec3, ms = 10_000): void {
  if (pos) planned.set(bot, { key: keyOf(pos), until: Date.now() + ms });
  else planned.delete(bot);
}

/** Make bot.dig refuse to dig the block under the bot's feet where that would be a fall of 4 or more. */
export function installDigGuard(bot: Bot): void {
  const dig = bot.dig.bind(bot);
  (bot as unknown as { dig: typeof bot.dig }).dig = ((block: { position: Vec3; name: string }, ...rest: unknown[]) => {
    const drop = bot.entity ? dropIfDug((p) => bot.blockAt(p) as BlockLike, bot.entity.position, block.position) : 0;
    const ok = planned.get(bot);
    if (drop > 3 && !(ok && ok.until > Date.now() && ok.key === keyOf(block.position))) {
      const what = drop >= 99 ? 'lava or a long drop' : `a drop of ${drop} blocks`;
      return Promise.reject(new Error(`Not digging the ${block.name} the bot stands on: ${what} below it. Dig it from the side.`));
    }
    // Gold ore, gold blocks, gilded blackstone, chests: not with a piglin within 16 blocks, which
    // breaking one turns on the bot, every one of them, seen or not (see piglinGuard.ts). Here as a
    // last word for every dig (collectBlock's, the pathfinder's, the reflexes'); walks, tunnels and
    // mineBlock keep off such blocks before they get this far.
    if (GUARDED_BY_PIGLINS.test(block.name)) {
      const pig = piglinInAngerBox(bot);
      if (pig) {
        return Promise.reject(
          new Error(`Not breaking the ${block.name}: a piglin ${bot.entity.position.distanceTo(pig.position).toFixed(0)} blocks off, and breaking it turns every piglin within 16 blocks on the bot`),
        );
      }
    }
    return (dig as (...a: unknown[]) => Promise<void>)(block, ...rest);
  }) as typeof bot.dig;
}
