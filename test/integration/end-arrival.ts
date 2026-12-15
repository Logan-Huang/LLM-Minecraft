// Off the End's arrival platform onto the island, against a real server, no LLM: destroyCrystals should
// first get the bot from the obsidian platform a player arrives on to the island's ground. Two
// late-chain bots on seed 12345 found no way off it (the island 5 blocks below its west edge; the walks
// drop 3 at most and bridge over no deeper drop), shot at crystals 69 blocks off from it turn after
// turn, and one was killed there by the dragon's breath.
//
//   npx tsx test/integration/end-arrival.ts [--server-cmd server/cmd.txt] [--case walk|breath]
//
// Remakes the platform as the game makes it (obsidian, five by five at 100, 48, 0, three blocks of air
// over it) on the world's own End, puts the bot on it facing west with a bow, arrows, a sword, a
// pickaxe, cobblestone, food and iron armour, and calls destroyCrystals with the reflexes on, again
// after a reflex stops it, for 54 s (a turn's time). The world's dragon is about, as in play. Passes
// when the bot stands on the island's ground (not the platform, not a block of its own over the
// void), alive, within that time (it is stopped once there). With --case breath a cloud like a dragon
// fireball's (instant damage, 3.5 blocks round) is put on the platform round the bot, and the reflexes
// alone run, for 20 s, with no call: it passes the same way. Gives no verdict (exit 2) where the island
// is not below the platform's west side within 8 blocks (another seed).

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
import { breathAt } from '../../src/bot/breath.js';
import { destroyCrystals } from '../../src/skills/end.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' }, case: { type: 'string', default: 'walk' } } });
const CASE = values.case === 'breath' ? 'breath' : 'walk';
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const end = (c: string) => cmd(`execute in minecraft:the_end run ${c}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class Host implements ReflexHost {
  readonly control = new ControlLock();
  acting = false;
  cur?: AbortController;
  isActing() {
    return this.acting;
  }
  isPaused() {
    return false;
  }
  interruptAction(reason: string) {
    this.cur?.abort(new Error(reason));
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
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Arr${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`effect give ${name} resistance 8 4 true`);
  end('fill 98 48 -2 102 48 2 minecraft:obsidian');
  end('fill 98 49 -2 102 51 2 minecraft:air');
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  end(`tp ${name} 100.5 49 0.5 90 0`);
  await Promise.race([moved, sleep(15_000)]);
  for (let i = 0; i < 30 && !String(bot.game.dimension).includes('end'); i++) await sleep(500);
  await bot.waitForChunksToLoad();
  await sleep(3000);
  // What an earlier run left: its bridge or pillar off the platform.
  end('fill 92 48 -3 97 52 3 minecraft:air replace minecraft:cobblestone');
  end('fill 98 49 -2 102 53 2 minecraft:air');
  // An earlier run's bot may have died on the platform: its breath clouds (30 s) are still about.
  cmd('kill @e[type=minecraft:area_effect_cloud]');
  cmd('kill @e[type=minecraft:dragon_fireball]');
  end(`tp ${name} 100.5 49 0.5 90 0`);
  await sleep(1500);
  cmd(`effect clear ${name}`);
  for (const it of ['bow', 'arrow 64', 'iron_sword', 'diamond_pickaxe', 'cobblestone 64', 'cooked_beef 16']) cmd(`give ${name} ${it}`);
  for (const [slot, item] of [['head', 'iron_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) cmd(`item replace entity ${name} armor.${slot} with ${item}`);
  await sleep(2500);
  const quit = (code: number) => {
    bot.quit();
    setTimeout(() => process.exit(code), 300);
  };
  // The island's top west of the platform, for the record (and no verdict without it close below).
  const top = (x: number, z: number) => {
    for (let y = 56; y >= 30; y--) if (bot.blockAt(new Vec3(x, y, z))?.name === 'end_stone') return y;
    return undefined;
  };
  const tops = [97, 96, 95, 94, 93, 92].map((x) => top(x, 0));
  log.info(`bot at ${bot.entity.position.floored()} on ${bot.blockAt(bot.entity.position.offset(0, -0.5, 0))?.name}; island top west of the platform (x 97 to 92, z 0): ${tops.map((t) => t ?? '-').join(' ')}`);
  if (tops[0] === undefined || tops[0] < 40) {
    log.info('NO VERDICT end-arrival: no island within 8 blocks under the platform\'s west side');
    quit(2);
    return;
  }
  const onPlatform = () => {
    const p = bot.entity.position;
    return Math.abs(p.x - 100.5) <= 3 && Math.abs(p.z - 0.5) <= 3 && p.y >= 48.9 && bot.blockAt(new Vec3(Math.floor(p.x), 48, Math.floor(p.z)))?.name === 'obsidian';
  };
  let landed = false;
  let died = false;
  // The reflex layer runs as in play: one that must act now stops the call (as it stops a turn's
  // code), and the call is made again once the reflexes are calm, within the 54 s.
  const host = new Host();
  const reflexes = new Reflexes(bot, mcData, host);
  // A dead bot is back in the overworld, and the call would walk on there.
  bot.on('death', () => {
    died = true;
    log.info(`died at ${bot.entity.position.floored()}`);
    host.cur?.abort(new Error('died'));
  });
  const watch = setInterval(() => {
    if (landed) return;
    const under = bot.blockAt(bot.entity.position.offset(0, -0.3, 0).floored());
    if (!onPlatform() && bot.entity.onGround && under?.name === 'end_stone') {
      landed = true;
      host.cur?.abort(new Error('on the island'));
    }
  }, 250);
  if (CASE === 'breath') {
    // A cloud like the one a dragon fireball leaves, on the platform round the bot.
    end(
      'summon minecraft:area_effect_cloud 100.5 49 0.5 {Radius:3.5f,Duration:600,ReapplicationDelay:20,potion_contents:{custom_effects:[{id:"minecraft:instant_damage",amplifier:0b,duration:1}]},custom_particle:{type:"minecraft:dragon_breath"}}',
    );
    for (let i = 0; i < 30 && !breathAt(bot); i++) await sleep(100);
    if (!breathAt(bot)) {
      log.info('NO VERDICT end-arrival: no cloud seen round the bot');
      quit(2);
      return;
    }
  }
  reflexes.start();
  const t0 = Date.now();
  // The breath case: the reflexes alone, no call, for 20 s.
  while (CASE === 'breath' && !landed && !died && Date.now() - t0 < 20_000) await sleep(250);
  let calls = 0;
  while (CASE === 'walk' && !landed && !died && Date.now() - t0 < 50_000) {
    const release = await host.control.acquire('action');
    if (landed || died) {
      release();
      break;
    }
    const ac = new AbortController();
    host.cur = ac;
    host.acting = true;
    calls++;
    const ctx: SkillContext = {
      bot,
      mcData,
      signal: ac.signal,
      deadline: t0 + 54_000,
      log: (...m: unknown[]) => log.info(`  ${m.map(String).join(' ')}`),
    };
    const r = await destroyCrystals(ctx).catch((e: Error) => `threw: ${e.message}`);
    host.acting = false;
    host.cur = undefined;
    bot.pathfinder?.stop();
    bot.clearControlStates();
    release();
    log.info(`call ${calls}: ${r.slice(0, 240)}; at ${bot.entity.position.floored()}, health ${Math.round(bot.health)}`);
    await sleep(500);
  }
  clearInterval(watch);
  await reflexes.waitForCalm(5000).catch(() => {});
  reflexes.stop();
  const ran = reflexes.history.map((h) => h.name);
  const ok = landed && !died;
  log.info(`${ok ? 'PASS' : 'FAIL'} end-arrival${CASE === 'breath' ? ' --case breath' : ''}: ${landed ? 'onto the island' : 'never onto the island'}${died ? ', died' : ''}; ${calls} call(s); reflexes: ${ran.join(', ') || 'none'}; at ${bot.entity.position.floored()}, health ${Math.round(bot.health)}`);
  quit(ok ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
