// Into a Nether portal whose doorway on the bot's side is open two blocks down to lava, against a real
// server, no LLM. Side run 12's bot, back for food, came to its portal in the basalt deltas beside such
// a doorway, walked at the portal blind (stepInto) and hung crouched at the edge of the hole (the edge
// guard's sneak) until its turn ran out. The stop (haltBot: the pathfinder's full stop puts the bot in
// the middle of its block) then put it over the hole, it dropped into the lava and burned to death two
// blocks from the portal.
//
//   npm run test:portal-hole -- [--server-cmd server/cmd.txt] [--case door|halt] [--blocks 16] [--ticks]
//
// --case door (the default): stepInto() from the cell beside the doorway, as side run 12's bot did. A
// watchdog stands in for the turn running out: once the bot has stood crouched with the forward key
// held and its middle over the hole for 1 s (hung at the edge), or after 45 s, the call is stopped
// (abort and haltBot, as the agent loop stops an action). Passes when the bot is through the portal, never in lava and lost no
// health.
// --case halt: the stop alone. The bot is walked at the hole (forward held, as the step in does) until
// the edge guard holds it at the edge, then stopped with haltBot. Passes when it is still up on the
// floor 3 s later, never in lava and lost no health.
// --blocks: netherrack carried (0: none to fill the hole with).
// --ticks: every physics tick for 12 s (position, speed, yaw, keys), and who let go of the keys. It
// showed the pathfinder's search going on after its goal was reached, stopping the bot every tick (see
// endSearchOnArrival): with the doorway floored, the step in stood 5 s rocking in the doorway.
//
// In the Nether at x -2600, z 2800, in a shell of netherrack: the floor at y 80, the portal at x -2600 facing
// west and east, two wide (z 2799, 2800) and three high in an obsidian frame, lit. The west doorways
// (x -2601, z 2799 and 2800) have no floor: air at y 80 and 79, lava at 78. The bot starts in the
// cell west of the doorway, x -2602, z 2799.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { haltBot } from '../../src/bot/halt.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { stepInto } from '../../src/skills/progression.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({
  options: {
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    case: { type: 'string', default: 'door' },
    blocks: { type: 'string', default: '16' },
    ticks: { type: 'boolean', default: false },
  },
});
const CASE = values.case === 'halt' ? 'halt' : 'door';
const BLOCKS = Number(values.blocks);
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const nether = (c: string) => cmd(`execute in minecraft:the_nether run ${c}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = -2600, Z = 2800, F = 80;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Hole${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd('difficulty peaceful');
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  // The scene is built in chunks kept loaded, before the bot comes: put there first, in rock or lava
  // as it was, the bot was hurt and set on fire before the test began.
  nether(`forceload add ${X - 16} ${Z - 16} ${X + 16} ${Z + 16}`);
  await sleep(4000);
  // A shell of netherrack round all of it: open to the Nether round about, lava from outside ran in
  // over the floor.
  const box = `${X - 10} ${F + 1} ${Z - 10} ${X + 10} ${F + 12} ${Z + 10}`;
  nether(`fill ${X - 11} ${F - 6} ${Z - 11} ${X + 11} ${F + 13} ${Z + 11} netherrack`);
  nether(`fill ${box} air`);
  // The frame (obsidian, 4 wide and 5 high, its bottom row in the floor), then the portal inside it.
  nether(`fill ${X} ${F} ${Z - 2} ${X} ${F + 4} ${Z + 1} obsidian`);
  nether(`fill ${X} ${F + 1} ${Z - 1} ${X} ${F + 3} ${Z} nether_portal[axis=z]`);
  // The west doorways' floor: open two blocks down to lava.
  nether(`fill ${X - 1} ${F - 1} ${Z - 1} ${X - 1} ${F} ${Z} air`);
  nether(`fill ${X - 1} ${F - 2} ${Z - 1} ${X - 1} ${F - 2} ${Z} lava`);
  await sleep(1500);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  nether(`tp ${name} ${X - 1.5} ${F + 1} ${Z - 0.5} 90 0`);
  await Promise.race([moved, sleep(15_000)]);
  await bot.waitForChunksToLoad();
  await sleep(2000);
  cmd(`effect clear ${name}`);
  cmd(`give ${name} diamond_pickaxe`);
  if (BLOCKS > 0) cmd(`give ${name} netherrack ${BLOCKS}`);
  await sleep(1500);
  const from = String(bot.game.dimension);
  const portalId = mcData.blocksByName.nether_portal!.id;
  const q = new Vec3(X, F + 1, Z - 1);
  const ac = new AbortController();
  const ctx: SkillContext = { bot, mcData, signal: ac.signal, deadline: Date.now() + 58_000, log: (m) => log.info(`  ${m}`) };
  const f = bot.entity.position;
  log.info(
    `case ${CASE}: at ${f.x.toFixed(2)}, ${f.y.toFixed(2)}, ${f.z.toFixed(2)} on ${bot.blockAt(f.floored().offset(0, -1, 0))?.name}; portal ${bot.blockAt(q)?.name}; doorway floor ${bot.blockAt(new Vec3(X - 1, F, Z - 1))?.name}, under it ${bot.blockAt(new Vec3(X - 1, F - 2, Z - 1))?.name}; ${BLOCKS} netherrack; health ${bot.health}`,
  );
  const hp0 = bot.health;
  let low = hp0;
  let lava = false;
  bot.on('health', () => {
    if (bot.health < low) {
      const e = bot.entity as unknown as { position: Vec3; onGround: boolean; isInLava?: boolean };
      const at = e.position;
      log.info(`hurt: ${low} -> ${bot.health} at ${at.x.toFixed(2)}, ${at.y.toFixed(2)}, ${at.z.toFixed(2)}, in lava ${Boolean(e.isInLava)}, on ground ${e.onGround}, feet in ${bot.blockAt(at.floored())?.name}`);
    }
    low = Math.min(low, bot.health);
  });
  bot.on('forcedMove', () => {
    const at = bot.entity.position;
    log.info(`moved by the server to ${at.x.toFixed(2)}, ${at.y.toFixed(2)}, ${at.z.toFixed(2)}`);
  });
  const t0 = Date.now();
  let last = bot.entity.position.clone();
  let stillSince = Date.now();
  let lastLine = 0;
  let stopped = '';
  const stop = (why: string) => {
    if (stopped) return;
    stopped = `${why} at ${((Date.now() - t0) / 1000).toFixed(1)} s, at ${bot.entity.position.x.toFixed(2)}, ${bot.entity.position.y.toFixed(2)}, ${bot.entity.position.z.toFixed(2)}`;
    log.info(`stopping: ${stopped}`);
    ac.abort();
    haltBot(bot);
  };
  // Where it went, and the watchdog: a line each time the feet move a quarter block; hung at an edge
  // (crouched, forward held, still) for 1.5 s, the turn runs out.
  const trace = setInterval(() => {
    const e = bot.entity as unknown as { position: Vec3; onGround: boolean; isInLava?: boolean };
    if (e.isInLava && !lava) {
      const near: string[] = [];
      const c0 = e.position.floored();
      for (let dx = -1; dx <= 1; dx++) for (let dy = -3; dy <= 2; dy++) for (let dz = -1; dz <= 1; dz++) {
        const b = bot.blockAt(c0.offset(dx, dy, dz));
        if (b?.name === 'lava') near.push(`${b.position.x},${b.position.y},${b.position.z}`);
      }
      log.info(`in lava at ${e.position.x.toFixed(2)}, ${e.position.y.toFixed(2)}, ${e.position.z.toFixed(2)}; lava at ${near.join(' ') || 'none near'}`);
    }
    if (e.isInLava) lava = true;
    const p = e.position;
    const c = bot.controlState;
    const moved = p.distanceTo(last) >= 0.25;
    if (moved || Date.now() - lastLine >= 500) {
      const keys = (['forward', 'back', 'left', 'right', 'jump', 'sneak', 'sprint'] as const).filter((k) => c[k]).join('+');
      const goal = (bot.pathfinder as unknown as { goal?: object | null }).goal;
      log.debug(`at ${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)} health ${bot.health} ground ${e.onGround} keys ${keys || '-'} path ${bot.pathfinder.isMoving() ? 'moving' : '-'} goal ${goal ? goal.constructor.name : '-'}`);
      lastLine = Date.now();
    }
    if (moved) {
      last = p.clone();
      stillSince = Date.now();
    }
    const over = bot.blockAt(p.floored().offset(0, -1, 0))?.boundingBox !== 'block';
    if (CASE === 'door' && c.sneak && c.forward && e.onGround && over && Date.now() - stillSince > 1000) stop('hung crouched at an edge, its middle over the hole, for 1 s: the turn runs out');
    if (Date.now() - t0 > 45_000) stop('45 s');
  }, 50);
  // --ticks: every physics tick for 12 s, to see what steers the bot.
  if (values.ticks) {
    const until = Date.now() + 12_000;
    const tick = () => {
      if (Date.now() > until) return void bot.removeListener('physicsTick', tick);
      const e = bot.entity as unknown as { position: Vec3; velocity: Vec3; yaw: number; onGround: boolean; isCollidedHorizontally?: boolean };
      const c = bot.controlState;
      const keys = (['forward', 'back', 'left', 'right', 'jump', 'sneak', 'sprint'] as const).filter((k) => c[k]).join('+');
      log.debug(`tick ${e.position.x.toFixed(3)} ${e.position.y.toFixed(2)} ${e.position.z.toFixed(3)} v ${e.velocity.x.toFixed(3)} ${e.velocity.z.toFixed(3)} yaw ${e.yaw.toFixed(2)} keys ${keys || '-'} hcol ${Boolean(e.isCollidedHorizontally)}`);
    };
    bot.on('physicsTick', tick);
    // Who lets go of the keys: each new caller of clearControlStates, with its stack.
    const seen = new Set<string>();
    const clear = bot.clearControlStates.bind(bot);
    bot.clearControlStates = () => {
      const stack = (new Error().stack ?? '').split('\n').slice(2, 9).map((l) => l.trim()).join(' < ');
      if (Date.now() <= until) {
        const short = stack.split(' < ').slice(0, 3).map((f) => f.replace(/\(.*[/\\]([^/\\]+:\d+):\d+\)/, '$1')).join(' < ');
        if (!seen.has(stack)) seen.add(stack), log.debug(`clearControlStates from ${stack}`);
        else log.debug(`clearControlStates again: ${short}`);
      }
      clear();
    };
  }
  let res = '';
  if (CASE === 'door') {
    try {
      await stepInto(ctx, q, portalId, from);
      res = 'stepInto returned';
    } catch (e) {
      res = `stepInto threw: ${(e as Error).message}`;
    }
    if (String(bot.game.dimension) === from && !stopped) await sleep(3000);
  } else {
    // At the hole as the step in goes: looking at the portal, forward held, until held at the edge.
    const target = q.offset(0.5, 1.6, 0.5);
    const until = Date.now() + 6000;
    while (Date.now() < until && !lava) {
      await bot.lookAt(target, true);
      bot.setControlState('forward', true);
      await sleep(100);
      if (Date.now() - stillSince > 1000 && bot.entity.onGround) break;
    }
    stop(`held at the edge (sneak ${bot.controlState.sneak})`);
    res = 'walked at the hole';
  }
  await sleep(3000);
  clearInterval(trace);
  const p = bot.entity.position;
  const dim = String(bot.game.dimension).replace('minecraft:', '');
  const through = dim !== from.replace('minecraft:', '');
  const up = !through && p.y >= F + 1 - 0.01;
  const ok = CASE === 'door' ? through && !lava && low >= hp0 : up && !lava && low >= hp0;
  log.info(
    `${ok ? 'PASS' : 'FAIL'} portal-hole ${CASE}: ${through ? 'through' : 'not through'} in ${((Date.now() - t0) / 1000).toFixed(1)} s, now in ${dim} at ${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}${lava ? ', was in lava' : ''}, lowest health ${low} of ${hp0}${stopped ? `; stopped: ${stopped}` : ''}; ${res}`,
  );
  nether(`fill ${box} air`);
  nether(`forceload remove ${X - 16} ${Z - 16} ${X + 16} ${Z + 16}`);
  cmd('difficulty easy');
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
