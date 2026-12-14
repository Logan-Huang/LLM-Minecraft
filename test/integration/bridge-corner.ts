// Out of blocks on its own bridge, the way back to rock past a lavafall, against a real server, no
// LLM: recording 68's bot, out of blocks on a one-wide bridge over the Nether's lava sea, could get
// back to rock only round a corner of the bridge with a lavafall a block off it, corner to corner.
// The pathfinder would not step there (lava a block off and an edge over lava cost more than it takes
// for a step), while the search for rock on foot (rockOnFoot) went that way, so every findFortress
// call walked the 9 blocks to the corner, dug nothing and stopped, a call every 9 seconds for minutes.
// The test builds a lava sea in the Nether (peaceful), a shore of netherrack with a wall on it to the
// west, a one-wide netherrack bridge 25 long east from the shore at y 57, and from its east end a
// second bridge 16 long north (the bot's own, out over the lava sea, open at its far end); a lava
// source 8 over the sea a block east and a block south of the corner falls past it. The bot on the
// north bridge 10 from the corner with 2 netherrack, a diamond pickaxe and fire resistance, reflexes
// on; findFortress('west') up to 2 times (west is open lava sea: blocked at once, mid-way along
// the bridge, as on recording 68's, and its legs take that way as blocked until one gets on) (55 s each, as the agent's actions run).
//   PASS if the first call's walk back to rock digs 16 blocks or more, never in lava, alive. (The
//   search's legs may get the bot to the shore another way, a call or more later: logged, not the test.)
//   npx tsx test/integration/bridge-corner.ts --server-cmd server5/cmd.txt [--x 6000 --z 6400]
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import { ControlLock } from '../../src/agent/control.js';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import type { DeathRecord } from '../../src/goals/progress.js';
import { log } from '../../src/log/logger.js';
import { Reflexes, type ReflexHost } from '../../src/reflex/index.js';
import { fillerCount, findFortress } from '../../src/skills/nether.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({
  options: {
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    x: { type: 'string', default: String(6000 + 64 * Math.floor(Math.random() * 60)) },
    z: { type: 'string', default: '6400' },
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
const X0 = Number(values.x), Z = Number(values.z);
const DECK = 57; // the bridges' blocks; feet on them at 58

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

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Corn${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd('difficulty peaceful');
  cmd(`gamemode survival ${name}`);
  const host = new Host();
  const reflexes = new Reflexes(bot, mcData, host);
  cmd(`clear ${name}`);
  // Somewhere with no fortress near (see pillar-strand).
  const bricks = ['nether_bricks', 'nether_brick_fence', 'nether_brick_stairs'].map((n) => mcData.blocksByName[n]!.id);
  let X = X0;
  for (let tries = 0; ; tries++) {
    cmd(`effect give ${name} slow_falling 30 0 true`);
    cmd(`effect give ${name} fire_resistance 30 0 true`);
    const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
    nether(`tp ${name} ${X} 100 ${Z}`);
    await Promise.race([moved, sleep(15_000)]);
    await bot.waitForChunksToLoad();
    await sleep(6000);
    // 160: the search saw one 126 blocks off from a spot where a look out to 128 found none.
    const fort = bot.findBlocks({ matching: bricks, maxDistance: 160, count: 1 })[0];
    if (!fort || tries >= 4) break;
    log.info(`a fortress at ${fort} near x ${X}; 512 blocks east instead`);
    X += 512;
  }
  // The cavern (fills are capped at 32,768 blocks) in a shell of netherrack, so that no lava from the
  // rock round about runs in (a lavafall from the ceiling landed on the west bridge in one run), the
  // lava sea, the shore with its wall, the bridges.
  nether(`fill ${X - 37} 73 ${Z - 23} ${X + 9} 73 ${Z + 9} netherrack`);
  for (const x of [X - 37, X + 9]) nether(`fill ${x} 31 ${Z - 23} ${x} 72 ${Z + 9} netherrack`);
  for (const z of [Z - 23, Z + 9]) nether(`fill ${X - 37} 31 ${z} ${X + 9} 72 ${z} netherrack`);
  for (let z = Z - 22; z <= Z + 8; z += 16) nether(`fill ${X - 36} 32 ${z} ${X + 8} 72 ${Math.min(z + 15, Z + 8)} air`);
  nether(`fill ${X - 36} 31 ${Z - 22} ${X + 8} 31 ${Z + 8} lava`);
  nether(`fill ${X - 36} 32 ${Z - 6} ${X - 26} ${DECK} ${Z + 6} netherrack`);
  nether(`fill ${X - 36} ${DECK + 1} ${Z - 6} ${X - 31} ${DECK + 6} ${Z + 6} netherrack`);
  nether(`fill ${X - 25} ${DECK} ${Z} ${X} ${DECK} ${Z} netherrack`);
  nether(`fill ${X} ${DECK} ${Z - 16} ${X} ${DECK} ${Z} netherrack`);
  // The source in a cup of netherrack open below, so that it falls as one column (a source in the
  // open spread a block each way at the top and fell as five).
  for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]]) nether(`setblock ${X + 1 + dx} ${DECK + 8 + dy} ${Z + 1 + dz} netherrack`);
  nether(`setblock ${X + 1} ${DECK + 8} ${Z + 1} lava`);
  await sleep(4000);
  nether(`tp ${name} ${X + 0.5} ${DECK + 1} ${Z - 10 + 0.5}`);
  await sleep(2500);
  for (const item of ['diamond_pickaxe', 'iron_sword', 'cooked_beef 16', 'golden_helmet', 'netherrack 2']) cmd(`give ${name} ${item}`);
  cmd(`effect clear ${name}`);
  cmd(`effect give ${name} fire_resistance 300 0 true`);
  cmd(`effect give ${name} instant_health 1 10`);
  await sleep(2000);
  // Lava a block off the corner, corner to corner, and none beside it (as in recording 68).
  const at = (dx: number, dz: number) => bot.blockAt(new Vec3(X + dx, DECK + 1, Z + dz))?.name ?? '?';
  log.info(`at ${bot.entity.position.floored()} with ${fillerCount({ bot, mcData } as SkillContext)} blocks; corner to corner ${at(1, 1)}, beside ${[at(1, 0), at(0, 1), at(-1, 0)].join(' ')}`);
  reflexes.start();
  let deaths = 0;
  const onDeath = () => {
    deaths++;
  };
  bot.on('death', onDeath);
  let inLava = 0;
  let west = bot.entity.position.x;
  const tracer = setInterval(() => {
    const f = bot.entity.position.floored();
    if (bot.blockAt(f)?.name === 'lava' || bot.blockAt(f.offset(0, 1, 0))?.name === 'lava') {
      if (!inLava) log.info(`  in lava at ${f}`);
      inLava++;
    }
    west = Math.min(west, bot.entity.position.x);
  }, 100);
  const t0 = Date.now();
  // What the first call's walk back to rock dug ("walked N blocks back to rock and dug M").
  let firstDug: number | undefined;
  for (let turn = 1; turn <= 2 && !deaths; turn++) {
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
    let result: string;
    try {
      result = String(await findFortress(ctx, 'west'));
    } catch (err) {
      result = `threw: ${(err as Error).message}`;
    } finally {
      host.acting = false;
      release();
    }
    const back = /back to rock and dug (\d+)/.exec(result);
    if (turn === 1) firstDug = back ? Number(back[1]) : undefined;
    log.info(`  turn ${turn} (${((Date.now() - started) / 1000).toFixed(1)} s): at ${bot.entity.position.floored()}, ${fillerCount(ctx)} blocks | ${result.slice(0, 300)}`);
    await sleep(1000);
  }
  clearInterval(tracer);
  reflexes.stop();
  bot.removeListener('death', onDeath);
  const pass = (firstDug ?? 0) >= 16 && !deaths && !inLava;
  log.info(
    `${pass ? 'PASS' : 'FAIL'} bridge-corner: the first walk back to rock dug ${firstDug ?? 'none (no walk)'}; at the end at ${bot.entity.position.floored()} with ${fillerCount({ bot, mcData } as SkillContext)} blocks, ` +
      `farthest west ${Math.floor(west) - X} from the corner, in lava ${(inLava / 10).toFixed(1)} s, deaths ${deaths}, ${Math.round((Date.now() - t0) / 1000)} s`,
  );
  cmd('difficulty easy');
  bot.quit();
  setTimeout(() => process.exit(pass ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
