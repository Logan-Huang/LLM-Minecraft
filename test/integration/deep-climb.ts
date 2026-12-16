// Out of deep rock with no pickaxe, against a real server, no LLM. Recording 83's bot came out of its
// portal at y -54 with no pickaxe and no wood, under some 40 blocks of rock below the trees, and
// climbed by hand. Each explore climbed 4 to 12 blocks, to y 52 to 61, and then walked on for the
// rest of the call, mostly back down, by up to 13 blocks; once a walk alone took it from y 61 to y 32,
// and at y 58, no longer counted as underground, its walks moved 0 or 1 blocks. It stayed between y 32
// and y 61 for 30 minutes. A player climbs on up.
//
//   npm run test:deep-climb -- [--server-cmd server/cmd.txt] [--case low|high] [--calls N]
//
// --case low: shut in a pocket of the rock 1 by 2 where that bot climbed at 11:54, (-659, 46, 264).
// --case high: the same at (-664, 58, 227), where its explores moved 0 blocks from 12:08 on.
// Then up to --calls explores ('random', 48), a turn of 57 s each (30 for low, 70 blocks under the
// ground's top; 20 for high, 46 under it), with what that bot carried to
// build with and dig: 9 dirt, 27 gravel, a stone axe and a stone sword, no pickaxe. Passes when a
// call ends out under the open sky at the sea's level (y 62) or higher: a ravine's floor open to the
// sky, 40 blocks under the ground, is not out (the code before came out at y 43 in one). Wants fresh ground from the seed each run: the job that runs it
// deletes the region files first. Or that bot's own ground: with recording 83's region file
// r.-2.0.mca (from that run's world, which is not in the repository) copied over the server's before
// it starts, --case high stands the bot in the ways that bot dug, where its explores moved 0 or 1
// blocks.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { SkillRegistry } from '../../src/skills/registry.js';
import { underRock } from '../../src/skills/base.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({
  options: {
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    case: { type: 'string', default: 'low' },
    calls: { type: 'string' },
  },
});
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const SPOT = values.case === 'high' ? { x: -664, y: 58, z: 227 } : { x: -659, y: 46, z: 264 };
const SECS = 57;
/** The sea's level: open sky lower than this is a ravine's or a cave's floor, not out of the ground. */
const SURFACE = 62;
const CALLS = Math.max(1, Number(values.calls) || (values.case === 'high' ? 20 : 30));

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Deep${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`gamemode creative ${name}`);
  cmd('time set day');
  cmd('gamerule advance_time false');
  cmd('weather clear');
  cmd('gamerule spawn_mobs false');
  const tp = async (x: number, y: number, z: number) => {
    const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
    cmd(`tp ${name} ${x + 0.5} ${y} ${z + 0.5}`);
    await Promise.race([moved, sleep(5000)]);
  };
  await tp(SPOT.x, 150, SPOT.z);
  // Fresh ground: the server makes the chunks first, which can take longer than the wait for them.
  for (let i = 0; i < 60 && !bot.blockAt(new Vec3(SPOT.x, SPOT.y, SPOT.z)); i++) await sleep(1000);
  if (!bot.blockAt(new Vec3(SPOT.x, SPOT.y, SPOT.z))) throw new Error('the spot never loaded');
  await sleep(3000);
  cmd(`kill @e[type=!player,x=${SPOT.x},y=60,z=${SPOT.z},distance=..120]`);
  const ground = (y: number) => {
    const b = bot.blockAt(new Vec3(SPOT.x, y, SPOT.z));
    return b?.boundingBox === 'block' && !/leaves|log/.test(b.name);
  };
  let top = 150;
  while (top > SPOT.y && !ground(top)) top--;
  cmd(`fill ${SPOT.x} ${SPOT.y} ${SPOT.z} ${SPOT.x} ${SPOT.y + 1} ${SPOT.z} air`);
  await sleep(1000);
  await tp(SPOT.x, SPOT.y, SPOT.z);
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`effect clear ${name}`);
  await sleep(500);
  for (const it of ['stone_axe', 'stone_sword', 'dirt 9', 'gravel 27', 'cooked_chicken 7', 'torch 1', 'water_bucket', 'crafting_table']) cmd(`give ${name} ${it}`);
  await sleep(2000);
  const start = bot.entity.position.clone();
  log.info(`${values.case}: ground at y ${top} over the spot, bot at ${start.floored()}, ${top - start.y + 1} below it`);
  const reg = new SkillRegistry();
  const t0 = Date.now();
  let best = start.y;
  // The highest the bot has stood, mid-call too (a climb and then the walk back down in one call).
  bot.on('move', () => {
    if (bot.entity.onGround) best = Math.max(best, bot.entity.position.y);
  });
  let downs = 0;
  let worst = 0;
  let out = false;
  let calls = 0;
  for (let i = 1; i <= CALLS && !out; i++) {
    calls = i;
    const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + SECS * 1000, log: () => {} };
    const y1 = bot.entity.position.y;
    let res: string;
    try {
      res = String(await reg.get('explore')!.run(ctx, 'random', 48));
    } catch (err) {
      res = `threw: ${(err as Error).message}`;
    }
    const p = bot.entity.position;
    // Back down from the highest it had stood: the walk after a climb (see explore).
    const drop = best - p.y;
    if (drop >= 2) downs++;
    worst = Math.max(worst, drop);
    const sky = !underRock(bot, 1);
    out = sky && p.y >= SURFACE;
    log.info(`call ${i}: y ${Math.floor(y1)} to ${Math.floor(p.y)} at ${p.floored()}${out ? ', out under the sky' : sky ? `, under the sky but below y ${SURFACE}` : ''} | ${res.slice(0, 300)}`);
    await sleep(1000);
  }
  const secs = Math.round((Date.now() - t0) / 1000);
  const p = bot.entity.position;
  log.info(
    `${out ? 'PASS' : 'FAIL'} ${values.case}: ${out ? 'out' : 'still under rock'} after ${calls} call(s), ${secs} s, from y ${Math.floor(start.y)} to y ${Math.floor(p.y)} (ground at y ${top}), highest y ${Math.floor(best)}, ${downs} call(s) ending 2 or more blocks under the highest so far (most ${Math.floor(worst)})`,
  );
  cmd('gamerule spawn_mobs true');
  cmd('gamerule advance_time true');
  bot.quit();
  setTimeout(() => process.exit(out ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
