// Filling the bucket from lava 30 blocks off through deepslate, against a real server, no LLM
// (recording 85): deep down for obsidian with lava in sight across the rock, each walk to it ended
// "Took to long to decide path to goal!" (the pathfinder's search, given 10 s, weighing every
// deepslate block on the way), the call gave up on lava, and the next turns tunnelled 32 blocks on.
//
//   npm run test:lava-far -- [--server-cmd server/cmd.txt] [--calls 3] [--dist 30] [--at x,y,z] [--think ms]
//
// Under x/z 8300, at y -54: deepslate 97 by 97 blocks and 17 high round the bot (no other lava
// within 48 blocks), with a one-by-two cell for the bot in the middle and, --dist blocks east, a pool
// of 9 lava sources with two blocks of air over it and a block of air round it. Calls fetchLava (as
// makeObsidian does) up to --calls times, 60 s each; passes when the bucket is full of lava within
// them, no call gave up on the lava first ("No lava to fill the bucket with": in a game that sends the
// planner off elsewhere, as recording 85's tunnelled 32 blocks on, twice) and the bot was never in
// lava. With other lava that the skill would go for (a source with air
// over it, within 64) nearer than --dist + 8 blocks, no verdict (exit 2).
//
// With --at x,y,z (e.g. --at=-503,-54,914, where recording 85's bot stood), nothing is built: the bot
// starts in a cell cut at that spot in the world as generated (the same seed, 12345, so the same rock
// and lava as the recording's, where the server has not been before), on peaceful, and the nearest
// lava there is whatever it is; with no lava source within 64, no verdict.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { createAgentBot } from '../../src/bot/createBot.js';
import { countItem } from '../../src/bot/inventory.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { fetchLava } from '../../src/skills/progression.js';
import type { SkillContext } from '../../src/skills/types.js';
import type { Block } from 'prismarine-block';
import type { Vec3 } from 'vec3';

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' }, calls: { type: 'string', default: '3' }, dist: { type: 'string', default: '30' }, think: { type: 'string' }, at: { type: 'string' } } });
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const at = values.at?.split(',').map(Number);
if (at && (at.length !== 3 || at.some((v) => !Number.isFinite(v)))) {
  console.error('--at takes x,y,z (e.g. --at=-503,-54,914)');
  process.exit(2);
}
const [X, Y, Z] = at ? at.map(Math.floor) as [number, number, number] : [8300, -54, 8300];
const W = at ? 64 : 48; // the forceloaded half-width
const calls = Math.max(1, Number(values.calls) || 3);
const D = Math.min(44, Math.max(4, Number(values.dist) || 30));

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Lava${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  // --think ms: the pathfinder's search time (the bot's own is 10 s). A recording's machine is busier
  // (the server, the bot and the camera's renderer at once), and a search there covers less ground in
  // its time: the same spot that timed out in the recording can plan in time here.
  if (values.think) bot.pathfinder.thinkTimeout = Math.max(500, Number(values.think) || 10_000);
  const r = (x: number, y: number, z: number) => `${X + x} ${Y + y} ${Z + z}`;
  cmd(`forceload add ${X - W} ${Z - W} ${X + W} ${Z + W}`);
  await sleep(at ? 8000 : 1500);
  if (!at) {
    // In slabs of 19 rows (97 * 17 * 19 blocks, under the fill command's 32768).
    for (let z = -48; z <= 48; z += 19) cmd(`fill ${r(-48, -8, z)} ${r(48, 8, Math.min(48, z + 18))} deepslate`);
    // The pool, D blocks east, in a pocket: a block of air round it and two over it.
    cmd(`fill ${r(D - 1, 0, -2)} ${r(D + 3, 1, 2)} air`);
    cmd(`fill ${r(D, -1, -1)} ${r(D + 2, -1, 1)} lava`);
  } else cmd('difficulty peaceful');
  // The bot's cell.
  cmd(`fill ${r(0, 0, 0)} ${r(0, 1, 0)} air`);
  cmd(`kill @e[type=!player,x=${X},y=${Y},z=${Z},distance=..60]`);
  cmd(`gamemode survival ${name}`);
  await sleep(3000);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${X + 0.5} ${Y} ${Z + 0.5} -90 0`);
  await Promise.race([moved, sleep(5000)]);
  await sleep(2500);
  cmd(`clear ${name}`);
  cmd(`effect clear ${name}`);
  await sleep(300);
  for (const [item, n] of [['diamond_pickaxe', 1], ['bucket', 1], ['cooked_porkchop', 8], ['torch', 16]] as const) cmd(`give ${name} ${item} ${n}`);
  await sleep(1500);
  const lava = mcData.blocksByName.lava!.id;
  // The sources fetchLava picks from (still lava with air over it, within 64), as it finds them.
  const me = bot.entity.position;
  const found: Vec3[] = bot.findBlocks({
    matching: (b: Block) => b.type === lava && Number(b.getProperties().level ?? b.metadata) === 0,
    useExtraInfo: (b: Block) => ['air', 'cave_air'].includes(bot.blockAt(b.position.offset(0, 1, 0))?.name ?? ''),
    maxDistance: 64,
    count: 80,
  });
  const inPool = (q: Vec3) => q.y === Y - 1 && q.x >= X + D && q.x <= X + D + 2 && Math.abs(q.z - Z) <= 1;
  const pool = found.filter(inPool).length;
  const other = found.filter((q) => !inPool(q)).sort((a, b) => a.distanceTo(me) - b.distanceTo(me))[0];
  if (at) log.info(`bot at ${me.floored()}, ${found.length} lava sources with air over them within 64; nearest ${other ? `${other} (${other.distanceTo(me).toFixed(0)} off)` : 'none'}`);
  else log.info(`bot at ${me.floored()}, ${pool} of the pool's 9 sources found (${D} east); nearest other lava ${other ? `${other} (${other.distanceTo(me).toFixed(0)} off)` : 'none within 64'}`);
  if (at ? !other : pool !== 9 || (other && other.distanceTo(me) < D + 8)) {
    log.info(`NO VERDICT lava-far: ${at ? 'no lava source within 64' : `${pool} of the pool's 9 sources found; other lava ${other ? `${other.distanceTo(me).toFixed(0)} blocks off` : 'none'}`}`);
    if (at) cmd('difficulty easy');
    cmd(`forceload remove ${X - W} ${Z - W} ${X + W} ${Z + W}`);
    bot.quit();
    setTimeout(() => process.exit(2), 300);
    return;
  }
  let burnt = '';
  const watch = setInterval(() => {
    const p = bot.entity.position;
    for (const dx of [-0.3, 0.3]) for (const dz of [-0.3, 0.3]) for (const dy of [0.1, 1.5]) {
      if (!burnt && bot.blockAt(p.offset(dx, dy, dz))?.name === 'lava') burnt = `in lava at ${p.floored()} (health ${bot.health.toFixed(0)})`;
    }
  }, 50);
  const results: string[] = [];
  const t0 = Date.now();
  for (let i = 0; i < calls && countItem(bot, 'lava_bucket') === 0 && !burnt; i++) {
    const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 60_000, log: (m) => log.info(`  ${m}`) };
    let result: string;
    try {
      result = await fetchLava(ctx);
    } catch (err) {
      result = `threw: ${(err as Error).message}`;
    }
    results.push(result);
    const at = bot.entity.position.floored();
    log.info(`call ${i + 1}: ${result.slice(0, 300)} | at ${at.x - X}, ${at.y - Y}, ${at.z - Z}`);
  }
  clearInterval(watch);
  const full = countItem(bot, 'lava_bucket') > 0;
  const gaveUp = results.filter((r) => /No lava to fill the bucket/.test(r)).length;
  const ok = full && !burnt && !gaveUp;
  const p = bot.entity.position.floored();
  log.info(
    `${ok ? 'PASS' : 'FAIL'} lava-far: ${full ? 'filled the bucket' : 'bucket still empty'} in ${results.length} call(s), ${((Date.now() - t0) / 1000).toFixed(0)} s${gaveUp ? `, ${gaveUp} of them giving up on the lava` : ''}; ${burnt || 'never in lava'}; at ${p.x - X}, ${p.y - Y}, ${p.z - Z} from the bot's cell${at ? '' : ` (the pool ${D} east)`}`,
  );
  cmd(`clear ${name}`);
  if (at) cmd('difficulty easy');
  cmd(`forceload remove ${X - W} ${Z - W} ${X + W} ${Z + W}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
