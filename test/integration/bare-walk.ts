// A bot with nothing in its hands, sent for a log, against a real server, no LLM. The blaze5 stage run
// respawned so beside a mountain with its trees 60 blocks up and for 8 minutes got nowhere: "Took to
// long to decide path to goal!", "Stuck: no progress for 20s", "No log within 48 blocks (walked 0
// blocks...)". With rock it cannot dig in good time kept out of the pathfinder's ways, it walks.
//
//   npm run test:bare-walk -- [--server-cmd server/cmd.txt] [--at 113,60,-5] [--no-slow]
//
// --no-slow: with rock counted as a way through again (the old pathfinder settings), to compare.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { mineBlock } from '../../src/skills/base.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({
  options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' }, at: { type: 'string', default: '113,60,-5' }, 'no-slow': { type: 'boolean', default: false } },
});
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const [X, Y, Z] = values.at!.split(',').map(Number) as [number, number, number];

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Bare${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  if (values['no-slow']) (bot.pathfinder.movements as unknown as { exclusionAreasBreak: unknown[] }).exclusionAreasBreak.length = 0;
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${X + 0.5} ${Y} ${Z + 0.5}`);
  await Promise.race([moved, sleep(5000)]);
  await bot.waitForChunksToLoad();
  await sleep(3000);
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 120_000, log: (...a: unknown[]) => log.info(`  ${a.map(String).join(' ')}`) };
  const from = bot.entity.position.clone();
  const t0 = Date.now();
  let result: string;
  try {
    result = await mineBlock(ctx, 'log', 1);
  } catch (err) {
    result = `threw: ${(err as Error).message}`;
  }
  const logs = bot.inventory.items().filter((i) => /_log$/.test(i.name)).reduce((n, i) => n + i.count, 0);
  const ok = logs > 0;
  log.info(`${ok ? 'PASS' : 'FAIL'} bare hands to a log${values['no-slow'] ? ' (rock counted as a way)' : ''}: ${result} | ${logs} logs, moved ${bot.entity.position.distanceTo(from).toFixed(0)} blocks, ${Math.round((Date.now() - t0) / 1000)} s`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
