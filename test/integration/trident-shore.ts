// Drowned with tridents in the water by night, the bot on the shore, against a real server, no LLM.
// The pearls bench's night run (unrecorded) started on a shore: the bot killed 5 drowned that came
// at it, came out of the water onto the bank at 16 health, and stood there idle while tridents from
// the water took it to 8 in 4 s (no reflex stirred), then fled, ate and fought by turns among 6
// drowned until it died 30 s later, with its iron armour, bow and 7 blaze rods.
//
//   npx tsx test/integration/trident-shore.ts [--server-cmd server/cmd.txt] [--seconds 90] [--drowned 3]
//
// In the sky over x/z 8700: a stone slab with a sea dug into its east half (20 across, 6 deep, its
// top at the shore's level, as a beach meets the sea), land 56 blocks deep to the west of it, all
// walled in with bedrock (with 24, the first tries ran into the walled corner and were cut down
// there, which open land would not do). Midnight, mobs not spawning, the time held. The bot stands on the shore 3 blocks from the
// water in iron armour with an iron sword, a shield, a bow and 32 arrows and cooked beef, reflexes on
// and nothing else.
// Drowned holding tridents are summoned in the water 6 to 9 blocks off. Passes when the bot is
// alive at the end and its health never went under 8.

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
    seconds: { type: 'string', default: '90' },
    drowned: { type: 'string', default: '3' },
  },
});
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// The slab: x C-W..C+R, z C-R..C+R, its top at y TOP; the sea x C..C+19, z C-10..C+10, water y TOP-5..TOP.
const C = 8700, TOP = 169, R = 24, W = 56;
const SECONDS = Math.max(20, Number(values.seconds) || 90);
const N = Math.max(1, Math.min(6, Number(values.drowned) || 3));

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
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Tride${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd('difficulty easy');
  cmd('gamerule spawn_mobs false');
  cmd('gamerule advance_time false');
  cmd('time set 18000');
  cmd(`forceload add ${C - W - 2} ${C - R - 2} ${C + R + 2} ${C + R + 2}`);
  cmd(`kill @e[type=!player,x=${C},y=${TOP},z=${C},distance=..80]`);
  // Stone in two bands (a fill changes 32768 blocks at most), air over it, then the sea.
  cmd(`fill ${C - W} ${TOP - 9} ${C - R} ${C + R} ${TOP - 5} ${C + R} stone`);
  cmd(`fill ${C - W} ${TOP - 4} ${C - R} ${C + R} ${TOP} ${C + R} stone`);
  cmd(`fill ${C - W} ${TOP + 1} ${C - R} ${C + R} ${TOP + 8} ${C + R} air`);
  cmd(`fill ${C} ${TOP - 5} ${C - 10} ${C + 19} ${TOP} ${C + 10} water`);
  // Bedrock walls four high round the slab, so nothing walks or swims off it.
  for (const [x1, z1, x2, z2] of [
    [C - W - 1, C - R - 1, C + R + 1, C - R - 1],
    [C - W - 1, C + R + 1, C + R + 1, C + R + 1],
    [C - W - 1, C - R - 1, C - W - 1, C + R + 1],
    [C + R + 1, C - R - 1, C + R + 1, C + R + 1],
  ]) cmd(`fill ${x1} ${TOP - 9} ${z1} ${x2} ${TOP + 4} ${z2} bedrock`);
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`effect clear ${name}`);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${C - 3 + 0.5} ${TOP + 1} ${C + 0.5} -90 0`);
  await Promise.race([moved, sleep(10_000)]);
  await bot.waitForChunksToLoad();
  for (const g of ['iron_sword', 'shield', 'bow', 'arrow 32', 'cooked_beef 16', 'cobblestone 32']) cmd(`give ${name} ${g}`);
  for (const [slot, item] of [
    ['head', 'iron_helmet'],
    ['chest', 'iron_chestplate'],
    ['legs', 'iron_leggings'],
    ['feet', 'iron_boots'],
  ]) cmd(`item replace entity ${name} armor.${slot} with ${item}`);
  cmd(`effect give ${name} instant_health 1 5`);
  await sleep(3000);
  const host = new Host();
  const reflexes = new Reflexes(bot, mcData, host);
  reflexes.start();
  const h0 = bot.health;
  let low = bot.health;
  let died = 0;
  bot.on('death', () => {
    died++;
  });
  const watch = setInterval(() => (low = Math.min(low, bot.health)), 100);
  const spots = [
    [6, 0],
    [8, -3],
    [8, 3],
    [9, -6],
    [9, 6],
    [7, 1],
  ];
  for (const [dx, dz] of spots.slice(0, N)) {
    cmd(`summon drowned ${C + dx! + 0.5} ${TOP - 3} ${C + dz! + 0.5} {PersistenceRequired:1b,equipment:{mainhand:{id:"minecraft:trident",count:1}},drop_chances:{mainhand:0.0f}}`);
  }
  const t0 = Date.now();
  while (Date.now() - t0 < SECONDS * 1000 && !died) await sleep(500);
  await reflexes.waitForCalm(15_000).catch(() => {});
  reflexes.stop();
  clearInterval(watch);
  const drowned = Object.values(bot.entities).filter((e) => e.name === 'drowned');
  const nearest = drowned.length ? Math.min(...drowned.map((e) => e.position.distanceTo(bot.entity.position))).toFixed(1) : 'none';
  const ran = reflexes.history.map((h) => h.name).reduce<Record<string, number>>((m, n) => ((m[n] = (m[n] ?? 0) + 1), m), {});
  const ok = !died && low >= 8;
  log.info(
    `${ok ? 'PASS' : 'FAIL'} trident shore: ${N} drowned with tridents, ${SECONDS} s | health ${h0} → lowest ${low.toFixed(1)}, now ${bot.health.toFixed(1)}, ${died ? 'died' : 'alive'} | ${drowned.length} drowned left, nearest ${nearest} | at ${bot.entity.position.floored()} | reflexes ${JSON.stringify(ran)}`,
  );
  cmd(`kill @e[type=!player,x=${C},y=${TOP},z=${C},distance=..80]`);
  cmd(`fill ${C - W - 1} ${TOP - 9} ${C - R - 1} ${C + R + 1} ${TOP - 5} ${C + R + 1} air`);
  cmd(`fill ${C - W - 1} ${TOP - 4} ${C - R - 1} ${C + R + 1} ${TOP} ${C + R + 1} air`);
  cmd(`fill ${C - W - 1} ${TOP + 1} ${C - R - 1} ${C + R + 1} ${TOP + 4} ${C + R + 1} air`);
  cmd(`forceload remove ${C - W - 2} ${C - R - 2} ${C + R + 2} ${C + R + 2}`);
  cmd('gamerule spawn_mobs true');
  cmd('gamerule advance_time true');
  cmd('time set 1000');
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
