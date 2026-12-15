// The pathfinder's full stop with the bot in the air over the edge of a step one block down, its own
// shaft 25 blocks deep just past the step, against a real server, no LLM (recording 78). Its bot,
// mining coal beside the shaft it had dug, came down into the hole of the coal it had just dug, and
// was in the air, its feet just past the hole's far edge, when the pathfinder's full stop put it over
// the middle of the shaft's cell (the full stop zeroes the bot's speed and puts it in the middle of its
// block): it fell 25 blocks and died with all it had.
//
//   npm run test:shaft-lip -- [--server-cmd server/cmd.txt] [--runs 3]
//
// The bot is put in the air 1.5 blocks over the step's floor, its middle 0.05 past the far edge, over
// the shaft, its feet still over the step; as it comes down, a walk is set going and at once stopped
// and dropped (pathfinder.stop, then setGoal(null): the full stop). It passes if the bot comes to rest
// on the step, not down the shaft.
//
// In a block of stone at x/z 8600: the floor's top at y 100 (feet at y 101) west of x 8601; the step
// at x 8601, its floor's top at y 99 (feet at y 100); the shaft at x 8602, open from y 104 down to
// y 75 (its floor's top at y 74). Fall damage is off: a fall down the shaft shows in the bot's height.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import pf from 'mineflayer-pathfinder';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';

const { goals } = pf;
const { values } = parseArgs({
  options: {
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    runs: { type: 'string', default: '3' },
  },
});
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const RUNS = Math.max(1, Number(values.runs) || 3);
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = 8600, Z = 8600, TOP = 100;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Lip${Math.random().toString(16).slice(2, 7)}` });
  const { bot } = await createAgentBot(config);
  const name = bot.username;
  cmd(`forceload add ${X - 16} ${Z - 16} ${X + 16} ${Z + 16}`);
  cmd(`gamemode survival ${name}`);
  cmd(`gamerule fall_damage false`);
  cmd(`gamerule spawn_mobs false`);
  cmd(`time set day`);
  cmd(`effect clear ${name}`);
  await sleep(1500);
  let passed = 0;
  for (let run = 1; run <= RUNS; run++) {
    cmd(`fill ${X - 8} ${TOP - 28} ${Z - 4} ${X + 6} ${TOP + 6} ${Z + 4} stone`);
    cmd(`fill ${X - 6} ${TOP + 1} ${Z} ${X} ${TOP + 3} ${Z} air`); // the tunnel, feet at y 101
    cmd(`fill ${X + 1} ${TOP} ${Z} ${X + 1} ${TOP + 3} ${Z} air`); // the step, feet at y 100
    cmd(`fill ${X + 2} ${TOP - 25} ${Z} ${X + 2} ${TOP + 4} ${Z} air`); // the shaft
    cmd(`kill @e[type=item,x=${X},y=${TOP},z=${Z},distance=..40]`);
    await sleep(1000);
    let lowest = Infinity;
    const watch = () => {
      lowest = Math.min(lowest, bot.entity.position.y);
    };
    const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
    // The middle 0.05 past the step's far edge (over the shaft), the feet 0.25 over the step, 1.5 up.
    cmd(`tp ${name} ${X + 2.05} ${TOP + 1.5} ${Z + 0.5} -90 0`);
    await Promise.race([moved, sleep(5000)]);
    const before = bot.entity.position.clone();
    // As it comes down, its feet still over the step: the full stop, as a skill's walk is stopped.
    const stopped = await new Promise<string>((resolve) => {
      const t = setTimeout(() => {
        bot.removeListener('physicsTick', tick);
        resolve('the bot never came down to the step in 3 s');
      }, 3000);
      const tick = () => {
        const e = bot.entity as unknown as { position: { x: number; y: number }; onGround: boolean; velocity: { y: number } };
        if (e.onGround || e.velocity.y >= 0 || e.position.y > TOP + 1.1 || e.position.y < TOP + 0.2) return;
        bot.removeListener('physicsTick', tick);
        clearTimeout(t);
        const x0 = e.position.x;
        const y0 = e.position.y;
        bot.pathfinder.setGoal(new goals.GoalBlock(X - 4, TOP + 1, Z));
        bot.pathfinder.stop();
        bot.pathfinder.setGoal(null);
        resolve(`stopped in the air at x ${(x0 - X).toFixed(2)}, y ${(y0 - TOP).toFixed(2)}; the stop put it at x ${(bot.entity.position.x - X).toFixed(2)}`);
      };
      bot.on('physicsTick', tick);
    });
    bot.on('physicsTick', watch);
    lowest = bot.entity.position.y;
    await sleep(3000);
    bot.removeListener('physicsTick', watch);
    const detail = `from x ${(before.x - X).toFixed(2)} y ${(before.y - TOP).toFixed(2)}; ${stopped}`;
    const down = lowest < TOP - 2;
    const ok = !down && bot.health > 0;
    if (ok) passed++;
    log.info(
      `run ${run}: ${ok ? 'PASS' : 'FAIL'} ${detail}; lowest y ${(lowest - TOP).toFixed(2)} (relative to the floor's top), at x ${(bot.entity.position.x - X).toFixed(2)}, y ${(bot.entity.position.y - TOP).toFixed(2)}${down ? ' (down the shaft)' : ''}`,
    );
  }
  log.info(`shaft-lip: ${passed} of ${RUNS} passed`);
  cmd(`gamerule fall_damage true`);
  cmd(`gamerule spawn_mobs true`);
  cmd(`forceload remove ${X - 16} ${Z - 16} ${X + 16} ${Z + 16}`);
  bot.quit();
  await sleep(500);
  process.exit(passed === RUNS ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
