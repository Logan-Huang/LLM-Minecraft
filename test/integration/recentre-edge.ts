// The pathfinder's full stop, outside the physics tick, with the bot on the edge of a block over lava,
// against a real server, no LLM (recording 73): its bot came down off a hop in a basalt delta onto the
// edge of a block, its middle just past it over an open cell 20 blocks over the lava sea; a tick later
// it was in the middle of that cell (the full stop puts the bot in the middle of its block), and it
// fell into the lava and burned to death. Here the bot stands on the edge of a basalt block with its
// middle over the open cell, a walk is set going, and the walk is stopped and dropped at once, as a
// skill's walk is when its time runs out (pathfinder.stop, then setGoal(null): the full stop runs
// then, not in a tick). It passes if the bot is still up on its block 3 s later.
//
//   npm run test:recentre-edge -- [--server-cmd server/cmd.txt]
//
// At y 150 over x/z 5900: basalt at z 5901..5903 (y 149), open at z 5900 down to lava at y 130.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import pf from 'mineflayer-pathfinder';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';

const { goals } = pf;
const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' } } });
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = 5900, Y = 150, Z = 5900;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Edge${Math.random().toString(16).slice(2, 7)}` });
  const { bot } = await createAgentBot(config);
  const name = bot.username;
  cmd(`forceload add ${X - 8} ${Z - 8} ${X + 8} ${Z + 8}`);
  cmd(`fill ${X - 3} ${Y - 22} ${Z - 3} ${X + 3} ${Y + 4} ${Z + 6} air`);
  cmd(`fill ${X - 3} ${Y - 22} ${Z - 3} ${X + 3} ${Y - 22} ${Z + 6} bedrock`);
  cmd(`fill ${X - 3} ${Y - 21} ${Z - 3} ${X + 3} ${Y - 20} ${Z + 6} lava`);
  cmd(`fill ${X} ${Y - 1} ${Z + 1} ${X} ${Y - 1} ${Z + 3} basalt`);
  cmd(`kill @e[type=item,x=${X},y=${Y},z=${Z},distance=..20]`);
  cmd(`gamemode survival ${name}`);
  cmd(`effect clear ${name}`);
  await sleep(1500);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  // The middle 0.05 past the block's edge, over the open cell; the feet's edge still on the block.
  cmd(`tp ${name} ${X + 0.5} ${Y} ${Z + 0.95} 0 0`);
  await Promise.race([moved, sleep(5000)]);
  await sleep(1500);
  const start = bot.entity.position.clone();
  const onGround = Boolean((bot.entity as unknown as { onGround?: boolean }).onGround);
  // A walk along the basalt, stopped and dropped at once.
  bot.pathfinder.setGoal(new goals.GoalBlock(X, Y, Z + 3));
  bot.pathfinder.stop();
  bot.pathfinder.setGoal(null);
  await sleep(3000);
  const end = bot.entity.position.clone();
  const ok = onGround && end.y > Y - 0.5 && bot.health > 0;
  log.info(`${ok ? 'PASS' : 'FAIL'} full stop at an edge over lava: from ${start.x.toFixed(2)}, ${start.y.toFixed(2)}, ${start.z.toFixed(2)} (on the ground: ${onGround}) to ${end.x.toFixed(2)}, ${end.y.toFixed(2)}, ${end.z.toFixed(2)}, health ${bot.health.toFixed(1)}`);
  cmd(`tp ${name} ${X} ${Y + 10} ${Z}`);
  await sleep(1000);
  cmd(`fill ${X - 3} ${Y - 21} ${Z - 3} ${X + 3} ${Y - 20} ${Z + 6} air`);
  cmd(`forceload remove ${X - 8} ${Z - 8} ${X + 8} ${Z + 8}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
