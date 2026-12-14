// A pickaxe made on the way when the last one is gone, against a real server, no LLM. Side run 9's bot, on
// its way back to its portal for food some 500 blocks off in the Nether, had worn out its diamond pickaxe
// and then a stone one, and travelTo dug on through the netherrack by hand for 14 calls, mostly 11 to 13
// blocks each, with 27 blackstone and 2 sticks in the bag.
//
// In the Nether at x -121000, z 61000: solid netherrack from y 70 to 90 for 90 blocks east and 6 to each
// side, the bot in a pocket two blocks high at its west end, with side run 9's bag, then travelTo 60
// blocks east for 55 s, as the agent's actions run. It passes when the bot has a pickaxe at the end
// and got 30 blocks or more east, alive. Cases:
//   stone: at 12:57 (no pickaxe, 27 blackstone, 2 sticks, 3 oak planks, a crafting table).
//   wood:  at 13:19, its blackstone laid in bridges (no pickaxe, no stone: 3 oak planks, 2 logs,
//          5 warped stems, 2 sticks, a crafting table).
// Both with food and iron armour.
//   npx tsx test/integration/walk-pickaxe.ts [--server-cmd server/cmd.txt] [--case wood]

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { travelTo } from '../../src/skills/endgame.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' }, case: { type: 'string', default: 'stone' } } });
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const ne = (c: string) => cmd(`execute in minecraft:the_nether run ${c}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = -121000, Z = 61000, Y = 78, LEN = 90, W = 6;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Walk${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`gamemode survival ${name}`);
  ne(`forceload add ${X - 8} ${Z - W} ${X + LEN} ${Z + W}`);
  await sleep(3000);
  for (let x = X - 8; x <= X + LEN; x += 10) ne(`fill ${x} 70 ${Z - W} ${Math.min(X + LEN, x + 9)} 90 ${Z + W} netherrack`);
  ne(`fill ${X} ${Y} ${Z} ${X} ${Y + 1} ${Z} air`);
  await sleep(2000);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  ne(`tp ${name} ${X + 0.5} ${Y} ${Z + 0.5} -90 0`);
  await Promise.race([moved, sleep(8000)]);
  cmd(`clear ${name}`);
  const kit = values.case === 'wood' ? ['oak_planks 3', 'oak_log', 'birch_log', 'warped_stem 5', 'stick 2'] : ['blackstone 27', 'stick 2', 'oak_planks 3'];
  for (const item of [...kit, 'crafting_table', 'cooked_beef 16', 'iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots']) {
    cmd(`give ${name} ${item}`);
  }
  await bot.waitForChunksToLoad();
  await sleep(3000);
  const start = bot.entity.position.clone();
  log.info(`${values.case}: start at ${start.floored()} in ${bot.game.dimension}, ${bot.inventory.items().length} stacks in the bag`);
  const ctx = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 55_000, log: (m: string) => log.info(`  ${m}`) } as unknown as SkillContext;
  let r = '';
  const t0 = Date.now();
  try {
    r = await travelTo(ctx, X + 60, Y, Z);
  } catch (e) {
    r = `threw: ${(e as Error).message}`;
  }
  const took = Math.round((Date.now() - t0) / 1000);
  const east = Math.round(bot.entity.position.x - start.x);
  const picks = bot.inventory.items().filter((i) => i.name.endsWith('_pickaxe')).map((i) => i.name);
  const ok = picks.length > 0 && east >= 30 && bot.health > 0;
  log.info(`${ok ? 'PASS' : 'FAIL'}: ${east} blocks east in ${took} s, pickaxe ${picks.join(', ') || 'none'}, health ${bot.health.toFixed(0)}: ${r}`);
  ne(`forceload remove ${X - 8} ${Z - W} ${X + LEN} ${Z + W}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
