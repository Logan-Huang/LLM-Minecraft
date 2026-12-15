// Walks from a perch on the bot's own bridge over the Nether's lava sea, against a real server, no
// LLM: recording 75's bot, on its one-wide fortress-search bridge 21 blocks over the lava sea, had
// walled in on a perch at the bridge's end and taken the walls down (9 blocks of cobblestone left over
// the drop). killBlazes then walked "on through the fortress" to floors 85 to 90 blocks west and 30
// to 40 south, across open air. The walk went back and forth on the perch for 38 seconds, putting
// down 15 netherrack, a stair three blocks high; then the bot came down off the top of it going
// west, past the one-wide step below, fell 28 blocks into the lava sea and burned to death.
// The test builds a cavern in the Nether (peaceful), shut in netherrack, with a lava sea at y 31,
// a one-wide netherrack bridge at y 52 from the east wall 12 blocks west to its end, a block on it at
// the end and one east of that (the perch), and the cobblestone left of the walls: two west of the
// perch and three on either side. The bot on the perch with what recording 75's had to build with
// (48 netherrack, 30 cobblestone, 44 cobbled deepslate), a diamond pickaxe and fire resistance,
// reflexes on; the two walks as killBlazes makes them (walkUntil, gotoGoal to GoalNear 3, 30 s
// each). Every path the pathfinder plans and every place and fall are logged.
//   PASS if the bot never falls off the perch (never under y 50) and never touches lava, alive (with
//   --mode kill, and gets onto the fortress floor).
//   npx tsx test/integration/perch-walk.ts --server-cmd server4/cmd.txt [--scene perch|stair] [--mode walk|kill] [--x 6400 --z 7200]
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import mineflayerPathfinder from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { ControlLock } from '../../src/agent/control.js';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import type { DeathRecord } from '../../src/goals/progress.js';
import { log } from '../../src/log/logger.js';
import { Reflexes, type ReflexHost } from '../../src/reflex/index.js';
import { gotoGoal, walkUntil } from '../../src/skills/helpers.js';
import { killBlazes } from '../../src/skills/nether.js';
import type { SkillContext } from '../../src/skills/types.js';

const { goals } = mineflayerPathfinder;
const { values } = parseArgs({
  options: {
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    x: { type: 'string', default: String(6400 + 128 * Math.floor(Math.random() * 30)) },
    z: { type: 'string', default: '7200' },
    // perch: as the walls came down; stair: the bot's own stair as it was when it fell, the bot on it.
    scene: { type: 'string', default: 'perch' },
    // walk: the two walks as killBlazes made them; kill: killBlazes itself, two calls, with a fortress
    // floor of nether bricks 30 blocks west and 10 south across the lava sea, no spawner.
    mode: { type: 'string', default: 'walk' },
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
const DECK = 52; // the bridge; the perch block at 53, the bot's feet at 54
const W = X - 70, E = X + 12, N = Z - 16, S = Z + 16; // the cavern's shell

class Host implements ReflexHost {
  readonly control = new ControlLock();
  acting = false;
  deaths: DeathRecord[] = [];
  abort?: AbortController;
  isActing() {
    return this.acting;
  }
  isPaused() {
    return false;
  }
  interruptAction(reason: string) {
    if (!this.acting) return;
    this.abort?.abort(new Error(reason));
  }
  note(text: string) {
    log.info(`note → ${text}`);
  }
  turnNumber() {
    return 0;
  }
  recordDeath(d: DeathRecord) {
    this.deaths.push(d);
  }
}

const fmt = (p: Vec3) => `(${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)})`;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Perch${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd('difficulty peaceful');
  cmd(`gamemode survival ${name}`);
  const host = new Host();
  const reflexes = new Reflexes(bot, mcData, host);
  cmd(`clear ${name}`);
  cmd(`effect give ${name} slow_falling 30 0 true`);
  cmd(`effect give ${name} fire_resistance 30 0 true`);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  nether(`tp ${name} ${X} 100 ${Z}`);
  await Promise.race([moved, sleep(15_000)]);
  await bot.waitForChunksToLoad();
  await sleep(4000);
  // The cavern (fills are capped at 32,768 blocks) in a shell of netherrack, the lava sea, the bridge.
  for (let z = N; z <= S; z += 16) nether(`fill ${W} 73 ${z} ${E} 73 ${Math.min(z + 15, S)} netherrack`);
  for (const x of [W, E]) nether(`fill ${x} 31 ${N} ${x} 72 ${S} netherrack`);
  for (const z of [N, S]) nether(`fill ${W} 31 ${z} ${E} 72 ${z} netherrack`);
  for (let z = N + 1; z < S; z += 14) for (let y = 32; y <= 72; y += 21) nether(`fill ${W + 1} ${y} ${z} ${E - 1} ${Math.min(y + 20, 72)} ${Math.min(z + 13, S - 1)} air`);
  for (let z = N + 1; z < S; z += 16) nether(`fill ${W + 1} 31 ${z} ${E - 1} 31 ${Math.min(z + 15, S - 1)} lava`);
  nether(`fill ${X} ${DECK} ${Z} ${E - 1} ${DECK} ${Z} netherrack`);
  // The perch: a block on the bridge's end and one east of it; the walls left: two west of the bot's
  // block (feet and below them), three on either side of it.
  nether(`setblock ${X} ${DECK + 1} ${Z} netherrack`);
  nether(`setblock ${X + 1} ${DECK + 1} ${Z} netherrack`);
  nether(`fill ${X - 1} ${DECK + 1} ${Z} ${X - 1} ${DECK + 2} ${Z} cobblestone`);
  for (const dz of [-1, 1]) nether(`fill ${X} ${DECK + 1} ${Z + dz} ${X} ${DECK + 3} ${Z + dz} cobblestone`);
  if (values.mode === 'kill') {
    // The fortress: a corridor of nether bricks three wide at the perch's level, 30 to 66 blocks west,
    // 10 to 12 south, on a footing down to the lava; a wall of bricks on its far side.
    nether(`fill ${X - 66} ${DECK + 1} ${Z + 10} ${X - 30} ${DECK + 1} ${Z + 12} nether_bricks`);
    nether(`fill ${X - 66} ${DECK + 2} ${Z + 13} ${X - 30} ${DECK + 4} ${Z + 13} nether_bricks`);
    for (let x = X - 66; x <= X - 30; x += 12) nether(`fill ${x} 32 ${Z + 11} ${x} ${DECK} ${Z + 11} nether_bricks`);
  }
  if (values.scene === 'stair') {
    // As recording 75's world was saved at its death: the stair it had put down, three blocks high,
    // east of the perch, and the block west of the perch on the wall's stub.
    for (const [dx, dy] of [[-1, 3], [0, 2], [0, 3], [0, 4], [1, 2], [1, 4], [1, 5], [2, 2], [2, 3], [2, 5], [2, 6]]) nether(`setblock ${X + dx} ${DECK + dy!} ${Z} netherrack`);
  }
  await sleep(4000);
  if (values.scene === 'stair') nether(`tp ${name} ${X + 0.5} ${DECK + 5} ${Z + 0.5} 90 0`);
  else nether(`tp ${name} ${X + 0.5} ${DECK + 2} ${Z + 0.5} -90 0`);
  await sleep(2500);
  for (const item of ['diamond_pickaxe', 'iron_sword', 'cooked_beef 16', 'golden_helmet', 'netherrack 48', 'cobblestone 30', 'cobbled_deepslate 44']) cmd(`give ${name} ${item}`);
  cmd(`effect clear ${name}`);
  cmd(`effect give ${name} fire_resistance 600 0 true`);
  cmd(`effect give ${name} instant_health 1 10`);
  await sleep(2000);
  const at = (dx: number, dy: number, dz: number) => bot.blockAt(new Vec3(X + dx, DECK + dy, Z + dz))?.name ?? '?';
  log.info(`at ${fmt(bot.entity.position)}; under the feet ${at(0, 1, 0)}, west ${at(-1, 2, 0)}, lava at y 31: ${bot.blockAt(new Vec3(X - 3, 31, Z))?.name}`);
  reflexes.start();
  let deaths = 0;
  const onDeath = () => {
    deaths++;
  };
  bot.on('death', onDeath);
  // Every plan, every block put down, every fall.
  const onPath = (r: { status: string; path: Array<{ x: number; y: number; z: number; toPlace: unknown[]; toBreak: unknown[] }> }) => {
    const nodes = r.path.slice(0, 6).map((n) => `${n.x - X},${n.y},${n.z - Z}${n.toPlace.length ? `+${n.toPlace.length}` : ''}${n.toBreak.length ? `-${n.toBreak.length}` : ''}`);
    log.info(`  path ${r.status} ${r.path.length}: ${nodes.join(' ')} | bot ${(bot.entity.position.x - X).toFixed(2)},${bot.entity.position.y.toFixed(2)},${(bot.entity.position.z - Z).toFixed(2)}`);
  };
  bot.on('path_update', onPath as never);
  const onBlock = (o: { position: Vec3; name: string } | null, n: { position: Vec3; name: string } | null) => {
    if (!o || !n || o.name === n.name) return;
    const p = n.position;
    if (Math.abs(p.x - X) > 6 || Math.abs(p.z - Z) > 6 || p.y < DECK - 2) return;
    log.info(`  block ${p.x - X},${p.y},${p.z - Z}: ${o.name} → ${n.name} | bot ${(bot.entity.position.x - X).toFixed(2)},${bot.entity.position.y.toFixed(2)}`);
  };
  bot.on('blockUpdate', onBlock as never);
  let inLava = 0;
  let low = bot.entity.position.y;
  let fellAt: Vec3 | undefined;
  let lastGround = bot.entity.position.clone();
  const tracer = setInterval(() => {
    const p = bot.entity.position;
    const f = p.floored();
    if (bot.blockAt(f)?.name === 'lava' || bot.blockAt(f.offset(0, 1, 0))?.name === 'lava') {
      if (!inLava) log.info(`  in lava at ${f}`);
      inLava++;
    }
    if (bot.entity.onGround) lastGround = p.clone();
    if (p.y < DECK - 2 && !fellAt) {
      fellAt = lastGround.clone();
      log.info(`  FELL: last on the ground at ${(fellAt.x - X).toFixed(2)},${fellAt.y.toFixed(2)},${(fellAt.z - Z).toFixed(2)}`);
    }
    low = Math.min(low, p.y);
  }, 50);
  const t0 = Date.now();
  // The two walks killBlazes made: to (-640, 54, 66) and to (-631, 55, 79) from its perch at (-548, 54, 39).
  const targets = values.mode === 'kill' ? [new Vec3(0, 0, 0), new Vec3(0, 0, 0)] : [new Vec3(X - 92, DECK + 1, Z + 27), new Vec3(X - 83, DECK + 2, Z + 40)];
  let onBricks = false;
  const brickWatch = setInterval(() => {
    if (bot.entity.onGround && bot.blockAt(bot.entity.position.floored().offset(0, -1, 0))?.name === 'nether_bricks') onBricks = true;
  }, 100);
  for (const [i, to] of targets.entries()) {
    if (deaths || fellAt) break;
    await reflexes.waitForCalm(30_000);
    const release = await host.control.acquire('action');
    host.acting = true;
    host.abort = new AbortController();
    const ctx: SkillContext = {
      bot,
      mcData,
      signal: host.abort.signal,
      deadline: Date.now() + 55_000,
      log: (...args: unknown[]) => log.info(`  ${args.map(String).join(' ')}`),
    };
    const started = Date.now();
    let result = 'done';
    try {
      if (values.mode === 'kill') result = await killBlazes(ctx, 1);
      else await walkUntil(ctx, () => false, (c) => gotoGoal(c, new goals.GoalNear(to.x, to.y + 1, to.z, 3), 30_000));
    } catch (err) {
      result = `threw: ${(err as Error).message}`;
    } finally {
      host.acting = false;
      release();
    }
    log.info(`  walk ${i + 1} (${((Date.now() - started) / 1000).toFixed(1)} s): at ${(bot.entity.position.x - X).toFixed(2)},${bot.entity.position.y.toFixed(2)},${(bot.entity.position.z - Z).toFixed(2)} | ${result.slice(0, 300)}`);
    await sleep(1000);
  }
  clearInterval(tracer);
  clearInterval(brickWatch);
  reflexes.stop();
  bot.removeListener('death', onDeath);
  bot.removeListener('path_update', onPath as never);
  bot.removeListener('blockUpdate', onBlock as never);
  const pass = !fellAt && !deaths && !inLava && low >= 50 && (values.mode !== 'kill' || onBricks);
  log.info(
    `${pass ? 'PASS' : 'FAIL'} perch-walk (${values.scene}, ${values.mode}): ${values.mode === 'kill' ? `${onBricks ? 'got onto' : 'never got onto'} the fortress floor; ` : ''}${fellAt ? `fell off at ${(fellAt.x - X).toFixed(2)},${fellAt.y.toFixed(2)},${(fellAt.z - Z).toFixed(2)}` : 'stayed on'}; at the end at ${(bot.entity.position.x - X).toFixed(2)},${bot.entity.position.y.toFixed(2)},${(bot.entity.position.z - Z).toFixed(2)}, ` +
      `lowest y ${low.toFixed(1)}, in lava ${(inLava / 20).toFixed(1)} s, deaths ${deaths}, ${Math.round((Date.now() - t0) / 1000)} s`,
  );
  cmd('difficulty easy');
  bot.quit();
  setTimeout(() => process.exit(pass ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
