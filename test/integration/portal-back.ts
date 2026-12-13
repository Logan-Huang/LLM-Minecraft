// Back through the portal the bot has just come out of, against a real server, no LLM (recording 55).
// Its bot, back in the Overworld through its portal for food, called for the Nether again standing
// where it came out, and waited 15 s three turns running ("waiting in the portal took longer than
// 15s"): a player who has come through a portal is not taken again until it has stepped out of it.
//
//   npx tsx test/integration/portal-back.ts [--server-cmd server/cmd.txt]
//
// A lit portal on a bedrock floor at y 150 over x/z 6200, open on both sides. The bot goes through
// it to the Nether (enterPortal), then, standing in the portal it came out of, back (enterPortal).

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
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
const X = 6200, Y = 150, Z = 6200;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Back${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`forceload add ${X - 8} ${Z - 8} ${X + 8} ${Z + 8}`);
  cmd(`fill ${X - 4} ${Y - 1} ${Z - 4} ${X + 4} ${Y - 1} ${Z + 5} bedrock`);
  cmd(`fill ${X - 4} ${Y} ${Z - 4} ${X + 4} ${Y + 5} ${Z + 5} air`);
  // The frame stands along z: obsidian round a hole two wide (z 0..1) and three high, lit.
  cmd(`fill ${X} ${Y - 1} ${Z - 1} ${X} ${Y + 3} ${Z + 2} obsidian`);
  cmd(`fill ${X} ${Y} ${Z} ${X} ${Y + 2} ${Z + 1} air`);
  cmd(`setblock ${X} ${Y} ${Z} fire`);
  cmd(`gamemode survival ${name}`);
  cmd(`effect give ${name} minecraft:fire_resistance 300 0 true`);
  await sleep(1500);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`execute in minecraft:overworld run tp ${name} ${X + 2.5} ${Y} ${Z + 0.5} 90 0`);
  await Promise.race([moved, sleep(5000)]);
  await sleep(2000);
  cmd(`clear ${name}`);
  await sleep(300);
  for (const [item, n] of [['diamond_pickaxe', 1], ['cobblestone', 32], ['cooked_mutton', 5]] as const) cmd(`give ${name} ${item} ${n}`);
  await sleep(1500);
  const portalId = mcData.blocksByName.nether_portal!.id;
  const lit = bot.findBlocks({ matching: portalId, maxDistance: 8, count: 8 }).length;
  const enter = new SkillRegistry().get('enterPortal')!;
  const go = async (label: string) => {
    const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 45_000, log: (m) => log.info(`  ${m}`) };
    const from = String(bot.game.dimension);
    const t0 = Date.now();
    let result: string;
    try {
      result = String(await enter.run(ctx));
    } catch (err) {
      result = `threw: ${(err as Error).message}`;
    }
    const to = String(bot.game.dimension);
    log.info(`  ${label}: ${from} → ${to} in ${((Date.now() - t0) / 1000).toFixed(1)}s: ${result}`);
    return to !== from;
  };
  const there = await go('through');
  const f = bot.entity.position.floored();
  const standingIn = bot.blockAt(f)?.type === portalId || bot.blockAt(f.offset(0, 1, 0))?.type === portalId;
  log.info(`  in the Nether at ${f}, standing in the portal: ${standingIn}`);
  const back = there ? await go('back') : false;
  const ok = lit >= 6 && there && standingIn && back && /overworld/.test(String(bot.game.dimension));
  log.info(`${ok ? 'PASS' : 'FAIL'} back through the portal it came out of: portal blocks seen ${lit}, through ${there}, standing in the arrival portal ${standingIn}, back ${back}`);
  cmd(`execute in minecraft:overworld run tp ${name} ${X + 2} ${Y + 1} ${Z}`);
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
