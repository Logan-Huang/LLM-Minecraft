// Snowballs from snow layers against a real server, no LLM: mineBlock('snow', 8) with a stone shovel.
//
//   npm run test:snow -- [--server-cmd server/cmd.txt] [--runs 2]
//
// A snow layer has no collision shape, so no ray stops on it: the look-at goal the walks used never
// ended, and side run 2's bot, in snow country with no chickens about, dug no snow in 12 turns.
// Builds a grass floor in the sky at x/z 7500 (y 200) with one snow layer on every cell 4 or more
// blocks from the middle, and a leaf crown 3 up beside the bot with snow on it, nearer than any of
// the snow on the ground. The bot stands in the middle with a stone shovel. Each run calls
// mineBlock(ctx, 'snow', 8) for up to 60 s. Passes with 8 layers dug, 7 or more snowballs picked up
// and the snow on the leaves left be.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { createAgentBot } from '../../src/bot/createBot.js';
import { countItem } from '../../src/bot/inventory.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { mineBlock } from '../../src/skills/base.js';
import type { SkillContext } from '../../src/skills/types.js';
import { Vec3 } from 'vec3';

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' }, runs: { type: 'string', default: '2' } } });
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = 7500, Y = 200, Z = 7500, R = 7;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Snow${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`forceload add ${X - R - 2} ${Z - R - 2} ${X + R + 2} ${Z + R + 2}`);
  cmd(`gamemode survival ${name}`);
  let failed = 0;
  const runs = Math.max(1, Number(values.runs) || 1);
  const leafSnow = [-1, 0, 1].map((dz) => new Vec3(X + 2, Y + 4, Z + dz));
  for (let run = 1; run <= runs; run++) {
    cmd(`fill ${X - R} ${Y} ${Z - R} ${X + R} ${Y} ${Z + R} grass_block`);
    cmd(`fill ${X - R} ${Y + 1} ${Z - R} ${X + R} ${Y + 6} ${Z + R} air`);
    cmd(`fill ${X - R} ${Y + 1} ${Z - R} ${X + R} ${Y + 1} ${Z + R} snow[layers=1]`);
    cmd(`fill ${X - 3} ${Y + 1} ${Z - 3} ${X + 3} ${Y + 1} ${Z + 3} air`);
    cmd(`fill ${X + 2} ${Y + 3} ${Z - 1} ${X + 2} ${Y + 3} ${Z + 1} oak_leaves[persistent=true]`);
    cmd(`fill ${X + 2} ${Y + 4} ${Z - 1} ${X + 2} ${Y + 4} ${Z + 1} snow[layers=1]`);
    cmd(`kill @e[type=item,x=${X},y=${Y},z=${Z},distance=..14]`);
    const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
    cmd(`tp ${name} ${X + 0.5} ${Y + 1} ${Z + 0.5}`);
    await Promise.race([moved, sleep(5000)]);
    cmd(`clear ${name}`);
    await sleep(500);
    cmd(`give ${name} stone_shovel`);
    await sleep(1500);
    const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 60_000, log: () => {} };
    const t0 = Date.now();
    let result: string;
    try {
      result = await mineBlock(ctx, 'snow', 8);
    } catch (err) {
      result = `threw: ${(err as Error).message}`;
    }
    const secs = (Date.now() - t0) / 1000;
    await sleep(500);
    const balls = countItem(bot, 'snowball');
    const leavesLeft = leafSnow.filter((p) => bot.blockAt(p)?.name === 'snow').length;
    let dug = 0;
    for (let x = X - R; x <= X + R; x++) for (let z = Z - R; z <= Z + R; z++) if (Math.max(Math.abs(x - X), Math.abs(z - Z)) >= 4 && bot.blockAt(new Vec3(x, Y + 1, z))?.name !== 'snow') dug++;
    const ok = dug >= 8 && balls >= 7 && leavesLeft === 3;
    if (!ok) failed++;
    log.info(`${ok ? 'PASS' : 'FAIL'} run ${run}: ${result} | ${dug} layers dug on the ground, ${balls} snowballs, snow on the leaves ${leavesLeft}/3 left, ${secs.toFixed(1)} s`);
  }
  cmd(`clear ${name}`);
  cmd(`fill ${X - R} ${Y} ${Z - R} ${X + R} ${Y + 6} ${Z + R} air`);
  cmd(`kill @e[type=item,x=${X},y=${Y},z=${Z},distance=..14]`);
  cmd(`forceload remove ${X - R - 2} ${Z - R - 2} ${X + R + 2} ${Z + R + 2}`);
  bot.quit();
  log.info(failed ? `${failed} of ${runs} snow runs failed` : `PASS: all ${runs} snow runs`);
  setTimeout(() => process.exit(failed ? 1 : 0), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
