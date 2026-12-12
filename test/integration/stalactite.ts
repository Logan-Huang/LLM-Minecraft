// Digging down over a cave with a stalactite under the shaft, against a real server, no LLM. In
// recording 42 the stalactite read as solid ground, the stairs broke into a cave 24 blocks deep, and
// the stalactite fell after the bot and killed it. digDown must not break into the cave (it may go
// round it).
//
//   npm run test:stalactite -- [--server-cmd server/cmd.txt]
//
// Stone from y 160 to 199 over x/z 6700 ±6, a cave from y 170 to 191 over ±3, a stalactite hanging at
// (6700, 191, 6700) from the stone above. The bot starts on top, at y 200.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { digDown } from '../../src/skills/progression.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' } } });
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = 6700, Z = 6700, TOP = 199, ROOF = 191, FLOOR = 170;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Drip${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`forceload add ${X - 16} ${Z - 16} ${X + 16} ${Z + 16}`);
  cmd(`fill ${X - 6} ${TOP + 1} ${Z - 6} ${X + 6} ${TOP + 6} ${Z + 6} air`);
  cmd(`fill ${X - 6} 160 ${Z - 6} ${X + 6} ${TOP} ${Z + 6} stone`);
  cmd(`fill ${X - 3} ${FLOOR} ${Z - 3} ${X + 3} ${ROOF} ${Z + 3} air`);
  cmd(`setblock ${X} ${ROOF} ${Z} pointed_dripstone[vertical_direction=down,thickness=tip]`);
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`give ${name} diamond_pickaxe`);
  cmd(`give ${name} cobblestone 32`);
  cmd(`give ${name} torch 8`);
  await sleep(1500);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${X + 0.5} ${TOP + 1} ${Z + 0.5}`);
  await Promise.race([moved, sleep(5000)]);
  await sleep(2000);
  const drip = bot.blockAt(new Vec3(X, ROOF, Z))?.name;
  log.info(`at ${bot.entity.position.toString()}, ${drip} at y ${ROOF}`);
  // Into the cave (its air, below the roof) at any moment: the shaft broke through.
  let inCave = '';
  bot.on('physicsTick', () => {
    const p = bot.entity.position;
    if (!inCave && Math.abs(p.x - (X + 0.5)) < 4 && Math.abs(p.z - (Z + 0.5)) < 4 && p.y < ROOF && p.y >= FLOOR) inCave = p.toString();
  });
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 90_000, log: (m) => log.info(`  ${m}`) };
  const hp0 = bot.health;
  let result = '';
  try {
    result = await digDown(ctx, FLOOR + 1);
  } catch (e) {
    result = `threw: ${(e as Error).message}`;
  }
  await sleep(1500);
  const after = bot.blockAt(new Vec3(X, ROOF, Z))?.name;
  const ok = drip === 'pointed_dripstone' && !inCave && bot.health >= hp0 && after === 'pointed_dripstone';
  log.info(`${ok ? 'PASS' : 'FAIL'} stalactite: ${inCave ? `in the cave at ${inCave}` : 'never in the cave'}, ends at ${bot.entity.position.toString()}, health ${hp0} → ${bot.health}, stalactite ${after}; digDown: ${result.slice(0, 300)}`);
  cmd(`fill ${X - 6} 160 ${Z - 6} ${X + 6} ${TOP + 6} ${Z + 6} air`);
  cmd(`forceload remove ${X - 16} ${Z - 16} ${X + 16} ${Z + 16}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
