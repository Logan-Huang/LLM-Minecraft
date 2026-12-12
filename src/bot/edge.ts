/**
 * Crouch at the edge of a deep drop, as a player does: on the ground, the step the bot is taking
 * would go over a drop deeper than the pathfinder may jump down, or onto lava, so hold sneak, which
 * keeps a player from walking off an edge (prismarine-physics clips the move the same way). Whatever
 * is moving the bot: the pathfinder on stale ground, a fight's footwork, a knock-back while standing.
 * A bot on top of a pillar it had just built over the Nether's lava sea walked off its west side,
 * 64 blocks up, and died in the lava.
 */
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';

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

/** How far ahead of the bot's centre to look: past the half-width of its feet, and a tick or two of a sprint. */
const AHEAD = [0.4, 0.7, 1.0];

/**
 * Whether the bot, at `pos` moving along `dir` (a unit vector on the ground), is about to step over
 * a deep drop (see deepDropAt).
 */
export function edgeAhead(blockAt: (p: Vec3) => BlockLike, pos: Vec3, dir: { x: number; z: number }, maxDrop: number): boolean {
  // Standing over the drop already (the centre past the edge), the next step is what counts all the same.
  return AHEAD.some((a) => deepDropAt(blockAt, { x: pos.x + dir.x * a, z: pos.z + dir.z * a }, pos.y, maxDrop));
}

/** Hold sneak at deep edges for as long as the bot runs. */
export function guardEdges(bot: Bot): void {
  let held = false;
  const release = () => {
    if (held && bot.getControlState('sneak')) bot.setControlState('sneak', false);
    held = false;
  };
  bot.on('physicsTick', () => {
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
