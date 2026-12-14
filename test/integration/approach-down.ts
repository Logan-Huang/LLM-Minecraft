// Getting from a perch over a drop to a fortress floor below it, in the Nether, against a real server,
// no LLM: approach() asked to stand on a floor 10 blocks east and 7 blocks down. Recording 62's bot
// stood on a one-wide perch over a 19-block drop, 7 blocks over the floors of a fortress, with 18
// nether wart blocks and nothing else to build with: its legs stopped at "a gap ahead" every way, call
// after call, and it gave up the floors each time.
//
//   npx tsx test/integration/approach-down.ts [--server-cmd server/cmd.txt] [--blocks 18] [--kind nether_wart_block]
//
// --blocks, --kind: what it carries to build with (the default is recording 62's bag).
//
// In the Nether at x/z 2600: netherrack ground at y 70, a walkway of netherrack one block wide at
// y 89 (x 2600, z 2598 to 2602) with air under it, and a fortress floor of nether bricks at y 82 from
// x 2610 to 2628 (z 2599 to 2601). Air over all of it.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { approach } from '../../src/skills/nether.js';
import { gotoGoal } from '../../src/skills/helpers.js';
import pathfinderPkg from 'mineflayer-pathfinder';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({
  options: {
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    blocks: { type: 'string', default: '18' },
    kind: { type: 'string', default: 'nether_wart_block' },
  },
});
const BLOCKS = Number(values.blocks);
const KIND = values.kind!;
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const nether = (c: string) => cmd(`execute in minecraft:the_nether run ${c}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const { goals } = pathfinderPkg;
const X = 2600, Z = 2600, GROUND = 70, PERCH = 89, FLOOR = 82, NEAR = 10, FAR = 28;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Appr${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd('difficulty peaceful');
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`effect give ${name} slow_falling 30 0 true`);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  nether(`tp ${name} ${X} 110 ${Z}`);
  await Promise.race([moved, sleep(15_000)]);
  await bot.waitForChunksToLoad();
  await sleep(3000);
  const box = `${X - 8} ${GROUND} ${Z - 8} ${X + FAR + 4} ${PERCH + 12} ${Z + 8}`;
  nether(`fill ${box} air`);
  nether(`fill ${X - 8} ${GROUND} ${Z - 8} ${X + FAR + 4} ${GROUND} ${Z + 8} netherrack`);
  nether(`fill ${X} ${PERCH} ${Z - 2} ${X} ${PERCH} ${Z + 2} netherrack`);
  nether(`fill ${X + NEAR} ${FLOOR} ${Z - 1} ${X + FAR} ${FLOOR} ${Z + 1} nether_bricks`);
  await sleep(1500);
  nether(`tp ${name} ${X + 0.5} ${PERCH + 1} ${Z + 0.5}`);
  await sleep(2000);
  cmd(`effect clear ${name}`);
  cmd(`give ${name} diamond_pickaxe`);
  if (BLOCKS > 0) cmd(`give ${name} ${KIND} ${BLOCKS}`);
  await sleep(1500);
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 120_000, log: (m) => log.info(`  ${m}`) };
  const f = bot.entity.position;
  log.info(`at ${f.x.toFixed(2)}, ${f.y.toFixed(2)}, ${f.z.toFixed(2)} on ${bot.blockAt(f.floored().offset(0, -1, 0))?.name}, ground ${bot.entity.onGround}; ${BLOCKS} ${KIND}`);
  const hp0 = bot.health;
  const t0 = Date.now();
  // Where it went, for a fall or a stall: a line each time the feet move half a block or more.
  let last = bot.entity.position.clone();
  const trace = setInterval(() => {
    const p = bot.entity.position;
    if (p.distanceTo(last) >= 0.5) {
      const c = bot.controlState;
      const keys = (['forward', 'back', 'left', 'right', 'jump', 'sneak', 'sprint'] as const).filter((k) => c[k]).join('+');
      log.debug(`at ${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)} health ${bot.health} ground ${bot.entity.onGround} keys ${keys || '-'} path ${bot.pathfinder.isMoving() ? 'moving' : '-'}`);
      last = p.clone();
    }
  }, 50);
  const target = new Vec3(X + NEAR, FLOOR, Z);
  let reached = false;
  let err = '';
  try {
    reached = await approach(ctx, target, { stand: true });
    // Up on its level and near (what approach promises): onto the floor itself, as the caller walks on.
    if (reached) await gotoGoal(ctx, new goals.GoalBlock(target.x + 1, FLOOR + 1, target.z), 15_000);
  } catch (e) {
    err = (e as Error).message;
  }
  await sleep(1000);
  clearInterval(trace);
  const p = bot.entity.position;
  const onFloor = Math.abs(p.y - (FLOOR + 1)) < 0.6 && p.x >= X + NEAR - 1.5 && p.x <= X + FAR + 1 && Math.abs(p.z - Z - 0.5) <= 2.5;
  const ok = reached && onFloor && bot.health >= hp0 && !err;
  log.info(
    `${ok ? 'PASS' : 'FAIL'} approach-down: ${reached ? 'reached' : 'not reached'} in ${((Date.now() - t0) / 1000).toFixed(1)} s, feet at ${p.x.toFixed(1)}, ${p.y.toFixed(2)}, ${p.z.toFixed(1)} (${onFloor ? 'on' : 'not on'} the floor), health ${hp0} → ${bot.health}, ${BLOCKS} ${KIND} given${err ? `, threw: ${err}` : ''}`,
  );
  nether(`fill ${box} air`);
  cmd('difficulty easy');
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
