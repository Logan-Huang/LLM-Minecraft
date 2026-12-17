// The scripted plans' gold helmet deep in the deepslate, near the portal: side run 18's bot, its portal
// cast at y -55, worked on the gold helmet four calls running. Each call it was 17 blocks or more from
// the portal, so the skill walked it back there (the old "down at the portal, gold is common" rule)
// in place of the climb toward y -16, where gold is most common, and branch-mined the same tunnel east
// from the portal; none showed, the helmet was set aside, and a piglin pack killed it in the Nether.
//
//   npm run test:gold-deep -- [--server-cmd server/cmd.txt]
//
// Fills a block of deepslate at x/z 6450 from y -60 to y -8, 41 blocks across, with a pocket two
// blocks high at y -55 for the bot, and gold ore only at y -16 and -15: two 6 blocks off north,
// south, east and west of the pocket's column, none in sight from the pocket. The portal is
// remembered 18 blocks east of the pocket at y -55. The bot has an iron pickaxe, coal, a furnace, a
// crafting table and sticks. makeGoldHelmet runs up to three times (three turns, the sandbox's 60 s
// each). Passes when the bot ends at y -24 or above with gold mined (raw, smelted, in the furnace or
// a helmet).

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
import { inFurnace } from '../../src/skills/base.js';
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
const C = 6450, R = 20, Y = -55;
const PORTAL = { x: C + 18, y: Y, z: C, dimension: 'overworld' };
const ORES: Array<[number, number, number]> = [];
for (const [dx, dz] of [[6, 0], [-6, 0], [0, 6], [0, -6]] as const) for (const y of [-16, -15]) ORES.push([C + dx, y, C + dz]);

const config = loadConfig([], { ...process.env, MC_USERNAME: `Gold${Math.random().toString(16).slice(2, 7)}` });
const { bot, mcData } = await createAgentBot(config);
const name = bot.username;
const until = async (done: () => boolean, ms: number) => {
  for (const end = Date.now() + ms; !done() && Date.now() < end; ) await sleep(250);
};
cmd(`forceload add ${C - R} ${C - R} ${C + R} ${C + R}`);
// Three fills (a fill takes at most 32768 blocks).
for (const [y0, y1] of [[-60, -42], [-41, -23], [-22, -8]]) cmd(`fill ${C - R} ${y0} ${C - R} ${C + R} ${y1} ${C + R} deepslate`);
for (const [x, y, z] of ORES) cmd(`setblock ${x} ${y} ${z} deepslate_gold_ore`);
cmd(`fill ${C} ${Y} ${C} ${C} ${Y + 1} ${C} air`);
cmd(`kill @e[type=!player,x=${C},y=${Y},z=${C},distance=..60]`);
cmd(`gamemode survival ${name}`);
cmd(`difficulty peaceful`);
cmd(`time set day`);
await sleep(1500);
const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
cmd(`tp ${name} ${C + 0.5} ${Y} ${C + 0.5} -90 0`);
await Promise.race([moved, sleep(5000)]);
await until(() => bot.entity.position.distanceTo(new Vec3(C + 0.5, Y, C + 0.5)) < 1.5, 30_000);
await bot.waitForChunksToLoad();
await until(() => bot.blockAt(new Vec3(C + 6, -16, C))?.name === 'deepslate_gold_ore' && bot.blockAt(new Vec3(C, Y - 1, C))?.name === 'deepslate', 20_000);
await sleep(1000);
cmd(`clear ${name}`);
cmd(`effect clear ${name}`);
await sleep(500);
for (const [item, n] of [['iron_pickaxe', 1], ['stone_sword', 1], ['coal', 6], ['furnace', 1], ['crafting_table', 1], ['stick', 4], ['bread', 4]] as const) cmd(`give ${name} ${item} ${n}`);
await until(() => countItem(bot, 'bread') > 0 && countItem(bot, 'stick') === 4, 20_000);
await sleep(1000);
const skills = new SkillRegistry();
const t0 = Date.now();
const learned = ['getIronIngots', 'makeGoldHelmet'].map((n) => {
  const s = SCRIPT_SKILLS[n as keyof typeof SCRIPT_SKILLS];
  return { name: s.name, params: s.params, body: s.code };
});
const turn = () =>
  runSandboxed({
    code: 'return await makeGoldHelmet();',
    timeoutMs: 60_000,
    globals: (rt) => {
      const ctx: SkillContext = { bot, mcData, signal: rt.signal, deadline: rt.deadline, log: rt.log };
      const bound = skills.bind(ctx);
      return { ...bound, skills: bound, bot, mcData, Vec3, goals, recall: (k: string) => (k === 'nether portal (overworld)' ? PORTAL : undefined) };
    },
    learned: { skills: learned },
    onFinish: () => haltBot(bot),
  });
const ctx0 = () => ({ bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 5000, log: () => {} });
const gold = () => countItem(bot, 'raw_gold') + countItem(bot, 'gold_ingot') + 5 * countItem(bot, 'golden_helmet') + (bot.inventory.slots[5]?.name === 'golden_helmet' ? 5 : 0) + inFurnace(ctx0(), 'raw_gold');
let r = await turn();
for (let call = 1; call <= 3; call++) {
  log.info(`gold-deep: call ${call} ${r.ok ? 'OK' : 'FAILED'} in ${(r.durationMs / 1000).toFixed(1)} s → ${String((r.ok ? r.returnValue : r.error) ?? '').slice(0, 200)} | at (${bot.entity.position.floored()}), gold ${gold()}`);
  if (call === 3 || (gold() > 0 && bot.entity.position.y >= -24)) break;
  r = await turn();
}
const y = Math.floor(bot.entity.position.y);
const g = gold();
const ok = y >= -24 && g > 0;
log.info(
  `${ok ? 'PASS' : 'FAIL'} gold-deep: ended at y ${y}, gold ${g} (raw ${countItem(bot, 'raw_gold')}, ingots ${countItem(bot, 'gold_ingot')}, head ${bot.inventory.slots[5]?.name ?? 'nothing'}), ${Math.round((Date.now() - t0) / 1000)} s`,
);
cmd(`clear ${name}`);
cmd(`forceload remove ${C - R} ${C - R} ${C + R} ${C + R}`);
bot.quit();
setTimeout(() => process.exit(ok ? 0 : 1), 300);
