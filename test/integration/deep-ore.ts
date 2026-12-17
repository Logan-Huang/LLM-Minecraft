// mineBlock against a real server, no LLM: iron ore 28 blocks under the bot, seen at the bottom of an
// open pit beside it. It digs down to the ore's level first, then over to it, rather than ask the
// pathfinder for one route down and across.
//
//   npm run test:deep-ore -- [--server-cmd server/cmd.txt]
//
// Builds a block of stone in the sky at x/z 6200 (y 150 to 190) with a pit 13 blocks across, open to
// the sky, from the bot's column east, and one iron ore in its floor at y 162, 12 blocks east of the
// bot's column (the line from the eyes to an ore nearer the rim goes through the corner of the block
// under the bot's feet); gives the bot a stone pickaxe. Passes with raw iron in 90 s. (Until the code of 17
// December the ore was shut in the stone 6 blocks east, with no pit: the bot found it through the
// rock. Ore is now looked for only in sight.)

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { createAgentBot } from '../../src/bot/createBot.js';
import { countItem } from '../../src/bot/inventory.js';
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
const C = 6200, TOP = 190, ORE = { x: C + 12, y: 162, z: C };

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Ore${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`forceload add ${C - 12} ${C - 12} ${C + 18} ${C + 12}`);
  cmd(`fill ${C - 10} 150 ${C - 10} ${C + 16} 170 ${C + 10} stone`);
  cmd(`fill ${C - 10} 171 ${C - 10} ${C + 16} ${TOP} ${C + 10} stone`);
  cmd(`fill ${C - 10} ${TOP + 1} ${C - 10} ${C + 16} ${TOP + 4} ${C + 10} air`);
  cmd(`fill ${C + 1} ${ORE.y + 1} ${C - 3} ${C + 13} ${TOP} ${C + 3} air`);
  cmd(`setblock ${ORE.x} ${ORE.y} ${ORE.z} iron_ore`);
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`give ${name} stone_pickaxe`);
  cmd(`give ${name} torch 8`);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${C + 0.5} ${TOP + 1} ${C + 0.5}`);
  await Promise.race([moved, sleep(5000)]);
  await bot.waitForChunksToLoad();
  await sleep(2000);
  const mine = new SkillRegistry().get('mineBlock')!;
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 90_000, log: (...a: unknown[]) => log.info(`  ${a.map(String).join(' ')}`) };
  const t0 = Date.now();
  let result: string;
  try {
    result = String(await mine.run(ctx, 'iron_ore', 1));
  } catch (err) {
    result = `threw: ${(err as Error).message}`;
  }
  const iron = countItem(bot, 'raw_iron');
  const ok = iron >= 1;
  log.info(`${ok ? 'PASS' : 'FAIL'} mineBlock('iron_ore') 28 down: ${result} | raw_iron ${iron}, ${Math.round((Date.now() - t0) / 1000)} s, at ${bot.entity.position.floored()}`);
  cmd(`forceload remove ${C - 12} ${C - 12} ${C + 18} ${C + 12}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
