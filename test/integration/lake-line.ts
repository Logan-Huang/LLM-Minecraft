// A lake across the line findStronghold follows, built so that the walk will not cross it, against a
// real server, no LLM. In a stronghold run the bot, following the second eye's line, came to a lake
// at (627, 1897): each call's leg was a walk turned down as "12 blocks under water" and a tunnel
// stopped at water, 0 to 2 blocks, ten calls running. That lake as it is now does not stop the walk
// (see stronghold-lake), so this one is built.
//
//   npm run test:lake-line -- [--lake shelf|deep] [--start bank|under] [--server-cmd server/cmd.txt]
//
// At y 150 over x/z 7600: stone ground 71 blocks long (east-west) and 13 wide, 9 deep, with a lake
// in it 22 long and the full width, 10 blocks east of the bot; bedrock walls 4 high along both long
// sides, so there is no way round it on foot. `shelf` (the default) is 4 deep with a floor that
// steps down one block a cell from each bank, as the real lake's does: a way along the floor that
// the pathfinder can walk in and out by, 20 steps under water, which gotoGoal turns down once the
// bot has gone in. `deep` is 7 deep with sheer sides: no way in or out that the pathfinder knows.
// The bot has a pickaxe, food and torches and no blocks to bridge with. Two calls of 90 s, as two
// turns, of one leg each east along the line, 64 blocks (lineLeg). It passes when, at the end, it
// stands on dry ground past the lake, 32 blocks or more east of where it began. `--start under`
// puts the bot on the shelf lake's floor 3 blocks in from its west bank, its feet 2 blocks under
// the surface, where that bot was when its walk was turned down (at y 60 under a surface at 62), and
// counts from the bank.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { lineLeg } from '../../src/skills/endgame.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({
  options: { lake: { type: 'string', default: 'shelf' }, start: { type: 'string', default: 'bank' }, 'server-cmd': { type: 'string', default: 'server/cmd.txt' } },
});
const shelf = values.lake !== 'deep';
const under = values.start === 'under';
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = 7600, Y = 150, Z = 7600;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Line${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  const x0 = X - 8, x1 = X + 72, z0 = Z - 10, z1 = Z + 10;
  cmd(`forceload add ${x0} ${z0} ${x1} ${z1}`);
  cmd(`fill ${x0} ${Y - 10} ${z0} ${x1} ${Y + 8} ${z1} air`);
  cmd(`fill ${X - 4} ${Y - 8} ${Z - 6} ${X + 66} ${Y} ${Z + 6} stone`);
  cmd(`fill ${X - 4} ${Y - 8} ${Z - 7} ${X + 66} ${Y + 4} ${Z - 7} bedrock`);
  cmd(`fill ${X - 4} ${Y - 8} ${Z + 7} ${X + 66} ${Y + 4} ${Z + 7} bedrock`);
  if (shelf) {
    cmd(`fill ${X + 10} ${Y - 3} ${Z - 6} ${X + 31} ${Y} ${Z + 6} water`);
    // The floor up to the banks, one block a cell: 1, 2 and 3 deep at each end.
    for (const [a, b, top] of [[X + 10, X + 31, Y - 1], [X + 11, X + 30, Y - 2], [X + 12, X + 29, Y - 3]] as const) {
      cmd(`fill ${a} ${Y - 3} ${Z - 6} ${a} ${top} ${Z + 6} stone`);
      cmd(`fill ${b} ${Y - 3} ${Z - 6} ${b} ${top} ${Z + 6} stone`);
    }
  } else cmd(`fill ${X + 10} ${Y - 6} ${Z - 6} ${X + 31} ${Y} ${Z + 6} water`);
  cmd(`kill @e[type=!player,x=${X + 30},y=${Y},z=${Z},distance=..50]`);
  cmd(`gamemode survival ${name}`);
  cmd('time set noon');
  cmd('weather clear');
  await sleep(1500);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(under ? `tp ${name} ${X + 12.5} ${shelf ? Y - 2 : Y - 6} ${Z + 0.5} -90 0` : `tp ${name} ${X + 0.5} ${Y + 1} ${Z + 0.5} -90 0`);
  await Promise.race([moved, sleep(5000)]);
  await sleep(2500);
  cmd(`clear ${name}`);
  await sleep(300);
  for (const [item, n] of [['diamond_pickaxe', 1], ['cooked_beef', 16], ['torch', 16]] as const) cmd(`give ${name} ${item} ${n}`);
  await sleep(1500);
  const start = new Vec3(X + 0.5, Y + 1, Z + 0.5);
  const along = () => bot.entity.position.x - start.x;
  const water = bot.findBlocks({ matching: mcData.blocksByName.water!.id, maxDistance: 40, count: 3000 }).length;
  const t0 = Date.now();
  const results: string[] = [];
  const state: { crossed?: boolean } = {};
  for (let turn = 1; turn <= 2; turn++) {
    const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 90_000, log: (m) => log.info(`  ${m}`) };
    const notes: string[] = [];
    try {
      const m = await lineLeg(ctx, 1, 0, 64, turn === 1 ? state : {}, notes);
      results.push(`turn ${turn}: ${m.toFixed(1)} blocks${notes.length ? ` (${notes.join('; ')})` : ''}`);
    } catch (err) {
      results.push(`turn ${turn} threw: ${(err as Error).message}`);
    }
    log.info(`  ${results.at(-1)} | ${along().toFixed(1)} east of the start at ${bot.entity.position.floored()}`);
    if (along() >= 32) break;
  }
  await sleep(2000);
  const wet = (bot.entity as unknown as { isInWater?: boolean }).isInWater === true;
  const ok = along() >= 32 && bot.entity.onGround && !wet;
  log.info(
    `${ok ? 'PASS' : 'FAIL'} lake across the line (${shelf ? 'shelf' : 'deep'}${under ? ', from under the surface' : ''}): ${results.join(' / ')} | ${along().toFixed(1)} blocks east of the start, ` +
      `${wet ? 'in the water' : bot.entity.onGround ? 'on the ground' : 'off the ground'} at ${bot.entity.position.floored()}, ${water} water blocks in sight, after ${((Date.now() - t0) / 1000).toFixed(1)}s`,
  );
  cmd(`clear ${name}`);
  cmd(`forceload remove ${x0} ${z0} ${x1} ${z1}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
