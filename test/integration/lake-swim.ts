// Across a lake, against a real server, no LLM (recording 47): with no animals in sight the bot went
// for sheep seen across a lake, and its walks there went down into the water and along the bottom,
// 12 to 18 blocks under water with no air on the way; five times the surface reflex pulled it out
// at 7 or 9 air, and it spent 4½ minutes there before it gave up and explored. A player swims across
// at the surface, holding jump, and climbs out on the far bank.
//
//   npm run test:lake-swim -- [--server-cmd server/cmd.txt] [--case goTo|travelTo]
//
// At y 150 over x/z 6200: a lake 24 blocks across (x 6200..6223), 6 deep, its surface level with
// the grass of its banks, as recording 47's was, and no way round it: it runs from one side of the
// slab to the other, between walls of bedrock too high to climb. The bot stands on the west bank, 4
// blocks from the water; goTo goes to 4 blocks past the east shore, travelTo to 40 past it.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { SkillRegistry } from '../../src/skills/registry.js';
import { readAir } from '../../src/bot/water.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({
  options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' }, case: { type: 'string', default: 'goTo' } },
});
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// The lake's west edge at the surface: water x 6200..6223 across the slab (z 6194..6217), y 144..149.
const X = 6200, Y = 149, Z = 6200;
const W = 24, D = 12;

async function main() {
  const which = values.case === 'travelTo' ? 'travelTo' : 'goTo';
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Lake${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  const x0 = X - 12, x1 = X + W + 44, z0 = Z - 6, z1 = Z + D + 5;
  cmd(`forceload add ${x0} ${z0} ${x1} ${z1}`);
  // A slab of stone with grass on top, the lake dug into it, air over it all.
  cmd(`fill ${x0} ${Y - 7} ${z0} ${x1} ${Y - 1} ${z1} stone`);
  cmd(`fill ${x0} ${Y} ${z0} ${x1} ${Y + 8} ${z1} air`);
  cmd(`fill ${x0} ${Y} ${z0} ${x1} ${Y} ${z1} grass_block`);
  cmd(`fill ${x0} ${Y - 7} ${z0 - 1} ${x1} ${Y + 3} ${z0 - 1} bedrock`);
  cmd(`fill ${x0} ${Y - 7} ${z1 + 1} ${x1} ${Y + 3} ${z1 + 1} bedrock`);
  cmd(`fill ${X} ${Y - 5} ${z0} ${X + W - 1} ${Y} ${z1} water`);
  cmd(`kill @e[type=item,x=${X},y=${Y},z=${Z},distance=..60]`);
  cmd(`gamemode survival ${name}`);
  await sleep(1500);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${X - 3.5} ${Y + 1} ${Z + D / 2 + 0.5} -90 0`);
  await Promise.race([moved, sleep(5000)]);
  await sleep(2000);
  cmd(`clear ${name}`);
  await sleep(300);
  // Recording 47's bag at the lake: nothing the pathfinder builds with (its dirt went on the way), so
  // no bridge across.
  const bag = [['sand', 24], ['leaf_litter', 14], ['stick', 3], ['oak_planks', 3], ['cooked_porkchop', 2], ['oak_log', 2], ['stone_pickaxe', 1], ['wooden_pickaxe', 1], ['furnace', 1], ['stone_sword', 1]] as const;
  for (const [item, n] of bag) cmd(`give ${name} ${item} ${n}`);
  await sleep(1500);
  const water = bot.blockAt(new Vec3(X + 10, Y, Z + 6))?.name;
  const target = new Vec3(X + W + (which === 'goTo' ? 4 : 40), Y + 1, Z + D / 2);
  const skill = new SkillRegistry().get(which)!;
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 60_000, log: (m) => log.info(`  ${m}`) };
  // How deep it went and how low its air got on the way.
  let lowest = Infinity;
  let minAir = 20;
  const trail: string[] = [];
  const watch = setInterval(() => {
    const p = bot.entity.position;
    lowest = Math.min(lowest, p.y);
    const a = readAir(bot);
    if (a >= 0) minAir = Math.min(minAir, a);
    const wet = (bot.entity as unknown as { isInWater?: boolean }).isInWater ? 'w' : '';
    const c = `${Math.floor(p.x) - X},${(p.y - Y).toFixed(1)},${Math.floor(p.z) - Z}${wet}`;
    if (trail.at(-1) !== c) trail.push(c);
  }, 100);
  const under = (dx: number) => bot.blockAt(new Vec3(X + dx, Y, Z + D / 2))?.name;
  log.info(`  along the way at the surface: x 0 ${under(0)}, x 6 ${under(6)}, x 12 ${under(12)}, x 18 ${under(18)}, x 23 ${under(23)}, x 24 ${under(24)}`);
  const t0 = Date.now();
  let result: string;
  try {
    result = String(await skill.run(ctx, target.x, target.y, target.z));
  } catch (err) {
    result = `threw: ${(err as Error).message}`;
  }
  clearInterval(watch);
  log.info(`  after, at the surface: x 0 ${under(0)}, x 6 ${under(6)}, x 12 ${under(12)}, x 18 ${under(18)}, x 23 ${under(23)}`);
  const secs = (Date.now() - t0) / 1000;
  const p = bot.entity.position;
  const off = Math.hypot(p.x - target.x - 0.5, p.z - target.z - 0.5);
  const ok = water === 'water' && off <= 4 && minAir >= 14;
  log.info(`  trail (x, y, z from the lake's west edge at the surface): ${trail.slice(0, 60).join(' ')}`);
  log.info(
    `${ok ? 'PASS' : 'FAIL'} across a lake (${which}): ${result} | ${water} in the lake, ended ${off.toFixed(1)} blocks from the target at x ${Math.floor(p.x) - X}, ` +
      `lowest ${(lowest - Y).toFixed(1)} from the surface block, air down to ${minAir}, ${secs.toFixed(1)}s`,
  );
  cmd(`tp ${name} ${X - 3.5} ${Y + 1} ${Z + D / 2 + 0.5}`);
  await sleep(1000);
  cmd(`clear ${name}`);
  cmd(`forceload remove ${x0} ${z0} ${x1} ${z1}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
