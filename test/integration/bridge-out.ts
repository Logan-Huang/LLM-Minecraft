// Out of blocks at the end of its own bridge, a spawner ahead, against a real server, no LLM: killBlazes
// should walk back to the rock, dig blocks there and bridge on toward the spawner. Recording 76's bot
// bridged toward a spawner with all its 22 bricks and stood at the bridge's end for five turns, each
// leg stopped at "a gap ahead" and each walk "no way" after 20 s, while blazes 20 to 27 blocks off set
// it on fire, until it burned to death.
//
//   npx tsx test/integration/bridge-out.ts [--server-cmd server/cmd.txt]
//
// In the Nether at x -8800, z -9500, y 100: a cliff of netherrack (x -8850 to -8837, up to y 106),
// the bot's bridge (netherrack, one wide, y 100) running 34 blocks east from it to x -8803, and 44
// blocks on east a fortress spawner on a floor of nether bricks. A floor of netherrack 15 blocks down
// stops a fall, and glass walls it in. No rock at or over the bot's feet within 32 blocks of the bridge's end. The bot has a
// wooden pickaxe, a sword, a bow, arrows, food, and only blocks it cannot build with (gravel, mossy
// cobblestone). Peaceful. Passes when the bot, not having fallen, stands 2 blocks or more past the
// bridge's old end within two calls of 54 s (a turn's time); with another spawner within 128 blocks or
// other nether bricks within 96 at y 90 or higher it gives no verdict and exits 2.
//
// With --walls, recording 87's stall: walls of the bot's own left standing on the bridge, cobbled
// deepslate, as the reflexes leave them when the agent's code digs its way out (see ownWalls.ts). One
// box round the bot at the bridge's end, every side but the east (toward the spawner) and a roof; one
// more at x -8820, 17 blocks back, open to the east, its west side shutting the way back to the
// cliff. The bot has 15 cobbled deepslate (all kept for pickaxes, none to build with) and an iron
// pickaxe instead of the wooden one, and up to 3 calls; it passes when it stands 12 blocks or more
// past the old end (more than the walls round it give back) without having fallen.
//
//   npx tsx test/integration/bridge-out.ts --walls [--server-cmd server/cmd.txt]
//
// With --gap, a hole 3 blocks long in the bridge 12 to 14 blocks back from its end, between the bot
// and the rock (recording 87's bot found one 24 blocks back in its bridge over the lava sea). The bot
// has 11 cobbled deepslate (all kept for pickaxes, none to build with) and an iron pickaxe, and up to
// 3 calls; it passes as with --walls, when it stands 12 blocks or more past the old end.
//
//   npx tsx test/integration/bridge-out.ts --gap [--server-cmd server/cmd.txt]

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { killBlazes, fillerCount } from '../../src/skills/nether.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' }, walls: { type: 'boolean', default: false }, gap: { type: 'boolean', default: false } } });
const WALLS = values.walls!;
const GAP = values.gap!;
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const nether = (c: string) => cmd(`execute in minecraft:the_nether run ${c}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = -8800, Z = -9500, F = 100;
// The bridge's end: the bot stands on it at the start.
const END = X - 3;
// The spawner, on its floor of bricks.
const SP = { x: X + 41, y: F + 1, z: Z };
// With --walls: the boxes left standing, each round the bridge cell at `x`, open to the east.
const MID = X - 20;
const box = (x: number) => [
  ...[Z - 1, Z + 1].flatMap((z) => [F, F + 1, F + 2].map((y) => ({ x, y, z }))),
  { x: x - 1, y: F + 1, z: Z },
  { x: x - 1, y: F + 2, z: Z },
  { x, y: F + 3, z: Z },
];
const PAST = WALLS || GAP ? 12 : 2;
const CALLS = WALLS || GAP ? 3 : 2;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Out${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd('difficulty peaceful');
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`effect give ${name} slow_falling 20 0 true`);
  nether(`forceload add ${X - 54} ${Z - 10} ${X + 52} ${Z + 10}`);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  nether(`tp ${name} ${END + 0.5} ${F + 10} ${Z + 0.5}`);
  await Promise.race([moved, sleep(15_000)]);
  await bot.waitForChunksToLoad();
  await sleep(3000);
  // Two halves: a fill takes 32,768 blocks at most.
  const boxes = [`${X - 52} ${F - 16} ${Z - 8} ${X - 1} ${F + 8} ${Z + 8}`, `${X} ${F - 16} ${Z - 8} ${X + 50} ${F + 8} ${Z + 8}`];
  const clear = () => boxes.forEach((b) => nether(`fill ${b} air`));
  clear();
  // Glass round it (no rock to dig, nothing to build with): lava from the Nether round about flowed
  // into the open box in one run, across the bot's way.
  for (const z of [Z - 9, Z + 9]) nether(`fill ${X - 53} ${F - 16} ${z} ${X + 51} ${F + 9} ${z} glass`);
  for (const x of [X - 53, X + 51]) nether(`fill ${x} ${F - 16} ${Z - 9} ${x} ${F + 9} ${Z + 9} glass`);
  nether(`fill ${X - 53} ${F + 9} ${Z - 9} ${X + 51} ${F + 9} ${Z + 9} glass`);
  nether(`fill ${X - 52} ${F - 15} ${Z - 8} ${X + 50} ${F - 15} ${Z + 8} netherrack`);
  nether(`fill ${X - 50} ${F - 6} ${Z - 7} ${X - 37} ${F + 6} ${Z + 7} netherrack`);
  nether(`fill ${X - 36} ${F} ${Z} ${END} ${F} ${Z} netherrack`);
  if (GAP) nether(`fill ${END - 14} ${F} ${Z} ${END - 12} ${F} ${Z} air`);
  nether(`fill ${SP.x - 3} ${F} ${Z - 3} ${SP.x + 3} ${F} ${Z + 3} nether_bricks`);
  nether(`setblock ${SP.x} ${SP.y} ${SP.z} spawner`);
  const walls = WALLS ? [...box(END), ...box(MID)] : [];
  for (const w of walls) nether(`setblock ${w.x} ${w.y} ${w.z} cobbled_deepslate`);
  nether(`kill @e[type=!player,x=${X},y=${F},z=${Z},distance=..70]`);
  await sleep(1000);
  nether(`tp ${name} ${END + 0.5} ${F + 1} ${Z + 0.5} -90 0`);
  await sleep(1500);
  cmd(`effect clear ${name}`);
  const kit = ['bow', 'arrow 32', 'iron_sword', WALLS || GAP ? 'iron_pickaxe' : 'wooden_pickaxe', 'gravel 5', 'mossy_cobblestone 2', 'cooked_beef 16', ...(WALLS ? ['cobbled_deepslate 15'] : GAP ? ['cobbled_deepslate 11'] : [])];
  for (const it of kit) cmd(`give ${name} ${it}`);
  cmd(`item replace entity ${name} armor.head with golden_helmet`);
  await sleep(2500);
  // The walls as the bot's own, as the reflexes record theirs (no such record in the code before).
  if (WALLS) {
    const own = await import('../../src/bot/ownWalls.js').catch(() => undefined);
    const { Vec3 } = await import('vec3');
    let noted = 0;
    for (const w of walls) {
      const v = new Vec3(w.x, w.y, w.z);
      if (bot.blockAt(v)?.name !== 'cobbled_deepslate') log.info(`wall block at ${v} is ${bot.blockAt(v)?.name}`);
      if (own) {
        own.noteOwnWall(bot, v);
        noted++;
      }
    }
    log.info(`walls: ${walls.length} blocks of cobbled deepslate in 2 boxes (at x ${END} and ${MID}), ${noted} recorded as the bot's own`);
  }
  const end = (code: number) => {
    clear();
    nether(`forceload remove ${X - 54} ${Z - 10} ${X + 52} ${Z + 10}`);
    cmd('difficulty easy');
    bot.quit();
    setTimeout(() => process.exit(code), 300);
  };
  const ours = (p: { x: number; y: number; z: number }) => p.x === SP.x && p.y === SP.y && p.z === SP.z;
  const spawners = bot.findBlocks({ matching: mcData.blocksByName.spawner!.id, maxDistance: 128, count: 4 }).filter((p) => !ours(p));
  const bricks = bot
    .findBlocks({ matching: mcData.blocksByName.nether_bricks!.id, maxDistance: 96, count: 4000 })
    .filter((p) => p.y >= F - 10 && !(Math.abs(p.x - SP.x) <= 3 && Math.abs(p.z - SP.z) <= 3 && p.y === F));
  if (spawners.length || bricks.length) {
    log.info(`NO VERDICT bridge-out: ${spawners.length} other spawners within 128 blocks, ${bricks.length} other nether bricks within 96 at y ${F - 10} or higher (${[...spawners, ...bricks].slice(0, 3).join(', ')})`);
    end(2);
    return;
  }
  const probe: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 600_000, log: () => {} };
  log.info(`bot at ${bot.entity.position.floored()} on ${bot.blockAt(bot.entity.position.offset(0, -0.5, 0))?.name}, ${fillerCount(probe)} blocks to build with`);
  let past = false;
  let lowest = bot.entity.position.y;
  let most = 0;
  let ac = new AbortController();
  // Until it stands PAST blocks past the old end: then the call is stopped.
  const watch = setInterval(() => {
    if (past) return;
    const p = bot.entity.position;
    lowest = Math.min(lowest, p.y);
    most = Math.max(most, fillerCount(probe));
    if (Math.floor(p.x) >= END + PAST && bot.entity.onGround && p.y >= F + 0.9 && p.y <= F + 2.1) {
      past = true;
      ac.abort(new Error('past the end'));
    }
  }, 250);
  const results: string[] = [];
  for (let i = 1; i <= CALLS && !past; i++) {
    ac = new AbortController();
    const ctx: SkillContext = {
      bot,
      mcData,
      signal: ac.signal,
      deadline: Date.now() + 54_000,
      log: (...m: unknown[]) => log.info(`  ${m.map(String).join(' ')}`),
    };
    const r = await killBlazes(ctx, 1).catch((e: Error) => `threw: ${e.message}`);
    bot.pathfinder?.stop();
    bot.clearControlStates();
    results.push(r);
    log.info(`call ${i}: ${r.slice(0, 200)}; at ${bot.entity.position.floored()}, ${fillerCount(probe)} blocks`);
    await sleep(1000);
  }
  clearInterval(watch);
  const fell = lowest < F - 3;
  const ok = past && !fell;
  log.info(
    `${ok ? 'PASS' : 'FAIL'} bridge-out${WALLS ? ' --walls' : ''}${GAP ? ' --gap' : ''}: ${past ? `bridged on ${PAST} past the old end` : `never ${PAST} past the old end`}${fell ? `, fell to y ${Math.floor(lowest)}` : ''}; most blocks carried ${most}; ${results.length} call(s); at ${bot.entity.position.floored()}`,
  );
  end(ok ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
