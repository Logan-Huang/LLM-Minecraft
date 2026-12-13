// Up to a fortress bridge from the lava lake under it: a bot with a diamond pickaxe and no blocks to
// build with, put by day (peaceful) on an island of basalt five by five in a lava lake the test builds
// in the Nether, a wall of basalt along one side of it (20 blocks: the only rock in reach), beside the
// nether brick support of a bridge deck 16 blocks over the island, as side run 1's bot stood under a
// fortress bridge with no blocks and gave up 30 of its floors a second or so each. The bot calls
// approach() at the floor of the deck up to 2 times (55 s each, as the agent's actions run).
// PASS if it ends standing on the deck, with no damage and no death. Reflexes on, as in a run.
// Needs a test server's console pipe.
//   npx tsx test/integration/bridge-up.ts --server-cmd server5/cmd.txt [--x 6000 --z 6000]
// (by default a fresh place each run, so no run lands on an earlier run's island)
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
import { approach } from '../../src/skills/nether.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({
  options: {
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    x: { type: 'string', default: String(6000 + 64 * Math.floor(Math.random() * 60)) },
    z: { type: 'string', default: '6000' },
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
const LAKE = 48; // the lava's level; the island's top
const DECK = 64; // the bridge's floor

class Host implements ReflexHost {
  readonly control = new ControlLock();
  acting = false;
  notes: string[] = [];
  interrupts: string[] = [];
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
    this.interrupts.push(reason);
    this.abort?.abort(new Error(reason));
  }
  note(text: string) {
    this.notes.push(text);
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
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Brdg${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd('difficulty peaceful');
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`effect give ${name} slow_falling 30 0 true`);
  cmd(`effect give ${name} fire_resistance 20 0 true`);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  nether(`tp ${name} ${X} 100 ${Z}`);
  await Promise.race([moved, sleep(15_000)]);
  await bot.waitForChunksToLoad();
  await sleep(3000);
  // The lake, the island with its wall, the support and the deck.
  nether(`fill ${X - 12} ${LAKE + 1} ${Z - 16} ${X + 12} ${DECK + 16} ${Z + 16} air`);
  nether(`fill ${X - 12} ${LAKE} ${Z - 16} ${X + 12} ${LAKE} ${Z + 16} lava`);
  nether(`fill ${X - 2} ${LAKE} ${Z - 2} ${X + 2} ${LAKE} ${Z + 2} basalt`);
  nether(`fill ${X - 2} ${LAKE + 1} ${Z - 2} ${X + 2} ${LAKE + 4} ${Z - 2} basalt`);
  nether(`fill ${X + 3} ${LAKE - 8} ${Z - 1} ${X + 5} ${DECK - 1} ${Z + 1} nether_bricks`);
  nether(`fill ${X + 2} ${DECK} ${Z - 16} ${X + 6} ${DECK} ${Z + 16} nether_bricks`);
  await sleep(1500);
  nether(`tp ${name} ${X + 0.5} ${LAKE + 1} ${Z + 0.5}`);
  await sleep(2000);
  for (const item of ['diamond_pickaxe', 'iron_sword', 'cooked_beef 16', 'golden_helmet']) cmd(`give ${name} ${item}`);
  cmd(`effect clear ${name}`);
  cmd(`effect give ${name} instant_health 1 10`);
  await sleep(2000);
  const host = new Host();
  const reflexes = new Reflexes(bot, mcData, host);
  reflexes.start();
  let worst = 0;
  let last = bot.health;
  bot.on('health', () => {
    if (bot.health < last) worst = Math.max(worst, last - bot.health);
    last = bot.health;
  });
  let deaths = 0;
  bot.on('death', () => {
    deaths++;
  });
  const start = bot.entity.position.floored();
  const floor = new Vec3(X + 4, DECK, Z);
  log.info(`at ${start} on the island, ${DECK + 1 - start.y} blocks under the deck; floor at ${floor}`);
  const onDeck = () => {
    const f = bot.entity.position.floored();
    // Up on the deck's level, on the deck or on a block the bot put into it (pillared up through it).
    return bot.entity.onGround && f.y === DECK + 1 && f.x >= X + 2 && f.x <= X + 6 && bot.blockAt(f.offset(0, -1, 0))?.boundingBox === 'block';
  };
  // Where the bot is every half second while it moves, and what it stands on.
  let lastTrace = '';
  const tracer = setInterval(() => {
    const p = bot.entity.position;
    const s = `${p.x.toFixed(1)} ${p.y.toFixed(1)} ${p.z.toFixed(1)} ground=${bot.entity.onGround} on=${bot.blockAt(p.offset(0, -0.5, 0).floored())?.name}`;
    if (s !== lastTrace) log.debug(`trace ${s}`);
    lastTrace = s;
  }, 500);
  const t0 = Date.now();
  let turn = 0;
  while (turn < 2 && !deaths && !onDeck()) {
    turn++;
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
    let result: string;
    try {
      result = String(await approach(ctx, floor, { stand: true }));
    } catch (err) {
      result = `threw: ${(err as Error).message}`;
    } finally {
      host.acting = false;
      release();
    }
    log.info(`turn ${turn} (${Math.round((Date.now() - t0) / 1000)} s): at ${bot.entity.position.floored()}, health ${bot.health.toFixed(1)} | approach: ${result.slice(0, 300)}`);
    await sleep(1000);
  }
  clearInterval(tracer);
  reflexes.stop();
  const ok = onDeck() && !deaths && worst < 1;
  log.info(`${ok ? 'PASS' : 'FAIL'} bridge-up: ${onDeck() ? 'on the deck' : `not on the deck, at ${bot.entity.position.floored()}`} after ${turn} turns (${Math.round((Date.now() - t0) / 1000)} s); worst single loss ${worst.toFixed(1)} health; deaths ${deaths}`);
  cmd('difficulty easy');
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
