// Out of blocks out on the lava sea, against a real server, no LLM: recording 59's bot, at the end of
// its bridge over the Nether's lava sea with its last 11 netherrack, went to restock from rock up in
// the cavern, and the pathfinder spent the 11 on a pillar towards it. On top, one block wide over open
// air with no blocks left, every leg of findFortress and every explore failed at once, 282 turns in under 4
// minutes. The test builds a lava sea in the Nether (peaceful, by day), a one-wide netherrack bridge
// 30 blocks long at y 57 from a shore of netherrack, 40 blocks of open lava sea on past its end (the
// test's own: no rock to restock from out there), and calls findFortress('south') up to 2 times
// (55 s each, as the agent's actions run), reflexes on:
//   pillar:  the bot on top of an 11-block pillar on the bridge's end, a diamond pickaxe, no blocks.
//            PASS if it gets down (feet under y 60) with blocks in its bag, alive.
//   restock: the bot on the bridge's end with 11 netherrack and a lump of netherrack floating 8 blocks
//            up and 4 to the side (the nearest rock). PASS if it never gets 4 blocks over the bridge
//            within 12 blocks of its end (y 62: a jump or a step up is fine, a pillar towards the lump
//            is not), and either ends with blocks in its bag or got 16 blocks or more past the bridge's
//            end, alive (a run that stayed at the shore with none had passed).
//   reserve: side run 9's bot laid all its blocks in a bridge 99 long and at its end could not wall in
//            when a ghast saw it. The bot on the shore's edge with 40 netherrack and no bridge, the
//            lava sea open to the south. PASS if, out over the lava sea, it never has fewer than 12
//            blocks (the walls round it), it gets 10 blocks or more out, and it lives.
//   npx tsx test/integration/pillar-strand.ts --server-cmd server5/cmd.txt [--case pillar] [--x 6000 --z 6400]
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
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
    case: { type: 'string' },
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
const DECK = 57; // the bridge's blocks; feet on it at 58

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

const CASES = ['pillar', 'restock', 'reserve'].filter((c) => !values.case || c === values.case);

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Pill${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd('difficulty peaceful');
  cmd(`gamemode survival ${name}`);
  const host = new Host();
  const reflexes = new Reflexes(bot, mcData, host);
  let failed = 0;
  for (const [i, which] of CASES.entries()) {
    cmd(`clear ${name}`);
    // Somewhere with no fortress near: a run at X 7408 had one in sight 9 blocks outside the cavern,
    // and the search went for it.
    const bricks = ['nether_bricks', 'nether_brick_fence', 'nether_brick_stairs'].map((n) => mcData.blocksByName[n]!.id);
    let X = X0 + 48 * i;
    for (let tries = 0; ; tries++) {
      cmd(`effect give ${name} slow_falling 30 0 true`);
      cmd(`effect give ${name} fire_resistance 30 0 true`);
      const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
      nether(`tp ${name} ${X} 100 ${Z}`);
      await Promise.race([moved, sleep(15_000)]);
      await bot.waitForChunksToLoad();
      await sleep(3000);
      const fort = bot.findBlocks({ matching: bricks, maxDistance: 80, count: 1 })[0];
      if (!fort || tries >= 4) break;
      log.info(`${which}: a fortress at ${fort} near x ${X}; 512 blocks east instead`);
      X += 512;
    }
    // The cavern (in two fills: one is capped at 32,768 blocks), the lava sea, the shore and the bridge.
    nether(`fill ${X - 8} 32 ${Z - 36} ${X + 8} 82 ${Z - 14} air`);
    nether(`fill ${X - 8} 32 ${Z - 13} ${X + 8} 82 ${Z + 8} air`);
    // On south for 32 more: rock 9 past the bridge's end let a run restock there and never go back.
    nether(`fill ${X - 8} 32 ${Z + 9} ${X + 8} 82 ${Z + 40} air`);
    nether(`fill ${X - 8} 31 ${Z - 36} ${X + 8} 31 ${Z + 40} lava`);
    nether(`fill ${X - 8} 32 ${Z - 36} ${X + 8} ${DECK} ${Z - 30} netherrack`);
    if (which !== 'reserve') nether(`fill ${X} ${DECK} ${Z - 29} ${X} ${DECK} ${Z} netherrack`);
    if (which === 'pillar') nether(`fill ${X} ${DECK + 1} ${Z} ${X} ${DECK + 11} ${Z} netherrack`);
    if (which === 'restock') nether(`fill ${X + 4} ${DECK + 9} ${Z - 2} ${X + 6} ${DECK + 11} ${Z + 2} netherrack`);
    await sleep(1500);
    const top = which === 'pillar' ? DECK + 12 : DECK + 1;
    const startZ = which === 'reserve' ? Z - 30 : Z;
    nether(`tp ${name} ${X + 0.5} ${top} ${startZ + 0.5}`);
    await sleep(2500);
    for (const item of ['diamond_pickaxe', 'iron_sword', 'cooked_beef 16', 'golden_helmet']) cmd(`give ${name} ${item}`);
    if (which === 'restock') cmd(`give ${name} netherrack 11`);
    if (which === 'reserve') cmd(`give ${name} netherrack 40`);
    cmd(`effect clear ${name}`);
    cmd(`effect give ${name} fire_resistance 300 0 true`);
    cmd(`effect give ${name} instant_health 1 10`);
    await sleep(2000);
    reflexes.start();
    let deaths = 0;
    const onDeath = () => {
      deaths++;
    };
    bot.on('death', onDeath);
    let highest = bot.entity.position.y;
    let lowest = bot.entity.position.y;
    let south = bot.entity.position.z;
    // The fewest blocks in the bag out over the lava sea (2 or more past the shore's edge).
    let fewestOut = Infinity;
    const tracer = setInterval(() => {
      south = Math.max(south, bot.entity.position.z);
      if (bot.entity.position.z >= Z - 28 && Math.abs(bot.entity.position.x - X) <= 8) {
        const n = fillerCount({ bot, mcData } as SkillContext);
        if (n < fewestOut) {
          fewestOut = n;
          if (which === 'reserve') log.info(`  out over the lava at ${bot.entity.position.floored()} with ${n} blocks`);
        }
      }
      // Heights by the bridge's end only (the lump is there): restocking in the rock past the shore,
      // a run climbed the cavern's own floor to y 62.
      if (Math.abs(bot.entity.position.x - X) > 10 || Math.abs(bot.entity.position.z - Z) > 12) return;
      const y = bot.entity.position.y;
      if (y > highest && y > DECK + 2.5) log.info(`  up to y ${y.toFixed(1)} at ${bot.entity.position.floored()}`);
      highest = Math.max(highest, y);
      lowest = Math.min(lowest, y);
    }, 200);
    log.info(`${which}: at ${bot.entity.position.floored()} with ${fillerCount({ bot, mcData } as SkillContext)} blocks`);
    const t0 = Date.now();
    const ok = () =>
      which === 'pillar'
        ? bot.entity.position.y < DECK + 3 && fillerCount({ bot, mcData } as SkillContext) > 0
        : which === 'reserve'
          ? fewestOut >= 12 && south - startZ >= 10
          : highest < DECK + 5 && (fillerCount({ bot, mcData } as SkillContext) > 0 || south - Z >= 16);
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
        result = String(await findFortress(ctx, 'south'));
      } catch (err) {
        result = `threw: ${(err as Error).message}`;
      } finally {
        host.acting = false;
        release();
      }
      log.info(`  turn ${turn} (${((Date.now() - started) / 1000).toFixed(1)} s): at ${bot.entity.position.floored()}, ${fillerCount(ctx)} blocks | ${result.slice(0, 300)}`);
      if (which === 'pillar' && ok()) break;
      await sleep(1000);
    }
    clearInterval(tracer);
    reflexes.stop();
    bot.removeListener('death', onDeath);
    const pass = ok() && !deaths;
    if (!pass) failed++;
    log.info(
      `${pass ? 'PASS' : 'FAIL'} ${which}: at ${bot.entity.position.floored()}, ${fillerCount({ bot, mcData } as SkillContext)} blocks, ` +
        `y from ${lowest.toFixed(1)} to ${highest.toFixed(1)}, farthest south ${Math.floor(south) - Z} past the bridge's end, fewest blocks out over the lava ${fewestOut}, deaths ${deaths}, ${Math.round((Date.now() - t0) / 1000)} s`,
    );
    if (deaths) {
      await sleep(3000);
      bot.respawn?.();
      await sleep(3000);
    }
  }
  cmd('difficulty easy');
  bot.quit();
  log.info(failed ? `${failed} of ${CASES.length} pillar-strand cases failed` : `PASS: all ${CASES.length} pillar-strand cases`);
  setTimeout(() => process.exit(failed ? 1 : 0), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
