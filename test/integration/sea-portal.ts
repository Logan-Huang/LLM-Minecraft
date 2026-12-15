// Back to a place deep under the sea, against a real server, no LLM (recording 72): the bot's portal
// was over 100 blocks under the sea floor, it had come up from it into the sea, and back from a food trip
// every leg of travelTo toward the portal was a walk turned down ("11 to 24 blocks under water with
// no air on the way") and a tunnel stopped at water. It drifted out into the sea a block or two a
// leg and stayed there, 0 blocks a call, coming up for air. A player swims over to the shore nearest
// the place, digs down there and goes across under the sea floor.
//
//   npm run test:sea-portal -- [--server-cmd server/cmd.txt] [--calls 6]
//
// In the sky over x/z 8400: a slab of stone 70 deep (y 100..169), a sea 60 blocks across it (x
// 8400..8459) and 10 deep (y 160..169), land on both sides with grass at y 170 (a step over the
// water), and walls of bedrock all round, so there is no way round. The place is a pocket in the
// stone at (8444, 110, 8412): 60 under the sea's surface, 16 blocks in from the east shore. The bot
// stands on the west shore, 48 blocks across from it, with an iron pickaxe, 32 cobblestone and food,
// by day with nothing hostile about. Up to --calls calls of travelTo, 55 s each, as the agent calls
// again. Passes if it gets within 4 blocks of the place, alive.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { travelTo } from '../../src/skills/endgame.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({
  options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' }, calls: { type: 'string', default: '6' } },
});
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// The sea: x X..X+59, z Z..Z+23, water y 160..169; land x X-16..X-1 and X+60..X+75, grass at y 170.
const X = 8400, Z = 8400, BOTTOM = 100, SEA = 160, TOP = 170;
const x0 = X - 16, x1 = X + 75, z0 = Z, z1 = Z + 23;
const GOAL = new Vec3(X + 44, 110, Z + 12);

async function main() {
  const calls = Number(values.calls) || 6;
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Sea${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  let deaths = 0;
  bot.on('death', () => {
    deaths++;
  });
  cmd(`forceload add ${x0 - 1} ${z0 - 1} ${x1 + 1} ${z1 + 1}`);
  // Stone in bands of 14 layers (under the 32768 blocks a fill may change), then the sea, the grass
  // and the air over it all, and the bedrock walls.
  for (let y = BOTTOM; y < TOP; y += 14) cmd(`fill ${x0} ${y} ${z0} ${x1} ${Math.min(TOP - 1, y + 13)} ${z1} stone`);
  cmd(`fill ${X} ${SEA} ${z0} ${X + 59} ${TOP - 1} ${z1} water`);
  cmd(`fill ${x0} ${TOP} ${z0} ${X - 1} ${TOP} ${z1} grass_block`);
  cmd(`fill ${X + 60} ${TOP} ${z0} ${x1} ${TOP} ${z1} grass_block`);
  cmd(`fill ${X} ${TOP} ${z0} ${X + 59} ${TOP} ${z1} air`);
  cmd(`fill ${x0} ${TOP + 1} ${z0} ${x1} ${TOP + 10} ${z1} air`);
  for (let y = BOTTOM; y <= TOP + 4; y += 14) {
    const y2 = Math.min(TOP + 4, y + 13);
    cmd(`fill ${x0 - 1} ${y} ${z0 - 1} ${x1 + 1} ${y2} ${z0 - 1} bedrock`);
    cmd(`fill ${x0 - 1} ${y} ${z1 + 1} ${x1 + 1} ${y2} ${z1 + 1} bedrock`);
    cmd(`fill ${x0 - 1} ${y} ${z0} ${x0 - 1} ${y2} ${z1} bedrock`);
    cmd(`fill ${x1 + 1} ${y} ${z0} ${x1 + 1} ${y2} ${z1} bedrock`);
  }
  cmd(`fill ${GOAL.x} ${GOAL.y} ${GOAL.z} ${GOAL.x} ${GOAL.y + 1} ${GOAL.z} air`);
  cmd('time set 1000');
  cmd(`kill @e[type=!player,x=${x0},y=${BOTTOM},z=${z0},dx=${x1 - x0},dy=${TOP + 20 - BOTTOM},dz=${z1 - z0}]`);
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`give ${name} iron_pickaxe 1`);
  cmd(`give ${name} cobblestone 32`);
  cmd(`give ${name} cooked_beef 16`);
  cmd(`effect clear ${name}`);
  await sleep(1500);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${X - 3.5} ${TOP + 1} ${Z + 12.5} -90 0`);
  await Promise.race([moved, sleep(5000)]);
  await bot.waitForChunksToLoad();
  await sleep(2000);
  const t0 = Date.now();
  let result = '';
  let lowest = 20;
  const onHealth = () => {
    lowest = Math.min(lowest, bot.health);
  };
  bot.on('health', onHealth);
  for (let call = 0; call < calls; call++) {
    const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 55_000, log: (...a: unknown[]) => log.info(`  ${a.map(String).join(' ')}`) };
    const r = await travelTo(ctx, GOAL.x, GOAL.y, GOAL.z).catch((err: Error) => `threw: ${err.message}`);
    result = `${call + 1} call(s): ${r}`;
    log.info(`  call ${call + 1}: ${r} (at ${bot.entity.position.floored()})`);
    if (/Arrived/.test(r) || deaths) break;
  }
  bot.removeListener('health', onHealth);
  const p = bot.entity.position;
  const there = p.distanceTo(GOAL.offset(0.5, 0, 0.5));
  const ok = there <= 4 && deaths === 0;
  log.info(`${ok ? 'PASS' : 'FAIL'} sea-portal: ${result} | at ${p.floored()}, ${there.toFixed(1)} blocks from the place, ${Math.round((Date.now() - t0) / 1000)} s, lowest health ${lowest.toFixed(1)}${deaths ? `, ${deaths} death(s)` : ''}`);
  for (let y = BOTTOM; y <= TOP + 10; y += 12) cmd(`fill ${x0 - 1} ${y} ${z0 - 1} ${x1 + 1} ${Math.min(TOP + 10, y + 11)} ${z1 + 1} air`);
  cmd(`forceload remove ${x0 - 1} ${z0 - 1} ${x1 + 1} ${z1 + 1}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
