// goToSeen against a real server, no LLM: the bot sees sheep, is moved 100 blocks off, and walks back.
//
//   npm run test:sightings -- [--server-cmd server/cmd.txt]
//
// Builds a stone road in the sky (x 5500 to 5620, z 5500, y 200) with three sheep held still at its
// far end, puts the bot there for a few seconds, then at the near end, and calls goToSeen('wool').
// Sheep on the ground below are killed and forgotten, so the three on the road are the nearest.
// A cow shut in a stone box beside the road must not be remembered: nothing sees through rock.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { forgetSighting, nearestSighting, sightings } from '../../src/bot/sightings.js';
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
const X0 = 5500, X1 = 5620, Y = 200, Z = 5500;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Seen${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`forceload add ${X0 - 8} ${Z - 8} ${X1 + 8} ${Z + 8}`);
  cmd(`fill ${X0 - 2} ${Y} ${Z - 3} ${X1 + 2} ${Y} ${Z + 3} stone`);
  cmd(`fill ${X0 - 2} ${Y + 1} ${Z - 3} ${X1 + 2} ${Y + 4} ${Z + 3} air`);
  cmd(`kill @e[type=sheep,tag=seen_test]`);
  for (const dz of [-2, 0, 2]) cmd(`summon sheep ${X1 + 0.5} ${Y + 1} ${Z + dz + 0.5} {NoAI:1b,Color:0,Tags:["seen_test"]}`);
  cmd(`kill @e[type=cow,tag=seen_test]`);
  cmd(`fill ${X1 - 12} ${Y} ${Z + 6} ${X1 - 8} ${Y + 4} ${Z + 10} stone`);
  cmd(`fill ${X1 - 11} ${Y + 1} ${Z + 7} ${X1 - 9} ${Y + 3} ${Z + 9} air`);
  cmd(`summon cow ${X1 - 9.5} ${Y + 1} ${Z + 8.5} {NoAI:1b,Tags:["seen_test"]}`);
  cmd(`gamemode survival ${name}`);
  await sleep(1500);
  const tp = async (x: number) => {
    const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
    cmd(`tp ${name} ${x + 0.5} ${Y + 1} ${Z + 0.5}`);
    await Promise.race([moved, sleep(5000)]);
  };
  await tp(X1 - 10);
  // Fresh chunks can stall the server for seconds (a first run lagged 8.7 s): the sheep first.
  for (let i = 0; i < 40 && !Object.values(bot.entities).some((e) => e.name === 'sheep' && e.position.distanceTo(new Vec3(X1, Y + 1, Z)) < 4); i++) await sleep(500);
  await sleep(4500);
  const seen = nearestSighting(bot, ['sheep']);
  log.info(`seen: ${seen ? `${seen.count} sheep at ${seen.pos.floored()}` : 'none'}`);
  const boxed = nearestSighting(bot, ['cow'], 30);
  const cowThere = Object.values(bot.entities).some((e) => e.name === 'cow' && e.position.distanceTo(new Vec3(X1 - 9.5, Y + 1, Z + 8.5)) < 2);
  log.info(`cow in the stone box: ${cowThere ? 'sent by the server' : 'not sent'}, ${boxed ? `remembered at ${boxed.pos.floored()}` : 'not remembered'}`);
  await tp(X0);
  await sleep(3000);
  // Only these three: sheep on the ground below were nearer the road's start, and it went for those.
  // (Their chunks load with the bot, so they go now, and out of its memory too.)
  cmd(`kill @e[type=sheep,tag=!seen_test,x=${(X0 + X1) / 2},y=${Y},z=${Z},distance=..400]`);
  await sleep(1000);
  for (const s of sightings(bot)) if (s.kind === 'sheep' && Math.abs(s.pos.y - (Y + 1)) > 4) forgetSighting(bot, s);
  const goToSeen = new SkillRegistry().get('goToSeen')!;
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 90_000, log: (m) => log.info(`  ${m}`) };
  let result: string;
  try {
    result = String(await goToSeen.run(ctx, 'wool'));
  } catch (err) {
    result = `threw: ${(err as Error).message}`;
  }
  const d = Math.round(bot.entity.position.distanceTo(new Vec3(X1, Y + 1, Z)));
  const ok = Boolean(seen) && d <= 40 && /Back where/.test(result) && cowThere && !boxed;
  log.info(`${ok ? 'PASS' : 'FAIL'} goToSeen('wool'): ${result} | ${d} blocks from the sheep | boxed cow ${boxed ? 'remembered' : 'not remembered'}`);
  cmd(`kill @e[type=sheep,tag=seen_test]`);
  cmd(`kill @e[type=cow,tag=seen_test]`);
  cmd(`forceload remove ${X0 - 8} ${Z - 8} ${X1 + 8} ${Z + 8}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
