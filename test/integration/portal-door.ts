// A lit portal the pathfinder finds no way into, against a real server, no LLM (recording 46): the
// bot came back to its portal deep down and stood beside it for 12 minutes, 20 s a try, "pathfinder:
// 6 plans, the last success with 4 moves; standing". What held its pathfinder is not known: the same
// spot, its region file copied into a test server, let a fresh bot with the same bag in within 10 s.
// So this is the case where the pathfinder can't: as there, the one cell beside the portal's bottom
// row is a block high (dirt over it, a pit under it) with falling water beside the dirt, and the
// pathfinder breaks no block that touches water; here the rest is bedrock, and the frame obsidian
// (no path breaks it). enterPortal has to open the doorway itself and step in.
//
//   npm run test:portal-door -- [--server-cmd server/cmd.txt]
//
// At y 150 over x/z 5800. The portal stands along z (x 5800, z 5800..5801, y 150..152); the bot
// stands on the dirt (x 5801, y 151), beside the portal's top row, where recording 46's bot stood.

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
// The portal's bottom block by the doorway.
const X = 5800, Y = 150, Z = 5800;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Door${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  const at = (dx: number, dy: number, dz: number, block: string) => cmd(`setblock ${X + dx} ${Y + dy} ${Z + dz} ${block}`);
  cmd(`forceload add ${X - 8} ${Z - 8} ${X + 8} ${Z + 8}`);
  cmd(`fill ${X - 4} ${Y - 3} ${Z - 4} ${X + 4} ${Y + 6} ${Z + 5} bedrock`);
  // The frame: obsidian round a hole two wide (z 0..1) and three high.
  cmd(`fill ${X} ${Y - 1} ${Z - 1} ${X} ${Y + 3} ${Z + 2} obsidian`);
  cmd(`fill ${X} ${Y} ${Z} ${X} ${Y + 2} ${Z + 1} air`);
  // The doorway: a pit, the cell beside the portal's bottom block, dirt over it; the bot's cell over that.
  at(1, -1, 0, 'air');
  at(1, 0, 0, 'air');
  at(1, 1, 0, 'dirt');
  at(1, 2, 0, 'air');
  at(1, 3, 0, 'air');
  // Falling water beside the dirt and the bot's cell, from a source over it, onto granite.
  at(2, 0, 0, 'granite');
  for (const dy of [1, 2, 3]) at(2, dy, 0, 'air');
  at(2, 4, 0, 'water');
  at(0, 0, 0, 'fire');
  cmd(`kill @e[type=item,x=${X},y=${Y},z=${Z},distance=..20]`);
  cmd(`gamemode survival ${name}`);
  await sleep(1500);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${X + 1.5} ${Y + 2} ${Z + 0.5} 90 0`);
  await Promise.race([moved, sleep(5000)]);
  await sleep(1500);
  cmd(`clear ${name}`);
  await sleep(300);
  for (const [item, n] of [['diamond_pickaxe', 1], ['dirt', 16], ['cobbled_deepslate', 32], ['torch', 8], ['cooked_mutton', 5]] as const) cmd(`give ${name} ${item} ${n}`);
  await sleep(1500);
  const portalId = mcData.blocksByName.nether_portal!.id;
  const lit = bot.findBlocks({ matching: portalId, maxDistance: 8, count: 8 }).length;
  const water = bot.blockAt(new Vec3(X + 2, Y + 1, Z))?.name;
  const enter = new SkillRegistry().get('enterPortal')!;
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 60_000, log: (m) => log.info(`  ${m}`) };
  // Where it went, cell by cell, for the log.
  const trail: string[] = [];
  const watch = setInterval(() => {
    const c = bot.entity.position.floored().minus(new Vec3(X, Y, Z)).toString();
    if (trail.at(-1) !== c) trail.push(c);
  }, 100);
  const t0 = Date.now();
  let result: string;
  try {
    result = String(await enter.run(ctx));
  } catch (err) {
    result = `threw: ${(err as Error).message}`;
  }
  clearInterval(watch);
  const dim = String(bot.game.dimension);
  const ok = lit >= 6 && water === 'water' && /nether/.test(dim);
  log.info(`  trail (from the portal's bottom block): ${trail.slice(0, 12).join(' ')}`);
  log.info(`${ok ? 'PASS' : 'FAIL'} portal the pathfinder finds no way into: ${result} | portal blocks seen ${lit}, ${water} beside the dirt, now in ${dim} after ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  cmd(`execute in minecraft:overworld run tp ${name} ${X} ${Y + 10} ${Z}`);
  await sleep(1500);
  cmd(`clear ${name}`);
  cmd(`forceload remove ${X - 8} ${Z - 8} ${X + 8} ${Z + 8}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
