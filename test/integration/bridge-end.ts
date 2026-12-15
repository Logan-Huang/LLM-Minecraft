// The end of its own bridge, short of a fortress corridor, against a real server, no LLM: killBlazes
// with no spawner in range should get the bot onto the corridor's floors. A bench bot stood on the end
// of its bridge 4 blocks short of a corridor's wall and 3 over it, a deep drop between: its walk over
// to the nearest floor gave up there (approach only bridged across from level with a floor), and its
// walks on through the fortress, the pathfinder bridging over no drop, took no step for 4 minutes.
//
//   npx tsx test/integration/bridge-end.ts [--server-cmd server/cmd.txt]
//
// In the Nether at x -8800, z -9300, y 100: a corridor of nether bricks running east 31 blocks (floor
// 3 wide, a wall 2 high each side), and the bot's bridge (netherrack, one wide) coming in from the
// west over the line of the north wall, 3 blocks over its top, out of a block of netherrack 22 blocks
// back, its end 2 blocks short of the wall. A floor of netherrack 15 blocks down stops a fall. The
// bot has a pickaxe, a sword, a bow, blocks and food. Peaceful. Passes when the bot stands on the
// corridor's bricks (floor or wall top) within two calls of 50 s, not having fallen on the way (the call
// is stopped once it is there); with a spawner within 128 blocks or
// other nether bricks within 96 at y 90 or higher (a fortress of the world's own) it gives no verdict
// and exits 2.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { killBlazes } from '../../src/skills/nether.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' } } });
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const nether = (c: string) => cmd(`execute in minecraft:the_nether run ${c}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = -8800, Z = -9300, F = 100;
// The corridor: floor at F, z Z+1..Z+3, walls at z Z and Z+4 (y F and F+1), x X..X+30.
const inCorridor = (p: { x: number; y: number; z: number }) => p.x >= X && p.x < X + 31 && p.z >= Z && p.z < Z + 5 && p.y >= F + 0.9 && p.y <= F + 2.6;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `End${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd('difficulty peaceful');
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`effect give ${name} slow_falling 20 0 true`);
  nether(`forceload add ${X - 42} ${Z - 10} ${X + 34} ${Z + 10}`);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  nether(`tp ${name} ${X - 2.5} ${F + 10} ${Z + 0.5}`);
  await Promise.race([moved, sleep(15_000)]);
  await bot.waitForChunksToLoad();
  await sleep(3000);
  const box = `${X - 40} ${F - 16} ${Z - 8} ${X + 32} ${F + 8} ${Z + 8}`;
  nether(`fill ${box} air`);
  nether(`fill ${X - 40} ${F - 15} ${Z - 8} ${X + 32} ${F - 15} ${Z + 8} netherrack`);
  nether(`fill ${X - 40} ${F - 6} ${Z - 7} ${X - 26} ${F + 6} ${Z + 7} netherrack`);
  nether(`fill ${X - 25} ${F + 3} ${Z} ${X - 3} ${F + 3} ${Z} netherrack`);
  nether(`fill ${X} ${F} ${Z + 1} ${X + 30} ${F} ${Z + 3} nether_bricks`);
  for (const z of [Z, Z + 4]) nether(`fill ${X} ${F} ${z} ${X + 30} ${F + 1} ${z} nether_bricks`);
  nether(`kill @e[type=!player,x=${X},y=${F},z=${Z},distance=..60]`);
  await sleep(1000);
  nether(`tp ${name} ${X - 2.5} ${F + 4} ${Z + 0.5} 90 0`);
  await sleep(1500);
  cmd(`effect clear ${name}`);
  for (const it of ['bow', 'arrow 32', 'iron_sword', 'diamond_pickaxe', 'netherrack 64', 'cobblestone 32', 'cooked_beef 16']) cmd(`give ${name} ${it}`);
  cmd(`item replace entity ${name} armor.head with golden_helmet`);
  await sleep(2500);
  const end = (code: number) => {
    nether(`fill ${box} air`);
    nether(`forceload remove ${X - 42} ${Z - 10} ${X + 34} ${Z + 10}`);
    cmd('difficulty easy');
    bot.quit();
    setTimeout(() => process.exit(code), 300);
  };
  const spawners = bot.findBlocks({ matching: mcData.blocksByName.spawner!.id, maxDistance: 128, count: 4 });
  // Bricks well below (a fortress of the world's own at y 56 to 75 under this spot) are no floors at
  // the bot's level for the walks on through, and further than the corridor's for the nearest floor.
  const bricks = bot
    .findBlocks({ matching: mcData.blocksByName.nether_bricks!.id, maxDistance: 96, count: 4000 })
    .filter((p) => p.y >= F - 10 && !(p.x >= X && p.x <= X + 30 && p.z >= Z && p.z <= Z + 4 && p.y >= F && p.y <= F + 1));
  if (spawners.length || bricks.length) {
    log.info(`NO VERDICT bridge-end: ${spawners.length} spawners within 128 blocks, ${bricks.length} other nether bricks within 96 at y ${F - 10} or higher (${[...spawners, ...bricks].slice(0, 3).join(', ')})`);
    end(2);
    return;
  }
  log.info(`bot at ${bot.entity.position.floored()} on ${bot.blockAt(bot.entity.position.offset(0, -0.5, 0))?.name}`);
  let on = false;
  let lowest = bot.entity.position.y;
  let ac = new AbortController();
  // Until it is on the corridor: then the call is stopped (on from there, killBlazes may go on to the
  // world's own fortress under this spot).
  const watch = setInterval(() => {
    if (on) return;
    const p = bot.entity.position;
    lowest = Math.min(lowest, p.y);
    const under = bot.blockAt(p.offset(0, -0.3, 0).floored());
    if (inCorridor(p) && bot.entity.onGround && under?.name === 'nether_bricks') {
      on = true;
      ac.abort(new Error('on the corridor'));
    }
  }, 250);
  const results: string[] = [];
  for (let i = 1; i <= 2 && !on; i++) {
    ac = new AbortController();
    const ctx: SkillContext = {
      bot,
      mcData,
      signal: ac.signal,
      deadline: Date.now() + 50_000,
      log: (...m: unknown[]) => log.info(`  ${m.map(String).join(' ')}`),
    };
    const r = await killBlazes(ctx, 1).catch((e: Error) => `threw: ${e.message}`);
    bot.pathfinder?.stop();
    bot.clearControlStates();
    results.push(r);
    log.info(`call ${i}: ${r.slice(0, 200)}; at ${bot.entity.position.floored()}`);
    await sleep(1000);
  }
  clearInterval(watch);
  const fell = lowest < F - 3;
  const ok = on && !fell;
  log.info(`${ok ? 'PASS' : 'FAIL'} bridge-end: ${on ? 'stood on the corridor' : 'never on the corridor'}${fell ? `, fell to y ${Math.floor(lowest)}` : ''}; ${results.length} call(s); at ${bot.entity.position.floored()}`);
  end(ok ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
