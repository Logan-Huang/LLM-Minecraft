// mineBlock against a real server, no LLM: oak logs down in a cave under the bot, with a drop on
// every side of the way down, and one tree up on the top it can get to. It leaves the cave be once a
// dig down and a walk find no way to the first, and gets a log from the tree.
//
//   npm run test:cave-logs -- [--server-cmd server/cmd.txt]
//
// Recording 61's bot, at y 50 down its mine at night, went for oak logs 10 blocks under it in a cave
// in five calls running, two by two, a minute each, and got none.
//
// Builds a block of stone in the sky at x/z 6480 (y 150 to 175) with a cave in it (y 151 to 162,
// 31 blocks across) and four oak trunks on the cave floor, a tree on the top at a corner, and the bot
// in a pocket at y 171 over the cave with a stone pickaxe. Passes with a log in two calls of a
// minute each.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { SkillRegistry } from '../../src/skills/registry.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' } } });
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const C = 6480, TOP = 175, POCKET = 171, CALLS = 2;
const TRUNKS: Array<[number, number]> = [
  [6, 4],
  [-7, 6],
  [8, -8],
  [-5, -9],
];
const TREE: [number, number] = [18, 18];

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Cave${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`forceload add ${C - 24} ${C - 24} ${C + 24} ${C + 24}`);
  // In two: one fill is at most 32768 blocks.
  cmd(`fill ${C - 20} 150 ${C - 20} ${C + 20} 162 ${C + 20} stone`);
  cmd(`fill ${C - 20} 163 ${C - 20} ${C + 20} ${TOP} ${C + 20} stone`);
  cmd(`fill ${C - 15} 151 ${C - 15} ${C + 15} 162 ${C + 15} air`);
  cmd(`fill ${C - 20} ${TOP + 1} ${C - 20} ${C + 20} ${TOP + 8} ${C + 20} air`);
  for (const [dx, dz] of TRUNKS) cmd(`fill ${C + dx} 151 ${C + dz} ${C + dx} 152 ${C + dz} oak_log`);
  const [tx, tz] = TREE;
  cmd(`fill ${C + tx - 1} ${TOP + 3} ${C + tz - 1} ${C + tx + 1} ${TOP + 4} ${C + tz + 1} oak_leaves[persistent=true]`);
  cmd(`fill ${C + tx} ${TOP + 1} ${C + tz} ${C + tx} ${TOP + 4} ${C + tz} oak_log`);
  cmd(`fill ${C} ${POCKET} ${C} ${C} ${POCKET + 1} ${C} air`);
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`give ${name} stone_pickaxe`);
  cmd(`give ${name} cobblestone 16`);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${C + 0.5} ${POCKET} ${C + 0.5}`);
  await Promise.race([moved, sleep(5000)]);
  await bot.waitForChunksToLoad();
  await sleep(2000);
  const mine = new SkillRegistry().get('mineBlock')!;
  // Calls of a minute each, as an agent's turns are, the next one where the last stopped.
  const logCount = () => bot.inventory.items().filter((i) => i.name.endsWith('_log')).reduce((n, i) => n + i.count, 0);
  const t0 = Date.now();
  const results: string[] = [];
  for (let call = 1; call <= CALLS && logCount() === 0; call++) {
    const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 60_000, log: (...a: unknown[]) => log.info(`  ${a.map(String).join(' ')}`) };
    let result: string;
    try {
      result = String(await mine.run(ctx, 'log', 1));
    } catch (err) {
      result = `threw: ${(err as Error).message}`;
    }
    results.push(result);
    log.info(`call ${call} (${Math.round((Date.now() - t0) / 1000)} s): ${result.slice(0, 200)}`);
  }
  const logs = logCount();
  const ok = logs >= 1;
  log.info(`${ok ? 'PASS' : 'FAIL'} mineBlock('log') over a cave: logs ${logs} in ${results.length} call(s) of at most ${CALLS}, ${Math.round((Date.now() - t0) / 1000)} s, at ${bot.entity.position.floored()} | ${results.at(-1)?.slice(0, 200)}`);
  cmd(`forceload remove ${C - 24} ${C - 24} ${C + 24} ${C + 24}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
