import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';

/**
 * Lava the bot has touched, remembered for 10 minutes, so the next walk keeps well clear of it. A
 * bot swimming to a tree past a lava pool on the shore went into it three times in 20 seconds, each
 * walk on the same line as the last.
 */
const burns = new WeakMap<Bot, Array<{ at: Vec3; until: number }>>();
const BURN_MS = 10 * 60_000;

/** Remember the lava within 2 blocks of the bot (call when it is in or touching lava). */
export function noteBurn(bot: Bot, now = Date.now()): number {
  const me = bot.entity?.position;
  if (!me) return 0;
  const list = (burns.get(bot) ?? []).filter((b) => b.until > now);
  const base = me.floored();
  let added = 0;
  for (let dx = -2; dx <= 2; dx++)
    for (let dy = -1; dy <= 2; dy++)
      for (let dz = -2; dz <= 2; dz++) {
        const p = base.offset(dx, dy, dz);
        if (bot.blockAt(p)?.name !== 'lava') continue;
        if (list.some((b) => b.at.equals(p))) continue;
        list.push({ at: p, until: now + BURN_MS });
        added++;
      }
  burns.set(bot, list.slice(-40));
  return added;
}

/** A remembered lava block within 2 blocks (flat) and 2 up or down of the cell at `p`. */
export function nearBurn(bot: Bot, p: { x: number; y: number; z: number }, now = Date.now()): boolean {
  const list = burns.get(bot);
  if (!list?.length) return false;
  return list.some((b) => b.until > now && Math.abs(b.at.y - p.y) <= 2 && Math.abs(b.at.x - p.x) <= 2 && Math.abs(b.at.z - p.z) <= 2);
}

/**
 * A remembered lava block that a step from `feet` to the cell `front` heads toward: within 2 blocks
 * across of `front`, from a block under it to three over, and nearer to `front` than to `feet`. A
 * step away from it, or along beside it, is no step toward it. Bench run 3's bot tunnelled west under
 * a lava pool in the Nether, the lava ran in through the roof, and it got out; the next two turns
 * tunnelled west into the same lava, still on fire, and the third time it died.
 */
export function burnAhead(bot: Bot, feet: Vec3, front: Vec3, now = Date.now()): Vec3 | undefined {
  const list = burns.get(bot);
  if (!list?.length) return undefined;
  const flat = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.z - b.z);
  return list.find(
    (b) =>
      b.until > now &&
      b.at.y - front.y >= -1 &&
      b.at.y - front.y <= 3 &&
      Math.abs(b.at.x - front.x) <= 2 &&
      Math.abs(b.at.z - front.z) <= 2 &&
      flat(front, b.at) < flat(feet, b.at),
  )?.at;
}

const SWIM = new Set(['water', 'bubble_column', 'kelp', 'kelp_plant', 'seagrass', 'tall_seagrass']);

/** A cell the bot swims in rather than stands in: it bobs out of the water and drifts off its line. */
export function isSwim(block: { name?: string } | null | undefined): boolean {
  return Boolean(block?.name && SWIM.has(block.name));
}

/**
 * Pathfinder step cost: well clear of lava it has touched lately (a cost, not a ban, on land; a ban
 * for a swim, where the bot cannot hold its line).
 */
export function burnStepCost(bot: Bot): (block: { position?: Vec3; name?: string } | null) => number {
  return (block) => (block?.position && nearBurn(bot, block.position) ? (isSwim(block) ? 101 : 60) : 0);
}
