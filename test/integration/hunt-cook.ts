// The scripted plans' huntAndCook skill against a real server, no LLM: a pen of animals and a bot
// with a sword, a furnace, coal and stone, calling huntAndCook(2) turn after turn, as the "food for
// the Nether" plan does, until every animal is killed and all the meat is cooked. Recording 76's bot
// killed one animal a turn and put a furnace down for every two pieces: 9 turns and four furnaces for
// 5 animals' meat (158:18 to 160:55 into the recording).
//
//   npx tsx test/integration/hunt-cook.ts [--server-cmd server/cmd.txt]
//
// A grass pen in the sky at x/z 6000, y 200, 15 by 15, walled with glass: 4 pigs and 2 sheep in it.
// The bot has an iron sword, a stone pickaxe, 16 coal, a furnace, 32 cobblestone and a crafting
// table, and no meat. Each call runs as a turn does (the sandbox, 60 s). Passes when all six are
// dead and their meat cooked (none raw, none left in a furnace) within 6 calls; at most 12 are made.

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
import { SCRIPT_SKILLS } from '../../src/llm/scripted.js';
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
const X = 6000, Y = 200, Z = 6000;
const MAX_CALLS = 12;
const PASS_CALLS = 6;
const RAW = ['beef', 'porkchop', 'mutton', 'chicken', 'rabbit'];
const COOKED = ['cooked_beef', 'cooked_porkchop', 'cooked_mutton', 'cooked_chicken', 'cooked_rabbit'];

const config = loadConfig([], { ...process.env, MC_USERNAME: `Cook${Math.random().toString(16).slice(2, 7)}` });
const { bot, mcData } = await createAgentBot(config);
const name = bot.username;
const until = async (done: () => boolean, ms: number) => {
  for (const end = Date.now() + ms; !done() && Date.now() < end; ) await sleep(250);
};
cmd(`forceload add ${X - 16} ${Z - 16} ${X + 16} ${Z + 16}`);
cmd(`difficulty peaceful`);
cmd(`time set day`);
cmd(`fill ${X - 8} ${Y} ${Z - 8} ${X + 8} ${Y + 4} ${Z + 8} glass`);
cmd(`fill ${X - 7} ${Y} ${Z - 7} ${X + 7} ${Y} ${Z + 7} grass_block`);
cmd(`fill ${X - 7} ${Y + 1} ${Z - 7} ${X + 7} ${Y + 4} ${Z + 7} air`);
cmd(`kill @e[type=!player,x=${X},y=${Y},z=${Z},distance=..24]`);
cmd(`gamemode survival ${name}`);
await sleep(1500);
const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
cmd(`tp ${name} ${X + 0.5} ${Y + 1} ${Z + 0.5} 0 0`);
await Promise.race([moved, sleep(5000)]);
await until(() => bot.entity.position.distanceTo(new Vec3(X + 0.5, Y + 1, Z + 0.5)) < 1.5 && bot.blockAt(new Vec3(X, Y, Z))?.name === 'grass_block', 40_000);
await sleep(1000);
cmd(`clear ${name}`);
cmd(`effect clear ${name}`);
await sleep(500);
for (const [item, n] of [['iron_sword', 1], ['stone_pickaxe', 1], ['coal', 16], ['furnace', 1], ['cobblestone', 32], ['crafting_table', 1], ['bread', 4]] as const) cmd(`give ${name} ${item} ${n}`);
for (const [kind, dx, dz] of [['pig', 4, 4], ['pig', -4, 4], ['pig', 4, -4], ['pig', -5, -2], ['sheep', 0, 6], ['sheep', -6, 5]] as const) {
  cmd(`summon ${kind} ${X + dx + 0.5} ${Y + 1} ${Z + dz + 0.5}`);
}
await until(() => countItem(bot, 'bread') > 0, 20_000);
await sleep(2000);
const inPen = () => Object.values(bot.entities).filter((e) => (e.name === 'pig' || e.name === 'sheep') && Math.abs(e.position.x - X) < 9 && Math.abs(e.position.z - Z) < 9 && e.position.y > Y - 2).length;
const animals0 = inPen();
if (animals0 !== 6) {
  log.info(`NO VERDICT hunt-cook: ${animals0} animals in the pen at the start, not 6`);
  bot.quit();
  setTimeout(() => process.exit(2), 300);
} else {
  const skill = SCRIPT_SKILLS.huntAndCook;
  const skills = new SkillRegistry();
  const sum = (names: string[]) => names.reduce((n, i) => n + countItem(bot, i), 0);
  const { inFurnace } = await import('../../src/skills/base.js');
  const t0 = Date.now();
  let calls = 0;
  let lastCtx: SkillContext | undefined;
  const cookingLeft = () => (lastCtx ? RAW.reduce((n, r) => n + inFurnace(lastCtx!, r), 0) : 0);
  for (; calls < MAX_CALLS; ) {
    if (inPen() === 0 && sum(RAW) === 0 && cookingLeft() === 0) break;
    calls++;
    const r = await runSandboxed({
      code: 'return await huntAndCook(2);',
      timeoutMs: 60_000,
      globals: (rt) => {
        const ctx: SkillContext = { bot, mcData, signal: rt.signal, deadline: rt.deadline, log: rt.log };
        lastCtx = ctx;
        const bound = skills.bind(ctx);
        return { ...bound, skills: bound, bot, mcData, Vec3, goals };
      },
      learned: { skills: [{ name: skill.name, params: skill.params, body: skill.code }] },
      onFinish: () => haltBot(bot),
    });
    log.info(`call ${calls}: ${r.ok ? 'OK' : 'FAILED'} in ${(r.durationMs / 1000).toFixed(1)}s → ${String((r.ok ? r.returnValue : r.error) ?? '').slice(0, 220)} | animals left ${inPen()}, raw ${sum(RAW)}, cooked ${sum(COOKED)}, cooking ${cookingLeft()}`);
    await sleep(1000);
  }
  const done = inPen() === 0 && sum(RAW) === 0 && cookingLeft() === 0;
  const ok = done && calls <= PASS_CALLS;
  log.info(
    `${ok ? 'PASS' : 'FAIL'} hunt-cook: ${done ? 'all six killed and cooked' : `not done (animals left ${inPen()}, raw ${sum(RAW)}, cooking ${cookingLeft()})`} in ${calls} call(s), ${Math.round((Date.now() - t0) / 1000)} s; cooked ${sum(COOKED)}, furnaces carried ${countItem(bot, 'furnace')}`,
  );
  cmd(`clear ${name}`);
  cmd(`kill @e[type=!player,x=${X},y=${Y},z=${Z},distance=..24]`);
  cmd(`forceload remove ${X - 16} ${Z - 16} ${X + 16} ${Z + 16}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}
