// No tunnelling back into lava the bot has just got out of. Bench run 3's bot, tunnelling west at y 78 in
// the Nether, had lava run in on it through the roof and got out; the next two turns tunnelled west into the
// same lava, still on fire, and the third time it died.
//
//   npx tsx test/integration/lava-return.ts [--server-cmd server/cmd.txt]
//
// In the Nether at x -119880, z 60170 (near the bench's own death, where no fortress is in sight): solid
// netherrack from y 70 to 90 for 40 blocks round, and a tunnel the bot has dug west along z 60170 at y 78
// from x -119880 to -119887. Lava stands at its west end (x -119887, feet and head), the bot two blocks from
// it at x -119885; the lava it touched is remembered there as the lava
// reflex does (noteBurn), then the lava goes (as the bench's ran back once its source was blocked). Then
// findFortress('west') for 25 s. It passes when the bot goes 8 or more blocks and never west of x -119886:
// another way, not on into the lava. The old code dug on west through where the lava had been.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { noteBurn } from '../../src/bot/burns.js';
import { findFortress } from '../../src/skills/nether.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' } } });
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const ne = (c: string) => cmd(`execute in minecraft:the_nether run ${c}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = -119880, Z = 60170, R = 40, Y = 78;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Lava${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`gamemode survival ${name}`);
  ne(`forceload add ${X - R} ${Z - R} ${X + R} ${Z + R}`);
  await sleep(3000);
  for (let x = X - R; x <= X + R; x += 10) ne(`fill ${x} 70 ${Z - R} ${Math.min(X + R, x + 9)} 90 ${Z + R} netherrack`);
  ne(`fill ${X - 7} ${Y} ${Z} ${X} ${Y + 1} ${Z} air`);
  await sleep(2000);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  ne(`tp ${name} ${X - 4.5} ${Y} ${Z + 0.5} 90 0`);
  await Promise.race([moved, sleep(8000)]);
  cmd(`clear ${name}`);
  for (const item of ['diamond_pickaxe', 'netherrack 64', 'cooked_beef 16', 'iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots']) cmd(`give ${name} ${item}`);
  await bot.waitForChunksToLoad();
  await sleep(2000);
  // The lava at the tunnel's end, and the bot two blocks from it as it got out.
  ne(`fill ${X - 7} ${Y} ${Z} ${X - 7} ${Y + 1} ${Z} lava`);
  const moved2 = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  ne(`tp ${name} ${X - 4.5} ${Y} ${Z + 0.5} 90 0`);
  await Promise.race([moved2, sleep(4000)]);
  for (let i = 0; i < 40 && bot.blockAt(new Vec3(X - 7, Y, Z))?.name !== 'lava'; i++) await sleep(50);
  const noted = noteBurn(bot);
  // The lava runs back (and anything it spread into goes with it).
  ne(`fill ${X - 9} ${Y} ${Z - 2} ${X - 6} ${Y + 1} ${Z + 2} netherrack`);
  ne(`fill ${X - 6} ${Y} ${Z} ${X} ${Y + 1} ${Z} air`);
  await sleep(2000);
  const start = bot.entity.position.clone();
  log.info(`start at ${start} in ${bot.game.dimension}, ${noted} lava blocks remembered`);
  // A fortress in sight makes findFortress walk to it instead: no test of the search's way.
  const bricks = bot.findBlocks({ matching: [mcData.blocksByName.nether_bricks!.id], maxDistance: 128, count: 1 });
  if (bricks.length) {
    log.info(`SKIP: a fortress is in sight at ${bricks[0]}; move the test`);
    bot.quit();
    setTimeout(() => process.exit(2), 300);
    return;
  }
  let westmost = start.x;
  const watch = setInterval(() => (westmost = Math.min(westmost, bot.entity.position.x)), 100);
  const ctx = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 25_000, log: (m: string) => log.info(`  ${m}`) } as unknown as SkillContext;
  let r = '';
  try {
    r = await findFortress(ctx, 'west');
  } catch (e) {
    r = `threw: ${(e as Error).message}`;
  }
  clearInterval(watch);
  const went = Math.round(Math.hypot(bot.entity.position.x - start.x, bot.entity.position.z - start.z));
  const ok = noted > 0 && went >= 8 && westmost > X - 6;
  log.info(`${ok ? 'PASS' : 'FAIL'}: ${went} blocks to ${bot.entity.position.floored()}, westmost x ${westmost.toFixed(1)} (the lava was at ${X - 7}), health ${bot.health.toFixed(0)}: ${r}`);
  ne(`forceload remove ${X - R} ${Z - R} ${X + R} ${Z + R}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
