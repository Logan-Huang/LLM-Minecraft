// A long trip to a place up on the surface from under the rock, against a real server, no LLM
// (recording 48): the bot, at y 54 under a hill after mining coal, went back to sheep seen up on the
// grass about 100 blocks south. Each `travelTo` walk found no way through the rock and tunnelled 12
// blocks south at its own level, three turns running, and a stone pickaxe wore out. A player climbs
// to the surface first and walks across the top.
//
//   npm run test:far-up -- [--server-cmd server/cmd.txt]
//
// At x/z 8000 from y 170: a lump of stone 9 wide, 17 high and 101 long (z 7996..8096), open sky over
// it, the bot in a pocket at the bottom (feet at y 171) with two stone pickaxes, and up to three
// calls of 60 s to `travelTo` a spot on top 90 blocks south (feet at y 187). Passes if the first
// call arrives (the code before tunnelled along the bottom for two calls and climbed in the third).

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
const X = 8000, Y = 170, Z = 8000;
const target = new Vec3(X, Y + 17, Z + 90);

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `FarUp${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`forceload add ${X - 8} ${Z - 8} ${X + 8} ${Z + 100}`);
  cmd(`fill ${X - 4} ${Y} ${Z - 4} ${X + 4} ${Y + 16} ${Z + 96} stone`);
  cmd(`fill ${X - 4} ${Y + 17} ${Z - 4} ${X + 4} ${Y + 30} ${Z + 96} air`);
  cmd(`fill ${X - 1} ${Y + 1} ${Z - 1} ${X + 1} ${Y + 3} ${Z + 1} air`);
  cmd(`kill @e[type=item,x=${X},y=${Y},z=${Z + 48},distance=..80]`);
  cmd(`gamemode survival ${name}`);
  await sleep(1500);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${X + 0.5} ${Y + 1} ${Z + 0.5} 0 0`);
  await Promise.race([moved, sleep(5000)]);
  await sleep(1500);
  cmd(`clear ${name}`);
  await sleep(300);
  for (const [item, n] of [['stone_pickaxe', 2], ['cobblestone', 32], ['torch', 16], ['cooked_beef', 8]] as const) cmd(`give ${name} ${item} ${n}`);
  await sleep(1500);
  const travel = new SkillRegistry().get('travelTo')!;
  const t0 = Date.now();
  const results: string[] = [];
  let arrived = false;
  let firstCall = false;
  for (let call = 0; call < 3 && !arrived; call++) {
    const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 60_000, log: (m) => log.info(`  ${m}`) };
    let r: string;
    try {
      r = String(await travel.run(ctx, target.x, target.y, target.z));
    } catch (err) {
      r = `threw: ${(err as Error).message}`;
    }
    const p = bot.entity.position;
    results.push(`${r} [at y ${Math.floor(p.y)}, ${Math.round(Math.hypot(target.x - p.x, target.z - p.z))} across]`);
    arrived = bot.entity.position.distanceTo(target) <= 4;
    if (call === 0) firstCall = arrived;
  }
  const picks = bot.inventory.items().filter((i) => i.name === 'stone_pickaxe').length;
  log.info(
    `${firstCall ? 'PASS' : 'FAIL'} far up: ${results.length} call(s) in ${((Date.now() - t0) / 1000).toFixed(1)}s, ${picks} stone pickaxe(s) left | ${results.join(' | ')}`,
  );
  cmd(`tp ${name} ${X} ${Y + 20} ${Z - 20}`);
  await sleep(1000);
  cmd(`clear ${name}`);
  cmd(`forceload remove ${X - 8} ${Z - 8} ${X + 8} ${Z + 100}`);
  bot.quit();
  setTimeout(() => process.exit(firstCall ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
