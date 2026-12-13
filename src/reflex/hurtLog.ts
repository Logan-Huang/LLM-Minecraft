// What hurt the bot, each time its health drops: a debug line with what it could tell at that moment.
// Recording 50 lost 9 health in 10 s in a crimson forest during a findFortress walk with no reflex
// and nothing in the log; only the frames showed it was burning (fire on the blocks round it).

import type { Bot } from 'mineflayer';
import type { Entity } from 'prismarine-entity';
import { isOnFire, touchingLava } from './senses.js';

export interface HurtWatch {
  /** The causes it would give for a hit now (for tests). */
  causes(now?: number): string[];
}

const FIRES = new Set(['fire', 'soul_fire']);
const HOT = new Set(['magma_block', 'campfire', 'soul_campfire']);
const PRICKLY = new Set(['cactus', 'sweet_berry_bush']);

export function watchHurts(bot: Bot, debug: (text: string) => void): HurtWatch {
  let hp = bot.health;
  let hitBy: { name: string; at: number } | undefined;
  let top: number | undefined;
  let landed: { drop: number; at: number } | undefined;

  bot.on('entityHurt', (e: Entity, source?: Entity) => {
    if (e !== bot.entity || !source || source === bot.entity) return;
    hitBy = { name: source.name ?? source.username ?? 'something', at: Date.now() };
  });
  bot.on('move', () => {
    const ent = bot.entity as (Entity & { onGround?: boolean }) | undefined;
    if (!ent?.position) return;
    const y = ent.position.y;
    if (!ent.onGround) top = Math.max(top ?? y, y);
    else {
      if (top !== undefined && top - y > 0.5) landed = { drop: top - y, at: Date.now() };
      top = undefined;
    }
  });

  const causes = (now = Date.now()): string[] => {
    const out: string[] = [];
    const ent = bot.entity as (Entity & { isInLava?: boolean }) | undefined;
    if (!ent?.position) return out;
    if (hitBy && now - hitBy.at < 1000) out.push(`hit by ${hitBy.name}`);
    if (ent.isInLava || touchingLava(bot)) out.push('in lava');
    if (isOnFire(bot)) out.push('on fire');
    const at = (dy: number) => bot.blockAt(ent.position.offset(0, dy, 0))?.name ?? '';
    if (FIRES.has(at(0)) || FIRES.has(at(1))) out.push('in a fire block');
    if (HOT.has(at(-0.2))) out.push(`on ${at(-0.2)}`);
    if (landed && now - landed.at < 1000 && landed.drop > 3) out.push(`fell ${landed.drop.toFixed(1)} blocks`);
    if ((bot.oxygenLevel ?? 20) <= 0) out.push('out of air');
    if (bot.food === 0) out.push('starving');
    const head = bot.blockAt(ent.position.offset(0, 1.62, 0));
    if (head?.boundingBox === 'block' && !FIRES.has(head.name)) out.push(`head in ${head.name}`);
    for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const n = bot.blockAt(ent.position.offset(dx * 0.7, 0.5, dz * 0.7))?.name ?? '';
      if (PRICKLY.has(n)) {
        out.push(`against ${n}`);
        break;
      }
    }
    return out;
  };

  bot.on('health', () => {
    const before = hp;
    hp = bot.health;
    if (!(before - hp >= 1) || hp <= 0) return;
    const ent = bot.entity;
    const p = ent?.position;
    const where = p ? ` at (${Math.floor(p.x)}, ${Math.floor(p.y)}, ${Math.floor(p.z)})` : '';
    const near = Object.values(bot.entities)
      .filter((e) => e !== ent && e.position && p && e.type !== 'object' && e.type !== 'orb' && e.position.distanceTo(p) < 6 && e.name !== 'item')
      .sort((a, b) => a.position.distanceTo(p!) - b.position.distanceTo(p!))[0];
    const nearNote = near && p ? `; nearest ${near.name} ${near.position.distanceTo(p).toFixed(1)} blocks off` : '';
    const why = causes();
    debug(`hurt: ${Math.round(before * 10) / 10} → ${Math.round(hp * 10) / 10}${where}: ${why.length ? why.join(', ') : 'cause not seen'}${nearNote}`);
  });
  bot.on('spawn', () => {
    hp = bot.health;
    top = undefined;
    landed = undefined;
  });
  return { causes };
}
