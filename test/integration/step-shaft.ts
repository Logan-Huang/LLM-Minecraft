// A step down with a deep shaft just past it, against a real server, no LLM. Recording 62's bot,
// walking back down to its furnace, came down its own staircase to a step one block down with a
// 1-wide shaft it had dug earlier right past it, 27 blocks deep. It sprinted down the step: the
// pathfinder takes the step's point as reached while the bot is still in the air over it, and the
// bot went on over the step's floor and down the shaft before its feet came down.
//
//   npm run test:step-shaft -- [--server-cmd server/cmd.txt]
//
// In a block of stone at x 7770 to 7830, z 7770 to 7830: a tunnel east (feet at y 101), a step down
// one block at its end (feet at y 100), a shaft 28 blocks deep east of the step, and a tunnel on from
// the step at y 100, north or east across the shaft. The bot walks to the far end of that tunnel,
// from a run-up of 5 blocks or from the top of the step (with or without the step still to dig),
// three times each. Fall damage is off, so a fall down the shaft is seen in the bot's height, not as
// a death.

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import pathfinderPkg from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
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
const C = 7800;
const TOP = 100; // the step's floor is at TOP - 1 (feet at TOP); the upper tunnel's at TOP (feet at TOP + 1)
/** Where the bot starts (x on the upper tunnel's floor), whether the step is still to dig, and where it goes. */
type Trial = { label: string; x0: number; dig: boolean; on: 'north' | 'east' };
const TRIALS: Trial[] = [
  { label: 'a run-up of 5 blocks, then north', x0: C - 5, dig: false, on: 'north' },
  { label: 'the top of the step, then north', x0: C, dig: false, on: 'north' },
  { label: 'the top of the step still to dig, then north', x0: C, dig: true, on: 'north' },
  { label: 'a run-up of 5 blocks, then east over the shaft', x0: C - 5, dig: false, on: 'east' },
  { label: 'the top of the step still to dig, then east over the shaft', x0: C, dig: true, on: 'east' },
];

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Step${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`gamemode survival ${name}`);
  cmd(`time set day`);
  cmd(`gamerule fall_damage false`);
  cmd(`gamerule spawn_mobs false`); // the dark tunnels
  cmd(`forceload add ${C - 32} ${C - 32} ${C + 32} ${C + 32}`);
  await sleep(2000);
  let reached = 0;
  let fell = 0;
  let trials = 0;
  // PROBE_ONLY=1: the probe alone.
  for (const { label, x0, dig, on } of process.env.PROBE_ONLY ? [] : TRIALS) {
    for (let k = 0; k < 3; k++) {
      trials++;
      // The stone block and the ways through it, put back each time (the walk may dig).
      cmd(`fill ${C - 12} ${TOP - 32} ${C - 12} ${C + 12} ${TOP + 5} ${C + 12} stone`);
      cmd(`fill ${C - 8} ${TOP + 1} ${C} ${C} ${TOP + 3} ${C} air`); // the upper tunnel, east (3 high, as the bot's staircase)
      if (!dig) cmd(`fill ${C + 1} ${TOP} ${C} ${C + 1} ${TOP + 2} ${C} air`); // the step
      cmd(`fill ${C + 2} ${TOP - 28} ${C} ${C + 2} ${TOP + 4} ${C} air`); // the shaft past it
      if (on === 'north') cmd(`fill ${C + 1} ${TOP} ${C - 9} ${C + 1} ${TOP + 1} ${C - 1} air`); // the lower tunnel, north
      else cmd(`fill ${C + 3} ${TOP} ${C} ${C + 9} ${TOP + 2} ${C} air`); // the lower tunnel, on east past the shaft
      const goal = on === 'north' ? new Vec3(C + 1, TOP, C - 9) : new Vec3(C + 9, TOP, C);
      // A stone pickaxe and some dirt, as recording 62's bot had (it may dig the step and bridge the shaft).
      cmd(`clear ${name}`);
      cmd(`give ${name} stone_pickaxe`);
      cmd(`give ${name} dirt 16`);
      const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
      cmd(`tp ${name} ${x0 + 0.5} ${TOP + 1} ${C + 0.5} -90 0`);
      await Promise.race([moved, sleep(5000)]);
      await bot.waitForChunksToLoad();
      await sleep(1500);
      let lowest = bot.entity.position.y;
      const watch = () => {
        lowest = Math.min(lowest, bot.entity.position.y);
      };
      bot.on('physicsTick', watch);
      const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 60_000, log: (m) => log.info(`  ${m}`) };
      const t0 = Date.now();
      let res: string;
      try {
        await gotoGoal(ctx, new goals.GoalBlock(goal.x, goal.y, goal.z), 25_000);
        res = 'reached';
      } catch (e) {
        res = `threw: ${(e as Error).message.slice(0, 100)}`;
      }
      bot.removeListener('physicsTick', watch);
      const down = lowest < TOP - 2;
      if (down) fell++;
      else if (res === 'reached') reached++;
      log.info(`from ${label}: ${res} in ${((Date.now() - t0) / 1000).toFixed(1)} s; lowest y ${lowest.toFixed(1)}${down ? ' (down the shaft)' : ''}`);
    }
  }
  // The pathfinder's own tests from the top of the step, as at recording 62's fall: would it sprint,
  // sprint-jump, walk or walk-jump down to the step, and where does the bot come down when it lets go
  // of the keys at the point it counts as reached? (The bot jumped from the top of its step.)
  cmd(`fill ${C - 12} ${TOP - 32} ${C - 12} ${C + 12} ${TOP + 5} ${C + 12} stone`);
  cmd(`fill ${C - 8} ${TOP + 1} ${C} ${C} ${TOP + 3} ${C} air`);
  cmd(`fill ${C + 1} ${TOP} ${C} ${C + 1} ${TOP + 2} ${C} air`);
  cmd(`fill ${C + 2} ${TOP - 28} ${C} ${C + 2} ${TOP + 4} ${C} air`);
  type St = { pos: Vec3; vel: Vec3; onGround: boolean; isInWater: boolean; isInLava: boolean; control: Record<string, boolean> };
  type Ph = {
    getReached(p: Vec3[]): (s: St) => boolean;
    getController(n: Vec3, jump: boolean, sprint: boolean, after?: number): (s: St, t: number) => void;
    simulateUntil(g: (s: St) => boolean, c: (s: St, t: number) => void, ticks: number, state?: St): St;
    canStraightLine(p: Vec3[], sprint?: boolean): boolean;
    canSprintJump(p: Vec3[], after?: number): boolean;
    canWalkJump(p: Vec3[], after?: number): boolean;
  };
  const Physics = createRequire(import.meta.url)('mineflayer-pathfinder/lib/physics.js') as new (b: unknown) => Ph;
  const ph = new Physics(bot);
  const step = [new Vec3(C + 1.5, TOP, C + 0.5)];
  const reachedAt = ph.getReached(step);
  const letGo = (s: St) => {
    for (const k of Object.keys(s.control)) s.control[k] = false;
  };
  let wrong = 0;
  // Standing in the middle of the top of the step, and as recording 62's bot stood, 0.17 off it.
  for (const dz of [0.5, 0.67]) {
    const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
    cmd(`tp ${name} ${C + 0.5} ${TOP + 1} ${C + dz} -90 0`);
    await Promise.race([moved, sleep(5000)]);
    await sleep(1500);
    const moves: Array<[string, boolean, boolean, number, boolean]> = [
      ['sprint', false, true, 0, ph.canStraightLine(step, true)],
      ['walk', false, false, 0, ph.canStraightLine(step, false)],
    ];
    for (let after = 0; after < 7; after++) {
      moves.push([`sprint-jump after ${after} ticks`, true, true, after, ph.canSprintJump(step, after)]);
      moves.push([`walk-jump after ${after} ticks`, true, false, after, ph.canWalkJump(step, after)]);
    }
    for (const [move, jump, sprint, after, allowed] of moves) {
      const trace: string[] = [];
      const at = ph.simulateUntil(
        (st) => {
          trace.push(`${(st.pos.x - C).toFixed(2)},${st.pos.y.toFixed(2)}${st.onGround ? 'g' : ''}`);
          return reachedAt(st);
        },
        ph.getController(step[0]!, jump, sprint, after),
        40,
      );
      if (process.env.PROBE_TRACE) log.info(`  ${move}: ${trace.join(' ')}`);
      const got = reachedAt(at);
      // Let go there, and follow the bot for 2 s or until it stops (its feet can touch the step's far
      // edge for a tick and go on over it).
      let low = at.pos.y;
      let still = 0;
      const end = got
        ? ph.simulateUntil(
            (st) => {
              low = Math.min(low, st.pos.y);
              still = st.onGround && Math.hypot(st.vel.x, st.vel.z) < 0.01 ? still + 1 : 0;
              return st.isInWater || still >= 2;
            },
            letGo,
            40,
            at,
          )
        : at;
      const deep = low < TOP - 2;
      if (allowed && deep) wrong++;
      log.info(`probe z+${dz} ${move}: ${allowed ? 'taken' : 'not taken'}; ${got ? 'let go at the step' : 'step not reached'}, ends at x ${(end.pos.x - C).toFixed(2)}, y ${end.pos.y.toFixed(1)}${deep ? ' (in the shaft)' : ''}`);
    }
  }
  const ok = fell === 0 && reached === trials && wrong === 0;
  log.info(`${ok ? 'PASS' : 'FAIL'} step by a shaft: ${reached}/${trials} reached, ${fell} down the shaft, ${wrong} move(s) down the step taken that come down in the shaft`);
  cmd(`gamerule fall_damage true`);
  cmd(`gamerule spawn_mobs true`);
  cmd(`forceload remove ${C - 32} ${C - 32} ${C + 32} ${C + 32}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
