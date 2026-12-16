// Filling a bucket from water far down in caves, against a real server, no LLM (recording 85): on
// the surface at y 94 to 103, with the nearest water 40 to 50 blocks down in caves, every walk to it
// ended "Took to long to decide path to goal!" (the pathfinder's search, given 10 s, did not finish
// planning the whole way), each pool was marked out of reach, and three calls in a row failed.
//
//   npm run test:water-deep -- [--server-cmd server/cmd.txt] [--calls 3] [--at=-620,103,734] [--think ms]
//
// Nothing is built: the bot starts at the given spot (by default where recording 85's bot stood at
// 16:44:20, its first such failure) in the world as generated from the seed (12345, the same rock,
// caves and water as the recording's where the server has not been before), on peaceful at noon,
// with an iron pickaxe, a bucket, 32 cobblestone and food. Calls fillBucket('water') up to --calls
// times, 60 s each (a turn's time); passes when the bucket is full of water within them. With no
// water within 48 blocks, no verdict (exit 2).

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import type { Block } from 'prismarine-block';
import type { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { countItem } from '../../src/bot/inventory.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { SkillRegistry } from '../../src/skills/registry.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' }, calls: { type: 'string', default: '3' }, think: { type: 'string' }, at: { type: 'string', default: '-620,103,734' } } });
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const at = values.at!.split(',').map(Number);
if (at.length !== 3 || at.some((v) => !Number.isFinite(v))) {
  console.error('--at takes x,y,z (e.g. --at=-620,103,734)');
  process.exit(2);
}
const [X, Y, Z] = at.map(Math.floor) as [number, number, number];
const calls = Math.max(1, Number(values.calls) || 3);
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const W = 64;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Deep${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  // --think ms: the pathfinder's search time (the bot's own is 10 s). A recording's machine is busier
  // (the server, the bot and the camera's renderer at once), and a search there covers less ground in
  // its time: the same spot that timed out in the recording can plan in time here.
  if (values.think) bot.pathfinder.thinkTimeout = Math.max(500, Number(values.think) || 10_000);
  cmd(`forceload add ${X - W} ${Z - W} ${X + W} ${Z + W}`);
  cmd('difficulty peaceful');
  cmd('time set noon');
  await sleep(8000);
  // Room for the bot where it stood (air already, on the surface).
  cmd(`fill ${X} ${Y} ${Z} ${X} ${Y + 1} ${Z} air`);
  cmd(`kill @e[type=!player,x=${X},y=${Y},z=${Z},distance=..60]`);
  cmd(`gamemode survival ${name}`);
  await sleep(1500);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${X + 0.5} ${Y} ${Z + 0.5}`);
  await Promise.race([moved, sleep(5000)]);
  await sleep(2500);
  cmd(`clear ${name}`);
  cmd(`effect clear ${name}`);
  await sleep(300);
  for (const [item, n] of [['iron_pickaxe', 1], ['bucket', 1], ['cobblestone', 32], ['cooked_porkchop', 8]] as const) cmd(`give ${name} ${item} ${n}`);
  await sleep(1500);
  const water = mcData.blocksByName.water!.id;
  const me = bot.entity.position.clone();
  const found: Vec3[] = bot.findBlocks({ matching: (b: Block) => b.type === water && Number(b.getProperties().level ?? b.metadata) === 0, maxDistance: 48, count: 400 });
  const nearest = found.sort((a, b) => a.distanceTo(me) - b.distanceTo(me))[0];
  const sky = (q: Vec3) => {
    for (let y = q.y + 1; y < 320; y++) {
      const n = bot.blockAt(q.offset(0, y - q.y, 0))?.name;
      if (n === undefined) return true;
      if (n !== 'air' && n !== 'water') return false;
    }
    return true;
  };
  const open = found.filter(sky).length;
  log.info(`bot at ${me.floored()}, ${found.length} water sources within 48 (${open} open to the sky); nearest ${nearest ? `${nearest} (${nearest.distanceTo(me).toFixed(0)} off, ${me.y - nearest.y} down)` : 'none'}`);
  if (!nearest) {
    log.info('NO VERDICT water-deep: no water source within 48');
    cmd('difficulty easy');
    cmd(`forceload remove ${X - W} ${Z - W} ${X + W} ${Z + W}`);
    bot.quit();
    setTimeout(() => process.exit(2), 300);
    return;
  }
  const skill = new SkillRegistry().get('fillBucket')!;
  const t0 = Date.now();
  const results: string[] = [];
  for (let i = 0; i < calls && countItem(bot, 'water_bucket') === 0; i++) {
    const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 60_000, log: (m) => log.info(`  ${m}`) };
    let result: string;
    try {
      result = String(await skill.run(ctx, 'water'));
    } catch (err) {
      result = `threw: ${(err as Error).message}`;
    }
    results.push(result);
    const p = bot.entity.position.floored();
    log.info(`call ${i + 1}: ${result.slice(0, 320)} | at ${p} (${p.x - X}, ${p.y - Y}, ${p.z - Z})`);
  }
  const full = countItem(bot, 'water_bucket') > 0;
  const p = bot.entity.position.floored();
  log.info(`${full ? 'PASS' : 'FAIL'} water-deep: ${full ? 'filled the bucket' : 'bucket still empty'} in ${results.length} call(s), ${((Date.now() - t0) / 1000).toFixed(0)} s; health ${bot.health.toFixed(0)}; at ${p} (${p.x - X}, ${p.y - Y}, ${p.z - Z} from the start)`);
  cmd(`clear ${name}`);
  cmd('difficulty easy');
  cmd(`forceload remove ${X - W} ${Z - W} ${X + W} ${Z + W}`);
  bot.quit();
  setTimeout(() => process.exit(full ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
