// A diagonal jump out of a hole past a solid corner, against a real server, no LLM. Recording 41's bot
// stood in a hole one block deep by its crafting table for seven minutes: every plan began with a
// diagonal jump up past a block of grass at head height, under a tree's leaves, its head hit the
// leaves and its body caught on the grass each time, and the planner planned the same jump again. A
// straight jump up to the north was open.
//
//   npm run test:corner-jump -- [--server-cmd server/cmd.txt]
//
// Builds a stone floor in the sky at x 7180 to 7220, z 7180 to 7220 (top at y 100), digs a hole one
// block deep in its middle, sets two blocks of stone on the floor east of the hole (the corner) and
// oak leaves over the corner and the cell north of it, as the tree's were.
// From the hole the bot walks to three places north-east of it, back in the hole before each.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import pathfinderPkg from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { gotoGoal } from '../../src/skills/helpers.js';
import type { SkillContext } from '../../src/skills/types.js';

const { goals } = pathfinderPkg;
const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' } } });
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const C = 7200;
const TOP = 100; // the floor's top layer; feet stand at 101, in the hole at 100
const TARGETS = [new Vec3(C + 18, TOP + 1, C - 12), new Vec3(C + 16, TOP + 1, C - 16), new Vec3(C + 10, TOP + 1, C - 18)];

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Corner${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`gamemode survival ${name}`);
  cmd(`time set day`);
  cmd(`forceload add ${C - 24} ${C - 24} ${C + 24} ${C + 24}`);
  cmd(`fill ${C - 20} ${TOP - 1} ${C - 20} ${C + 20} ${TOP} ${C + 20} stone`);
  cmd(`fill ${C - 20} ${TOP + 1} ${C - 20} ${C + 20} ${TOP + 6} ${C + 20} air`);
  await sleep(2000);
  type N = { x: number; y: number; z: number };
  let first = '';
  bot.on('path_update', ((r: { path: N[] }) => {
    if (!first && r.path.length) first = r.path.slice(0, 2).map((p) => `(${Math.floor(p.x) - C},${p.y - TOP},${Math.floor(p.z) - C})`).join(' ');
  }) as never);
  let reached = 0;
  for (const t of TARGETS) {
    // The hole and the corner, put back each time (the walk may dig).
    cmd(`fill ${C - 2} ${TOP} ${C - 2} ${C + 2} ${TOP} ${C + 2} stone`);
    cmd(`fill ${C - 2} ${TOP + 1} ${C - 2} ${C + 2} ${TOP + 3} ${C + 2} air`);
    cmd(`setblock ${C} ${TOP} ${C} air`);
    cmd(`fill ${C + 1} ${TOP + 1} ${C} ${C + 1} ${TOP + 1} ${C + 1} stone`);
    // A tree's leaves hang over the corner and the landing beyond it, three blocks over the hole's floor.
    cmd(`fill ${C + 1} ${TOP + 3} ${C - 1} ${C + 1} ${TOP + 3} ${C} oak_leaves[persistent=true]`);
    const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
    cmd(`tp ${name} ${C + 0.5} ${TOP} ${C + 0.5}`);
    await Promise.race([moved, sleep(5000)]);
    await bot.waitForChunksToLoad();
    await sleep(1500);
    first = '';
    const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 60_000, log: (m) => log.info(`  ${m}`) };
    const t0 = Date.now();
    let res: string;
    try {
      await gotoGoal(ctx, new goals.GoalNear(t.x, t.y, t.z, 1), 30_000);
      res = 'reached';
      reached++;
    } catch (e) {
      res = `threw: ${(e as Error).message.slice(0, 100)}`;
    }
    log.info(`to (${t.x - C}, ${t.z - C}) from the hole: ${res} in ${((Date.now() - t0) / 1000).toFixed(1)} s; first steps ${first || 'none'}`);
  }
  const ok = reached === TARGETS.length;
  log.info(`${ok ? 'PASS' : 'FAIL'} corner jump: ${reached}/${TARGETS.length} reached`);
  cmd(`forceload remove ${C - 24} ${C - 24} ${C + 24} ${C + 24}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
