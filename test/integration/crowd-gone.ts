// Rods where a crowd of blazes was left, against a real server, no LLM: killBlazes called with three
// rods lying 27 blocks off on a nether-brick floor, where blazes died, beside the spot of a crowd the
// bot left there lately (no going within 40 blocks of it for 5 minutes). Recording 71's bot shot 5
// blazes dead from walls by a spawner where it had left a crowd, one left 24 blocks off, and its next
// turn held back from where they died, 18 to 24 blocks off ("a crowd left there lately"); no rod of
// theirs was ever picked up.
//
//   npx tsx test/integration/crowd-gone.ts [--server-cmd server/cmd.txt] [--case gone|crowd|cut] [--seconds 45]
//
// gone (the default): no blaze left about. Passes when the bot has the three rods when the call ends.
// crowd: three blazes held still (no AI) in a netherrack box off the floor's north side, 12 blocks
// from the spot left and out of the bot's sight: still a crowd there, so it passes when the bot has
// walked over for no rod and has lost no health.
// cut: side run 19's walk cut short. One rod lying 32 blocks east where a blaze died, no crowd left
// there; once the bot has set out along the floor, a blaze without AI is put 4 blocks over the floor's
// north side, 9 blocks east of the bot's start, in its sight: the walk stops for it and the bot shoots
// it. Passes when the bot then goes on and has the rod lying 32 blocks off when the call ends (the
// code before took the spot off its list as it set out, and never went back to it). The floor is of
// nether bricks only for its first 19 blocks and of netherrack on to the rod, so that the fortress
// search, walking to bricks in sight, does not pass over the rod by chance; and while the call runs,
// ghasts, magma cubes, wither skeletons and other blazes within 150 blocks are killed each second
// (a ghast on one server's lava sea burned a bot to death in the first try).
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
const CUT = values.case === 'cut';
const SECONDS = Math.max(10, Number(values.seconds) || 45);

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Crowd${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  // Blazes stay only off peaceful; none are wanted in the gone case.
  cmd(CROWD || CUT ? 'difficulty easy' : 'difficulty peaceful');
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
  if (CUT) nether(`fill ${X + 15} ${F} ${Z - 3} ${X + 34} ${F} ${Z + 3} netherrack`);
  // Wild ghasts and the rest kept off the arena (see the head of the file), from here to the end.
  const clearing = CUT
    ? setInterval(() => {
        for (const type of ['ghast', 'magma_cube', 'wither_skeleton', 'skeleton', 'blaze']) {
          nether(`kill @e[type=${type},x=${X + 16},y=${F},z=${Z},distance=..150${type === 'blaze' ? ',tag=!cut' : ''}]`);
        }
      }, 1000)
    : undefined;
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
  const rods = CUT ? [new Vec3(X + 32, F + 1, Z)] : [new Vec3(X + 27, F + 1, Z), new Vec3(X + 27, F + 1, Z + 1), new Vec3(X + 28, F + 1, Z - 1)];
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
  if (!CUT) noteCrowdLeft(bot, new Vec3(X + 30, F + 1, Z));
  for (const r of rods) noteBlazeDeath(bot, r.offset(0.5, 1, 0.5));
  // The blaze that cuts the walk short, once the bot has set out (3 blocks along the floor).
  let cutAt = '';
  if (CUT) {
    void (async () => {
      const t = Date.now();
      while (Date.now() - t < 15_000 && bot.entity.position.x < X + 3.5) await sleep(100);
      nether(`summon blaze ${X + 9.5} ${F + 4} ${Z - 4.5} {NoAI:1b,PersistenceRequired:1b,Tags:["cut"]}`);
      cutAt = `${(bot.entity.position.x - X).toFixed(1)} blocks along, ${((Date.now() - t) / 1000).toFixed(1)} s in`;
    })();
  }
  const blazes = Object.values(bot.entities).filter((e) => e.name === 'blaze').length;
  const items = Object.values(bot.entities).filter((e) => e.name === 'item').length;
  log.info(`at ${bot.entity.position.floored()}; ${items} item(s) and ${blazes} blaze(s) in view of the client; case ${values.case}`);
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
  if (clearing) clearInterval(clearing);
  const got = countItem(bot, 'blaze_rod');
  const p = bot.entity.position;
  // The far rod gone from the floor (picked up: no lava or fire there) as well as one rod at least.
  const farLeft = Object.values(bot.entities).some((e) => e.name === 'item' && e.position.distanceTo(rods[0]!) < 3);
  const ok = CUT ? got >= 1 && !farLeft && low >= hp0 : (CROWD ? got === 0 : got >= rods.length) && low >= hp0;
  log.info(
    `${ok ? 'PASS' : 'FAIL'} crowd-gone (${values.case}): ${CUT ? `blaze put there ${cutAt || 'never'}; the far rod ${farLeft ? 'still lying' : 'gone from the floor'}; ` : ''}${got} of ${rods.length} rods in ${((Date.now() - t0) / 1000).toFixed(1)} s, at ${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)}, lowest health ${low} of ${hp0}: ${res}`,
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
