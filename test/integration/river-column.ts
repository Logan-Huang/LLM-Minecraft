// A column out of a river, against a real server, no LLM: recording 60's bot, sent to a chicken seen
// up a slope 88 blocks off, walked down to a river and the pathfinder built a free-standing column
// of cobblestone 11 blocks up out of it. From its top every walk failed ("boxed in"), and the tunnel
// behind travelTo bridged 12 blocks at a time out west at y 93, 70 blocks through the air. The test
// goes to that place in the seed-12345 world (the natural terrain is the same on every test server),
// peaceful, by day, reflexes on:
//   column: builds the column (river bed to y 92), puts the bot on top with a stone pickaxe and 64
//           cobblestone, and calls travelTo 64 blocks on west-south-west, as recording 60's did, up to
//           2 times (55 s each, as the agent's actions run). PASS if it never stands on a block it
//           put down more than 3 blocks over what is under it, 2 or more blocks off the column (a
//           bridge through the air), and gets 20 blocks or more on its way, alive.
//   slope:  the bot where recording 60's climbed out of the ground (on the hill at y 91) with 64
//           cobblestone, a walk to the chicken's spot. PASS if it is never up a column of its own 4
//           blocks or more over the ground beside it (the walk itself may fail).
//   npx tsx test/integration/river-column.ts --server-cmd server5/cmd.txt [--case column]
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import pathfinderPkg from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { ControlLock } from '../../src/agent/control.js';
import { createAgentBot } from '../../src/bot/createBot.js';
import { countItem } from '../../src/bot/inventory.js';
import { loadConfig } from '../../src/config.js';
import type { DeathRecord } from '../../src/goals/progress.js';
import { log } from '../../src/log/logger.js';
import { Reflexes, type ReflexHost } from '../../src/reflex/index.js';
import { travelTo } from '../../src/skills/endgame.js';
import { gotoGoal } from '../../src/skills/helpers.js';
import { onHighColumn } from '../../src/skills/nether.js';
import type { SkillContext } from '../../src/skills/types.js';

const { goals } = pathfinderPkg;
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
// Recording 60's places: the column, the spot on the hill it climbed out of the ground at, the chicken.
const COLUMN = new Vec3(-6099986, 92, -1699954);
const HILL = new Vec3(-6099976, 91, -1699942);
const CHICKEN = new Vec3(-6100018, 96, -1700016);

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

const CASES = ['column', 'slope'].filter((c) => !values.case || c === values.case);

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Riv${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd('difficulty peaceful');
  cmd('time set day');
  cmd('gamerule advance_time false');
  cmd(`gamemode survival ${name}`);
  const host = new Host();
  const reflexes = new Reflexes(bot, mcData, host);
  let failed = 0;
  for (const which of CASES) {
    cmd(`clear ${name}`);
    cmd(`effect give ${name} slow_falling 20 0 true`);
    const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
    cmd(`tp ${name} ${COLUMN.x + 0.5} 110 ${COLUMN.z + 0.5}`);
    await Promise.race([moved, sleep(20_000)]);
    await bot.waitForChunksToLoad();
    await sleep(3000);
    // Clear whatever an earlier run left (its column, its bridges), then the column, river bed up.
    cmd(`fill ${COLUMN.x - 30} 83 ${COLUMN.z - 30} ${COLUMN.x + 10} 100 ${COLUMN.z + 10} air replace cobblestone`);
    let bed = 82;
    while (bed > 60 && !['dirt', 'gravel', 'sand', 'clay', 'stone'].some((n) => bot.blockAt(new Vec3(COLUMN.x, bed, COLUMN.z))?.name.includes(n))) bed--;
    if (which === 'column') cmd(`fill ${COLUMN.x} ${bed + 1} ${COLUMN.z} ${COLUMN.x} ${COLUMN.y} ${COLUMN.z} cobblestone`);
    await sleep(1500);
    const start = which === 'column' ? COLUMN.offset(0.5, 1, 0.5) : HILL.offset(0.5, 0, 0.5);
    cmd(`tp ${name} ${start.x} ${start.y} ${start.z}`);
    await sleep(2500);
    for (const item of ['stone_pickaxe', 'iron_sword', 'cobblestone 64', 'bread 16']) cmd(`give ${name} ${item}`);
    cmd(`effect clear ${name}`);
    cmd(`effect give ${name} instant_health 1 10`);
    await sleep(2000);
    log.info(`${which}: at ${bot.entity.position.floored()} (river bed at y ${bed}), ${countItem(bot, 'cobblestone')} cobblestone`);
    reflexes.start();
    let deaths = 0;
    const onDeath = () => {
      deaths++;
    };
    bot.on('death', onDeath);
    // Bridges through the air: standing on cobblestone with more than 3 blocks of air under it, 2 or
    // more blocks off the column. Columns: up one of its own (onHighColumn) away from the start.
    let airBridge = 0;
    let highColumn = 0;
    const tracer = setInterval(() => {
      if (!bot.entity.onGround) return;
      const feet = bot.entity.position.floored();
      const off = Math.hypot(feet.x - COLUMN.x, feet.z - COLUMN.z);
      if (bot.blockAt(feet.offset(0, -1, 0))?.name === 'cobblestone' && off >= 2) {
        let air = 0;
        while (air < 8 && bot.blockAt(feet.offset(0, -2 - air, 0))?.name === 'air') air++;
        if (air > 3 && airBridge++ % 10 === 0) log.info(`  on a bridge ${air} blocks over the ground at ${feet}`);
      }
      if (which === 'slope' && onHighColumn(bot) && highColumn++ % 10 === 0) log.info(`  up a column at ${feet}`);
    }, 250);
    const t0 = Date.now();
    const target = COLUMN.offset(-54, 0, -34); // 64 blocks west-south-west, as recording 60's travel
    for (let turn = 1; turn <= (which === 'column' ? 2 : 1) && !deaths; turn++) {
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
        if (which === 'column') result = String(await travelTo(ctx, target.x, 85, target.z));
        else {
          await gotoGoal(ctx, new goals.GoalNear(CHICKEN.x, CHICKEN.y, CHICKEN.z, 2), 45_000);
          result = 'got there';
        }
      } catch (err) {
        result = `threw: ${(err as Error).message}`;
      } finally {
        host.acting = false;
        release();
      }
      log.info(`  turn ${turn} (${((Date.now() - started) / 1000).toFixed(1)} s): at ${bot.entity.position.floored()}, ${countItem(bot, 'cobblestone')} cobblestone | ${result.slice(0, 300)}`);
      await sleep(1000);
    }
    clearInterval(tracer);
    reflexes.stop();
    bot.removeListener('death', onDeath);
    const p = bot.entity.position;
    const along = which === 'column' ? COLUMN.distanceTo(new Vec3(target.x, COLUMN.y, target.z)) - Math.hypot(target.x - p.x, target.z - p.z) : 0;
    const pass = which === 'column' ? !airBridge && along >= 20 && !deaths : !highColumn && !deaths;
    if (!pass) failed++;
    log.info(
      `${pass ? 'PASS' : 'FAIL'} ${which}: at ${p.floored()}, ${Math.round(along)} blocks on the way, ${countItem(bot, 'cobblestone')} cobblestone, ` +
        `${airBridge} looks on a bridge through the air, ${highColumn} up a column, deaths ${deaths}, ${Math.round((Date.now() - t0) / 1000)} s`,
    );
    if (deaths) {
      await sleep(3000);
      bot.respawn?.();
      await sleep(3000);
    }
  }
  cmd(`fill ${COLUMN.x - 30} 83 ${COLUMN.z - 30} ${COLUMN.x + 10} 100 ${COLUMN.z + 10} air replace cobblestone`);
  cmd('gamerule advance_time true');
  cmd('difficulty easy');
  bot.quit();
  log.info(failed ? `${failed} of ${CASES.length} river-column cases failed` : `PASS: all ${CASES.length} river-column cases`);
  setTimeout(() => process.exit(failed ? 1 : 0), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
