// Digging down over a cave with a stalactite under the shaft, against a real server, no LLM. In
// recording 42 the stalactite read as solid ground, the stairs broke into a cave 24 blocks deep, and
// the stalactite fell after the bot and killed it. digDown must not break into the cave (it may go
// round it).
//
//   npm run test:stalactite -- [--server-cmd server/cmd.txt] [--length 3 | --side16]
//
// Stone from y 160 to 199 over x/z 6700 ±6, a cave from y 170 to 191 over ±3, a stalactite hanging at
// (6700, 191, 6700) from the stone above. The bot starts on top, at y 200. --length 3 makes the
// stalactite 3 blocks long (base, frustum, tip; longer ones have middles too).
//
// --side16: no build; the dripstone cave where side run 16's bot fell 14 blocks digging down for
// diamonds and a falling stalactite killed it, as the world generates it from seed 12345 at
// (-4099464, 5299678). The bot starts where it did, at (-4099463.5, 71, 5299670.5) facing south,
// with its picks and blocks, on Peaceful (no mobs: the check is of the falls), and digs down to y -50
// for 2 minutes. Pass: no health lost (a fall of more than 3 blocks hurts; the longest is logged).
// It needs those chunks as generated: it stops (exit 2) if they are not, and a run changes them, so
// a world is good for one run (copy its region file r.-8007.10350.mca back first).

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { digDown, heading } from '../../src/skills/progression.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' }, length: { type: 'string', default: '1' }, side16: { type: 'boolean', default: false } } });
const LEN = Math.max(1, Math.min(8, Number(values.length) || 1));
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = 6700, Z = 6700, TOP = 199, ROOF = 191, FLOOR = 170;

/** Side run 16's dripstone cave as generated (see the header). */
async function side16() {
  const SX = -4099464, SZ = 5299678;
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Drip${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`forceload add ${SX - 24} ${SZ - 24} ${SX + 24} ${SZ + 24}`);
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`effect clear ${name}`);
  // No mobs: the check is of the falls. (A creeper in the cave below took 12.7 health in one run.)
  cmd('difficulty peaceful');
  for (const [item, n] of [['iron_pickaxe', 1], ['stone_pickaxe', 1], ['stone_shovel', 1], ['cobblestone', 64], ['dirt', 5], ['andesite', 12], ['granite', 9], ['torch', 1]] as const) cmd(`give ${name} ${item} ${n}`);
  await sleep(1500);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${SX + 0.5} 71 ${SZ - 7.5} 180 0`);
  await Promise.race([moved, sleep(5000)]);
  await sleep(3000);
  const at = (dx: number, y: number, dz: number) => bot.blockAt(new Vec3(SX + dx, y, SZ + dz))?.name;
  const terrain = [at(0, 30, 0), at(0, 29, 0), at(0, 29, 1), at(0, 28, 1)];
  if (terrain.join() !== 'dripstone_block,pointed_dripstone,gravel,air') {
    log.info(`side16: the chunks are not as generated (${terrain.join(', ')} under the shaft and south of it); copy the region file back first`);
    cmd(`forceload remove ${SX - 24} ${SZ - 24} ${SX + 24} ${SZ + 24}`);
    bot.quit();
    setTimeout(() => process.exit(2), 300);
    return;
  }
  await bot.look(Math.PI, 0, true);
  heading.set(bot, 'south');
  log.info(`side16: at ${bot.entity.position.toString()}, under the shaft ${terrain.join(', ')}`);
  // The longest fall: from where the bot last stood to where it lands.
  let top = bot.entity.position.y;
  let worst = 0;
  let worstAt = '';
  bot.on('physicsTick', () => {
    const p = bot.entity.position;
    if (bot.entity.onGround || (bot.entity as unknown as { isInWater?: boolean }).isInWater) {
      if (top - p.y > worst) {
        worst = top - p.y;
        worstAt = p.floored().toString();
      }
      top = p.y;
    } else top = Math.max(top, p.y);
  });
  let died = false;
  bot.on('death', () => {
    died = true;
  });
  // Down by the cave: every dig started, every block that changes near the bot and every drop of
  // the bot, with where it stood; what took its own floor.
  const where = () => bot.entity.position.toString();
  const dig = bot.dig.bind(bot);
  bot.dig = ((b: Parameters<typeof bot.dig>[0], ...rest: unknown[]) => {
    if (b.position.y < 36) log.info(`side16: dig ${b.name} at ${b.position.toString()}, the bot at ${where()}`);
    return (dig as (...a: unknown[]) => Promise<void>)(b, ...rest);
  }) as typeof bot.dig;
  bot.on('blockUpdate', (o, n) => {
    if (!o || !n || o.type === n.type || n.position.y >= 36) return;
    const d = n.position.offset(0.5, 0, 0.5).minus(bot.entity.position);
    if (Math.abs(d.x) <= 3 && Math.abs(d.z) <= 3) log.info(`side16: ${o.name} → ${n.name} at ${n.position.toString()}, the bot at ${where()}`);
  });
  // What hurt it, and the pathfinder's plans by the cave: the first moves and what each breaks.
  let hp = bot.health;
  let lost = 0;
  bot.on('health', () => {
    if (bot.health < hp) {
      lost += hp - bot.health;
      const near = Object.values(bot.entities)
        .filter((e) => e !== bot.entity && e.type !== 'object' && e.position.distanceTo(bot.entity.position) < 10)
        .map((e) => `${e.name} ${e.position.distanceTo(bot.entity.position).toFixed(1)}`);
      log.info(`side16: health ${hp.toFixed(1)} → ${bot.health.toFixed(1)}, the bot at ${where()}${near.length ? `; near: ${near.join(', ')}` : ''}`);
    }
    hp = bot.health;
  });
  type Node = { x: number; y: number; z: number; toBreak: Array<{ x: number; y: number; z: number }>; toPlace: Array<{ x: number; y: number; z: number }> };
  const pt = (n: { x: number; y: number; z: number }) => `(${n.x}, ${n.y}, ${n.z})`;
  bot.on('path_update' as never, ((r: { status: string; path: Node[] }) => {
    if (bot.entity.position.y >= 36) return;
    const moves = r.path.slice(0, 3).map((n) => `${pt(n)}${n.toBreak.length ? ` breaking ${n.toBreak.map(pt).join(' ')}` : ''}${n.toPlace.length ? ` placing ${n.toPlace.map(pt).join(' ')}` : ''}`);
    log.info(`side16: plan ${r.status} from ${where()}: ${moves.join(' → ') || 'no moves'}`);
  }) as never);
  let lastY = bot.entity.position.y;
  bot.on('move', () => {
    const y = bot.entity.position.y;
    if (y < 33 && Math.abs(y - lastY) >= 0.5) {
      log.info(`side16: the bot at ${where()}${bot.entity.onGround ? ', on the ground' : ''}`);
      lastY = y;
    }
  });
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 120_000, log: (m) => log.info(`  ${m}`) };
  const hp0 = bot.health;
  let result = '';
  try {
    result = await digDown(ctx, -50);
  } catch (e) {
    result = `threw: ${(e as Error).message}`;
  }
  await sleep(2000);
  // Health lost on the way, not the health at the end: on Peaceful it comes back within seconds. The
  // longest fall is measured from the top of any hop before it, and so reads a little over a plain
  // 3-block drop, which does no harm; a fall that hurts shows as health lost.
  const ok = !died && lost === 0;
  log.info(`${ok ? 'PASS' : 'FAIL'} stalactite side16: ${died ? 'died, ' : ''}longest fall ${worst.toFixed(1)} blocks${worstAt ? ` (to ${worstAt})` : ''}, ends at ${bot.entity.position.floored().toString()}, health lost ${lost.toFixed(1)} (${hp0} → ${bot.health}); digDown: ${result.slice(0, 400)}`);
  cmd(`forceload remove ${SX - 24} ${SZ - 24} ${SX + 24} ${SZ + 24}`);
  cmd('difficulty easy');
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

async function main() {
  if (values.side16) return side16();
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Drip${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`forceload add ${X - 16} ${Z - 16} ${X + 16} ${Z + 16}`);
  cmd(`fill ${X - 6} ${TOP + 1} ${Z - 6} ${X + 6} ${TOP + 6} ${Z + 6} air`);
  cmd(`fill ${X - 6} 160 ${Z - 6} ${X + 6} ${TOP} ${Z + 6} stone`);
  cmd(`fill ${X - 3} ${FLOOR} ${Z - 3} ${X + 3} ${ROOF} ${Z + 3} air`);
  // From the top: base, middles, frustum, tip (one block long: a tip alone; two: frustum and tip).
  const parts = LEN === 1 ? ['tip'] : LEN === 2 ? ['frustum', 'tip'] : ['base', ...Array(LEN - 3).fill('middle'), 'frustum', 'tip'];
  parts.forEach((t, i) => cmd(`setblock ${X} ${ROOF - i} ${Z} pointed_dripstone[vertical_direction=down,thickness=${t}]`));
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`give ${name} diamond_pickaxe`);
  cmd(`give ${name} cobblestone 32`);
  cmd(`give ${name} torch 8`);
  await sleep(1500);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${X + 0.5} ${TOP + 1} ${Z + 0.5}`);
  await Promise.race([moved, sleep(5000)]);
  await sleep(2000);
  const seen = parts.map((_, i) => bot.blockAt(new Vec3(X, ROOF - i, Z))?.name);
  log.info(`at ${bot.entity.position.toString()}, ${seen.join(', ')} from y ${ROOF} down`);
  // Into the cave (its air, below the roof) at any moment: the shaft broke through.
  let inCave = '';
  bot.on('physicsTick', () => {
    const p = bot.entity.position;
    if (!inCave && Math.abs(p.x - (X + 0.5)) < 4 && Math.abs(p.z - (Z + 0.5)) < 4 && p.y < ROOF && p.y >= FLOOR) inCave = p.toString();
  });
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 90_000, log: (m) => log.info(`  ${m}`) };
  const hp0 = bot.health;
  let result = '';
  try {
    result = await digDown(ctx, FLOOR + 1);
  } catch (e) {
    result = `threw: ${(e as Error).message}`;
  }
  await sleep(1500);
  const after = bot.blockAt(new Vec3(X, ROOF, Z))?.name;
  const ok = seen.every((b) => b === 'pointed_dripstone') && !inCave && bot.health >= hp0 && after === 'pointed_dripstone';
  log.info(`${ok ? 'PASS' : 'FAIL'} stalactite: ${inCave ? `in the cave at ${inCave}` : 'never in the cave'}, ends at ${bot.entity.position.toString()}, health ${hp0} → ${bot.health}, stalactite ${after}; digDown: ${result.slice(0, 300)}`);
  cmd(`fill ${X - 6} 160 ${Z - 6} ${X + 6} ${TOP + 6} ${Z + 6} air`);
  cmd(`forceload remove ${X - 16} ${Z - 16} ${X + 16} ${Z + 16}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
