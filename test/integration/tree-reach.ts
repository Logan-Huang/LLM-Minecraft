// A tree's logs over the head: side run 18's first tree. A bot with nothing in its hands at the foot of
// a lone oak on flat grass calls mineBlock('log', 6), as the scripted plans' first turn does. A player
// takes the logs at the feet and head from beside the trunk, steps into the trunk's own column and
// takes the ones over the head from under them, up to the one 5 over the feet.
//
//   npm run test:tree-reach -- [--server-cmd server/cmd.txt]
//
// Clears a pit 25 across at x/z 9800 down to grass at y 63, open to the sky, and builds an oak
// there: a trunk 7 logs high (y 64 to 70) and a block of leaves 5 across from y 69 to y 72 round its
// top. The bot stands 3 blocks east of the trunk with an empty bag; mineBlock runs once, as a turn
// does (the sandbox, 60 s).
// Passes with 5 logs or more. The code before measured the pathfinder's reach from the feet to over
// the block, so a log 3 or more over the feet was out of reach from every cell of flat ground: it
// took the three lowest and searched in vain for a spot to take the ones above from until the call
// ran out.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import pathfinderPkg from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { haltBot } from '../../src/bot/halt.js';
import { countItem } from '../../src/bot/inventory.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { runSandboxed } from '../../src/sandbox/runner.js';
import { SkillRegistry } from '../../src/skills/registry.js';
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
const C = 9800, R = 12;

const config = loadConfig([], { ...process.env, MC_USERNAME: `Tree${Math.random().toString(16).slice(2, 7)}` });
const { bot, mcData } = await createAgentBot(config);
const name = bot.username;
const until = async (done: () => boolean, ms: number) => {
  for (const end = Date.now() + ms; !done() && Date.now() < end; ) await sleep(250);
};
cmd(`forceload add ${C - R} ${C - R} ${C + R} ${C + R}`);
cmd(`fill ${C - R} 55 ${C - R} ${C + R} 62 ${C + R} dirt`);
cmd(`fill ${C - R} 63 ${C - R} ${C + R} 63 ${C + R} grass_block`);
// Open to the sky (the land there is a hill up to y 100 or so): 52 layers a fill, under 32768 blocks.
for (let y = 64; y <= 319; y += 52) cmd(`fill ${C - R} ${y} ${C - R} ${C + R} ${Math.min(319, y + 51)} ${C + R} air`);
cmd(`fill ${C - 2} 69 ${C - 2} ${C + 2} 72 ${C + 2} oak_leaves[persistent=true]`);
cmd(`fill ${C} 64 ${C} ${C} 70 ${C} oak_log`);
cmd(`kill @e[type=!player,x=${C},y=64,z=${C},distance=..30]`);
cmd(`gamemode survival ${name}`);
cmd(`difficulty peaceful`);
cmd(`time set day`);
await sleep(1500);
const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
cmd(`tp ${name} ${C + 3.5} 64 ${C + 0.5} 90 0`);
await Promise.race([moved, sleep(5000)]);
await until(() => bot.entity.position.distanceTo(new Vec3(C + 3.5, 64, C + 0.5)) < 1.5, 30_000);
await bot.waitForChunksToLoad();
await until(() => bot.blockAt(new Vec3(C, 70, C))?.name === 'oak_log' && bot.blockAt(new Vec3(C + 1, 72, C))?.name === 'oak_leaves', 20_000);
await sleep(1000);
cmd(`clear ${name}`);
cmd(`effect clear ${name}`);
await until(() => bot.inventory.items().length === 0, 10_000);
await sleep(1000);
const skills = new SkillRegistry();
const t0 = Date.now();
const r = await runSandboxed({
  code: "return await mineBlock('log', 6);",
  timeoutMs: 60_000,
  globals: (rt) => {
    const ctx: SkillContext = { bot, mcData, signal: rt.signal, deadline: rt.deadline, log: rt.log };
    const bound = skills.bind(ctx);
    return { ...bound, skills: bound, bot, mcData, Vec3, goals, recall: () => undefined };
  },
  onFinish: () => haltBot(bot),
});
const logs = countItem(bot, 'oak_log');
const left = [64, 65, 66, 67, 68, 69, 70].filter((y) => bot.blockAt(new Vec3(C, y, C))?.name === 'oak_log');
const ok = logs >= 5;
const p = bot.entity.position.floored();
log.info(
  `${ok ? 'PASS' : 'FAIL'} tree-reach: ${r.ok ? 'OK' : 'FAILED'} in ${(r.durationMs / 1000).toFixed(1)} s → ${String((r.ok ? r.returnValue : r.error) ?? '').slice(0, 200)} | ${logs} logs, trunk left at y ${left.join(' ') || 'none'}, ended at (${p.x - C}, ${p.y}, ${p.z - C}) from the trunk, ${Math.round((Date.now() - t0) / 1000)} s`,
);
cmd(`clear ${name}`);
cmd(`forceload remove ${C - R} ${C - R} ${C + R} ${C + R}`);
bot.quit();
setTimeout(() => process.exit(ok ? 0 : 1), 300);
