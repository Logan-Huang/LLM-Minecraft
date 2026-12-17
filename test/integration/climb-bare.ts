// climbUp against a real server, no LLM: a bot with nothing in its hands in a 1x2 pocket in stone,
// 4 blocks under open air, as run 19 was after a death respawned it in a cave with no pickaxe:
// "Could not climb ... the steps did not take", turn after turn. A player punches the stone (7.5 s a
// block by hand) and climbs out.
//
//   npm run test:climb-bare -- [--server-cmd server/cmd.txt] [--depth 5] [--hop] [--tool diamond_pickaxe] [--block deepslate] [--cave]
//
// With --tool and --block, how quickly it climbs with a pickaxe: a bot with a diamond pickaxe took
// a minute to climb 13 blocks of deepslate in recording 28.
//
// --cave: side run 17's spot, back at its bed at y -53 after a death with nothing on it. The bot
// stands on a bump one block high in the middle of a room 7 by 7 and 3 high (depth 3 or more), the
// floor one lower every way round it and the walls 3 blocks off: nothing to step onto from where it
// stands, and nothing to build with.
//
// Builds a block of stone in the sky at x/z 6800 (y 176 up), wide enough for a staircase all the way
// up (21 wide, or depth + 3 each way from the middle for a deep climb).

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { Vec3 } from 'vec3';
import { climbUp, hopOnto } from '../../src/skills/progression.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({
  options: {
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    depth: { type: 'string', default: '5' },
    hop: { type: 'boolean', default: false },
    tool: { type: 'string' },
    block: { type: 'string', default: 'stone' },
    cave: { type: 'boolean', default: false },
  },
});
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// depth: how many blocks of stone from the bot's feet up to the open air (1: a hole the bot's head is out of).
const DEPTH = Number(values.depth);
const C = 6800, FEET = 180, TOP = FEET + DEPTH - 1, R = Math.max(10, DEPTH + 3);

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Clb${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`forceload add ${C - R - 2} ${C - R - 2} ${C + R + 2} ${C + R + 2}`);
  // A fill takes up to 32768 blocks: in layers as thick as that allows.
  const layers = Math.max(1, Math.floor(32768 / (2 * R + 1) ** 2));
  for (let y = FEET - 4; y <= TOP + 4; y += layers) {
    const top = Math.min(y + layers - 1, TOP + 4);
    if (y <= TOP) cmd(`fill ${C - R} ${y} ${C - R} ${C + R} ${Math.min(top, TOP)} ${C + R} ${values.block}`);
    if (top > TOP) cmd(`fill ${C - R} ${Math.max(y, TOP + 1)} ${C - R} ${C + R} ${top} ${C + R} air`);
  }
  cmd(`fill ${C} ${FEET} ${C} ${C} ${Math.min(TOP, FEET + 1)} ${C} air`);
  if (values.cave) {
    if (DEPTH < 3) throw new Error('--cave wants --depth 3 or more (a room 3 high under the rock)');
    cmd(`fill ${C - 3} ${FEET - 1} ${C - 3} ${C + 3} ${FEET + 1} ${C + 3} air`);
    cmd(`setblock ${C} ${FEET - 1} ${C} ${values.block}`);
  }
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  if (values.tool) cmd(`give ${name} ${values.tool}`);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  // --hop: off-centre in the hole, as run 19 stood (x .3, z .7), for the hop by hand.
  cmd(`tp ${name} ${C + (values.hop ? 0.3 : 0.5)} ${FEET} ${C + (values.hop ? 0.7 : 0.5)}`);
  await Promise.race([moved, sleep(5000)]);
  await bot.waitForChunksToLoad();
  await sleep(2000);
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 120_000, log: (...a: unknown[]) => log.info(`  ${a.map(String).join(' ')}`) };
  const t0 = Date.now();
  let result = '';
  if (values.hop) result = `hopOnto west: ${await hopOnto(ctx, new Vec3(C - 1, TOP, C))}`;
  // Called again while it says to go on, as the agent would, up to four times.
  for (let i = 0; i < 4 && !values.hop && bot.entity.position.y < TOP + 0.5; i++) {
    try {
      result += `${i ? ' / ' : ''}${await climbUp({ ...ctx, deadline: Date.now() + 60_000 }, TOP + 1)}`;
    } catch (err) {
      result += `${i ? ' / ' : ''}threw: ${(err as Error).message}`;
    }
  }
  const y = bot.entity.position.y;
  const ok = y >= TOP + 0.5;
  log.info(`${ok ? 'PASS' : 'FAIL'} climbUp ${values.tool ? `with a ${values.tool}` : 'bare-handed'}${values.cave ? ' from a bump in a cave room' : ''} through ${DEPTH} of ${values.block}: ${result} | y ${y.toFixed(1)}, ${Math.round((Date.now() - t0) / 1000)} s`);
  cmd(`forceload remove ${C - R - 2} ${C - R - 2} ${C + R + 2} ${C + R + 2}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
