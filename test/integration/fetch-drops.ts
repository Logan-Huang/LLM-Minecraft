// Fetching what a mob far off dropped, against a real server, no LLM: fetchDrops (what killBlazes
// calls where a blaze it shot from afar died) walks 18 blocks over for a rod on the platform, and
// leaves one that lies over lava.
//
//   npm run test:fetch-drops -- [--server-cmd server/cmd.txt]
//
// Builds a stone platform in the sky at x/z 5900 (y 200), 24 blocks long, with a lava pool at its far
// end, then drops a blaze rod 18 blocks east (on the stone) and one over the pool.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { countItem } from '../../src/bot/inventory.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { fetchDrops } from '../../src/skills/nether.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' } } });
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = 5900, Y = 200, Z = 5900;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Fetch${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`forceload add ${X - 8} ${Z - 8} ${X + 32} ${Z + 8}`);
  cmd(`fill ${X - 4} ${Y} ${Z - 4} ${X + 24} ${Y} ${Z + 4} stone`);
  cmd(`fill ${X - 4} ${Y + 1} ${Z - 4} ${X + 30} ${Y + 6} ${Z + 4} air`);
  // The pool: 3 blocks of lava in a stone basin past the platform's end.
  cmd(`fill ${X + 25} ${Y - 1} ${Z - 2} ${X + 29} ${Y} ${Z + 2} stone`);
  cmd(`fill ${X + 26} ${Y} ${Z - 1} ${X + 28} ${Y} ${Z + 1} lava`);
  cmd(`kill @e[type=item,x=${X},y=${Y},z=${Z},distance=..40]`);
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  await sleep(1500);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${X + 0.5} ${Y + 1} ${Z + 0.5}`);
  await Promise.race([moved, sleep(5000)]);
  await sleep(1000);
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 60_000, log: (m) => log.info(`  ${m}`) };
  let ok = true;

  // A rod 18 blocks off on the stone, dropped from 4 up as from a blaze shot there.
  cmd(`summon item ${X + 18.5} ${Y + 5} ${Z + 0.5} {Item:{id:"minecraft:blaze_rod",count:1}}`);
  const got = await fetchDrops(ctx, new Vec3(X + 18.5, Y + 5, Z + 0.5), ['blaze_rod']);
  const first = got === 1 && countItem(bot, 'blaze_rod') === 1;
  log.info(`${first ? 'PASS' : 'FAIL'} rod 18 blocks off: got ${got}, have ${countItem(bot, 'blaze_rod')}, at ${bot.entity.position.floored()}`);
  ok &&= first;

  // One over the lava: left there, and the bot stays out of the pool.
  cmd(`tp ${name} ${X + 0.5} ${Y + 1} ${Z + 0.5}`);
  await sleep(1500);
  cmd(`summon item ${X + 27.5} ${Y + 4} ${Z + 0.5} {Item:{id:"minecraft:blaze_rod",count:1}}`);
  const t0 = Date.now();
  const got2 = await fetchDrops({ ...ctx, deadline: Date.now() + 60_000 }, new Vec3(X + 27.5, Y + 4, Z + 0.5), ['blaze_rod']);
  const second = got2 === 0 && bot.entity.position.x < X + 20 && Date.now() - t0 < 5000;
  log.info(`${second ? 'PASS' : 'FAIL'} rod over lava: got ${got2}, at ${bot.entity.position.floored()} after ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  ok &&= second;

  cmd(`kill @e[type=item,x=${X},y=${Y},z=${Z},distance=..40]`);
  cmd(`fill ${X - 4} ${Y - 1} ${Z - 4} ${X + 30} ${Y + 6} ${Z + 4} air`);
  cmd(`forceload remove ${X - 8} ${Z - 8} ${X + 32} ${Z + 8}`);
  bot.quit();
  log.info(ok ? 'PASS: fetch-drops' : 'FAIL: fetch-drops');
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
