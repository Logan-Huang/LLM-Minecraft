// A nether portal that has gone out, against a real server, no LLM (recording 47): the bot's first
// walk in the Nether tunnelled out through the side of the portal it came in by, and the portal went
// out. Back for food 10 minutes later it walked to where it had come in, found no portal there, and
// walked there again, turn after turn. A player puts the block back and lights the frame again with
// the flint and steel carried for it; a ghast's fireball puts portals out too, the frame left whole.
//
//   npm run test:portal-relight -- --case dug|blast|unlit [--server-cmd server/cmd.txt]
//
// At y 150 over x/z 6900: a stone floor with air over it, a portal frame along z (x 6900, z
// 6900..6901 inside, y 150..152; 14 obsidian with the corners), lit with fire and then put out:
// `dug` takes one side block of the frame away (the bot carries it, as there), `blast` the portal
// blocks only. The bot stands 3 blocks off with a flint and steel and calls enterPortal().
// `unlit` is recording 61's: the frame built and never lit, and buildNetherPortal() called again with
// no obsidian left; it passes when the frame is lit. `gravel` is recording 82's: the same, with two
// gravel fallen onto the inside bottom (the frame stood 55 blocks down under a gravel roof).
//
//   npm run test:portal-relight -- --case gravel [--server-cmd server/cmd.txt]

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { SkillRegistry } from '../../src/skills/registry.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' }, case: { type: 'string', default: 'dug' } } });
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const which = values.case === 'blast' || values.case === 'unlit' || values.case === 'gravel' ? values.case : 'dug';
const unlit = which === 'unlit' || which === 'gravel';
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = 6900, Y = 150, Z = 6900;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Relit${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`forceload add ${X - 8} ${Z - 8} ${X + 8} ${Z + 8}`);
  cmd(`fill ${X - 6} ${Y - 2} ${Z - 6} ${X + 6} ${Y - 1} ${Z + 7} stone`);
  cmd(`fill ${X - 6} ${Y} ${Z - 6} ${X + 6} ${Y + 6} ${Z + 7} air`);
  // The frame: obsidian round a hole two wide (z 0..1) and three high, lit with fire.
  cmd(`fill ${X} ${Y - 1} ${Z - 1} ${X} ${Y + 3} ${Z + 2} obsidian`);
  cmd(`fill ${X} ${Y} ${Z} ${X} ${Y + 2} ${Z + 1} air`);
  if (!unlit) cmd(`setblock ${X} ${Y} ${Z} fire`);
  await sleep(1000);
  // Put out: a side block of the frame gone, or the portal blocks only.
  if (which === 'dug') cmd(`setblock ${X} ${Y + 1} ${Z + 2} air`);
  else cmd(`fill ${X} ${Y} ${Z} ${X} ${Y + 2} ${Z + 1} air`);
  if (which === 'gravel') cmd(`fill ${X} ${Y} ${Z} ${X} ${Y} ${Z + 1} gravel`);
  cmd(`kill @e[type=item,x=${X},y=${Y},z=${Z},distance=..20]`);
  cmd(`gamemode survival ${name}`);
  await sleep(1500);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${X + 3.5} ${Y} ${Z + 1.5} 90 0`);
  await Promise.race([moved, sleep(5000)]);
  await sleep(1500);
  cmd(`clear ${name}`);
  await sleep(300);
  const kit: Array<[string, number]> = [['flint_and_steel', 1], ['diamond_pickaxe', 1], ['netherrack', 32], ['cooked_mutton', 5]];
  if (which === 'dug') kit.push(['obsidian', 1]);
  for (const [item, n] of kit) cmd(`give ${name} ${item} ${n}`);
  await sleep(1500);
  const portalId = mcData.blocksByName.nether_portal!.id;
  const litBefore = bot.findBlocks({ matching: portalId, maxDistance: 16, count: 8 }).length;
  const obsidian = bot.findBlocks({ matching: mcData.blocksByName.obsidian!.id, maxDistance: 16, count: 20 }).length;
  const enter = new SkillRegistry().get(unlit ? 'buildNetherPortal' : 'enterPortal')!;
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 60_000, log: (m) => log.info(`  ${m}`) };
  const t0 = Date.now();
  let result: string;
  try {
    result = String(await enter.run(ctx));
  } catch (err) {
    result = `threw: ${(err as Error).message}`;
  }
  const dim = String(bot.game.dimension);
  const litAfter = bot.findBlocks({ matching: portalId, maxDistance: 16, count: 8 }).length;
  const ok = litBefore === 0 && obsidian === (which === 'dug' ? 13 : 14) && (unlit ? litAfter > 0 : /nether/.test(dim));
  log.info(`${ok ? 'PASS' : 'FAIL'} a portal gone out (${which}): ${result} | ${litBefore} portal blocks and ${obsidian} frame obsidian before, now in ${dim} with ${litAfter} portal blocks in sight, after ${((Date.now() - t0) / 1000).toFixed(1)}s`);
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
