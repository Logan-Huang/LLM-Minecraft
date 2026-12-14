// Up to a place over the Nether's lava sea from a tunnel in the rock under it, against a real server, no
// LLM. Recording 64's bot came out at y 20 in the rock under the lava sea, 1 block across and 13 under its
// portal, which stood on a soul-soil crust over the lava: a climb straight up found lava next to it every
// way, and every try to get into the portal "did not get to it", for 11 minutes, until it was stopped.
//
//   npx tsx test/integration/under-lava.ts [--server-cmd server/cmd.txt] [--portal]
//
// Without --portal it calls travelTo(place) up to 4 times; with it, a lit nether portal stands on the place
// and it calls enterPortal() up to 4 times.
//
// In the Nether at x 8100, z 8100, in a shell of netherrack (no lava from round about pours in): rock up
// to y 22, the lava sea over it from y 23 to 31 for x 8090 to 8140, running west under a soul sand crust
// at y 32 (x 8090 to 8102, z 8097 to 8103), solid shore west of x 8090 up to y 32. The place is on the
// crust at (8100, 33, 8100); the bot starts at (8101, 20, 8100) in a tunnel at y 20 and 21 under the lava.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { travelTo } from '../../src/skills/endgame.js';
import { enterPortal } from '../../src/skills/progression.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({
  options: {
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    portal: { type: 'boolean', default: false },
  },
});
const PORTAL = Boolean(values.portal);
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const nether = (c: string) => cmd(`execute in minecraft:the_nether run ${c}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = 8100, Z = 8100;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Und${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`gamemode survival ${name}`);
  cmd('gamerule spawn_mobs false');
  nether(`forceload add ${X - 44} ${Z - 16} ${X + 44} ${Z + 16}`);
  for (let x = X - 41; x <= X + 41; x += 20) nether(`fill ${x} 15 ${Z - 11} ${Math.min(X + 41, x + 19)} 64 ${Z + 11} netherrack`);
  for (let x = X - 40; x <= X + 40; x += 20) nether(`fill ${x} 23 ${Z - 10} ${Math.min(X + 40, x + 19)} 63 ${Z + 10} air`);
  nether(`fill ${X - 10} 23 ${Z - 10} ${X + 40} 31 ${Z + 10} lava`);
  nether(`fill ${X - 10} 32 ${Z - 3} ${X + 2} 32 ${Z + 3} soul_sand`);
  nether(`fill ${X - 40} 23 ${Z - 10} ${X - 11} 32 ${Z + 10} netherrack`);
  nether(`fill ${X - 1} 20 ${Z} ${X + 30} 21 ${Z} air`);
  if (PORTAL) {
    nether(`fill ${X - 1} 32 ${Z} ${X + 2} 36 ${Z} obsidian`);
    nether(`fill ${X} 33 ${Z} ${X + 1} 35 ${Z} nether_portal[axis=x]`);
  }
  await sleep(3000);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  nether(`tp ${name} ${X + 1.5} 20 ${Z + 0.5} 90 0`);
  await Promise.race([moved, sleep(8000)]);
  cmd(`clear ${name}`);
  for (const item of ['diamond_pickaxe', 'netherrack 64', 'netherrack 64', 'cooked_beef 16', 'iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots']) cmd(`give ${name} ${item}`);
  await bot.waitForChunksToLoad();
  await sleep(3000);
  log.info(`start at ${bot.entity.position} in ${bot.game.dimension}`);
  let burnt = '';
  const ac = new AbortController();
  const watch = setInterval(() => {
    const p = bot.entity.position;
    const inLava = (bot.entity as unknown as { isInLava?: boolean }).isInLava || bot.blockAt(p.offset(0, 0.1, 0))?.name === 'lava';
    if (!burnt && inLava) {
      burnt = `in lava at ${p.floored()} (health ${bot.health.toFixed(0)})`;
      ac.abort(new Error('in lava'));
    }
  }, 50);
  const results: string[] = [];
  const t00 = Date.now();
  for (let i = 0; i < 4 && !burnt; i++) {
    const ctx = { bot, mcData, signal: ac.signal, deadline: Date.now() + 60_000, log: (m: string) => log.info(`  ${m}`) } as unknown as SkillContext;
    const t0 = Date.now();
    let r: string;
    try {
      r = PORTAL ? await enterPortal(ctx) : await travelTo(ctx, X, 33, Z);
    } catch (e) {
      r = `threw: ${(e as Error).message}`;
    }
    results.push(`call ${i + 1}: ${r.slice(0, 200)} | at ${bot.entity.position.floored()} in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
    log.info(results.at(-1)!);
    if (/Arrived|Went through/.test(r)) break;
  }
  clearInterval(watch);
  const p = bot.entity.position;
  const through = !String(bot.game.dimension).includes('nether');
  const ok = !burnt && (PORTAL ? through : p.distanceTo(new Vec3(X + 0.5, 33, Z + 0.5)) <= 4);
  log.info(`${ok ? 'PASS' : 'FAIL'}: ${burnt || 'never in lava'}; in ${bot.game.dimension} at ${p.floored()}, ${((Date.now() - t00) / 1000).toFixed(0)} s\n${results.join('\n')}`);
  if (through) {
    cmd(`execute in minecraft:the_nether run tp ${name} ${X - 20} 33 ${Z}`);
    await sleep(3000);
  }
  nether(`forceload remove ${X - 44} ${Z - 16} ${X + 44} ${Z + 16}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
