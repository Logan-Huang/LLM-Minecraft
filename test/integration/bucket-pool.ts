// Filling a bucket when the nearest pool can't be got to, against a real server, no LLM (recording
// 47): the bot walked 15 s to one source of a pool down in the rock, found no way, then walked 15 s
// to the source beside it, in two turns running, while water it could reach was elsewhere. A pool a
// walk found no way to is that whole pool: the next try is another one.
//
//   npm run test:bucket-pool -- [--server-cmd server/cmd.txt]
//
// At y 150 over x/z 6600: a stone platform with air over it. The bot stands at x 6604; 8 blocks
// east, past a wall of bedrock across and through the whole platform (too high to climb or scoop over),
// a pool of 9 sources; 16 blocks west, in the open, a pool of 2.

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

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' } } });
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = 6600, Y = 150, Z = 6600;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Pool${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  const x0 = X - 16, x1 = X + 24, z0 = Z, z1 = Z + 16;
  cmd(`forceload add ${x0 - 6} ${z0 - 6} ${x1 + 6} ${z1 + 6}`);
  // Nothing round the platform for 6 blocks (no way round the wall's ends on what is left there).
  cmd(`fill ${x0 - 6} ${Y - 6} ${z0 - 6} ${x1 + 6} ${Y + 8} ${z1 + 6} air`);
  cmd(`fill ${x0} ${Y - 3} ${z0} ${x1} ${Y} ${z1} stone`);
  // The wall, from edge to edge of the platform and past them, through it (no way under), 5 high.
  cmd(`fill ${X + 10} ${Y - 3} ${z0 - 3} ${X + 10} ${Y + 5} ${z1 + 3} bedrock`);
  // The pool past it (9 sources) and the one in the open (2).
  cmd(`fill ${X + 12} ${Y} ${Z + 7} ${X + 14} ${Y} ${Z + 9} water`);
  cmd(`fill ${X - 12} ${Y} ${Z + 8} ${X - 11} ${Y} ${Z + 8} water`);
  cmd(`kill @e[type=item,x=${X},y=${Y},z=${Z},distance=..40]`);
  cmd(`gamemode survival ${name}`);
  await sleep(1500);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${X + 4.5} ${Y + 1} ${Z + 8.5} 90 0`);
  await Promise.race([moved, sleep(5000)]);
  await sleep(2000);
  cmd(`clear ${name}`);
  await sleep(300);
  for (const [item, n] of [['bucket', 1], ['stone_pickaxe', 1], ['cobblestone', 10], ['cooked_porkchop', 4]] as const) cmd(`give ${name} ${item} ${n}`);
  await sleep(1500);
  const sources = bot.findBlocks({ matching: mcData.blocksByName.water!.id, maxDistance: 32, count: 20 }).length;
  const skill = new SkillRegistry().get('fillBucket')!;
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 90_000, log: (m) => log.info(`  ${m}`) };
  const trail: string[] = [];
  const watch = setInterval(() => {
    const p = bot.entity.position;
    const c = `${Math.floor(p.x) - X},${Math.floor(p.y) - Y},${Math.floor(p.z) - Z}`;
    if (trail.at(-1) !== c) trail.push(c);
  }, 100);
  const wall = bot.blockAt(new Vec3(X + 10, Y + 2, Z + 8))?.name;
  const t0 = Date.now();
  let result: string;
  try {
    result = String(await skill.run(ctx, 'water'));
  } catch (err) {
    result = `threw: ${(err as Error).message}`;
  }
  clearInterval(watch);
  log.info(`  ${wall} in the wall; trail (x, y, z from x/z 6600, y 150): ${trail.slice(0, 40).join(' ')}`);
  const filled = bot.inventory.items().some((i) => i.name === 'water_bucket');
  const ok = sources >= 11 && filled;
  log.info(`${ok ? 'PASS' : 'FAIL'} a pool behind a wall, another in the open: ${result} | ${sources} sources seen, ${filled ? 'a water bucket' : 'no water bucket'} after ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  cmd(`clear ${name}`);
  cmd(`forceload remove ${x0 - 6} ${z0 - 6} ${x1 + 6} ${z1 + 6}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
