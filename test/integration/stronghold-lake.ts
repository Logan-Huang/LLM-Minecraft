// A lake across the line findStronghold follows, against a real server (the stage-test world, seed
// 12345), no LLM: in a stronghold run the bot, following the second eye's line north-east, came to a
// lake at (627, 1897). Each call's leg was a walk turned down as "12 blocks under water" and a tunnel
// stopped at water, 0 to 2 blocks, call after call, the leave-water reflex putting it back on the
// near bank after each.
//
//   npm run test:stronghold-lake -- [--server-cmd server/cmd.txt]
//
// The bot is put on that bank at (627, 63, 1899) with the stage run's kit and given two calls of 90 s,
// as two turns, of one leg each along the same line (0.6, -0.8), 64 blocks, as findStronghold walks
// it (lineLeg). It passes when, at the end, it stands on dry ground 20 blocks or more on along the
// line from the bank.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { lineLeg } from '../../src/skills/endgame.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' } } });
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = 627, Y = 63, Z = 1899;
const DX = 0.6, DZ = -0.8;
const KIT: Array<[string, number]> = [
  ['diamond_pickaxe', 1], ['iron_sword', 1], ['shield', 1], ['iron_helmet', 1], ['iron_chestplate', 1], ['iron_leggings', 1], ['iron_boots', 1],
  ['cooked_beef', 32], ['cobblestone', 64], ['torch', 16], ['bow', 1], ['arrow', 64], ['water_bucket', 1],
];

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Lake${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`gamemode survival ${name}`);
  cmd('time set noon');
  cmd('weather clear');
  await sleep(1500);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${X + 0.5} ${Y} ${Z + 0.5} -37 0`);
  await Promise.race([moved, sleep(5000)]);
  await sleep(3000);
  cmd(`clear ${name}`);
  cmd(`kill @e[type=!player,x=${X},y=${Y},z=${Z},distance=..40]`);
  await sleep(300);
  for (const [item, n] of KIT) cmd(`give ${name} ${item} ${n}`);
  await sleep(1500);
  const start = bot.entity.position.clone();
  const along = () => (bot.entity.position.x - start.x) * DX + (bot.entity.position.z - start.z) * DZ;
  const water = bot.findBlocks({ matching: mcData.blocksByName.water!.id, maxDistance: 16, count: 400 }).length;
  const t0 = Date.now();
  const results: string[] = [];
  const state: { crossed?: boolean } = {};
  for (let turn = 1; turn <= 2; turn++) {
    const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 90_000, log: (m) => log.info(`  ${m}`) };
    const notes: string[] = [];
    try {
      const m = await lineLeg(ctx, DX, DZ, 64, turn === 1 ? state : {}, notes);
      results.push(`turn ${turn}: ${m.toFixed(1)} blocks${notes.length ? ` (${notes.join('; ')})` : ''}`);
    } catch (err) {
      results.push(`turn ${turn} threw: ${(err as Error).message}`);
    }
    log.info(`  ${results.at(-1)} | ${along().toFixed(1)} on from the bank at ${bot.entity.position.floored()}`);
    if (along() >= 20) break;
  }
  await sleep(2000);
  const wet = (bot.entity as unknown as { isInWater?: boolean }).isInWater === true;
  const ok = along() >= 20 && bot.entity.onGround && !wet;
  log.info(
    `${ok ? 'PASS' : 'FAIL'} lake on the stronghold line: ${results.join(' / ')} | ${along().toFixed(1)} blocks on from the bank, ` +
      `${wet ? 'in the water' : bot.entity.onGround ? 'on the ground' : 'off the ground'} at ${bot.entity.position.floored()}, ${water} water blocks within 16 of the bank, after ${((Date.now() - t0) / 1000).toFixed(1)}s`,
  );
  cmd(`clear ${name}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
