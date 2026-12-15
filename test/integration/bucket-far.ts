// Filling a bucket from water far off, past rock to dig through, against a real server, no LLM
// (recording 73): on a mountainside with the nearest water 30 to 60 blocks off and down in the rock,
// each 15 s walk ran out of time with the bot still on its way, the pool was passed over as out of
// reach, and the next turn explored and set off for other water: 28 turns for one bucket.
//
//   npm run test:bucket-far -- [--server-cmd server/cmd.txt]
//
// At y 150 over x/z 6700: a stone causeway 5 wide and 55 long with air round it. The bot stands at
// its west end with a wooden pickaxe; 46 blocks east, one water source sunk in it. Across the way,
// every 9 blocks, four walls of deepslate 5 high that stick out 4 blocks past its sides over the
// air (2 s and more a block with a wooden pickaxe): no walk gets there in 15 s. Two calls of 60 s,
// as two turns: the water is to be in the bucket by the end of the second.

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
const X = 6700, Y = 150, Z = 6700;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Far${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  const x0 = X - 6, x1 = X + 56, z0 = Z - 8, z1 = Z + 12;
  cmd(`forceload add ${x0} ${z0} ${x1} ${z1}`);
  cmd(`fill ${x0} ${Y - 6} ${z0} ${x1} ${Y + 8} ${z1} air`);
  cmd(`fill ${X - 2} ${Y - 3} ${Z} ${X + 52} ${Y} ${Z + 4} stone`);
  for (const wx of [X + 9, X + 18, X + 27, X + 36]) cmd(`fill ${wx} ${Y + 1} ${Z - 4} ${wx} ${Y + 5} ${Z + 8} deepslate`);
  cmd(`setblock ${X + 46} ${Y} ${Z + 2} water`);
  cmd(`kill @e[type=item,x=${X + 25},y=${Y},z=${Z},distance=..50]`);
  cmd(`gamemode survival ${name}`);
  cmd('time set noon');
  await sleep(1500);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${X + 0.5} ${Y + 1} ${Z + 2.5} -90 0`);
  await Promise.race([moved, sleep(5000)]);
  await sleep(2000);
  cmd(`clear ${name}`);
  await sleep(300);
  for (const [item, n] of [['bucket', 1], ['wooden_pickaxe', 1], ['cooked_porkchop', 4]] as const) cmd(`give ${name} ${item} ${n}`);
  await sleep(1500);
  const seen = bot.findBlocks({ matching: mcData.blocksByName.water!.id, maxDistance: 48, count: 4 }).length;
  const skill = new SkillRegistry().get('fillBucket')!;
  const t0 = Date.now();
  const results: string[] = [];
  let filled = false;
  for (let turn = 1; turn <= 2 && !filled; turn++) {
    const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 60_000, log: (m) => log.info(`  ${m}`) };
    try {
      results.push(`turn ${turn}: ${String(await skill.run(ctx, 'water'))}`);
    } catch (err) {
      results.push(`turn ${turn} threw: ${(err as Error).message}`);
    }
    filled = bot.inventory.items().some((i) => i.name === 'water_bucket');
    log.info(`  ${results.at(-1)} | at x ${Math.floor(bot.entity.position.x) - X} from the west end`);
  }
  const ok = seen === 1 && filled;
  log.info(`${ok ? 'PASS' : 'FAIL'} water 46 blocks off past four walls: ${results.join(' / ')} | ${seen} source seen, ${filled ? 'a water bucket' : 'no water bucket'} after ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  cmd(`clear ${name}`);
  cmd(`forceload remove ${x0} ${z0} ${x1} ${z1}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
