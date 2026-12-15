// A stronghold's portal room under a lake, against a real server, no LLM: the late-chain bench's bot
// found its stronghold from a lake, the portal room 48 blocks under it. Each fillEndPortal walked for
// the frames down through the water and the air reflex took it back up for air, four turns; then it
// went off to look elsewhere and spent its last 116 turns away from it.
//
//   npx tsx test/integration/portal-lake.ts [--server-cmd server/cmd.txt] [--case edge|middle]
//
// At x 30000, z -30000: stone from y 8 to 62 over 61 by 49 blocks, air over it, a lake 13 deep in it
// (water y 50 to 62), and a room at y 15 to 19 with an End portal of 12 empty frames at y 15.
//   edge:   the lake ends one block short of over the portal's middle (the bench's bot came up for air
//           on dry ground one block from the water over its portal); the bot in the water at its edge.
//   middle: the lake 33 by 33 round the spot over the portal; the bot afloat over its middle.
// Peaceful, by day, reflexes on. The bot has a diamond pickaxe, a sword, blocks, food and 12 eyes of
// ender. Up to 5 calls of fillEndPortal, 60 s each, as the agent's actions run. PASS if the End portal
// is open (or the bot fell in through it: it fills the last frame from inside the ring) and the bot
// did not die.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import { ControlLock } from '../../src/agent/control.js';
import { createAgentBot } from '../../src/bot/createBot.js';
import { countItem } from '../../src/bot/inventory.js';
import { loadConfig } from '../../src/config.js';
import type { DeathRecord } from '../../src/goals/progress.js';
import { log } from '../../src/log/logger.js';
import { Reflexes, type ReflexHost } from '../../src/reflex/index.js';
import { fillEndPortal } from '../../src/skills/endgame.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({
  options: {
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    case: { type: 'string' },
  },
});
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = 30000, Z = -30000;
const X0 = X - 30, X1 = X + 30, Z0 = Z - 24, Z1 = Z + 24;
const PORTAL_Y = 15;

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

/** Fill a box in slabs of a few layers (a /fill takes at most 32768 blocks). */
function fillBox(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, block: string) {
  const per = Math.max(1, Math.floor(32768 / ((x1 - x0 + 1) * (z1 - z0 + 1))));
  for (let y = y0; y <= y1; y += per) cmd(`fill ${x0} ${y} ${z0} ${x1} ${Math.min(y1, y + per - 1)} ${z1} ${block}`);
}

function build(which: string) {
  fillBox(X0, 8, Z0, X1, 62, Z1, 'stone');
  fillBox(X0, 63, Z0, X1, 100, Z1, 'air');
  if (which === 'edge') fillBox(X - 20, 50, Z - 16, X - 1, 62, Z + 16, 'water');
  else fillBox(X - 16, 50, Z - 16, X + 16, 62, Z + 16, 'water');
  // The room, and the portal's ring of frames (3 a side, each facing in).
  cmd(`fill ${X - 5} ${PORTAL_Y} ${Z - 5} ${X + 5} ${PORTAL_Y + 4} ${Z + 5} air`);
  cmd(`fill ${X - 5} ${PORTAL_Y + 5} ${Z - 5} ${X + 5} ${PORTAL_Y + 5} ${Z + 5} glowstone`);
  for (let i = -1; i <= 1; i++) {
    cmd(`setblock ${X + i} ${PORTAL_Y} ${Z - 2} end_portal_frame[facing=south,eye=false]`);
    cmd(`setblock ${X + i} ${PORTAL_Y} ${Z + 2} end_portal_frame[facing=north,eye=false]`);
    cmd(`setblock ${X - 2} ${PORTAL_Y} ${Z + i} end_portal_frame[facing=east,eye=false]`);
    cmd(`setblock ${X + 2} ${PORTAL_Y} ${Z + i} end_portal_frame[facing=west,eye=false]`);
  }
}

const CASES = ['edge', 'middle'].filter((c) => !values.case || c === values.case);

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Lak${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd('difficulty peaceful');
  cmd('time set day');
  cmd('weather clear');
  cmd('gamerule advance_time false');
  cmd(`gamemode survival ${name}`);
  cmd(`forceload add ${X0} ${Z0} ${X1} ${Z1}`);
  const host = new Host();
  const reflexes = new Reflexes(bot, mcData, host);
  let failed = 0;
  for (const which of CASES) {
    cmd(`clear ${name}`);
    cmd(`effect give ${name} slow_falling 30 0 true`);
    const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
    cmd(`tp ${name} ${X + 0.5} 110 ${Z + 0.5}`);
    await Promise.race([moved, sleep(20_000)]);
    await bot.waitForChunksToLoad();
    await sleep(3000);
    build(which);
    await sleep(3000);
    cmd(`kill @e[type=!player,x=${X},y=40,z=${Z},distance=..60]`);
    const start = which === 'edge' ? new Vec3(X - 1.5, 62.2, Z + 0.5) : new Vec3(X + 0.5, 62.2, Z + 0.5);
    cmd(`tp ${name} ${start.x} ${start.y} ${start.z}`);
    await sleep(2500);
    cmd(`effect clear ${name}`);
    for (const item of ['diamond_pickaxe', 'iron_sword', 'cobblestone 64', 'cooked_beef 16', 'torch 16', 'ender_eye 12']) cmd(`give ${name} ${item}`);
    await sleep(2000);
    const frames = bot.findBlocks({ matching: mcData.blocksByName.end_portal_frame!.id, maxDistance: 64, count: 12 }).length;
    const water = (bot.entity as unknown as { isInWater?: boolean }).isInWater === true;
    log.info(`${which}: at ${bot.entity.position.floored()}${water ? ' in the water' : ''}, ${frames} frames within 64, ${countItem(bot, 'ender_eye')} eyes`);
    reflexes.start();
    let deaths = 0;
    const onDeath = () => {
      deaths++;
    };
    bot.on('death', onDeath);
    let lowAir = 20;
    const tracer = setInterval(() => {
      const air = (bot as unknown as { oxygenLevel?: number }).oxygenLevel;
      if (typeof air === 'number') lowAir = Math.min(lowAir, air);
    }, 250);
    // Open, or open and gone through: filling the last frame from inside the ring drops the bot into the End.
    const inEnd = () => /end/.test(String(bot.game.dimension));
    const open = () => inEnd() || !!bot.findBlock({ matching: mcData.blocksByName.end_portal!.id, maxDistance: 64 });
    const t0 = Date.now();
    const results: string[] = [];
    for (let turn = 1; turn <= 5 && !deaths && !open(); turn++) {
      await reflexes.waitForCalm(30_000);
      const release = await host.control.acquire('action');
      host.acting = true;
      host.abort = new AbortController();
      const ctx: SkillContext = {
        bot,
        mcData,
        signal: host.abort.signal,
        deadline: Date.now() + 60_000,
        log: (...args: unknown[]) => log.info(`  ${args.map(String).join(' ')}`),
      };
      const started = Date.now();
      let result: string;
      try {
        result = String(await fillEndPortal(ctx));
      } catch (err) {
        result = `threw: ${(err as Error).message}`;
      } finally {
        host.acting = false;
        release();
      }
      results.push(result);
      log.info(`  turn ${turn} (${((Date.now() - started) / 1000).toFixed(1)} s): at ${bot.entity.position.floored()}, ${countItem(bot, 'ender_eye')} eyes | ${result.slice(0, 300)}`);
      await sleep(1000);
    }
    await sleep(1500);
    clearInterval(tracer);
    reflexes.stop();
    bot.removeListener('death', onDeath);
    const opened = open();
    const pass = opened && !deaths;
    if (!pass) failed++;
    log.info(
      `${pass ? 'PASS' : 'FAIL'} ${which}: ${opened ? (inEnd() ? 'the End portal is open (the bot fell in)' : 'the End portal is open') : 'the End portal is not open'}, ${results.length} call(s), ${countItem(bot, 'ender_eye')} eyes left, ` +
        `lowest air ${lowAir}, deaths ${deaths}, at ${bot.entity.position.floored()}, ${Math.round((Date.now() - t0) / 1000)} s`,
    );
    if (deaths) {
      await sleep(3000);
      bot.respawn?.();
      await sleep(3000);
    }
    // Back from the End for the next case (the next case's tp is in the Overworld).
    if (inEnd()) cmd(`execute in minecraft:overworld run tp ${name} ${X + 0.5} 110 ${Z + 0.5}`);
  }
  fillBox(X0, 8, Z0, X1, 100, Z1, 'air');
  cmd(`forceload remove ${X0} ${Z0} ${X1} ${Z1}`);
  cmd('gamerule advance_time true');
  cmd('difficulty easy');
  cmd(`clear ${name}`);
  bot.quit();
  log.info(failed ? `${failed} of ${CASES.length} portal-lake cases failed` : `PASS: all ${CASES.length} portal-lake cases`);
  setTimeout(() => process.exit(failed ? 1 : 0), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
