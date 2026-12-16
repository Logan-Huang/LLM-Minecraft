// Towering straight up, against a real server, no LLM. Recording 82's bot, walking back to its death
// spot, jumped on the spot for 8 s at a time without its block going in ("Stuck: placing for 8s ...
// and it does not take", the pathfinder starting over on "place error" 11 to 21 times a walk), and a
// pearls bench bot did the same 50 times on one walk to a warped forest. The pathfinder climbs a step it
// has to build by stepping aside and putting a block in the cell it left; a fuller search result that
// came in meanwhile dropped the step aside as done (pathFromPlayer), so the bot put the block into its
// own cell, the server turned it down, and the pathfinder planned the same again (see towerPlace.ts).
// The trace (--trace) logs each placement with where the bot stood, and each new path's first steps.
//
// On a stone floor 3 by 3 in the sky at x/z 8700, y 150, a walk to the cell 8 blocks straight up
// (only towering gets there), with 32 dirt. Each round clears the pillar first.
//
//   npm run test:tower-place -- [--server-cmd server/cmd.txt] [--rounds 3] [--height 8] [--trace]
//
// PASS if every round gets to the top within 25 s. Prints the time and the number of times the
// pathfinder started over on a failed placement.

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
  options: {
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    rounds: { type: 'string', default: '3' },
    height: { type: 'string', default: '8' },
    trace: { type: 'boolean', default: false },
  },
});
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = 8700, Y = 150, Z = 8700;
const H = Number(values.height);

async function arena(name: string) {
  cmd(`fill ${X - 3} ${Y - 2} ${Z - 3} ${X + 3} ${Y + H + 3} ${Z + 3} air`);
  cmd(`fill ${X - 1} ${Y - 1} ${Z - 1} ${X + 1} ${Y - 1} ${Z + 1} stone`);
  cmd(`kill @e[type=item,x=${X},y=${Y},z=${Z},distance=..30]`);
  cmd(`gamemode survival ${name}`);
  cmd(`effect clear ${name}`);
  cmd(`effect give ${name} minecraft:saturation 5 10 true`);
  cmd(`effect give ${name} minecraft:resistance 60 4 true`);
  cmd(`clear ${name}`);
  cmd(`give ${name} dirt 32`);
  await sleep(1500);
}

async function round(bot: Bot, n: number): Promise<string> {
  await arena(bot.username);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${bot.username} ${X + 0.5} ${Y} ${Z + 0.5} 0 0`);
  await Promise.race([moved, sleep(5000)]);
  await sleep(1500);
  let placeErrors = 0;
  const onReset = (reason: string) => {
    if (reason === 'place_error') placeErrors++;
  };
  bot.on('path_reset' as never, onReset as never);
  const t0 = Date.now();
  if (values.trace) traceT0 = t0;
  let reached = false;
  bot.pathfinder.setGoal(new goals.GoalBlock(X, Y + H, Z));
  while (Date.now() - t0 < 25_000) {
    await sleep(100);
    const p = bot.entity.position;
    if (bot.entity.onGround && Math.floor(p.x) === X && Math.floor(p.z) === Z && Math.abs(p.y - (Y + H)) < 0.1) {
      reached = true;
      break;
    }
  }
  const secs = (Date.now() - t0) / 1000;
  bot.pathfinder.setGoal(null);
  bot.removeListener('path_reset' as never, onReset as never);
  await sleep(500);
  const p = bot.entity.position;
  return `${reached ? 'PASS' : 'FAIL'} round ${n}: ${reached ? `up ${H} blocks in ${secs.toFixed(1)} s` : `at y ${p.y.toFixed(2)} (${(p.y - Y).toFixed(1)} up) after ${secs.toFixed(1)} s`}, ${placeErrors} place error(s)`;
}

let traceT0 = 0;
/** With --trace, a line per placement the pathfinder asks for: when, how high the feet were, and how it ended. */
function trace(bot: Bot) {
  const orig = bot.placeBlock.bind(bot);
  const fmt = () => {
    const p = bot.entity.position;
    return `t ${((Date.now() - traceT0) / 1000).toFixed(2)} at ${p.x.toFixed(2)} ${p.y.toFixed(3)} ${p.z.toFixed(2)} vy ${bot.entity.velocity.y.toFixed(3)} ground ${bot.entity.onGround} jump ${bot.getControlState('jump')} sneak ${bot.getControlState('sneak')} yaw ${bot.entity.yaw.toFixed(2)} pitch ${bot.entity.pitch.toFixed(2)}`;
  };
  bot.placeBlock = (async (ref: Parameters<Bot['placeBlock']>[0], face: Parameters<Bot['placeBlock']>[1]) => {
    const at = fmt();
    try {
      await orig(ref, face);
      log.info(`trace place on ${ref.position} face ${face}: ${at} -> ok, ${fmt()}`);
    } catch (e) {
      log.info(`trace place on ${ref.position} face ${face}: ${at} -> ${(e as Error).message.slice(0, 80)}, ${fmt()}`);
      throw e;
    }
  }) as Bot['placeBlock'];
  type Node = { x: number; y: number; z: number; toPlace: Array<{ x: number; y: number; z: number; dx: number; dy: number; dz: number; jump?: boolean }> };
  bot.on('path_update' as never, ((r: { status: string; path: Node[] }) => {
    const steps = r.path.slice(0, 4).map((n) => `${n.x},${n.y},${n.z}${n.toPlace.map((t) => ` +[${t.x},${t.y},${t.z} d${t.dx}${t.dy}${t.dz}${t.jump ? ' jump' : ''}]`).join('')}`);
    log.info(`trace path ${r.status}: ${fmt()} -> ${steps.join(' | ')}`);
  }) as never);
}

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Tower${Math.random().toString(16).slice(2, 7)}` });
  const { bot } = await createAgentBot(config);
  if (values.trace) trace(bot);
  cmd(`forceload add ${X - 8} ${Z - 8} ${X + 8} ${Z + 8}`);
  const results: string[] = [];
  for (let i = 1; i <= Number(values.rounds); i++) {
    if (bot.health <= 0) await once(bot as unknown as NodeJS.EventEmitter, 'spawn');
    const r = await round(bot, i);
    log.info(r);
    results.push(r);
  }
  const ok = results.every((r) => r.startsWith('PASS'));
  log.info(`${ok ? 'PASS' : 'FAIL'} tower-place: ${results.filter((r) => r.startsWith('PASS')).length} of ${results.length} rounds up`);
  cmd(`fill ${X - 3} ${Y - 2} ${Z - 3} ${X + 3} ${Y + H + 3} ${Z + 3} air`);
  cmd(`forceload remove ${X - 8} ${Z - 8} ${X + 8} ${Z + 8}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
