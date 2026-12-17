// The scripted plans' iron skills high up in the rock with no iron in sight: recording 89's bot,
// climbed to y 64 inside a hill, branch-mined there for iron for three calls with none showing and
// wore out its iron pickaxe, where a player digs down to y 16, where iron is common, and mines it there.
//
//   npm run test:iron-deep -- [--server-cmd server/cmd.txt] [--shaft | --low | --sunk]
//
// Fills a block of stone at x/z 6600 from y 8 to y 58, 41 blocks across, with a pocket two blocks high
// at y 50 for the bot and a small room at y 16 (5 by 5, 2 high) with three iron ores in its walls,
// none of which shows from the pocket. The bot has a stone pickaxe, coal, a furnace, a crafting table
// and sticks. makeIronPickaxe runs once, as a turn does (the sandbox, 60 s). Passes when the bot ends
// below y 20 with iron mined there (raw, smelted or in the furnace).
//
// --shaft: recording 89's next stall. No pocket and no room: the bot stands on top of the stone under
// the open sky, digs straight down to y 16 (one call, as the scripted plans' "dig down for iron"), and
// then makeIronPickaxe runs, with four iron ores 6 blocks off north, south, east and west at y 16,
// none in sight from the foot of the shaft. The code before took the foot of a shaft open to the sky
// for out in the open: no branch mine, "No iron in sight" at once.
//
// --low: recording 89's bucket iron, deep in the deepslate. Stone from y -40 to y 22, a pocket at
// y -30 for the bot and four iron ores 6 blocks off north, south, east and west at y 16, none in
// sight; makeIronPickaxe runs twice (two turns). Passes when the bot ends at y -24 or above with iron
// mined. Below y -24 iron comes only in small veins: recording 89's bot branch-mined 96 blocks at
// y -50 for its bucket with none showing.
//
// --sunk: recording 90's loop, at y 18 under a lake (y 35 to 39 there). Stone from y 0 to y 37 with
// water in it from y 31 to y 36 (a lake 6 deep, 13 blocks over the bot's head). A pocket at y 18
// opens west onto a flooded pit (3 by 3, water from y 12 to y 17) with an iron ore at its bottom,
// 6 blocks under water: in sight, too deep to dive for. Iron ores 6 blocks off north and south at
// y 18, and east a vein of three (one on the line east, two beside it), none in sight. The code
// before took every ore there for a dive (the lake within 32 blocks over each), stopped each branch
// leg at once for the ore in the pit ("Tunnelled 0 blocks (stopped: iron_ore in sight)") and gave up:
// "No iron in sight ... (1 more deep under water, too far down to dive for)". Passes when the bot
// ends below y 22 with 3 iron or more (the east vein, mined as ore, not only dug through).

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import pathfinderPkg from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { buildSnapshot } from '../../src/bot/observe.js';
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
const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' }, shaft: { type: 'boolean', default: false }, low: { type: 'boolean', default: false }, sunk: { type: 'boolean', default: false } } });
const shaft = values.shaft!;
const low = values.low!;
const sunk = values.sunk!;
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const C = 6600, R = 20;
const Y = shaft ? 59 : low ? -30 : sunk ? 18 : 50;
const ORES = sunk
  ? [
      [C - 3, 11, C],
      [C + 6, 18, C],
      [C + 6, 18, C + 1],
      [C + 6, 19, C + 1],
      [C, 18, C + 6],
      [C, 18, C - 6],
    ]
  : shaft || low
  ? [
      [C + 6, 16, C],
      [C - 6, 16, C],
      [C, 16, C + 6],
      [C, 16, C - 6],
    ]
  : [
      [C + 3, 16, C],
      [C + 3, 17, C + 1],
      [C - 3, 16, C - 1],
    ];

const config = loadConfig([], { ...process.env, MC_USERNAME: `Iron${Math.random().toString(16).slice(2, 7)}` });
const { bot, mcData } = await createAgentBot(config);
const name = bot.username;
const until = async (done: () => boolean, ms: number) => {
  for (const end = Date.now() + ms; !done() && Date.now() < end; ) await sleep(250);
};
cmd(`forceload add ${C - R} ${C - R} ${C + R} ${C + R}`);
// Three fills (a fill takes at most 32768 blocks).
const layers = low ? [[-40, -22], [-21, -3], [-2, 16], [17, 22]] : sunk ? [[0, 15], [16, 30], [31, 37]] : [[8, 26], [27, 45], [46, 58]];
for (const [y0, y1] of layers) cmd(`fill ${C - R} ${y0} ${C - R} ${C + R} ${y1} ${C + R} stone`);
if (!shaft && !low && !sunk) cmd(`fill ${C - 2} 16 ${C - 2} ${C + 2} 17 ${C + 2} air`);
if (sunk) {
  // The pit west of the pocket: water from y 12 to y 17, air over it to the pocket's height.
  cmd(`fill ${C - 3} 12 ${C - 1} ${C - 1} 17 ${C + 1} water`);
  cmd(`fill ${C - 3} 18 ${C - 1} ${C - 1} 19 ${C + 1} air`);
  // The lake over it all, held in by the stone round it and over it.
  cmd(`fill ${C - R + 1} 31 ${C - R + 1} ${C + R - 1} 36 ${C + R - 1} water`);
}
for (const [x, y, z] of ORES) cmd(`setblock ${x} ${y} ${z} iron_ore`);
// The open sky over the shaft's top, whatever the land is there; or the pocket.
if (shaft) cmd(`fill ${C - 2} 59 ${C - 2} ${C + 2} 319 ${C + 2} air`);
else cmd(`fill ${C} ${Y} ${C} ${C} ${Y + 1} ${C} air`);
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
await until(() => (sunk ? bot.blockAt(new Vec3(C - 3, 11, C))?.name === 'iron_ore' && bot.blockAt(new Vec3(C - 2, 17, C))?.name === 'water' && bot.blockAt(new Vec3(C, 33, C))?.name === 'water' : shaft || low ? bot.blockAt(new Vec3(C + 6, 16, C))?.name === 'iron_ore' : bot.blockAt(new Vec3(C, 16, C))?.name === 'air') && bot.blockAt(new Vec3(C, Y - 1, C))?.name === 'stone', 20_000);
await sleep(1000);
cmd(`clear ${name}`);
cmd(`effect clear ${name}`);
await sleep(500);
for (const [item, n] of [['stone_pickaxe', 1], ['stone_sword', 1], ['coal', 6], ['furnace', 1], ['crafting_table', 1], ['stick', 4], ['bread', 4]] as const) cmd(`give ${name} ${item} ${n}`);
await until(() => countItem(bot, 'bread') > 0 && countItem(bot, 'stick') === 4, 20_000);
await sleep(1000);
const skills = new SkillRegistry();
const t0 = Date.now();
const learned = ['getIronIngots', 'makeIronPickaxe'].map((n) => {
  const s = SCRIPT_SKILLS[n as keyof typeof SCRIPT_SKILLS];
  return { name: s.name, params: s.params, body: s.code };
});
const turn = (code: string) =>
  runSandboxed({
    code,
    timeoutMs: 60_000,
    globals: (rt) => {
      const ctx: SkillContext = { bot, mcData, signal: rt.signal, deadline: rt.deadline, log: rt.log };
      const bound = skills.bind(ctx);
      return { ...bound, skills: bound, bot, mcData, Vec3, goals, recall: () => undefined };
    },
    learned: { skills: learned },
    onFinish: () => haltBot(bot),
  });
if (shaft) {
  const d = await turn('return await digDown(16);');
  const pos = buildSnapshot(bot, mcData).split('\n').find((l) => l.startsWith('Position:'));
  log.info(`iron-deep --shaft: dig down ${d.ok ? 'OK' : 'FAILED'} → ${String((d.ok ? d.returnValue : d.error) ?? '').slice(0, 160)} | ${pos}`);
}
let r = await turn('return await makeIronPickaxe();');
if (low) {
  log.info(`iron-deep --low: call 1 ${r.ok ? 'OK' : 'FAILED'} in ${(r.durationMs / 1000).toFixed(1)} s → ${String((r.ok ? r.returnValue : r.error) ?? '').slice(0, 200)} | at y ${Math.floor(bot.entity.position.y)}`);
  if (countItem(bot, 'iron_pickaxe') === 0) r = await turn('return await makeIronPickaxe();');
}
// Raw iron left cooking when the call ran out of time counts: it was mined down there.
const furnaceIron = inFurnace({ bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 5000, log: () => {} }, 'raw_iron');
const y = Math.floor(bot.entity.position.y);
const iron = countItem(bot, 'raw_iron') + countItem(bot, 'iron_ingot') + countItem(bot, 'iron_pickaxe') * 3 + furnaceIron;
const ok = (low ? y >= -24 : y < (sunk ? 22 : 20)) && iron >= (sunk ? 3 : 1);
log.info(
  `${ok ? 'PASS' : 'FAIL'} iron-deep${shaft ? ' --shaft' : low ? ' --low' : sunk ? ' --sunk' : ''}: ${r.ok ? 'OK' : 'FAILED'} in ${(r.durationMs / 1000).toFixed(1)} s → ${String((r.ok ? r.returnValue : r.error) ?? '').slice(0, 220)} | ended at y ${y}, iron ${iron} (raw ${countItem(bot, 'raw_iron')}, ingots ${countItem(bot, 'iron_ingot')}, pickaxes ${countItem(bot, 'iron_pickaxe')}, in the furnace ${furnaceIron}), ${Math.round((Date.now() - t0) / 1000)} s`,
);
cmd(`clear ${name}`);
cmd(`forceload remove ${C - R} ${C - R} ${C + R} ${C + R}`);
bot.quit();
setTimeout(() => process.exit(ok ? 0 : 1), 300);
