// On toward a place across the Nether's lava sea after a leg's tunnel stopped at the sea with too little
// of the call left to go up over it, against a real server, no LLM. Recording 76's bot, on its way back
// to its portal for food, was stopped by the lava at y 29 with 10 s of its travelTo call left; the walk
// in those 10 s took it 6 down beside the sea, and the walks of the calls after went on under the sea,
// down through the rock to the bedrock, where gravel fell on its head 14 times and took it from 17
// health to 1.
//
//   npx tsx test/integration/sea-stop.ts [--server-cmd server/cmd.txt] [--at=x,y,z --to=x,y,z] [--calls n] [--filler n] [--blaze still|live]
//
// It starts the bot where that tunnel stopped, as if stopped there just now (noteSeaStop, where the code
// has it), then calls travelTo(place) once with 18 s left, as that call had, and up to 3 times more with
// 60 s each, as the scripted planner's calls have (with --calls, n calls in all). It is given a
// diamond pickaxe, an iron sword, iron armour, food and 128 netherrack, or n with --filler.
//
// In the Nether at x 8400, z 8400, in a shell of netherrack (no lava from round about pours in), the
// rock up to y 22 and open air over y 31 up to a roof at y 64: the lava sea from y 23 to 31 for x 8403
// to 8445; west of it rock up to y 40, with a tunnel at y 29 and 30 from x 8396 to 8401 that stops one
// block short of the lava; east of it rock up to y 44. The bot starts at the tunnel's end at (8401, 29,
// 8400); the place is on the east rock at (8466, 45, 8400). PASS: never in lava, never down under the
// sea's floor (y 23 or lower east of x 8401), and 12 or more blocks on east.
//
// With --at and --to it builds nothing: the bot starts at --at in the Nether as it stands on the server
// (recording 76's own terrain, its region files copied to the test server: --at=-633,29,42
// --to=-75,45,41, its portal; the = keeps the minus sign from reading as an option) and the place is --to. PASS there: never in lava, never below y 24 (that
// bot's next walk went down to y 23, and on under the sea), and 12 or more blocks on toward the place.
// With --fresh as well, nothing is noted and every call has 60 s: for a start before the stop, on
// terrain as it was before that bot came by (the regions taken away, so the server makes them anew):
// --at=-670,44,39, where the call that was stopped at the sea began, the air pocket it stood in dug out
// and a block put under its feet if there is none. Recording 80's way back to its portal:
// --at=53,65,-280 --to=-36,45,39 (that bot stood on its own bridge over the sea there, and its next
// walk built it up 34 blocks).
//
// The reflexes run as in a game, each call waiting for them to be calm first, as the agent's turns do
// (a magma cube that came with recording 76's regions killed a bot with none, as it dug rock at the
// shore). A death, or the bot out of the Nether at the end, is a FAIL whatever else.
//
// With --blaze (the built sea only), a blaze over the sea 10 blocks off the bridge's line and 17 above
// it, 20 to 28 blocks from the bridge the whole way across (any blaze there from a run before is killed
// first: the first version left them, and later runs on a server met more and more of them): `still` (no AI: it neither moves nor
// shoots) for the walls a blaze in sight puts up on a bridge one wide, `live` for its fireballs. A
// bot with a sword and no bow, on recording 76's terrain, was walled in on its bridge over the sea by
// a blaze from a fortress 18 to 26 blocks off three calls running, and got 3 blocks on in 8 calls.
// PASS there as well: the sea crossed (on to x 8446 or more, the far shore).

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
import * as endgame from '../../src/skills/endgame.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({
  options: {
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    at: { type: 'string' },
    calls: { type: 'string' },
    filler: { type: 'string' },
    fresh: { type: 'boolean', default: false },
    to: { type: 'string' },
    blaze: { type: 'string' },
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
const X = 8400, Z = 8400;
const xyz = (s: string | undefined) => (s ? s.split(',').map(Number) : undefined);
const AT = xyz(values.at);
const TO = xyz(values.to);
const BUILT = !AT;
const FRESH = Boolean(values.fresh);

class Host implements ReflexHost {
  readonly control = new ControlLock();
  acting = false;
  abort?: AbortController;
  isActing() {
    return this.acting;
  }
  isPaused() {
    return false;
  }
  interruptAction(reason: string) {
    if (this.acting) this.abort?.abort(new Error(reason));
  }
  note(text: string) {
    log.info(`note → ${text}`);
  }
  turnNumber() {
    return 0;
  }
  recordDeath(_d: DeathRecord) {}
}

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Sea${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`gamemode survival ${name}`);
  cmd('gamerule spawn_mobs false');
  if (BUILT) await build();
  else nether(`forceload add ${AT![0] - 32} ${AT![2] - 32} ${AT![0] + 32} ${AT![2] + 32}`);
  if (FRESH) {
    await sleep(3000);
    nether(`fill ${AT![0]} ${AT![1]} ${AT![2]} ${AT![0]} ${AT![1] + 1} ${AT![2]} air`);
    // A block to stand on if there is none (a start on the bot's own bridge, over the sea).
    nether(`fill ${AT![0]} ${AT![1] - 1} ${AT![2]} ${AT![0]} ${AT![1] - 1} ${AT![2]} netherrack keep`);
  }
  // Into the Nether, and wait till the bot is there: with its regions taken away the server makes them
  // first, and a forced move can come before the change of dimension (two fresh starts read their
  // start in the Overworld).
  const to = BUILT ? new Vec3(X + 1.5, 29, Z + 0.5) : new Vec3(AT![0] + 0.5, AT![1], AT![2] + 0.5);
  const inNether = () => /nether/.test(String(bot.game?.dimension ?? '')) && bot.entity.position.distanceTo(to) < 3;
  for (let tries = 0; tries < 3 && !inNether(); tries++) {
    const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
    nether(`tp ${name} ${to.x} ${to.y} ${to.z} ${BUILT ? 90 : -90} 0`);
    await Promise.race([moved, sleep(8000)]);
    for (let i = 0; i < 40 && !inNether(); i++) await sleep(500);
  }
  cmd(`clear ${name}`);
  const filler = values.filler ? Number(values.filler) : 128;
  for (const item of ['diamond_pickaxe', ...Array.from({ length: Math.ceil(filler / 64) }, (_, i) => `netherrack ${Math.min(64, filler - i * 64)}`), 'cooked_beef 16', 'iron_sword', 'iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots']) cmd(`give ${name} ${item}`);
  cmd(`effect give ${name} minecraft:saturation 5 10 true`);
  const BLAZE = BUILT ? values.blaze : undefined;
  // No blaze left from a run before (the one summoned is kept from despawning): one at a time.
  if (BUILT) nether(`kill @e[type=blaze,x=${X - 30},y=0,z=${Z - 16},dx=110,dy=128,dz=32]`);
  if (BLAZE) nether(`summon blaze ${X + 24.5} 58 ${Z + 10.5} {PersistenceRequired:1b${BLAZE === 'still' ? ',NoAI:1b' : ''}}`);
  await bot.waitForChunksToLoad();
  await sleep(3000);
  const start = bot.entity.position.clone();
  log.info(`start at ${start} in ${bot.game.dimension}`);
  const seam = (endgame as unknown as { noteSeaStop?: (b: object, at: Vec3) => void }).noteSeaStop;
  if (seam && !FRESH) seam(bot, start);
  log.info(FRESH ? 'nothing noted: a start before the stop' : seam ? 'noted the stop at the sea' : 'no noteSeaStop in this code');
  let burnt = '';
  let under = '';
  let lowest = start.y;
  let highest = start.y;
  let died = '';
  const host = new Host();
  const reflexes = new Reflexes(bot, mcData, host);
  bot.on('death', () => {
    if (!died) died = `died near ${bot.entity.position.floored()}`;
    host.abort?.abort(new Error('died'));
  });
  reflexes.start();
  const watch = setInterval(() => {
    const p = bot.entity.position;
    lowest = Math.min(lowest, p.y);
    highest = Math.max(highest, p.y);
    const inLava = (bot.entity as unknown as { isInLava?: boolean }).isInLava || bot.blockAt(p.offset(0, 0.1, 0))?.name === 'lava';
    if (!burnt && inLava) {
      burnt = `in lava at ${p.floored()} (health ${bot.health.toFixed(0)})`;
      host.abort?.abort(new Error('in lava'));
    }
    if (!under && (BUILT ? p.y < 23.5 && p.x >= X + 2 : p.y < 24)) under = `under the sea at ${p.floored()}`;
  }, 50);
  const results: string[] = [];
  const t00 = Date.now();
  const place = TO ? new Vec3(TO[0], TO[1], TO[2]) : new Vec3(X + 66, 45, Z);
  for (let i = 0; i < (values.calls ? Number(values.calls) : FRESH ? 5 : 4) && !burnt && !died; i++) {
    // As the agent does before each turn: let the reflexes finish.
    if (i > 0) await reflexes.waitForCalm(30_000).catch(() => {});
    const release = await host.control.acquire('action');
    host.acting = true;
    host.abort = new AbortController();
    const ctx = { bot, mcData, signal: host.abort.signal, deadline: Date.now() + (i === 0 && !FRESH ? 18_000 : 60_000), log: (m: string) => log.info(`  ${m}`) } as unknown as SkillContext;
    const t0 = Date.now();
    let r: string;
    try {
      r = await endgame.travelTo(ctx, place.x, place.y, place.z);
    } catch (e) {
      r = `threw: ${(e as Error).message}`;
    } finally {
      host.acting = false;
      release();
    }
    results.push(`call ${i + 1}: ${r.slice(0, 200)} | at ${bot.entity.position.floored()} in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
    log.info(results.at(-1)!);
    if (/Arrived/.test(r)) break;
  }
  clearInterval(watch);
  reflexes.stop();
  const p = bot.entity.position;
  const out = /nether/.test(String(bot.game.dimension)) ? '' : `out of the Nether (${bot.game.dimension})`;
  const on = Math.round(Math.hypot(place.x - start.x, place.z - start.z) - Math.hypot(place.x - p.x, place.z - p.z));
  const across = !BLAZE || p.x >= X + 46;
  const ok = !burnt && !under && !died && !out && on >= 12 && across;
  const ran = reflexes.history.map((h) => h.name);
  const pick = bot.inventory.items().find((i) => i.name === 'diamond_pickaxe') as unknown as { durabilityUsed?: number } | undefined;
  const wear = pick ? `diamond pickaxe ${pick.durabilityUsed ?? '?'} uses spent` : 'diamond pickaxe gone';
  log.info(`${ok ? 'PASS' : 'FAIL'}: ${[died, out].filter(Boolean).map((t) => `${t}; `).join('')}${burnt || 'never in lava'}; ${under || 'never under the sea'}; reflexes: ${ran.length ? [...new Set(ran)].join(', ') : 'none'}; lowest y ${lowest.toFixed(1)}, highest ${highest.toFixed(1)}; ${wear}; ${on} blocks on toward the place, at ${p.floored()}, health ${bot.health.toFixed(0)}, ${((Date.now() - t00) / 1000).toFixed(0)} s${BLAZE ? `; ${across ? 'across the sea' : 'not across the sea'}, walled in ${ran.filter((n) => n === 'hide').length} times, ${bot.inventory.items().filter((i) => i.name === 'netherrack').reduce((n, i) => n + i.count, 0)} netherrack left` : ''}\n${results.join('\n')}`);
  if (BUILT) nether(`kill @e[type=blaze,x=${X - 30},y=0,z=${Z - 16},dx=110,dy=128,dz=32]`);
  if (BUILT) nether(`forceload remove ${X - 30} ${Z - 16} ${X + 80} ${Z + 16}`);
  else nether(`forceload remove ${AT![0] - 32} ${AT![2] - 32} ${AT![0] + 32} ${AT![2] + 32}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

async function build() {
  nether(`forceload add ${X - 30} ${Z - 16} ${X + 80} ${Z + 16}`);
  for (let x = X - 28; x <= X + 78; x += 20) nether(`fill ${x} 5 ${Z - 12} ${Math.min(X + 78, x + 19)} 64 ${Z + 12} netherrack`);
  for (let x = X - 27; x <= X + 77; x += 20) nether(`fill ${x} 32 ${Z - 11} ${Math.min(X + 77, x + 19)} 63 ${Z + 11} air`);
  nether(`fill ${X + 3} 23 ${Z - 11} ${X + 45} 31 ${Z + 11} lava`);
  nether(`fill ${X - 27} 32 ${Z - 11} ${X + 2} 40 ${Z + 11} netherrack`);
  nether(`fill ${X + 46} 32 ${Z - 11} ${X + 77} 44 ${Z + 11} netherrack`);
  nether(`fill ${X - 4} 29 ${Z} ${X + 1} 30 ${Z} air`);
  await sleep(3000);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
