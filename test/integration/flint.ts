// Flint from gravel against a real server, no LLM: how long each gravel block takes to set down,
// break and pick up again, by hand and with the shovel the skill now makes first.
//
//   npm run test:flint -- [--server-cmd server/cmd.txt] [--runs 2] [--shaft]
//
// Builds a stone platform in the sky at x/z 7400 (y 200) and gives the bot 64 gravel, a crafting
// table, 3 cobblestone and 2 sticks. Each run calls flintFromGravel(ctx, 8) for up to 90 s and
// reports the blocks broken, the flint got and the seconds per block. Gravel gives flint one time in
// ten, so the flint count varies from run to run; the time per block is what is compared. Passes
// with 8 flint, or with the time up, at under 1.5 s per block.
//
// With --shaft the bot stands at the bottom of a 1x1 shaft 8 deep in solid stone, with a stone
// pickaxe and a stone shovel (recording 43 was down a hole it had dug into gravel, rock on every
// side, and failed three turns on "no free spot"). It passes if it gets any gravel broken.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { createAgentBot } from '../../src/bot/createBot.js';
import { countItem } from '../../src/bot/inventory.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { flintFromGravel } from '../../src/skills/ranged.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' }, runs: { type: 'string', default: '2' }, shaft: { type: 'boolean', default: false } } });
const shaft = values.shaft === true;
const TOP = shaft ? 9 : 4;
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = 7400, Y = 200, Z = 7400;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Flint${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`forceload add ${X - 8} ${Z - 8} ${X + 8} ${Z + 8}`);
  cmd(`gamemode survival ${name}`);
  let failed = 0;
  const runs = Math.max(1, Number(values.runs) || 1);
  for (let run = 1; run <= runs; run++) {
    cmd(`fill ${X - 5} ${Y} ${Z - 5} ${X + 5} ${Y} ${Z + 5} stone`);
    cmd(`fill ${X - 5} ${Y + 1} ${Z - 5} ${X + 5} ${Y + TOP} ${Z + 5} air`);
    if (shaft) {
      cmd(`fill ${X - 5} ${Y + 1} ${Z - 5} ${X + 5} ${Y + 8} ${Z + 5} stone`);
      cmd(`fill ${X} ${Y + 1} ${Z} ${X} ${Y + 8} ${Z} air`);
    }
    cmd(`kill @e[type=item,x=${X},y=${Y},z=${Z},distance=..12]`);
    const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
    cmd(`tp ${name} ${X + 0.5} ${Y + 1} ${Z + 0.5}`);
    await Promise.race([moved, sleep(5000)]);
    cmd(`clear ${name}`);
    await sleep(500);
    for (const g of shaft ? ['gravel 64', 'stone_pickaxe', 'stone_shovel'] : ['gravel 64', 'crafting_table', 'cobblestone 3', 'stick 2']) cmd(`give ${name} ${g}`);
    await sleep(1500);
    const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 90_000, log: () => {} };
    const t0 = Date.now();
    let result: string;
    try {
      result = await flintFromGravel(ctx, 8);
    } catch (err) {
      result = `threw: ${(err as Error).message}`;
    }
    const secs = (Date.now() - t0) / 1000;
    const broken = Number(/broke (\d+) gravel/.exec(result)?.[1] ?? 0);
    const per = broken ? secs / broken : Infinity;
    const shovel = bot.inventory.items().find((i) => i.name.endsWith('_shovel'))?.name ?? 'no shovel';
    const flint = countItem(bot, 'flint');
    const ok = !result.startsWith('threw') && broken > 0 && (shaft || per < 1.5);
    if (!ok) failed++;
    log.info(`${ok ? 'PASS' : 'FAIL'} run ${run}: ${result} | ${flint} flint, ${broken} gravel in ${secs.toFixed(1)} s, ${per.toFixed(2)} s a block, ${shovel}`);
  }
  cmd(`clear ${name}`);
  cmd(`fill ${X - 5} ${Y} ${Z - 5} ${X + 5} ${Y + TOP} ${Z + 5} air`);
  cmd(`kill @e[type=item,x=${X},y=${Y},z=${Z},distance=..12]`);
  cmd(`forceload remove ${X - 8} ${Z - 8} ${X + 8} ${Z + 8}`);
  bot.quit();
  log.info(failed ? `${failed} of ${runs} flint runs failed` : `PASS: all ${runs} flint runs`);
  setTimeout(() => process.exit(failed ? 1 : 0), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
