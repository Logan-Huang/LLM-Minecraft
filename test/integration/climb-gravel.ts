// climbUp against a real server, no LLM: a bot in a 1x2 pocket deep in stone, with a bed of gravel
// resting one block above its head (and over the 7x7 around). Every step up from there digs out the
// block the gravel sits on. It has to tunnel out from under the bed and climb from there, without
// being buried. Run 18 threw "No safe way up ... gravel over ... every way" here for 200 turns.
//
//   npm run test:climb-gravel -- [--server-cmd server/cmd.txt]
//
// Builds a block of stone in the sky at x/z 6700 (61 wide, y 160 to 190) and gives the bot a stone pickaxe.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { climbUp } from '../../src/skills/progression.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' } } });
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const C = 6700, TOP = 190, FEET = 176, R = 30;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Clb${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`forceload add ${C - R - 2} ${C - R - 2} ${C + R + 2} ${C + R + 2}`);
  // Wide enough that the staircase comes out at the top, not out of a side (fill takes 32768 at most).
  for (let y = 160; y <= TOP; y += 8) cmd(`fill ${C - R} ${y} ${C - R} ${C + R} ${Math.min(TOP, y + 7)} ${C + R} stone`);
  cmd(`fill ${C - R} ${TOP + 1} ${C - R} ${C + R} ${TOP + 4} ${C + R} air`);
  // Gravel resting on the stone one block over the bot's head, 7x7 round it.
  cmd(`fill ${C - 3} ${FEET + 3} ${C - 3} ${C + 3} ${FEET + 4} ${C + 3} gravel`);
  cmd(`fill ${C} ${FEET} ${C} ${C} ${FEET + 1} ${C} air`);
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`give ${name} stone_pickaxe`);
  cmd(`give ${name} torch 8`);
  cmd(`give ${name} cobblestone 32`);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${C + 0.5} ${FEET} ${C + 0.5}`);
  await Promise.race([moved, sleep(5000)]);
  await bot.waitForChunksToLoad();
  await sleep(2000);
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 120_000, log: (...a: unknown[]) => log.info(`  ${a.map(String).join(' ')}`) };
  const t0 = Date.now();
  let result = '';
  let hurt = false;
  bot.on('health', () => {
    if (bot.health < 20) hurt = true;
  });
  // Called again while it says to go on, as the agent would, up to three times.
  for (let i = 0; i < 3 && bot.entity.position.y < TOP + 0.5; i++) {
    try {
      result += `${i ? ' / ' : ''}${await climbUp({ ...ctx, deadline: Date.now() + 60_000 }, TOP + 1)}`;
    } catch (err) {
      result += `${i ? ' / ' : ''}threw: ${(err as Error).message}`;
      break;
    }
  }
  const y = bot.entity.position.y;
  const ok = y >= TOP + 0.5 && !hurt;
  log.info(`${ok ? 'PASS' : 'FAIL'} climbUp from under a gravel bed: ${result} | y ${y.toFixed(1)}${hurt ? ', hurt on the way' : ''}, ${Math.round((Date.now() - t0) / 1000)} s`);
  cmd(`forceload remove ${C - R - 2} ${C - R - 2} ${C + R + 2} ${C + R + 2}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
