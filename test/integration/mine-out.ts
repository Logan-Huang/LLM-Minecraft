// Out of a mine to somewhere out under the sky, against a real server, no LLM. Recording 49's bot,
// down its iron mine under a hill at y 63 with the hilltop at about y 82, walked for water in the
// valley 35 blocks west and tunnelled through the rock at its own level, 9 blocks in 15 s; its next
// turn, an explore, dug 39 blocks in 57 s. A player climbs out and goes over the top.
//
//   npm run test:mine-out -- [--server-cmd server/cmd.txt] [--case pocket|shaft] [--action bucket|explore]
//     [--depth 6]
//
// --case pocket: shut in a pocket of the rock 1 by 2 at the spot where recording 49's bot mined its
//   iron (2199652, 63, -1800696), as at the foot of the stairs it dug down there.
// --case shaft: at the foot of a shaft dug straight down --depth blocks from the hilltop there, open
//   to the sky.
// --action bucket: fillBucket (the water is in the valley 35 blocks west), a turn of 57 s.
// --action explore: explore('northeast', 48), a turn of 57 s.
// Wants fresh ground from the seed each run: the job that runs it deletes the region files first.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { SkillRegistry } from '../../src/skills/registry.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({
  options: {
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    case: { type: 'string', default: 'pocket' },
    action: { type: 'string', default: 'bucket' },
    depth: { type: 'string', default: '6' },
  },
});
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const SPOT = { x: 2199652, y: 63, z: -1800696 };
const SECS = 57;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Mine${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`gamemode creative ${name}`);
  cmd('time set day');
  cmd('gamerule spawn_mobs false');
  const tp = async (x: number, y: number, z: number) => {
    const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
    cmd(`tp ${name} ${x + 0.5} ${y} ${z + 0.5}`);
    await Promise.race([moved, sleep(5000)]);
  };
  await tp(SPOT.x, 140, SPOT.z);
  await bot.waitForChunksToLoad();
  await sleep(3000);
  cmd(`kill @e[type=!player,x=${SPOT.x},y=70,z=${SPOT.z},distance=..120]`);
  const ground = (y: number) => {
    const b = bot.blockAt(new Vec3(SPOT.x, y, SPOT.z));
    return b?.boundingBox === 'block' && !/leaves|log/.test(b.name);
  };
  let top = 140;
  while (top > 40 && !ground(top)) top--;
  let feet: number;
  if (values.case === 'shaft') {
    const depth = Math.max(3, Number(values.depth) || 6);
    feet = top + 1 - depth;
    cmd(`fill ${SPOT.x} ${feet} ${SPOT.z} ${SPOT.x} ${top} ${SPOT.z} air`);
  } else {
    feet = SPOT.y;
    cmd(`fill ${SPOT.x} ${feet} ${SPOT.z} ${SPOT.x} ${feet + 1} ${SPOT.z} air`);
  }
  await sleep(1000);
  await tp(SPOT.x, feet, SPOT.z);
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`effect clear ${name}`);
  await sleep(500);
  // What recording 49's bot had to hand: a stone pickaxe, blocks to build with, the bucket, food.
  for (const it of ['stone_pickaxe', 'bucket', 'cobblestone 40', 'dirt 3', 'iron_sword', 'cooked_chicken 4']) cmd(`give ${name} ${it}`);
  await sleep(2000);
  const start = bot.entity.position.clone();
  log.info(`${values.case} ${values.action}: hilltop at y ${top}, bot at ${start.floored()}, ${top + 1 - feet} below it`);
  const resets = new Map<string, number>();
  bot.on('path_reset', ((why: string) => resets.set(why, (resets.get(why) ?? 0) + 1)) as never);
  // Blocks dug and picked up, less those put down: all it carries now but the bucket, less what it had.
  const carried = () => bot.inventory.items().reduce((n, i) => n + (/bucket/.test(i.name) ? 0 : i.count), 0);
  const carried0 = carried();
  const reg = new SkillRegistry();
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + SECS * 1000, log: () => {} };
  const t0 = Date.now();
  let res: string;
  let ok = false;
  try {
    if (values.action === 'explore') {
      res = String(await reg.get('explore')!.run(ctx, 'northeast', 48));
      ok = Math.hypot(bot.entity.position.x - start.x, bot.entity.position.z - start.z) >= 40;
    } else {
      res = String(await reg.get('fillBucket')!.run(ctx));
      ok = bot.inventory.items().some((i) => i.name === 'water_bucket');
    }
  } catch (err) {
    res = `threw: ${(err as Error).message}`;
  }
  const secs = Math.round((Date.now() - t0) / 1000);
  const dug = carried() - carried0;
  const across = Math.round(Math.hypot(bot.entity.position.x - start.x, bot.entity.position.z - start.z));
  const why = [...resets].map(([k, n]) => `${k} ${n}`).join(', ') || 'none';
  log.info(`${ok ? 'PASS' : 'FAIL'} ${values.case} ${values.action}: ${secs} s, ${dug} blocks more in the bag (dug, less put down), ${across} across to ${bot.entity.position.floored()} (walks started over: ${why}) | ${res.slice(0, 400)}`);
  cmd('gamerule spawn_mobs true');
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
