// Home to the portal along its own tunnels in the Nether, against a real server, no LLM: recording 83's
// bot, sent back for arrows 650 blocks from its portal, went straight there in 10 calls, digging
// some 600 netherrack, and used up every pickaxe it had or made on the way (it came out at its
// portal at y -54 with no pickaxe and no wood); for its last 250 blocks it went 3 to 8 blocks beside
// and 12 to 18 under its own bridge from the way out.
// The test, a stand-in for that: a block of solid netherrack, a landing (the portal's place) in it,
// and an L of tunnel two high from the landing, 80 blocks east and 80 north. The bot, with a stone
// pickaxe, 16 netherrack and nothing to make another pickaxe from, walks out along the tunnel from
// the landing (its trail), and travelTo is called back to the landing up to three times, 55 s
// each: 113 blocks in a straight line, 160 along the tunnel. No reflexes.
//   PASS if the bot gets within 4 blocks of the landing having broken 10 blocks or fewer.
//   npx tsx test/integration/trail-home.ts --server-cmd server4/cmd.txt [--x 12800 --z -9000]
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import mineflayerPathfinder from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { gotoGoal } from '../../src/skills/helpers.js';
import { travelTo } from '../../src/skills/endgame.js';
import type { SkillContext } from '../../src/skills/types.js';

const { goals } = mineflayerPathfinder;
const { values } = parseArgs({
  options: {
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    x: { type: 'string', default: String(12800 + 128 * Math.floor(Math.random() * 30)) },
    z: { type: 'string', default: '-9000' },
    arm: { type: 'string', default: '80' },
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
const X = Number(values.x), Z = Number(values.z), ARM = Number(values.arm);
const FLOOR = 50; // the tunnel's floor is at y 49, the bot's feet at y 50
const W = X - 8, E = X + ARM + 8, N = Z - ARM - 8, S = Z + 8; // the block of rock

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Home${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`effect give ${name} slow_falling 30 0 true`);
  cmd(`effect give ${name} fire_resistance 900 0 true`);
  cmd(`effect give ${name} resistance 900 4 true`);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  nether(`tp ${name} ${X + ARM / 2} 100 ${Z - ARM / 2}`);
  await Promise.race([moved, sleep(15_000)]);
  await bot.waitForChunksToLoad();
  await sleep(4000);
  // The block of netherrack (fills are capped at 32,768 blocks), the landing and the L of tunnel.
  for (let z = N; z <= S; z += 11) nether(`fill ${W} 38 ${z} ${E} 66 ${Math.min(z + 10, S)} netherrack`);
  await sleep(2000);
  nether(`fill ${X - 2} ${FLOOR} ${Z - 2} ${X + 2} ${FLOOR + 2} ${Z + 2} air`);
  nether(`fill ${X} ${FLOOR} ${Z} ${X + ARM} ${FLOOR + 1} ${Z} air`);
  nether(`fill ${X + ARM} ${FLOOR} ${Z - ARM} ${X + ARM} ${FLOOR + 1} ${Z} air`);
  nether(`kill @e[type=!player,x=${W},y=38,z=${N},dx=${E - W},dy=28,dz=${S - N}]`);
  nether(`tp ${name} ${X + 0.5} ${FLOOR} ${Z + 0.5} -90 0`);
  await sleep(3000);
  cmd(`give ${name} stone_pickaxe`);
  cmd(`give ${name} netherrack 16`);
  cmd(`item replace entity ${name} armor.head with golden_helmet`);
  await sleep(1000);
  const landing = new Vec3(X + 0.5, FLOOR, Z + 0.5);
  const rel = (p: Vec3) => `${(p.x - X).toFixed(1)},${p.y.toFixed(1)},${(p.z - Z).toFixed(1)}`;
  // Out along the tunnel, as the bot came: its trail. No digging on the way out.
  const moves = bot.pathfinder.movements as unknown as { canDig: boolean };
  moves.canDig = false;
  const ctx0: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 120_000, log: () => {} };
  for (const [dx, dz] of [[ARM, 0], [ARM, -ARM]] as const) {
    await gotoGoal(ctx0, new goals.GoalBlock(X + dx, FLOOR, Z + dz), 50_000).catch((e: Error) => log.info(`  walk out: ${e.message}`));
  }
  moves.canDig = true;
  const out = bot.entity.position.clone();
  log.info(`out at the tunnel's end: ${rel(out)}, ${out.distanceTo(landing).toFixed(1)} from the landing`);
  if (out.distanceTo(new Vec3(X + ARM + 0.5, FLOOR, Z - ARM + 0.5)) > 3) {
    log.info(`NO VERDICT trail-home: the walk out did not get to the end of the tunnel`);
    bot.quit();
    setTimeout(() => process.exit(2), 300);
    return;
  }
  nether(`kill @e[type=!player,x=${W},y=38,z=${N},dx=${E - W},dy=28,dz=${S - N}]`);
  // Blocks of the rock broken, by any means (the tunnel's own digs too), and the pickaxe's wear.
  let dug = 0;
  bot.on('blockUpdate', (old, now) => {
    if (old?.name === 'netherrack' && now && /air$/.test(now.name)) dug++;
  });
  let deaths = 0;
  bot.on('death', () => {
    deaths++;
  });
  const pickUses = () => {
    const p = bot.inventory.items().find((i) => i.name.endsWith('_pickaxe'));
    return p ? `${p.name} ${p.maxDurability - (p.durabilityUsed ?? 0)} uses left` : 'no pickaxe';
  };
  const t0 = Date.now();
  for (let call = 1; call <= 3 && !deaths; call++) {
    const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 55_000, log: () => {} };
    const started = Date.now();
    const r = await travelTo(ctx, landing.x, landing.y, landing.z).catch((e: Error) => `threw: ${e.message}`);
    log.info(`  travelTo ${call} (${((Date.now() - started) / 1000).toFixed(1)} s): at ${rel(bot.entity.position)}, ${dug} blocks broken, ${pickUses()} | ${r.slice(0, 300)}`);
    if (bot.entity.position.distanceTo(landing) <= 4) break;
    await sleep(1000);
  }
  const dist = bot.entity.position.distanceTo(landing);
  const pass = dist <= 4 && dug <= 10 && !deaths;
  log.info(`${pass ? 'PASS' : 'FAIL'} trail-home: ${dist.toFixed(1)} blocks from the landing at the end, ${dug} blocks broken, ${pickUses()}, deaths ${deaths}, ${Math.round((Date.now() - t0) / 1000)} s`);
  bot.quit();
  setTimeout(() => process.exit(pass ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
