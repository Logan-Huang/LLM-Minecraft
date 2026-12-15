// A collect left waiting on a drop, then a log to mine, against a real server, no LLM (recording 71).
// collectBlock's collect() waits for the task before it to end, and a task waiting for an item to be
// picked up does not end when the pathfinder is stopped: it waits for the item to go. Recording 71's
// bot failed every block it went for for five minutes after a walk to iron ore ran out of time
// ("took longer than 20s (pathfinder: no plan yet; standing, had not moved)").
//
//   npm run test:stale-collect -- [--server-cmd server/cmd.txt]
//
// A stone floor in the sky at x/z 5800, y 200, glass round it: the bot in the middle, an iron ingot
// that can never be picked up (PickupDelay 32767) 3 blocks west, an oak log 3 blocks east. A collect
// of the ingot is started and left (as a walk given up on leaves it); then mineBlock('log', 1).
// PASS if the log is got within 40 s.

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
const X = 5800, Y = 200, Z = 5800;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Stale${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`forceload add ${X - 8} ${Z - 8} ${X + 8} ${Z + 8}`);
  cmd(`fill ${X - 6} ${Y} ${Z - 6} ${X + 6} ${Y + 5} ${Z + 6} glass`);
  cmd(`fill ${X - 5} ${Y} ${Z - 5} ${X + 5} ${Y} ${Z + 5} stone`);
  cmd(`fill ${X - 5} ${Y + 1} ${Z - 5} ${X + 5} ${Y + 5} ${Z + 5} air`);
  cmd(`setblock ${X + 3} ${Y + 1} ${Z} oak_log`);
  cmd(`kill @e[type=item,x=${X},y=${Y},z=${Z},distance=..20]`);
  cmd(`time set day`);
  cmd(`gamemode survival ${name}`);
  await sleep(1500);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${X + 0.5} ${Y + 1} ${Z + 0.5} 0 0`);
  await Promise.race([moved, sleep(5000)]);
  await sleep(1000);
  cmd(`clear ${name}`);
  cmd(`give ${name} stone_axe 1`);
  cmd(`summon item ${X - 2.5} ${Y + 1} ${Z + 0.5} {Item:{id:"minecraft:iron_ingot",count:1},PickupDelay:32767,Age:-32768}`);
  await sleep(1500);
  const ingot = bot.nearestEntity((e) => e.name === 'item' && e.position.distanceTo(bot.entity.position) < 6);
  if (!ingot) {
    log.info('FAIL set-up: no ingot on the floor');
    bot.quit();
    setTimeout(() => process.exit(1), 300);
    return;
  }
  // A collect of the ingot, left to run: the bot walks to it and waits for a pickup that never comes.
  bot.collectBlock.collect(ingot).catch((e: Error) => log.info(`  (the ingot's collect ended: ${e.message})`));
  await sleep(4000);
  const at = bot.entity.position.floored();
  log.info(`  left a collect waiting on the ingot, standing at ${at}`);
  const before = countItem(bot, 'oak_log');
  const mine = new SkillRegistry().get('mineBlock')!;
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 40_000, log: (m) => log.info(`  ${m}`) };
  const t0 = Date.now();
  let result: string;
  try {
    result = String(await mine.run(ctx, 'log', 1));
  } catch (err) {
    result = `threw: ${(err as Error).message}`;
  }
  const s = ((Date.now() - t0) / 1000).toFixed(1);
  const got = countItem(bot, 'oak_log') - before;
  const ok = got >= 1;
  log.info(`${ok ? 'PASS' : 'FAIL'} a collect left waiting on a drop, then a log 3 blocks off: ${result.slice(0, 300)} | logs got ${got} in ${s} s, 'collectBlock_finished' listeners left ${bot.listenerCount('collectBlock_finished' as never)}`);
  cmd(`clear ${name}`);
  cmd(`kill @e[type=item,x=${X},y=${Y},z=${Z},distance=..20]`);
  cmd(`forceload remove ${X - 8} ${Z - 8} ${X + 8} ${Z + 8}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
