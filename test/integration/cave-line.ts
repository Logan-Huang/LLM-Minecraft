// A flooded cave across the line findStronghold follows, under rock, against a real server, no LLM.
// A late-chain bot, 186 blocks from where its throws crossed, had walked down through caves to y 7
// to 19 along the line; at y 18 the walk took it into a flooded cave, and the swim for the far shore
// (see ashore) took it up under the rock roof, away from the one pocket of air. It drowned with its
// 10 eyes of ender and its gear.
//
//   npm run test:cave-line -- [--start tunnel|water] [--server-cmd server/cmd.txt]
//
// Over x/z 7800 (sea round about, kept out by a wall): stone from y 32 to 79, grass on top at y 80,
// open sky over that, 67 blocks long (east-west) and 17 wide. 40 blocks of rock over the bot, as
// over that bot: a walk's own climb out of the ground (gotoGoal) is for 32 blocks or less. In it a
// dry tunnel 2 high at y 40 runs east 7 blocks from the bot; its last 2 blocks have no floor, but
// the top of a flooded cave 15 long, 9 wide and 6 deep, roofed with rock at y 40 everywhere else.
// The bot has a pickaxe, food, torches and cobblestone. Two calls of 90 s, as two turns, of one leg
// each east along the line, 24 blocks (lineLeg, `surface` set, as findStronghold's legs but the one
// to where an eye went down; 64 there, shorter here to stay on the build). `--start water` puts the
// bot in the water under the tunnel's open end, as that bot was when its walk was turned down. It
// passes when, at the end, it is alive and up on the grass under the open sky, out of the water,
// having lost no health to the water (no hurt with the air bar empty).

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { lineLeg } from '../../src/skills/endgame.js';
import { readAir } from '../../src/bot/water.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({ options: { start: { type: 'string', default: 'tunnel' }, 'server-cmd': { type: 'string', default: 'server/cmd.txt' } } });
const inWater0 = values.start === 'water';
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = 7800, Y = 40, Z = 7800;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Cave${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  const x0 = X - 8, x1 = X + 62, z0 = Z - 10, z1 = Z + 10;
  cmd(`forceload add ${x0} ${z0} ${x1} ${z1}`);
  // Rock with a wall 4 over the grass round it (the sea's water stays out), in three fills (a fill
  // takes 32768 blocks at most).
  for (const [a, b] of [[-9, 8], [9, 26], [27, 44]]) cmd(`fill ${X - 7} ${Y + a} ${Z - 9} ${X + 61} ${Y + b} ${Z + 9} stone`);
  cmd(`fill ${X - 6} ${Y + 40} ${Z - 8} ${X + 60} ${Y + 40} ${Z + 8} grass_block`);
  cmd(`fill ${X - 6} ${Y + 41} ${Z - 8} ${X + 60} ${Y + 54} ${Z + 8} air`);
  // The flooded cave, its top at y 39, then the tunnel over it: open to the water only at its end.
  cmd(`fill ${X + 4} ${Y - 6} ${Z - 4} ${X + 18} ${Y - 1} ${Z + 4} water`);
  cmd(`fill ${X - 1} ${Y} ${Z} ${X + 5} ${Y + 1} ${Z} air`);
  cmd(`fill ${X - 1} ${Y - 1} ${Z} ${X + 3} ${Y - 1} ${Z} stone`);
  cmd(`kill @e[type=!player,x=${X + 27},y=${Y + 20},z=${Z},distance=..64]`);
  cmd(`gamemode survival ${name}`);
  cmd('time set noon');
  cmd('weather clear');
  await sleep(1500);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(inWater0 ? `tp ${name} ${X + 4.5} ${Y - 2} ${Z + 0.5} -90 0` : `tp ${name} ${X + 0.5} ${Y} ${Z + 0.5} -90 0`);
  await Promise.race([moved, sleep(5000)]);
  await sleep(2500);
  cmd(`clear ${name}`);
  await sleep(300);
  for (const [item, n] of [['diamond_pickaxe', 1], ['cooked_beef', 16], ['torch', 16], ['cobblestone', 64]] as const) cmd(`give ${name} ${item} ${n}`);
  await sleep(1500);
  const start = new Vec3(X + 0.5, Y, Z + 0.5);
  const along = () => bot.entity.position.x - start.x;
  // Hurt with the air bar empty: drowning.
  let drowned = 0;
  let lowAir = 20;
  let lastHp = bot.health;
  const onHealth = () => {
    if (bot.health < lastHp && readAir(bot) === 0) drowned += lastHp - bot.health;
    lastHp = bot.health;
  };
  bot.on('health', onHealth);
  const airWatch = setInterval(() => (lowAir = Math.min(lowAir, readAir(bot))), 100);
  let died = false;
  bot.on('death', () => {
    died = true;
  });
  const t0 = Date.now();
  const results: string[] = [];
  for (let turn = 1; turn <= 2; turn++) {
    const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 90_000, log: (m) => log.info(`  ${m}`) };
    const notes: string[] = [];
    try {
      const m = await lineLeg(ctx, 1, 0, 24, {}, notes, true);
      results.push(`turn ${turn}: ${m.toFixed(1)} blocks${notes.length ? ` (${notes.join('; ')})` : ''}`);
    } catch (err) {
      results.push(`turn ${turn} threw: ${(err as Error).message}`);
    }
    log.info(`  ${results.at(-1)} | ${along().toFixed(1)} east of the start at ${bot.entity.position.floored()} (air low ${lowAir}/20, drowning hurt ${drowned})`);
    if (died) break;
  }
  await sleep(2000);
  clearInterval(airWatch);
  const wet = (bot.entity as unknown as { isInWater?: boolean }).isInWater === true;
  const up = bot.entity.position.y >= Y + 40.9;
  const ok = !died && !wet && up && drowned === 0;
  log.info(
    `${ok ? 'PASS' : 'FAIL'} flooded cave across the line (from ${inWater0 ? 'the water' : 'the tunnel'}): ${results.join(' / ')} | ${died ? 'died' : 'alive'}, ` +
      `${wet ? 'in the water' : up ? 'up on the grass' : 'under the rock'} at ${bot.entity.position.floored()}, ${along().toFixed(1)} blocks east of the start, ` +
      `air at its lowest ${lowAir}/20, ${drowned} health lost to the water, health ${Math.round(bot.health)}, after ${((Date.now() - t0) / 1000).toFixed(1)}s`,
  );
  cmd(`clear ${name}`);
  cmd(`forceload remove ${x0} ${z0} ${x1} ${z1}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
