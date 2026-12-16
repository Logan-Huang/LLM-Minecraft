// Eyes of ender picked up again after a throw, against a real server (the stage-test world, seed
// 12345), no LLM: in the stronghold runs 6 of 8 eyes that dropped were not picked up again, the walk
// to them giving up ("Took to long to decide path to goal!", or out of time after hundreds of plans).
//
//   npm run test:eye-pickup -- [--water [--ice] | --deep [--dolphins N]] [--server-cmd server/cmd.txt]
//
// At y 150 over x/z 7300: a flat stone floor 41 by 41 with air round it and over it. The bot stands
// in its middle with 3 eyes and throws them one by one (throwEnderEye, a call of 30 s each), walking
// back to the middle between throws. An eye flies about 12 blocks and drops (or, one time in five,
// breaks), so each one that drops comes down on the floor. It passes when every eye that dropped was
// picked up again and at least two dropped. With `--water` the floor's south-east part, where the
// eyes come down, is a pool 18 by 18 and 4 deep (its surface level with the floor), so they come down
// on water and float, as one did on a lake in a stronghold run, and was left there ("Stopped walking:
// the route went down under water"); the bot is put back in the middle after each throw. That lake
// was frozen over: the bot walked out on the ice to a hole in it and sank there. With `--ice` too the
// pool's top is ice but for a hole 5 by 5 where the eyes come down. With `--deep` the whole floor is
// a sea 41 by 41 and 12 deep and the bot throws from its middle, afloat, as both late-chain bots
// threw their first eye from the sea they came in on: the eye drops 12 blocks off and sinks to the
// bottom before it floats up again, and both were left there ("The way there goes 11 blocks under
// water"). Each eye's depth is logged once a second while it lies there after the call. With
// `--dolphins N` too, N dolphins are put in the sea round each eye as soon as it has dropped: a dolphin
// takes an item in the water and tosses it out again a moment later, as one did with a late-chain
// bot's first eye while it waited over it (the throw said picked up; the bag had one eye fewer).
// Each time a mob takes an eye is counted.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import pathfinderPkg from 'mineflayer-pathfinder';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { throwEnderEye } from '../../src/skills/advanced.js';
import type { SkillContext } from '../../src/skills/types.js';

const { goals } = pathfinderPkg;
const { values } = parseArgs({
  options: {
    water: { type: 'boolean', default: false },
    ice: { type: 'boolean', default: false },
    deep: { type: 'boolean', default: false },
    dolphins: { type: 'string', default: '0' },
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
  },
});
const deep = values.deep === true;
const water = values.water === true || values.ice === true || deep;
const ice = values.ice === true;
const dolphins = deep ? Number(values.dolphins) : 0;
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = 7300, Y = 150, Z = 7300;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Eye${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  const x0 = X - 24, x1 = X + 24, z0 = Z - 24, z1 = Z + 24;
  cmd(`forceload add ${x0} ${z0} ${x1} ${z1}`);
  cmd(`fill ${x0} ${Y - 5} ${z0} ${x1} ${Y + 20} ${z1} air`);
  cmd(`fill ${X - 20} ${Y} ${Z - 20} ${X + 20} ${Y} ${Z + 20} stone`);
  if (deep) {
    cmd(`fill ${X - 21} ${Y - 13} ${Z - 21} ${X + 21} ${Y} ${Z + 21} stone`);
    cmd(`fill ${X - 20} ${Y - 12} ${Z - 20} ${X + 20} ${Y} ${Z + 20} water`);
  } else if (water) {
    cmd(`fill ${X + 2} ${Y - 4} ${Z + 2} ${X + 21} ${Y} ${Z + 21} stone`);
    cmd(`fill ${X + 3} ${Y - 3} ${Z + 3} ${X + 20} ${Y} ${Z + 20} water`);
    if (ice) {
      cmd(`fill ${X + 3} ${Y} ${Z + 3} ${X + 20} ${Y} ${Z + 20} ice`);
      cmd(`fill ${X + 7} ${Y} ${Z + 7} ${X + 11} ${Y} ${Z + 11} water`);
    }
  }
  cmd(`kill @e[type=item,x=${X},y=${Y},z=${Z},distance=..40]`);
  cmd(`gamemode survival ${name}`);
  cmd('time set noon');
  cmd('weather clear');
  await sleep(1500);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${X + 0.5} ${Y + 1} ${Z + 0.5} 0 0`);
  await Promise.race([moved, sleep(5000)]);
  await sleep(2000);
  cmd(`clear ${name}`);
  await sleep(300);
  cmd(`give ${name} ender_eye 3`);
  cmd(`give ${name} cooked_beef 8`);
  await sleep(1500);
  const eyes = () => bot.inventory.items().filter((i) => i.name === 'ender_eye').reduce((n, i) => n + i.count, 0);
  const results: string[] = [];
  let dropped = 0;
  let picked = 0;
  const t0 = Date.now();
  let taken = 0;
  let deaths = 0;
  bot.on('death', () => {
    deaths++;
    log.info('    the bot died');
  });
  bot.on('playerCollect', (collector, collected) => {
    if (collector && collector.id !== bot.entity.id && collected?.name === 'item') {
      taken++;
      log.info(`    a ${collector.name ?? 'mob'} took an item`);
    }
  });
  for (let k = 1; k <= 3 && eyes() > 0; k++) {
    const before = eyes();
    if (dolphins > 0) {
      cmd(`kill @e[type=dolphin,x=${X},y=${Y},z=${Z},distance=..40]`);
      // Round the eye once it has dropped (it flies about 4 s first).
      void (async () => {
        for (let i = 0; i < 100; i++) {
          await sleep(100);
          const e = Object.values(bot.entities).find(
            (x) => x.name === 'item' && Math.hypot(x.position.x - X, x.position.z - Z) < 22 && (x as typeof x & { getDroppedItem?: () => { name: string } | null }).getDroppedItem?.()?.name === 'ender_eye',
          );
          if (!e) continue;
          for (let j = 0; j < dolphins; j++) {
            const a = (2 * Math.PI * j) / dolphins;
            // As one born in the sea: one made by a summon command takes nothing (CanPickUpLoot 0b).
            cmd(`summon dolphin ${(e.position.x + 2 * Math.cos(a)).toFixed(1)} ${Math.min(Y - 1, e.position.y).toFixed(1)} ${(e.position.z + 2 * Math.sin(a)).toFixed(1)} {CanPickUpLoot:1b}`);
          }
          log.info(`    ${dolphins} dolphins put round the eye at ${e.position.x.toFixed(1)} ${e.position.y.toFixed(1)} ${e.position.z.toFixed(1)}`);
          return;
        }
      })();
    }
    const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + (deep ? 45_000 : 30_000), log: (m) => log.info(`  ${m}`) };
    try {
      const r = await throwEnderEye(ctx);
      await sleep(500);
      const back = eyes() === before;
      if (r.eyeDropped) dropped++;
      if (r.eyeDropped && back) picked++;
      results.push(`throw ${k}: ${String(r.direction)} ${String(r.flewBlocks)} blocks, ${r.eyeDropped ? (back ? 'dropped, picked up' : `dropped, not picked up (${String(r.pickedUp)})`) : 'broke'}`);
    } catch (err) {
      results.push(`throw ${k} threw: ${(err as Error).message}`);
    }
    log.info(`  ${results.at(-1)} | eyes ${eyes()}`);
    // Where an eye left lying is, for 30 s (how fast one that sank comes up again).
    // Afloat meanwhile (left alone in the sea the bot sinks to the bottom and drowns there).
    for (let s = 0; deep && s < 30; s++) {
      const e = Object.values(bot.entities).find((x) => x.name === 'item' && x.position.distanceTo(bot.entity.position) < 32);
      if (!e) break;
      if (s % 3 === 0) log.info(`    an item lies at ${e.position.x.toFixed(1)} ${e.position.y.toFixed(1)} ${e.position.z.toFixed(1)} (${(Y + 1 - e.position.y).toFixed(1)} under the surface's top), bot at ${bot.entity.position.y.toFixed(1)}`);
      // The pathfinder lets go of every key now and then: press jump again each fifth of a second.
      for (let i = 0; i < 5; i++) {
        bot.setControlState('jump', true);
        await sleep(200);
      }
    }
    bot.setControlState('jump', false);
    // The dolphins first: one killed with an eye in its mouth drops it.
    if (dolphins) {
      cmd(`kill @e[type=dolphin,x=${X},y=${Y},z=${Z},distance=..40]`);
      await sleep(500);
    }
    if (deep) cmd(`kill @e[type=item,x=${X},y=${Y},z=${Z},distance=..40]`);
    // Back to the middle for the next throw (out of the pool by hand: no way the pathfinder knows).
    if (water) {
      cmd(`tp ${name} ${X + 0.5} ${Y + 1} ${Z + 0.5} 0 0`);
      await sleep(1500);
    }
    bot.pathfinder.setGoal(new goals.GoalBlock(X, Y + 1, Z));
    for (let i = 0; i < 40 && Math.hypot(bot.entity.position.x - X - 0.5, bot.entity.position.z - Z - 0.5) > 1.5; i++) await sleep(250);
    bot.pathfinder.setGoal(null);
  }
  const ok = dropped >= 2 && picked === dropped && deaths === 0;
  log.info(`${ok ? 'PASS' : 'FAIL'} eyes picked up after a throw${ice ? ' (on water through a hole in ice)' : deep ? ` (from a deep sea${dolphins ? ` with ${dolphins} dolphins` : ''})` : water ? ' (on water)' : ''}: ${results.join(' / ')} | ${picked} of ${dropped} dropped picked up, ${eyes()} eyes left${dolphins ? `, ${taken} taken by a mob` : ''}${deaths ? `, ${deaths} deaths` : ''}, after ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  cmd(`clear ${name}`);
  if (dolphins) cmd(`kill @e[type=dolphin,x=${X},y=${Y},z=${Z},distance=..40]`);
  cmd(`kill @e[type=item,x=${X},y=${Y},z=${Z},distance=..40]`);
  cmd(`forceload remove ${x0} ${z0} ${x1} ${z1}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
