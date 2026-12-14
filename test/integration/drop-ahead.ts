// Down to a far place deep below, from a tunnel stopped at a drop, against a real server, no LLM. Side run
// 7's bot, at y 4 in a mineshaft with its portal 411 blocks off and 59 below, called travelTo 19 times in
// 13 minutes and went 11 blocks in all: its tunnel stopped at the same drop every time.
//
//   npx tsx test/integration/drop-ahead.ts [--server-cmd server/cmd.txt] [--calls 4]
//
// In the Overworld at x -9100, z 9100, in a box of stone (x -9160 to -9088, y -40 to 20, z 9092 to
// 9108): a ravine of air across the way (x -9112 to -9103, y -20 to 19, z 9093 to 9107), a tunnel at y 4
// and 5 from x -9102 to -9090 at z 9100. The bot starts at (-9092, 4, 9100) in the tunnel; the place is
// at (-9250, -36, 9100), 158 blocks west and 40 below. It passes standing within 4 blocks of the place
// after at most 4 calls, health never below 10.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { travelTo } from '../../src/skills/endgame.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({
  options: {
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    calls: { type: 'string', default: '4' },
  },
});
const CALLS = Number(values.calls);
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const ow = (c: string) => cmd(`execute in minecraft:overworld run ${c}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = -9100, Z = 9100;
const PLACE = new Vec3(X - 150, -36, Z);

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Drop${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`gamemode survival ${name}`);
  cmd('gamerule spawn_mobs false');
  ow(`forceload add ${X - 160} ${Z - 12} ${X + 16} ${Z + 12}`);
  for (let x = X - 160; x <= X + 12; x += 15) ow(`fill ${x} -40 ${Z - 8} ${Math.min(X + 12, x + 14)} 20 ${Z + 8} stone`);
  ow(`fill ${X - 12} -20 ${Z - 7} ${X - 3} 19 ${Z + 7} air`);
  ow(`fill ${X - 2} 4 ${Z} ${X + 10} 5 ${Z} air`);
  await sleep(3000);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  ow(`tp ${name} ${X + 8.5} 4 ${Z + 0.5} 90 0`);
  await Promise.race([moved, sleep(8000)]);
  cmd(`clear ${name}`);
  for (const item of ['diamond_pickaxe', 'iron_pickaxe', 'cobblestone 64', 'torch 32', 'cooked_beef 16', 'iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots']) cmd(`give ${name} ${item}`);
  await bot.waitForChunksToLoad();
  await sleep(3000);
  const start = bot.entity.position.clone();
  log.info(`start at ${start} in ${bot.game.dimension}`);
  let lowest = 20;
  const watch = setInterval(() => (lowest = Math.min(lowest, bot.health)), 100);
  const results: string[] = [];
  const t00 = Date.now();
  for (let i = 0; i < CALLS; i++) {
    const ctx = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 60_000, log: (m: string) => log.info(`  ${m}`) } as unknown as SkillContext;
    const t0 = Date.now();
    let r: string;
    try {
      r = await travelTo(ctx, PLACE.x, PLACE.y, PLACE.z);
    } catch (e) {
      r = `threw: ${(e as Error).message}`;
    }
    results.push(`call ${i + 1}: ${r.slice(0, 200)} | at ${bot.entity.position.floored()} in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
    log.info(results.at(-1)!);
    if (/Arrived/.test(r)) break;
  }
  clearInterval(watch);
  const p = bot.entity.position;
  const off = p.distanceTo(PLACE.offset(0.5, 0, 0.5));
  const ok = off <= 4 && lowest >= 10;
  log.info(`${ok ? 'PASS' : 'FAIL'}: ${off.toFixed(1)} from the place (${(start.x - p.x).toFixed(0)} west of 158, ${(start.y - p.y).toFixed(0)} down of 40), lowest health ${lowest.toFixed(0)}, ${((Date.now() - t00) / 1000).toFixed(0)} s\n${results.join('\n')}`);
  ow(`forceload remove ${X - 160} ${Z - 12} ${X + 16} ${Z + 12}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
