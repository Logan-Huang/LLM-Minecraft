// The ender dragon's breath: a lingering purple cloud (an area_effect_cloud entity) where a dragon
// fireball lands, and a wider one in front of its head when it breathes while perched on the
// fountain. Standing in one costs about 3-4 health a second, armour or not.

import type { Bot } from 'mineflayer';
import type { Entity } from 'prismarine-entity';
import { Vec3 } from 'vec3';

/** The cloud's radius (metadata), or 3 when not known yet. */
export function cloudRadius(e: Entity): number {
  const r = (e.metadata as unknown[] | undefined)?.[8];
  return typeof r === 'number' && r > 0 && r < 12 ? r : 3;
}

function clouds(bot: Bot): Entity[] {
  return Object.values(bot.entities).filter((e) => e.name === 'area_effect_cloud');
}

/** A cloud the bot is standing in (or at the edge of). */
export function breathAt(bot: Bot, margin = 0.6): Entity | undefined {
  const me = bot.entity?.position;
  if (!me) return undefined;
  return clouds(bot).find((e) => {
    const r = cloudRadius(e) + margin;
    return Math.hypot(e.position.x - me.x, e.position.z - me.z) <= r && e.position.y >= me.y - 1 && e.position.y <= me.y + 2;
  });
}

/** True when any cloud covers this column at about this height. */
export function breathOver(bot: Bot, p: Vec3, margin = 1): boolean {
  return clouds(bot).some((e) => Math.hypot(e.position.x - p.x, e.position.z - p.z) <= cloudRadius(e) + margin && e.position.y >= p.y - 1.5 && e.position.y <= p.y + 2);
}

/** A point on the ground plane a few blocks outside the cloud, straight away from its middle. */
export function outOfCloud(bot: Bot, cloud: Entity, extra = 3): Vec3 {
  const me = bot.entity.position;
  let dx = me.x - cloud.position.x;
  let dz = me.z - cloud.position.z;
  const len = Math.hypot(dx, dz);
  if (len < 0.3) {
    // Right in the middle: away from the dragon if it is in sight, else any way.
    const dragon = Object.values(bot.entities).find((e) => e.name === 'ender_dragon');
    dx = dragon ? me.x - dragon.position.x : 1;
    dz = dragon ? me.z - dragon.position.z : 0;
  }
  const n = Math.hypot(dx, dz) || 1;
  const d = cloudRadius(cloud) + extra;
  return new Vec3(cloud.position.x + (dx / n) * d, me.y, cloud.position.z + (dz / n) * d);
}

/** On a one-block pillar: nowhere to step to at this height. */
export function onPillar(bot: Bot): boolean {
  const feet = bot.entity.position.floored();
  for (const [dx, dz] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ]) {
    if (bot.blockAt(feet.offset(dx!, -1, dz!))?.boundingBox === 'block') return false;
  }
  return true;
}
