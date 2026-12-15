// A walk to a blaze spawner cut short by a reflex, against a real server, no LLM: killBlazes is
// called three times, the first two stopped 4 s in (as the hide reflex stops an action), and the
// third should still walk to the spawner. A walk stopped that way was counted as the spawner out of
// reach, two such stops passing it over for 5 minutes: a bench bot whose walks to a fortress's two
// spawners were stopped again and again by magma cubes and perch walls passed each over in turn,
// spent about 5 minutes walking on through the fortress saying "no spawner in sight" with both
// known, and ended its 20 turns with no rods.
//
//   npx tsx test/integration/spawner-abort.ts [--server-cmd server/cmd.txt]
//
// In the Nether at x -8800, z -8800: a floor of nether bricks at y 100, 3 wide and 70 long (east), a
// blaze spawner that never spawns (MaxNearbyEntities 0) at its west end, and the bot 60 blocks east of
// it with a bow, arrows, a sword, a pickaxe, blocks and food. Peaceful, so nothing else spawns there.
// Passes when each of the three calls walks to that spawner; the third on the code before said no
// spawner was in sight. With another spawner within 128 blocks (a fortress of the world's own: at x
// 8800 one drew the first calls away) it gives no verdict and exits 2.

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
const X = -8800, Z = -8800, F = 100;
// Each of the first two calls is stopped this long in: the bot, walking 4 to 6 blocks a second, is
// still 20 or more blocks from the spawner then (stopped at 6 s, one walk of the code before ended 9
// blocks off, near enough that it was no miss).
const STOP_MS = 4000;
const SPAWNER = `spawner{SpawnData:{entity:{id:"minecraft:blaze"}},MaxNearbyEntities:0s}`;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Cut${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd('difficulty peaceful');
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`effect give ${name} slow_falling 20 0 true`);
  nether(`forceload add ${X - 8} ${Z - 8} ${X + 72} ${Z + 8}`);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  nether(`tp ${name} ${X + 60} ${F + 10} ${Z}`);
  await Promise.race([moved, sleep(15_000)]);
  await bot.waitForChunksToLoad();
  await sleep(3000);
  const box = `${X - 6} ${F - 3} ${Z - 6} ${X + 68} ${F + 10} ${Z + 6}`;
  nether(`fill ${box} air`);
  nether(`fill ${X - 4} ${F - 2} ${Z - 1} ${X + 66} ${F - 2} ${Z + 1} netherrack`);
  nether(`fill ${X - 4} ${F - 1} ${Z - 1} ${X + 66} ${F - 1} ${Z + 1} nether_bricks`);
  nether(`setblock ${X} ${F} ${Z} ${SPAWNER}`);
  nether(`kill @e[type=!player,x=${X + 30},y=${F},z=${Z},distance=..60]`);
  await sleep(1000);
  nether(`tp ${name} ${X + 60.5} ${F} ${Z + 0.5}`);
  await sleep(1500);
  cmd(`effect clear ${name}`);
  for (const it of ['bow', 'arrow 64', 'iron_sword', 'diamond_pickaxe', 'cobblestone 64', 'cooked_beef 16']) cmd(`give ${name} ${it}`);
  cmd(`item replace entity ${name} armor.head with golden_helmet`);
  await sleep(2500);
  const spawnerId = mcData.blocksByName.spawner!.id;
  const others = bot.findBlocks({ matching: spawnerId, maxDistance: 128, count: 8 }).filter((p) => !(p.x === X && p.y === F && p.z === Z));
  if (others.length > 0) {
    log.info(`NO VERDICT spawner-abort: other spawners within 128 blocks: ${others.map((p) => p.toString()).join(', ')}`);
    nether(`fill ${box} air`);
    nether(`forceload remove ${X - 8} ${Z - 8} ${X + 72} ${Z + 8}`);
    cmd('difficulty easy');
    bot.quit();
    setTimeout(() => process.exit(2), 300);
    return;
  }
  const lines: string[][] = [];
  const call = async (stopAfter?: number): Promise<string> => {
    const ac = new AbortController();
    const said: string[] = [];
    lines.push(said);
    const ctx: SkillContext = {
      bot,
      mcData,
      signal: ac.signal,
      deadline: Date.now() + 40_000,
      log: (...m: unknown[]) => {
        said.push(m.map(String).join(' '));
        log.info(`  ${m.map(String).join(' ')}`);
      },
    };
    const t = stopAfter ? setTimeout(() => ac.abort(new Error('Interrupted by reflex: a test stop')), stopAfter) : undefined;
    try {
      return await killBlazes(ctx, 1);
    } catch (e) {
      return `threw: ${(e as Error).message}`;
    } finally {
      if (t) clearTimeout(t);
      bot.pathfinder?.stop();
      bot.clearControlStates();
    }
  };
  const r1 = await call(STOP_MS);
  log.info(`call 1 (stopped at ${STOP_MS / 1000} s): ${r1.slice(0, 160)}; at ${bot.entity.position.floored()}`);
  await sleep(1500);
  const r2 = await call(STOP_MS);
  log.info(`call 2 (stopped at ${STOP_MS / 1000} s): ${r2.slice(0, 160)}; at ${bot.entity.position.floored()}`);
  await sleep(1500);
  const r3 = await call(10_000);
  const ours = [`to the spawner at (${X}, ${F}, ${Z})`, `waiting by the spawner at (${X}, ${F}, ${Z})`];
  const went = lines.map((said) => said.some((l) => ours.some((o) => l.startsWith(o))));
  const third = lines[2] ?? [];
  const toSpawner = went[2] === true;
  const none = third.some((l) => /no spawner in sight/.test(l));
  const ok = went.every(Boolean) && !none;
  log.info(
    `${ok ? 'PASS' : 'FAIL'} spawner-abort: calls to the spawner ${went.map((w) => (w ? 'yes' : 'no')).join('/')}; the third ${toSpawner ? 'went to the spawner' : none ? 'said no spawner was in sight' : 'did neither'} (${third.slice(0, 3).join(' / ').slice(0, 200)}); ${r3.slice(0, 160)}; at ${bot.entity.position.floored()}, ${Math.round(bot.entity.position.distanceTo(bot.entity.position.clone().set(X, F, Z)))} blocks from the spawner`,
  );
  nether(`fill ${box} air`);
  nether(`forceload remove ${X - 8} ${Z - 8} ${X + 72} ${Z + 8}`);
  cmd('difficulty easy');
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
