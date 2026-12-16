import type { Bot } from 'mineflayer';
import type { Entity } from 'prismarine-entity';
import { Vec3 } from 'vec3';
import { log } from '../log/logger.js';

/**
 * A player's swing lands on what the crosshair finds first, and a block in the way takes it. The
 * server takes an attack on anything within reach, wall or no wall, and mineflayer-pvp and the fight
 * code send one whenever the mob is near enough. A test bot walked round a pen of zombies it could
 * not get into and killed both through the pen's wall, a block thick.
 */

interface Box {
  position: { x: number; y: number; z: number };
  width?: number;
  height?: number;
}

/**
 * Points on the target's box to look for a clear line to from `eye`: the one nearest the eye, the
 * nearest column and the middle column at its feet, middle and head, the middle of its top, and its
 * eight corners: anything of it a player could put the crosshair on. Each a little inside the box, so
 * that a point is never on the face of a block it stands against. (With only the near side, the bot on
 * a hide pillar held a swing at a zombie at the pillar's foot whose head it could see over the edge.)
 */
export function boxPoints(eye: { x: number; y: number; z: number }, e: Box): Vec3[] {
  const w = (e.width ?? 0.6) / 2;
  const h = e.height ?? 1.8;
  const { x, y, z } = e.position;
  const inset = Math.min(0.05, w / 2, h / 4);
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo + inset, Math.min(hi - inset, v));
  const nx = clamp(eye.x, x - w, x + w);
  const nz = clamp(eye.z, z - w, z + w);
  const points = [new Vec3(nx, clamp(eye.y, y, y + h), nz)];
  for (const f of [0.15, 0.5, 0.85]) {
    points.push(new Vec3(nx, y + h * f, nz));
    points.push(new Vec3(x, y + h * f, z));
  }
  points.push(new Vec3(x, y + h - inset, z));
  for (const cy of [y + inset, y + h - inset]) {
    for (const cx of [x - w + inset, x + w - inset]) for (const cz of [z - w + inset, z + w - inset]) points.push(new Vec3(cx, cy, cz));
  }
  return points;
}

type Raycast = (from: Vec3, dir: Vec3, range: number) => { name?: string; position?: Vec3 } | null;

/**
 * A clear line from the bot's eyes to some point of the target's box: what it could hit, as a player
 * aiming there could. Undefined when nothing is in the way; otherwise the block in the way of the
 * nearest point.
 */
export function wallInTheWay(bot: Bot, target: Box): { name?: string; position?: Vec3 } | undefined {
  const raycast = (bot.world as unknown as { raycast?: Raycast } | undefined)?.raycast;
  if (typeof raycast !== 'function' || !bot.entity) return undefined;
  const eye = bot.entity.position.offset(0, (bot.entity as unknown as { height?: number }).height === 1.5 ? 1.27 : 1.62, 0);
  let first: { name?: string; position?: Vec3 } | undefined;
  for (const p of boxPoints(eye, target)) {
    const dist = eye.distanceTo(p);
    if (dist < 0.5) return undefined;
    try {
      const hit = raycast.call(bot.world, eye, p.minus(eye).normalize(), dist);
      if (!hit) return undefined;
      first ??= hit;
    } catch {
      return undefined;
    }
  }
  return first;
}

/**
 * Hold a hit on a mob that only a wall-hack could land: no clear line to any of it. The dragon (hit
 * by its parts, which the End code aims for itself) and a target with no position are let through.
 */
export function installHitSightGuard(bot: Bot): void {
  const attack = bot.attack.bind(bot) as (target: Entity, swing?: boolean) => void;
  let lastLog = 0;
  (bot as unknown as { attack: Bot['attack'] }).attack = (target: Entity, swing?: boolean) => {
    if (target?.position && target.name !== 'ender_dragon') {
      const wall = wallInTheWay(bot, target);
      if (wall) {
        const now = Date.now();
        if (now - lastLog > 2000) {
          lastLog = now;
          log.debug(`hit: held a swing at ${target.name} #${target.id}: ${wall.name ?? 'a block'}${wall.position ? ` at ${wall.position}` : ''} in the way`);
        }
        return;
      }
    }
    return attack(target, swing);
  };
}
