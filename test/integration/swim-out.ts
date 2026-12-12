// Out of deep water to dry ground, against a real server, no LLM: toDryLand (what digDown does when
// it breaks into a flooded cave) from the bottom of a pool 41 blocks across and 5 deep, at one side,
// with a beach of steps up out of it at the other and dry ground past that, 41 blocks off. The way goes
// along the bottom, longer than a breath lasts: the walk must come up for
// air and go on, not stop at its first low bar of air (recording 38 stopped so every turn for 15
// minutes in a cave full of falling water at y 44).
//
//   npm run test:swim-out -- [--server-cmd server/cmd.txt]
//
// A stone basin at x/z 7200 (41 blocks east to west, 25 north to south), y 95 to 100, full of water but for the steps on its east side, with a
// rim one block wide and a dry shelf east of the steps.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { toDryLand } from '../../src/skills/progression.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' } } });
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = 7200, Y = 100, Z = 7200;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Swim${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`forceload add ${X - 24} ${Z - 16} ${X + 29} ${Z + 16}`);
  cmd(`fill ${X - 23} ${Y - 6} ${Z - 15} ${X + 28} ${Y + 4} ${Z + 15} air`);
  // A rim one block wide (no dry ground on it: water beside it) and a dry shelf past the steps.
  cmd(`fill ${X - 21} ${Y - 5} ${Z - 13} ${X + 21} ${Y} ${Z + 13} stone`);
  cmd(`fill ${X + 21} ${Y - 5} ${Z - 13} ${X + 27} ${Y} ${Z + 13} stone`);
  cmd(`fill ${X - 20} ${Y - 4} ${Z - 12} ${X + 20} ${Y} ${Z + 12} water`);
  for (let i = 0; i < 4; i++) cmd(`fill ${X + 17 + i} ${Y - 4} ${Z - 12} ${X + 20} ${Y - 4 + i} ${Z + 12} stone`);
  // The rim's west corners have no water beside them: fence posts on them, so they are no ground.
  for (const dz of [-13, 13]) cmd(`setblock ${X - 21} ${Y + 1} ${Z + dz} oak_fence`);
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`give ${name} iron_pickaxe`);
  await sleep(1500);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${X - 19 + 0.5} ${Y - 4} ${Z + 0.5}`);
  await Promise.race([moved, sleep(5000)]);
  await sleep(1500);
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 90_000, log: (m) => log.info(`  ${m}`) };
  const hp0 = bot.health;
  let low = hp0;
  const watch = setInterval(() => (low = Math.min(low, bot.health)), 100);
  const t0 = Date.now();
  let out = '';
  let err = '';
  try {
    out = await toDryLand(ctx);
  } catch (e) {
    err = (e as Error).message;
  }
  clearInterval(watch);
  const p = bot.entity.position;
  const wet = Boolean((bot.entity as unknown as { isInWater?: boolean }).isInWater);
  const ok = !err && !wet && p.y >= Y + 0.9 && p.x >= X + 21 && low >= hp0;
  log.info(`${ok ? 'PASS' : 'FAIL'} swim-out: ${((Date.now() - t0) / 1000).toFixed(1)} s, at ${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)}${wet ? ' (in water)' : ''}, lowest health ${low.toFixed(1)} of ${hp0}${out ? `: ${out}` : ''}${err ? `; threw: ${err}` : ''}`);
  cmd(`fill ${X - 23} ${Y - 6} ${Z - 15} ${X + 28} ${Y + 4} ${Z + 15} air`);
  cmd(`forceload remove ${X - 24} ${Z - 16} ${X + 29} ${Z + 16}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
