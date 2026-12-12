// A walk out of rock with no pickaxe, against a real server, no LLM: as recording 39's bot was, its
// stone pickaxe broken at y 60 with the trees at y 72.
//
//   npm run test:pit-out -- [--server-cmd server/cmd.txt] [--mode tower|punch|logs]
//
// tower: an open shaft one block wide, 8 deep, the bot at the bottom with 40 cobblestone and nothing
//   else to build with. A player builds up out of it; the pathfinder kept cobblestone for tools only.
// punch: a pocket in stone, 3 blocks of stone over the bot's head, nothing in its bag. A player
//   punches a way up (7.5 s a block); a walk stopped each step 25 s in, three blocks dug.
// logs: the same pocket, with oak logs standing on top 3 blocks off and 40 cobblestone, and a call
//   to mine 2 logs. The pathfinder found no way, its goto took the empty plan for arrival, and
//   collectBlock "dug" the logs from the pocket, out of reach: none broke, six turns running.
// Passes if a walk to a spot on top gets there (logs: if a log is in the bag).
//
// Builds a lump of stone in the sky at x/z 7600 (y 170 up).

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import pathfinderPkg from 'mineflayer-pathfinder';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { gotoGoal } from '../../src/skills/helpers.js';
import { mineBlock } from '../../src/skills/base.js';
import type { SkillContext } from '../../src/skills/types.js';

const { goals } = pathfinderPkg;
const { values } = parseArgs({
  options: {
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    mode: { type: 'string', default: 'tower' },
  },
});
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tower = values.mode === 'tower';
const logs = values.mode === 'logs';
const C = 7600, FEET = 172, TOP = tower ? FEET + 7 : FEET + 4, R = 6;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Pit${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`forceload add ${C - R - 2} ${C - R - 2} ${C + R + 2} ${C + R + 2}`);
  cmd(`fill ${C - R} ${FEET - 2} ${C - R} ${C + R} ${TOP} ${C + R} stone`);
  cmd(`fill ${C - R} ${TOP + 1} ${C - R} ${C + R} ${TOP + 6} ${C + R} air`);
  // tower: the shaft open to the sky; punch: a pocket two high, stone over it.
  cmd(`fill ${C} ${FEET} ${C} ${C} ${tower ? TOP : FEET + 1} ${C} air`);
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  if (tower || logs) cmd(`give ${name} cobblestone 40`);
  if (logs) cmd(`fill ${C + 3} ${TOP + 1} ${C} ${C + 3} ${TOP + 3} ${C} oak_log`);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${C + 0.5} ${FEET} ${C + 0.5}`);
  await Promise.race([moved, sleep(5000)]);
  await bot.waitForChunksToLoad();
  await sleep(2000);
  const budget = tower ? 45_000 : 150_000;
  const logsHeld = () => bot.inventory.items().filter((i) => i.name.endsWith('_log')).reduce((n, i) => n + i.count, 0);
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + budget + 5000, log: (...a: unknown[]) => log.info(`  ${a.map(String).join(' ')}`) };
  const t0 = Date.now();
  let result = 'got there';
  try {
    if (logs) result = await mineBlock(ctx, 'log', 2);
    else await gotoGoal(ctx, new goals.GoalBlock(C + 3, TOP + 1, C), budget);
  } catch (err) {
    result = `threw: ${(err as Error).message}`;
  }
  const p = bot.entity.position;
  const ok = logs ? logsHeld() > 0 : p.y >= TOP + 0.5;
  const left = bot.inventory.items().filter((i) => i.name === 'cobblestone').reduce((n, i) => n + i.count, 0);
  log.info(`${ok ? 'PASS' : 'FAIL'} pit-out ${values.mode}: ${result} | at ${p.floored()}, ${Math.round((Date.now() - t0) / 1000)} s${tower ? `, ${left} cobblestone left` : ''}${logs ? `, ${logsHeld()} log(s) held` : ''}`);
  cmd(`fill ${C - R} ${FEET - 2} ${C - R} ${C + R} ${TOP + 6} ${C + R} air`);
  cmd(`forceload remove ${C - R - 2} ${C - R - 2} ${C + R + 2} ${C + R + 2}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
