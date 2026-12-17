// The scripted plans' makeGoldHelmet skill in the Nether, with the gold carried as nuggets: recording
// 88's bot picked up 23 nuggets from the Nether's gold ore on its way about, and went back into the
// Nether bare-headed, the helmet set aside for no gold ore within reach in the Overworld, until a
// piglin killed it. Nine nuggets make an ingot and five ingots a helmet, as a player makes them.
//
//   npx tsx test/integration/nugget-helmet.ts [--server-cmd server/cmd.txt] [--nuggets 45] [--wood oak_log|crafting_table]
//
// A netherrack floor in the Nether at x/z 7500, y 100, walled with glass. The bot has a diamond
// pickaxe, a stone sword, the nuggets and some wood (4 oak logs by default, as a bot takes wood into
// the Nether; or a crafting table), and no gold ore near. makeGoldHelmet runs once, as a turn does
// (the sandbox, 60 s). Passes when a golden helmet is worn after that one call.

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
const { values } = parseArgs({
  options: {
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    nuggets: { type: 'string', default: '45' },
    wood: { type: 'string', default: 'oak_log' },
  },
});
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const nether = (c: string) => cmd(`execute in minecraft:the_nether run ${c}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = 7500, Y = 100, Z = 7500;
const nuggets = Number(values.nuggets);
const wood = values.wood!;

const config = loadConfig([], { ...process.env, MC_USERNAME: `Gold${Math.random().toString(16).slice(2, 7)}` });
const { bot, mcData } = await createAgentBot(config);
const name = bot.username;
const until = async (done: () => boolean, ms: number) => {
  for (const end = Date.now() + ms; !done() && Date.now() < end; ) await sleep(250);
};
nether(`forceload add ${X - 16} ${Z - 16} ${X + 16} ${Z + 16}`);
nether(`fill ${X - 8} ${Y - 1} ${Z - 8} ${X + 8} ${Y + 5} ${Z + 8} glass`);
nether(`fill ${X - 7} ${Y - 1} ${Z - 7} ${X + 7} ${Y - 1} ${Z + 7} netherrack`);
nether(`fill ${X - 7} ${Y} ${Z - 7} ${X + 7} ${Y + 4} ${Z + 7} air`);
nether(`kill @e[type=!player,x=${X},y=${Y},z=${Z},distance=..24]`);
cmd(`gamemode survival ${name}`);
cmd(`difficulty peaceful`);
await sleep(1500);
const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
nether(`tp ${name} ${X + 0.5} ${Y} ${Z + 0.5} 0 0`);
await Promise.race([moved, sleep(5000)]);
await until(() => /nether/.test(String(bot.game?.dimension ?? '')) && bot.entity.position.distanceTo(new Vec3(X + 0.5, Y, Z + 0.5)) < 1.5, 40_000);
await until(() => bot.blockAt(new Vec3(X, Y - 1, Z))?.name === 'netherrack', 20_000);
await sleep(1000);
cmd(`clear ${name}`);
cmd(`effect clear ${name}`);
await sleep(500);
for (const [item, n] of [['diamond_pickaxe', 1], ['stone_sword', 1], ['gold_nugget', nuggets], [wood, wood === 'oak_log' ? 4 : 1], ['bread', 4]] as const) cmd(`give ${name} ${item} ${n}`);
await until(() => countItem(bot, 'bread') > 0 && countItem(bot, 'gold_nugget') === nuggets, 20_000);
await sleep(1000);
const skills = new SkillRegistry();
const t0 = Date.now();
const learned = ['getIronIngots', 'makeGoldHelmet'].map((n) => {
  const s = SCRIPT_SKILLS[n as keyof typeof SCRIPT_SKILLS];
  return { name: s.name, params: s.params, body: s.code };
});
const r = await runSandboxed({
  code: 'return await makeGoldHelmet();',
  timeoutMs: 60_000,
  globals: (rt) => {
    const ctx: SkillContext = { bot, mcData, signal: rt.signal, deadline: rt.deadline, log: rt.log };
    const bound = skills.bind(ctx);
    // No portal remembered (the agent's memory, as code is given it).
    return { ...bound, skills: bound, bot, mcData, Vec3, goals, recall: () => undefined };
  },
  learned: { skills: learned },
  onFinish: () => haltBot(bot),
});
const worn = bot.inventory.slots[5]?.name ?? 'nothing';
const ok = r.ok && worn === 'golden_helmet';
log.info(
  `${ok ? 'PASS' : 'FAIL'} nugget-helmet (${nuggets} nuggets, ${wood}): ${r.ok ? 'OK' : 'FAILED'} in ${(r.durationMs / 1000).toFixed(1)} s → ${String((r.ok ? r.returnValue : r.error) ?? '').slice(0, 200)} | head ${worn}, nuggets left ${countItem(bot, 'gold_nugget')}, ingots ${countItem(bot, 'gold_ingot')}, ${Math.round((Date.now() - t0) / 1000)} s`,
);
cmd(`clear ${name}`);
nether(`kill @e[type=!player,x=${X},y=${Y},z=${Z},distance=..24]`);
nether(`forceload remove ${X - 16} ${Z - 16} ${X + 16} ${Z + 16}`);
bot.quit();
setTimeout(() => process.exit(ok ? 0 : 1), 300);
