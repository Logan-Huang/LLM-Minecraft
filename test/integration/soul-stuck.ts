// Off a soul sand floor in its own tunnels, toward a portal 267 blocks off, against a real server, no
// LLM (side run 10). Side run 10's bot, back for food with no pickaxe left, stood on soul sand where
// two one-wide tunnels it had dug through soul sand and soul soil met, open air a step to the south
// and below. In 10 minutes there 9 of its 12 travelTo calls moved it 0 blocks: each 20 s walk made
// some 390 plans ("the last partial with 16 moves"), the pathfinder started over for being stuck 5
// times, and the bot did not move.
// The soul sand it stood on was a floor one block thick over an open cave, and the way on was a step
// up onto the next soul sand. Its feet at 68.875, inside the top of the floor's own cell, the jump
// guard (see guardJumps in src/bot/edge.ts) measured drops from the floor's level, where under the
// step there is only the cave: every jump up the step was refused, the pathfinder let go of the keys,
// and the tunnel it fell back on was planned a block low, over the cave ("Nothing solid next to ...").
// Before the fix: 0 blocks in 2 calls; with it, 23.6.
//
//   npx tsx test/integration/soul-stuck.ts [--server-cmd server/cmd.txt] [--calls 2]
//
// The blocks round it (fixtures/soul10.json, from the world as saved 8 minutes into it) in a shell of
// netherrack at x/z 9200, no mobs spawning, its bag as it was (no pickaxe). travelTo toward the
// portal, as its turns called it, --calls times (55 s each). PASS if it ends 8 or more blocks nearer
// the portal than it started, alive.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { travelTo } from '../../src/skills/endgame.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({
  options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' }, calls: { type: 'string', default: '2' } },
});
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const inNether = (c: string) => fs.appendFileSync(cmdFile, `execute in minecraft:the_nether run ${c}\n`);
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fix = JSON.parse(fs.readFileSync(new URL('./fixtures/soul10.json', import.meta.url), 'utf8')) as {
  origin: [number, number, number];
  palette: Record<string, string>;
  layers: string[][];
};
const [ox, oy, oz] = fix.origin;
const X0 = 9200, Z0 = 9200, Y0 = oy;
const sx = fix.layers[0]![0]!.length, sy = fix.layers.length, sz = fix.layers[0]!.length;
/** Where a block of side run 10's world is put here. */
const here = (wx: number, wy: number, wz: number) => new Vec3(X0 + wx - ox, Y0 + wy - oy, Z0 + wz - oz);
const START = here(762743, 69, -600273); // its feet, on soul sand
const PORTAL = here(762603, 75, -600045); // where its travelTo calls went

function build(): void {
  inNether(`forceload add ${X0 - 8} ${Z0 - 8} ${X0 + sx + 8} ${Z0 + sz + 8}`);
  for (let y = -3; y < sy + 3; y++) inNether(`fill ${X0 - 3} ${Y0 + y} ${Z0 - 3} ${X0 + sx + 2} ${Y0 + y} ${Z0 + sz + 2} netherrack`);
  // Row by row, runs of one block as one fill; lava last, so nothing flows while it is built.
  for (const pass of ['solid', 'lava']) {
    for (let y = 0; y < sy; y++) {
      for (let z = 0; z < sz; z++) {
        const row = fix.layers[y]![z]!;
        for (let x = 0; x < sx; ) {
          let e = x;
          while (e + 1 < sx && row[e + 1] === row[x]) e++;
          const block = fix.palette[row[x]!]!;
          if ((pass === 'lava') === block.startsWith('lava') && block !== 'netherrack') {
            inNether(`fill ${X0 + x} ${Y0 + y} ${Z0 + z} ${X0 + e} ${Y0 + y} ${Z0 + z} ${block}`);
          }
          x = e + 1;
        }
      }
    }
  }
  inNether(`kill @e[type=!player,x=${X0 + 20},y=${Y0 + 15},z=${Z0 + 20},distance=..48]`);
}

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Soul${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd('gamerule spawn_mobs false');
  cmd(`gamemode survival ${name}`);
  build();
  await sleep(3000);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  inNether(`tp ${name} ${START.x + 0.5} ${START.y} ${START.z + 0.4}`);
  await Promise.race([moved, sleep(8000)]);
  cmd(`clear ${name}`);
  cmd(`effect clear ${name}`);
  const bag = ['netherrack 278', 'cobblestone 157', 'nether_bricks 63', 'soul_sand 55', 'soul_soil 39', 'lapis_lazuli 10', 'leather 9', 'basalt 6', 'gravel 5', 'raw_copper 4', 'feather 3', 'quartz 3', 'nether_brick_fence 3', 'beef 2', 'egg 2', 'stone_sword', 'oak_planks', 'stone_axe', 'crafting_table', 'iron_chestplate', 'shield'];
  for (const item of bag) cmd(`give ${name} ${item}`);
  cmd(`effect give ${name} instant_health 1 10`);
  await bot.waitForChunksToLoad();
  await sleep(2500);
  const chest = bot.inventory.items().find((i) => i.name === 'iron_chestplate');
  if (chest) await bot.equip(chest, 'torso').catch(() => {});
  const shield = bot.inventory.items().find((i) => i.name === 'shield');
  if (shield) await bot.equip(shield, 'off-hand').catch(() => {});
  const p0 = bot.entity.position.clone();
  const flat = (p: Vec3) => Math.hypot(p.x - PORTAL.x, p.z - PORTAL.z);
  log.info(`at ${p0} (start ${START}), on ${bot.blockAt(p0)?.name}/${bot.blockAt(p0.offset(0, -0.5, 0))?.name}, ${flat(p0).toFixed(0)} blocks across from the portal spot ${PORTAL}`);
  let died = false;
  bot.once('death', () => {
    died = true;
  });
  const t0 = Date.now();
  const results: string[] = [];
  for (let i = 0; i < Number(values.calls); i++) {
    const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 55_000, log: (m) => log.info(`  ${m}`) };
    try {
      results.push(await travelTo(ctx, PORTAL.x, PORTAL.y, PORTAL.z));
    } catch (err) {
      results.push(`threw: ${(err as Error).message}`);
    }
    log.info(`call ${i + 1}: ${results.at(-1)!.slice(0, 300)}; at ${bot.entity.position.floored()}`);
    if (died) break;
  }
  const gain = flat(p0) - flat(bot.entity.position);
  const ok = !died && gain >= 8;
  log.info(`${ok ? 'PASS' : 'FAIL'} soul sand: ${gain.toFixed(1)} blocks nearer the portal in ${results.length} call(s), ${((Date.now() - t0) / 1000).toFixed(0)} s; at ${bot.entity.position.floored()} from ${p0.floored()}, health ${bot.health.toFixed(1)}${died ? ', died' : ''}`);
  cmd(`forceload remove all`);
  bot.quit();
  await sleep(500);
  process.exit(ok ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
