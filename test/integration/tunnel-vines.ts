// tunnel with weeping vines in the way, against a real server, no LLM: a bot in a pocket in a block
// of netherrack tunnels 8 east, and the floor cell just ahead of it is open over a pit 3 deep with
// weeping vines hanging in it from the rock above. Recording 72's bot, at 8 health in the Nether going
// through the rock back to its portal, set off 9 times in 3 s on such a tunnel, and each leg stopped
// at once: "Cannot place at …: occupied by weeping_vines_plant". It passes if the bot tunnels at least
// 6 blocks and stands past the pit at the end.
//
//   npx tsx test/integration/tunnel-vines.ts [--server-cmd server/cmd.txt]
//
// Builds the netherrack in the sky at x/z 8100 (y 170 to 180) and gives the bot a stone pickaxe and
// 32 netherrack to lay over the pit.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { tunnel } from '../../src/skills/progression.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' } } });
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const C = 8100, FEET = 176;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Vin${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`forceload add ${C - 8} ${C - 8} ${C + 20} ${C + 8}`);
  cmd(`fill ${C - 4} 170 ${C - 4} ${C + 14} 180 ${C + 4} netherrack`);
  // The pit: under the floor line from 1 to 3 east of the bot, 3 deep, 3 across.
  cmd(`fill ${C + 1} ${FEET - 3} ${C - 1} ${C + 3} ${FEET - 1} ${C + 1} air`);
  // Weeping vines hanging from the rock over the first floor cell, down into the pit.
  cmd(`setblock ${C + 1} ${FEET - 1} ${C} weeping_vines_plant`);
  cmd(`setblock ${C + 1} ${FEET - 2} ${C} weeping_vines_plant`);
  cmd(`setblock ${C + 1} ${FEET - 3} ${C} weeping_vines`);
  // A 1x2 pocket for the bot.
  cmd(`fill ${C} ${FEET} ${C} ${C} ${FEET + 1} ${C} air`);
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`give ${name} stone_pickaxe`);
  cmd(`give ${name} netherrack 32`);
  cmd(`give ${name} torch 8`);
  cmd(`effect give ${name} minecraft:saturation 600 1 true`);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${C + 0.5} ${FEET} ${C + 0.5}`);
  await Promise.race([moved, sleep(5000)]);
  await bot.waitForChunksToLoad();
  await sleep(2000);
  const at = bot.blockAt(bot.entity.position.offset(1, -1, 0).floored())?.name ?? '?';
  log.info(`  the floor cell ahead holds ${at}`);
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 90_000, log: (...a: unknown[]) => log.info(`  ${a.map(String).join(' ')}`) };
  const t0 = Date.now();
  const r = await tunnel(ctx, 'east', 8).catch((e: Error) => `threw: ${e.message}`);
  const end = bot.entity.position.floored();
  const dug = Number(/Tunnelled (\d+)/.exec(r)?.[1] ?? 0);
  const ok = at.startsWith('weeping_vines') && dug >= 6 && end.x >= C + 4 && end.y === FEET;
  log.info(`${ok ? 'PASS' : 'FAIL'} tunnel past weeping vines: ${r} | ended at ${end}, ${Math.round((Date.now() - t0) / 1000)} s`);
  cmd(`forceload remove ${C - 8} ${C - 8} ${C + 20} ${C + 8}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
