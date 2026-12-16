// A bed down a mine, against a real server, no LLM: sleepInBed with the bot shut in a pocket one
// block wide in stone, at night, must dig its bed a space out of the wall, put the bed down there and
// sleep (recording 38 lost a night to "no spot within 12 blocks with room for a bed" at y 49).
//
//   npm run test:bed-nook -- [--full] [--server-cmd server/cmd.txt]
//
// Solid stone 29x29x7 at x/z 6800, y 58 to 64 (past the 12 blocks round and 2 up or down that the
// bed search looks over), with only the bot's two cells open.
//
// --full fills every other slot of the bag with full stacks of cobbled deepslate, and the bed must
// be back in the bag at the end (recording 85's bot, its bag full after a night at y -56, broke its
// bed and left it lying 0.4 blocks from its feet).

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { ADVANCED_SKILLS } from '../../src/skills/advanced.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' }, full: { type: 'boolean', default: false } } });
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = 6800, Y = 61, Z = 6800;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Bed${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  const skill = ADVANCED_SKILLS.find((s) => s.name === 'sleepInBed')!;
  cmd(`forceload add ${X - 16} ${Z - 16} ${X + 16} ${Z + 16}`);
  cmd(`fill ${X - 14} ${Y - 3} ${Z - 14} ${X + 14} ${Y + 3} ${Z + 14} stone`);
  cmd(`fill ${X} ${Y} ${Z} ${X} ${Y + 1} ${Z} air`);
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`give ${name} iron_pickaxe`);
  cmd(`give ${name} white_bed`);
  if (values.full) for (let i = 2; i < 36; i++) cmd(`item replace entity ${name} container.${i} with cobbled_deepslate 64`);
  cmd(`effect give ${name} resistance 60 4 true`);
  await sleep(1500);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${X + 0.5} ${Y} ${Z + 0.5}`);
  await Promise.race([moved, sleep(5000)]);
  cmd('time set 14000');
  cmd('gamerule advance_time true');
  await sleep(2000);
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 40_000, log: (m) => log.info(`  ${m}`) };
  const t0 = Date.now();
  let slept = false;
  bot.once('sleep', () => {
    slept = true;
  });
  let out = '';
  let err = '';
  try {
    out = String(await skill.run(ctx));
  } catch (e) {
    err = (e as Error).message;
  }
  const near = /bed at \((-?\d+), (-?\d+), (-?\d+)\)/.exec(out);
  const dist = near ? Math.hypot(+near[1] - X, +near[3] - Z) : Infinity;
  const carried = bot.inventory.items().some((i) => i.name.endsWith('_bed'));
  const ok = slept && !err && dist <= 2.5 && (!values.full || carried);
  log.info(`${ok ? 'PASS' : 'FAIL'} bed-nook${values.full ? ' --full' : ''}: ${slept ? 'slept' : 'did not sleep'}, bed ${dist.toFixed(1)} blocks from the start, ${carried ? 'bed in the bag' : 'bed not in the bag'}, ${36 - bot.inventory.items().length} slots free, in ${((Date.now() - t0) / 1000).toFixed(1)} s${out ? `: ${out.slice(0, 200)}` : ''}${err ? `; threw: ${err}` : ''}`);
  cmd('gamerule advance_time false');
  cmd('time set 1000');
  cmd(`fill ${X - 14} ${Y - 3} ${Z - 14} ${X + 14} ${Y + 3} ${Z + 14} air`);
  cmd(`forceload remove ${X - 16} ${Z - 16} ${X + 16} ${Z + 16}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
