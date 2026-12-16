// A blaze rod on the floor 7 blocks under the end of the bot's own one-wide bridge, against a real
// server, no LLM: fetchDrops should get the bot down to it, off the bridge's side, and the rod into
// its bag. In a blaze bench arena the bot at the end of such a bridge never went down for the rods
// below it: with drops of up to 3 blocks (the default) its walk's search found no first move and ran
// out its 10 s, and with more allowed, the walk planned to dig out the block under its own feet,
// which the dig guard turns down, 497 times in 25 s.
//
//   npx tsx test/integration/bridge-drop.ts [--server-cmd server/cmd.txt]
//
// In the Nether at x -8800, z -9700: a room with a netherrack floor (its top at y 93) and walls and a
// ceiling of barrier (inside 47 by 23 and 14 high), and the bot's bridge, netherrack, one wide, 32
// long, coming out of the west wall at y 100, the bot at its east end (its feet at y 101, 7 blocks over
// the floor).
// A blaze rod lies on the floor 10 blocks east and 6 south of the bridge's end. Full health, a
// pickaxe, a sword, blocks and food; peaceful. Passes when one call of fetchDrops (40 s) brings the
// rod into the bag without a death; a fall of 7 costs 4 health.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { fetchDrops } from '../../src/skills/nether.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' } } });
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const nether = (c: string) => cmd(`execute in minecraft:the_nether run ${c}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = -8800, Z = -9700, F = 100;
// The rod: on the floor (top at F-7), 10 east and 6 south of the bridge's end at (X, F, Z).
const ROD = new Vec3(X + 10.5, F - 6, Z + 6.5);

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Drp${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd('difficulty peaceful');
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`effect give ${name} slow_falling 20 0 true`);
  nether(`forceload add ${X - 34} ${Z - 14} ${X + 18} ${Z + 14}`);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  nether(`tp ${name} ${X + 0.5} ${F + 10} ${Z + 0.5}`);
  await Promise.race([moved, sleep(15_000)]);
  await bot.waitForChunksToLoad();
  await sleep(3000);
  const box = `${X - 32} ${F - 8} ${Z - 12} ${X + 16} ${F + 8} ${Z + 12}`;
  // Walls and a ceiling of barrier, which can't be dug: no way down through rock beside the bridge (a
  // test bot towered up through a netherrack ceiling and dug down inside the wall), as over a
  // fortress's floor or the lava sea, where the rock is far off.
  nether(`fill ${box} barrier`);
  nether(`fill ${X - 31} ${F - 6} ${Z - 11} ${X + 15} ${F + 7} ${Z + 11} air`);
  nether(`fill ${X - 31} ${F - 7} ${Z - 11} ${X + 15} ${F - 7} ${Z + 11} netherrack`);
  nether(`fill ${X - 31} ${F} ${Z} ${X} ${F} ${Z} netherrack`);
  nether(`kill @e[type=!player,x=${X},y=${F},z=${Z},distance=..60]`);
  await sleep(1000);
  nether(`tp ${name} ${X + 0.5} ${F + 1} ${Z + 0.5} 90 0`);
  await sleep(1500);
  cmd(`effect clear ${name}`);
  for (const it of ['iron_sword', 'diamond_pickaxe', 'netherrack 64', 'cooked_beef 16']) cmd(`give ${name} ${it}`);
  cmd(`item replace entity ${name} armor.head with golden_helmet`);
  cmd(`effect give ${name} instant_health 1 10`);
  cmd(`effect give ${name} saturation 1 10`);
  await sleep(2500);
  nether(`summon item ${ROD.x} ${ROD.y} ${ROD.z} {Item:{id:"minecraft:blaze_rod",count:1}}`);
  await sleep(1500);
  const end = (code: number) => {
    nether(`fill ${box} air`);
    nether(`forceload remove ${X - 34} ${Z - 14} ${X + 18} ${Z + 14}`);
    cmd('difficulty easy');
    bot.quit();
    setTimeout(() => process.exit(code), 300);
  };
  const p0 = bot.entity.position;
  log.info(`bot at ${p0.floored()} on ${bot.blockAt(p0.offset(0, -0.5, 0))?.name}, health ${bot.health}; the rod ${ROD.floored()}, ${p0.distanceTo(ROD).toFixed(1)} blocks off`);
  if (Math.abs(p0.y - (F + 1)) > 0.2 || bot.blockAt(p0.offset(0, -0.5, 0))?.name !== 'netherrack') {
    log.info(`NO VERDICT bridge-drop: not on the bridge's end (at ${p0})`);
    end(2);
    return;
  }
  let died = false;
  bot.once('death', () => {
    died = true;
  });
  let lowest = bot.health;
  let last = '';
  let ticks = 0;
  const watch = setInterval(() => {
    lowest = Math.min(lowest, bot.health);
    // Where it goes, once a second when it has moved a block or more.
    const at = String(bot.entity.position.floored());
    if (++ticks % 10 === 0 && at !== last) {
      last = at;
      log.info(`  at ${at}, health ${bot.health.toFixed(1)}`);
    }
  }, 100);
  const ctx: SkillContext = {
    bot,
    mcData,
    signal: new AbortController().signal,
    deadline: Date.now() + 40_000,
    log: (...m: unknown[]) => log.info(`  ${m.map(String).join(' ')}`),
  };
  const t0 = Date.now();
  const got = await fetchDrops(ctx, ROD, ['blaze_rod']).catch((e: Error) => (log.info(`fetchDrops threw: ${e.message}`), 0));
  clearInterval(watch);
  const rods = bot.inventory.items().filter((i) => i.name === 'blaze_rod').reduce((n, i) => n + i.count, 0);
  const ok = rods >= 1 && !died;
  log.info(
    `${ok ? 'PASS' : 'FAIL'} bridge-drop: ${rods} rod(s) in the bag (fetchDrops counted ${got}) in ${((Date.now() - t0) / 1000).toFixed(1)} s${died ? ', died' : ''}; lowest health ${lowest.toFixed(1)}; at ${bot.entity.position.floored()}`,
  );
  end(ok ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
