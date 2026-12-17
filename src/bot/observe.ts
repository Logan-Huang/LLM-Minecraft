// Builds the compact text snapshot the LLM sees each turn.

import type { Bot } from 'mineflayer';
import type { Entity } from 'prismarine-entity';
import { Vec3 } from 'vec3';
import { emptySlots, equipment, inventoryCounts, wearingOut } from './inventory.js';
import { describeDanger } from './danger.js';
import { sightOf } from './sightings.js';
import type { IndexedData } from 'minecraft-data';

const AIR = new Set(['air', 'cave_air', 'void_air']);
const NOTABLE_EXACT = new Set([
  'stone', 'cobblestone', 'deepslate', 'sand', 'gravel', 'clay', 'water', 'lava', 'obsidian',
  'crafting_table', 'furnace', 'blast_furnace', 'smoker', 'chest', 'barrel', 'nether_portal',
  'end_portal_frame', 'end_portal', 'spawner', 'sugar_cane', 'wheat', 'pumpkin', 'melon',
  'ancient_debris', 'glowstone', 'magma_block', 'soul_sand', 'netherrack', 'end_stone', 'bookshelf',
]);

/** Kinds a player knows of only on seeing them: listed in the snapshot only when in plain sight. */
const HIDDEN = /_ore$|^(ancient_debris|spawner|end_portal_frame|end_portal)$/;

export function isNotableBlock(name: string): boolean {
  return (
    NOTABLE_EXACT.has(name) ||
    name.endsWith('_ore') ||
    name.endsWith('_log') ||
    name.endsWith('_stem') ||
    name.endsWith('_bed') ||
    name === 'nether_wart'
  );
}

export interface BlockScan {
  counts: Map<string, number>;
  nearest: Map<string, { pos: Vec3; dist: number }>;
}

const stateNameCache = new WeakMap<object, Map<number, string>>();

/** Scan a cube around the bot using raw state ids (much faster than bot.blockAt for 35k blocks). */
export function scanBlocks(bot: Bot, mcData: IndexedData, radius = 16): BlockScan {
  let names = stateNameCache.get(mcData);
  if (!names) {
    names = new Map();
    stateNameCache.set(mcData, names);
  }
  const counts = new Map<string, number>();
  const nearest = new Map<string, { pos: Vec3; dist: number }>();
  const origin = bot.entity.position;
  const c = origin.floored();
  const p = new Vec3(0, 0, 0);
  const world = bot.world as unknown as { getBlockStateId(pos: Vec3): number | undefined };
  const minY = (bot.game as unknown as { minY?: number }).minY ?? -64;
  const height = (bot.game as unknown as { height?: number }).height ?? 384;
  for (let dy = -radius; dy <= radius; dy++) {
    const y = c.y + dy;
    if (y < minY || y >= minY + height) continue;
    for (let dx = -radius; dx <= radius; dx++) {
      for (let dz = -radius; dz <= radius; dz++) {
        p.x = c.x + dx;
        p.y = y;
        p.z = c.z + dz;
        const sid = world.getBlockStateId(p);
        if (sid === undefined || sid === null) continue;
        let name = names.get(sid);
        if (name === undefined) {
          name = mcData.blocksByStateId[sid]?.name ?? 'unknown';
          names.set(sid, name);
        }
        if (AIR.has(name)) continue;
        // Ore, a spawner, a portal frame: only those a player standing here would see (see sightOf),
        // as the skills find them. The snapshot listed coal_ore 2 m off inside the rock of side run
        // 16's hillside, turn after turn, while the coal it could see was none: a model reading it
        // would dig straight to ore through rock, as no player can.
        if (HIDDEN.test(name) && !sightOf(bot, p.clone())?.equals(p)) continue;
        counts.set(name, (counts.get(name) ?? 0) + 1);
        if (isNotableBlock(name)) {
          const dist = Math.hypot(p.x + 0.5 - origin.x, p.y + 0.5 - origin.y, p.z + 0.5 - origin.z);
          const best = nearest.get(name);
          if (!best || dist < best.dist) nearest.set(name, { pos: p.clone(), dist });
        }
      }
    }
  }
  return { counts, nearest };
}

export function describeEntity(e: Entity): string {
  if (e.type === 'player' && e.username) return `player:${e.username}`;
  if (e.name === 'item') {
    try {
      const item = (e as unknown as { getDroppedItem?: () => { name: string; count: number } | null }).getDroppedItem?.();
      if (item) return `item:${item.name}x${item.count}`;
    } catch {
      /* metadata layout differs between versions */
    }
    return 'item';
  }
  return e.name ?? e.displayName ?? 'unknown';
}

export function isHostile(e: Entity, mcData: IndexedData): boolean {
  if (e.type === 'hostile') return true;
  const info = e.name ? (mcData.entitiesByName[e.name] as unknown as { category?: string; type?: string }) : undefined;
  return info?.type === 'hostile' || info?.category === 'Hostile mobs';
}

export function nearbyEntities(bot: Bot, radius = 32): Entity[] {
  const pos = bot.entity.position;
  return Object.values(bot.entities)
    .filter((e) => e !== bot.entity && e.position && e.position.distanceTo(pos) <= radius)
    .sort((a, b) => a.position.distanceTo(pos) - b.position.distanceTo(pos));
}

function timeOfDay(ticks: number): string {
  if (ticks < 12000) return 'day';
  if (ticks < 13000) return 'sunset';
  if (ticks < 23000) return 'night';
  return 'sunrise';
}

const fmt = (n: number) => (Math.round(n * 10) / 10).toString();
const fmtPos = (v: Vec3) => `(${Math.floor(v.x)}, ${Math.floor(v.y)}, ${Math.floor(v.z)})`;

export interface SnapshotOptions {
  radius?: number;
}

/**
 * Shut off from the sky (sky light at the head, whatever the time of day) under a good deal of rock:
 * in a mine or a cave, however high (a bot 70 blocks into a mountain at y 58 waited out the night in
 * a hole there). Not under the roof of a hole dug to wait out the night in, one or two blocks thick.
 */
export function underRock(bot: Pick<Bot, 'blockAt'>, pos: Vec3): boolean {
  const sky = (bot.blockAt(pos.offset(0, 1, 0)) as unknown as { skyLight?: number } | null)?.skyLight;
  if (sky === undefined) return false;
  const over = (q: Vec3) => {
    let solid = 0;
    for (let dy = 2; dy <= 25 && solid < 6; dy++) if (bot.blockAt(q.offset(0, dy, 0))?.boundingBox === 'block') solid++;
    return solid;
  };
  const own = over(pos);
  if (own > 0) return sky < 4 && own >= 6;
  // At the foot of a shaft one block wide, dug straight down from the open sky (recording 89's, from
  // y 102 to y 16): nothing solid straight up and the sky shows, but rock on three or four sides.
  let walls = 0;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) if (over(pos.offset(dx, 0, dz)) >= 6) walls++;
  return walls >= 3;
}

export function buildSnapshot(bot: Bot, mcData: IndexedData, opts: SnapshotOptions = {}): string {
  const radius = opts.radius ?? 16;
  const pos = bot.entity.position;
  const lines: string[] = [];
  const dimension = String(bot.game?.dimension ?? 'unknown').replace(/^minecraft:/, '');
  let biome = '';
  let under = '';
  let rock = '';
  try {
    const here = bot.blockAt(pos);
    const b = (here as unknown as { biome?: { name?: string } })?.biome;
    if (b?.name) biome = `, biome ${b.name}`;
    under = bot.blockAt(pos.offset(0, -1, 0))?.name ?? '';
    if (dimension === 'overworld' && underRock(bot, pos)) rock = ', under rock';
  } catch {
    /* chunk not loaded */
  }
  lines.push(`Position: x=${fmt(pos.x)} y=${fmt(pos.y)} z=${fmt(pos.z)} (${dimension}${biome}${under ? `, standing on ${under}` : ''}${rock})`);
  lines.push(
    `Health: ${fmt(bot.health)}/20  Food: ${bot.food}/20  Saturation: ${fmt(bot.foodSaturation ?? 0)}` +
      (bot.oxygenLevel !== undefined && bot.oxygenLevel >= 0 && bot.oxygenLevel < 20 ? `  Oxygen: ${bot.oxygenLevel}/20` : ''),
  );
  const t = bot.time?.timeOfDay ?? 0;
  lines.push(`Time: ${timeOfDay(t)} (${t}/24000)${bot.isRaining ? ', raining' : ''}`);

  const eq = equipment(bot);
  lines.push(`Equipped: hand=${eq.hand ?? 'empty'}, offhand=${eq.offhand ?? 'empty'}, armor=${eq.armor.length ? eq.armor.join(' ') : 'none'}`);
  const inv = Object.entries(inventoryCounts(bot)).sort((a, b) => b[1] - a[1]);
  lines.push(
    `Inventory (${emptySlots(bot)} empty slots): ${inv.length ? inv.map(([k, v]) => `${k} x${v}`).join(', ') : 'empty'}`,
  );
  const worn = wearingOut(bot);
  if (worn.length) {
    lines.push(`Wearing out: ${worn.map((w) => `${w.name} (${w.left}/${w.max} uses left)`).join(', ')}; make another before it breaks`);
  }

  const scan = scanBlocks(bot, mcData, radius);
  const counts = [...scan.counts.entries()].sort((a, b) => b[1] - a[1]);
  lines.push(
    `Blocks within ${radius}: ${counts.slice(0, 18).map(([k, v]) => `${k} ${v}`).join(', ')}${counts.length > 18 ? `, +${counts.length - 18} other types` : ''}`,
  );
  const notable = [...scan.nearest.entries()].sort((a, b) => a[1].dist - b[1].dist);
  if (notable.length) {
    lines.push(
      `Nearest notable blocks: ${notable
        .slice(0, 14)
        .map(([k, v]) => `${k} ${fmtPos(v.pos)} ${Math.round(v.dist)}m`)
        .join('; ')}`,
    );
  }

  const ents = nearbyEntities(bot, 32).slice(0, 12);
  lines.push(
    `Entities within 32: ${
      ents.length
        ? ents
            .map((e) => `${describeEntity(e)}${isHostile(e, mcData) ? '(hostile)' : ''} ${Math.round(e.position.distanceTo(pos))}m`)
            .join(', ')
        : 'none'
    }`,
  );
  const danger = describeDanger(bot);
  if (danger) lines.push(danger);
  return lines.join('\n');
}
