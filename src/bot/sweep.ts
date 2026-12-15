import type { Bot } from 'mineflayer';
import type { Entity } from 'prismarine-entity';
import { log } from '../log/logger.js';

/**
 * A sword's full-strength hit on the ground sweeps: it also hits whatever stands within a block of the
 * target. Mobs that leave a player alone until hit, and then bring every other one of their kind near
 * down on it, must not be in that sweep. A pearl hunter fighting an enderman had three zombified
 * piglins on it moments later, and died.
 */
export const SWEEP_SPARE = new Set(['zombified_piglin', 'piglin', 'enderman', 'iron_golem', 'wolf', 'bee']);

interface Box {
  x: number;
  y: number;
  z: number;
  width: number;
  height: number;
}

/**
 * Would a sweep from a hit on `target` catch `other`? Vanilla takes the target's box grown by a block
 * sideways and a quarter up and down, and anything in it under 3 blocks from the player. A little
 * slack sideways, as both move between this check and the server's.
 */
export function sweepCatches(player: { x: number; y: number; z: number }, target: Box, other: Box): boolean {
  const reach = target.width / 2 + 1 + other.width / 2 + 0.2;
  if (Math.abs(other.x - target.x) > reach || Math.abs(other.z - target.z) > reach) return false;
  if (other.y > target.y + target.height + 0.25 || other.y + other.height < target.y - 0.25) return false;
  return (other.x - player.x) ** 2 + (other.y - player.y) ** 2 + (other.z - player.z) ** 2 < 9;
}

const box = (e: Entity): Box => ({ x: e.position.x, y: e.position.y, z: e.position.z, width: e.width ?? 0.6, height: e.height ?? 1.8 });

/**
 * Hold a sword swing while it would sweep one of those mobs, as a player waits for the piglin to step
 * aside. Not for long, though (a fight can't stall on it): after 2.5 s on the same target the hit goes.
 * In the air the hit is a critical one, which doesn't sweep, so that one always goes.
 */
export function installSweepGuard(bot: Bot): void {
  const attack = bot.attack.bind(bot) as (target: Entity, swing?: boolean) => void;
  let held: { id: number; since: number } | undefined;
  let lastLog = 0;
  (bot as unknown as { attack: Bot['attack'] }).attack = (target: Entity, swing?: boolean) => {
    const sword = /_sword$/.test(bot.heldItem?.name ?? '');
    // Already fighting piglins, the others near have come for the bot anyway. A target with no
    // position (a part of the dragon, hit by its id alone) is let through.
    if (target?.position && sword && bot.entity?.onGround && !/piglin/.test(target.name ?? '')) {
      const me = bot.entity.position;
      const spare = Object.values(bot.entities).find(
        (e) => e !== target && e !== bot.entity && e.isValid !== false && SWEEP_SPARE.has(e.name ?? '') && sweepCatches(me, box(target), box(e)),
      );
      if (spare) {
        const now = Date.now();
        if (held?.id !== target.id) held = { id: target.id, since: now };
        if (now - held.since < 2500) {
          if (now - lastLog > 2000) {
            lastLog = now;
            log.debug(`sweep: held a swing at ${target.name}: a ${spare.name} ${spare.position.distanceTo(target.position).toFixed(1)} blocks from it would be hit too`);
          }
          return;
        }
      } else held = undefined;
    }
    return attack(target, swing);
  };
}
