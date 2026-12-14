// Flint by a deep lake, against a real server, no LLM (side run 12): the bot had filled its bucket
// at a lake 6 deep and went on to flint there. Five turns in a row ended with it at the lake's
// bottom, pulled out by the air reflex at 7 to 10 air, and two of them with "No free spot next to
// the bot, or dry ground within 12 blocks, to place gravel on" from 5 blocks under the bank: about
// 4 minutes lost before it gave up and explored. A player steps out onto the bank and breaks gravel
// there.
//
//   npm run test:lake-flint -- [--server-cmd server/cmd.txt] [--case bank|bottom|shore]
//
// At y 150 over x/z 6600: a slab of grass, a lake 9 across and 6 deep cut into it from one side of
// the slab to the other, grass on both banks, 6 gravel blocks set in the ground of the west bank 6
// blocks from the water. The bot has 6 gravel, a stone shovel and a stone pickaxe, and wants 8 flint
// in 90 s. bank: it stands on the west bank at the water's edge; bottom: on the lake's floor in the
// middle, 6 blocks under the surface; shore: at the water's edge with no gravel left in the bag, and
// 3 gravel drops afloat on the lake 1 to 2 blocks out, as drops of its own that fell in (when its
// gravel ran out, the sweep for drops took side run 12's bot into the lake after them; with 1 gravel
// in the bag, the old code broke it and walked off to the gravel in the ground before it swept, and
// passed). It passes if it gets any gravel
// broken, ends on dry ground, and its air never fell below 12 (the air reflex steps in at 10); from
// the bank or the shore, if it never went into the water at all.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { countItem } from '../../src/bot/inventory.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { readAir } from '../../src/bot/water.js';
import { flintFromGravel } from '../../src/skills/ranged.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({
  options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' }, case: { type: 'string', default: 'bank' } },
});
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// The lake's west edge at the surface: water x 6600..6608 across the slab (z 6594..6617), y 144..149.
const X = 6600, Y = 149, Z = 6600;
const W = 9, D = 12;

async function main() {
  const which = values.case === 'bottom' || values.case === 'shore' ? values.case : 'bank';
  const config = loadConfig([], { ...process.env, MC_USERNAME: `LFlint${Math.random().toString(16).slice(2, 6)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  const x0 = X - 16, x1 = X + W + 16, z0 = Z - 6, z1 = Z + D + 5;
  cmd(`forceload add ${x0} ${z0} ${x1} ${z1}`);
  cmd(`fill ${x0} ${Y - 7} ${z0} ${x1} ${Y - 1} ${z1} stone`);
  cmd(`fill ${x0} ${Y} ${z0} ${x1} ${Y + 8} ${z1} air`);
  cmd(`fill ${x0} ${Y} ${z0} ${x1} ${Y} ${z1} grass_block`);
  cmd(`fill ${x0} ${Y - 7} ${z0 - 1} ${x1} ${Y + 3} ${z0 - 1} bedrock`);
  cmd(`fill ${x0} ${Y - 7} ${z1 + 1} ${x1} ${Y + 3} ${z1 + 1} bedrock`);
  cmd(`fill ${X} ${Y - 5} ${z0} ${X + W - 1} ${Y} ${z1} water`);
  cmd(`fill ${X - 7} ${Y} ${Z + 4} ${X - 6} ${Y} ${Z + 6} gravel`);
  cmd(`kill @e[type=item,x=${X},y=${Y},z=${Z},distance=..60]`);
  cmd(`gamemode survival ${name}`);
  cmd(`time set day`);
  await sleep(1500);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  const start = which === 'bottom' ? new Vec3(X + 4.5, Y - 5, Z + D / 2 + 0.5) : new Vec3(X - 0.5, Y + 1, Z + D / 2 + 0.5);
  cmd(`tp ${name} ${start.x} ${start.y} ${start.z} 90 0`);
  await Promise.race([moved, sleep(5000)]);
  await sleep(which === 'bottom' ? 300 : 1500);
  cmd(`clear ${name}`);
  for (const g of [...(which === 'shore' ? [] : ['gravel 6']), 'stone_shovel', 'stone_pickaxe', 'cobblestone 8']) cmd(`give ${name} ${g}`);
  if (which === 'shore') {
    for (const [dx, dz] of [[1.5, 6.5], [2.5, 5.5], [1.5, 7.5]] as const) cmd(`summon item ${X + dx} ${Y + 1.2} ${Z + dz} {Item:{id:"minecraft:gravel",count:1}}`);
  }
  await sleep(700);
  const startGravel = countItem(bot, 'gravel');
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 90_000, log: (m) => log.info(`  ${m}`) };
  let lowest = Infinity;
  let minAir = 20;
  let wetTicks = 0;
  let ticks = 0;
  const trail: string[] = [];
  const watch = setInterval(() => {
    const p = bot.entity.position;
    lowest = Math.min(lowest, p.y);
    const a = readAir(bot);
    if (a >= 0) minAir = Math.min(minAir, a);
    const wet = (bot.entity as unknown as { isInWater?: boolean }).isInWater;
    ticks++;
    if (wet) wetTicks++;
    const c = `${Math.floor(p.x) - X},${(p.y - Y).toFixed(0)},${Math.floor(p.z) - Z}${wet ? 'w' : ''}`;
    if (trail.at(-1) !== c) trail.push(c);
  }, 100);
  const t0 = Date.now();
  let result: string;
  try {
    result = await flintFromGravel(ctx, 8);
  } catch (err) {
    result = `threw: ${(err as Error).message}`;
  }
  clearInterval(watch);
  const secs = (Date.now() - t0) / 1000;
  const broken = Number(/broke (\d+) gravel/.exec(result)?.[1] ?? 0);
  const p = bot.entity.position;
  const dry = !(bot.entity as unknown as { isInWater?: boolean }).isInWater && bot.entity.onGround;
  // Broken gravel counts by the bag when it threw: gravel gone, or flint got (in the shore case the
  // bag starts empty, and a call that used up the scene's 6 blocks in the ground threw at the end).
  const used = Math.max(broken, startGravel - countItem(bot, 'gravel'), countItem(bot, 'flint'));
  const ok = used > 0 && dry && minAir >= 12 && (which === 'bottom' || wetTicks === 0);
  log.info(`  trail (x, y, z from the lake's west edge at the surface; w in water): ${trail.slice(0, 80).join(' ')}`);
  log.info(
    `${ok ? 'PASS' : 'FAIL'} flint by a lake (${which}): ${result} | ${countItem(bot, 'flint')} flint, ${countItem(bot, 'gravel')} gravel left, ` +
      `ended at ${Math.floor(p.x) - X},${(p.y - Y).toFixed(1)},${Math.floor(p.z) - Z} ${dry ? 'on dry ground' : 'not on dry ground'}, ` +
      `lowest ${(lowest - Y).toFixed(1)} from the surface block, air down to ${minAir}, in water ${((100 * wetTicks) / Math.max(1, ticks)).toFixed(0)}% of the time, ${secs.toFixed(1)}s`,
  );
  cmd(`tp ${name} ${X - 3.5} ${Y + 1} ${Z + D / 2 + 0.5}`);
  await sleep(1000);
  cmd(`clear ${name}`);
  cmd(`kill @e[type=item,x=${X},y=${Y},z=${Z},distance=..60]`);
  cmd(`forceload remove ${x0} ${z0} ${x1} ${z1}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
