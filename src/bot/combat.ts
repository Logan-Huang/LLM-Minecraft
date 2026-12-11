// Critical hits, the way players land them: jump just before the weapon has recharged, and the hit
// lands on the way down for half as much damage again. mineflayer-pvp times the swings to the
// weapon's cooldown (and raises the shield between them); this only adds the jump.

import type { Bot } from 'mineflayer';
import type { Vec3 } from 'vec3';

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
    if (riskyFooting(bot)) return;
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

/** Lava within 3 blocks, or a drop of more than 2 right beside the bot: no jumping or chasing here. */
export function riskyFooting(bot: Bot): boolean {
  return riskyAt(bot, bot.entity.position.floored());
}

/** riskyFooting for a spot the bot could stand at (its feet block). */
export function riskyAt(bot: Bot, feet: Vec3): boolean {
  for (let dx = -3; dx <= 3; dx++) {
    for (let dz = -3; dz <= 3; dz++) {
      for (let dy = -2; dy <= 1; dy++) {
        if (bot.blockAt(feet.offset(dx, dy, dz))?.name === 'lava') return true;
      }
    }
  }
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    let open = 0;
    for (let dy = -1; dy >= -3; dy--) if (bot.blockAt(feet.offset(dx!, dy, dz!))?.boundingBox === 'empty') open++;
    if (open === 3) return true;
  }
  return false;
}

const FLYERS = new Set(['blaze', 'ghast', 'phantom', 'vex', 'bee', 'allay', 'breeze']);

/** A flying mob over lava or a drop: chasing it walks the bot to the edge. Wait for it to come close instead. */
export function unsafeToChase(bot: Bot, target: { name?: string; position: { x: number; y: number; z: number } }): boolean {
  if (!FLYERS.has(target.name ?? '')) return false;
  const base = bot.entity.position.floored();
  const tx = Math.floor(target.position.x);
  const tz = Math.floor(target.position.z);
  // What lies under it, from its height down to a little below the bot.
  for (let y = Math.floor(target.position.y); y >= base.y - 4; y--) {
    const b = bot.blockAt(base.offset(tx - base.x, y - base.y, tz - base.z));
    if (!b) return true;
    if (b.name === 'lava') return true;
    if (b.boundingBox === 'block') return y < base.y - 2;
  }
  return true;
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
