// A blaze rod 14 blocks off in a fortress, against a real server, no LLM. A blaze bench bot (job 1293,
// run 2) shot a blaze dead 21.6 blocks off; its rod lay at (-159993, 64, 90059). Its next call ran
// over for it: the walk took 20 s to get 2 blocks nearer, a second walk from (-159982, 64, 90051)
// planned for 10 s and found no step ("200 plans, the last timeout with 0 moves"), and the bot went
// on through the fortress. The rod went out of sight 4 minutes later, never picked up.
//
//   npm run test:rod-walk -- [--server-cmd server5/cmd.txt] [--secs 50]
//
// Needs that bench's ground: its Nether region file r.-313.175.mca (from the bench world, which is
// not in the repository) copied over the server's before it starts. Stands the bot where the second
// walk began, peaceful, with the bench's kit, drops a rod where that one lay, and calls fetchDrops
// for it as killBlazes did (within 1.5 blocks of where it lies), for --secs. Passes when the bot has
// the rod at the end of the call.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { countItem } from '../../src/bot/inventory.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { fetchDrops } from '../../src/skills/nether.js';
import { refreshScaffolding } from '../../src/bot/scaffold.js';
import pathfinderPkg from 'mineflayer-pathfinder';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({
  options: {
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    secs: { type: 'string', default: '50' },
    map: { type: 'boolean', default: false },
    plan: { type: 'boolean', default: false },
    events: { type: 'boolean', default: false },
  },
});
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const nether = (c: string) => cmd(`execute in minecraft:the_nether run ${c}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const START = { x: -159982, y: 64, z: 90051 };
const ROD = { x: -159993, y: 64, z: 90059 };
const SECS = Math.max(10, Number(values.secs) || 50);

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Rod${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd('difficulty peaceful');
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  nether(`forceload add ${START.x - 24} ${START.z - 24} ${START.x + 24} ${START.z + 24}`);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  nether(`tp ${name} ${START.x + 0.5} ${START.y} ${START.z + 0.5}`);
  await Promise.race([moved, sleep(15_000)]);
  await bot.waitForChunksToLoad();
  await sleep(3000);
  nether(`kill @e[type=item,x=${START.x},y=${START.y},z=${START.z},distance=..40]`);
  for (const it of ['diamond_pickaxe', 'stone_pickaxe', 'iron_sword', 'bow', 'arrow 57', 'netherrack 64', 'cobblestone 64', 'cooked_beef 24', 'shield', 'flint_and_steel', 'torch 16']) cmd(`give ${name} ${it}`);
  cmd(`item replace entity ${name} armor.head with golden_helmet`);
  cmd(`item replace entity ${name} armor.chest with iron_chestplate`);
  cmd(`item replace entity ${name} armor.legs with iron_leggings`);
  cmd(`item replace entity ${name} armor.feet with iron_boots`);
  nether(`tp ${name} ${START.x + 0.5} ${START.y} ${START.z + 0.5}`);
  await sleep(2500);
  const at = (p: { x: number; y: number; z: number }) => `(${Math.floor(p.x)}, ${Math.floor(p.y)}, ${Math.floor(p.z)})`;
  log.info(`bot at ${at(bot.entity.position)} on ${bot.blockAt(bot.entity.position.offset(0, -0.5, 0))?.name}; rod to (${ROD.x}, ${ROD.y}, ${ROD.z}) on ${bot.blockAt(new Vec3(ROD.x, ROD.y - 1, ROD.z))?.name}`);
  // The ground between, layer by layer, for the log: # solid, . air, ~ lava, other letters the
  // block's first letter.
  if (values.map) {
    const x0 = Math.min(START.x, ROD.x) - 3, x1 = Math.max(START.x, ROD.x) + 3;
    const z0 = Math.min(START.z, ROD.z) - 3, z1 = Math.max(START.z, ROD.z) + 3;
    for (let y = START.y + 4; y >= START.y - 6; y--) {
      const rows: string[] = [];
      for (let z = z0; z <= z1; z++) {
        let row = '';
        for (let x = x0; x <= x1; x++) {
          const b = bot.blockAt(new Vec3(x, y, z));
          const c = !b ? '?' : b.name === 'air' || b.name === 'cave_air' ? '.' : b.name === 'lava' ? '~' : b.name === 'netherrack' || b.name === 'nether_bricks' ? '#' : b.name[0]!;
          row += x === START.x && z === START.z ? (c === '.' ? 'S' : c.toUpperCase()) : x === ROD.x && z === ROD.z ? (c === '.' ? 'R' : c.toUpperCase()) : c;
        }
        rows.push(`z ${z}: ${row}`);
      }
      log.info(`map y ${y} (x ${x0}..${x1}):\n${rows.join('\n')}`);
    }
  }
  nether(`summon item ${ROD.x + 0.5} ${ROD.y + 1} ${ROD.z + 0.5} {Item:{id:"minecraft:blaze_rod",count:1}}`);
  await sleep(1500);
  const ctx: SkillContext = {
    bot,
    mcData,
    signal: new AbortController().signal,
    deadline: Date.now() + SECS * 1000,
    log: (...m: unknown[]) => log.info(`  ${m.map(String).join(' ')}`),
  };
  // One search of the pathfinder's own, as the walk starts it, for the log: what it finds.
  if (values.plan) {
    refreshScaffolding(bot, mcData);
    const goal = new pathfinderPkg.goals.GoalNear(ROD.x + 0.5, ROD.y, ROD.z + 0.5, 1);
    type R = { status: string; cost: number; visitedNodes: number; time: number; path: Array<{ x: number; y: number; z: number; toBreak: unknown[]; toPlace: unknown[] }> };
    const pf = bot.pathfinder as unknown as { getPathFromTo: (m: unknown, p: Vec3, g: unknown, o: object) => Generator<{ result: R }>; movements: { getNeighbors: (n: unknown) => Array<{ x: number; y: number; z: number; cost: number; toBreak: unknown[]; toPlace: unknown[] }> } };
    for (const t of [10_000]) {
      let r: R | undefined;
      for (const step of pf.getPathFromTo(pf.movements, bot.entity.position, goal, { timeout: t })) r = step.result;
      log.info(`plan (${t} ms): ${r!.status}, ${r!.path.length} moves, cost ${r!.cost?.toFixed(1)}, ${r!.visitedNodes} nodes, ${r!.time?.toFixed?.(0)} ms; ${r!.path.slice(0, 24).map((n) => `${n.x},${n.y},${n.z}${n.toBreak.length ? ` -${n.toBreak.length}` : ''}${n.toPlace.length ? ` +${n.toPlace.length}` : ''}`).join(' | ')}`);
    }
    // The start's own moves, and how long they take to find.
    const p0 = bot.entity.position.floored();
    const t1 = performance.now();
    const nb = pf.movements.getNeighbors({ x: p0.x, y: p0.y, z: p0.z, remainingBlocks: 128, hash: `${p0.x},${p0.y},${p0.z}` });
    log.info(`start moves (${(performance.now() - t1).toFixed(1)} ms): ${nb.map((n) => `${n.x - p0.x},${n.y - p0.y},${n.z - p0.z} c${n.cost.toFixed(1)}${n.toBreak.length ? ` -${n.toBreak.length}` : ''}${n.toPlace.length ? ` +${n.toPlace.length}` : ''}`).join(' | ')}`);
    const mv = pf.movements as Record<string, unknown>;
    log.info(`movements: ${['canDig', 'allow1by1towers', 'allowParkour', 'allowSprinting', 'maxDropDown', 'placeCost', 'digCost', 'infiniteLiquidDropdownDistance', 'allowFreeMotion'].map((k) => `${k}=${String(mv[k])}`).join(' ')}; scaffolding ${(mv.scafoldingBlocks as number[] | undefined)?.length ?? '?'} kinds`);
  }
  const trace = values.plan
    ? setInterval(() => {
        const p = bot.entity.position;
        const path = (bot.pathfinder as unknown as { path?: Array<{ x: number; y: number; z: number }> }).path ?? [];
        log.info(`  at (${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)})${bot.entity.onGround ? '' : ' in the air'}, path ${path.length}${path[0] ? ` next ${path[0].x},${path[0].y},${path[0].z}` : ''}${path.length ? ` last ${path.at(-1)!.x},${path.at(-1)!.y},${path.at(-1)!.z}` : ''}`);
      }, 1000)
    : undefined;
  // --events: each block that changes near the bot and each time the pathfinder starts over, with the
  // time, to see what sets the walk's searches going again.
  const tEv = Date.now();
  const onBlock = (a: { position: Vec3; name: string } | null, b: { name: string } | null) => {
    if (a && b && a.name !== b.name && a.position.distanceTo(bot.entity.position) < 16) log.info(`  +${((Date.now() - tEv) / 1000).toFixed(1)} s block ${at(a.position)} ${a.name} -> ${b.name}`);
  };
  const onReset = (why: string) => log.info(`  +${((Date.now() - tEv) / 1000).toFixed(1)} s path reset: ${why}`);
  if (values.events) {
    bot.on('blockUpdate', onBlock as never);
    bot.on('path_reset', onReset as never);
  }
  const t0 = Date.now();
  const got = await fetchDrops(ctx, new Vec3(ROD.x + 0.5, ROD.y + 1, ROD.z + 0.5), ['blaze_rod'], 1.5).catch((e: Error) => {
    log.info(`fetchDrops threw: ${e.message}`);
    return 0;
  });
  if (trace) clearInterval(trace);
  bot.removeListener('blockUpdate', onBlock as never);
  bot.removeListener('path_reset', onReset as never);
  bot.pathfinder?.stop();
  bot.clearControlStates();
  const have = countItem(bot, 'blaze_rod');
  const ok = have >= 1;
  log.info(`${ok ? 'PASS' : 'FAIL'} rod-walk: got ${got}, have ${have}, at ${at(bot.entity.position)} (${bot.entity.position.distanceTo(new Vec3(ROD.x + 0.5, ROD.y, ROD.z + 0.5)).toFixed(1)} blocks from the rod) after ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  nether(`kill @e[type=item,x=${START.x},y=${START.y},z=${START.z},distance=..40]`);
  nether(`forceload remove ${START.x - 24} ${START.z - 24} ${START.x + 24} ${START.z + 24}`);
  cmd('difficulty easy');
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
