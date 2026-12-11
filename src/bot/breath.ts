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
  return Object.values(bot.entities ?? {}).filter((e) => e.name === 'area_effect_cloud');
}

/**
 * A path cost for a spot in or next to a cloud (within a block of its edge), so routes go round the
 * clouds as a player walks round them. The clouds are read at most every 200 ms: a path search asks
 * about thousands of spots.
 */
export function cloudCost(bot: Bot, cost = 40): (x: number, y: number, z: number) => number {
  let seen = { at: 0, list: [] as Array<{ x: number; y: number; z: number; r: number }> };
  return (x, y, z) => {
    if (Date.now() - seen.at > 200) seen = { at: Date.now(), list: clouds(bot).map((e) => ({ x: e.position.x, y: e.position.y, z: e.position.z, r: cloudRadius(e) + 1 })) };
    for (const c of seen.list) if (Math.hypot(c.x - x - 0.5, c.z - z - 0.5) <= c.r && c.y >= y - 1.5 && c.y <= y + 2) return cost;
    return 0;
  };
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

/** No cloud on the straight walk from `a` to `b` (sampled every block, `a` itself left out). */
export function clearLine(bot: Bot, a: Vec3, b: Vec3, margin = 1): boolean {
  const n = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z));
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    if (breathOver(bot, new Vec3(a.x + (b.x - a.x) * t, a.y, a.z + (b.z - a.z) * t), margin)) return false;
  }
  return true;
}

/**
 * A point on the ground a few blocks outside the cloud: away from its middle and, with the dragon
 * near (perched on the fountain, breathing), away from the dragon too, not round it onto the fountain.
 */
export function outOfCloud(bot: Bot, cloud: Entity, extra = 3): Vec3 {
  const me = bot.entity.position;
  const unit = (x: number, z: number): [number, number] => {
    const n = Math.hypot(x, z);
    return n < 1e-3 ? [0, 0] : [x / n, z / n];
  };
  let [ux, uz] = unit(me.x - cloud.position.x, me.z - cloud.position.z);
  const dragon = Object.values(bot.entities).find((e) => e.name === 'ender_dragon' && e.position.distanceTo(me) < 24);
  if (dragon) {
    const [ax, az] = unit(me.x - dragon.position.x, me.z - dragon.position.z);
    [ux, uz] = unit(ux + ax, uz + az);
  }
  if (ux === 0 && uz === 0) {
    // Right in the middle, or the dragon straight behind the cloud: go sideways.
    const [cx, cz] = unit(me.x - cloud.position.x, me.z - cloud.position.z);
    [ux, uz] = cx === 0 && cz === 0 ? [1, 0] : [-cz, cx];
  }
  const d = 2 * cloudRadius(cloud) + extra;
  return new Vec3(me.x + ux * d, me.y, me.z + uz * d);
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
