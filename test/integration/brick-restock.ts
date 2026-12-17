// Out of blocks in a fortress with no netherrack about: restockFiller takes nether bricks from its walls.
// Recording 65's bot, down to a handful of blocks by a fortress with 3,494 nether bricks and 42 netherrack
// within 16 blocks, found no rock to dig, and its legs stopped at "a gap ahead" for minutes.
//
//   npx tsx test/integration/brick-restock.ts [--server-cmd server/cmd.txt]
//
// In the Nether at x 52000, z 52000: air from y 50 to 90 for 34 blocks round (an obsidian floor at y 49, so
// no netherrack, basalt or blackstone within 32 blocks), and a corridor of nether bricks: a floor at y 64
// (x 51990 to 52010, z 51998 to 52002) over open air, walls at z 51997 and 52003 from y 65 to 68, and a
// roof at y 69. The bot starts on the floor at (52000, 65, 52000) with a diamond pickaxe and 2 netherrack.
// It passes with 16 or more blocks to build with after one call (the legs restock below 16), the floor
// whole and no fall. The old code, digging netherrack, basalt and blackstone only, came away with none.
//
//   npx tsx test/integration/brick-restock.ts --soul
//
// With --soul the walls and roof are soul soil, and the bot holds an iron sword, with a stone pickaxe
// in the bag: it passes with 8 or more blocks and the sword unworn (recording 87's bot dug 55 soul soil
// at a lava sea's shore for bridge blocks with its iron sword in hand, and the sword broke). Soul soil
// digs no faster with the sword or the pickaxe than by hand, and the counts in the call's 27 s ran
// from 11 to 18 old and new alike.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { fillerCount, restockFiller } from '../../src/skills/nether.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' }, soul: { type: 'boolean', default: false } } });
const WALL = values.soul ? 'soul_soil' : 'nether_bricks';
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const ne = (c: string) => cmd(`execute in minecraft:the_nether run ${c}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = 52000, Z = 52000, R = 34;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Brick${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`gamemode survival ${name}`);
  ne(`forceload add ${X - R} ${Z - R} ${X + R} ${Z + R}`);
  await sleep(3000);
  for (let x = X - R; x <= X + R; x += 10) ne(`fill ${x} 50 ${Z - R} ${Math.min(X + R, x + 9)} 90 ${Z + R} air`);
  ne(`fill ${X - R} 49 ${Z - R} ${X + R} 49 ${Z + R} obsidian`);
  ne(`fill ${X - 10} 64 ${Z - 2} ${X + 10} 64 ${Z + 2} nether_bricks`);
  ne(`fill ${X - 10} 65 ${Z - 3} ${X + 10} 68 ${Z - 3} ${WALL}`);
  ne(`fill ${X - 10} 65 ${Z + 3} ${X + 10} 68 ${Z + 3} ${WALL}`);
  ne(`fill ${X - 10} 69 ${Z - 3} ${X + 10} 69 ${Z + 3} ${WALL}`);
  await sleep(2000);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  ne(`tp ${name} ${X + 0.5} 65 ${Z + 0.5} 90 0`);
  await Promise.race([moved, sleep(8000)]);
  cmd(`clear ${name}`);
  const kit = values.soul ? ['iron_sword', 'stone_pickaxe'] : ['diamond_pickaxe'];
  for (const item of [...kit, 'netherrack 2', 'cooked_beef 16', 'iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots']) cmd(`give ${name} ${item}`);
  await bot.waitForChunksToLoad();
  await sleep(3000);
  const swordUsed = () => bot.inventory.items().find((i) => i.name === 'iron_sword')?.durabilityUsed ?? -1;
  if (values.soul) {
    const sword = bot.inventory.items().find((i) => i.name === 'iron_sword');
    if (sword) await bot.equip(sword, 'hand');
    log.info(`in hand: ${bot.heldItem?.name ?? 'nothing'}, sword uses lost ${swordUsed()}`);
  }
  const start = bot.entity.position.clone();
  const before = fillerCount({ bot, mcData } as unknown as SkillContext);
  log.info(`start at ${start} in ${bot.game.dimension}, ${before} blocks to build with`);
  let lowestY = start.y;
  const watch = setInterval(() => (lowestY = Math.min(lowestY, bot.entity.position.y)), 100);
  const ctx = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 60_000, log: (m: string) => log.info(`  ${m}`) } as unknown as SkillContext;
  const t0 = Date.now();
  let have = 0;
  try {
    have = await restockFiller(ctx, 32);
  } catch (e) {
    log.info(`threw: ${(e as Error).message}`);
  }
  clearInterval(watch);
  let holes = 0;
  for (let x = X - 10; x <= X + 10; x++) for (let z = Z - 2; z <= Z + 2; z++) if (bot.blockAt(new Vec3(x, 64, z))?.name !== 'nether_bricks') holes++;
  const worn = values.soul ? swordUsed() : 0;
  const ok = have >= (values.soul ? 8 : 16) && holes === 0 && lowestY > 63 && worn === 0;
  const sw = values.soul ? `, sword uses lost ${worn}` : '';
  log.info(`${ok ? 'PASS' : 'FAIL'}: ${before} → ${have} blocks to build with in ${((Date.now() - t0) / 1000).toFixed(0)} s, ${holes} holes in the floor, lowest y ${lowestY.toFixed(1)}${sw}, at ${bot.entity.position.floored()}`);
  ne(`forceload remove ${X - R} ${Z - R} ${X + R} ${Z + R}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
