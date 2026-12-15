// A creeper following a bot with no weapon, against a real server, no LLM. Recording 71's bot came
// out of its night hole with nothing after a death and ran from creepers 17 times in 88 s at full
// health: each run ended with the creeper 12 blocks off, inside the 16 a creeper follows to, and the
// next began 1 to 5 s later, cutting short the turns that were to get logs for a pickaxe.
//
//   npx tsx test/integration/creeper-chase.ts [--server-cmd server/cmd.txt] [--seconds 60]
//
// The bot stands in the middle of a walled stone platform in the sky (x/z 7300, 81 across, y 180),
// daytime, nothing in its hands, reflexes on and nothing else; a creeper is summoned 10 blocks off.
// Passes when the bot ran at most 3 times in the time given and lost no health.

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

const { values } = parseArgs({
  options: {
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    seconds: { type: 'string', default: '60' },
  },
});
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const C = 7300, TOP = 180, R = 40;
const SECONDS = Math.max(20, Number(values.seconds) || 60);

class Host implements ReflexHost {
  readonly control = new ControlLock();
  notes: string[] = [];
  deaths: DeathRecord[] = [];
  isActing() {
    return false;
  }
  isPaused() {
    return false;
  }
  interruptAction() {}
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
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Chase${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd('difficulty easy');
  cmd('gamerule spawn_mobs false');
  cmd('gamerule advance_time false');
  cmd('time set 1000');
  cmd(`forceload add ${C - R - 2} ${C - R - 2} ${C + R + 2} ${C + R + 2}`);
  cmd(`kill @e[type=!player,x=${C},y=${TOP},z=${C},distance=..80]`);
  cmd(`fill ${C - R} ${TOP - 1} ${C - R} ${C + R} ${TOP} ${C + R} stone`);
  cmd(`fill ${C - R} ${TOP + 1} ${C - R} ${C + R} ${TOP + 4} ${C + R} air`);
  cmd(`fill ${C - R} ${TOP + 5} ${C - R} ${C + R} ${TOP + 8} ${C + R} air`);
  // A wall three high round the edge, so neither falls off.
  cmd(`fill ${C - R} ${TOP + 1} ${C - R} ${C + R} ${TOP + 3} ${C - R} stone`);
  cmd(`fill ${C - R} ${TOP + 1} ${C + R} ${C + R} ${TOP + 3} ${C + R} stone`);
  cmd(`fill ${C - R} ${TOP + 1} ${C - R} ${C - R} ${TOP + 3} ${C + R} stone`);
  cmd(`fill ${C + R} ${TOP + 1} ${C - R} ${C + R} ${TOP + 3} ${C + R} stone`);
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`effect clear ${name}`);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${C + 0.5} ${TOP + 1} ${C + 0.5}`);
  await Promise.race([moved, sleep(10_000)]);
  await bot.waitForChunksToLoad();
  await sleep(3000);
  const host = new Host();
  const reflexes = new Reflexes(bot, mcData, host);
  reflexes.start();
  const h0 = bot.health;
  let low = bot.health;
  const watch = setInterval(() => (low = Math.min(low, bot.health)), 100);
  cmd(`summon creeper ${C + 10.5} ${TOP + 1} ${C + 0.5}`);
  const t0 = Date.now();
  while (Date.now() - t0 < SECONDS * 1000 && !host.deaths.length && bot.health > 0) await sleep(500);
  await reflexes.waitForCalm(15_000).catch(() => {});
  reflexes.stop();
  clearInterval(watch);
  const runs = reflexes.history.filter((h) => h.name === 'flee');
  const creeper = Object.values(bot.entities).find((e) => e.name === 'creeper');
  const dist = creeper ? creeper.position.distanceTo(bot.entity.position).toFixed(1) : 'gone';
  const ok = runs.length >= 1 && runs.length <= 3 && low >= h0 && !host.deaths.length;
  log.info(`${ok ? 'PASS' : 'FAIL'} creeper chase: ${runs.length} runs in ${SECONDS} s (${runs.map((h) => (h.note ?? h.error ?? '').replace(/^Ran from .*?: /, '')).join(' / ')}) | creeper now ${dist} | health ${h0} → lowest ${low}, deaths ${host.deaths.length}`);
  cmd(`kill @e[type=!player,x=${C},y=${TOP},z=${C},distance=..80]`);
  cmd(`forceload remove ${C - R - 2} ${C - R - 2} ${C + R + 2} ${C + R + 2}`);
  cmd('gamerule spawn_mobs true');
  cmd('gamerule advance_time true');
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
