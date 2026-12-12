// Walking after a death, against a real server, no LLM. Run 19 died to a creeper; after the respawn
// its first walk dug by hand towards gravel, and from then on every walk stood still ("moved 0
// blocks", "the steps did not take", "Reaching oak_log took longer than 30s") for 13 minutes, out of
// a hole one block deep. Here: a bot with nothing in its hands is killed while the pathfinder digs
// its way down, respawns, is put back in a hole one block deep, and has to walk out and on.
//
//   npm run test:respawn-walk -- [--server-cmd server/cmd.txt] [--no-kill]
//
// Builds a block of stone in the sky at x/z 6900 (21 wide, y 172 to 180).

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import pathfinderPkg from 'mineflayer-pathfinder';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { climbUp } from '../../src/skills/progression.js';
import { gotoGoal } from '../../src/skills/helpers.js';
import type { SkillContext } from '../../src/skills/types.js';

const { goals } = pathfinderPkg;
const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' }, 'no-kill': { type: 'boolean', default: false } } });
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const C = 6900, TOP = 180, R = 10;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Rsp${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`forceload add ${C - R - 2} ${C - R - 2} ${C + R + 2} ${C + R + 2}`);
  cmd(`fill ${C - R} ${TOP - 8} ${C - R} ${C + R} ${TOP} ${C + R} stone`);
  cmd(`fill ${C - R} ${TOP + 1} ${C - R} ${C + R} ${TOP + 5} ${C + R} air`);
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  const tp = async (x: number, y: number, z: number) => {
    const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
    cmd(`tp ${name} ${x} ${y} ${z}`);
    await Promise.race([moved, sleep(5000)]);
  };
  await tp(C + 0.5, TOP + 1, C + 0.5);
  await bot.waitForChunksToLoad();
  await sleep(2000);
  const ctx = (ms: number): SkillContext => ({ bot, mcData, signal: new AbortController().signal, deadline: Date.now() + ms, log: (...a: unknown[]) => log.info(`  ${a.map(String).join(' ')}`) });

  if (!values['no-kill']) {
    // Dig down by hand towards a spot below, and die halfway through a block.
    const walk = gotoGoal(ctx(60_000), new goals.GoalBlock(C + 2, TOP - 2, C + 3), 50_000).catch((e: Error) => log.info(`  first walk: ${e.message}`));
    const t0 = Date.now();
    while (!bot.targetDigBlock && Date.now() - t0 < 20_000) await sleep(100);
    log.info(`  digging ${bot.targetDigBlock?.name ?? 'nothing'} after ${Date.now() - t0} ms; killing the bot`);
    await sleep(1500);
    const respawned = once(bot as unknown as NodeJS.EventEmitter, 'spawn');
    cmd(`kill ${name}`);
    await Promise.race([respawned, sleep(15_000)]);
    await walk;
    await sleep(3000);
    log.info(`  respawned at ${bot.entity.position.floored()}, health ${bot.health}`);
  }
  // A hole one block deep in the stone, as run 19 stood in.
  cmd(`fill ${C + 5} ${TOP} ${C + 5} ${C + 5} ${TOP} ${C + 5} air`);
  await tp(C + 5.3, TOP, C + 5.3);
  await bot.waitForChunksToLoad();
  await sleep(2000);
  const pf = bot.pathfinder;
  log.info(`  in the hole at ${bot.entity.position}: mining ${pf.isMining()}, moving ${pf.isMoving()}, building ${pf.isBuilding()}, digging ${bot.targetDigBlock?.name ?? 'none'}, controls ${JSON.stringify(bot.controlState)}`);
  const from = bot.entity.position.clone();
  let result = '';
  try {
    result = await climbUp(ctx(30_000), TOP + 1);
  } catch (err) {
    result = `climbUp threw: ${(err as Error).message}`;
  }
  try {
    await gotoGoal(ctx(30_000), new goals.GoalBlock(C - 4, TOP + 1, C - 4), 25_000);
    result += ' / walked on';
  } catch (err) {
    result += ` / walk threw: ${(err as Error).message}`;
  }
  const p = bot.entity.position;
  const ok = p.y >= TOP + 0.5 && p.distanceTo(from) > 8;
  log.info(`${ok ? 'PASS' : 'FAIL'} walking after ${values['no-kill'] ? 'no death' : 'a death mid-dig'}: ${result} | at ${p.floored()}, ${p.distanceTo(from).toFixed(1)} blocks from the hole`);
  cmd(`forceload remove ${C - R - 2} ${C - R - 2} ${C + R + 2} ${C + R + 2}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
