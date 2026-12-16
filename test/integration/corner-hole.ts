// A step round a solid corner with the cell round the corner open over a deep drop, against a real
// server, no LLM (recording 82): its bot, walking down a mountainside for sheep, stood on a ledge with
// a dirt bank's corner to the north-east and, north of it, an open cell 25 blocks deep. The planner
// took the diagonal step past the corner; pushed along the corner's face, the bot stood for a tick
// wholly over the open cell, its feet only touching the floors to either side, and fell to its death,
// crouched all the while (prismarine-physics takes a floor the feet only touch as one to stand on).
//
// Two cases, each from the same arena:
//   walk: a walk to the end of a strip past the corner. Passes if the bot never drops below its ledge.
//   keys: no walk; the bot holds sneak and forward toward the cell past the corner for 3 s, as the
//         pathfinder does on that step. Passes if it is still up on the ledge.
//
//   npm run test:corner-hole -- [--server-cmd server/cmd.txt] [--case walk|keys|both]
//
// At y 150 over x/z 8600: the ledge is x 8600, z 8601..8603 (floor at y 149); the corner is a dirt
// bank 2 high at x 8601, z 8601..8603; past it, x 8601 z 8597..8600 is the strip on the far side.
// x 8600 z 8600 is open down to bedrock at y 128.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import pf from 'mineflayer-pathfinder';
import type { Bot } from 'mineflayer';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';

const { goals } = pf;
const { values } = parseArgs({
  options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' }, case: { type: 'string', default: 'both' } },
});
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = 8600, Y = 150, Z = 8600;

async function arena(name: string) {
  cmd(`fill ${X - 4} ${Y - 22} ${Z - 6} ${X + 5} ${Y + 4} ${Z + 5} air`);
  cmd(`fill ${X - 4} ${Y - 22} ${Z - 6} ${X + 5} ${Y - 22} ${Z + 5} bedrock`);
  // The ledge, and the strip on the far side of the corner.
  cmd(`fill ${X} ${Y - 1} ${Z + 1} ${X} ${Y - 1} ${Z + 3} stone`);
  cmd(`fill ${X + 1} ${Y - 1} ${Z - 3} ${X + 1} ${Y - 1} ${Z + 3} stone`);
  // The dirt bank: its corner at x+1 z+1, beside the ledge, 2 high.
  cmd(`fill ${X + 1} ${Y} ${Z + 1} ${X + 1} ${Y + 1} ${Z + 3} dirt`);
  cmd(`kill @e[type=item,x=${X},y=${Y},z=${Z},distance=..30]`);
  cmd(`gamemode survival ${name}`);
  cmd(`effect clear ${name}`);
  cmd(`effect give ${name} minecraft:saturation 5 10 true`);
  cmd(`clear ${name}`);
  cmd(`give ${name} stone_pickaxe 1`);
  cmd(`give ${name} dirt 19`);
  await sleep(1500);
}

async function place(bot: Bot, x: number, z: number) {
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${bot.username} ${x} ${Y} ${z} 180 0`);
  await Promise.race([moved, sleep(5000)]);
  await sleep(1500);
}

/** The lowest the bot's feet got while `run` ran. */
async function lowest(bot: Bot, run: () => Promise<void>): Promise<number> {
  let low = bot.entity.position.y;
  const t = setInterval(() => (low = Math.min(low, bot.entity.position.y)), 50);
  try {
    await run();
  } finally {
    clearInterval(t);
  }
  return Math.min(low, bot.entity.position.y);
}

async function walkCase(bot: Bot): Promise<string> {
  await arena(bot.username);
  await place(bot, X + 0.5, Z + 2.5);
  const goal = new goals.GoalBlock(X + 1, Y, Z - 3);
  let reached = false;
  const low = await lowest(bot, async () => {
    bot.pathfinder.setGoal(goal);
    const t0 = Date.now();
    while (Date.now() - t0 < 25_000) {
      await sleep(100);
      const p = bot.entity.position;
      if (p.y < Y - 1.5) break;
      if (Math.floor(p.x) === X + 1 && Math.floor(p.z) === Z - 3 && Math.abs(p.y - Y) < 0.5) {
        reached = true;
        break;
      }
    }
    bot.pathfinder.setGoal(null);
    await sleep(1500);
  });
  const fell = low < Y - 0.5;
  const ok = !fell;
  return `${ok ? 'PASS' : 'FAIL'} walk: ${fell ? `fell to y ${low.toFixed(1)}` : reached ? 'reached the far end of the strip' : 'stayed up (did not reach the far end)'}, at ${fmt(bot)}, health ${bot.health.toFixed(1)}`;
}

async function keysCase(bot: Bot): Promise<string> {
  await arena(bot.username);
  await place(bot, X + 0.5, Z + 1.5);
  // North-east: toward the middle of the cell past the corner.
  await bot.look(-Math.PI / 4, 0, true);
  const low = await lowest(bot, async () => {
    bot.setControlState('sneak', true);
    bot.setControlState('forward', true);
    await sleep(3000);
    bot.clearControlStates();
    await sleep(1500);
  });
  const fell = low < Y - 0.5;
  return `${fell ? 'FAIL' : 'PASS'} keys: ${fell ? `fell to y ${low.toFixed(1)}` : 'still on the ledge'}, at ${fmt(bot)}, health ${bot.health.toFixed(1)}`;
}

const fmt = (bot: Bot) => {
  const p = bot.entity.position;
  return `(${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)})`;
};

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Corner${Math.random().toString(16).slice(2, 7)}` });
  const { bot } = await createAgentBot(config);
  cmd(`forceload add ${X - 8} ${Z - 8} ${X + 8} ${Z + 8}`);
  const results: string[] = [];
  const which = values.case;
  if (which === 'walk' || which === 'both') results.push(await walkCase(bot));
  if (which === 'keys' || which === 'both') {
    if (bot.health <= 0) await once(bot as unknown as NodeJS.EventEmitter, 'spawn');
    results.push(await keysCase(bot));
  }
  for (const r of results) log.info(r);
  const ok = results.every((r) => r.startsWith('PASS'));
  log.info(`${ok ? 'PASS' : 'FAIL'} corner-hole: ${results.map((r) => r.split(':')[0]).join(', ')}`);
  cmd(`fill ${X - 4} ${Y - 22} ${Z - 6} ${X + 5} ${Y + 4} ${Z + 5} air`);
  cmd(`forceload remove ${X - 8} ${Z - 8} ${X + 8} ${Z + 8}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
