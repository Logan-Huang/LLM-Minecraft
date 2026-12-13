// Mining into a full bag against a real server, no LLM (recording 46): every slot taken by things
// kept (cobblestone a block over two stacks), gravel behind stone. mineBlock makes room first; one
// slot freed is filled by the stone dug on the way, and the gravel has nowhere to go.
//
//   npm run test:full-bag -- [--server-cmd server/cmd.txt]
//
// A box of stone in the sky at x/z 5400, y 200: the bot in a cell two high, andesite two blocks deep
// in front of it, then two gravel. mineBlock('gravel', 2) has to dig through to them.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { createAgentBot } from '../../src/bot/createBot.js';
import { freeSlots } from '../../src/bot/housekeeping.js';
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
const X = 5400, Y = 200, Z = 5400;

// 33 slots of things a player keeps, and 129 cobblestone (three slots): 36, the whole bag.
const KEPT: Array<[string, number]> = [
  ['iron_pickaxe', 1], ['stone_shovel', 1], ['iron_sword', 1], ['bow', 1], ['flint_and_steel', 1], ['bucket', 1],
  ['water_bucket', 1], ['white_bed', 1], ['torch', 6], ['coal', 5], ['diamond', 3], ['raw_gold', 3],
  ['cooked_mutton', 5], ['oak_log', 2], ['stick', 1], ['arrow', 8], ['string', 1], ['egg', 2], ['potato', 1],
  ['cooked_chicken', 2], ['flint', 8], ['emerald', 1], ['lapis_lazuli', 4], ['redstone', 4], ['iron_ingot', 3],
  ['gold_ingot', 2], ['oak_planks', 4], ['birch_planks', 4], ['feather', 1], ['leather', 1], ['paper', 1],
  ['book', 1], ['bread', 2],
];

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Bag${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`forceload add ${X - 8} ${Z - 8} ${X + 8} ${Z + 8}`);
  cmd(`fill ${X - 4} ${Y - 2} ${Z - 3} ${X + 4} ${Y + 5} ${Z + 6} stone`);
  cmd(`fill ${X} ${Y + 1} ${Z} ${X} ${Y + 2} ${Z} air`);
  cmd(`fill ${X} ${Y + 1} ${Z + 1} ${X} ${Y + 2} ${Z + 2} andesite`);
  cmd(`fill ${X} ${Y + 1} ${Z + 3} ${X} ${Y + 2} ${Z + 3} gravel`);
  cmd(`kill @e[type=item,x=${X},y=${Y},z=${Z},distance=..20]`);
  cmd(`gamemode survival ${name}`);
  await sleep(1500);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${X + 0.5} ${Y + 1} ${Z + 0.5} 0 0`);
  await Promise.race([moved, sleep(5000)]);
  await sleep(1000);
  cmd(`clear ${name}`);
  await sleep(500);
  cmd(`give ${name} cobblestone 129`);
  for (const [item, n] of KEPT) cmd(`give ${name} ${item} ${n}`);
  await sleep(1500);
  const free0 = freeSlots(bot);
  const before = countItem(bot, 'gravel') + countItem(bot, 'flint');
  const mine = new SkillRegistry().get('mineBlock')!;
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 60_000, log: (m) => log.info(`  ${m}`) };
  let result: string;
  try {
    result = String(await mine.run(ctx, 'gravel', 2));
  } catch (err) {
    result = `threw: ${(err as Error).message}`;
  }
  const got = countItem(bot, 'gravel') + countItem(bot, 'flint') - before;
  const ok = free0 === 0 && got >= 2 && !result.startsWith('threw');
  const left = ['cobblestone', 'andesite'].map((n) => `${n} ${countItem(bot, n)}`).join(', ');
  log.info(`${ok ? 'PASS' : 'FAIL'} full bag, gravel behind stone: ${result} | free slots at the start ${free0}, gravel and flint got ${got}, now ${left}, free ${freeSlots(bot)}`);
  cmd(`clear ${name}`);
  cmd(`forceload remove ${X - 8} ${Z - 8} ${X + 8} ${Z + 8}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
