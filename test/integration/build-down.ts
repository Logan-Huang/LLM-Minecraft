// Building down through open air, against a real server, no LLM: buildDown (what findFortress's
// approach does when it stands on a ledge high over a fortress, a deep drop every way) takes a bot
// on a slab one block thick in the sky 20 blocks down to a floor, a block at a time.
//
//   npm run test:build-down -- [--server-cmd server/cmd.txt]
//
// A 3x3 stone slab at y 200 over x/z 6600, a stone floor 21 blocks below it, air between.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { buildDown } from '../../src/skills/nether.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' } } });
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = 6600, Y = 200, Z = 6600, FLOOR = Y - 21;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Down${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`forceload add ${X - 8} ${Z - 8} ${X + 8} ${Z + 8}`);
  cmd(`fill ${X - 4} ${FLOOR} ${Z - 4} ${X + 4} ${Y + 4} ${Z + 4} air`);
  cmd(`fill ${X - 4} ${FLOOR} ${Z - 4} ${X + 4} ${FLOOR} ${Z + 4} stone`);
  cmd(`fill ${X - 1} ${Y} ${Z - 1} ${X + 1} ${Y} ${Z + 1} stone`);
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`give ${name} diamond_pickaxe`);
  cmd(`give ${name} netherrack 32`);
  await sleep(1500);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${X + 0.5} ${Y + 1} ${Z + 0.5}`);
  await Promise.race([moved, sleep(5000)]);
  await sleep(1500);
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 90_000, log: (m) => log.info(`  ${m}`) };
  const f = bot.entity.position;
  log.info(`at ${f.x.toFixed(2)}, ${f.y.toFixed(2)}, ${f.z.toFixed(2)} on ${bot.blockAt(f.floored().offset(0, -1, 0))?.name}, ground ${bot.entity.onGround}`);
  const hp0 = bot.health;
  const t0 = Date.now();
  let down = 0;
  let err = '';
  try {
    down = await buildDown(ctx, FLOOR + 1, 75_000);
  } catch (e) {
    err = (e as Error).message;
  }
  await sleep(1000);
  const y = bot.entity.position.y;
  const ok = Math.abs(y - (FLOOR + 1)) < 0.6 && bot.health >= hp0 && !err;
  log.info(`${ok ? 'PASS' : 'FAIL'} build-down: ${down} blocks down in ${((Date.now() - t0) / 1000).toFixed(1)} s, feet at y ${y.toFixed(2)} (floor ${FLOOR}), health ${hp0} → ${bot.health}${err ? `, threw: ${err}` : ''}`);
  cmd(`fill ${X - 4} ${FLOOR} ${Z - 4} ${X + 4} ${Y + 4} ${Z + 4} air`);
  cmd(`forceload remove ${X - 8} ${Z - 8} ${X + 8} ${Z + 8}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
