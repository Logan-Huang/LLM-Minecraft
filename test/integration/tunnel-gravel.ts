// digTowards through a patch of gravel, against a real server, no LLM: a bot in a pocket deep in stone
// digs to a spot 12 blocks east (`--case across`) or 12 east and 4 down (`--case down`), and the way
// runs through gravel 5 blocks across and 9 high, set in the stone. Recording 68's bot, digging to lava
// at y -53 for obsidian, was buried in gravel 8 times in 92 s, and 6 of its turns were cut short by the
// unbury reflex. It passes if the bot gets there and its head is never in gravel on the way.
//
//   npx tsx test/integration/tunnel-gravel.ts [--case across|down] [--shovel] [--server-cmd server/cmd.txt]
//
// Builds a block of stone in the sky at x/z 7400 (y 160 to 190) and gives the bot a stone pickaxe, and
// with --shovel a stone shovel too (as the game's bot has one by then, made for flint).

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { digTowards } from '../../src/skills/progression.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({ options: { case: { type: 'string', default: 'across' }, shovel: { type: 'boolean', default: false }, 'server-cmd': { type: 'string', default: 'server/cmd.txt' } } });
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const CASE = values.case === 'down' ? 'down' : 'across';
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const C = 7400, FEET = 176;
const TARGET = new Vec3(C + 12, CASE === 'down' ? FEET - 4 : FEET, C);

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Grv${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`forceload add ${C - 12} ${C - 12} ${C + 24} ${C + 12}`);
  for (let y = 160; y <= 190; y += 10) cmd(`fill ${C - 10} ${y} ${C - 10} ${C + 22} ${Math.min(190, y + 9)} ${C + 10} stone`);
  // The gravel: 5 east-west, 5 north-south, from 4 under the bot's feet to 3 over its head, starting
  // 3 blocks east of it.
  cmd(`fill ${C + 3} ${FEET - 4} ${C - 2} ${C + 7} ${FEET + 4} ${C + 2} gravel`);
  // A 1x2 pocket for the bot, sealed all round.
  cmd(`fill ${C} ${FEET} ${C} ${C} ${FEET + 1} ${C} air`);
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`give ${name} stone_pickaxe`);
  if (values.shovel) cmd(`give ${name} stone_shovel`);
  cmd(`give ${name} torch 8`);
  cmd(`give ${name} cobblestone 32`);
  cmd(`effect give ${name} minecraft:saturation 600 1 true`);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${C + 0.5} ${FEET} ${C + 0.5}`);
  await Promise.race([moved, sleep(5000)]);
  await bot.waitForChunksToLoad();
  await sleep(2000);
  // Times the bot's head went into gravel (each new time, not each tick it stays there), and hurt.
  let buried = 0;
  let inGravel = false;
  let lowest = 20;
  const watch = () => {
    const head = bot.blockAt(bot.entity.position.offset(0, 1.62, 0).floored())?.name ?? '';
    const now = head === 'gravel';
    if (now && !inGravel) {
      buried++;
      log.info(`  head in gravel at ${bot.entity.position.floored()}`);
    }
    inGravel = now;
    lowest = Math.min(lowest, bot.health);
  };
  bot.on('physicsTick', watch);
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 240_000, log: (...a: unknown[]) => log.info(`  ${a.map(String).join(' ')}`) };
  const t0 = Date.now();
  let there = false;
  let result = '';
  // Called again while not there, as the agent would, up to four times.
  for (let i = 0; i < 4 && !there; i++) {
    try {
      there = await digTowards({ ...ctx, deadline: Date.now() + 60_000 }, TARGET, 50_000, 64);
      result += `${i ? ' / ' : ''}${there ? 'there' : 'not there'} at ${bot.entity.position.floored()}`;
    } catch (err) {
      result += `${i ? ' / ' : ''}threw: ${(err as Error).message}`;
      break;
    }
  }
  bot.off('physicsTick', watch);
  const secs = Math.round((Date.now() - t0) / 1000);
  const ok = there && buried === 0;
  log.info(`${ok ? 'PASS' : 'FAIL'} digTowards through gravel (${CASE}${values.shovel ? ', with a shovel' : ''}): ${result} | head in gravel ${buried} times, lowest health ${lowest.toFixed(1)}, ${secs} s`);
  cmd(`forceload remove ${C - 12} ${C - 12} ${C + 24} ${C + 12}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
