// Out of blocks at the end of its own bridge, the rock it came from further back than the world the
// bot has loaded, against a real server, no LLM: findFortress should walk back along the bridge past
// the edge of what it can see, dig blocks at the rock and come back out. A blaze bench bot (run 3 of
// the bench on the rails commit) bridged 200 blocks out across a soul sand valley, ran out of blocks
// there (the last 16 kept for walls), and stood at the bridge's end for 15 turns, each search
// travelling 0 blocks: its search for rock on foot (rockOnFoot) went 148 blocks back along the bridge
// to the edge of the chunks it had (the server sends them only out to its view distance, 8 chunks
// here) and found none.
//
//   npx tsx test/integration/bridge-far.ts [--server-cmd server/cmd.txt] [--calls 5]
//
// In the Nether at x -8800, z -9800, y 100: a cliff of netherrack (x -8814 to -8800, y 94 to 106),
// the bot's bridge (netherrack, one wide, y 100) running 220 blocks east from it to x -8580, open air
// round it, glass walls, roof and floor (16 blocks down), nothing else to dig. The bot stands at the
// bridge's east end with a stone pickaxe, a sword, food and 16 netherrack. Peaceful. findFortress
// east, --calls times (54 s each, a turn's time), until it stands 2 blocks or more past the bridge's
// old end. PASS if it carried 40 blocks or more at some point (dug 24 or more at the rock) and never
// fell off the bridge (more than 3 blocks under it out over the air, its middle more than 0.3 past the
// cliff's edge; down in the cliff, digging, is fine); with nether bricks within 128 blocks, or the rock
// in the world the bot has loaded, it gives no verdict and exits 2.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { findFortress, fillerCount } from '../../src/skills/nether.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' }, calls: { type: 'string', default: '5' } } });
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const nether = (c: string) => cmd(`execute in minecraft:the_nether run ${c}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = -8800, Z = -9800, F = 100;
const LENGTH = 220;
// The bridge's east end: the bot stands on it at the start.
const END = X + LENGTH;
const W = X - 16, E = END + 16;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Far${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd('difficulty peaceful');
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`effect give ${name} slow_falling 30 0 true`);
  nether(`forceload add ${W - 2} ${Z - 10} ${E + 2} ${Z + 10}`);
  // The middle first, then a wait: the forceloaded chunks take a while to load or generate.
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  nether(`tp ${name} ${X + LENGTH / 2 + 0.5} ${F + 10} ${Z + 0.5}`);
  await Promise.race([moved, sleep(15_000)]);
  await bot.waitForChunksToLoad();
  await sleep(8000);
  // Slices 40 blocks along: a fill takes 32,768 blocks at most.
  const boxes: string[] = [];
  for (let x = W; x <= E; x += 40) boxes.push(`${x} ${F - 16} ${Z - 8} ${Math.min(E, x + 39)} ${F + 8} ${Z + 8}`);
  const clear = () => boxes.forEach((b) => nether(`fill ${b} air`));
  clear();
  // Glass round it: no rock to dig but the cliff, nothing flowing in.
  for (let x = W - 1; x <= E + 1; x += 40) {
    const x1 = Math.min(E + 1, x + 39);
    for (const z of [Z - 9, Z + 9]) nether(`fill ${x} ${F - 16} ${z} ${x1} ${F + 9} ${z} glass`);
    nether(`fill ${x} ${F + 9} ${Z - 9} ${x1} ${F + 9} ${Z + 9} glass`);
    nether(`fill ${x} ${F - 16} ${Z - 9} ${x1} ${F - 16} ${Z + 9} glass`);
  }
  for (const x of [W - 1, E + 1]) nether(`fill ${x} ${F - 16} ${Z - 9} ${x} ${F + 9} ${Z + 9} glass`);
  nether(`fill ${X - 14} ${F - 6} ${Z - 7} ${X} ${F + 6} ${Z + 7} netherrack`);
  for (let x = X + 1; x <= END; x += 100) nether(`fill ${x} ${F} ${Z} ${Math.min(END, x + 99)} ${F} ${Z} netherrack`);
  nether(`kill @e[type=!player,x=${X + LENGTH / 2},y=${F},z=${Z},distance=..140]`);
  await sleep(1500);
  nether(`tp ${name} ${END + 0.5} ${F + 1} ${Z + 0.5} -90 0`);
  await sleep(4000);
  cmd(`effect clear ${name}`);
  for (const it of ['stone_pickaxe', 'iron_sword', 'netherrack 16', 'cooked_beef 16']) cmd(`give ${name} ${it}`);
  cmd(`item replace entity ${name} armor.head with golden_helmet`);
  await sleep(2500);
  const end = (code: number) => {
    clear();
    nether(`forceload remove ${W - 2} ${Z - 10} ${E + 2} ${Z + 10}`);
    cmd('difficulty easy');
    bot.quit();
    setTimeout(() => process.exit(code), 300);
  };
  const bricks = bot.findBlocks({ matching: (b) => b.name === 'nether_bricks', maxDistance: 128, count: 4 });
  if (bricks.length) {
    log.info(`NO VERDICT bridge-far: nether bricks within 128 blocks (${bricks.slice(0, 3).join(', ')})`);
    end(2);
    return;
  }
  const probe: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 600_000, log: () => {} };
  const loadedTo = (() => {
    let x = END;
    while (x > X - 40 && bot.blockAt(bot.entity.position.offset(x - END, 0, 0))) x--;
    return x + 1;
  })();
  log.info(`bot at ${bot.entity.position.floored()} on ${bot.blockAt(bot.entity.position.offset(0, -0.5, 0))?.name}, ${fillerCount(probe)} blocks to build with; world loaded west to x ${loadedTo} (the rock at x ${X})`);
  if (loadedTo <= X + 8) {
    log.info(`NO VERDICT bridge-far: the bot has the world loaded west to x ${loadedTo}, the rock in it (a view distance over 8?)`);
    end(2);
    return;
  }
  let past = false;
  // Lowest out over the open air (off the bridge), and lowest in the cliff (digging down for blocks).
  // Clear of the cliff only with its middle 0.3 past the cliff's edge (its half width): in a pit it
  // dug in the cliff's last column, open to the east, it stands with its middle up to that far out.
  let lowest = bot.entity.position.y;
  let lowestAt = bot.entity.position.floored();
  let lowCliff = bot.entity.position.y;
  let most = 0;
  let westmost = bot.entity.position.x;
  let ac = new AbortController();
  // Until it stands 2 blocks past the old end: then the call is stopped.
  const watch = setInterval(() => {
    if (past) return;
    const p = bot.entity.position;
    if (p.x >= X + 1.3) {
      if (p.y < lowest) lowestAt = p.floored();
      lowest = Math.min(lowest, p.y);
    } else lowCliff = Math.min(lowCliff, p.y);
    westmost = Math.min(westmost, p.x);
    most = Math.max(most, fillerCount(probe));
    if (Math.floor(p.x) >= END + 2 && bot.entity.onGround && p.y >= F + 0.9 && p.y <= F + 2.1) {
      past = true;
      ac.abort(new Error('past the end'));
    }
  }, 250);
  const results: string[] = [];
  for (let i = 1; i <= Number(values.calls) && !past; i++) {
    ac = new AbortController();
    const ctx: SkillContext = {
      bot,
      mcData,
      signal: ac.signal,
      deadline: Date.now() + 54_000,
      log: (...m: unknown[]) => log.info(`  ${m.map(String).join(' ')}`),
    };
    const r = await findFortress(ctx, 'east').catch((e: Error) => `threw: ${e.message}`);
    bot.pathfinder?.stop();
    bot.clearControlStates();
    results.push(r);
    log.info(`call ${i}: ${r.slice(0, 240)}; at ${bot.entity.position.floored()}, ${fillerCount(probe)} blocks`);
    await sleep(1000);
  }
  clearInterval(watch);
  const fell = lowest < F - 3;
  const ok = most >= 40 && !fell;
  log.info(
    `${ok ? 'PASS' : 'FAIL'} bridge-far: most blocks carried ${most}, furthest back x ${Math.floor(westmost)} (${END - Math.floor(westmost)} blocks back, the rock ${LENGTH} back); ${past ? 'bridged on past the old end' : 'never past the old end'}${fell ? `, fell off the bridge to y ${Math.floor(lowest)} at ${lowestAt}` : ''}${lowCliff < F ? `; down to y ${Math.floor(lowCliff)} in the cliff` : ''}; ${results.length} call(s); at ${bot.entity.position.floored()}`,
  );
  end(ok ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
