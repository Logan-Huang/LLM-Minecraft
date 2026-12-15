// Up a tower of its own beside a crystal's cage, against a real server, no LLM. A late-chain bot built
// a tower 18 blocks up beside a caged crystal, broke a window in the bars, and came back down one block
// (its dig-down loop took the dig's end, before the fall, as "on the ground" and ran out its rounds at
// once). The walk to a shooting spot dug down 3 more and found "no way" with the dragon circling close
// (the pathfinder took the dragon's 16-wide box as solid and digs under no entity), so it stood 14
// blocks up beside the pillar's obsidian; a fireball's cloud landed on it there, the reflex's walk out
// found no way either, and it took four hits of 4 in 4 s and died.
//
//   npx tsx test/integration/cage-tower.ts [--server-cmd server/cmd.txt] [--case cage|breath|gap|gap-breath|fireball]
//
// Builds, in the sky at x 8400, z 8000 (y 150), a stone floor, a 3x3 obsidian pillar 20 high with a crystal
// on bedrock at its top in an iron-bar cage (as on two of the End's pillars), and gives the bot a
// diamond pickaxe, cobblestone, a bow and arrows, and iron armour.
//
// In both cases a dragon with no AI hangs beside the tower, its box over the tower's top 8 blocks (as
// the dragon was in that run): in the cage case it comes by once the bot is up its tower (the server
// takes no block put in the dragon's box, so the tower could not be built up through it).
//
// --case cage (the default): openCage, then a walk to a spot on the floor 9 blocks out, as
// destroyCrystals does next. Passes when the bot stands on the floor, alive, within 60 s.
//
// --case breath: the bot on top of a tower of its own 13 high against the pillar's side (the
// obsidian a wall at its feet), the dragon fight's claim on the breath held, the reflexes on, and a
// cloud like a dragon fireball's (instant damage II, 3.5 blocks round) put at its feet. Passes when
// the bot is alive and out of the cloud after 15 s.
//
// The gap cases: the dragon breaks the blocks it flies through, and a tower of the bot's own can be
// left with blocks gone from its middle. A late-chain bot up its tower by a cage was refused the dig
// down by the dig guard ("a drop of 6 blocks below it"), opened the cage from up there next turn, and
// fought the dragon from the top until its breath landed there and killed it. The floor is end stone.
//
// --case gap: a tower of its own 17 high at openCage's column, with the 6 blocks under its top block
// gone, the bot on top; openCage, then the walk 9 blocks out as in the cage case, no dragon. Passes
// when the bot stands on the floor, alive, within 60 s.
//
// --case gap-breath: the breath case, with the 5 blocks under the tower's top block gone.
//
// --case fireball: the cage case with no dragon, an end stone floor, and a dragon fireball fired at
// the bot from 30 blocks west and 8 up as it first stands at the top of its tower (the dragon ends
// each strafe with one at the bot; its cloud lasts 30 s, growing from 3 blocks round to 7). The
// late-chain bot that killed the dragon was caught by one on its tower top by a cage: 17 health to 5.
// If openCage throws, offOwnTower, as destroyCrystals does. Passes when a cloud came down and the bot
// stands on the floor, alive, within 60 s, hit by the cloud once at most. Once is as few as digging
// down allows: the fireball lands 1.6 s after it is fired, the game puts its cloud at the feet of
// anyone within 4 blocks of where it lands, and a bot with a diamond pickaxe digs a block of its
// tower about every 0.6 s; the cloud, half a block high, first hurts 1 s after it lands, and the bot
// is out of it two blocks under it. The verdict gives the hits and the heights the feet passed.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import pathfinderPkg from 'mineflayer-pathfinder';
import { ControlLock } from '../../src/agent/control.js';
import { createAgentBot } from '../../src/bot/createBot.js';
import { breathAt } from '../../src/bot/breath.js';
import { claim } from '../../src/bot/claims.js';
import { loadConfig } from '../../src/config.js';
import type { DeathRecord } from '../../src/goals/progress.js';
import { log } from '../../src/log/logger.js';
import { Reflexes, type ReflexHost } from '../../src/reflex/index.js';
import * as end from '../../src/skills/end.js';
import { gotoGoal } from '../../src/skills/helpers.js';
import type { SkillContext } from '../../src/skills/types.js';

const { goals } = pathfinderPkg;
const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' }, case: { type: 'string', default: 'cage' } } });
const CASE = (['breath', 'gap', 'gap-breath', 'fireball'] as const).find((c) => c === values.case) ?? 'cage';
const END_FLOOR = CASE === 'gap' || CASE === 'gap-breath' || CASE === 'fireball';
const BREATH = CASE === 'breath' || CASE === 'gap-breath';
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = 8400, Y = 150, Z = 8000;
const TOP = Y + 21; // the bedrock the crystal sits on

class Host implements ReflexHost {
  readonly control = new ControlLock();
  acting = false;
  isActing() {
    return this.acting;
  }
  isPaused() {
    return false;
  }
  interruptAction(_reason: string) {}
  note(text: string) {
    log.info(`note → ${text}`);
  }
  turnNumber() {
    return 0;
  }
  recordDeath(_d: DeathRecord) {}
}

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Cage${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  const area = `x=${X},y=${Y},z=${Z},distance=..80`;
  cmd(`forceload add ${X - 32} ${Z - 32} ${X + 16} ${Z + 32}`);
  // Loaded before anything is put there (a crystal summoned into an unloaded chunk is not).
  await sleep(4000);
  cmd(`kill @e[type=minecraft:ender_dragon,${area}]`);
  cmd(`kill @e[type=minecraft:end_crystal,${area}]`);
  cmd(`kill @e[type=minecraft:area_effect_cloud,${area}]`);
  cmd(`kill @e[type=minecraft:item,${area}]`);
  cmd(`fill ${X - 16} ${Y + 1} ${Z - 12} ${X + 6} ${Y + 30} ${Z + 12} air`);
  cmd(`fill ${X - 16} ${Y} ${Z - 12} ${X + 6} ${Y} ${Z + 12} ${END_FLOOR ? 'end_stone' : 'stone'}`);
  cmd(`fill ${X - 1} ${Y + 1} ${Z - 1} ${X + 1} ${TOP - 1} ${Z + 1} obsidian`);
  cmd(`setblock ${X} ${TOP} ${Z} bedrock`);
  for (const [x1, z1, x2, z2] of [[-2, -2, 2, -2], [-2, 2, 2, 2], [-2, -2, -2, 2], [2, -2, 2, 2]]) {
    cmd(`fill ${X + x1!} ${TOP} ${Z + z1!} ${X + x2!} ${TOP + 2} ${Z + z2!} iron_bars`);
  }
  cmd(`fill ${X - 2} ${TOP + 3} ${Z - 2} ${X + 2} ${TOP + 3} ${Z + 2} iron_bars`);
  cmd(`summon end_crystal ${X + 0.5} ${TOP + 1} ${Z + 0.5} {ShowBottom:0b}`);
  // The breath case: a tower of its own against the pillar's west side, 13 high, the bot on top.
  if (BREATH) cmd(`fill ${X - 2} ${Y + 1} ${Z} ${X - 2} ${Y + 13} ${Z} cobblestone`);
  if (CASE === 'gap-breath') cmd(`fill ${X - 2} ${Y + 8} ${Z} ${X - 2} ${Y + 12} ${Z} air`);
  // The gap case: at openCage's column, 3 west of the crystal, 17 high, its blocks 11 to 16 gone.
  if (CASE === 'gap') {
    cmd(`fill ${X - 3} ${Y + 1} ${Z} ${X - 3} ${Y + 17} ${Z} cobblestone`);
    cmd(`fill ${X - 3} ${Y + 11} ${Z} ${X - 3} ${Y + 16} ${Z} air`);
  }
  await sleep(1500);
  const start = BREATH ? new Vec3(X - 1.5, Y + 14, Z + 0.5) : CASE === 'gap' ? new Vec3(X - 2.5, Y + 18, Z + 0.5) : new Vec3(X - 8.5, Y + 1, Z + 0.5);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${start.x} ${start.y} ${start.z} 90 0`);
  await Promise.race([moved, sleep(8000)]);
  await bot.waitForChunksToLoad();
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`effect clear ${name}`);
  for (const it of ['diamond_pickaxe', 'cobblestone 64', 'bow', 'arrow 64', 'cooked_beef 8']) cmd(`give ${name} ${it}`);
  for (const [slot, item] of [['head', 'iron_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) cmd(`item replace entity ${name} armor.${slot} with ${item}`);
  // Full health (a run before may have left it low).
  cmd(`effect give ${name} instant_health 1 4 true`);
  await sleep(2500);
  const quit = (code: number) => {
    cmd(`kill @e[type=minecraft:ender_dragon,${area}]`);
    cmd(`kill @e[type=minecraft:area_effect_cloud,${area}]`);
    cmd(`forceload remove ${X - 32} ${Z - 32} ${X + 16} ${Z + 32}`);
    bot.quit();
    setTimeout(() => process.exit(code), 500);
  };
  let died = false;
  bot.on('death', () => {
    died = true;
    log.info(`died at ${bot.entity.position.floored()}`);
  });
  // openCage builds on the side toward the island's middle (0, 0): west of the pillar here.
  const ang = Math.atan2(-Z, -X);
  if (!(Math.abs(Math.cos(ang)) >= Math.abs(Math.sin(ang)) && Math.cos(ang) < 0)) {
    log.info('NO VERDICT cage-tower: the tower would not go up west of the pillar');
    quit(2);
    return;
  }
  // The dragon close by, as in that run: no AI, its box (16 wide, 8 high) over the tower's column
  // (openCage's, or the breath case's own) from 8 blocks under the top to the top, its middle 10.6
  // blocks off, so its wings and head keep clear of the tower.
  const summonDragon = async (col: number, y: number) => {
    cmd(`summon ender_dragon ${col - 7} ${y} ${Z + 8} {NoAI:1b,Rotation:[45f,0f]}`);
    for (let i = 0; i < 30 && !Object.values(bot.entities).some((e) => e.name === 'ender_dragon'); i++) await sleep(100);
    const dragon = Object.values(bot.entities).find((e) => e.name === 'ender_dragon');
    if (dragon) log.info(`dragon at ${dragon.position.floored()} (box ${dragon.width} wide, ${dragon.height} high); bot at ${bot.entity.position.floored()}, health ${Math.round(bot.health)}`);
    return dragon;
  };
  const t0 = Date.now();
  if (CASE === 'cage' || CASE === 'gap' || CASE === 'fireball') {
    // Once the bot is up its tower (standing level with the crystal, where openCage's climb ends).
    let seen: boolean | undefined;
    let fired = 0;
    let cloud = false;
    const hurts: string[] = [];
    let last = bot.health;
    bot.on('health', () => {
      if (bot.health < last - 0.5) hurts.push(`${Math.round(last)}→${Math.round(bot.health)} at y ${Math.floor(bot.entity.position.y)}, ${Math.round((Date.now() - fired) / 100) / 10} s after the fireball`);
      last = bot.health;
    });
    // The way down after the fireball: each height the feet reach, with the time.
    const trail: string[] = [];
    let lastY = NaN;
    bot.on('move', () => {
      const y = Math.floor(bot.entity.position.y);
      if (!fired || y === lastY || trail.length >= 10) return;
      lastY = y;
      trail.push(`${y} at ${((Date.now() - fired) / 1000).toFixed(1)} s`);
    });
    bot.on('entitySpawn', (e) => {
      if (e.name === 'dragon_fireball') log.info(`fireball seen at ${e.position.floored()}; bot at ${bot.entity.position.floored()}`);
      if (e.name === 'area_effect_cloud' && !cloud) {
        cloud = true;
        log.info(`cloud at ${e.position.floored()}, ${Math.round((Date.now() - fired) / 100) / 10} s after the fireball; bot at ${bot.entity.position.floored()}`);
      }
    });
    const watch = setInterval(() => {
      if (CASE === 'gap' || seen !== undefined || bot.entity.position.y < TOP + 0.9 || !bot.entity.onGround) return;
      if (CASE === 'fireball') {
        seen = true;
        fired = Date.now();
        const me = bot.entity.position;
        const from = new Vec3(me.x - 30, me.y + 8, me.z);
        const d = me.offset(0, 0.9, 0).minus(from).normalize().scaled(0.1);
        cmd(`summon minecraft:dragon_fireball ${from.x.toFixed(2)} ${from.y.toFixed(2)} ${from.z.toFixed(2)} {Motion:[${d.x.toFixed(4)}d,${d.y.toFixed(4)}d,${d.z.toFixed(4)}d],acceleration_power:0.1d}`);
        log.info(`fireball fired from ${from.floored()} at the bot at ${me.floored()}`);
        return;
      }
      seen = false;
      void summonDragon(X - 3, Y + 14).then((d) => (seen = !!d));
    }, 100);
    const crystal = Object.values(bot.entities).find((e) => e.name === 'end_crystal' && e.position.distanceTo(new Vec3(X + 0.5, TOP + 1, Z + 0.5)) < 1.5);
    if (!crystal) {
      log.info('NO VERDICT cage-tower: no crystal in sight');
      quit(2);
      return;
    }
    const ctx: SkillContext = {
      bot,
      mcData,
      signal: new AbortController().signal,
      deadline: t0 + 60_000,
      log: (...m: unknown[]) => log.info(`  ${fired ? `(${((Date.now() - fired) / 1000).toFixed(1)} s) ` : ''}${m.map(String).join(' ')}`),
    };
    let note = '';
    try {
      try {
        note = await end.openCage(ctx, crystal);
      } catch (err) {
        // As destroyCrystals does (offOwnTower is not in the code before).
        if (CASE !== 'fireball' || !('offOwnTower' in end)) throw err;
        log.info(`openCage threw: ${(err as Error).message}`);
        note = await (end as unknown as { offOwnTower: (c: SkillContext) => Promise<string> }).offOwnTower(ctx);
      }
      log.info(`openCage: ${note}; at ${bot.entity.position.floored()}`);
      // As destroyCrystals does next: out from the window, to a spot to shoot from.
      await gotoGoal(ctx, new goals.GoalNearXZ(X - 12, Z, 2), Math.min(20_000, t0 + 60_000 - Date.now()));
    } catch (err) {
      log.info(`threw: ${(err as Error).message}`);
    }
    clearInterval(watch);
    if (seen === false) {
      log.info('NO VERDICT cage-tower: no dragon in sight');
      quit(2);
      return;
    }
    if (seen === undefined) log.info(`no ${CASE === 'fireball' ? 'fireball' : 'dragon'}: the bot never got up its tower`);
    if (CASE === 'fireball' && !cloud) {
      log.info('NO VERDICT cage-tower --case fireball: no cloud came down');
      quit(2);
      return;
    }
    const p = bot.entity.position;
    const down = p.y < Y + 1.5 && bot.entity.onGround;
    const ok = down && !died && (CASE !== 'fireball' || hurts.length <= 1);
    const hurt = CASE === 'fireball' ? `; hurt ${hurts.join(', ') || 'never'}; feet at y ${trail.join(', ')}` : '';
    log.info(`${ok ? 'PASS' : 'FAIL'} cage-tower${CASE === 'cage' ? '' : ` --case ${CASE}`}: ${down ? 'down on the floor' : `still ${Math.round(p.y - Y - 1)} blocks up`} at ${p.floored()}${died ? ', died' : ''}; health ${Math.round(bot.health)}${hurt}; ${Math.round((Date.now() - t0) / 1000)} s`);
    quit(ok ? 0 : 1);
    return;
  }
  // The breath case.
  if (!(await summonDragon(X - 2, Y + 8))) {
    log.info('NO VERDICT cage-tower: no dragon in sight');
    quit(2);
    return;
  }
  log.info(`bot at ${bot.entity.position.floored()} on ${bot.blockAt(bot.entity.position.offset(0, -0.5, 0).floored())?.name}, beside ${bot.blockAt(bot.entity.position.offset(1, 0, 0).floored())?.name}; health ${Math.round(bot.health)}`);
  const host = new Host();
  const reflexes = new Reflexes(bot, mcData, host);
  // The dragon fight (fightDragon) holds it: it steps out of the breath itself on the ground.
  const release = claim(bot, 'breath');
  cmd(
    `summon minecraft:area_effect_cloud ${start.x} ${start.y} ${start.z} {Radius:3.5f,Duration:600,ReapplicationDelay:20,potion_contents:{custom_effects:[{id:"minecraft:instant_damage",amplifier:1b,duration:1}]},custom_particle:{type:"minecraft:dragon_breath"}}`,
  );
  for (let i = 0; i < 30 && !breathAt(bot); i++) await sleep(100);
  if (!breathAt(bot)) {
    log.info('NO VERDICT cage-tower --case breath: no cloud seen round the bot');
    release();
    quit(2);
    return;
  }
  const hurts: string[] = [];
  let last = bot.health;
  bot.on('health', () => {
    if (bot.health < last - 0.5) hurts.push(`${Math.round(last)}→${Math.round(bot.health)} at y ${Math.floor(bot.entity.position.y)}`);
    last = bot.health;
  });
  reflexes.start();
  while (!died && Date.now() - t0 < 15_000) await sleep(250);
  await reflexes.waitForCalm(3000).catch(() => {});
  reflexes.stop();
  release();
  const out = !breathAt(bot, 0);
  const ok = out && !died;
  const ran = reflexes.history.map((h) => h.name);
  log.info(`${ok ? 'PASS' : 'FAIL'} cage-tower --case ${CASE}: ${out ? 'out of the cloud' : 'still in the cloud'}${died ? ', died' : ''} at ${bot.entity.position.floored()} (${Math.round(Y + 14 - bot.entity.position.y)} blocks down); health ${Math.round(bot.health)}; hurt ${hurts.join(', ') || 'never'}; reflexes: ${ran.join(', ') || 'none'}`);
  quit(ok ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
