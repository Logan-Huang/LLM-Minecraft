// Rods where a crowd of blazes was left, against a real server, no LLM: killBlazes called with three
// rods lying 27 blocks off on a nether-brick floor, where blazes died, beside the spot of a crowd the
// bot left there lately (no going within 40 blocks of it for 5 minutes). Recording 71's bot shot 5
// blazes dead from walls by a spawner where it had left a crowd, one left 24 blocks off, and its next
// turn held back from where they died, 18 to 24 blocks off ("a crowd left there lately"); no rod of
// theirs was ever picked up.
//
//   npx tsx test/integration/crowd-gone.ts [--server-cmd server/cmd.txt] [--case gone|crowd] [--seconds 45]
//
// gone (the default): no blaze left about. Passes when the bot has the three rods when the call ends.
// crowd: three blazes held still (no AI) in a netherrack box off the floor's north side, 12 blocks
// from the spot left and out of the bot's sight: still a crowd there, so it passes when the bot has
// walked over for no rod and has lost no health.
//
// In the Nether at x -3300, z 3300: a floor of nether bricks at y 70, 39 long (east) and 7 wide, the
// bot at its west end with a bow, 64 arrows, 64 netherrack and a diamond pickaxe; the rods at x -3273.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { countItem } from '../../src/bot/inventory.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { killBlazes, noteBlazeDeath, noteCrowdLeft } from '../../src/skills/nether.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({
  options: {
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    case: { type: 'string', default: 'gone' },
    seconds: { type: 'string', default: '45' },
  },
});
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const nether = (c: string) => cmd(`execute in minecraft:the_nether run ${c}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = -3300, Z = 3300, F = 70;
const CROWD = values.case === 'crowd';
const SECONDS = Math.max(10, Number(values.seconds) || 45);

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Crowd${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  // Blazes stay only off peaceful; none are wanted in the gone case.
  cmd(CROWD ? 'difficulty easy' : 'difficulty peaceful');
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`effect give ${name} slow_falling 20 0 true`);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  nether(`tp ${name} ${X} ${F + 10} ${Z}`);
  await Promise.race([moved, sleep(15_000)]);
  await bot.waitForChunksToLoad();
  await sleep(3000);
  nether(`kill @e[type=!player,x=${X + 16},y=${F},z=${Z},distance=..60]`);
  const box = `${X - 6} ${F - 2} ${Z - 8} ${X + 36} ${F + 12} ${Z + 8}`;
  nether(`fill ${box} air`);
  nether(`fill ${X - 4} ${F - 2} ${Z - 3} ${X + 34} ${F - 1} ${Z + 3} netherrack`);
  nether(`fill ${X - 4} ${F} ${Z - 3} ${X + 34} ${F} ${Z + 3} nether_bricks`);
  await sleep(1000);
  nether(`tp ${name} ${X + 0.5} ${F + 1} ${Z + 0.5}`);
  await sleep(1500);
  cmd(`effect clear ${name}`);
  cmd(`give ${name} bow`);
  cmd(`give ${name} arrow 64`);
  cmd(`give ${name} netherrack 64`);
  cmd(`give ${name} diamond_pickaxe`);
  cmd(`give ${name} cooked_beef 16`);
  // The rods, where three blazes died.
  const rods = [new Vec3(X + 27, F + 1, Z), new Vec3(X + 27, F + 1, Z + 1), new Vec3(X + 28, F + 1, Z - 1)];
  for (const r of rods) nether(`summon item ${r.x + 0.5} ${r.y} ${r.z + 0.5} {Item:{id:"minecraft:blaze_rod",count:1},PickupDelay:0}`);
  if (CROWD) {
    // A box of netherrack 5 x 5 x 5 off the floor's north side, 24 blocks east of the bot: three
    // blazes inside, out of its sight, 12 blocks from the spot left and 10 from the walk along the floor.
    const bx = X + 24, by = F + 6, bz = Z - 9;
    nether(`fill ${bx - 2} ${by - 2} ${bz - 2} ${bx + 2} ${by + 2} ${bz + 2} netherrack hollow`);
    for (const dx of [-1, 0, 1]) nether(`summon blaze ${bx + dx + 0.5} ${by - 1} ${bz + 0.5} {NoAI:1b,PersistenceRequired:1b}`);
  }
  await sleep(2500);
  // The crowd left from beside the rods (as from walls by a spawner), and the three deaths, as
  // killBlazes keeps them.
  noteCrowdLeft(bot, new Vec3(X + 30, F + 1, Z));
  for (const r of rods) noteBlazeDeath(bot, r.offset(0.5, 1, 0.5));
  const blazes = Object.values(bot.entities).filter((e) => e.name === 'blaze').length;
  const items = Object.values(bot.entities).filter((e) => e.name === 'item').length;
  log.info(`at ${bot.entity.position.floored()}; ${items} item(s) and ${blazes} blaze(s) in view of the client; case ${CROWD ? 'crowd' : 'gone'}`);
  const hp0 = bot.health;
  let low = hp0;
  bot.on('health', () => {
    low = Math.min(low, bot.health);
  });
  const t0 = Date.now();
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + SECONDS * 1000, log: (m) => log.info(`  ${m}`) };
  let res = '';
  try {
    res = await killBlazes(ctx, 7);
  } catch (e) {
    res = `threw: ${(e as Error).message}`;
  }
  const got = countItem(bot, 'blaze_rod');
  const p = bot.entity.position;
  const ok = (CROWD ? got === 0 : got >= rods.length) && low >= hp0;
  log.info(
    `${ok ? 'PASS' : 'FAIL'} crowd-gone (${CROWD ? 'crowd' : 'gone'}): ${got} of ${rods.length} rods in ${((Date.now() - t0) / 1000).toFixed(1)} s, at ${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)}, lowest health ${low} of ${hp0}: ${res}`,
  );
  nether(`kill @e[type=!player,x=${X + 16},y=${F},z=${Z},distance=..60]`);
  nether(`fill ${box} air`);
  cmd('difficulty easy');
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
