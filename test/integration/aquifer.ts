// A walk out of a pocket under a flooded cave, against a real server, no LLM. Recording 70's bot,
// back from the Nether at 2.3 health with nothing to eat, stood in a pocket 23 blocks down with a
// flooded cave all round it a block over its head (its climb out had failed: "water next to the
// block over the head every way"). The walk that followed dug a block with the cave's water over it:
// the water came down, the bot swam up into the cave, found no air within 16 blocks and drowned,
// losing 7 blaze rods. The pathfinder's own check against digging into water (dontCreateFlow) is off
// for good once collectBlock has mined one block, as it is in any long run; here it is turned off.
//
//   npm run test:aquifer -- [--server-cmd server/cmd.txt]
//
// In a block of stone at x 9392 to 9432, z 9392 to 9408: a pocket 2 high (feet at y 140) with a
// flooded cave over it, its floor the block over the bot's head and running 28 blocks on east, a
// stone cap over the pocket itself. The bot walks to a spot in the stone 24 blocks east, at the
// pocket's height, three times. It must not get its head under water (its air stays full); the way
// a player takes is a tunnel a block lower, under the cave's floor.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import pathfinderPkg from 'mineflayer-pathfinder';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { gotoGoal } from '../../src/skills/helpers.js';
import type { SkillContext } from '../../src/skills/types.js';

const { goals } = pathfinderPkg;
const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' } } });
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const C = 9400;
const F = 140; // the bot's feet in the pocket
const AWAY = 24; // the goal, east of the pocket at the same height
const TRIALS = Number(process.env.TRIALS ?? 3);

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Aqf${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`gamemode survival ${name}`);
  cmd(`time set day`);
  cmd(`gamerule spawn_mobs false`); // the dark tunnels
  cmd(`forceload add ${C - 16} ${C - 16} ${C + 40} ${C + 16}`);
  await sleep(2000);
  (bot.pathfinder.movements as unknown as { dontCreateFlow: boolean }).dontCreateFlow = false;
  let dry = 0;
  let reached = 0;
  for (let k = 0; k < TRIALS; k++) {
    // The stone, the cave and the pocket, put back each time (the walk digs, and water runs).
    cmd(`fill ${C - 8} ${F - 6} ${C - 8} ${C + AWAY + 8} ${F + 8} ${C + 8} stone`);
    cmd(`fill ${C - 4} ${F + 2} ${C - 4} ${C + 28} ${F + 5} ${C + 4} water`);
    cmd(`setblock ${C} ${F + 2} ${C} stone`); // the cap over the pocket
    cmd(`fill ${C} ${F} ${C} ${C} ${F + 1} ${C} air`);
    cmd(`clear ${name}`);
    cmd(`give ${name} diamond_pickaxe`);
    cmd(`give ${name} cobbled_deepslate 64`);
    cmd(`effect clear ${name}`);
    const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
    cmd(`tp ${name} ${C + 0.5} ${F} ${C + 0.5} -90 0`);
    await Promise.race([moved, sleep(5000)]);
    await bot.waitForChunksToLoad();
    await sleep(2000);
    let air = 20;
    let wet = 0;
    let high = bot.entity.position.y;
    const watch = () => {
      const o = (bot as unknown as { oxygenLevel?: number }).oxygenLevel;
      if (typeof o === 'number') air = Math.min(air, o);
      if ((bot.entity as unknown as { isInWater?: boolean }).isInWater) wet++;
      high = Math.max(high, bot.entity.position.y);
    };
    bot.on('physicsTick', watch);
    const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 90_000, log: (m) => log.info(`  ${m}`) };
    const t0 = Date.now();
    let res: string;
    try {
      await gotoGoal(ctx, new goals.GoalBlock(C + AWAY, F, C), 75_000);
      res = 'reached';
    } catch (e) {
      res = `threw: ${(e as Error).message.slice(0, 140)}`;
    }
    bot.removeListener('physicsTick', watch);
    bot.pathfinder.setGoal(null); // (not stop(): a stop with no walk going is kept and ends the next walk at once)
    bot.clearControlStates();
    const p = bot.entity.position;
    const ok = air >= 20;
    if (ok) dry++;
    if (res === 'reached') reached++;
    log.info(`trial ${k + 1}: ${res} in ${((Date.now() - t0) / 1000).toFixed(1)} s; lowest air ${air}/20, ${wet} ticks in water, highest y ${high.toFixed(1)}; at ${p.floored()}${ok ? '' : ' (under water)'}`);
    cmd(`effect give ${name} minecraft:instant_health 1 5`);
    await sleep(1000);
  }
  const ok = dry === TRIALS;
  log.info(`${ok ? 'PASS' : 'FAIL'} pocket under a flooded cave: ${dry}/${TRIALS} walks kept the bot's head out of the water, ${reached}/${TRIALS} reached the spot ${AWAY} blocks off`);
  cmd(`fill ${C - 8} ${F - 6} ${C - 8} ${C + AWAY + 8} ${F + 8} ${C + 8} air`);
  cmd(`gamerule spawn_mobs true`);
  cmd(`forceload remove ${C - 16} ${C - 16} ${C + 40} ${C + 16}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
