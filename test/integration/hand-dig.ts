// Digging by hand through deepslate, with no pickaxe, against a real server, no LLM. Side run 12's
// bot, its pickaxes worn out on the way down to its portal at y -52, stood 3 blocks over the portal in
// cobbled deepslate (17.5 s a block by hand) for 37 minutes. Every walk to the portal's doorways had
// 6 to 12 s and gave up half way through a block (the next walk started on it again from nothing),
// and every climbUp started a block with 10 s of its minute left and ran past it ("Action timed out"),
// its report of how far it got lost.
//
//   npm run test:hand-dig -- [--server-cmd server/cmd.txt] [--case walk|climb]
//
// --case walk (the default): down 3 blocks of deepslate to a cell below, as the walks to the portal
// went: four walks of 12 s each (gotoGoal, which tries again with slow digs let in). Passes when the
// bot is down in the cell by the end of the fourth.
// --case climb: climbUp(-20) from the bottom of a shaft in solid deepslate, cobblestone to put under
// its feet, in an action of 60 s: at the 60 s the action is stopped (abort and haltBot, as the agent
// loop stops one). Passes when climbUp returned before that, saying to call again, and climbed.
//
// In the Overworld at x 3000, z -3000, in a block of deepslate from y -50 to -30: the bot stands at y
// -40 in a cell of air 2 high.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import pathfinderPkg from 'mineflayer-pathfinder';
import { createAgentBot } from '../../src/bot/createBot.js';
import { haltBot } from '../../src/bot/halt.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { gotoGoal } from '../../src/skills/helpers.js';
import { climbUp } from '../../src/skills/progression.js';
import type { SkillContext } from '../../src/skills/types.js';

const { goals } = pathfinderPkg;
const { values } = parseArgs({
  options: {
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    case: { type: 'string', default: 'walk' },
  },
});
const CASE = values.case === 'climb' ? 'climb' : 'walk';
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = 3000, Z = -3000, Y = -40;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Dig${Math.random().toString(16).slice(2, 7)}` });
  const { bot } = await createAgentBot(config);
  const name = bot.username;
  cmd('difficulty peaceful');
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`forceload add ${X - 16} ${Z - 16} ${X + 16} ${Z + 16}`);
  await sleep(4000);
  cmd(`fill ${X - 6} ${Y - 10} ${Z - 6} ${X + 6} ${Y + 10} ${Z + 6} deepslate`);
  cmd(`fill ${X} ${Y} ${Z} ${X} ${Y + 1} ${Z} air`);
  await sleep(1500);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${X + 0.5} ${Y} ${Z + 0.5}`);
  await Promise.race([moved, sleep(15_000)]);
  await bot.waitForChunksToLoad();
  await sleep(2000);
  cmd(`effect clear ${name}`);
  if (CASE === 'climb') cmd(`give ${name} cobblestone 64`);
  await sleep(1500);
  const f0 = bot.entity.position.clone();
  log.info(`case ${CASE}: at ${f0.x.toFixed(2)}, ${f0.y.toFixed(2)}, ${f0.z.toFixed(2)} on ${bot.blockAt(f0.floored().offset(0, -1, 0))?.name}; holding ${bot.heldItem?.name ?? 'nothing'}`);
  // Blocks broken: deepslate turned to air (diggingCompleted does not come for every one).
  let dug = 0;
  bot.on('blockUpdate', (was, now) => {
    if (was?.name !== 'deepslate' || now?.name !== 'air') return;
    dug++;
    log.info(`dug the deepslate at ${now.position} (${dug}) at y ${bot.entity.position.y.toFixed(2)}`);
  });
  let ok = false;
  let res = '';
  if (CASE === 'walk') {
    const ac = new AbortController();
    const ctx: SkillContext = { bot, mcData: bot.registry as never, signal: ac.signal, deadline: Date.now() + 120_000, log: (m) => log.info(`  ${m}`) };
    const goal = new goals.GoalBlock(X, Y - 3, Z);
    for (let i = 1; i <= 4 && !ok; i++) {
      const t = Date.now();
      try {
        await gotoGoal(ctx, goal, 12_000);
        res = `walk ${i} got there`;
      } catch (e) {
        res = `walk ${i}: ${(e as Error).message.slice(0, 160)}`;
      }
      const p = bot.entity.position;
      log.info(`${res} (${((Date.now() - t) / 1000).toFixed(1)} s; at ${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}; ${dug} dug)`);
      ok = Math.floor(p.y + 0.01) === Y - 3;
    }
    res = `${res}; ${dug} blocks dug, feet at y ${Math.floor(bot.entity.position.y + 0.01)}`;
  } else {
    const ac = new AbortController();
    const ctx: SkillContext = { bot, mcData: bot.registry as never, signal: ac.signal, deadline: Date.now() + 60_000, log: (m) => log.info(`  ${m}`) };
    let stopped = false;
    const stopper = setTimeout(() => {
      stopped = true;
      log.info('60 s: the action is stopped');
      ac.abort();
      haltBot(bot);
    }, 60_000);
    const t = Date.now();
    try {
      res = await climbUp(ctx, Y + 20);
    } catch (e) {
      res = `climbUp threw: ${(e as Error).message.slice(0, 160)}`;
    }
    clearTimeout(stopper);
    const up = Math.floor(bot.entity.position.y + 0.01) - Y;
    res = `${res} (${((Date.now() - t) / 1000).toFixed(1)} s, ${up} up, ${dug} dug${stopped ? ', stopped at 60 s' : ''})`;
    ok = !stopped && /call again/.test(res) && up >= 1;
  }
  log.info(`${ok ? 'PASS' : 'FAIL'} ${CASE}: ${res}`);
  cmd(`fill ${X - 6} ${Y - 10} ${Z - 6} ${X + 6} ${Y + 10} ${Z + 6} deepslate`);
  cmd(`forceload remove ${X - 16} ${Z - 16} ${X + 16} ${Z + 16}`);
  bot.quit();
  await sleep(500);
  process.exit(ok ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
