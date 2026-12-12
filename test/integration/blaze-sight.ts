// A blaze out of sight behind a wall, against a real server, no LLM: attack('blaze') with a bow should
// step round the wall to where the blaze is in sight and shoot it, not stand facing the wall.
//
//   npm run test:blaze-sight -- [--server-cmd server/cmd.txt]
//
// Builds a stone platform in the sky at x/z 5700 (y 200), a wall 5 wide and 5 high 3 blocks east of
// the bot, and a blaze held still (NoAI) 10 blocks east, 2 over the platform, behind the wall.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { createAgentBot } from '../../src/bot/createBot.js';
import { countItem } from '../../src/bot/inventory.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { canSee } from '../../src/reflex/senses.js';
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
const X = 5700, Y = 200, Z = 5700;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Sight${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`forceload add ${X - 16} ${Z - 16} ${X + 16} ${Z + 16}`);
  cmd(`fill ${X - 10} ${Y} ${Z - 10} ${X + 15} ${Y} ${Z + 10} stone`);
  cmd(`fill ${X - 10} ${Y + 1} ${Z - 10} ${X + 15} ${Y + 8} ${Z + 10} air`);
  cmd(`fill ${X + 3} ${Y + 1} ${Z - 2} ${X + 3} ${Y + 5} ${Z + 2} stone`);
  cmd(`kill @e[type=blaze,x=${X},y=${Y},z=${Z},distance=..40]`);
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  await sleep(1500);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${X + 0.5} ${Y + 1} ${Z + 0.5}`);
  await Promise.race([moved, sleep(5000)]);
  for (const item of ['bow', 'arrow 32', 'iron_sword']) cmd(`give ${name} ${item}`);
  cmd(`summon blaze ${X + 10.5} ${Y + 3} ${Z + 0.5} {NoAI:1b}`);
  await sleep(2500);
  const blaze = Object.values(bot.entities).find((e) => e.name === 'blaze');
  const hidden = Boolean(blaze && !canSee(bot, blaze));
  log.info(`blaze ${blaze ? `at ${blaze.position.floored()}` : 'not seen'}; out of sight: ${hidden}; arrows ${countItem(bot, 'arrow')}`);
  const attack = new SkillRegistry().get('attack')!;
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 60_000, log: (m) => log.info(`  ${m}`) };
  let result: string;
  try {
    result = String(await attack.run(ctx, 'blaze', 30));
  } catch (err) {
    result = `threw: ${(err as Error).message}`;
  }
  const dead = !Object.values(bot.entities).some((e) => e.name === 'blaze');
  const ok = hidden && dead && /^Killed/.test(result);
  log.info(`${ok ? 'PASS' : 'FAIL'} blaze behind a wall: ${result} | at ${bot.entity.position.floored()}, arrows left ${countItem(bot, 'arrow')}`);
  cmd(`kill @e[type=blaze,x=${X},y=${Y},z=${Z},distance=..40]`);
  cmd(`forceload remove ${X - 16} ${Z - 16} ${X + 16} ${Z + 16}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
