// Back to the portal from the end of a bridge that stops short over the Nether's lava sea, against a
// real server, no LLM: recording 75's bot, sent back for food 543 blocks from its portal at 7 health,
// out of food and blocks, stood at the end of a fortress bridge with blazes about. Every travelTo
// leg toward the portal was a walk refused at its health with Nether mobs within 48 blocks and a
// tunnel stopped at "a gap ahead", 0 blocks, 15 calls in 90 s, until a blaze set it on fire there.
// It had come to the fortress through its own tunnel, 30 blocks to the south.
// The test builds a cavern in the Nether shut in netherrack, with a lava sea at y 31 and a bridge of
// nether bricks three wide at y 52 laid as a hook: from a landing by the place to go back to, 40
// blocks west, 30 north, and 25 back east to an end over the lava, 34 blocks from the landing in a
// straight line. A blaze with no AI sits shut in a box of netherrack under the bridge (within 48
// blocks: the walk is refused, as in the recording). The bot walks out along the bridge from the
// landing (its trail), then is left at 7 health, hungry, with a sword and no blocks or pickaxe, and
// travelTo is called back to the landing up to three times, 55 s each. No reflexes. It wears a gold
// helmet, and any other mob in the cavern is killed before the calls.
//   PASS if the bot gets within 4 blocks of the landing and never falls off the bridge.
//   npx tsx test/integration/trail-back.ts --server-cmd server4/cmd.txt [--x 9600 --z -9000]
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
    x: { type: 'string', default: String(9600 + 128 * Math.floor(Math.random() * 30)) },
    z: { type: 'string', default: '-9000' },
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
const X = Number(values.x), Z = Number(values.z);
const DECK = 52;
const W = X - 60, E = X + 12, N = Z - 46, S = Z + 12; // the cavern's shell

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Trail${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`effect give ${name} slow_falling 30 0 true`);
  cmd(`effect give ${name} fire_resistance 600 0 true`);
  cmd(`effect give ${name} resistance 40 4 true`);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  nether(`tp ${name} ${X} 100 ${Z}`);
  await Promise.race([moved, sleep(15_000)]);
  await bot.waitForChunksToLoad();
  await sleep(4000);
  // The cavern (fills are capped at 32,768 blocks) in a shell of netherrack, and the lava sea.
  for (let z = N; z <= S; z += 16) nether(`fill ${W} 73 ${z} ${E} 73 ${Math.min(z + 15, S)} netherrack`);
  for (const x of [W, E]) nether(`fill ${x} 31 ${N} ${x} 72 ${S} netherrack`);
  for (const z of [N, S]) nether(`fill ${W} 31 ${z} ${E} 72 ${z} netherrack`);
  for (let z = N + 1; z < S; z += 14) for (let y = 32; y <= 72; y += 21) nether(`fill ${W + 1} ${y} ${z} ${E - 1} ${Math.min(y + 20, 72)} ${Math.min(z + 13, S - 1)} air`);
  for (let z = N + 1; z < S; z += 16) nether(`fill ${W + 1} 31 ${z} ${E - 1} 31 ${Math.min(z + 15, S - 1)} lava`);
  // The landing (5 x 5) and the hook of bridge: west 40, north 30, east 25 to its end.
  nether(`fill ${X - 2} ${DECK} ${Z - 2} ${X + 2} ${DECK} ${Z + 2} nether_bricks`);
  nether(`fill ${X - 41} ${DECK} ${Z - 1} ${X - 2} ${DECK} ${Z + 1} nether_bricks`);
  nether(`fill ${X - 41} ${DECK} ${Z - 31} ${X - 39} ${DECK} ${Z - 1} nether_bricks`);
  nether(`fill ${X - 41} ${DECK} ${Z - 31} ${X - 15} ${DECK} ${Z - 29} nether_bricks`);
  // The blaze, shut in under the middle of the hook, 17 blocks below the deck.
  const bx = X - 25, by = DECK - 17, bz = Z - 15;
  nether(`fill ${bx - 2} ${by - 1} ${bz - 2} ${bx + 2} ${by + 3} ${bz + 2} netherrack hollow`);
  await sleep(4000);
  nether(`summon blaze ${bx} ${by} ${bz} {NoAI:1b,Silent:1b,PersistenceRequired:1b}`);
  nether(`tp ${name} ${X + 0.5} ${DECK + 1} ${Z + 0.5} -90 0`);
  await sleep(2500);
  // A gold helmet worn, as recording 75's bot wore one (piglins live in such caverns), and nothing else
  // alive in the cavern but the blaze.
  cmd(`give ${name} iron_sword`);
  cmd(`item replace entity ${name} armor.head with golden_helmet`);
  nether(`kill @e[type=!player,type=!blaze,type=!item,x=${W},y=31,z=${N},dx=${E - W},dy=42,dz=${S - N}]`);
  await sleep(1000);
  const landing = new Vec3(X + 0.5, DECK + 1, Z + 0.5);
  const end = new Vec3(X - 15.5, DECK + 1, Z - 29.5);
  // Out along the bridge, as the bot came: its trail.
  const ctx0: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 90_000, log: () => {} };
  for (const [dx, dz] of [[-40, 0], [-40, -30], [-16, -30]] as const) {
    await gotoGoal(ctx0, new goals.GoalNear(X + dx + 0.5, DECK + 1, Z + dz + 0.5, 1), 30_000).catch((e: Error) => log.info(`  walk out: ${e.message}`));
  }
  await gotoGoal(ctx0, new goals.GoalBlock(Math.floor(end.x), DECK + 1, Math.floor(end.z)), 15_000).catch((e: Error) => log.info(`  walk out: ${e.message}`));
  const rel = (p: Vec3) => `${(p.x - X).toFixed(1)},${p.y.toFixed(1)},${(p.z - Z).toFixed(1)}`;
  log.info(`out at the bridge's end: ${rel(bot.entity.position)} (${bot.entity.position.distanceTo(landing).toFixed(1)} from the landing)`);
  // Left as recording 75's bot was: 7 health, hungry, no blocks or pickaxe.
  cmd(`effect clear ${name}`);
  cmd(`effect give ${name} fire_resistance 600 0 true`);
  cmd(`effect give ${name} hunger 120 60 true`);
  await sleep(3000);
  nether(`kill @e[type=!player,type=!blaze,type=!item,x=${W},y=31,z=${N},dx=${E - W},dy=42,dz=${S - N}]`);
  cmd(`damage ${name} 13`);
  await sleep(1500);
  const blaze = Object.values(bot.entities).find((e) => e.name === 'blaze');
  log.info(`health ${bot.health.toFixed(1)}, food ${bot.food}; blaze ${blaze ? `${blaze.position.distanceTo(bot.entity.position).toFixed(0)} blocks off` : 'not seen'}`);
  let low = bot.entity.position.y;
  let deaths = 0;
  bot.on('death', () => {
    deaths++;
  });
  const tracer = setInterval(() => {
    low = Math.min(low, bot.entity.position.y);
  }, 50);
  const t0 = Date.now();
  for (let call = 1; call <= 3 && !deaths; call++) {
    const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 55_000, log: () => {} };
    const started = Date.now();
    const r = await travelTo(ctx, landing.x, landing.y, landing.z).catch((e: Error) => `threw: ${e.message}`);
    log.info(`  travelTo ${call} (${((Date.now() - started) / 1000).toFixed(1)} s): at ${rel(bot.entity.position)}, health ${bot.health.toFixed(1)} | ${r.slice(0, 300)}`);
    if (bot.entity.position.distanceTo(landing) <= 4) break;
    await sleep(1000);
  }
  clearInterval(tracer);
  const dist = bot.entity.position.distanceTo(landing);
  const pass = dist <= 4 && low >= DECK - 1 && !deaths;
  log.info(`${pass ? 'PASS' : 'FAIL'} trail-back: ${dist.toFixed(1)} blocks from the landing at the end, lowest y ${low.toFixed(1)}, deaths ${deaths}, ${Math.round((Date.now() - t0) / 1000)} s`);
  nether(`kill @e[type=blaze,x=${bx},y=${by},z=${bz},distance=..4]`);
  bot.quit();
  setTimeout(() => process.exit(pass ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
