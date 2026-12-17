// Scenario tests for the reflex layer against a real server, no LLM.
//
//   npm run test:reflexes -- [--only zombie,lava] [--server-cmd server/cmd.txt] [--keep-rules]
//
// Builds an arena in the sky (a thick dirt-on-stone platform with a lava pit and a deep pool,
// at x/z 5000, y 200) with console commands written to the server's console pipe, connects one
// bot, and runs each scenario: set the scene with commands (summon, effect, damage, tp, give),
// then check what the reflexes did through the bot's own view of the world and the notes they
// left for the LLM. A fake "LLM action" holds the control lock where a scenario needs to check
// that a reflex interrupts running code.
//
// While it runs it turns off mob spawning and the day/night cycle, and turns them back on at the
// end (unless --keep-rules).

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { ControlLock } from '../../src/agent/control.js';
import { createAgentBot } from '../../src/bot/createBot.js';
import { dangerAt, zonesToAvoid } from '../../src/bot/danger.js';
import { countItem } from '../../src/bot/inventory.js';
import { freeSlots } from '../../src/bot/housekeeping.js';
import { loadConfig } from '../../src/config.js';
import type { DeathRecord } from '../../src/goals/progress.js';
import { log } from '../../src/log/logger.js';
import { fireAround, hotFloor } from '../../src/reflex/behaviours.js';
import { Reflexes, type ReflexHost } from '../../src/reflex/index.js';
import { aimedAt, drawingAt, isOnFire, SHOTS } from '../../src/reflex/senses.js';
import { headUnderWater, isWaterBlock, readAir } from '../../src/bot/water.js';
import { breathAt } from '../../src/bot/breath.js';
import { claim } from '../../src/bot/claims.js';
import { clearOfHead, dragonPhase, inPerchReach } from '../../src/bot/dragon.js';
import { fightDragon } from '../../src/skills/end.js';
import { angry, safeInNook, travelTo } from '../../src/skills/endgame.js';
import { explore } from '../../src/skills/base.js';
import { gotoGoal } from '../../src/skills/helpers.js';
import { leaveCrowdUnderCover, slipAway } from '../../src/skills/nether.js';
import { getString } from '../../src/skills/ranged.js';
import type { SkillContext } from '../../src/skills/types.js';
import pathfinderPkg from 'mineflayer-pathfinder';

const { values } = parseArgs({
  options: {
    only: { type: 'string' },
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    'keep-rules': { type: 'boolean', default: false },
  },
});
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Arena: platform top surface at y = P (bot stands at P + 1).
const CX = 5000;
const CZ = 5000;
const P = 200;
const LAVA = new Vec3(CX + 15, P, CZ); // 3x3, 2 deep
const POOL = new Vec3(CX - 15, P, CZ); // 7x7, 7 deep

class FakeHost implements ReflexHost {
  readonly control = new ControlLock();
  acting = false;
  paused = false;
  notes: string[] = [];
  interrupts: string[] = [];
  deaths: DeathRecord[] = [];
  private onInterrupt?: (reason: string) => void;
  isActing() {
    return this.acting;
  }
  isPaused() {
    return this.paused;
  }
  interruptAction(reason: string) {
    if (!this.acting) return;
    this.interrupts.push(reason);
    this.onInterrupt?.(reason);
  }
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
  /** Pretend the LLM's code is running until a reflex interrupts it (or stop() is called). */
  async startAction(): Promise<{ interrupted: Promise<string>; stop: () => void }> {
    const release = await this.control.acquire('action');
    this.acting = true;
    let done!: (r: string) => void;
    const interrupted = new Promise<string>((r) => (done = r));
    const finish = (reason: string) => {
      if (!this.acting) return;
      this.acting = false;
      this.onInterrupt = undefined;
      release();
      done(reason);
    };
    this.onInterrupt = finish;
    return { interrupted, stop: () => finish('stopped by test') };
  }
  reset() {
    this.notes = [];
    this.interrupts = [];
    this.deaths = [];
    this.paused = false;
  }
}

async function waitFor(cond: () => boolean, ms: number, step = 100): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return true;
    await sleep(step);
  }
  return cond();
}

function buildArena(): void {
  cmd(`forceload add ${CX - 32} ${CZ - 32} ${CX + 32} ${CZ + 32}`);
  cmd(`fill ${CX - 30} ${P - 8} ${CZ - 30} ${CX + 30} ${P - 4} ${CZ + 30} stone`);
  cmd(`fill ${CX - 30} ${P - 3} ${CZ - 30} ${CX + 30} ${P} ${CZ + 30} dirt`);
  for (let y = P + 1; y <= P + 40; y += 8) cmd(`fill ${CX - 30} ${y} ${CZ - 30} ${CX + 30} ${Math.min(y + 7, P + 40)} ${CZ + 30} air`);
  cmd(`fill ${LAVA.x - 1} ${P - 1} ${LAVA.z - 1} ${LAVA.x + 1} ${P} ${LAVA.z + 1} lava`);
  cmd(`fill ${POOL.x - 3} ${P - 6} ${POOL.z - 3} ${POOL.x + 3} ${P} ${POOL.z + 3} water`);
}

const { goals } = pathfinderPkg;

interface Ctx {
  bot: Bot;
  mcData: SkillContext['mcData'];
  host: FakeHost;
  reflexes: Reflexes;
  name: string;
}

/**
 * Two angry endermen beside a bot at 16 health in iron with a sword and a water bucket, for 45 s;
 * with `food`, cooked beef too, so it eats while it waits in the water; with `slope`, the ground
 * steps down a block two blocks from the bot.
 */
async function endermenWater(c: Ctx, food = false, slope = false, lift = false): Promise<Check> {
  // The floor gone from two blocks out on one side: the ground a block lower there.
  if (slope) cmd(`fill ${CX - 10} ${P} ${CZ + 2} ${CX + 10} ${P} ${CZ + 12} air`);
  for (const item of ['iron_sword', 'water_bucket', ...(food ? ['cooked_beef 4'] : [])]) cmd(`give ${c.name} ${item}`);
  for (const [slot, item] of [['head', 'iron_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
    cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
  }
  // Saturation spent, or health comes back a point every half second.
  cmd(`effect give ${c.name} hunger 10 255 true`);
  await waitFor(() => c.bot.food <= 17, 10_000);
  cmd(`effect clear ${c.name} hunger`);
  cmd(`damage ${c.name} 4 minecraft:generic`);
  await waitFor(() => c.bot.health <= 16 && countItem(c.bot, 'water_bucket') === 1 && (!food || countItem(c.bot, 'cooked_beef') === 4), 3000);
  const h0 = c.bot.health;
  let died = false;
  const onDeath = () => {
    died = true;
  };
  c.bot.on('death', onDeath);
  cmd(`summon enderman ${CX + 0.5 + 1.6} ${P + 1} ${CZ + 0.5} {Tags:["ew1"]}`);
  cmd(slope ? `summon enderman ${CX + 0.5 - 1.6} ${P + 1} ${CZ + 0.5} {Tags:["ew2"]}` : `summon enderman ${CX + 0.5} ${P + 1} ${CZ + 0.5 + 1.6} {Tags:["ew2"]}`);
  await waitFor(() => Object.values(c.bot.entities).filter((e) => e.name === 'enderman').length >= 2, 5000);
  // One target a command: with two in the selector the damage command does nothing. By tag, as
  // the two stand as far from any point a selector sorts by.
  for (const tag of ['ew1', 'ew2']) cmd(`damage @e[type=enderman,tag=${tag},limit=1] 1 minecraft:player_attack by ${c.name}`);
  const angered = await waitFor(() => Object.values(c.bot.entities).filter((e) => e.name === 'enderman' && angry(c.bot, e)).length >= 2, 5000);
  let low = h0;
  const until = Date.now() + 45_000;
  let lifted = false;
  let liftFrom = 0;
  let liftTop = 0;
  while (Date.now() < until && !died) {
    low = Math.min(low, c.bot.health);
    // As an enderman's hit lifts it the moment the water is down (a dragon bench bot, lifted 1.2 blocks
    // so, took it for being carried out): put 3 blocks up over its water once it stands in it, to fall
    // back in. Not levitation: that does nothing in water.
    const feet = c.bot.entity.position.floored();
    if (lift && !lifted && c.reflexes.busyWith === 'enderman-water' && c.bot.blockAt(feet)?.name === 'water') {
      cmd(`execute as ${c.name} at @s run tp @s ~ ~3 ~`);
      lifted = true;
      liftFrom = liftTop = feet.y;
    }
    if (lifted) liftTop = Math.max(liftTop, c.bot.entity.position.y);
    await sleep(lifted ? 50 : 250);
  }
  const alive = !died && c.bot.health > 0;
  // By tag: one may have wandered past any distance from the arena centre.
  for (const tag of ['ew1', 'ew2']) cmd(`kill @e[type=enderman,tag=${tag}]`);
  await waitFor(() => died || !c.reflexes.busy, 15_000);
  c.bot.removeListener('death', onDeath);
  const bucket = countItem(c.bot, 'water_bucket') === 1;
  const ate = 4 - countItem(c.bot, 'cooked_beef');
  const notes = c.reflexes.history.map((h) => `${h.name}: ${h.note ?? h.error}`);
  // Two hits at most (an enderman's hit takes about 2.2 through iron armour on Easy).
  const carried = notes.some((n) => n.startsWith('enderman-water:') && n.includes('carried out'));
  return {
    ok: angered && alive && bucket && low >= h0 - 4.5 && (!food || ate > 0) && (!lift || (lifted && !carried)),
    detail: `${notes.join(' / ')} | ${angered ? 'both endermen angry' : 'the endermen were not both angry'} | health ${h0}→${died ? 'dead' : c.bot.health} (lowest ${low.toFixed(1)}) | water bucket ${bucket ? 'carried' : 'not carried'}${food ? ` | ate ${ate}` : ''}${lift ? ` | ${lifted ? `lifted ${(liftTop - liftFrom).toFixed(1)} over its water` : 'never stood in its water'}${carried ? '; took the lift for being carried out' : ''}` : ''} | at ${c.bot.entity.position.floored()}`,
  };
}

/**
 * In the End: a dragon sitting on a fountain (a bedrock pillar at x 0, z 0 up to 67 in level end
 * stone, feet at 65, as on the island), the bot 6 blocks from its middle at full health in iron with
 * a sword and a water bucket.
 *
 * Water (`live` false): the dragon summoned with no AI, so its head hurts nothing, two angry
 * endermen beside the bot, and the dragon-head reflex held off as the dragon fight holds it off, for
 * 30 s: where the bot pours its water, and how long it stands in it within reach of the head. Passes
 * when it pours, never stands in its water in that reach, and lives.
 *
 * Head (`live` true): a live dragon, nothing else, for 10 s: how long the bot stays in reach of its
 * head, and what that costs. Passes when it lives, loses 6.5 health at most (two hits through iron),
 * and is out of reach at the end.
 */
async function perchWater(c: Ctx, live = false): Promise<Check> {
  const end = (s: string) => cmd(`execute in minecraft:the_end run ${s}`);
  end('forceload add -24 -24 24 24');
  end('kill @e[type=!player,x=0,y=64,z=0,distance=..80]');
  end('fill -20 50 -20 20 63 20 end_stone');
  end('fill -20 64 -20 20 64 20 end_stone');
  end('fill -20 65 -20 20 80 20 air');
  end('fill 0 65 0 0 67 0 bedrock');
  for (const item of ['iron_sword', 'water_bucket']) cmd(`give ${c.name} ${item}`);
  for (const [slot, item] of [['head', 'iron_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
    cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
  }
  await waitFor(() => countItem(c.bot, 'water_bucket') === 1, 3000);
  const inEnd = () => String(c.bot.game?.dimension ?? '').includes('the_end');
  const moved = once(c.bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  end(`tp ${c.name} 6.5 65 0.5`);
  await Promise.race([moved, sleep(8000)]);
  const there = await waitFor(() => inEnd() && c.bot.blockAt(new Vec3(0, 67, 0))?.name === 'bedrock' && c.bot.entity.onGround, 15_000);
  await sleep(1000);
  let died = false;
  const onDeath = () => {
    died = true;
  };
  c.bot.on('death', onDeath);
  const release = live ? () => {} : claim(c.bot, 'dragon-head');
  const dragon = () => Object.values(c.bot.entities).find((e) => e.name === 'ender_dragon');
  end(`summon ender_dragon 0.5 68 0.5 {DragonPhase:6,${live ? '' : 'NoAI:1b,'}Tags:["pw0"]}`);
  const sitting = await waitFor(() => Boolean(dragon()), 5000);
  let angered = true;
  if (!live) {
    end('summon enderman 8.1 65 0.5 {Tags:["pw1"]}');
    end('summon enderman 6.5 65 2.1 {Tags:["pw2"]}');
    await waitFor(() => Object.values(c.bot.entities).filter((e) => e.name === 'enderman').length >= 2, 5000);
    for (const tag of ['pw1', 'pw2']) cmd(`damage @e[type=enderman,tag=${tag},limit=1] 1 minecraft:player_attack by ${c.name}`);
    angered = await waitFor(() => Object.values(c.bot.entities).filter((e) => e.name === 'enderman' && angry(c.bot, e)).length >= 2, 5000);
  }
  const h0 = c.bot.health;
  let low = h0;
  let poured: Vec3 | undefined;
  let inReach = 0;
  let inBreath = 0;
  const until = Date.now() + (live ? 10_000 : 30_000);
  while (Date.now() < until && !died) {
    low = Math.min(low, c.bot.health);
    const me = c.bot.entity.position;
    if (live) {
      const d = dragon();
      if (d && inPerchReach(me, 67) && !clearOfHead(me, d.position, 0.05)) inReach += 100;
      if (breathAt(c.bot, 0)) inBreath += 100;
    } else if (c.reflexes.busyWith === 'enderman-water' && c.bot.blockAt(me.floored())?.name === 'water') {
      poured ??= me.floored();
      if (inPerchReach(me, 67)) inReach += 100;
    }
    await sleep(100);
  }
  const last = c.bot.entity.position.clone();
  const out = !inPerchReach(last, 67);
  release();
  const d = dragon();
  const dragonAt = d ? `${d.position.floored()}` : 'gone';
  end('kill @e[type=ender_dragon]');
  for (const tag of ['pw1', 'pw2']) cmd(`kill @e[type=enderman,tag=${tag}]`);
  end('kill @e[type=area_effect_cloud]');
  await waitFor(() => died || !c.reflexes.busy, 15_000);
  c.bot.removeListener('death', onDeath);
  if (!died) await tp(c, CX + 0.5, P + 1, CZ + 0.5);
  end('forceload remove -24 -24 24 24');
  const notes = c.reflexes.history.map((h) => `${h.name}: ${h.note ?? h.error}`);
  const off = (p: Vec3, mid = 0.5) => Math.hypot(p.x + mid - 0.5, p.z + mid - 0.5).toFixed(1);
  const head = `${there ? '' : 'NOT IN THE END (set-up failed) | '}${notes.join(' / ')} | `;
  const health = `health ${h0}→${died ? 'dead' : c.bot.health} (lowest ${low.toFixed(1)})`;
  if (live) {
    return {
      ok: there && sitting && !died && low >= h0 - 6.5 && out,
      detail: `${head}dragon ${sitting ? `on the fountain, at ${dragonAt} at the end` : 'not seen'}; ${(inReach / 1000).toFixed(1)} s in reach of its head, ${(inBreath / 1000).toFixed(1)} s in its breath; ${out ? 'out of reach' : 'still in reach'} at the end, ${off(last, 0)} from the middle | ${health}`,
    };
  }
  return {
    ok: there && sitting && angered && !died && poured !== undefined && inReach === 0,
    detail: `${head}${angered ? 'both endermen angry' : 'the endermen were not both angry'}; dragon ${sitting ? `on the fountain, at ${dragonAt} at the end` : 'not seen'} | ${poured ? `poured at ${poured}, ${off(poured)} from the fountain's middle` : 'never stood in its water'}; ${(inReach / 1000).toFixed(1)} s in it within the head's reach | ${health}`,
  };
}

/**
 * The dragon fight's walk in to a dragon sitting on the fountain. Level end stone round the End's
 * middle, its top at y 64, with the exit portal as the game builds it (a bedrock rim at y 64 out to 3.5
 * blocks from the middle, the pit inside it within 2.5 a block down, on bedrock) and the bedrock pillar
 * at x 0, z 0 up to y 67 as the fountain; the bot 16 blocks out at full health in full
 * iron with an iron sword (no bow, no water: nothing else to do), a live dragon sitting on the pillar
 * and scanning (its middle at y 68, or with `y` lower), so it turns to face the bot. With `widePit`
 * the pit is a square 7 wide, out to the rim's edge, wider than the game makes it, so the walk in to
 * a spot in it goes nearer the head. fightDragon runs
 * 30 s. It passes when the bot lives, gets under the dragon's middle (out of its head's reach
 * whichever way it turns) and loses no health before it is first there (a hit of the head's is 3.1
 * through iron).
 */
async function perchApproach(c: Ctx, y = 68, widePit = false): Promise<Check> {
  const end = (s: string) => cmd(`execute in minecraft:the_end run ${s}`);
  end('forceload add -24 -24 24 24');
  end('kill @e[type=!player,x=0,y=64,z=0,distance=..80]');
  end('fill -20 50 -20 20 63 20 end_stone');
  end('fill -20 64 -20 20 64 20 end_stone');
  end('fill -20 65 -20 20 80 20 air');
  if (widePit) {
    end('fill -3 63 -3 3 63 3 bedrock');
    end('fill -3 64 -3 3 64 3 air');
  } else {
    end('fill -3 63 -3 3 64 3 bedrock');
    end('fill -2 64 -1 2 64 1 air');
    end('fill -1 64 -2 1 64 2 air');
  }
  end('fill 0 64 0 0 67 0 bedrock');
  cmd(`give ${c.name} iron_sword`);
  for (const [slot, item] of [['head', 'iron_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
    cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
  }
  await waitFor(() => countItem(c.bot, 'iron_sword') === 1, 3000);
  const inEnd = () => String(c.bot.game?.dimension ?? '').includes('the_end');
  const moved = once(c.bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  end(`tp ${c.name} 0.5 65 -15.5`);
  await Promise.race([moved, sleep(8000)]);
  const there = await waitFor(() => inEnd() && c.bot.blockAt(new Vec3(0, 67, 0))?.name === 'bedrock' && c.bot.entity.onGround, 15_000);
  await sleep(1000);
  let died = false;
  const onDeath = () => {
    died = true;
  };
  c.bot.on('death', onDeath);
  const dragon = () => Object.values(c.bot.entities).find((e) => e.name === 'ender_dragon');
  end(`summon ender_dragon 0.5 ${y} 0.5 {DragonPhase:6,Tags:["pa0"]}`);
  const sitting = await waitFor(() => Boolean(dragon()), 5000);
  const h0 = c.bot.health;
  let low = h0;
  let underAt: number | undefined;
  let lostBefore = 0;
  const phases: number[] = [];
  const t0 = Date.now();
  const action = await c.host.startAction();
  const ac = new AbortController();
  void action.interrupted.then(() => ac.abort());
  let note = '';
  let watching = true;
  const watch = (async () => {
    while (watching) {
      low = Math.min(low, c.bot.health);
      const d = dragon();
      const ph = d ? dragonPhase(d) : undefined;
      if (ph !== undefined && phases.at(-1) !== ph) phases.push(ph);
      if (d && underAt === undefined && ph !== undefined && [5, 6, 7].includes(ph) && clearOfHead(c.bot.entity.position, d.position, 0.05)) {
        underAt = Date.now() - t0;
        lostBefore = h0 - low;
      }
      await sleep(100);
    }
  })();
  try {
    const ctx: SkillContext = { bot: c.bot, mcData: c.mcData, signal: ac.signal, deadline: Date.now() + 30_000, log: (m) => log.info(`  ${m}`) };
    note = await fightDragon(ctx);
  } catch (e) {
    note = `error "${(e as Error).message}"`;
  } finally {
    action.stop();
  }
  watching = false;
  await watch;
  if (underAt === undefined) lostBefore = h0 - low;
  const reason = c.host.interrupts.at(-1) ?? '';
  end('kill @e[type=ender_dragon]');
  end('kill @e[type=area_effect_cloud]');
  await waitFor(() => died || !c.reflexes.busy, 15_000);
  c.bot.removeListener('death', onDeath);
  if (!died) await tp(c, CX + 0.5, P + 1, CZ + 0.5);
  end('forceload remove -24 -24 24 24');
  const notes = c.reflexes.history.map((h) => `${h.name}: ${(h.note ?? h.error ?? '').slice(0, 90)}`);
  return {
    ok: there && sitting && !died && underAt !== undefined && lostBefore < 1,
    detail: `${there ? '' : 'NOT IN THE END (set-up failed) | '}${notes.join(' / ')} | phases ${phases.join(',')} | ${underAt === undefined ? 'never under its middle' : `under its middle after ${(underAt / 1000).toFixed(1)} s`}, ${lostBefore.toFixed(1)} health lost before | fightDragon: "${note.slice(0, 200)}"; interrupt "${reason}" | health ${h0}→${died ? 'dead' : c.bot.health.toFixed(1)} (lowest ${low.toFixed(1)})`,
  };
}

/**
 * An angry enderman fighting a bot at full health in iron with a sword, sent 12 blocks off once the
 * fight is on (as one teleports): how far the bot goes from where it stood while the enderman is
 * more than 6 blocks off, and whether it kills it once it comes back.
 */
async function endermanAway(c: Ctx): Promise<Check> {
  cmd(`give ${c.name} iron_sword`);
  for (const [slot, item] of [['head', 'iron_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
    cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
  }
  await waitFor(() => countItem(c.bot, 'iron_sword') === 1, 3000);
  let died = false;
  const onDeath = () => {
    died = true;
  };
  c.bot.on('death', onDeath);
  const ender = () => Object.values(c.bot.entities).find((e) => e.name === 'enderman' && e.position);
  cmd(`summon enderman ${CX + 0.5 + 1.6} ${P + 1} ${CZ + 0.5} {Tags:["ea1"]}`);
  const seen = await waitFor(() => Boolean(ender()), 5000);
  cmd(`damage @e[type=enderman,tag=ea1,limit=1] 1 minecraft:player_attack by ${c.name}`);
  const fighting = await waitFor(() => died || c.reflexes.busyWith === 'fight', 10_000);
  const from = c.bot.entity.position.clone();
  cmd(`tp @e[type=enderman,tag=ea1] ${CX + 0.5 + 12} ${P + 1} ${CZ + 0.5}`);
  const off = await waitFor(() => (ender()?.position.distanceTo(c.bot.entity.position) ?? 0) > 6, 3000);
  // While it is away: how far the bot goes from where it stood (looked at for 6 s at most).
  let went = 0;
  const until = Date.now() + 6000;
  while (Date.now() < until && !died) {
    const e = ender();
    if (!e || e.position.distanceTo(c.bot.entity.position) <= 6) break;
    went = Math.max(went, Math.hypot(c.bot.entity.position.x - from.x, c.bot.entity.position.z - from.z));
    await sleep(100);
  }
  const killed = await waitFor(() => died || !ender(), 40_000);
  cmd(`kill @e[type=enderman,tag=ea1]`);
  await waitFor(() => died || !c.reflexes.busy, 10_000);
  c.bot.removeListener('death', onDeath);
  const notes = c.reflexes.history.map((h) => `${h.name}: ${h.note ?? h.error}`);
  return {
    ok: seen && fighting && off && !died && went < 2 && killed,
    detail: `${notes.join(' / ')} | ${fighting ? 'fight on' : 'no fight'}; ${off ? 'enderman sent off' : 'enderman not seen off'}; the bot went ${went.toFixed(1)} blocks while it was away | health ${died ? 'dead' : c.bot.health} | ${killed ? 'enderman killed' : 'enderman still alive'}`,
  };
}

/**
 * A bot at 8 health in a cloud like the dragon's breath (an area effect cloud 3 blocks round, here
 * of weakness, not harm), an angry enderman 12 blocks off: out of the cloud first, and no digging
 * in while still in it (the nook reflex outranks the breath reflex). Passes when the bot is out of
 * the cloud within 5 s and never dug in while in it.
 */
async function endermanInBreath(c: Ctx): Promise<Check> {
  for (const item of ['iron_sword', 'iron_shovel', 'netherrack 16']) cmd(`give ${c.name} ${item}`);
  cmd(`item replace entity ${c.name} armor.chest with iron_chestplate`);
  cmd(`effect give ${c.name} hunger 10 255 true`);
  await waitFor(() => c.bot.food <= 17, 10_000);
  cmd(`effect clear ${c.name} hunger`);
  cmd(`damage ${c.name} 12 minecraft:generic`);
  await waitFor(() => c.bot.health <= 8 && countItem(c.bot, 'iron_shovel') === 1, 3000);
  let died = false;
  const onDeath = () => {
    died = true;
  };
  c.bot.on('death', onDeath);
  const ender = () => Object.values(c.bot.entities).find((e) => e.name === 'enderman' && e.position);
  cmd(`summon enderman ${CX + 0.5 + 12} ${P + 1} ${CZ + 0.5} {Tags:["eb1"]}`);
  const seen = await waitFor(() => Boolean(ender()), 5000);
  cmd(`damage @e[type=enderman,tag=eb1,limit=1] 1 minecraft:player_attack by ${c.name}`);
  const angered = await waitFor(() => Boolean(ender() && angry(c.bot, ender()!)), 5000);
  const at = c.bot.entity.position.floored();
  cmd(`summon area_effect_cloud ${at.x + 0.5} ${at.y} ${at.z + 0.5} {Radius:3.0f,Duration:600,WaitTime:0,Tags:["eb2"],potion_contents:{custom_effects:[{id:"minecraft:weakness",duration:20}]}}`);
  const clouded = await waitFor(() => Boolean(breathAt(c.bot, 0.6)), 3000);
  const t0 = Date.now();
  let out: number | undefined;
  let dugIn = false;
  while (Date.now() - t0 < 8000 && !died) {
    const inIt = Boolean(breathAt(c.bot, 0.6));
    if (inIt && c.reflexes.busyWith === 'enderman-nook') dugIn = true;
    if (!inIt) out ??= Date.now() - t0;
    if (out !== undefined && Date.now() - t0 > out + 1000) break;
    await sleep(100);
  }
  cmd(`kill @e[type=area_effect_cloud,tag=eb2]`);
  cmd(`kill @e[type=enderman,tag=eb1]`);
  await waitFor(() => died || !c.reflexes.busy, 30_000);
  c.bot.removeListener('death', onDeath);
  const notes = c.reflexes.history.map((h) => `${h.name}: ${h.note ?? h.error}`);
  return {
    ok: seen && angered && clouded && !died && out !== undefined && out <= 5000 && !dugIn,
    detail: `${notes.join(' / ')} | ${angered ? 'enderman angry' : 'enderman not angry'}; ${clouded ? 'in the cloud' : 'the cloud not seen'}; ${out !== undefined ? `out of it after ${(out / 1000).toFixed(1)} s` : 'still in it after 8 s'}${dugIn ? '; dug in while in it' : ''} | health ${died ? 'dead' : c.bot.health}`,
  };
}

/** An angry enderman pressed against a bot at 6 health; held at the bot for `pinMs` if given. */
async function endermanPressed(c: Ctx, pinMs: number): Promise<{ ok: boolean; detail: string }> {
  for (const item of ['iron_sword', 'iron_pickaxe', 'iron_shovel', 'netherrack 16']) cmd(`give ${c.name} ${item}`);
  for (const [slot, item] of [['head', 'iron_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
    cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
  }
  // Saturation spent (as in endermanOn), or health comes back a point every half second.
  cmd(`effect give ${c.name} hunger 10 255 true`);
  await waitFor(() => c.bot.food <= 17, 10_000);
  cmd(`effect clear ${c.name} hunger`);
  cmd(`damage ${c.name} 14 minecraft:generic`);
  await waitFor(() => c.bot.health <= 6 && countItem(c.bot, 'netherrack') === 16, 3000);
  const h0 = c.bot.health;
  let died = false;
  const onDeath = () => {
    died = true;
  };
  c.bot.on('death', onDeath);
  const here = `x=${CX},y=${P},z=${CZ},distance=..16`;
  const beside = `${CX + 0.5 + 0.75} ${P + 1} ${CZ + 0.5}`;
  cmd(`summon enderman ${beside}`);
  await waitFor(() => Object.values(c.bot.entities).some((e) => e.name === 'enderman'), 5000);
  cmd(`damage @e[type=enderman,${here},limit=1] 1 minecraft:player_attack by ${c.name}`);
  // Back against the bot after the knock-back of that hit.
  await sleep(300);
  cmd(`tp @e[type=enderman,${here}] ${beside}`);
  // Pinned: its body over a fifth of the bot's cell (x from CX + 0.8), put back every 100 ms.
  const pinned = `${CX + 1.1} ${P + 1} ${CZ + 0.5}`;
  for (const until = Date.now() + pinMs; Date.now() < until && !died; ) {
    cmd(`tp @e[type=enderman,${here}] ${pinned}`);
    await sleep(100);
  }
  const hid = await waitFor(() => died || Boolean(c.reflexes.sheltered), 15_000);
  const kind = c.reflexes.sheltered?.type ?? 'none';
  const at = c.bot.entity.position.floored();
  await trace(c, 8000);
  // Its own death only: one in the scenario before can be recorded a second late, after the reset.
  const alive = !died && c.bot.health > 0;
  cmd(`kill @e[type=enderman,${here}]`);
  c.bot.removeListener('death', onDeath);
  await waitFor(() => !c.reflexes.busy, 5000);
  const notes = c.reflexes.history.map((h) => `${h.name}: ${h.note ?? h.error}`);
  return {
    ok: hid && alive && (kind === 'hole' || kind === 'pillar'),
    detail: `${notes.join(' / ')} | sheltered in: ${kind} | health ${h0}→${died ? 'dead' : c.bot.health} | at (${at.x}, ${at.y}, ${at.z})${at.x !== CX || at.z !== CZ ? ' (stepped aside)' : ''}`,
  };
}

/**
 * Recording 45's cave round the spot where it built its last pillar, y -36 to -29 from its world
 * (deepslate and tuff as stone, the three pillar blocks taken out; the block it stood on, at -35,
 * left in). Rows run north to south, each west to east, the spot in the middle. A floor a block over
 * its feet to the north and west, a pit to the east, the roof five over its feet, and one block
 * hanging in the air diagonally south-west, a step two up from its feet.
 */
const CAVE45: string[][] = [
  ['#########', '#########', '#########', '#########', '#####....', '###......', '###......', '###......', '#########'],
  ['#########', '#########', '#########', '#########', '#####....', '#.#......', '.........', '.........', '#..#.####'],
  ['#########', '#########', '#########', '#########', '####....#', '.........', '.........', '.......##', '...#.####'],
  ['........#', '........#', '.........', '#........', '##.......', '...#..###', '......###', '.....####', '...######'],
  ['.........', '.........', '.........', '.........', '#........', '#....##..', '.....####', '.....####', '......###'],
  ['.........', '.........', '.........', '.........', '#........', '#....##..', '#....####', '......###', '.#.....##'],
  ['........#', '........#', '.........', '#........', '##.......', '##...####', '##...####', '##....###', '##.....##'],
  ['#......##', '#......##', '##....###', '###..####', '#########', '#########', '##..#####', '##...####', '##....###'],
];

/** Build CAVE45 with its middle at (x, z), y -36 at `y0`. */
function buildCave45(x: number, y0: number, z: number): void {
  cmd(`fill ${x - 4} ${y0} ${z - 4} ${x + 4} ${y0 + CAVE45.length - 1} ${z + 4} stone`);
  CAVE45.forEach((rows, dy) =>
    rows.forEach((row, i) => {
      for (const m of row.matchAll(/\.+/g)) {
        const a = x - 4 + m.index!;
        cmd(`fill ${a} ${y0 + dy} ${z - 4 + i} ${a + m[0].length - 1} ${y0 + dy} ${z - 4 + i} air`);
      }
    }),
  );
}

/**
 * Recording 45's death, in its own cave (see CAVE45): health 10 after a run that did not get it
 * clear, an iron sword, an iron chestplate and a shield, cobblestone, two cooked beef, zombies
 * coming over the floor a block above its feet. It built three up where it stood, with no room
 * over its head for a fourth; a zombie on the hanging block a step below the top hit it there while
 * it ate, from 8 to dead. Up there it has to be out of reach, or able to build out of reach after
 * the first hit (one jumping from the floor beside a pillar of three can just reach its top).
 */
async function pillarCave(c: Ctx): Promise<Check> {
  const x = CX + 20;
  const z = CZ - 20;
  // Built from y P + 1 (the cave's -36), so its feet, at -34, are at P + 3.
  const base = P + 3;
  buildCave45(x, P + 1, z);
  // An empty stomach (no healing, and on Easy hunger stops at 10 health), then the gear.
  cmd(`effect give ${c.name} hunger 8 255 true`);
  await waitFor(() => c.bot.food === 0, 12_000);
  cmd(`damage ${c.name} 10 minecraft:generic`);
  await waitFor(() => c.bot.health <= 10.5, 3000);
  cmd(`give ${c.name} iron_sword`);
  cmd(`give ${c.name} cobblestone 64`);
  cmd(`item replace entity ${c.name} armor.chest with iron_chestplate`);
  cmd(`item replace entity ${c.name} weapon.offhand with shield`);
  await waitFor(() => countItem(c.bot, 'cobblestone') === 64 && countItem(c.bot, 'iron_sword') === 1, 3000);
  await tp(c, x + 0.5, base, z + 0.5);
  await sleep(500);
  // Just ran, and did not get clear (as recording 45's bot had, from four mobs).
  (c.reflexes as unknown as { lastFlee?: { at: number; safe: boolean } }).lastFlee = { at: Date.now(), safe: false };
  // On the floor a block over its feet, to the north, where recording 45's zombies came from.
  cmd(`summon zombie ${x + 0.5} ${base + 1} ${z - 2.5} {IsBaby:0b}`);
  cmd(`summon zombie ${x - 1.5} ${base + 1} ${z - 1.5} {IsBaby:0b}`);
  // Two beef: from an empty stomach that is 16, short of the 18 health comes back at.
  cmd(`give ${c.name} cooked_beef 2`);
  const h0 = c.bot.health;
  let topHits = 0;
  let topLost = 0;
  let last = c.bot.health;
  let highest = c.bot.entity.position.y;
  const watch = setInterval(() => {
    const y = c.bot.entity.position.y;
    highest = Math.max(highest, y);
    if (c.bot.health < last - 0.01 && y >= base + 2.9) {
      topHits++;
      topLost += last - c.bot.health;
    }
    last = c.bot.health;
  }, 50);
  const zombies = () => Object.values(c.bot.entities).filter((e) => e.name === 'zombie' && e.position.distanceTo(c.bot.entity.position) < 20);
  await waitFor(() => zombies().length === 2, 5000);
  await waitFor(() => c.host.deaths.length > 0 || c.bot.health <= 0 || zombies().length === 0, 40_000);
  clearInterval(watch);
  await waitFor(() => !c.reflexes.busy, 5000);
  const left = zombies().length;
  const alive = c.bot.health > 0 && c.host.deaths.length === 0;
  const pillar = c.reflexes.history.find((h) => h.name === 'hide' && /pillar/.test(h.note ?? ''));
  const notes = c.reflexes.history.filter((h) => ['hide', 'fight', 'flee', 'raise-pillar', 'hit-from-pillar', 'eat'].includes(h.name) && (h.note ?? h.error)).map((h) => `${h.name}: ${h.note ?? h.error}`);
  cmd(`kill @e[type=zombie,x=${x},y=${P},z=${z},distance=..30]`);
  return {
    ok: alive && topHits <= 1,
    detail: `${notes.join(' / ')} | ${pillar ? 'pillar' : 'no pillar'}, highest feet ${(highest - base).toFixed(1)} over where it stood, ${topHits} hits up there (${topLost.toFixed(1)} health) | health ${h0}→${alive ? c.bot.health.toFixed(1) : 'dead'}, ${left} zombies left`,
  };
}

/** See the creeper-shield scenarios. */
/**
 * A creeper that stands off 5.5 blocks away and never comes (no AI: held up the way recording 45's
 * was, by whatever it was). The bot, in a chestplate with a shield and an iron sword, should walk up
 * to it and kill it, not stand there until the duel runs out and then go on running from it.
 */
async function creeperHoldsBack(c: Ctx): Promise<Check> {
  const x = CX - 20;
  const z = CZ - 20;
  cmd(`give ${c.name} iron_sword`);
  cmd(`item replace entity ${c.name} armor.chest with iron_chestplate`);
  cmd(`item replace entity ${c.name} weapon.offhand with shield`);
  await waitFor(() => countItem(c.bot, 'iron_sword') === 1 && c.bot.inventory.slots[45]?.name === 'shield', 3000);
  await tp(c, x + 0.5, P + 1, z + 0.5);
  await sleep(500);
  const before = new Set(Object.values(c.bot.entities).map((e) => e.id));
  cmd(`summon creeper ${x + 6} ${P + 1} ${z + 0.5} {NoAI:1b}`);
  const creeperGone = () => !Object.values(c.bot.entities).some((e) => e.name === 'creeper' && !before.has(e.id));
  const seen = await waitFor(() => !creeperGone(), 5000);
  await waitFor(() => creeperGone() || c.host.deaths.length > 0, 30_000);
  await sleep(1500);
  await waitFor(() => !c.reflexes.busy, 5000);
  const fights = c.reflexes.history.filter((h) => h.name === 'fight');
  const fled = c.reflexes.history.filter((h) => h.name === 'flee').length;
  const killed = fights.some((h) => h.note?.startsWith('Killed a creeper'));
  cmd(`kill @e[type=creeper,x=${x},y=${P},z=${z},distance=..40]`);
  return {
    ok: seen && killed && fled === 0,
    detail: `${seen ? '' : 'creeper never seen | '}${fights.map((h) => h.note ?? h.error).join(' / ') || 'no fight'} | ${fled} flee runs | health ${c.bot.health.toFixed(1)}`,
  };
}

async function creeperShield(c: Ctx, tunnel: boolean, bare = false): Promise<Check> {
  const x = CX - 20;
  const z = CZ + 20;
  if (tunnel) {
    // A stone block 9 long along x, a corridor 1 wide and 2 high through it, closed at the west end.
    cmd(`fill ${x - 1} ${P + 1} ${z - 1} ${x + 8} ${P + 3} ${z + 1} stone`);
    cmd(`fill ${x} ${P + 1} ${z} ${x + 8} ${P + 2} ${z} air`);
  }
  if (bare) {
    // Recording 45 after its death: a stone sword, no armour, no shield, in a mine.
    cmd(`give ${c.name} stone_sword`);
    await waitFor(() => countItem(c.bot, 'stone_sword') === 1, 3000);
  } else {
    cmd(`give ${c.name} iron_sword`);
    cmd(`item replace entity ${c.name} armor.chest with iron_chestplate`);
    cmd(`item replace entity ${c.name} weapon.offhand with shield`);
    await waitFor(() => countItem(c.bot, 'iron_sword') === 1 && c.bot.inventory.slots[45]?.name === 'shield', 3000);
  }
  await tp(c, x + 0.5, P + 1, z + 0.5);
  await sleep(500);
  const before = new Set(Object.values(c.bot.entities).map((e) => e.id));
  // In the tunnel's mouth, or 8 blocks off in the open.
  cmd(`summon creeper ${x + 8.5} ${P + 1} ${z + 0.5}`);
  const creeperGone = () => !Object.values(c.bot.entities).some((e) => e.name === 'creeper' && !before.has(e.id));
  const seen = await waitFor(() => !creeperGone(), 5000);
  let low = c.bot.health;
  const watch = setInterval(() => (low = Math.min(low, c.bot.health)), 50);
  await waitFor(() => creeperGone() || c.host.deaths.length > 0, 40_000);
  await sleep(1500);
  clearInterval(watch);
  await waitFor(() => !c.reflexes.busy, 5000);
  const fights = c.reflexes.history.filter((h) => h.name === 'fight');
  const fled = c.reflexes.history.filter((h) => h.name === 'flee').length;
  const killed = fights.some((h) => h.note?.startsWith('Killed a creeper'));
  const blocked = fights.some((h) => /against the raised shield/.test(h.note ?? ''));
  const alive = c.host.deaths.length === 0 && c.bot.health > 0;
  cmd(`kill @e[type=creeper,x=${x},y=${P},z=${z},distance=..40]`);
  return {
    // Bare, in a dead end, a blast close by takes 9 to 15 (none of it blocked): a kill, or one that
    // went off 5 or more blocks off, leaves 14 or more.
    ok: seen && alive && creeperGone() && (bare ? low >= 14 : (killed || blocked) && fled === 0 && low >= 14),
    detail: `${seen ? '' : 'creeper never seen | '}${fights.map((h) => h.note ?? h.error).join(' / ') || 'no fight'} | ${fled} flee runs${fled ? `: ${c.reflexes.history.filter((h) => h.name === 'flee').map((h) => h.note ?? h.error).join(' / ')}` : ''} | lowest health ${low.toFixed(1)}, now ${c.bot.health.toFixed(1)}`,
  };
}

async function seaCliff(c: Ctx, busy: boolean): Promise<{ ok: boolean; detail: string }> {
  // Real terrain (seed 12345): the blaze-stage bot respawned at sea with nothing but clay, swam to
  // the cliffs at (77, 62, -85) and came up under a stone overhang: one block of air over the
  // water and stone above that, with the nearest bank 7 blocks west. It drowned there 10 minutes
  // later, lifted to the air and sinking back 20 times. It has to get out onto dry ground.
  cmd(busy ? 'time set midnight' : 'time set noon');
  cmd(`clear ${c.name}`);
  cmd(`give ${c.name} clay_ball 8`);
  await tp(c, 77.5, 58, -83.5);
  await sleep(2000);
  let low = c.bot.health;
  let minAir = 20;
  const watch = setInterval(() => {
    minAir = Math.min(minAir, readAir(c.bot));
    low = Math.min(low, c.bot.health);
  }, 100);
  const wet = () => Boolean((c.bot.entity as unknown as { isInWater?: boolean }).isInWater);
  const isOut = () => !wet() && c.bot.entity.onGround && c.host.deaths.length === 0;
  const turns: string[] = [];
  try {
    let out = false;
    if (busy) {
      const until = Date.now() + 150_000;
      const dirs = ['southeast', 'north', 'east', 'west'];
      for (let i = 0; Date.now() < until && !out && c.host.deaths.length === 0; i++) {
        await waitFor(() => !c.reflexes.busy, 30_000);
        const ac = new AbortController();
        const a = await c.host.startAction();
        void a.interrupted.then(() => ac.abort());
        const sc: SkillContext = { bot: c.bot, mcData: c.mcData, signal: ac.signal, deadline: Date.now() + 60_000, log: (m) => log.info(`  ${m}`) };
        const r = await explore(sc, dirs[i % dirs.length], 32).catch((e: Error) => `error: ${e.message}`);
        a.stop();
        turns.push(r.slice(0, 80));
        out = isOut() && c.bot.entity.position.y >= 62.5;
        await sleep(500);
      }
      out = out || (await waitFor(isOut, 30_000));
    } else out = await waitFor(isOut, 150_000);
    await sleep(1500); // a death is only recorded a moment after it happens
    const p = c.bot.entity.position.clone();
    const notes = c.reflexes.history.filter((h) => h.name === 'leave-water' || h.name === 'surface').map((h) => `${h.name}: ${h.note ?? h.error}`);
    return {
      ok: out && c.host.deaths.length === 0 && c.bot.health > 0,
      detail: `${out ? 'out' : 'still in the water'} at ${p.floored()}${busy ? ` after ${turns.length} explores` : ''} | health low ${low}, air low ${minAir} | ${notes.length} runs: ${notes.slice(-3).join(' / ').slice(0, 400)}`,
    };
  } finally {
    clearInterval(watch);
    cmd('time set midnight');
    await tp(c, CX + 0.5, P + 1, CZ + 0.5);
  }
}

async function tp(c: Ctx, x: number, y: number, z: number): Promise<void> {
  const moved = once(c.bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${c.name} ${x} ${y} ${z}`);
  await Promise.race([moved, sleep(5000)]);
  await sleep(300);
}

/** Full health and food, empty inventory, no effects, no mobs, at the platform centre, midnight. */
async function reset(c: Ctx): Promise<void> {
  const n = c.name;
  c.host.reset();
  c.reflexes.history.length = 0;
  // A reflex that failed in the last scenario (hide, enderman-nook) waits 20 to 30 s before it runs
  // again: one death made the next two scenarios fail, each with the reflex it needed still waiting.
  c.reflexes.clearCooldowns();
  // First of all, before waiting on anything: a bot left withering on a pillar at 4 health by the
  // last scenario died during the wait below, at the start of the next one.
  cmd(`effect clear ${n}`);
  cmd(`effect give ${n} instant_health 1 10`);
  const leftovers = () => Object.values(c.bot.entities).some((e) => e !== c.bot.entity && e.type !== 'player' && e.name !== 'item' && e.position.distanceTo(c.bot.entity.position) < 40);
  // Leftovers from the last scenario must be gone, and any reflex done with them, before the bot is
  // put back in place: a fight still running would walk it off the spot again.
  // Again until none are left: a killed slime or magma cube splits into smaller ones.
  for (let i = 0; i < 5; i++) {
    cmd(`kill @e[type=!player,x=${CX},y=${P},z=${CZ},distance=..80]`);
    // And every enderman, wherever it is: one from enderman-wall was still about after this loop,
    // and killed the bot during the reset for enderman-pressed.
    cmd('kill @e[type=enderman]');
    if (await waitFor(() => !c.reflexes.busy && !leftovers(), i < 4 ? 2500 : 10_000)) break;
  }
  buildArena();
  cmd(`clear ${n}`);
  cmd(`effect clear ${n}`);
  cmd(`effect give ${n} instant_health 1 10`);
  cmd(`effect give ${n} saturation 1 10`);
  cmd('time set midnight');
  const atCentre = () => Math.hypot(c.bot.entity.position.x - (CX + 0.5), c.bot.entity.position.z - (CZ + 0.5)) < 0.5 && Math.abs(c.bot.entity.position.y - (P + 1)) < 0.5;
  for (let i = 0; i < 3 && !atCentre(); i++) {
    await tp(c, CX + 0.5, P + 1, CZ + 0.5);
    await waitFor(() => !c.reflexes.busy, 5000);
  }
  await waitFor(() => c.bot.health >= 20 && c.bot.food >= 20, 5000);
  await sleep(500);
  if (!atCentre() || leftovers()) {
    const left = Object.values(c.bot.entities).filter((e) => e !== c.bot.entity && e.type !== 'player' && e.name !== 'item' && e.position.distanceTo(c.bot.entity.position) < 40);
    log.warn(`reset: bot at ${c.bot.entity.position}, left: ${left.map((e) => e.name).join(', ') || 'nothing'}`);
  }
  c.host.notes = [];
  c.reflexes.history.length = 0;
}

async function witherPair(
  c: Ctx,
  dist: number,
  count = 2,
  damage = 9,
  hole = false,
  // late: another one summoned this many blocks off 2 s after the first (a fortress sends more);
  // bare: no helmet (recording 86's kit). The pillar is not asked for then: the check is living,
  // never under 5 health. light: an iron chestplate and boots only (side run 13's kit), the pair
  // coming from one side (the second 1.5 blocks behind the first), and never two hits taken (a hit
  // is 3.9 in that kit, and its withering about 4 more: never under 10 health).
  more: { late?: number; bare?: boolean; light?: boolean } = {},
): Promise<{ ok: boolean; detail: string }> {
  // Two wither skeletons on a bot at 11 health, with an iron sword, a shield and iron armour (a
  // fortress): fighting the pair took one bot from 11 health to dead in ten seconds. A player
  // builds up three blocks, out of their reach, and hits them from there.
  cmd(`give ${c.name} iron_sword`);
  cmd(`give ${c.name} shield`);
  cmd(`give ${c.name} netherrack 16`);
  // No saturation left, and food under 18, so it can't heal its way out of the scenario.
  cmd(`effect give ${c.name} hunger 10 255 true`);
  await waitFor(() => c.bot.food <= 17, 10_000);
  cmd(`effect clear ${c.name} hunger`);
  if (damage) cmd(`damage ${c.name} ${damage} minecraft:generic`);
  await waitFor(() => c.bot.health <= 20 - damage && countItem(c.bot, 'netherrack') === 16, 3000);
  for (const [slot, item] of [['head', 'iron_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
    if (!(more.bare && slot === 'head') && !(more.light && (slot === 'head' || slot === 'legs'))) cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
  }
  await sleep(500);
  if (hole) {
    // In a hole one deep, the skeletons on the ground round it.
    cmd(`setblock ${CX} ${P} ${CZ} air`);
    await tp(c, CX + 0.5, P, CZ + 0.5);
  }
  const h0 = c.bot.health;
  let died = false;
  const onDeath = () => {
    died = true;
  };
  c.bot.on('death', onDeath);
  cmd(`summon wither_skeleton ${CX + dist} ${P + 1} ${CZ}`);
  if (count > 1) cmd(more.light ? `summon wither_skeleton ${CX + dist + 1.5} ${P + 1} ${CZ + 1}` : `summon wither_skeleton ${CX - dist} ${P + 1} ${CZ}`);
  // At full health it fights (one, or a pair until health drops under 16): no pillar is needed.
  const skels = () => Object.values(c.bot.entities).filter((e) => e.name === 'wither_skeleton').length;
  const seen = await waitFor(() => skels() >= count, 5000);
  let low = c.bot.health;
  const lowest = () => {
    low = Math.min(low, c.bot.health);
    return false;
  };
  if (more.late) {
    await waitFor(lowest, 2000);
    cmd(`summon wither_skeleton ${CX} ${P + 1} ${CZ + more.late}`);
    await waitFor(() => skels() >= count + 1 || (lowest(), died), 3000);
  }
  const up = damage && !more.late ? await waitFor(() => (lowest(), c.reflexes.sheltered?.type === 'pillar'), 15_000) : true;
  const hUp = c.bot.health;
  const yUp = c.bot.entity.position.y;
  let traced = 0;
  const killed = await waitFor(() => {
    lowest();
    if (Date.now() - traced >= 500) {
      traced = Date.now();
      traceLine(c);
    }
    return skels() === 0 || died;
  }, 60_000);
  // The withering from the last hit runs on for up to 10 s after the kills.
  if (more.late && killed && !died) await waitFor(() => (lowest(), died), 10_000);
  c.bot.removeListener('death', onDeath);
  const notes = c.reflexes.history.map((h) => `${h.name}: ${h.note ?? h.error}`);
  // On top, the feet over the skeletons' heads (2.4 tall, standing at P + 1).
  const high = !hole || yUp >= P + 1 + 2.4;
  const pillared = notes.some((n) => /pillar/.test(n));
  return {
    // Its own death flag and health, not the host's death list: a death left over from the scenario
    // before, recorded late, failed this one at once (and a bot at health 0, its death not yet
    // recorded, passed).
    // With another coming, more than two hits from dead all through (a hit is 3, and its withering 5).
    ok: seen && up && killed && skels() === 0 && !died && c.bot.health > 0 && high && (!(more.late || more.light) || low >= (more.light ? 10 : 5)),
    detail: more.late || more.light
      ? `${notes.join(' / ')} | health ${h0}, lowest ${low.toFixed(1)}, end ${c.bot.health.toFixed(1)}; ${pillared ? 'built up' : 'no pillar'}; ${died ? 'died' : killed ? 'both killed' : `${skels()} left after 60 s`}`
      : `${notes.join(' / ')} | health ${h0}→${hUp} on the pillar (feet at ${yUp.toFixed(1)})→${c.bot.health}, food ${c.bot.food}`,
  };
}

async function pillarBlaze(c: Ctx, secs: number): Promise<{ ok: boolean; detail: string }> {
  // Recording 81 in a fortress: a bot at 19 health and food 17, in iron armour and a gold helmet,
  // iron sword and shield, a bow with no arrows and 83 blocks, four wither skeletons on it and a
  // blaze 15 blocks off. It built up 5 blocks out of the skeletons' reach (health 16) and hit them
  // from the top, killing three as more came, while the blaze kept it alight from its first second
  // up there: from 16 health to dead in 27 s, eating twice. It should live. In the Nether (no
  // putting out fire with water there), on fortress bricks, the skeletons on it as it builds and two
  // more coming every 10 s for 30 s.
  const x = 7400;
  const y = 100;
  const z = 7400;
  const nether = (s: string) => cmd(`execute in minecraft:the_nether run ${s}`);
  nether(`forceload add ${x - 32} ${z - 32} ${x + 32} ${z + 32}`);
  // A room of air 41 across and 20 high on a nether brick floor 3 thick (two fills: one may change
  // at most 32768 blocks).
  nether(`fill ${x - 20} ${y - 3} ${z - 20} ${x + 20} ${y - 1} ${z + 20} nether_bricks`);
  nether(`fill ${x - 20} ${y} ${z - 20} ${x + 20} ${y + 9} ${z + 20} air`);
  nether(`fill ${x - 20} ${y + 10} ${z - 20} ${x + 20} ${y + 19} ${z + 20} air`);
  nether(`kill @e[type=!player,x=${x},y=${y},z=${z},distance=..60]`);
  for (const item of ['iron_sword', 'shield', 'bow', 'netherrack 34', 'cobbled_deepslate 32', 'warped_wart_block 17', 'cooked_chicken 4']) cmd(`give ${c.name} ${item}`);
  for (const [slot, item] of [['head', 'golden_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
    cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
  }
  await waitFor(() => countItem(c.bot, 'netherrack') === 34 && countItem(c.bot, 'shield') === 1, 3000);
  const moved = once(c.bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  nether(`tp ${c.name} ${x + 0.5} ${y} ${z + 0.5}`);
  await Promise.race([moved, sleep(5000)]);
  await waitFor(() => /nether/.test(String(c.bot.game?.dimension ?? '')), 10_000);
  await c.bot.waitForChunksToLoad();
  await sleep(1500);
  cmd(`effect give ${c.name} hunger 10 255 true`);
  await waitFor(() => c.bot.food <= 17, 10_000);
  cmd(`effect clear ${c.name} hunger`);
  cmd(`damage ${c.name} 1 minecraft:generic`);
  await sleep(500);
  const mobs = (name: string) => Object.values(c.bot.entities).filter((e) => e.name === name).length;
  let died = false;
  const onDeath = () => {
    died = true;
  };
  c.bot.on('death', onDeath);
  const t0 = Date.now();
  nether(`summon blaze ${x + 0.5} ${y + 6} ${z - 14.5} {PersistenceRequired:1b}`);
  for (const [dx, dz] of [[0, 2], [2, 3], [-2, 3], [1, 5]]) nether(`summon wither_skeleton ${x + dx + 0.5} ${y} ${z + dz + 0.5}`);
  const seen = await waitFor(() => mobs('wither_skeleton') === 4 && mobs('blaze') === 1, 5000);
  let low = c.bot.health;
  let traced = 0;
  let topAt = 0;
  let burnt = 0;
  let wasAlight = false;
  let sent = 0;
  await waitFor(() => {
    low = Math.min(low, c.bot.health);
    if (!topAt && c.reflexes.sheltered?.type === 'pillar') topAt = Date.now();
    const alight = isOnFire(c.bot);
    if (alight && !wasAlight) burnt++;
    wasAlight = alight;
    // Two more every 10 s, from the fortress corridor 9 blocks off.
    if (sent < 3 && Date.now() - t0 >= (sent + 1) * 10_000) {
      sent++;
      for (const dx of [-1, 1]) nether(`summon wither_skeleton ${x + dx + 0.5} ${y} ${z + 9.5}`);
    }
    if (Date.now() - traced >= 500) {
      traced = Date.now();
      traceLine(c);
    }
    return died;
  }, secs * 1000);
  c.bot.removeListener('death', onDeath);
  await waitFor(() => !c.reflexes.busy, 3000);
  const notes = c.reflexes.history.filter((h) => ['hide', 'dig-out', 'hit-from-pillar', 'eat', 'cover-fight'].includes(h.name)).map((h) => `${h.name}: ${h.note ?? h.error}`);
  const walled = c.reflexes.history.filter((h) => h.name === 'hide' && /^Walled in/.test(h.note ?? '')).length;
  const left = mobs('wither_skeleton');
  const shelter = c.reflexes.sheltered?.type ?? 'none';
  const health = c.bot.health;
  nether(`kill @e[type=!player,x=${x},y=${y},z=${z},distance=..60]`);
  nether(`forceload remove ${x - 32} ${z - 32} ${x + 32} ${z + 32}`);
  return {
    ok: seen && topAt > 0 && !died && health > 0,
    detail: `${notes.slice(-8).join(' / ')} | ${died ? 'died' : 'lived'} after ${((Date.now() - t0) / 1000).toFixed(0)} s; up the pillar ${topAt ? `at ${((topAt - t0) / 1000).toFixed(0)} s` : 'never'}; walled in ${walled} time(s); set alight ${burnt} time(s); lowest health ${low.toFixed(1)}, now ${health.toFixed(1)}; ${left} skeletons left (${4 + 2 * sent} sent); in ${shelter}`,
  };
}

/** Walled in from three still blazes with no bow, then a blaze rod lies `dist` blocks east on the floor. */
async function rodOutsideWalls(c: Ctx, dist: number): Promise<{ ok: boolean; detail: string }> {
  const y = P + 34;
  const x = CX - 12;
  const z = CZ - 12;
  cmd(`fill ${x - 9} ${y} ${z - 9} ${x + 9} ${y} ${z + 9} nether_bricks`);
  for (const item of ['iron_sword', 'shield', 'cooked_beef 16', 'netherrack 32']) cmd(`give ${c.name} ${item}`);
  for (const [slot, item] of [['head', 'iron_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
    cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
  }
  await waitFor(() => countItem(c.bot, 'netherrack') === 32, 3000);
  await tp(c, x + 0.5, y + 1, z + 0.5);
  await sleep(500);
  const t0 = Date.now();
  for (const [dx, dz] of [[-5.5, 8.5], [6.5, 7.5], [0.5, -9.5]]) cmd(`summon blaze ${x + dx} ${y + 4} ${z + dz} {NoAI:1b}`);
  const walled = await waitFor(() => c.reflexes.sheltered?.type === 'box', 12_000);
  await sleep(3500);
  cmd(`summon item ${x + dist + 0.5} ${y + 1} ${z + 0.5} {Item:{id:"minecraft:blaze_rod",count:1}}`);
  const got = await waitFor(() => countItem(c.bot, 'blaze_rod') >= 1, 20_000);
  await waitFor(() => !c.reflexes.busy, 8000);
  const p = c.bot.entity.position;
  const backIn = c.reflexes.sheltered?.type === 'box' && Math.floor(p.x) === x && Math.floor(p.z) === z;
  const notes = c.reflexes.history.map((h) => `${h.name}: ${h.note ?? h.error}`);
  cmd(`kill @e[type=blaze,x=${x},y=${y},z=${z},distance=..40]`);
  cmd(`kill @e[type=item,x=${x},y=${y},z=${z},distance=..20]`);
  cmd(`fill ${x - 10} ${y} ${z - 10} ${x + 10} ${y + 8} ${z + 10} air`);
  await tp(c, CX + 0.5, P + 1, CZ + 0.5);
  return {
    ok: walled && got && backIn && c.bot.health > 0,
    detail: `${notes.join(' / ')} | walled ${walled}, rod ${got}, back in ${backIn} after ${((Date.now() - t0) / 1000).toFixed(0)} s | health ${c.bot.health.toFixed(1)}`,
  };
}

async function witherTrio(c: Ctx, blaze: 'none' | 'still' | 'live'): Promise<{ ok: boolean; detail: string }> {
  // Recording 49 in a fortress: a bot at full health in iron armour and a gold helmet, iron sword,
  // shield, a bow with 25 arrows and 72 blocks, two wither skeletons walking up from 5 and 7 blocks and a third a few
  // seconds later, a blaze hovering 6 blocks over the fortress near by. It fought, ran, was caught
  // ("still cornered", 13 health) and fought the three from there to dead in 4 s, its hits spread
  // over all of them. A player builds up out of their reach and hits them from there.
  // An iron pickaxe too, as any bot in a fortress carries: without one, the walls it puts up on its
  // pillar for the blaze (see pillarBlaze) took 18 s to open a window in and 43 s to take down, by hand.
  const y = P + 24;
  const x = CX + 30;
  const z = CZ + 30;
  // A walled yard of nether bricks, open to the sky, so that nobody falls off it running.
  cmd(`fill ${x - 6} ${y} ${z - 11} ${x + 6} ${y + 4} ${z + 11} nether_bricks hollow`);
  cmd(`fill ${x - 5} ${y + 4} ${z - 10} ${x + 5} ${y + 4} ${z + 10} air`);
  for (const item of ['iron_sword', 'iron_pickaxe', 'shield', 'cobbled_deepslate 60', 'cooked_chicken 5', 'bow', 'arrow 25']) cmd(`give ${c.name} ${item}`);
  for (const [slot, item] of [['head', 'golden_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
    cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
  }
  // Food under 18, so it can't heal its way out of the scenario.
  cmd(`effect give ${c.name} hunger 10 255 true`);
  await waitFor(() => c.bot.food <= 17, 10_000);
  cmd(`effect clear ${c.name} hunger`);
  await waitFor(() => countItem(c.bot, 'cobbled_deepslate') === 60 && countItem(c.bot, 'shield') === 1 && countItem(c.bot, 'iron_pickaxe') === 1, 3000);
  await tp(c, x + 0.5, y + 1, z + 0.5);
  await sleep(500);
  const mobs = (name: string) => Object.values(c.bot.entities).filter((e) => e.name === name).length;
  let died = false;
  const onDeath = () => {
    died = true;
  };
  c.bot.on('death', onDeath);
  const t0 = Date.now();
  if (blaze !== 'none') cmd(`summon blaze ${x - 3.5} ${y + 7} ${z - 6.5}${blaze === 'still' ? ' {NoAI:1b}' : ''}`);
  cmd(`summon wither_skeleton ${x + 0.5} ${y + 1} ${z + 5.5}`);
  cmd(`summon wither_skeleton ${x + 1.5} ${y + 1} ${z + 7.5}`);
  const seen = await waitFor(() => mobs('wither_skeleton') === 2, 5000);
  await sleep(4000);
  cmd(`summon wither_skeleton ${x - 1.5} ${y + 1} ${z + 8.5}`);
  let low = c.bot.health;
  let traced = 0;
  const done = await waitFor(() => {
    low = Math.min(low, c.bot.health);
    if (Date.now() - traced >= 500) {
      traced = Date.now();
      traceLine(c);
    }
    return mobs('wither_skeleton') === 0 || died;
  }, 75_000);
  c.bot.removeListener('death', onDeath);
  await waitFor(() => !c.reflexes.busy, 3000);
  const notes = c.reflexes.history.map((h) => `${h.name}: ${h.note ?? h.error}`);
  const left = mobs('wither_skeleton');
  const at = c.bot.entity.position;
  cmd(`kill @e[type=blaze,x=${x},y=${y},z=${z},distance=..40]`);
  cmd(`kill @e[type=wither_skeleton,x=${x},y=${y},z=${z},distance=..40]`);
  cmd(`fill ${x - 6} ${y} ${z - 11} ${x + 6} ${y + 9} ${z + 11} air`);
  await tp(c, CX + 0.5, P + 1, CZ + 0.5);
  return {
    ok: seen && done && left === 0 && !died && c.bot.health > 0,
    detail: `${notes.join(' / ')} | ${left} skeletons left after ${((Date.now() - t0) / 1000).toFixed(0)} s | lowest health ${low.toFixed(1)}, now ${c.bot.health.toFixed(1)} | at ${at.x.toFixed(1)}, ${at.y.toFixed(1)}, ${at.z.toFixed(1)}`,
  };
}

/** An angry enderman `dist` blocks off a bot that has lost `damage` health; `expect` names the reflexes that may take it (a regex alternation). */
async function endermanOn(c: Ctx, dist: number, damage: number, expect: string, shelterOk = false): Promise<Check> {
  for (const item of ['iron_sword', 'iron_shovel', 'netherrack 16']) cmd(`give ${c.name} ${item}`);
  cmd(`item replace entity ${c.name} armor.chest with iron_chestplate`);
  cmd(`effect give ${c.name} hunger 10 255 true`);
  await waitFor(() => c.bot.food <= 17, 10_000);
  cmd(`effect clear ${c.name} hunger`);
  cmd(`damage ${c.name} ${damage} minecraft:generic`);
  await waitFor(() => c.bot.health <= 20 - damage && countItem(c.bot, 'iron_shovel') === 1, 3000);
  const h0 = c.bot.health;
  let died = false;
  const onDeath = () => {
    died = true;
  };
  c.bot.on('death', onDeath);
  const ender = () => Object.values(c.bot.entities).find((e) => e.name === 'enderman');
  cmd(`summon enderman ${CX + 0.5 + dist} ${P + 1} ${CZ + 0.5}`);
  const seen = await waitFor(() => Boolean(ender()), 5000);
  // Turned on the bot, as by a hit from it.
  cmd(`damage @e[type=enderman,x=${CX},y=${P},z=${CZ},distance=..16,limit=1] 1 minecraft:player_attack by ${c.name}`);
  const want = new RegExp(`^(${expect})$`);
  const took = await waitFor(() => died || c.reflexes.history.some((h) => want.test(h.name)) || want.test(c.reflexes.busyWith ?? ''), 10_000);
  // What the bot saw of it when nothing took it on (one run after the wither scenarios saw none).
  const seenAs = () => {
    const e = ender();
    return e ? `enderman ${e.position.distanceTo(c.bot.entity.position).toFixed(1)} off, angry=${angry(c.bot, e)}` : 'no enderman in view';
  };
  const atTook = seenAs();
  // Up out of its reach (a pillar five high, a covered hole, or walls and a roof) is as good as the
  // kill where allowed: the bot lives, and the enderman cannot get at it there.
  const killed = await waitFor(() => died || !ender() || (shelterOk && Boolean(c.reflexes.sheltered)), 60_000);
  const shelter = c.reflexes.sheltered?.type;
  if (shelterOk && shelter && ender()) await waitFor(() => died, 8000);
  const safeUp = shelterOk && !died && c.bot.health > 0 && (shelter === 'pillar' || shelter === 'hole' || shelter === 'box');
  if (safeUp) cmd(`kill @e[type=enderman,x=${CX},y=${P},z=${CZ},distance=..24]`);
  await waitFor(() => died || !c.reflexes.busy, 5000);
  c.bot.removeListener('death', onDeath);
  const notes = c.reflexes.history.map((h) => `${h.name}: ${h.note ?? h.error}`);
  return {
    ok: seen && took && !died && ((killed && !ender()) || safeUp),
    detail: `${notes.join(' / ')} | health ${h0}→${died ? 'dead' : c.bot.health}${shelter ? ` | sheltered in: ${shelter}` : ''} | at ${c.bot.entity.position.floored()}${took ? '' : ` | no reflex took it on: ${atTook}; at the end ${seenAs()}`}`,
  };
}

/**
 * Up a hide pillar at 12 health with one skeleton shooting from 8 blocks, the zombies it was built
 * against gone: health lost in 25 s, with the shield in the off hand or without. No food and an empty
 * stomach (no healing), so the loss is what the arrows did.
 */
async function pillarArcher(c: Ctx, shield: boolean): Promise<Check> {
  // 32: walls and a roof on top of a one-wide pillar take 14 (see boxPlan), and the pillar 3.
  cmd(`give ${c.name} cobblestone 32`);
  cmd(`give ${c.name} stone_sword`);
  cmd(`item replace entity ${c.name} armor.chest with iron_chestplate`);
  if (shield) cmd(`item replace entity ${c.name} weapon.offhand with shield`);
  cmd(`effect give ${c.name} hunger 8 255 true`);
  await waitFor(() => c.bot.food <= 14, 10_000);
  cmd(`effect clear ${c.name} hunger`);
  cmd(`damage ${c.name} 16 minecraft:generic`);
  await waitFor(() => c.bot.health <= 4 && countItem(c.bot, 'cobblestone') === 32, 3000);
  cmd(`summon zombie ${CX + 4} ${P + 1} ${CZ}`);
  cmd(`summon zombie ${CX - 4} ${P + 1} ${CZ}`);
  const up = await waitFor(() => c.reflexes.sheltered?.type === 'pillar' && !c.reflexes.busy, 20_000);
  cmd(`kill @e[type=zombie,x=${CX},y=${P},z=${CZ},distance=..40]`);
  // One effect at level 2 (8 health): two at level 1 in a row came to 4, not 8.
  cmd(`effect give ${c.name} instant_health 1 1 true`);
  await waitFor(() => c.bot.health >= 12, 3000);
  let died = false;
  const onDeath = () => {
    died = true;
  };
  c.bot.on('death', onDeath);
  const h0 = c.bot.health;
  cmd(`summon skeleton ${CX + 0.5} ${P + 1} ${CZ + 8.5}`);
  await trace(c, 25_000);
  c.bot.removeListener('death', onDeath);
  const lost = died ? h0 : h0 - c.bot.health;
  // Runs ended, and the one still going: up for a minute at a time, it may still be up at the end.
  const raised = c.reflexes.history.filter((h) => h.name === 'shield-on-pillar').length + (c.reflexes.busyWith === 'shield-on-pillar' ? 1 : 0);
  // Walled in on top (with no shield, see the hide reflex's pillarArcher) is still on the pillar.
  const sh = c.reflexes.sheltered;
  const walled = sh?.type === 'box' && sh.pillar !== undefined;
  const stayed = sh?.type === 'pillar' || walled;
  cmd(`kill @e[type=!player,x=${CX},y=${P},z=${CZ},distance=..40]`);
  return {
    ok: up && !died && stayed && (!shield || raised > 0),
    detail: `${up ? 'up' : 'never up'}; ${died ? 'died' : `lost ${lost.toFixed(1)} health in 25 s (${h0}→${c.bot.health.toFixed(1)})`}; shield ${shield ? `raised ${raised} times` : 'none'}; ${walled ? 'walled in on the pillar' : stayed ? 'still on the pillar' : 'off the pillar'}`,
  };
}

/**
 * How many arrows get through the shield on the hide pillar, from a skeleton held still (slowness)
 * `deg` degrees off the pillar's axis, 8 blocks off, for 70 s. The game blocks an arrow by where it
 * entered the bot's box, not by where it was shot from (see shieldFacing): faced straight at a
 * crossbow piglin 20 degrees off the axis, a test bot took one bolt in four through its shield.
 * Resistance IV keeps each hit small, so the bot stays up and under 18 health (at 18 the reflexes
 * would take it down to fight); each hit is still counted, as through the raised shield (the server
 * has had the bot's off hand in use for 0.3 s or more) or with the shield down.
 */
async function shieldAngle(c: Ctx, deg: number): Promise<Check> {
  cmd(`give ${c.name} cobblestone 16`);
  cmd(`give ${c.name} stone_sword`);
  cmd(`item replace entity ${c.name} armor.chest with iron_chestplate`);
  cmd(`item replace entity ${c.name} weapon.offhand with shield`);
  cmd(`effect give ${c.name} hunger 8 255 true`);
  await waitFor(() => c.bot.food <= 14, 10_000);
  cmd(`effect clear ${c.name} hunger`);
  cmd(`damage ${c.name} 16 minecraft:generic`);
  await waitFor(() => c.bot.health <= 4 && countItem(c.bot, 'cobblestone') === 16, 3000);
  cmd(`summon zombie ${CX + 4} ${P + 1} ${CZ}`);
  cmd(`summon zombie ${CX - 4} ${P + 1} ${CZ}`);
  const up = await waitFor(() => c.reflexes.sheltered?.type === 'pillar' && !c.reflexes.busy, 20_000);
  cmd(`kill @e[type=zombie,x=${CX},y=${P},z=${CZ},distance=..40]`);
  cmd(`effect give ${c.name} instant_health 1 1 true`);
  await waitFor(() => c.bot.health >= 12, 3000);
  cmd(`effect give ${c.name} resistance 120 3 true`);
  let died = false;
  const onDeath = () => {
    died = true;
  };
  c.bot.on('death', onDeath);
  // The server's word on the off hand: in use since when.
  let usingSince = 0;
  const hands = () => Number((c.bot.entity as unknown as { metadata?: unknown[] }).metadata?.[8] ?? 0);
  const onUpdate = (e: { id: number }) => {
    if (e !== c.bot.entity) return;
    const on = (hands() & 3) === 3;
    if (on && !usingSince) usingSince = Date.now();
    if (!on) usingSince = 0;
  };
  c.bot.on('entityUpdate', onUpdate);
  let shots = 0;
  let through = 0;
  let down = 0;
  const client = (c.bot as unknown as { _client: NodeJS.EventEmitter })._client;
  const onSpawn = (packet: { entityId: number; type: number; objectData?: number }) => {
    const name = (c.bot.registry.entities as Record<number, { name: string } | undefined>)[packet.type]?.name;
    const shot = c.bot.entities[packet.entityId];
    if (!name || !SHOTS.has(name) || !shot || !packet.objectData || c.bot.entities[packet.objectData]?.name !== 'skeleton') return;
    if (aimedAt(shot.position, shot.velocity, c.bot.entity.position)) shots++;
  };
  client.on('spawn_entity', onSpawn);
  const onHurt = (e: { id: number }, source?: { name?: string }) => {
    if (e !== c.bot.entity || source?.name !== 'skeleton') return;
    const raised = usingSince > 0 && Date.now() - usingSince >= 300;
    if (raised) through++;
    else down++;
    log.debug(`shield-angle: hit ${raised ? `through the shield (up ${((Date.now() - usingSince) / 1000).toFixed(1)} s)` : 'with the shield down'}, facing ${c.bot.entity.yaw.toFixed(2)} rad`);
  };
  c.bot.on('entityHurt', onHurt);
  const me = c.bot.entity.position;
  const sx = Math.floor(me.x) + 0.5 + 8 * Math.sin((deg * Math.PI) / 180);
  const sz = Math.floor(me.z) + 0.5 + 8 * Math.cos((deg * Math.PI) / 180);
  cmd(`summon skeleton ${sx.toFixed(2)} ${P + 1} ${sz.toFixed(2)}`);
  await sleep(500);
  cmd(`effect give @e[type=skeleton,x=${CX},y=${P},z=${CZ},distance=..40] slowness 120 255 true`);
  await trace(c, 70_000);
  c.bot.removeListener('death', onDeath);
  c.bot.removeListener('entityUpdate', onUpdate);
  c.bot.removeListener('entityHurt', onHurt);
  client.removeListener('spawn_entity', onSpawn);
  const stayed = c.reflexes.sheltered?.type === 'pillar';
  cmd(`kill @e[type=!player,x=${CX},y=${P},z=${CZ},distance=..40]`);
  cmd(`effect clear ${c.name}`);
  return {
    ok: up && !died && stayed,
    detail: `${up ? 'up' : 'never up'}; skeleton ${deg} degrees off the axis; ${shots} arrows at the bot in 70 s; ${through} hits through the raised shield, ${down} with it down; ${died ? 'died' : `health ${c.bot.health.toFixed(1)}`}; ${stayed ? 'still on the pillar' : 'off the pillar'}`,
  };
}

/** Wait, logging the bot, its shelter and nearby mobs every half second (with DEBUG=1). */
async function trace(c: Ctx, ms: number): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end && c.host.deaths.length === 0) {
    await sleep(500);
    traceLine(c);
  }
}

/** One trace line (with DEBUG=1): the bot, its shelter, and the mobs within 16 blocks. */
function traceLine(c: Ctx): void {
  if (!process.env.DEBUG) return;
  const sh = c.reflexes.sheltered;
  const mobs = Object.values(c.bot.entities)
    .filter((e) => e !== c.bot.entity && e.type !== 'player' && e.name !== 'item' && e.position.distanceTo(c.bot.entity.position) < 16)
    .map((e) => `${e.name}(${e.position.x.toFixed(1)},${e.position.y.toFixed(1)},${e.position.z.toFixed(1)})${drawingAt(e, c.bot.entity.position, (c.bot.registry.entitiesByName[e.name ?? ''] as unknown as { metadataKeys?: string[] } | undefined)?.metadataKeys) ? ' drawing' : ''}`);
  const p = c.bot.entity.position;
  // What the server says of the bot's hands (living entity flags: 1 an item in use, 2 the off hand):
  // a shield the bot thinks is up and the server does not shows here.
  const hands = Number((c.bot.entity as unknown as { metadata?: unknown[] }).metadata?.[8] ?? 0);
  const use = hands & 1 ? ` using ${hands & 2 ? 'off' : 'main'} hand` : '';
  // And how far off the nearest mob the bot faces, seen from above (a raised shield takes what comes
  // from within 90 degrees of where the head points).
  const near = Object.values(c.bot.entities)
    .filter((e) => e !== c.bot.entity && e.type !== 'player' && (e.type === 'hostile' || e.type === 'mob'))
    .sort((a, b) => a.position.distanceTo(p) - b.position.distanceTo(p))[0];
  let off = '';
  if (near) {
    const fx = -Math.sin(c.bot.entity.yaw);
    const fz = -Math.cos(c.bot.entity.yaw);
    const dx = near.position.x - p.x;
    const dz = near.position.z - p.z;
    const d = Math.hypot(dx, dz) || 1;
    off = ` facing ${((Math.acos(Math.max(-1, Math.min(1, (fx * dx + fz * dz) / d))) * 180) / Math.PI).toFixed(0)} deg off the ${near.name}`;
  }
  log.debug(`trace: bot (${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)})${off} hp ${c.bot.health.toFixed(1)} shelter ${sh ? `${sh.type}@${sh.cover}` : '-'} busy ${c.reflexes.busy}${c.bot.getControlState('sneak') ? ' crouched' : ''}${use} ${mobs.join(' ')}`);
}

type Check = { ok: boolean; detail: string };

/**
 * Recording 85's second death, 5 blocks from a zombie spawner on its way down to its portal: at
 * 17.75 health (food under 18), in an iron chestplate, iron boots and a gold helmet, with an iron
 * sword and a shield, four zombies from the cage came at it in the cave. It fought them, ran at
 * 12.9, was caught at 8 and died with two of them killed. Here in a stone room 8 across and 3 high
 * (no room for a pillar out of their reach, as in the cave), the four coming from one side.
 */
async function zombieCrowd(c: Ctx): Promise<Check> {
  cmd(`fill ${CX - 4} ${P + 1} ${CZ - 4} ${CX + 5} ${P + 4} ${CZ + 5} stone`);
  cmd(`fill ${CX - 3} ${P + 1} ${CZ - 3} ${CX + 4} ${P + 3} ${CZ + 4} air`);
  // No saturation left, and food under 18, so it can't heal its way out of the scenario.
  cmd(`effect give ${c.name} hunger 10 255 true`);
  await waitFor(() => c.bot.food <= 17, 10_000);
  cmd(`effect clear ${c.name} hunger`);
  cmd(`damage ${c.name} 2.25 minecraft:generic`);
  for (const item of ['iron_sword', 'cooked_beef 3', 'cooked_mutton 2', 'cobblestone 56']) cmd(`give ${c.name} ${item}`);
  await waitFor(() => c.bot.health <= 17.8 && countItem(c.bot, 'cobblestone') === 56, 3000);
  for (const [slot, item] of [['head', 'golden_helmet'], ['chest', 'iron_chestplate'], ['feet', 'iron_boots'], ['offhand', 'shield']]) {
    cmd(`item replace entity ${c.name} ${slot === 'offhand' ? 'weapon.offhand' : `armor.${slot}`} with ${item}`);
  }
  await sleep(500);
  const h0 = c.bot.health;
  let died = false;
  const onDeath = () => {
    died = true;
  };
  c.bot.on('death', onDeath);
  // With NBT given, summon leaves out the spawn's dice: no babies, no armour or weapons on them.
  for (const [dx, dz] of [[3.5, -0.5], [3.5, 1.5], [4.5, 0.5], [4.5, -1.5]]) cmd(`summon zombie ${CX + dx!} ${P + 1} ${CZ + dz!} {IsBaby:0b}`);
  const zombies = () => Object.values(c.bot.entities).filter((e) => e.name === 'zombie' && e.position.distanceTo(c.bot.entity.position) < 24);
  await waitFor(() => zombies().length === 4, 5000);
  const t0 = Date.now();
  let low = c.bot.health;
  const watch = setInterval(() => {
    if (c.bot.health > 0) low = Math.min(low, c.bot.health);
  }, 50);
  await waitFor(() => died || c.host.deaths.length > 0 || zombies().length === 0, 60_000);
  clearInterval(watch);
  const secs = (Date.now() - t0) / 1000;
  await waitFor(() => !c.reflexes.busy, 5000);
  c.bot.removeListener('death', onDeath);
  const left = zombies().length;
  const alive = !died && c.bot.health > 0 && c.host.deaths.length === 0;
  const notes = c.reflexes.history.filter((h) => ['hide', 'fight', 'flee', 'raise-pillar', 'eat'].includes(h.name) && (h.note ?? h.error)).map((h) => `${h.name}: ${h.note ?? h.error}`);
  cmd(`kill @e[type=zombie,x=${CX},y=${P},z=${CZ},distance=..40]`);
  return {
    ok: alive && left === 0,
    detail: `${notes.join(' / ')} | health ${h0.toFixed(2)}→${alive ? c.bot.health.toFixed(1) : 'dead'}, lowest ${low.toFixed(1)}, ${4 - left} of 4 killed in ${secs.toFixed(0)} s`,
  };
}

async function zombieTunnel(c: Ctx): Promise<Check> {
  // Side run 17's first death: in its own branch tunnel at y -54, one wide and two high with its dead
  // end 5 blocks behind, zombies from a dungeon's cage came along it from the cave in front, two at a
  // time. With an iron sword, a shield, an iron chestplate and boots, it was hit from 19 health to 6 in
  // 8 s while it killed one, ran at 6 into the dead end and died there.
  cmd(`fill ${CX - 2} ${P + 1} ${CZ - 6} ${CX + 2} ${P + 4} ${CZ + 14} stone`);
  cmd(`fill ${CX} ${P + 1} ${CZ - 4} ${CX} ${P + 2} ${CZ + 9} air`);
  // The cave the tunnel opens into, 3 across, where the zombies come from.
  cmd(`fill ${CX - 1} ${P + 1} ${CZ + 10} ${CX + 1} ${P + 3} ${CZ + 13} air`);
  cmd(`effect give ${c.name} hunger 10 255 true`);
  await waitFor(() => c.bot.food <= 17, 10_000);
  cmd(`effect clear ${c.name} hunger`);
  cmd(`damage ${c.name} 1 minecraft:generic`);
  for (const item of ['iron_sword', 'cooked_chicken 3', 'cobbled_deepslate 64']) cmd(`give ${c.name} ${item}`);
  await waitFor(() => c.bot.health <= 19.1 && countItem(c.bot, 'cobbled_deepslate') === 64, 3000);
  for (const [slot, item] of [['chest', 'iron_chestplate'], ['feet', 'iron_boots'], ['offhand', 'shield']]) {
    cmd(`item replace entity ${c.name} ${slot === 'offhand' ? 'weapon.offhand' : `armor.${slot}`} with ${item}`);
  }
  await sleep(500);
  const h0 = c.bot.health;
  let died = false;
  const onDeath = () => {
    died = true;
  };
  c.bot.on('death', onDeath);
  const zombies = () => Object.values(c.bot.entities).filter((e) => e.name === 'zombie' && e.position.distanceTo(c.bot.entity.position) < 24);
  // Two in the tunnel 6 and 7 blocks in front, then two more from the cave 6 s later.
  for (const dz of [6.5, 7.5]) cmd(`summon zombie ${CX + 0.5} ${P + 1} ${CZ + dz} {IsBaby:0b}`);
  await waitFor(() => zombies().length === 2, 5000);
  const t0 = Date.now();
  let low = c.bot.health;
  const watch = setInterval(() => {
    if (c.bot.health > 0) low = Math.min(low, c.bot.health);
  }, 50);
  await waitFor(() => died, 6000);
  if (!died) for (const dx of [-0.5, 1.5]) cmd(`summon zombie ${CX + dx} ${P + 1} ${CZ + 12.5} {IsBaby:0b}`);
  await sleep(1500);
  await waitFor(() => died || c.host.deaths.length > 0 || zombies().length === 0, 60_000);
  clearInterval(watch);
  const secs = (Date.now() - t0) / 1000;
  await waitFor(() => !c.reflexes.busy, 5000);
  c.bot.removeListener('death', onDeath);
  const left = zombies().length;
  const alive = !died && c.bot.health > 0 && c.host.deaths.length === 0;
  const notes = c.reflexes.history.filter((h) => ['hide', 'fight', 'flee', 'raise-pillar', 'eat'].includes(h.name) && (h.note ?? h.error)).map((h) => `${h.name}: ${h.note ?? h.error}`);
  cmd(`kill @e[type=zombie,x=${CX},y=${P},z=${CZ},distance=..40]`);
  // Alive with the four dead, never under 10: the fight itself, not a run or a hide at the end.
  return {
    ok: alive && left === 0 && low >= 10,
    detail: `${notes.join(' / ')} | health ${h0.toFixed(2)}→${alive ? c.bot.health.toFixed(1) : 'dead'}, lowest ${low.toFixed(1)}, ${4 - left} of 4 killed in ${secs.toFixed(0)} s`,
  };
}

async function lakeOverhang(c: Ctx, drowned: boolean): Promise<Check> {
  // Recording 28's death: at the bottom of a lake, under a rock roof that leaves the water 2 deep,
  // with the open surface 5 blocks off and a ledge hanging into the way. Pushing straight at the
  // surface pinned it under the roof until it drowned; it has to swim the way out, under the ledge.
  const x0 = CX - 20;
  const y0 = P + 12;
  const z0 = CZ + 14;
  cmd(`fill ${x0 - 1} ${y0} ${z0 - 3} ${x0 + 10} ${y0 + 5} ${z0 + 3} stone`);
  cmd(`fill ${x0} ${y0 + 1} ${z0 - 2} ${x0 + 9} ${y0 + 4} ${z0 + 2} water`);
  cmd(`fill ${x0} ${y0 + 3} ${z0 - 2} ${x0 + 5} ${y0 + 4} ${z0 + 2} stone`);
  cmd(`fill ${x0 + 5} ${y0 + 2} ${z0} ${x0 + 5} ${y0 + 2} ${z0 + 1} stone`);
  // Open sky over the rest, with low banks to climb out onto.
  cmd(`fill ${x0 + 6} ${y0 + 5} ${z0 - 3} ${x0 + 10} ${y0 + 5} ${z0 + 3} air`);
  await sleep(700);
  let minAir = 20;
  const watch = setInterval(() => (minAir = Math.min(minAir, readAir(c.bot))), 100);
  try {
    const action = await c.host.startAction();
    await tp(c, x0 + 1.5, y0 + 1, z0 + 0.5);
    if (drowned) cmd(`summon drowned ${x0 + 3} ${y0 + 1} ${z0 - 1}`);
    const reason = await Promise.race([action.interrupted, sleep(40_000).then(() => '')]);
    action.stop();
    await waitFor(() => !c.reflexes.busy && c.reflexes.history.some((h) => h.name === 'surface'), 40_000);
    await sleep(1500); // a death is only recorded a moment after it happens
    const h = c.reflexes.history.find((x) => x.name === 'surface');
    const p = c.bot.entity.position.clone();
    // With the drowned, the fight reflex may take over first, and its hits cost health.
    const alive = c.host.deaths.length === 0 && c.bot.health >= (drowned ? 8 : 14) && !headUnderWater(c.bot);
    return {
      ok: alive && (drowned || /air/.test(reason)),
      detail: `interrupt="${reason}" | ${h?.note ?? h?.error ?? 'nothing'} | health ${c.bot.health} air low ${minAir} | at ${p.floored()}`,
    };
  } finally {
    clearInterval(watch);
    await tp(c, CX + 0.5, P + 1, CZ + 0.5);
    cmd(`fill ${x0 - 1} ${y0} ${z0 - 3} ${x0 + 10} ${y0 + 6} ${z0 + 3} air`);
    if (drowned) cmd('kill @e[type=drowned]');
  }
}

async function slipCase(c: Ctx, hole: boolean, via: 'slipAway' | 'explore' = 'slipAway', hurt = 0): Promise<Check> {
  // Walled in by a crowd of blazes (no AI) on a fortress floor against a face of netherrack, or dug
  // in from them into netherrack, healed: the blaze code tunnels off into the rock away from them,
  // the way in closed behind it. A stage bot came out of its walls, then out of a hole, to 7 blazes
  // and a skeleton instead, ran into wither skeletons, and died.
  const y = P + 38;
  const x = CX + 14;
  const z = CZ + 30;
  cmd(`fill ${x - 10} ${y} ${z - 10} ${x + 30} ${y} ${z + 10} nether_bricks`);
  // In the hole case the floor is netherrack four deep, to dig in and tunnel off through.
  if (hole) cmd(`fill ${x - 10} ${y - 5} ${z - 10} ${x + 30} ${y} ${z + 10} netherrack`);
  cmd(`fill ${x + 2} ${y + 1} ${z - 4} ${x + 30} ${y + 4} ${z + 4} netherrack`);
  for (const item of ['iron_sword', 'shield', 'cooked_beef 16', 'netherrack 32', 'diamond_pickaxe']) cmd(`give ${c.name} ${item}`);
  for (const [slot, item] of [['head', 'iron_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
    cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
  }
  await waitFor(() => countItem(c.bot, 'netherrack') === 32, 3000);
  // A step off the rock face, so the walls go up all round (the east one against the rock).
  await tp(c, x + 0.5, y + 1, z + 0.5);
  await sleep(500);
  // Three first: with four or more and no bow the hide runs rather than walls in (ten blocks take ten
  // seconds). Two more once the walls are up, as more come from a spawner. Hurt, as side run 10's bot
  // was: live blazes, shooting at the walls, as there.
  const blaze = ([dx, dy, dz]: readonly [number, number, number]) => cmd(`summon blaze ${x + dx} ${y + dy} ${z + dz}${hurt ? '' : ' {NoAI:1b}'}`);
  for (const at of [[-6, 4, -4], [-7, 3, 3], [-5, 5, 0]] as const) blaze(at);
  const walled = await waitFor(() => c.reflexes.sheltered?.type === (hole ? 'hole' : 'box'), 12_000);
  for (const at of [[-8, 4, 6], [-4, 3, -7]] as const) blaze(at);
  await waitFor(() => Object.values(c.bot.entities).filter((e) => e.name === 'blaze').length >= 5, 3000);
  if (!walled) {
    const r = c.reflexes as unknown as { threatsNow(): Array<{ name: string; dist: number; visible: boolean; engage: boolean }>; hidePlan(h?: boolean, b?: boolean): { type: string } | undefined };
    log.info(`  not walled: threats ${r.threatsNow().map((t) => `${t.name}@${t.dist.toFixed(1)}${t.visible ? '' : '?'}${t.engage ? '!' : ''}`).join(',')}; plan ${r.hidePlan(false, false)?.type ?? 'none'}; seen ${Object.values(c.bot.entities).filter((e) => e.name === 'blaze').length} blazes`);
  }
  await waitFor(() => !c.reflexes.busy, 8000);
  // Down to flee's low health in the walls first (side run 10: 11 health, alight, 6 blazes round).
  if (hurt) {
    cmd(`damage ${c.name} ${hurt} minecraft:generic`);
    await waitFor(() => c.bot.health <= 20 - hurt + 0.5, 3000);
    await sleep(1500);
  }
  const start = c.bot.entity.position.clone();
  const ctx = (signal: AbortSignal, ms: number): SkillContext => ({ bot: c.bot, mcData: c.mcData, signal, deadline: Date.now() + ms, log: (m) => log.info(`  ${m}`) });
  const action = await c.host.startAction();
  let went = 0;
  let err = '';
  const ac = new AbortController();
  void action.interrupted.then(() => ac.abort());
  try {
    if (via === 'explore') {
      // The rethink's stand-in ("move on"): side run 2's bot walked out of its hole into 13 blazes.
      const r = await explore(ctx(ac.signal, 60_000), 'random', 32);
      log.info(`  explore: ${r}`);
      went = Number(/Tunnelled (\d+)/.exec(r)?.[1] ?? 0);
    } else went = await slipAway(ctx(ac.signal, 60_000), 16);
  } catch (e) {
    err = (e as Error).message;
  } finally {
    action.stop();
  }
  const reason = c.host.interrupts.at(-1) ?? '';
  const p = c.bot.entity.position.clone();
  // The cell the tunnel's third step left behind it, at the feet: two east of where the bot stood.
  const sealed = !['air', 'cave_air'].includes(c.bot.blockAt(start.floored().offset(2, 0, 0))?.name ?? 'air');
  const notes = c.reflexes.history.map((h) => `${h.name}: ${(h.note ?? h.error ?? '').slice(0, 80)}`);
  cmd(`kill @e[type=blaze,x=${x},y=${y},z=${z},distance=..40]`);
  await tp(c, CX + 0.5, P + 1, CZ + 0.5);
  cmd(`fill ${x - 10} ${y - 5} ${z - 10} ${x + 30} ${y + 8} ${z + 10} air`);
  return {
    ok: walled && went >= 12 && !reason && c.bot.health > 0,
    detail: `${notes.join(' / ')} | walled ${walled}; went ${went} from ${start.floored()} to ${p.floored()}${err ? `, error "${err}"` : ''}; interrupt "${reason}"; way in closed ${sealed} | health ${c.bot.health.toFixed(1)}`,
  };
}

/**
 * Recording 71's last hole: dug in by the reflexes from 3 live blazes, down to 2 health, nothing to
 * eat (so no getting it back), then the code that sent it back for food runs: travelTo a place 44
 * blocks south at the far end of a ridge of rock, as to its portal. Its walk set off up out of the
 * hole among them, and a blaze killed it 6 s later. Here the floor is netherrack 5 deep and the ridge
 * runs along beside the open floor, so there is rock to go through and an open floor to walk along.
 * It has to get away and on through the rock, alive, with no reflex having to take over.
 */
async function lowCrowdTravel(c: Ctx): Promise<Check> {
  const y = P + 38;
  const x = CX + 14;
  const z = CZ + 30;
  cmd(`fill ${x - 10} ${y - 5} ${z - 10} ${x + 30} ${y} ${z + 50} netherrack`);
  cmd(`fill ${x + 2} ${y + 1} ${z - 4} ${x + 30} ${y + 5} ${z + 50} netherrack`);
  for (const item of ['iron_sword', 'shield', 'netherrack 32', 'diamond_pickaxe']) cmd(`give ${c.name} ${item}`);
  // As recording 71's bot: its chestplate lost when it burned to death earlier.
  for (const [slot, item] of [['head', 'golden_helmet'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
    cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
  }
  await waitFor(() => countItem(c.bot, 'netherrack') === 32, 3000);
  await tp(c, x + 0.5, y + 1, z + 0.5);
  await sleep(500);
  for (const [dx, dy, dz] of [[-6, 4, -4], [-7, 3, 3], [-5, 5, 0]] as const) cmd(`summon blaze ${x + dx} ${y + dy} ${z + dz}`);
  const dug = await waitFor(() => c.reflexes.sheltered?.type === 'hole', 15_000);
  await waitFor(() => !c.reflexes.busy, 8000);
  // Nothing to eat: hunger drains food to nothing (no healing back), then down to 2 health.
  cmd(`effect give ${c.name} minecraft:hunger 4 255`);
  await waitFor(() => c.bot.food <= 0, 6000);
  cmd(`effect clear ${c.name} minecraft:hunger`);
  if (c.bot.health > 2.5) cmd(`damage ${c.name} ${(c.bot.health - 2).toFixed(1)} minecraft:starve`);
  await waitFor(() => c.bot.health <= 2.5, 3000);
  await sleep(1000);
  const h0 = c.bot.health;
  const start = c.bot.entity.position.clone();
  const blazes = Object.values(c.bot.entities).filter((e) => e.name === 'blaze').length;
  const action = await c.host.startAction();
  const ac = new AbortController();
  void action.interrupted.then(() => ac.abort());
  let note = '';
  try {
    const ctx: SkillContext = { bot: c.bot, mcData: c.mcData, signal: ac.signal, deadline: Date.now() + 60_000, log: (m) => log.info(`  ${m}`) };
    note = await travelTo(ctx, x + 4, y + 1, z + 44);
  } catch (e) {
    note = `error "${(e as Error).message}"`;
  } finally {
    action.stop();
  }
  const reason = c.host.interrupts.at(-1) ?? '';
  const p = c.bot.entity.position.clone();
  const went = Math.round(p.distanceTo(start));
  const alive = c.bot.health > 0 && c.host.deaths.length === 0;
  const notes = c.reflexes.history.map((h) => `${h.name}: ${(h.note ?? h.error ?? '').slice(0, 80)}`);
  cmd(`kill @e[type=blaze,x=${x},y=${y},z=${z},distance=..60]`);
  if (alive) await tp(c, CX + 0.5, P + 1, CZ + 0.5);
  cmd(`fill ${x - 10} ${y - 5} ${z - 10} ${x + 30} ${y + 8} ${z + 50} air`);
  return {
    ok: dug && alive && went >= 8 && !reason,
    detail: `${notes.join(' / ')} | dug in ${dug}; ${blazes} blazes; health ${h0.toFixed(1)}, food ${c.bot.food}; travelTo: "${note.slice(0, 160)}" | went ${went} from ${start.floored()} to ${p.floored()}; interrupt "${reason}" | health ${c.bot.health.toFixed(1)}`,
  };
}

/** See 'string-hunt': getString at night against a spider 25 blocks off (and a skeleton by it). */
async function stringHunt(c: Ctx, skeleton: boolean): Promise<Check> {
  cmd('time set 18000');
  cmd(`clear ${c.name} string`);
  cmd(`give ${c.name} stone_sword`);
  await sleep(500);
  const h0 = c.bot.health;
  let low = h0;
  let bites = 0;
  let swings = 0;
  const onHurt = (e: { name?: string; id: number }) => {
    if (e.id === c.bot.entity.id) bites++;
    else if (e.name === 'spider' || e.name === 'skeleton') swings++;
  };
  c.bot.on('entityHurt', onHurt);
  const watch = setInterval(() => {
    if (c.bot.health > 0) low = Math.min(low, c.bot.health);
  }, 50);
  cmd(`summon spider ${CX + 0.5} ${P + 1} ${CZ - 24.5} {PersistenceRequired:1b}`);
  if (skeleton) cmd(`summon skeleton ${CX + 3.5} ${P + 1} ${CZ - 24.5} {PersistenceRequired:1b,HandItems:[{id:"minecraft:bow",count:1}]}`);
  await waitFor(() => Object.values(c.bot.entities).some((e) => e.name === 'spider'), 5000);
  const t0 = Date.now();
  const action = await c.host.startAction();
  const ac = new AbortController();
  void action.interrupted.then(() => ac.abort());
  let note = '';
  try {
    const ctx: SkillContext = { bot: c.bot, mcData: c.mcData, signal: ac.signal, deadline: Date.now() + 60_000, log: (m) => log.info(`  ${m}`) };
    note = await getString(ctx, 1);
  } catch (e) {
    note = `error "${(e as Error).message}"`;
  } finally {
    action.stop();
  }
  const reason = c.host.interrupts.at(-1) ?? '';
  // Whatever the code left: the reflexes see off the rest (or not) before the count ends.
  await waitFor(() => !Object.values(c.bot.entities).some((e) => (e.name === 'spider' || e.name === 'skeleton') && e.position.distanceTo(c.bot.entity.position) < 16) || c.host.deaths.length > 0, 20_000);
  await waitFor(() => !c.reflexes.busy, 5000);
  clearInterval(watch);
  c.bot.removeListener('entityHurt', onHurt);
  const secs = ((Date.now() - t0) / 1000).toFixed(0);
  const alive = c.bot.health > 0 && c.host.deaths.length === 0;
  const spider = Object.values(c.bot.entities).some((e) => e.name === 'spider');
  const notes = c.reflexes.history.filter((h) => ['fight', 'flee', 'hide', 'eat'].includes(h.name)).map((h) => `${h.name}: ${(h.note ?? h.error ?? '').slice(0, 80)}`);
  cmd(`kill @e[type=spider,x=${CX},y=${P},z=${CZ},distance=..60]`);
  cmd(`kill @e[type=skeleton,x=${CX},y=${P},z=${CZ},distance=..60]`);
  cmd('time set 6000');
  return {
    ok: alive && !spider && low >= 10,
    detail: `getString: "${note.slice(0, 120)}" interrupt "${reason}" | ${notes.join(' / ') || 'no reflex'} | bitten/shot ${bites} times, ${swings} hits landed; health ${h0.toFixed(1)}, lowest ${low.toFixed(1)}, ${alive ? `now ${c.bot.health.toFixed(1)}` : 'dead'}; spider ${spider ? 'still there' : 'gone'} after ${secs} s`,
  };
}

/**
 * See 'string-hunt-bitten': getString's own fight is on a spider it cannot get at (in a glass cage 8
 * blocks off) when a zombie comes up behind the bot and bites.
 */
async function stringHuntBitten(c: Ctx): Promise<Check> {
  cmd('time set 18000');
  cmd(`clear ${c.name} string`);
  cmd(`give ${c.name} stone_sword`);
  const box = `${CX - 2} ${P + 1} ${CZ - 10} ${CX + 2} ${P + 4} ${CZ - 6}`;
  cmd(`fill ${box} glass hollow`);
  await sleep(500);
  const h0 = c.bot.health;
  let low = h0;
  let bites = 0;
  let firstBite = 0;
  let reflexAt = 0;
  const onHurt = (e: { id: number }) => {
    if (e.id !== c.bot.entity.id) return;
    bites++;
    if (!firstBite) firstBite = Date.now();
  };
  c.bot.on('entityHurt', onHurt);
  const watch = setInterval(() => {
    if (c.bot.health > 0) low = Math.min(low, c.bot.health);
    if (!reflexAt && c.reflexes.busy) reflexAt = Date.now();
  }, 50);
  cmd(`summon spider ${CX + 0.5} ${P + 2} ${CZ - 7.5} {PersistenceRequired:1b}`);
  await waitFor(() => Object.values(c.bot.entities).some((e) => e.name === 'spider'), 5000);
  const zombie = () => Object.values(c.bot.entities).find((e) => e.name === 'zombie' && e.position.distanceTo(c.bot.entity.position) < 40);
  const t0 = Date.now();
  const action = await c.host.startAction();
  const ac = new AbortController();
  void action.interrupted.then(() => ac.abort());
  // The zombie only once the hunt's own fight is on (pvp has a target), so the reflexes do not meet it first.
  const pvpOn = () => Boolean((c.bot as unknown as { pvp?: { target?: unknown } }).pvp?.target);
  void waitFor(pvpOn, 15_000).then(() => cmd(`summon zombie ${CX + 0.5} ${P + 1} ${CZ + 12.5} {PersistenceRequired:1b}`));
  let note = '';
  try {
    const ctx: SkillContext = { bot: c.bot, mcData: c.mcData, signal: ac.signal, deadline: Date.now() + 60_000, log: (m) => log.info(`  ${m}`) };
    note = await getString(ctx, 1);
  } catch (e) {
    note = `error "${(e as Error).message}"`;
  } finally {
    action.stop();
  }
  const reason = c.host.interrupts.at(-1) ?? '';
  await waitFor(() => !zombie() || c.host.deaths.length > 0, 20_000);
  await waitFor(() => !c.reflexes.busy, 5000);
  clearInterval(watch);
  c.bot.removeListener('entityHurt', onHurt);
  const secs = ((Date.now() - t0) / 1000).toFixed(0);
  const alive = c.bot.health > 0 && c.host.deaths.length === 0;
  const left = Boolean(zombie());
  const notes = c.reflexes.history.filter((h) => ['fight', 'flee', 'hide', 'eat'].includes(h.name)).map((h) => `${h.name}: ${(h.note ?? h.error ?? '').slice(0, 80)}`);
  cmd(`kill @e[type=spider,x=${CX},y=${P},z=${CZ},distance=..60]`);
  cmd(`kill @e[type=zombie,x=${CX},y=${P},z=${CZ},distance=..60]`);
  cmd(`fill ${box} air`);
  cmd('time set 6000');
  const after = firstBite && reflexAt >= firstBite ? `${((reflexAt - firstBite) / 1000).toFixed(1)} s after the first bite` : reflexAt ? 'before any bite' : 'never';
  // A reflex within 2 s of the first bite (or before it), as a player turns on what bites them.
  const quick = reflexAt > 0 && (!firstBite || reflexAt - firstBite <= 2000);
  return {
    ok: alive && !left && low >= 12 && quick,
    detail: `getString: "${note.slice(0, 100)}" interrupt "${reason}" | ${notes.join(' / ') || 'no reflex'} | reflex ${after}; bitten ${bites} times; health ${h0.toFixed(1)}, lowest ${low.toFixed(1)}, ${alive ? `now ${c.bot.health.toFixed(1)}` : 'dead'}; zombie ${left ? 'still there' : 'gone'} after ${secs} s`,
  };
}

/**
 * Side run 13's last death: a blaze's fire under the bot as three blazes shot at it. The hide reflex,
 * which outranks leave-fire, walled it in where it stood, in the fire, and it burned from 11 health to
 * dead inside its walls in 4 s. It stood on soul sand, in soul fire, where leave-fire never saw the
 * fire at all (see fireAround). Here: a floor of nether bricks with netherrack (or soul sand) in the
 * middle, where fire (soul fire) never goes out, and at once fire in the bot's cell and three blazes
 * (no AI) in sight. Measured: time spent in a fire block until 3 s after the walls are up; the walls
 * must go up out of the fire.
 */
async function wallOnFire(c: Ctx, soul: boolean): Promise<Check> {
  const y = P + 20;
  const x = CX + 12;
  const z = CZ + 12;
  cmd(`fill ${x - 3} ${y} ${z - 3} ${x + 3} ${y} ${z + 3} nether_bricks`);
  cmd(`setblock ${x} ${y} ${z} ${soul ? 'soul_sand' : 'netherrack'}`);
  cmd(`give ${c.name} iron_sword`);
  cmd(`give ${c.name} netherrack 32`);
  cmd(`give ${c.name} cooked_beef 8`);
  await waitFor(() => countItem(c.bot, 'netherrack') >= 32, 3000);
  await sleep(700);
  await tp(c, x + 0.5, y + 1, z + 0.5);
  await sleep(1500);
  const h0 = c.bot.health;
  for (const [dx, dz] of [[7, 2], [-7, -2], [2, 8]]) cmd(`summon blaze ${x + dx + 0.5} ${y + 3} ${z + dz + 0.5} {NoAI:1b}`);
  cmd(`setblock ${x} ${y + 1} ${z} ${soul ? 'soul_fire' : 'fire'}`);
  // In the fire, by the server's own account: the fire block in a cell the bot's body is in.
  const fireCell = new Vec3(x, y + 1, z);
  const inCell = () => {
    const p = c.bot.entity.position;
    return Math.abs(p.x - (x + 0.5)) < 0.8 && Math.abs(p.z - (z + 0.5)) < 0.8 && p.y < y + 2 && p.y + 1.8 > y + 1 && /fire/.test(c.bot.blockAt(fireCell)?.name ?? '');
  };
  let inFire = 0;
  let low = h0;
  const watch = setInterval(() => {
    if (inCell()) inFire += 100;
    low = Math.min(low, c.bot.health);
  }, 100);
  try {
    const lit = await waitFor(() => /fire/.test(c.bot.blockAt(fireCell)?.name ?? ''), 3000);
    const walled = await waitFor(() => ['box', 'hole', 'pillar'].includes(c.reflexes.sheltered?.type ?? '') && !c.reflexes.busy, 20_000);
    await sleep(3000);
    clearInterval(watch);
    const alive = c.bot.health > 0 && c.host.deaths.length === 0;
    const sh = c.reflexes.sheltered;
    const fireNow = inCell();
    const notes = c.reflexes.history.map((h) => `${h.name}: ${(h.note ?? h.error ?? '').slice(0, 70)}`);
    return {
      ok: lit && walled && alive && !fireNow && inFire <= 1500,
      detail: `${notes.slice(-4).join(' / ')} | fire seen ${lit}, now ${c.bot.blockAt(fireCell)?.name}; ${sh?.type ?? 'no shelter'} at ${sh?.origin ?? '-'} (fire cell ${fireCell}); ${(inFire / 1000).toFixed(1)} s in the fire, in it now ${fireNow} | health ${h0} → low ${low.toFixed(1)} → ${c.bot.health.toFixed(1)}`,
    };
  } finally {
    clearInterval(watch);
    cmd(`kill @e[type=blaze,x=${x},y=${y},z=${z},distance=..40]`);
    await tp(c, CX + 0.5, P + 1, CZ + 0.5);
    cmd(`fill ${x - 3} ${y} ${z - 3} ${x + 3} ${y + 4} ${z + 3} air`);
  }
}

/**
 * Recording 86's walls in a fortress: walled in by the reflexes on a floor of nether bricks with air
 * under it (no rock to tunnel off through), a crowd about to the north (four wither skeletons and a
 * blaze, no AI), netherrack to build with, and then sent back to its portal, far off to the north
 * past them. It boxes a covered way off south from them, and the way on must then go round them, not
 * back along that covered way and through them: recording 86's bot did, met one 3 blocks off 6 blocks
 * from where they had been, and was dead 15 s later among six. Measured: how near the bot came to the
 * crowd's middle during travelTo once it had got 18 blocks off it (it must stay 14 or more off).
 */
async function crowdRound(c: Ctx): Promise<Check> {
  const x = 7600;
  const y = 100;
  const z = 7200;
  const nether = (s: string) => cmd(`execute in minecraft:the_nether run ${s}`);
  nether(`forceload add ${x - 48} ${z - 32} ${x + 48} ${z + 90}`);
  // A shell of netherrack round a hall 79 wide, 20 high and 103 long, lit, with a floor of nether
  // bricks one thick across it 9 blocks over its bottom (in slabs: one fill may change at most 32768).
  // Wide enough for a way round the crowd inside it.
  for (let z0 = z - 22; z0 <= z + 82; z0 += 15) nether(`fill ${x - 40} ${y - 10} ${z0} ${x + 40} ${y + 12} ${Math.min(z0 + 14, z + 82)} netherrack`);
  for (let z0 = z - 21; z0 <= z + 81; z0 += 19) nether(`fill ${x - 39} ${y - 9} ${z0} ${x + 39} ${y + 11} ${Math.min(z0 + 18, z + 81)} air`);
  nether(`fill ${x - 39} ${y + 11} ${z - 21} ${x + 39} ${y + 11} ${z + 81} light[level=15]`);
  nether(`fill ${x - 39} ${y - 9} ${z - 21} ${x + 39} ${y - 9} ${z + 81} light[level=15]`);
  nether(`fill ${x - 38} ${y} ${z - 20} ${x + 38} ${y} ${z + 80} nether_bricks`);
  nether(`kill @e[type=!player,x=${x},y=${y},z=${z + 30},distance=..90]`);
  for (const item of ['iron_sword', 'shield', 'netherrack 64', 'cobbled_deepslate 32', 'diamond_pickaxe', 'cooked_beef 8']) cmd(`give ${c.name} ${item}`);
  for (const [slot, item] of [['head', 'golden_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
    cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
  }
  await waitFor(() => countItem(c.bot, 'netherrack') === 64 && countItem(c.bot, 'cobbled_deepslate') === 32, 3000);
  const moved = once(c.bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  nether(`tp ${c.name} ${x + 0.5} ${y + 1} ${z + 0.5}`);
  await Promise.race([moved, sleep(5000)]);
  await waitFor(() => /nether/.test(String(c.bot.game?.dimension ?? '')), 10_000);
  await c.bot.waitForChunksToLoad();
  await sleep(1500);
  const mobs = () => Object.values(c.bot.entities).filter((e) => e.name === 'wither_skeleton' || e.name === 'blaze');
  // Three blazes first, for the reflexes to wall in (walkers on it would have them build up out of
  // reach; fewer blazes at full health, and they stand). Then the walkers, and two of the blazes go:
  // a crowd of walkers and one blaze, as recording 86's was of wither skeletons and a magma cube.
  for (const [dx, dy, dz, tag] of [[-3, 5, 8, 'cr_go'], [3, 6, 9, 'cr_stay'], [0, 7, 7, 'cr_go']] as const) {
    nether(`summon blaze ${x + dx + 0.5} ${y + dy} ${z + dz + 0.5} {NoAI:1b,Tags:["${tag}"]}`);
  }
  const walled = await waitFor(() => ['box', 'hole'].includes(c.reflexes.sheltered?.type ?? ''), 20_000);
  await waitFor(() => !c.reflexes.busy, 8000);
  for (const [dx, dz] of [[-2, 10], [2, 10], [0, 12], [-1, 13]]) nether(`summon wither_skeleton ${x + dx + 0.5} ${y + 1} ${z + dz + 0.5} {NoAI:1b}`);
  nether(`kill @e[tag=cr_go]`);
  const seen = await waitFor(() => mobs().length === 5, 5000);
  const crowd = new Vec3(x + 0.5, y + 2, z + 10.5);
  await sleep(1000);
  await waitFor(() => !c.reflexes.busy, 8000);
  const start = c.bot.entity.position.clone();
  let near = Infinity;
  let out = false;
  const action = await c.host.startAction();
  const ac = new AbortController();
  void action.interrupted.then(() => ac.abort());
  const watch = setInterval(() => {
    // Once away from the crowd (18 blocks or more from it, out of the walls and along its way out).
    if (!out && c.bot.entity.position.distanceTo(crowd) >= 18) out = true;
    if (out) near = Math.min(near, c.bot.entity.position.distanceTo(crowd));
  }, 200);
  let note = '';
  try {
    const ctx: SkillContext = { bot: c.bot, mcData: c.mcData, signal: ac.signal, deadline: Date.now() + 150_000, log: (m) => log.info(`  ${m}`) };
    note = await travelTo(ctx, x + 0.5, y + 1, z + 72.5);
  } catch (e) {
    note = `error "${(e as Error).message}"`;
  } finally {
    clearInterval(watch);
    action.stop();
  }
  const reason = c.host.interrupts.at(-1) ?? '';
  const p = c.bot.entity.position.clone();
  const alive = c.bot.health > 0 && c.host.deaths.length === 0;
  const notes = c.reflexes.history.map((h) => `${h.name}: ${(h.note ?? h.error ?? '').slice(0, 80)}`);
  nether(`kill @e[type=!player,x=${x},y=${y},z=${z + 30},distance=..90]`);
  nether(`forceload remove ${x - 48} ${z - 32} ${x + 48} ${z + 90}`);
  return {
    ok: seen && walled && alive && out && near >= 14,
    detail: `${notes.slice(-6).join(' / ')} | walled ${walled}; travelTo: "${note.slice(0, 200)}" | nearest the crowd once 18 off ${near.toFixed(1)}, from ${start.floored()} to ${p.floored()} (${Math.round(p.z - z)} of 72 north); interrupt "${reason}" | health ${c.bot.health.toFixed(1)}`,
  };
}

/**
 * Recording 66's hole: dug in 3 deep, by the reflexes, into a block of nether bricks under a blaze
 * spawner at the end of a fortress bridge (open air under it and to every side but along the bridge,
 * so no rock to tunnel off into), a crowd of blazes (no AI) about, 126 blocks in the bag. Then the
 * code that sent it back for food runs (leaveCrowdUnderCover, travelTo's first step). It stayed in
 * that hole turn after turn while the blazes went from 7 to 11. It has to box its way out along the
 * bridge, out of the spawner's range.
 */
async function coveredHole(c: Ctx): Promise<Check> {
  const y = P + 40;
  const x = CX - 30;
  const z = CZ - 30;
  // The bridge: a deck 5 wide running east with a wall one high along each side.
  cmd(`fill ${x} ${y} ${z - 2} ${x + 40} ${y} ${z + 2} nether_bricks`);
  cmd(`fill ${x} ${y + 1} ${z - 2} ${x + 40} ${y + 1} ${z - 2} nether_bricks`);
  cmd(`fill ${x} ${y + 1} ${z + 2} ${x + 40} ${y + 1} ${z + 2} nether_bricks`);
  // At its west end, the block of bricks under the spawner, 3 high over the deck.
  cmd(`fill ${x} ${y + 1} ${z - 2} ${x + 6} ${y + 3} ${z + 2} nether_bricks`);
  cmd(`setblock ${x + 2} ${y + 4} ${z} spawner`);
  for (const item of ['iron_sword', 'shield', 'netherrack 64', 'cobbled_deepslate 62', 'diamond_pickaxe']) cmd(`give ${c.name} ${item}`);
  for (const [slot, item] of [['head', 'golden_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
    cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
  }
  await waitFor(() => countItem(c.bot, 'netherrack') === 64 && countItem(c.bot, 'cobbled_deepslate') === 62, 3000);
  // Where recording 66's bot dug in: beside the spawner, a row in from the south wall.
  await tp(c, x + 3.5, y + 4, z + 1.5);
  await sleep(500);
  const blaze = ([dx, dy, dz]: readonly [number, number, number]) => cmd(`summon blaze ${x + dx} ${y + dy} ${z + dz} {NoAI:1b}`);
  for (const at of [[-4, 6, -3], [-3, 7, 4], [1, 8, -6]] as const) blaze(at);
  const dug = await waitFor(() => c.reflexes.sheltered?.type === 'hole', 20_000);
  for (const at of [[-6, 5, 0], [4, 9, 6], [-2, 6, -7], [-5, 8, 5]] as const) blaze(at);
  await waitFor(() => Object.values(c.bot.entities).filter((e) => e.name === 'blaze').length >= 7, 3000);
  await waitFor(() => !c.reflexes.busy, 8000);
  const start = c.bot.entity.position.clone();
  const spawner = new Vec3(x + 2.5, y + 4.5, z + 0.5);
  const h0 = c.bot.health;
  const action = await c.host.startAction();
  const ac = new AbortController();
  void action.interrupted.then(() => ac.abort());
  let note = '';
  try {
    const ctx: SkillContext = { bot: c.bot, mcData: c.mcData, signal: ac.signal, deadline: Date.now() + 150_000, log: (m) => log.info(`  ${m}`) };
    const left = await leaveCrowdUnderCover(ctx);
    note = left ? `${left.note}${left.stayed ? ' (stayed)' : ''}` : 'no crowd';
  } catch (e) {
    note = `error "${(e as Error).message}"`;
  } finally {
    action.stop();
  }
  const reason = c.host.interrupts.at(-1) ?? '';
  const p = c.bot.entity.position.clone();
  const off = p.distanceTo(spawner);
  const notes = c.reflexes.history.map((h) => `${h.name}: ${(h.note ?? h.error ?? '').slice(0, 80)}`);
  cmd(`kill @e[type=blaze,x=${x},y=${y},z=${z},distance=..60]`);
  await tp(c, CX + 0.5, P + 1, CZ + 0.5);
  cmd(`fill ${x - 2} ${y - 1} ${z - 6} ${x + 42} ${y + 6} ${z + 6} air`);
  return {
    ok: dug && off >= 16 && c.host.deaths.length === 0 && c.bot.health >= h0 - 2,
    detail: `${notes.join(' / ')} | dug in ${dug} at ${start.floored()}; ${note.slice(0, 220)}; interrupt "${reason}" | ended at ${p.floored()}, ${off.toFixed(1)} blocks from the spawner | health ${h0}→${c.bot.health.toFixed(1)}`,
  };
}

/**
 * A bot in the open on a netherrack platform 5 wide, 26 blocks over lava, with a sword and no blocks
 * (no walls to put up), and a ghast that moves and shoots 22 blocks off: a player strikes its
 * fireballs back at it, and one that hits it kills it.
 */
async function ghastStrike(c: Ctx, guard: boolean): Promise<{ ok: boolean; detail: string }> {
  const x = 7700;
  const y = 100;
  const z = 7700;
  const nether = (s: string) => cmd(`execute in minecraft:the_nether run ${s}`);
  nether(`forceload add ${x - 28} ${z - 28} ${x + 28} ${z + 28}`);
  nether(`fill ${x - 24} ${y - 27} ${z - 24} ${x + 24} ${y - 27} ${z + 24} lava`);
  for (let y0 = y - 26; y0 <= y + 14; y0 += 10) nether(`fill ${x - 24} ${y0} ${z - 24} ${x + 24} ${Math.min(y + 14, y0 + 9)} ${z + 24} air`);
  nether(`fill ${x} ${y - 26} ${z} ${x} ${y - 2} ${z} netherrack`);
  nether(`fill ${x - 2} ${y - 1} ${z - 2} ${x + 2} ${y - 1} ${z + 2} netherrack`);
  nether(`kill @e[type=!player,x=${x},y=${y},z=${z},distance=..70]`);
  for (const item of ['iron_sword', 'cooked_beef 16']) cmd(`give ${c.name} ${item}`);
  for (const [slot, item] of [['head', 'golden_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
    cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
  }
  c.reflexes.fireballs.enabled = guard;
  await sleep(500);
  const moved = once(c.bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  nether(`tp ${c.name} ${x + 0.5} ${y} ${z + 0.5}`);
  await Promise.race([moved, sleep(5000)]);
  await waitFor(() => /nether/.test(String(c.bot.game?.dimension ?? '')), 10_000);
  await c.bot.waitForChunksToLoad();
  await sleep(1500);
  const h0 = c.bot.health;
  let low = c.bot.entity.position.y;
  const track = setInterval(() => (low = Math.min(low, c.bot.entity.position.y)), 50);
  let ghastDied = false;
  const onDead = (e: { name?: string }) => {
    if (e.name === 'ghast') ghastDied = true;
  };
  c.bot.on('entityDead', onDead as never);
  let shots = 0;
  const onSpawn = (e: { name?: string }) => {
    if (e.name === 'fireball') shots++;
  };
  c.bot.on('entitySpawn', onSpawn as never);
  const struck0 = c.reflexes.fireballs.struck;
  const turned0 = c.reflexes.fireballs.turned;
  const kills0 = c.reflexes.fireballs.kills;
  const t0 = Date.now();
  nether(`summon ghast ${x + 22} ${y + 4} ${z}`);
  await waitFor(() => ghastDied || c.host.deaths.length > 0, 60_000);
  const took = Math.round((Date.now() - t0) / 1000);
  await sleep(2000);
  clearInterval(track);
  c.bot.removeListener('entityDead', onDead as never);
  c.bot.removeListener('entitySpawn', onSpawn as never);
  c.reflexes.fireballs.enabled = true;
  const died = c.host.deaths.length > 0;
  const struck = c.reflexes.fireballs.struck - struck0;
  const turned = c.reflexes.fireballs.turned - turned0;
  const kills = c.reflexes.fireballs.kills - kills0;
  const h1 = c.bot.health;
  nether(`kill @e[type=!player,x=${x},y=${y},z=${z},distance=..70]`);
  nether(`forceload remove ${x - 28} ${z - 28} ${x + 28} ${z + 28}`);
  return {
    ok: guard ? ghastDied && !died : true,
    detail: `guard ${guard ? 'on' : 'off'}; ${shots} fireball(s) seen, ${struck} struck, ${turned} seen to turn; ghast ${ghastDied ? `killed after ${took} s${kills ? ' by its own fireball' : ''}` : 'alive after 60 s'}; ${died ? 'died' : `health ${h0.toFixed(0)} → ${h1.toFixed(1)}`}; lowest ${(low - y).toFixed(1)}`,
  };
}

/**
 * Walled in from three blazes (no AI) at full health with a bow and arrows, then walkers (no AI) put
 * down at [name, dx, dy, dz] from the walls, each on a block of its own when below. `open`: a window
 * fight should start within 30 s; else none in 20 s.
 */
async function windowWalker(c: Ctx, walkers: [string, number, number, number, string?][], open: boolean): Promise<Check> {
  const y = P + 50;
  const x = CX - 30;
  const z = CZ - 30;
  cmd(`fill ${x - 15} ${y - 6} ${z - 15} ${x + 15} ${y + 8} ${z + 15} air`);
  cmd(`fill ${x - 15} ${y} ${z - 15} ${x + 15} ${y} ${z + 15} nether_bricks`);
  for (const item of ['iron_sword', 'shield', 'cooked_beef 16', 'netherrack 32', 'bow', 'arrow 32']) cmd(`give ${c.name} ${item}`);
  for (const [slot, item] of [['head', 'iron_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
    cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
  }
  await waitFor(() => countItem(c.bot, 'netherrack') === 32 && countItem(c.bot, 'arrow') === 32, 3000);
  await tp(c, x + 0.5, y + 1, z + 0.5);
  await sleep(500);
  for (const [dx, dy, dz] of [[-6, 4, -4], [-7, 3, 3], [-5, 5, 0]] as const) cmd(`summon blaze ${x + dx} ${y + dy} ${z + dz} {NoAI:1b}`);
  const walled = await waitFor(() => c.reflexes.sheltered?.type === 'box', 12_000);
  await waitFor(() => !c.reflexes.busy, 8000);
  const start = c.reflexes.history.length;
  const o = c.reflexes.sheltered?.origin ?? new Vec3(x, y + 1, z);
  for (const [name, dx, dy, dz, nbt] of walkers) {
    if (dy < 0) {
      cmd(`fill ${o.x + dx - 1} ${o.y + dy - 1} ${o.z + dz - 1} ${o.x + dx + 1} ${o.y + dy - 1} ${o.z + dz + 1} nether_bricks`);
      cmd(`fill ${o.x + dx - 1} ${o.y + dy} ${o.z + dz - 1} ${o.x + dx + 1} ${o.y - 1} ${o.z + dz + 1} air`);
    }
    cmd(`summon ${name} ${o.x + dx + 0.5} ${o.y + dy} ${o.z + dz + 0.5} {NoAI:1b,PersistenceRequired:1b${nbt ? `,${nbt}` : ''}}`);
  }
  const seen = await waitFor(() => walkers.every(([name]) => Object.values(c.bot.entities).some((e) => e.name === name)), 4000);
  const t0 = Date.now();
  const fought = await waitFor(
    () => c.reflexes.busyWith === 'cover-fight' || c.reflexes.history.slice(start).some((h) => h.name === 'cover-fight'),
    open ? 30_000 : 20_000,
  );
  const took = (Date.now() - t0) / 1000;
  if (fought) await waitFor(() => c.reflexes.busyWith !== 'cover-fight', 30_000);
  const shots = 32 - countItem(c.bot, 'arrow');
  const blazes = Object.values(c.bot.entities).filter((e) => e.name === 'blaze' && e.position.distanceTo(c.bot.entity.position) < 16).length;
  const dists = walkers.map(([name]) => {
    const e = Object.values(c.bot.entities).find((m) => m.name === name);
    return `${name} ${e ? e.position.distanceTo(c.bot.entity.position).toFixed(1) : '?'}`;
  });
  const notes = c.reflexes.history.slice(start).map((h) => `${h.name}: ${(h.note ?? h.error ?? '').slice(0, 90)}`);
  for (const name of ['blaze', ...walkers.map((w) => w[0])]) cmd(`kill @e[type=${name},x=${x},y=${y},z=${z},distance=..40]`);
  await waitFor(() => !c.reflexes.busy, 15_000);
  await tp(c, CX + 0.5, P + 1, CZ + 0.5);
  cmd(`fill ${x - 15} ${y - 6} ${z - 15} ${x + 15} ${y + 8} ${z + 15} air`);
  return {
    ok: walled && seen && (open ? fought && shots > 0 : !fought) && c.host.deaths.length === 0,
    detail: `${notes.slice(-3).join(' / ')} | walled ${walled}; ${dists.join(', ')}; window fight ${fought ? `at ${took.toFixed(0)} s` : `none in ${open ? 30 : 20} s`}; ${shots} arrows shot, ${blazes} of 3 blazes left | health ${c.bot.health.toFixed(1)}`,
  };
}

/**
 * At full health on a nether-brick floor in the sky with a bow, 64 arrows and netherrack, eight
 * blazes (with their AI) round it 5 to 9 blocks off: it walls in from their fire, heals, and fights
 * from a window in the walls for 150 s from the first window fight. Passes with no death, 6 blazes
 * or more killed, and health never under 12 in those 150 s.
 */
async function windowCrowd(c: Ctx): Promise<Check> {
  const y = P + 50;
  const x = CX - 30;
  const z = CZ - 30;
  cmd(`fill ${x - 15} ${y - 6} ${z - 15} ${x + 15} ${y + 12} ${z + 15} air`);
  cmd(`fill ${x - 15} ${y} ${z - 15} ${x + 15} ${y} ${z + 15} nether_bricks`);
  for (const item of ['iron_sword', 'shield', 'cooked_beef 16', 'netherrack 64', 'bow', 'arrow 64']) cmd(`give ${c.name} ${item}`);
  for (const [slot, item] of [['head', 'iron_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
    cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
  }
  await waitFor(() => countItem(c.bot, 'netherrack') === 64 && countItem(c.bot, 'arrow') === 64, 3000);
  await tp(c, x + 0.5, y + 1, z + 0.5);
  await sleep(500);
  const deaths0 = c.host.deaths.length;
  let kills = 0;
  const onDead = (e: { name?: string; position: Vec3 }) => {
    if (e.name === 'blaze' && e.position.distanceTo(c.bot.entity.position) < 40) kills++;
  };
  c.bot.on('entityDead', onDead as never);
  for (const [dx, dy, dz] of [[6, 3, 2], [-6, 4, 3], [5, 3, -5], [-5, 5, -5], [2, 6, -8], [-8, 3, 1], [6, 5, 6], [0, 4, 8]] as const) {
    cmd(`summon blaze ${x + dx + 0.5} ${y + dy} ${z + dz + 0.5}`);
  }
  const walled = await waitFor(() => c.reflexes.sheltered?.type === 'box', 20_000);
  const start = c.reflexes.history.length;
  const fought = await waitFor(() => c.reflexes.busyWith === 'cover-fight' || c.reflexes.history.slice(start).some((h) => h.name === 'cover-fight'), 60_000);
  const t0 = Date.now();
  const kills0 = kills;
  const beef0 = countItem(c.bot, 'cooked_beef');
  const arrows0 = countItem(c.bot, 'arrow');
  let low = c.bot.health;
  let alight = 0;
  let wasAlight = false;
  while (fought && Date.now() - t0 < 150_000 && c.host.deaths.length === deaths0) {
    low = Math.min(low, c.bot.health);
    const a = isOnFire(c.bot);
    if (a && !wasAlight) alight++;
    wasAlight = a;
    await sleep(200);
  }
  c.bot.removeListener('entityDead', onDead as never);
  const died = c.host.deaths.length > deaths0;
  const killed = kills - kills0;
  const fights = c.reflexes.history.slice(start).filter((h) => h.name === 'cover-fight');
  const notes = fights.map((h) => (h.note ?? h.error ?? '').replace(/^Fought blazes and ghasts from the walls at [^(]*through a window in them /, ''));
  const left = Object.values(c.bot.entities).filter((e) => e.name === 'blaze' && e.position.distanceTo(c.bot.entity.position) < 30).length;
  cmd(`kill @e[type=blaze,x=${x},y=${y},z=${z},distance=..60]`);
  cmd(`kill @e[type=item,x=${x},y=${y},z=${z},distance=..60]`);
  await waitFor(() => !c.reflexes.busy, 15_000);
  await tp(c, CX + 0.5, P + 1, CZ + 0.5);
  cmd(`fill ${x - 15} ${y - 6} ${z - 15} ${x + 15} ${y + 12} ${z + 15} air`);
  return {
    ok: walled && fought && !died && killed >= 6 && low >= 12,
    detail: `${notes.slice(-4).join(' / ')} | walled ${walled}; ${fought ? `${fights.length} window fights in 150 s` : 'no window fight in 60 s'}; ${killed} blazes killed, ${left} left; ${arrows0 - countItem(c.bot, 'arrow')} arrows; lowest health ${low.toFixed(1)}; set alight ${alight} times; ${beef0 - countItem(c.bot, 'cooked_beef')} beef eaten; ${died ? 'died' : `health ${c.bot.health.toFixed(1)}`}`,
  };
}

const scenarios: Record<string, (c: Ctx) => Promise<Check>> = {
  async 'zombie-fight'(c) {
    cmd(`give ${c.name} stone_sword`);
    await sleep(500);
    const action = await c.host.startAction();
    cmd(`summon zombie ${CX + 4} ${P + 1} ${CZ}`);
    const reason = await Promise.race([action.interrupted, sleep(10_000).then(() => '')]);
    action.stop();
    const killed = await waitFor(() => !Object.values(c.bot.entities).some((e) => e.name === 'zombie'), 30_000);
    await waitFor(() => !c.reflexes.busy, 5000);
    const fought = c.reflexes.history.find((h) => h.name === 'fight');
    return {
      ok: killed && /zombie/.test(reason) && Boolean(fought?.note?.includes('killed a zombie')),
      detail: `interrupt="${reason}" | ${fought?.note ?? fought?.error ?? 'no fight'} | health ${c.bot.health}`,
    };
  },

  async knockback(c) {
    // A hit knocks a player back. On 26.1 mineflayer read the knock (as every entity speed the server
    // sends) 8000 times too small, so the bot was never knocked back: a probe bot hit by a zombie was
    // carried 0.00 blocks. Here a zombie walks up to the bot (empty-handed) and hits it: in the half
    // second after the hit the bot should be carried back from the zombie, as a player is. The zombie
    // takes no harm (else the bot's own hits keep it at arm's length and it may never land one).
    let hurtAt = 0;
    let p0: Vec3 | undefined;
    let from: Vec3 | undefined;
    const onHurt = (e: { id: number }) => {
      if (e.id !== c.bot.entity.id || hurtAt) return;
      hurtAt = Date.now();
      p0 = c.bot.entity.position.clone();
      from = Object.values(c.bot.entities).find((z) => z.name === 'zombie')?.position.clone();
    };
    c.bot.on('entityHurt', onHurt);
    cmd(`summon zombie ${CX + 3.5} ${P + 1} ${CZ + 0.5} {Invulnerable:1b}`);
    let away = 0;
    try {
      await waitFor(() => hurtAt > 0, 20_000);
      while (hurtAt && p0 && from && Date.now() - hurtAt < 500) {
        const d = c.bot.entity.position.minus(p0);
        const dir = new Vec3(p0.x - from.x, 0, p0.z - from.z);
        const len = Math.hypot(dir.x, dir.z) || 1;
        away = Math.max(away, (d.x * dir.x + d.z * dir.z) / len);
        await sleep(25);
      }
    } finally {
      c.bot.removeListener('entityHurt', onHurt);
      cmd(`kill @e[type=zombie,x=${CX},y=${P},z=${CZ},distance=..30]`);
    }
    await waitFor(() => !c.reflexes.busy, 10_000);
    return {
      ok: hurtAt > 0 && away >= 0.3,
      detail: `hit ${hurtAt > 0} | carried ${away.toFixed(2)} blocks back from the zombie in the 0.5 s after the hit | health ${c.bot.health.toFixed(1)}`,
    };
  },

  async 'chicken-jockey'(c) {
    // Recording 88's second death: a baby zombie riding a chicken hit the bot from full health to
    // dead in 25 s, and no reflex fought or fled it until the last 4 s. A server sends a rider's
    // turns but not its position, so the zombie stood, for the bot, where it got on; the nearest
    // mob at each hit was the chicken. Here the jockey starts 16 blocks off (out of the fight
    // reflex's reach as it gets on) and runs at a bot in an iron chestplate with an iron sword.
    cmd(`give ${c.name} iron_sword`);
    cmd(`item replace entity ${c.name} armor.chest with iron_chestplate`);
    await sleep(500);
    let died = false;
    const onDeath = () => {
      died = true;
    };
    c.bot.on('death', onDeath);
    let low = c.bot.health;
    const watch = setInterval(() => {
      if (c.bot.health > 0) low = Math.min(low, c.bot.health);
    }, 50);
    const action = await c.host.startAction();
    cmd(`summon chicken ${CX + 0.5} ${P + 1} ${CZ + 16.5} {Passengers:[{id:"minecraft:zombie",IsBaby:1b}]}`);
    const zombie = () => Object.values(c.bot.entities).find((e) => e.name === 'zombie');
    const seen = await waitFor(() => Boolean(zombie()), 5000);
    const t0 = Date.now();
    const reason = await Promise.race([action.interrupted, sleep(30_000).then(() => '')]);
    action.stop();
    const gone = await waitFor(() => died || !zombie(), 30_000);
    clearInterval(watch);
    const secs = (Date.now() - t0) / 1000;
    await waitFor(() => !c.reflexes.busy, 5000);
    c.bot.removeListener('death', onDeath);
    const alive = !died && c.bot.health > 0 && c.host.deaths.length === 0;
    const notes = c.reflexes.history.filter((h) => ['fight', 'flee', 'hide', 'eat'].includes(h.name) && (h.note ?? h.error)).map((h) => `${h.name}: ${h.note ?? h.error}`);
    cmd(`kill @e[type=zombie,x=${CX},y=${P},z=${CZ},distance=..40]`);
    cmd(`kill @e[type=chicken,x=${CX},y=${P},z=${CZ},distance=..40]`);
    return {
      ok: seen && alive && gone && !zombie() && /zombie/.test(reason),
      detail: `interrupt="${reason}" | ${notes.join(' / ') || 'no fight'} | health lowest ${low.toFixed(1)}, ${alive ? `now ${c.bot.health.toFixed(1)}` : 'dead'}; zombie ${zombie() ? 'still there' : 'gone'} after ${secs.toFixed(0)} s`,
    };
  },

  // Side run 16's death at 06:22: out for string at night, the bot walked 15 s to a spider 45
  // blocks off and was bitten from 19 health to 9 in 5 s with no swing of its own, a skeleton
  // shooting too, then fled and died. Here the code is getString(1) with a stone sword, a spider 25
  // blocks off at night (and a skeleton by it in 'string-hunt-skeleton').
  async 'string-hunt'(c) {
    return stringHunt(c, false);
  },
  async 'string-hunt-skeleton'(c) {
    return stringHunt(c, true);
  },
  // The same death, as it now reads: the hunt's own fight was on a spider while a skeleton's shot
  // and bites (from a second spider, or the same one) took the bot from 19 to 8.9 in 5 s, and the
  // fight and flee reflexes stood by because the code was fighting. Here that fight is on a spider
  // in a glass cage, and a zombie comes up behind and bites.
  async 'string-hunt-bitten'(c) {
    return stringHuntBitten(c);
  },

  async 'three-zombies-sword'(c) {
    // With a sword, up to three is a fight; no saturation, so no fast regeneration to hide damage.
    cmd(`give ${c.name} stone_sword`);
    cmd(`effect clear ${c.name}`);
    await sleep(500);
    cmd(`summon zombie ${CX + 4} ${P + 1} ${CZ}`);
    cmd(`summon zombie ${CX - 4} ${P + 1} ${CZ}`);
    cmd(`summon zombie ${CX} ${P + 1} ${CZ + 4}`);
    await waitFor(() => Object.values(c.bot.entities).filter((e) => e.name === 'zombie').length === 3, 5000);
    const killed = await waitFor(() => !Object.values(c.bot.entities).some((e) => e.name === 'zombie'), 60_000);
    await waitFor(() => !c.reflexes.busy, 5000);
    const alive = c.bot.health > 0 && c.host.deaths.length === 0;
    return { ok: killed && alive, detail: `${c.reflexes.history.map((h) => `${h.name}: ${h.note ?? h.error}`).join(' / ')} | health ${c.bot.health}` };
  },

  async 'zombie-crowd-kit'(c) {
    return zombieCrowd(c);
  },

  async 'zombie-tunnel'(c) {
    return zombieTunnel(c);
  },

  async 'two-zombies-unarmed'(c) {
    // Bare-handed against two: run rather than trade 1-damage punches.
    cmd(`effect clear ${c.name}`);
    cmd(`summon zombie ${CX + 4} ${P + 1} ${CZ}`);
    cmd(`summon zombie ${CX - 4} ${P + 1} ${CZ}`);
    await waitFor(() => Object.values(c.bot.entities).filter((e) => e.name === 'zombie').length === 2, 5000);
    await sleep(20_000);
    const fled = c.reflexes.history.some((h) => h.name === 'flee');
    const alive = c.bot.health > 0 && c.host.deaths.length === 0;
    return { ok: fled && alive, detail: `${c.reflexes.history.map((h) => `${h.name}: ${h.note ?? h.error}`).join(' / ')} | health ${c.bot.health}` };
  },

  async 'buried-in-gravel'(c) {
    // Gravel that caves in on the bot fills its feet and head cells: dig up through the column
    // before it suffocates, bare-handed (0.9 s a block) against 1 damage every half second.
    cmd(`fill ${CX} ${P + 1} ${CZ} ${CX} ${P + 4} ${CZ} gravel`);
    const buried = await waitFor(() => c.reflexes.history.some((h) => h.name === 'unbury'), 10_000);
    await waitFor(() => !c.reflexes.busy, 10_000);
    const dug = c.reflexes.history.filter((h) => h.name === 'unbury');
    const head = c.bot.blockAt(c.bot.entity.position.offset(0, 1.62, 0).floored())?.name;
    const alive = c.bot.health > 0 && c.host.deaths.length === 0;
    return {
      ok: buried && alive && head !== 'gravel',
      detail: `${dug.map((h) => h.note ?? h.error).join(' / ') || 'no unbury'} | head in ${head} | health ${c.bot.health}`,
    };
  },

  async 'buried-in-shaft'(c) {
    // Down a 1x1 shaft in stone with a column of gravel 12 high coming down it (run 15 dug 12 blocks
    // off its head in 30 s and died under the column): out sideways through the stone instead.
    cmd(`give ${c.name} stone_pickaxe`);
    await waitFor(() => countItem(c.bot, 'stone_pickaxe') === 1, 3000);
    cmd(`fill ${CX - 2} ${P + 1} ${CZ - 2} ${CX + 2} ${P + 6} ${CZ + 2} stone`);
    cmd(`fill ${CX} ${P + 1} ${CZ} ${CX} ${P + 12} ${CZ} gravel`);
    const buried = await waitFor(() => c.reflexes.history.some((h) => h.name === 'unbury'), 10_000);
    await waitFor(() => !c.reflexes.busy, 15_000);
    await sleep(1500);
    const dug = c.reflexes.history.filter((h) => h.name === 'unbury');
    const head = c.bot.blockAt(c.bot.entity.position.offset(0, 1.62, 0).floored())?.name;
    const alive = c.bot.health > 0 && c.host.deaths.length === 0;
    const out = dug.some((h) => /stepped out of the column/i.test(h.note ?? ''));
    return {
      ok: buried && alive && out && head !== 'gravel' && c.bot.health >= 10,
      detail: `${dug.map((h) => h.note ?? h.error).join(' / ') || 'no unbury'} | head in ${head} | health ${c.bot.health}`,
    };
  },

  async 'buried-slow-dig'(c) {
    // One block of gravel on the head and one at the feet, nothing over them, open ground round, and
    // digging slowed: mining fatigue here, for the five-fold slowdown off the ground or in water.
    // Recording 58's bot, buried by gravel on its way up, took 5 s over the one block on its head,
    // 20 health to 10, before it stepped out sideways. Out sideways at once instead.
    cmd(`effect give ${c.name} mining_fatigue 60 0 true`);
    await sleep(800);
    // Health is no measure here: at full food, saturation heals as fast as suffocation hurts. Time
    // with the head in gravel is: digging it off takes 3 s under this effect, a step out well under 2.
    const h0 = c.bot.health;
    const headIn = () => c.bot.blockAt(c.bot.entity.position.offset(0, 1.62, 0).floored())?.name;
    cmd(`fill ${CX} ${P + 1} ${CZ} ${CX} ${P + 2} ${CZ} gravel`);
    const t0 = Date.now();
    await waitFor(() => headIn() === 'gravel', 3000);
    const freed = await waitFor(() => headIn() !== 'gravel', 12_000);
    const inGravel = Date.now() - t0;
    const buried = await waitFor(() => c.reflexes.history.some((h) => h.name === 'unbury'), 5000);
    await waitFor(() => !c.reflexes.busy, 10_000);
    await sleep(500);
    const dug = c.reflexes.history.filter((h) => h.name === 'unbury');
    const head = headIn();
    const alive = c.bot.health > 0 && c.host.deaths.length === 0;
    cmd(`effect clear ${c.name} mining_fatigue`);
    return {
      ok: buried && freed && alive && head !== 'gravel' && inGravel < 2000,
      detail: `${dug.map((h) => h.note ?? h.error).join(' / ') || 'no unbury'} | head in gravel ${(inGravel / 1000).toFixed(1)} s, now in ${head} | health ${h0} → ${c.bot.health}`,
    };
  },

  async 'creeper-flee'(c) {
    cmd(`give ${c.name} stone_sword`);
    cmd(`summon creeper ${CX + 5} ${P + 1} ${CZ}`);
    await waitFor(() => c.reflexes.history.some((h) => h.name === 'flee'), 15_000);
    await sleep(8000);
    const creeper = Object.values(c.bot.entities).find((e) => e.name === 'creeper');
    const dist = creeper ? creeper.position.distanceTo(c.bot.entity.position) : Infinity;
    const fled = c.reflexes.history.filter((h) => h.name === 'flee');
    return {
      ok: fled.length > 0 && c.bot.health >= 14 && dist > 6,
      detail: `${fled.length} flee runs: ${fled.at(-1)?.note ?? fled.at(-1)?.error} | creeper at ${dist.toFixed(1)} | health ${c.bot.health}`,
    };
  },

  async 'creeper-zombie'(c) {
    // Recording 48: running from a creeper 4 to 6 blocks off with a zombie 2 blocks behind, hitting
    // the bot all the way: from 20 health to dead in 11 s without a swing. A player turns and kills
    // the zombie while the creeper is still more than 3 blocks off. Here in a pen of bedrock 9 across,
    // so running does not shake the zombie off, with a creeper that holds still (no AI) in the far
    // half and a baby zombie (it outruns a running player).
    const x = CX + 20;
    const z = CZ + 20;
    cmd(`fill ${x - 5} ${P + 1} ${z - 5} ${x + 5} ${P + 3} ${z + 5} bedrock`);
    cmd(`fill ${x - 4} ${P + 1} ${z - 4} ${x + 4} ${P + 3} ${z + 4} air`);
    cmd(`give ${c.name} stone_sword`);
    cmd(`item replace entity ${c.name} armor.chest with iron_chestplate`);
    await waitFor(() => countItem(c.bot, 'stone_sword') === 1, 3000);
    await tp(c, x - 3.5, P + 1, z + 0.5);
    await sleep(500);
    const before = new Set(Object.values(c.bot.entities).map((e) => e.id));
    cmd(`summon creeper ${x + 2.5} ${P + 1} ${z + 0.5} {NoAI:1b}`);
    cmd(`summon zombie ${x - 0.5} ${P + 1} ${z + 3.5} {IsBaby:1b}`);
    const mob = (n: string) => Object.values(c.bot.entities).find((e) => e.name === n && !before.has(e.id));
    const seen = await waitFor(() => Boolean(mob('zombie')), 5000);
    let low = c.bot.health;
    const watch = setInterval(() => (low = Math.min(low, c.bot.health)), 50);
    await waitFor(() => !mob('zombie') || c.host.deaths.length > 0, 40_000);
    await sleep(1500);
    clearInterval(watch);
    const zombieGone = !mob('zombie');
    const alive = c.host.deaths.length === 0 && c.bot.health > 0;
    const runs = c.reflexes.history.filter((h) => h.name === 'flee').length;
    const notes = c.reflexes.history.filter((h) => h.name === 'fight' || h.name === 'flee').map((h) => `${h.name}: ${h.note ?? h.error}`);
    cmd(`kill @e[type=!player,x=${x},y=${P},z=${z},distance=..20]`);
    cmd(`fill ${x - 5} ${P + 1} ${z - 5} ${x + 5} ${P + 3} ${z + 5} air`);
    return {
      ok: seen && alive && zombieGone && low >= 8,
      detail: `${seen ? '' : 'zombie never seen | '}zombie ${zombieGone ? 'dead' : 'still there'} | ${runs} flee runs | lowest health ${low.toFixed(1)}, now ${c.bot.health.toFixed(1)} | ${notes.slice(-4).join(' / ').slice(0, 500)}`,
    };
  },

  async 'creeper-duel'(c) {
    // In full iron with an iron sword: hit it as it comes, back off while it hisses, rather than run.
    cmd(`give ${c.name} iron_sword`);
    for (const [slot, item] of [['head', 'iron_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
      cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
    }
    await sleep(500);
    // Seen first: right after the summon the bot does not know of it yet, and "gone" held at once
    // (and the last scenario's creeper, killed, may not be gone from the bot's view yet).
    const before = new Set(Object.values(c.bot.entities).map((e) => e.id));
    cmd(`summon creeper ${CX + 8} ${P + 1} ${CZ}`);
    const creeperGone = () => !Object.values(c.bot.entities).some((e) => e.name === 'creeper' && !before.has(e.id));
    const seen = await waitFor(() => !creeperGone(), 5000);
    await waitFor(() => creeperGone() || c.host.deaths.length > 0, 40_000);
    await sleep(1000);
    const fights = c.reflexes.history.filter((h) => h.name === 'fight');
    const fled = c.reflexes.history.filter((h) => h.name === 'flee').length;
    const killed = fights.some((h) => h.note?.startsWith('Killed a creeper'));
    return {
      ok: killed && c.host.deaths.length === 0 && c.bot.health >= 10,
      detail: `${seen ? '' : 'creeper never seen | '}${fights.map((h) => h.note ?? h.error).join(' / ') || 'no fight'} | ${fled} flee runs | health ${c.bot.health}`,
    };
  },

  async 'creeper-shield'(c) {
    // One piece of iron and a shield (recording 45's gear), full health, a creeper coming in the open:
    // fight it as a player does rather than run (that bot ran 21, 30 and 24 blocks through a cave
    // from one, into four more mobs, and died 51 s after the first run).
    return creeperShield(c, false);
  },

  async 'creeper-shield-tunnel'(c) {
    // The same at the end of a dead-end tunnel two high: no room to back out of its blast, so the
    // shield goes up towards it and takes the blast.
    return creeperShield(c, true);
  },
  async 'creeper-holds-back'(c) {
    return creeperHoldsBack(c);
  },
  async 'creeper-tunnel-bare'(c) {
    // Recording 45's bot after its death, mining deepslate with a stone sword and nothing else: it
    // ran from a creeper 11 times in 2 minutes, a duel ended within 2 s (the log doesn't say why;
    // most likely no room behind it), and the last run ended in the blast 1.7 blocks off (20 to 7).
    // Its mine isn't known: a dead end is the case where there is nowhere to run.
    return creeperShield(c, true, true);
  },

  async 'creeper-stalker'(c) {
    // No armour, a stone sword, full health: it runs at first, and fights the creeper once it has
    // followed the bot through three runs (recording 41 ran from creepers 36 times in 4 minutes 22 s).
    // The lava pit and the pool lidded over: the runs take the bot near them, where it rightly will
    // not fight, and a creeper knocked into the lava is not one killed.
    cmd(`fill ${LAVA.x - 1} ${P} ${LAVA.z - 1} ${LAVA.x + 1} ${P} ${LAVA.z + 1} dirt`);
    cmd(`fill ${POOL.x - 3} ${P} ${POOL.z - 3} ${POOL.x + 3} ${P} ${POOL.z + 3} dirt`);
    cmd(`give ${c.name} stone_sword`);
    await sleep(500);
    const before = new Set(Object.values(c.bot.entities).map((e) => e.id));
    cmd(`summon creeper ${CX + 8} ${P + 1} ${CZ}`);
    const creeperGone = () => !Object.values(c.bot.entities).some((e) => e.name === 'creeper' && !before.has(e.id));
    const seen = await waitFor(() => !creeperGone(), 5000);
    await waitFor(() => creeperGone() || c.host.deaths.length > 0, 120_000);
    await sleep(1000);
    cmd(`fill ${LAVA.x - 1} ${P} ${LAVA.z - 1} ${LAVA.x + 1} ${P} ${LAVA.z + 1} lava`);
    cmd(`fill ${POOL.x - 3} ${P} ${POOL.z - 3} ${POOL.x + 3} ${P} ${POOL.z + 3} water`);
    const fights = c.reflexes.history.filter((h) => h.name === 'fight');
    const fled = c.reflexes.history.filter((h) => h.name === 'flee').length;
    const killed = fights.some((h) => h.note?.startsWith('Killed a creeper'));
    return {
      ok: killed && c.host.deaths.length === 0 && c.bot.health >= 6,
      detail: `${seen ? '' : 'creeper never seen | '}${fights.map((h) => `${h.reason}: ${h.note ?? h.error}`).join(' / ') || 'no fight'} | ${fled} flee runs | health ${c.bot.health}`,
    };
  },

  async 'creeper-shaft'(c) {
    // Side run 18's bot, no armour, a stone sword and 82 cobblestone, ran 10 blocks from a creeper and
    // 7 zombies in a cave at y 26 and at once dug straight down for iron. 5 blocks down, the fight
    // reflex took on the creeper, 5 blocks off ("no way back from it"), and it went off after 3 hits:
    // 20 health to 2. Here: a closed, lit stone room 17 across, the bot at the foot of a one-wide
    // shaft 5 deep in its floor with its code acting (as digDown), and a creeper dropped into the
    // shaft's mouth from 2 blocks over the floor.
    const depth = 5;
    const x = 9400;
    const y = 100;
    const z = 9400;
    cmd(`forceload add ${x - 10} ${z - 10} ${x + 10} ${z + 10}`);
    cmd(`fill ${x - 9} ${y - depth - 3} ${z - 9} ${x + 9} ${y + 4} ${z + 9} stone`);
    cmd(`fill ${x - 8} ${y} ${z - 8} ${x + 8} ${y + 3} ${z + 8} air`);
    cmd(`fill ${x - 8} ${y + 3} ${z - 8} ${x + 8} ${y + 3} ${z + 8} light[level=15]`);
    cmd(`fill ${x} ${y - depth} ${z} ${x} ${y - 1} ${z} air`);
    cmd(`kill @e[type=!player,x=${x},y=${y},z=${z},distance=..30]`);
    for (const item of ['stone_sword', 'stone_pickaxe', 'cobblestone 32', 'cooked_chicken 4']) cmd(`give ${c.name} ${item}`);
    await waitFor(() => countItem(c.bot, 'cobblestone') === 32 && countItem(c.bot, 'stone_sword') === 1, 3000);
    const moved = once(c.bot as unknown as NodeJS.EventEmitter, 'forcedMove');
    cmd(`tp ${c.name} ${x + 0.5} ${y - depth} ${z + 0.5} -90 0`);
    await Promise.race([moved, sleep(5000)]);
    await c.bot.waitForChunksToLoad();
    await sleep(1500);
    let low = c.bot.health;
    const onHealth = () => {
      low = Math.min(low, c.bot.health);
    };
    c.bot.on('health', onHealth);
    let diedAt = 0;
    const onDeath = () => {
      diedAt ||= Date.now();
    };
    c.bot.on('death', onDeath);
    const action = await c.host.startAction();
    let stopped = '';
    void action.interrupted.then((r) => (stopped = r));
    const before = new Set(Object.values(c.bot.entities).map((e) => e.id));
    cmd(`summon creeper ${x + 0.5} ${y + 2} ${z + 0.5}`);
    const creeper = () => Object.values(c.bot.entities).find((e) => e.name === 'creeper' && !before.has(e.id));
    const seen = await waitFor(() => creeper() !== undefined, 5000);
    const id = creeper()?.id;
    const t0 = Date.now();
    // Where the creeper was, each second: a creeper gone without a blast is one out of tracking range.
    const track: string[] = [];
    let last: Vec3 | undefined;
    while (Date.now() - t0 < 30_000 && !diedAt && id !== undefined && c.bot.entities[id]) {
      last = c.bot.entities[id]!.position.clone();
      if (track.length < Math.floor((Date.now() - t0) / 1000) + 1) track.push(`${last.x.toFixed(1)},${last.y.toFixed(1)},${last.z.toFixed(1)}`);
      await sleep(100);
    }
    const gone = id !== undefined && !c.bot.entities[id];
    await sleep(gone ? 2000 : 0);
    action.stop();
    await waitFor(() => !c.reflexes.busy, 10_000);
    c.bot.off('health', onHealth);
    c.bot.off('death', onDeath);
    const me = c.bot.entity.position.floored();
    const over = c.bot.blockAt(me.offset(0, 2, 0))?.name;
    const notes = c.reflexes.history.map((h) => `${h.name}: ${h.reason ?? ''} → ${h.note ?? h.error ?? ''}`.slice(0, 220));
    const killed = c.reflexes.history.some((h) => /Killed a creeper/.test(h.note ?? ''));
    const alive = diedAt === 0 && c.host.deaths.length === 0;
    cmd(`kill @e[type=creeper,x=${x},y=${y},z=${z},distance=..30]`);
    return {
      ok: seen && alive && low >= 12,
      detail: `${notes.join(' / ') || 'no reflex'}${stopped ? ` | code stopped: ${stopped.slice(0, 80)}` : ''} | creeper ${!seen ? 'never seen' : killed ? 'killed' : gone ? `gone at ${((Date.now() - t0) / 1000 - 2).toFixed(0)} s, last at ${last?.floored()}` : `still about at ${last?.floored()}`} (each second: ${track.slice(0, 8).join(' ')}) | ${diedAt ? 'died' : `ended at ${me}`}, ${over} over the head | lowest health ${low.toFixed(1)}, now ${c.bot.health.toFixed(1)}`,
    };
  },

  async 'low-health-flee'(c) {
    cmd(`damage ${c.name} 13 minecraft:generic`);
    await waitFor(() => c.bot.health <= 8, 3000);
    cmd(`summon zombie ${CX + 4} ${P + 1} ${CZ}`);
    const fled = await waitFor(() => c.reflexes.history.some((h) => h.name === 'flee'), 15_000);
    const h = c.reflexes.history.find((x) => x.name === 'flee');
    return { ok: fled && c.bot.health > 0, detail: `${h?.note ?? h?.error ?? 'no flee'} | health ${c.bot.health}` };
  },

  async 'flee-boxed-in'(c) {
    // Walled into a 1x1 pocket two blocks high (like a hole inside a tree trunk) with two zombies
    // outside and no blocks to build with: running away means digging out, away from them. Hurt,
    // so it runs rather than fights.
    cmd(`damage ${c.name} 13 minecraft:generic`);
    await waitFor(() => c.bot.health <= 7, 3000);
    for (const [x1, z1, x2, z2] of [[CX - 1, CZ - 1, CX + 1, CZ - 1], [CX - 1, CZ + 1, CX + 1, CZ + 1], [CX - 1, CZ, CX - 1, CZ], [CX + 1, CZ, CX + 1, CZ]]) {
      cmd(`fill ${x1} ${P + 1} ${z1} ${x2} ${P + 2} ${z2} dirt`);
    }
    cmd(`summon zombie ${CX + 3.5} ${P + 1} ${CZ + 0.5}`);
    cmd(`summon zombie ${CX + 3.5} ${P + 1} ${CZ + 1.5}`);
    const out = await waitFor(() => Math.hypot(c.bot.entity.position.x - (CX + 0.5), c.bot.entity.position.z - (CZ + 0.5)) > 6, 30_000);
    await waitFor(() => !c.reflexes.busy, 15_000);
    const runs = c.reflexes.history.filter((h) => h.name === 'flee' || h.name === 'fight').map((h) => `${h.name}: ${h.note ?? h.error}`);
    return {
      ok: out && c.host.deaths.length === 0 && runs[0]?.startsWith('flee'),
      detail: `${runs.join(' / ')} | ${out ? 'got out' : 'still boxed in'} | health ${c.bot.health.toFixed(1)}`,
    };
  },

  async 'penned-in'(c) {
    // Sealed in obsidian (like a shaft in a tree trunk, only undiggable) with two zombies outside:
    // neither side can get at the other. One flee finds that out; after that the reflexes leave the
    // zombies be (30 s) so the agent can get on with its work, instead of fleeing on the spot forever.
    cmd(`fill ${CX - 1} ${P} ${CZ - 1} ${CX + 1} ${P + 3} ${CZ + 1} obsidian`);
    cmd(`fill ${CX} ${P + 1} ${CZ} ${CX} ${P + 2} ${CZ} air`);
    cmd(`summon zombie ${CX + 2.5} ${P + 1} ${CZ + 0.5}`);
    cmd(`summon zombie ${CX - 1.5} ${P + 1} ${CZ + 0.5}`);
    const fled = await waitFor(() => c.reflexes.history.some((h) => h.name === 'flee' && (h.note || h.error)), 30_000);
    let busy = 0;
    for (let i = 0; i < 50; i++) {
      await sleep(500);
      if (c.reflexes.busy) busy++;
    }
    const runs = c.reflexes.history.filter((h) => h.name === 'flee' || h.name === 'fight');
    const first = runs.find((h) => h.name === 'flee');
    return {
      ok: fled && Boolean(first?.note?.includes('could not get at the bot')) && runs.length === 1 && busy <= 5 && c.bot.health >= 20,
      detail: `${runs.map((h) => `${h.name}: ${h.note ?? h.error}`).join(' / ')} | busy ${busy}/50 after | health ${c.bot.health.toFixed(1)}`,
    };
  },

  async 'penned-pair'(c) {
    // Recording 80's bucket stage: two zombies in a cave beside its shaft, 3.4 to 4.7 blocks off,
    // neither able to get at the bot nor it at them. Each fight gave up after 8 s with no swing and
    // left alone only the zombie it went for; the other one broke into the next turn's code, and the
    // calm wait before each turn waited up to a minute on it: 3.5 minutes and 8 turns on one bucket.
    // Here each zombie is shut in a cell of its own, one block across and two high, behind a wall three
    // thick with a slit through it at eye height: in sight 4.0 and 4.5 blocks off, out of reach both
    // ways. The walls at the sides and back are four thick, as the bot went round to a thinner one and
    // hit through it (see `wall-hit`); in a pen the zombies could walk about in, the old code's fights
    // came and went with where they stood. The agent's turns are played as it plays them: wait for calm, then code that runs
    // until a reflex breaks in, again and again, for 3 minutes (the recording's stall was 3.5). It
    // passes with the code running 75% of the time or more, and 4 fights or fewer.
    cmd(`give ${c.name} iron_sword`);
    await waitFor(() => countItem(c.bot, 'iron_sword') > 0, 3000);
    // Toward +z, away from the arena's lava pit and pool: the front wall from z Z to Z + 2, the cells
    // at Z + 3 (x CX and CX - 2), the back wall from Z + 4 to Z + 7.
    const Z = CZ + 3;
    cmd(`fill ${CX - 6} ${P + 1} ${Z} ${CX + 4} ${P + 5} ${Z + 7} stone`);
    cmd(`fill ${CX} ${P + 1} ${Z + 3} ${CX} ${P + 2} ${Z + 3} air`);
    cmd(`fill ${CX - 2} ${P + 1} ${Z + 3} ${CX - 2} ${P + 2} ${Z + 3} air`);
    cmd(`fill ${CX - 2} ${P + 2} ${Z} ${CX} ${P + 2} ${Z + 2} air`);
    await tp(c, CX + 0.5, P + 1, Z - 0.5);
    cmd(`summon zombie ${CX + 0.5} ${P + 1} ${Z + 3.5} {IsBaby:0b,PersistenceRequired:1b}`);
    cmd(`summon zombie ${CX - 1.5} ${P + 1} ${Z + 3.5} {IsBaby:0b,PersistenceRequired:1b}`);
    await waitFor(() => Object.values(c.bot.entities).filter((e) => e.name === 'zombie').length >= 2, 5000);
    const DUR = 180_000;
    const end = Date.now() + DUR;
    let acting = 0;
    let samples = 0;
    let turns = 0;
    const sampler = setInterval(() => {
      samples++;
      if (c.host.acting) acting++;
    }, 500);
    try {
      while (Date.now() < end) {
        await c.reflexes.waitForCalm(30_000);
        if (Date.now() >= end) break;
        const a = await c.host.startAction();
        turns++;
        await Promise.race([a.interrupted, sleep(Math.max(0, end - Date.now()))]);
        a.stop();
      }
    } finally {
      clearInterval(sampler);
    }
    const fights = c.reflexes.history.filter((h) => h.name === 'fight');
    const share = acting / Math.max(1, samples);
    const zombies = Object.values(c.bot.entities).filter((e) => e.name === 'zombie').length;
    cmd(`kill @e[type=zombie,x=${CX},y=${P},z=${Z + 3},distance=..12]`);
    cmd(`fill ${CX - 6} ${P + 1} ${Z} ${CX + 4} ${P + 5} ${Z + 7} air`);
    return {
      ok: share >= 0.75 && fights.length <= 4 && zombies === 2 && c.bot.health >= 20 && c.host.deaths.length === 0,
      detail: `${fights.length} fights (${fights.map((h) => h.reason).join(' / ')}) | code running ${Math.round(share * 100)}% of ${DUR / 1000} s over ${turns} turns, ${c.host.interrupts.length} broken into | zombies ${zombies} | health ${c.bot.health.toFixed(1)}`,
    };
  },

  async 'wall-hit'(c) {
    // A zombie shut in a pen one block wide, its walls a block thick, the bot outside against the
    // wall two blocks from it: close enough to fight, but no swing of a player's gets through stone.
    // A test bot walked round a pen of zombies and killed both through its wall, the server taking
    // every hit. Here not one hit on it may land, in 20 s.
    cmd(`give ${c.name} iron_sword`);
    await waitFor(() => countItem(c.bot, 'iron_sword') > 0, 3000);
    cmd(`fill ${CX + 1} ${P + 1} ${CZ - 1} ${CX + 3} ${P + 3} ${CZ + 1} stone`);
    cmd(`fill ${CX + 2} ${P + 1} ${CZ} ${CX + 2} ${P + 2} ${CZ} air`);
    await tp(c, CX + 0.5, P + 1, CZ + 0.5);
    cmd(`summon zombie ${CX + 2.5} ${P + 1} ${CZ + 0.5} {IsBaby:0b,PersistenceRequired:1b}`);
    const zombie = () => Object.values(c.bot.entities).find((e) => e.name === 'zombie');
    await waitFor(() => Boolean(zombie()), 5000);
    const id = zombie()?.id;
    let hits = 0;
    const onHurt = (e: { id: number }) => {
      if (e.id === id) hits++;
    };
    c.bot.on('entityHurt', onHurt as never);
    const fought = await waitFor(() => c.reflexes.busyWith === 'fight' || c.reflexes.history.some((h) => h.name === 'fight'), 8000);
    await sleep(20_000);
    c.bot.removeListener('entityHurt', onHurt as never);
    const alive = Boolean(zombie());
    const runs = c.reflexes.history.filter((h) => h.name === 'fight').map((h) => h.note ?? h.error ?? h.reason);
    cmd(`kill @e[type=zombie,x=${CX},y=${P},z=${CZ},distance=..8]`);
    cmd(`fill ${CX + 1} ${P + 1} ${CZ - 1} ${CX + 3} ${P + 3} ${CZ + 1} air`);
    return {
      ok: fought && alive && hits === 0 && c.bot.health >= 20,
      detail: `${runs.join(' / ') || 'no fight'} | ${hits} hits on the zombie, ${alive ? 'alive' : 'dead'} | health ${c.bot.health.toFixed(1)}`,
    };
  },

  async 'polar-bear-unarmed'(c) {
    // A polar bear the bot angered, and no weapon: 30 health against 1-damage punches. It is slower
    // than a sprint, so run instead of fighting. Only the open run counts: the arena is an island
    // in the sky, and a bear that keeps chasing corners the bot at its edge, which real ground
    // doesn't do. The bear is removed once the bot is 8 blocks clear (or 12 s have passed).
    cmd(`summon polar_bear ${CX + 5.5} ${P + 1} ${CZ + 0.5}`);
    await waitFor(() => Object.values(c.bot.entities).some((e) => e.name === 'polar_bear'), 5000);
    cmd(`damage @e[type=polar_bear,limit=1,sort=nearest,x=${CX},y=${P + 1},z=${CZ}] 1 minecraft:player_attack by ${c.name}`);
    // Running from it, the bot pulls ahead by about a block a second: 8 blocks clear inside 12 s.
    const bearDist = () => {
      const bear = Object.values(c.bot.entities).find((e) => e.name === 'polar_bear');
      return bear ? bear.position.distanceTo(c.bot.entity.position) : Infinity;
    };
    await waitFor(() => c.reflexes.history.some((h) => h.name === 'flee' || h.name === 'fight') || c.reflexes.busy, 10_000);
    const clear = await waitFor(() => bearDist() >= 8, 12_000);
    const dist = bearDist();
    const health = c.bot.health;
    cmd('kill @e[type=polar_bear]');
    await waitFor(() => !c.reflexes.busy, 15_000);
    const runs = c.reflexes.history.filter((h) => h.name === 'flee' || h.name === 'fight');
    const alive = c.bot.health > 0 && c.host.deaths.length === 0;
    return {
      ok: alive && clear && runs[0]?.name !== 'fight' && c.reflexes.history.some((h) => h.name === 'flee') && health >= 12,
      detail: `${runs.map((h) => `${h.name} (${h.reason}): ${h.note ?? h.error}`).join(' / ')} | bear at ${dist.toFixed(1)} | health ${health.toFixed(1)}`,
    };
  },

  async 'warden-flee'(c) {
    // A warden 8 blocks off, against a bot in full iron with a sword. Here it has no AI, so the test
    // is about the decision: nothing a player makes stands up to one, and its sonic boom reaches 15
    // blocks through rock, so the bot runs until it is out of sensing range (24 blocks), not 12, and
    // marks the ground round it to keep off for good, gear or not (run 16 died to one after running
    // 3 to 12 blocks at a time and walking back to the same lava).
    cmd(`give ${c.name} iron_sword`);
    for (const piece of ['helmet', 'chestplate', 'leggings', 'boots']) cmd(`give ${c.name} iron_${piece}`);
    await waitFor(() => c.bot.inventory.slots[6]?.name === 'iron_chestplate', 10_000);
    cmd(`summon warden ${CX + 8.5} ${P + 1} ${CZ + 0.5} {NoAI:1b}`);
    const wardenDist = () => {
      const w = Object.values(c.bot.entities).find((e) => e.name === 'warden');
      return w ? w.position.distanceTo(c.bot.entity.position) : Infinity;
    };
    const fled = await waitFor(() => c.reflexes.history.some((h) => h.name === 'flee'), 10_000);
    await waitFor(() => !c.reflexes.busy && c.reflexes.history.some((h) => h.name === 'flee'), 25_000);
    const dist = wardenDist();
    const zone = zonesToAvoid(c.bot).find((z) => z.always && /warden/.test(z.why));
    cmd('kill @e[type=warden]');
    const runs = c.reflexes.history.filter((h) => h.name === 'flee' || h.name === 'fight');
    const alive = c.bot.health > 0 && c.host.deaths.length === 0;
    return {
      ok: alive && fled && runs[0]?.name === 'flee' && !runs.some((h) => h.name === 'fight') && dist > 22 && Boolean(zone),
      detail: `${runs.map((h) => `${h.name} (${h.reason}): ${h.note ?? h.error}`).join(' / ')} | warden at ${dist.toFixed(1)} | zone ${zone ? `${zone.radius} round ${zone.pos.floored()}` : 'none'}`,
    };
  },

  async 'skeleton-unarmed'(c) {
    // No weapon and a skeleton shooting from 13 blocks: run out of its range (past 16 blocks), in
    // a few long runs, not a fist fight and not a burst of instant "got clear" runs.
    cmd(`effect give ${c.name} resistance 60 3 true`); // keep the test about the decision, not luck
    cmd(`summon skeleton ${CX + 0.5} ${P + 1} ${CZ + 13.5}`);
    await sleep(20_000);
    const runs = c.reflexes.history.filter((h) => h.name === 'flee');
    const fights = c.reflexes.history.filter((h) => h.name === 'fight');
    const instant = runs.filter((h) => h.ms < 100).length;
    const sk = Object.values(c.bot.entities).find((e) => e.name === 'skeleton');
    const dist = sk ? sk.position.distanceTo(c.bot.entity.position) : Infinity;
    return {
      ok: runs.length >= 1 && runs.length <= 6 && instant <= 1 && fights.length === 0 && c.host.deaths.length === 0,
      detail: `${runs.length} flee runs (${instant} instant), ${fights.length} fights: ${runs.map((h) => h.note ?? h.error).join(' / ')} | skeleton at ${dist.toFixed(1)} | health ${c.bot.health.toFixed(1)}`,
    };
  },

  async 'skeleton-unarmed-close'(c) {
    // Recording 27: respawned with nothing, the bot went back to the trees by one skeleton for 9
    // minutes: 111 turns, each stopped by it. The skeleton, 6 blocks off in sight, set the flee off
    // each time; the flee called itself clear after a block, out of the 6, and the next turn walked
    // straight back. It should get out to 10 at least, and mark the place so its gathering goes
    // elsewhere until armed. (No AI: a skeleton that is not shooting, as there, and a test about the
    // decision, not about arrows.)
    const t0 = Date.now();
    cmd(`summon skeleton ${CX + 0.5} ${P + 1} ${CZ + 5.5} {NoAI:1b}`);
    const sk = () => Object.values(c.bot.entities).find((e) => e.name === 'skeleton');
    await waitFor(() => Boolean(sk()), 5000);
    const at = sk()?.position.clone();
    await waitFor(() => c.reflexes.history.some((h) => h.name === 'flee'), 8000);
    await waitFor(() => !c.reflexes.busy, 15_000);
    await sleep(1000);
    const runs = c.reflexes.history.filter((h) => h.name === 'flee');
    const dist = at ? at.distanceTo(c.bot.entity.position) : 0;
    // Marked now (a zone left by an earlier scenario close by takes the mark, and keeps its centre).
    const zone = at ? dangerAt(c.bot, at) : undefined;
    const marked = Boolean(zone && zone.at >= t0 && /no weapon/.test(zone.why) && zonesToAvoid(c.bot).includes(zone));
    return {
      ok: runs.length >= 1 && dist >= 10 && marked,
      detail: `${runs.length} flee runs: ${runs.map((h) => h.note ?? h.error).join(' / ')} | ${dist.toFixed(1)} from the skeleton | danger zone there: ${marked}`,
    };
  },

  async 'fight-lull-eat'(c) {
    // Recording 70: at 9.6 health, its food under 18 (no health coming back), a zombie just killed,
    // the fight walked 12 blocks after a skeleton into two more zombies, and the bot died with eight
    // cooked meats in its bag. Here: 9 health, food 15, cooked beef, and a skeleton 12 blocks off that
    // has just shot it (no AI after that: a test of the choice, not of the arrows). It should eat
    // while the skeleton is still there, nothing being close enough to hit it, and fight after.
    cmd(`give ${c.name} stone_sword`);
    cmd(`item replace entity ${c.name} armor.chest with iron_chestplate`);
    cmd(`item replace entity ${c.name} weapon.offhand with shield`);
    cmd(`effect give ${c.name} hunger 8 255 true`);
    await waitFor(() => c.bot.food <= 15, 12_000);
    cmd(`effect clear ${c.name} hunger`);
    const here = `x=${CX},y=${P},z=${CZ},distance=..20`;
    cmd(`summon skeleton ${CX + 12.5} ${P + 1} ${CZ + 0.5} {NoAI:1b}`);
    // Not one in its death animation (marked by the reflexes): eating just after the kill is no lull.
    const sk = () => Object.values(c.bot.entities).find((e) => e.name === 'skeleton' && !(e as { dying?: number }).dying);
    await waitFor(() => Boolean(sk()), 5000);
    await sleep(500);
    // To 10 first (generic damage is not halved on Easy, as a mob's is), then the arrow that makes
    // it the skeleton's fight; the beef last, or the bot would eat before anything hurt it.
    cmd(`damage ${c.name} 10 minecraft:generic`);
    await waitFor(() => c.bot.health <= 10.5, 3000);
    await sleep(700); // past the half second after a hit in which a smaller one does nothing
    cmd(`damage ${c.name} 1 minecraft:arrow by @e[type=skeleton,${here},limit=1]`);
    const shot = await waitFor(() => c.bot.health <= 9.5, 3000);
    cmd(`give ${c.name} cooked_beef 3`);
    const food0 = c.bot.food;
    let ateFirst = false;
    let low = 20;
    const watch = setInterval(() => {
      low = Math.min(low, c.bot.health);
      if (c.reflexes.busyWith === 'eat' && sk()) ateFirst = true;
    }, 100);
    await waitFor(() => !sk() && !c.reflexes.busy, 30_000);
    clearInterval(watch);
    await sleep(1500); // a death is only recorded a moment after it happens
    const alive = c.host.deaths.length === 0 && c.bot.health > 0;
    const killed = !sk();
    cmd(`kill @e[type=skeleton,${here}]`);
    const notes = c.reflexes.history.filter((h) => h.name === 'fight' || h.name === 'eat').map((h) => `${h.name}: ${h.note ?? h.error}`);
    return {
      ok: shot && ateFirst && alive && c.bot.health > 9.5,
      detail: `${shot ? '' : 'NOT SHOT (set-up failed) | '}${notes.join(' / ')} | ate ${ateFirst ? 'with the skeleton still there' : 'only after it'}; skeleton ${killed ? 'killed' : 'left'} | food ${food0}→${c.bot.food}, health low ${low.toFixed(1)} → ${c.bot.health.toFixed(1)}`,
    };
  },

  async 'fight-no-progress'(c) {
    // A zombie no hit lands on either way (no AI, invulnerable), like a drowned out in deep water:
    // give up after about 8 s instead of 20, then leave it alone for a while.
    cmd(`summon zombie ${CX + 5.5} ${P + 1} ${CZ + 0.5} {NoAI:1b,Invulnerable:1b}`);
    await sleep(25_000);
    const fights = c.reflexes.history.filter((h) => h.name === 'fight');
    return {
      ok: fights.length === 1 && fights[0]!.ms < 12_000,
      detail: fights.map((h) => `fight ${(h.ms / 1000).toFixed(1)}s: ${h.note ?? h.error ?? 'gave up, leaving it alone'}`).join(' / ') || 'no fight',
    };
  },

  async 'fight-stuck-shot'(c) {
    // A mob it can't get at (a zombie, no AI and invulnerable, on a stone post two high 6 blocks off)
    // and a skeleton shooting from 9 on the other side. The skeleton's hits are no progress against
    // the zombie: a test bot in a soul sand valley stood 20 s by a magma cube it could not get to while
    // two skeletons shot it from 20 health to 11, then ran, burning, and died. Give up on the zombie
    // in about 8 s and go for the skeleton.
    cmd(`give ${c.name} iron_sword`);
    for (const [slot, item] of [['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
    cmd(`fill ${CX + 6} ${P + 1} ${CZ} ${CX + 6} ${P + 2} ${CZ} stone`);
    cmd(`summon zombie ${CX + 6.5} ${P + 3} ${CZ + 0.5} {NoAI:1b,Invulnerable:1b}`);
    await waitFor(() => Object.values(c.bot.entities).some((e) => e.name === 'zombie'), 5000);
    await sleep(2500);
    // 8 to 9 blocks from where the bot stands by the post, the other way.
    cmd(`summon skeleton ${CX - 3.5} ${P + 1} ${CZ + 0.5}`);
    const h0 = c.bot.health;
    let hurtInZombieFight = 0;
    const onHealth = () => {
      if (c.reflexes.busy && c.bot.health < h0) hurtInZombieFight = Math.max(hurtInZombieFight, h0 - c.bot.health);
    };
    c.bot.on('health', onHealth);
    const done = await waitFor(() => c.reflexes.history.some((h) => h.name === 'fight' && /killed[^(]*skeleton/.test(h.note ?? '')), 40_000);
    await waitFor(() => !c.reflexes.busy, 5000);
    c.bot.removeListener('health', onHealth);
    const fights = c.reflexes.history.filter((h) => h.name === 'fight');
    const zombieFight = fights.find((h) => /zombie/.test(h.reason ?? ''));
    cmd(`kill @e[type=zombie,x=${CX},y=${P},z=${CZ},distance=..20]`);
    cmd(`kill @e[type=skeleton,x=${CX},y=${P},z=${CZ},distance=..30]`);
    cmd(`fill ${CX + 6} ${P + 1} ${CZ} ${CX + 6} ${P + 2} ${CZ} air`);
    return {
      ok: done && (!zombieFight || zombieFight.ms < 16_000) && c.bot.health > 6,
      detail: `${fights.map((h) => `fight (${h.reason}) ${(h.ms / 1000).toFixed(1)}s: ${h.note ?? h.error ?? 'gave up'}`).join(' / ') || 'no fight'}; most health lost while a reflex ran ${hurtInZombieFight.toFixed(1)}; health ${Math.round(h0)} -> ${Math.round(c.bot.health)}`,
    };
  },

  async 'fight-archer-out-of-reach'(c) {
    // Side run 2: no armour, a stone sword, by a skeleton spawner, its skeleton 5 to 6 blocks off where
    // the bot could not get at it. The bot stood 8 s with not one swing while the skeleton's arrows
    // kept the fight going, from 14.5 health to 6. Here a skeleton penned on a 3x3 island in a lava
    // moat 3 wide (out of sword reach from the bank; a post did not hold it: a mob after the bot jumps
    // 5 blocks down) shoots the bot, which has a stone sword and no blocks to bridge with: give that
    // fight up in about 5 s, not stand at the bank for 20.
    cmd('time set day');
    cmd(`give ${c.name} stone_sword`);
    cmd(`effect give ${c.name} resistance 60 3 true`); // about the fight's length, not the low-health flee
    cmd(`fill ${CX + 2} ${P} ${CZ - 4} ${CX + 10} ${P} ${CZ + 4} lava`);
    cmd(`fill ${CX + 5} ${P} ${CZ - 1} ${CX + 7} ${P} ${CZ + 1} dirt`);
    // Penned in the island's middle by a ring of fences, which it shoots over (it strafed into the lava).
    cmd(`fill ${CX + 5} ${P + 1} ${CZ - 1} ${CX + 7} ${P + 1} ${CZ + 1} oak_fence`);
    cmd(`setblock ${CX + 6} ${P + 1} ${CZ} air`);
    await sleep(500);
    // Summoned plain, then the helmet (no burning in the sun): one summoned with data gets no bow.
    cmd(`summon skeleton ${CX + 6.5} ${P + 1} ${CZ + 0.5}`);
    cmd(`item replace entity @e[type=skeleton,x=${CX},y=${P},z=${CZ},distance=..20,limit=1] armor.head with leather_helmet`);
    await waitFor(() => Object.values(c.bot.entities).some((e) => e.name === 'skeleton'), 5000);
    const h0 = c.bot.health;
    // (A run goes into the history when it ends: the old code's fight ran out its 20 s.)
    const fought = await waitFor(() => c.reflexes.history.some((h) => h.name === 'fight'), 35_000);
    await waitFor(() => !c.reflexes.busy, 10_000);
    const fights = c.reflexes.history.filter((h) => h.name === 'fight');
    const sk = Object.values(c.bot.entities).find((e) => e.name === 'skeleton');
    const onIsland = Boolean(sk && Math.abs(sk.position.x - (CX + 6.5)) <= 2 && Math.abs(sk.position.z - (CZ + 0.5)) <= 2);
    cmd(`kill @e[type=skeleton,x=${CX},y=${P},z=${CZ},distance=..30]`);
    cmd(`fill ${CX + 2} ${P} ${CZ - 4} ${CX + 10} ${P} ${CZ + 4} dirt`);
    cmd(`fill ${CX + 2} ${P + 1} ${CZ - 4} ${CX + 10} ${P + 2} ${CZ + 4} air`);
    const first = fights[0];
    return {
      ok: fought && Boolean(first) && first!.ms < 9000 && onIsland && c.host.deaths.length === 0,
      detail: `${fights.map((h) => `fight (${h.reason}) ${(h.ms / 1000).toFixed(1)}s: ${h.note ?? h.error ?? 'gave up'}`).join(' / ') || 'no fight'}; skeleton on its island at the end: ${onIsland}; health ${Math.round(h0)} -> ${Math.round(c.bot.health)}`,
    };
  },

  async 'spider-daytime'(c) {
    cmd('time set noon');
    await sleep(500);
    cmd(`summon spider ${CX + 5} ${P + 1} ${CZ}`);
    await sleep(6000);
    const acted = c.reflexes.history.filter((h) => h.name === 'fight' || h.name === 'flee');
    return { ok: acted.length === 0, detail: acted.length ? `reacted: ${acted.map((h) => h.reason).join(', ')}` : 'left the neutral spider alone' };
  },

  async 'spider-loot'(c) {
    // A spider killed at night drops string; the bow needs 3. A player steps over for it. This spider
    // holds 2 string it is sure to drop (drop chance 2), on top of the 0 to 2 a spider drops anyway.
    // Most runs pick it all up where the bot stands; the code before left 2 of 4 lying in 1 of 4.
    cmd(`give ${c.name} stone_sword`);
    await sleep(500);
    cmd(`summon spider ${CX + 5} ${P + 1} ${CZ} {equipment:{mainhand:{id:"minecraft:string",count:2}},drop_chances:{mainhand:2.0f}}`);
    const spider = await waitFor(() => Object.values(c.bot.entities).some((e) => e.name === 'spider'), 5000);
    const killed = spider && (await waitFor(() => c.reflexes.history.some((h) => h.name === 'fight' && /killed/.test(h.note ?? '')), 25_000));
    const lying = () =>
      Object.values(c.bot.entities)
        .filter((e) => e.name === 'item' && e.position.distanceTo(c.bot.entity.position) < 12)
        .reduce((n, e) => {
          const it = (e as unknown as { getDroppedItem?: () => { name: string; count: number } | null }).getDroppedItem?.();
          return n + (it?.name === 'string' ? it.count : 0);
        }, 0);
    let most = 0;
    const t0 = Date.now();
    while (Date.now() - t0 < 10_000) {
      most = Math.max(most, lying() + countItem(c.bot, 'string'));
      if (!c.reflexes.busy && lying() === 0 && countItem(c.bot, 'string') > 0) break;
      await sleep(250);
    }
    await waitFor(() => !c.reflexes.busy, 5000);
    const note = c.reflexes.history.find((h) => h.name === 'fight')?.note ?? 'no fight';
    const left = lying();
    const have = countItem(c.bot, 'string');
    return {
      ok: killed && most >= 2 && left === 0 && have >= most,
      detail: `${note} | string seen ${most}, in the bag ${have}, still lying ${left}`,
    };
  },

  async 'snack-when-idle'(c) {
    cmd(`give ${c.name} bread 8`);
    cmd(`effect give ${c.name} hunger 30 120`);
    await waitFor(() => c.bot.food <= 13, 20_000);
    cmd(`effect clear ${c.name} hunger`);
    const ate = await waitFor(() => c.reflexes.history.some((h) => h.name === 'snack' && h.note), 15_000);
    const h = c.reflexes.history.find((x) => x.name === 'snack');
    const used = await waitFor(() => countItem(c.bot, 'bread') < 8, 2000); // the slot update can lag the food update
    return { ok: ate && used, detail: `${h?.note ?? h?.error ?? 'did not eat'} | food ${c.bot.food}` };
  },

  async 'starving-interrupts'(c) {
    cmd(`give ${c.name} bread 8`);
    await sleep(500);
    const action = await c.host.startAction();
    cmd(`effect give ${c.name} hunger 60 150`);
    // Snacking waits for idle; at food 6 eating interrupts the action.
    const reason = await Promise.race([action.interrupted, sleep(40_000).then(() => '')]);
    cmd(`effect clear ${c.name} hunger`);
    action.stop();
    await waitFor(() => c.reflexes.history.some((h) => h.name === 'eat'), 10_000);
    const h = c.reflexes.history.find((x) => x.name === 'eat');
    return { ok: /starving/.test(reason) && Boolean(h?.note), detail: `interrupt="${reason}" | ${h?.note ?? h?.error ?? 'no eat'}` };
  },

  async 'lava-escape'(c) {
    cmd(`give ${c.name} water_bucket`);
    await sleep(500);
    await tp(c, LAVA.x + 0.5, P - 1, LAVA.z + 0.5);
    const out = await waitFor(() => c.reflexes.history.some((h) => h.name === 'escape-lava'), 20_000);
    await sleep(3000);
    const h = c.reflexes.history.find((x) => x.name === 'escape-lava');
    const alive = c.bot.health > 0 && c.host.deaths.length === 0;
    return { ok: out && alive && Boolean(h?.note?.startsWith('Escaped')), detail: `${h?.note ?? h?.error ?? 'nothing'} | health ${c.bot.health} | bucket ${countItem(c.bot, 'water_bucket')}` };
  },

  async 'lava-lip'(c) {
    // Lava a block below the ground round it (the Nether's lava sea under a netherrack shore): a bot
    // that slipped in bobbed against the lip for 4 s and burned. It has to dig a way out and get out.
    const x = CX + 8;
    const z = CZ - 14;
    cmd(`fill ${x - 2} ${P} ${z - 2} ${x + 2} ${P} ${z + 2} netherrack`);
    cmd(`fill ${x - 1} ${P} ${z - 1} ${x + 1} ${P} ${z + 1} air`);
    cmd(`fill ${x - 1} ${P - 2} ${z - 1} ${x + 1} ${P - 1} ${z + 1} lava`);
    cmd(`give ${c.name} iron_pickaxe`);
    await sleep(800);
    await tp(c, x + 0.5, P - 1, z + 0.5);
    const out = await waitFor(() => c.reflexes.history.some((h) => h.name === 'escape-lava'), 20_000);
    await sleep(3000);
    const h = c.reflexes.history.find((q) => q.name === 'escape-lava');
    const alive = c.bot.health > 0 && c.host.deaths.length === 0;
    const p = c.bot.entity.position.clone();
    // Out first, then clear it away.
    await tp(c, CX + 0.5, P + 1, CZ + 0.5);
    cmd(`fill ${x - 2} ${P - 2} ${z - 2} ${x + 2} ${P - 1} ${z + 2} dirt`);
    cmd(`fill ${x - 2} ${P} ${z - 2} ${x + 2} ${P} ${z + 2} dirt`);
    cmd(`fill ${x - 2} ${P + 1} ${z - 2} ${x + 2} ${P + 2} ${z + 2} air`);
    return { ok: out && alive && Boolean(h?.note?.startsWith('Escaped')), detail: `${h?.note ?? h?.error ?? 'nothing'} | health ${c.bot.health} | at ${p.floored()}` };
  },

  async 'lava-pocket'(c) {
    // Recording 39's death: the bot stood in a pocket at the level of a lava pool it had taken a
    // bucket from, and the pool ran back into the pocket. Here a pocket 1 by 2 in a lump of stone,
    // with a lava source one block of stone away; the stone goes, and the lava runs at the bot.
    const x = CX - 24;
    const z = CZ + 24;
    const y = P + 14;
    cmd(`fill ${x - 2} ${y - 1} ${z - 2} ${x + 4} ${y + 2} ${z + 2} stone`);
    cmd(`fill ${x} ${y} ${z} ${x} ${y + 1} ${z} air`);
    cmd(`setblock ${x + 2} ${y} ${z} lava`);
    cmd(`give ${c.name} cobblestone 16`);
    await sleep(800);
    await tp(c, x + 0.5, y, z + 0.5);
    await sleep(1500);
    const h0 = c.bot.health;
    cmd(`setblock ${x + 1} ${y} ${z} air`);
    const done = await waitFor(() => c.reflexes.history.some((h) => h.name === 'block-lava'), 8000);
    await sleep(4000);
    const h = c.reflexes.history.find((q) => q.name === 'block-lava');
    const inLava = ['lava', 'escape-lava'].some((n) => c.reflexes.history.some((q) => q.name === n));
    const alive = c.bot.health > 0 && c.host.deaths.length === 0;
    const cells = [new Vec3(x, y, z), new Vec3(x + 1, y, z)].map((q) => c.bot.blockAt(q)?.name ?? '?').join('/');
    const health = c.bot.health;
    await tp(c, CX + 0.5, P + 1, CZ + 0.5);
    cmd(`fill ${x - 2} ${y - 1} ${z - 2} ${x + 4} ${y + 2} ${z + 2} air`);
    return {
      ok: done && alive && !inLava && health >= h0 - 1,
      detail: `${h?.note ?? h?.error ?? 'nothing'} | pocket/gap ${cells} | health ${h0} → ${health} | ${c.reflexes.history.map((q) => q.name).join(',')}`,
    };
  },

  async 'lava-no-blocks'(c) {
    // Lava let out two blocks from a bot on open floor with no blocks to put in its way: a player
    // steps back from it. The step away found no way: the burn just noted (noteBurn) put every step
    // within 2 blocks of the lava over the path search's limit. "could not block it or get away"
    // comes up 18 times in the logs of six runs (what stopped those is not known).
    const x = CX + 30;
    const z = CZ - 30;
    const y = P + 14;
    cmd(`clear ${c.name}`);
    cmd(`fill ${x - 6} ${y - 1} ${z - 6} ${x + 6} ${y - 1} ${z + 6} stone`);
    cmd(`fill ${x - 6} ${y} ${z - 6} ${x + 6} ${y + 2} ${z + 6} air`);
    for (const [dx, dz] of [[1, 0], [3, 0], [2, 1], [2, -1]]) cmd(`setblock ${x + dx} ${y} ${z + dz} stone`);
    cmd(`setblock ${x + 2} ${y} ${z} lava`);
    await sleep(800);
    await tp(c, x + 0.5, y, z + 0.5);
    await sleep(1500);
    const h0 = c.bot.health;
    cmd(`setblock ${x + 1} ${y} ${z} air`);
    const done = await waitFor(() => c.reflexes.history.some((h) => h.name === 'block-lava'), 8000);
    await sleep(4000);
    const h = c.reflexes.history.find((q) => q.name === 'block-lava');
    const inLava = ['lava', 'escape-lava'].some((n) => c.reflexes.history.some((q) => q.name === n));
    const alive = c.bot.health > 0 && c.host.deaths.length === 0;
    const health = c.bot.health;
    const p = c.bot.entity.position.floored();
    await tp(c, CX + 0.5, P + 1, CZ + 0.5);
    cmd(`fill ${x - 7} ${y - 1} ${z - 7} ${x + 7} ${y + 2} ${z + 7} air`);
    return {
      ok: done && alive && !inLava && health >= h0 - 1 && /stepped away/.test(h?.note ?? ''),
      detail: `${h?.note ?? h?.error ?? 'nothing'} | health ${h0} → ${health} | at ${p} | ${c.reflexes.history.map((q) => q.name).join(',')}`,
    };
  },

  async 'standing-in-fire'(c) {
    // Fire on netherrack never burns out: a bot that stood in it eating (as one did, to death) only loses food.
    const x = CX + 6;
    const z = CZ - 6;
    cmd(`setblock ${x} ${P} ${z} netherrack`);
    cmd(`setblock ${x} ${P + 1} ${z} fire`);
    await sleep(500);
    await tp(c, x + 0.5, P + 1, z + 0.5);
    const done = await waitFor(() => c.reflexes.history.some((h) => h.name === 'leave-fire'), 10_000);
    await sleep(9000);
    const h = c.reflexes.history.find((x) => x.name === 'leave-fire');
    const alive = c.bot.health > 0 && c.host.deaths.length === 0;
    const clear = fireAround(c.bot).length === 0;
    return { ok: done && alive && clear && c.bot.health >= 8, detail: `${h?.note ?? h?.error ?? 'nothing'} | health ${c.bot.health}` };
  },

  async 'magma-floor'(c) {
    // An action ended on magma and the eat reflex stood there eating, burning from 12 health to 0.
    const x = CX - 6;
    const z = CZ + 6;
    cmd(`fill ${x - 1} ${P} ${z - 1} ${x + 1} ${P} ${z + 1} magma_block`);
    cmd(`give ${c.name} bread 8`);
    cmd(`effect give ${c.name} hunger 10 255 true`);
    await waitFor(() => c.bot.food <= 14, 10_000);
    cmd(`effect clear ${c.name} hunger`);
    cmd(`damage ${c.name} 8 minecraft:generic`);
    await sleep(500);
    await tp(c, x + 0.5, P + 1, z + 0.5);
    const done = await waitFor(() => c.reflexes.history.some((h) => h.name === 'hot-floor'), 10_000);
    await sleep(6000);
    const h = c.reflexes.history.find((x) => x.name === 'hot-floor');
    const alive = c.bot.health > 0 && c.host.deaths.length === 0;
    const off = !hotFloor(c.bot);
    const order = c.reflexes.history.map((x) => x.name).join(',');
    return { ok: done && alive && off && c.bot.health >= 8, detail: `${h?.note ?? h?.error ?? 'nothing'} | health ${c.bot.health} food ${c.bot.food} | ${order}` };
  },

  async 'idle-under-water'(c) {
    await tp(c, POOL.x + 0.5, P - 5, POOL.z + 0.5);
    const done = await waitFor(() => c.reflexes.history.some((h) => h.name === 'leave-water'), 40_000);
    const h = c.reflexes.history.find((x) => x.name === 'leave-water');
    const dry = !(c.bot.entity as unknown as { isInWater?: boolean }).isInWater;
    return { ok: done && dry && c.bot.health >= 18, detail: `${h?.note ?? h?.error ?? 'nothing'} | in water: ${!dry}` };
  },

  async 'bank-lip'(c) {
    // Recording 41's bank, built: water two deep, the bank one block over the water, rock two blocks
    // over the bank (a pool in a cave). Counted out after one tick on the bank's lip, the reflex ran
    // 60 times in 90 s here and the bot was still in the water; it must get out and stay out.
    const [bx, by, bz] = [CX, P, CZ + 100];
    cmd(`forceload add ${bx - 16} ${bz - 16} ${bx + 16} ${bz + 16}`);
    cmd(`fill ${bx - 8} ${by - 2} ${bz - 8} ${bx + 8} ${by + 6} ${bz + 8} air`);
    cmd(`fill ${bx - 6} ${by - 1} ${bz - 6} ${bx + 6} ${by + 1} ${bz + 6} stone`);
    cmd(`fill ${bx - 3} ${by} ${bz - 3} ${bx + 3} ${by + 1} ${bz + 3} water`);
    cmd(`fill ${bx - 6} ${by + 4} ${bz - 6} ${bx + 6} ${by + 4} ${bz + 6} stone`);
    await sleep(1000);
    await tp(c, bx + 0.5, by, bz - 3 + 0.5);
    await sleep(60_000);
    const runs = c.reflexes.history.filter((h) => h.name === 'leave-water');
    const dry = !(c.bot.entity as unknown as { isInWater?: boolean }).isInWater && c.bot.entity.onGround;
    return {
      ok: runs.length >= 1 && runs.length <= 3 && dry && c.bot.entity.position.y >= by + 2,
      detail: `${runs.length} leave-water runs in 60 s; at ${c.bot.entity.position.floored()} ${dry ? 'dry' : 'in the water'} | ${runs[0]?.note ?? runs[0]?.error ?? 'nothing'}`,
    };
  },

  async 'sea-cliff'(c) {
    return seaCliff(c, false);
  },

  async 'sea-cliff-busy'(c) {
    // The same at night with the agent's turns going on through it, as in the run: an explore that
    // a water reflex interrupts, a wait of up to 30 s for calm, then the next explore anyway.
    return seaCliff(c, true);
  },

  async 'open-sea'(c) {
    // Deep water with no bank it can climb onto (walls three blocks over the water): it has to keep its
    // head up while the way out finds nothing. One at sea came up for air, stood still 18 s while the
    // pathfinder found no way to a bank, sank 8 blocks to the bottom and drowned.
    const x0 = CX + 40;
    const z0 = CZ + 40;
    const y0 = P + 30;
    cmd(`fill ${x0} ${y0} ${z0} ${x0 + 24} ${y0 + 13} ${z0 + 24} bedrock`);
    cmd(`fill ${x0 + 1} ${y0 + 1} ${z0 + 1} ${x0 + 23} ${y0 + 10} ${z0 + 23} water`);
    cmd(`fill ${x0 + 1} ${y0 + 11} ${z0 + 1} ${x0 + 23} ${y0 + 13} ${z0 + 23} air`);
    await sleep(1000);
    await tp(c, x0 + 12.5, y0 + 1, z0 + 12.5);
    let minAir = 20;
    let low = c.bot.health;
    const watch = setInterval(() => {
      minAir = Math.min(minAir, readAir(c.bot));
      low = Math.min(low, c.bot.health);
    }, 100);
    await sleep(60_000);
    clearInterval(watch);
    await sleep(1500); // a death is only recorded a moment after it happens
    const notes = c.reflexes.history.filter((h) => h.name === 'leave-water' || h.name === 'surface').map((h) => `${h.name}: ${h.note ?? h.error}`);
    const alive = c.host.deaths.length === 0 && c.bot.health > 0;
    cmd(`fill ${x0} ${y0} ${z0} ${x0 + 24} ${y0 + 13} ${z0 + 24} air`);
    await tp(c, CX + 0.5, P + 1, CZ + 0.5);
    return { ok: alive && low >= 10, detail: `${notes.slice(-3).join(' / ')} | lowest air ${minAir}, lowest health ${low.toFixed(1)}, ${alive ? 'alive' : 'dead'}` };
  },

  async 'drowning-interrupts'(c) {
    // Take control first, then dive: otherwise the idle-in-water reflex gets there before the action.
    const action = await c.host.startAction();
    await tp(c, POOL.x + 0.5, P - 5, POOL.z + 0.5);
    const reason = await Promise.race([action.interrupted, sleep(40_000).then(() => '')]);
    action.stop();
    await waitFor(() => !c.reflexes.busy && c.reflexes.history.some((h) => h.name === 'surface'), 40_000);
    const h = c.reflexes.history.find((x) => x.name === 'surface');
    return { ok: /air/.test(reason) && c.bot.health >= 16, detail: `interrupt="${reason}" | ${h?.note ?? h?.error ?? 'nothing'} | health ${c.bot.health}` };
  },

  async 'flooded-tunnel'(c) {
    // A dry passage that dips into a sump: 35 blocks of water with a rock roof and no air, then dry
    // again. A long-run bot drowned twice on routes like this. Asked to walk through, it has to
    // refuse before it goes in; sent in anyway, it has to turn back to the air it left.
    const x0 = CX - 22;
    const y0 = P + 20;
    const z0 = CZ - 26;
    cmd(`fill ${x0 - 1} ${y0} ${z0 - 1} ${x0 + 45} ${y0 + 6} ${z0 + 1} bedrock`);
    cmd(`fill ${x0} ${y0 + 4} ${z0} ${x0 + 44} ${y0 + 5} ${z0} air`);
    cmd(`fill ${x0 + 4} ${y0 + 1} ${z0} ${x0 + 40} ${y0 + 3} ${z0} water`);
    cmd(`fill ${x0 + 5} ${y0 + 4} ${z0} ${x0 + 39} ${y0 + 4} ${z0} bedrock`);
    await sleep(1000);
    const ctx = (signal: AbortSignal, ms: number): SkillContext => ({ bot: c.bot, mcData: c.mcData, signal, deadline: Date.now() + ms, log: (m) => log.info(`  ${m}`) });
    const goal = new goals.GoalBlock(x0 + 43, y0 + 4, z0);
    let minAir = 20;
    const watch = setInterval(() => (minAir = Math.min(minAir, readAir(c.bot))), 100);
    try {
      // 1: asked to walk through. The planned route is refused before the bot is in the water.
      await tp(c, x0 + 1.5, y0 + 4, z0 + 0.5);
      let refused = '';
      const a1 = await c.host.startAction();
      try {
        await gotoGoal(ctx(new AbortController().signal, 40_000), goal, 30_000);
        refused = 'walked through';
      } catch (e) {
        refused = (e as Error).message;
      } finally {
        a1.stop();
      }
      const air1 = minAir;
      const dry1 = !headUnderWater(c.bot) && c.bot.entity.position.y >= y0 + 3.5;
      // 2: sent in anyway (as a route planned in pieces would): it has to come back for air.
      await waitFor(() => !c.reflexes.busy, 10_000);
      await tp(c, x0 + 1.5, y0 + 4, z0 + 0.5);
      minAir = 20;
      const ac = new AbortController();
      const a2 = await c.host.startAction();
      void a2.interrupted.then(() => ac.abort());
      const swim = gotoGoal(ctx(ac.signal, 60_000), goal, 50_000, { longSwim: true }).then(() => 'reached the far end', (e: Error) => e.message);
      const reason = await Promise.race([a2.interrupted, sleep(45_000).then(() => '')]);
      a2.stop();
      ac.abort();
      const swam = await swim;
      await waitFor(() => !c.reflexes.busy && !headUnderWater(c.bot), 40_000);
      await sleep(1500); // a death is only recorded a moment after it happens
      const p = c.bot.entity.position.clone();
      const alive = c.host.deaths.length === 0 && c.bot.health >= 12 && !headUnderWater(c.bot);
      const notes = c.reflexes.history.filter((h) => h.name === 'surface').map((h) => h.note ?? h.error);
      return {
        ok: /under water/.test(refused) && dry1 && air1 >= 19 && (alive || /far end/.test(swam)),
        detail: `refused="${refused.slice(0, 90)}" air ${air1} | 2: interrupt="${reason}" walk="${swam.slice(0, 60)}" | ${notes.at(-1) ?? 'no surface run'} | health ${c.bot.health} air low ${minAir} | at ${p.floored()}`,
      };
    } finally {
      clearInterval(watch);
      // Down to the platform first: the tunnel floor is 20 blocks up (the next scenario began with a
      // fall to death when it was cleared from under the bot).
      await tp(c, CX + 0.5, P + 1, CZ + 0.5);
      cmd(`fill ${x0 - 1} ${y0} ${z0 - 1} ${x0 + 45} ${y0 + 6} ${z0 + 1} air`);
    }
  },

  async 'falling-shaft'(c) {
    // Side run 11: the bot at the foot of a 1-wide shaft it had dug up to an aquifer, the water falling
    // down the shaft onto it, 14 blocks of water over it capped with rock and no air anywhere near.
    // It swam up into the aquifer, back down for its last breath at the foot, and drowned. It has to
    // put a block over its head (it carries cobblestone), and the water round it runs dry.
    const x0 = CX + 80;
    const z0 = CZ - 60;
    const y0 = P + 30;
    cmd(`forceload add ${x0 - 16} ${z0 - 16} ${x0 + 16} ${z0 + 16}`);
    cmd(`fill ${x0 - 3} ${y0} ${z0 - 3} ${x0 + 3} ${y0 + 16} ${z0 + 3} bedrock`);
    cmd(`fill ${x0 - 2} ${y0 + 7} ${z0 - 2} ${x0 + 2} ${y0 + 14} ${z0 + 2} water`);
    cmd(`fill ${x0} ${y0 + 1} ${z0} ${x0} ${y0 + 5} ${z0} air`);
    cmd(`setblock ${x0} ${y0 + 6} ${z0} stone`);
    cmd(`give ${c.name} cobblestone 16`);
    await sleep(1000);
    await tp(c, x0 + 0.5, y0 + 1, z0 + 0.5);
    await sleep(1500);
    const before = c.reflexes.history.length;
    let minAir = 20;
    let low = c.bot.health;
    const watch = setInterval(() => {
      minAir = Math.min(minAir, readAir(c.bot));
      low = Math.min(low, c.bot.health);
    }, 100);
    try {
      cmd(`setblock ${x0} ${y0 + 6} ${z0} water`);
      const ran = await waitFor(() => c.reflexes.history.slice(before).some((h) => h.name === 'leave-water' || h.name === 'surface'), 40_000);
      await waitFor(() => !c.reflexes.busy, 30_000);
      await sleep(3000); // a death is only recorded a moment after it happens; the water runs dry
      const notes = c.reflexes.history.slice(before).filter((h) => h.name === 'leave-water' || h.name === 'surface').map((h) => `${h.name}: ${h.note ?? h.error}`);
      const alive = c.host.deaths.length === 0 && c.bot.health > 0;
      const dry = !headUnderWater(c.bot);
      return {
        ok: ran && alive && dry && low >= 18 && notes.some((n) => /over its head/.test(n)),
        detail: `${notes.slice(-2).join(' / ') || 'no water reflex'} | lowest air ${minAir}, lowest health ${low.toFixed(1)}, ${alive ? 'alive' : 'dead'}, head ${dry ? 'dry' : 'in water'} at ${c.bot.entity.position.floored()}`,
      };
    } finally {
      clearInterval(watch);
      await tp(c, CX + 0.5, P + 1, CZ + 0.5);
      cmd(`fill ${x0 - 3} ${y0} ${z0 - 3} ${x0 + 3} ${y0 + 16} ${z0 + 3} air`);
      cmd(`forceload remove ${x0 - 16} ${z0 - 16} ${x0 + 16} ${z0 + 16}`);
    }
  },

  async 'side-spill'(c) {
    // Recording 90: the bot filled its bucket from a pool beside its branch mine at y 18 and was left
    // in a one-block pocket with the pool running in over its head through a one-wide gap (the head
    // level 2, the gap level 1), rock over its head and the way out east one block high. Leave-water
    // and surface ran 14 times in 8 minutes, 30 s each, and never got it out. It has to block the gap
    // (it carries cobblestone), and the water over its head runs dry.
    const x0 = CX + 80;
    const z0 = CZ + 140;
    const y0 = P + 30;
    cmd(`forceload add ${x0 - 16} ${z0 - 16} ${x0 + 16} ${z0 + 16}`);
    cmd(`fill ${x0 - 3} ${y0 - 3} ${z0 - 2} ${x0 + 3} ${y0 + 4} ${z0 + 6} stone`);
    cmd(`fill ${x0 - 2} ${y0} ${z0 + 2} ${x0} ${y0 + 1} ${z0 + 4} water`);
    cmd(`fill ${x0 - 2} ${y0 + 2} ${z0 + 2} ${x0} ${y0 + 3} ${z0 + 4} air`);
    cmd(`fill ${x0} ${y0} ${z0} ${x0} ${y0 + 1} ${z0} air`);
    cmd(`setblock ${x0 + 1} ${y0} ${z0} air`);
    cmd(`setblock ${x0 + 1} ${y0 - 1} ${z0} air`);
    cmd(`give ${c.name} cobblestone 16`);
    await sleep(1000);
    await tp(c, x0 + 0.5, y0, z0 + 0.5);
    await sleep(1500);
    const before = c.reflexes.history.length;
    let minAir = 20;
    let low = c.bot.health;
    const watch = setInterval(() => {
      minAir = Math.min(minAir, readAir(c.bot));
      low = Math.min(low, c.bot.health);
    }, 100);
    try {
      cmd(`setblock ${x0} ${y0 + 1} ${z0 + 1} air`);
      const ran = await waitFor(() => c.reflexes.history.slice(before).some((h) => h.name === 'leave-water' || h.name === 'surface'), 40_000);
      await waitFor(() => !c.reflexes.busy, 35_000);
      await sleep(3000); // a death is only recorded a moment after it happens; the water runs dry
      const notes = c.reflexes.history.slice(before).filter((h) => h.name === 'leave-water' || h.name === 'surface').map((h) => `${h.name}: ${h.note ?? h.error}`);
      const alive = c.host.deaths.length === 0 && c.bot.health > 0;
      const dry = !headUnderWater(c.bot);
      return {
        ok: ran && alive && dry && low >= 18 && notes.some((n) => /in the gap/.test(n)),
        detail: `${notes.slice(-2).join(' / ') || 'no water reflex'} | ${notes.length} water reflex runs, lowest air ${minAir}, lowest health ${low.toFixed(1)}, ${alive ? 'alive' : 'dead'}, head ${dry ? 'dry' : 'in water'} at ${c.bot.entity.position.floored()}`,
      };
    } finally {
      clearInterval(watch);
      await tp(c, CX + 0.5, P + 1, CZ + 0.5);
      cmd(`fill ${x0 - 3} ${y0 - 3} ${z0 - 2} ${x0 + 3} ${y0 + 4} ${z0 + 6} air`);
      cmd(`forceload remove ${x0 - 16} ${z0 - 16} ${x0 + 16} ${z0 + 16}`);
    }
  },

  async 'bucket-dive'(c) {
    // Recording 48: the only water in reach of fillBucket lay at the end of a flooded passage, and
    // the bot swam in for it 15 turns running; each time the surface reflex called the action off at
    // air 11-12 ("8 blocks of swimming from the nearest air") and nothing marked the pool. Here, 20
    // blocks up in bedrock: a dry room, a 1-wide 2-high passage of kelp (water to swim in, nothing a
    // bucket can take or see through) 9 blocks long, and past it a sealed pool of water. Two calls of
    // fillBucket, each as an action the reflexes can interrupt. 120 blocks off the arena, whose
    // deep pool is in the bucket's 48-block search and open to the sky (it went there first).
    const x0 = CX + 120;
    const y0 = P + 20;
    const z0 = CZ + 120;
    cmd(`forceload add ${x0 - 4} ${z0 - 4} ${x0 + 24} ${z0 + 4}`);
    cmd(`fill ${x0 - 4} ${y0 - 3} ${z0 - 4} ${x0 + 24} ${y0 + 8} ${z0 + 4} air`);
    cmd(`fill ${x0 - 1} ${y0} ${z0 - 1} ${x0 + 20} ${y0 + 4} ${z0 + 1} bedrock`);
    cmd(`fill ${x0} ${y0 + 1} ${z0} ${x0 + 2} ${y0 + 2} ${z0} air`);
    cmd(`fill ${x0 + 3} ${y0 + 1} ${z0} ${x0 + 11} ${y0 + 1} ${z0} kelp_plant`);
    cmd(`fill ${x0 + 3} ${y0 + 2} ${z0} ${x0 + 11} ${y0 + 2} ${z0} kelp`);
    cmd(`fill ${x0 + 12} ${y0 + 1} ${z0} ${x0 + 16} ${y0 + 2} ${z0} water`);
    await sleep(1000);
    const { fillBucket } = await import('../../src/skills/advanced.js');
    const ctx = (signal: AbortSignal, ms: number): SkillContext => ({ bot: c.bot, mcData: c.mcData, signal, deadline: Date.now() + ms, log: (m) => log.info(`  ${m}`) });
    let minAir = 20;
    let deepest = 0;
    const watch = setInterval(() => {
      minAir = Math.min(minAir, readAir(c.bot));
      if (headUnderWater(c.bot)) deepest = Math.max(deepest, Math.floor(c.bot.entity.position.x) - x0 - 2);
    }, 100);
    const call = async (): Promise<{ result: string; reason: string; air: number; deep: number }> => {
      await waitFor(() => !c.reflexes.busy && !headUnderWater(c.bot), 30_000);
      await tp(c, x0 + 1.5, y0 + 1, z0 + 0.5);
      await sleep(1500);
      minAir = 20;
      deepest = 0;
      const ac = new AbortController();
      const a = await c.host.startAction();
      let reason = '';
      void a.interrupted.then((r) => {
        reason = r;
        ac.abort();
      });
      const result = await fillBucket(ctx(ac.signal, 60_000), 'water').then(
        (r) => r,
        (e: Error) => `threw: ${e.message}`,
      );
      a.stop();
      if (reason === 'stopped by test') reason = '';
      return { result, reason, air: minAir, deep: deepest };
    };
    try {
      cmd(`give ${c.name} bucket 1`);
      await sleep(800);
      const first = await call();
      const second = await call();
      await waitFor(() => !c.reflexes.busy && !headUnderWater(c.bot), 30_000);
      await sleep(1500);
      const alive = c.host.deaths.length === 0 && c.bot.health >= 16;
      const filled = countItem(c.bot, 'water_bucket') > 0;
      const line = (n: number, r: typeof first) => `${n}: ${r.result.slice(0, 120)} | interrupt="${r.reason}" | air low ${r.air}, ${r.deep} blocks in`;
      // It went in (the scene is as recording 48's), was not called off by the reflex either time, and
      // was not sent back in once it had turned back; or it came back with the water, unhurt.
      const ok = alive && first.deep >= 3 && (filled || (!first.reason && !second.reason && second.deep === 0));
      return { ok, detail: `${line(1, first)} || ${line(2, second)} | ${filled ? 'a water bucket' : 'no water'}, health ${c.bot.health}` };
    } finally {
      clearInterval(watch);
      await tp(c, CX + 0.5, P + 1, CZ + 0.5);
      cmd(`fill ${x0 - 1} ${y0} ${z0 - 1} ${x0 + 20} ${y0 + 4} ${z0 + 1} air`);
      cmd(`forceload remove ${x0 - 4} ${z0 - 4} ${x0 + 24} ${z0 + 4}`);
    }
  },

  async 'mud-overhang'(c) {
    // Recording 49 drowned in a mangrove swamp just after filling its bucket. It stood in water 3 deep
    // with air straight over it; the next row north was water under a 2-block lip of mud, with the
    // banks on top of the lip 3 blocks over the water. Leave-water took the nearest of those banks,
    // pushed in under the lip for it (no air there), and its breaths were jumps straight up into the
    // mud: air 0, health 20 to 0 in 40 s. The one bank a block over the water lay 6 blocks south.
    // Here, 20 blocks up: that pool in mud on a stone floor, and the bot dropped in where it stood.
    const x0 = CX + 120;
    const y0 = P + 20;
    const z0 = CZ - 120;
    cmd(`forceload add ${x0 - 4} ${z0 - 6} ${x0 + 10} ${z0 + 12}`);
    cmd(`fill ${x0 - 4} ${y0 - 2} ${z0 - 6} ${x0 + 10} ${y0 + 10} ${z0 + 12} air`);
    cmd(`fill ${x0 - 1} ${y0} ${z0 - 3} ${x0 + 7} ${y0} ${z0 + 9} stone`);
    // Mud banks 3 over the water all round, the lip over the north row, and the low bank south.
    cmd(`fill ${x0 - 1} ${y0 + 1} ${z0 - 3} ${x0 + 7} ${y0 + 5} ${z0 + 5} mud`);
    cmd(`fill ${x0 - 1} ${y0 + 1} ${z0 + 6} ${x0 + 7} ${y0 + 4} ${z0 + 9} mud`);
    cmd(`fill ${x0} ${y0 + 1} ${z0} ${x0 + 6} ${y0 + 3} ${z0 + 5} water`);
    cmd(`fill ${x0} ${y0 + 4} ${z0} ${x0 + 6} ${y0 + 5} ${z0 + 5} air`);
    cmd(`fill ${x0} ${y0 + 2} ${z0 - 1} ${x0 + 6} ${y0 + 3} ${z0 - 1} water`);
    await sleep(1500);
    let minAir = 20;
    let low = c.bot.health;
    const watch = setInterval(() => {
      minAir = Math.min(minAir, readAir(c.bot));
      low = Math.min(low, c.bot.health);
    }, 100);
    const wet = () => Boolean((c.bot.entity as unknown as { isInWater?: boolean }).isInWater);
    const isOut = () => !wet() && c.bot.entity.onGround && c.host.deaths.length === 0;
    try {
      const started = Date.now();
      await tp(c, x0 + 3.5, y0 + 2, z0 + 0.5);
      const out = await waitFor(() => isOut() && !c.reflexes.busy, 90_000);
      const secs = Math.round((Date.now() - started) / 1000);
      await sleep(1500); // a death is only recorded a moment after it happens
      const p = c.bot.entity.position.clone();
      const notes = c.reflexes.history.filter((h) => h.name === 'leave-water' || h.name === 'surface').map((h) => `${h.name}: ${h.note ?? h.error}`);
      const ok = out && c.host.deaths.length === 0 && low >= 18 && minAir >= 3;
      return { ok, detail: `${out ? `out after ${secs} s` : 'still in the water'} at ${p.floored()} | health low ${low}, air low ${minAir}, deaths ${c.host.deaths.length} | ${notes.length} runs: ${notes.slice(-3).join(' / ').slice(0, 500)}` };
    } finally {
      clearInterval(watch);
      await tp(c, CX + 0.5, P + 1, CZ + 0.5);
      cmd(`fill ${x0 - 1} ${y0} ${z0 - 3} ${x0 + 7} ${y0 + 6} ${z0 + 9} air`);
      cmd(`forceload remove ${x0 - 4} ${z0 - 6} ${x0 + 10} ${z0 + 12}`);
    }
  },

  async 'swamp-lip'(c) {
    // Recording 49's drowning spot itself: the blocks round (2199649, 61, -1800737) as seed 12345
    // makes them, copied from a server that had never loaded them (fixtures/swamp-lip.json), in a
    // stone shell as high as the banks (the pool goes on west in the world). A pool 4 to 5 deep in a
    // mangrove swamp; the bot's column open to the sky, the row north of it water under a 2-block lip
    // of mud. It is dropped in where recording 49's leave-water began, an iron pickaxe on it as then.
    const fix = JSON.parse(fs.readFileSync(new URL('./fixtures/swamp-lip.json', import.meta.url), 'utf8')) as {
      origin: [number, number, number];
      palette: Record<string, string>;
      layers: string[][];
    };
    const [ox, oy, oz] = fix.origin;
    const X0 = CX - 150;
    const Y0 = P + 10;
    const Z0 = CZ + 150;
    const sx = fix.layers[0]![0]!.length;
    const sy = fix.layers.length;
    const sz = fix.layers[0]!.length;
    const at = (wx: number, wy: number, wz: number) => new Vec3(X0 + wx - ox, Y0 + wy - oy, Z0 + wz - oz);
    cmd(`forceload add ${X0 - 4} ${Z0 - 4} ${X0 + sx + 4} ${Z0 + sz + 4}`);
    cmd(`fill ${X0 - 4} ${Y0 - 2} ${Z0 - 4} ${X0 + sx + 4} ${Y0 + sy + 4} ${Z0 + sz + 4} air`);
    cmd(`fill ${X0 - 1} ${Y0 - 1} ${Z0 - 1} ${X0 + sx} ${Y0 + 9} ${Z0 + sz} stone`);
    // Row by row, runs of one block as one fill; water last, so nothing flows while it is built.
    for (const pass of ['solid', 'water']) {
      for (let y = 0; y < sy; y++)
        for (let z = 0; z < sz; z++) {
          const row = fix.layers[y]![z]!;
          for (let x = 0; x < sx; ) {
            let e = x;
            while (e + 1 < sx && row[e + 1] === row[x]) e++;
            const name = fix.palette[row[x]!]!;
            if ((pass === 'water') === name.startsWith('water')) cmd(`fill ${X0 + x} ${Y0 + y} ${Z0 + z} ${X0 + e} ${Y0 + y} ${Z0 + z} ${name}`);
            x = e + 1;
          }
        }
      await sleep(1500);
    }
    let minAir = 20;
    let low = c.bot.health;
    const watch = setInterval(() => {
      minAir = Math.min(minAir, readAir(c.bot));
      low = Math.min(low, c.bot.health);
    }, 100);
    const wet = () => Boolean((c.bot.entity as unknown as { isInWater?: boolean }).isInWater);
    const isOut = () => !wet() && c.bot.entity.onGround && c.host.deaths.length === 0;
    try {
      cmd(`give ${c.name} iron_pickaxe 1`);
      await sleep(800);
      const start = at(2199649, 61, -1800738);
      const started = Date.now();
      await tp(c, start.x + 0.5, start.y, start.z + 0.5);
      const out = await waitFor(() => (isOut() && !c.reflexes.busy) || c.host.deaths.length > 0, 90_000);
      const secs = Math.round((Date.now() - started) / 1000);
      await sleep(1500); // a death is only recorded a moment after it happens
      const p = c.bot.entity.position.clone();
      const rel = `${Math.floor(p.x) - X0 + ox}, ${Math.floor(p.y) - Y0 + oy}, ${Math.floor(p.z) - Z0 + oz}`;
      const notes = c.reflexes.history.filter((h) => h.name === 'leave-water' || h.name === 'surface').map((h) => `${h.name}: ${h.note ?? h.error}`);
      const dead = c.host.deaths.length > 0;
      const ok = out && !dead && isOut() && low >= 18 && minAir >= 3;
      return { ok, detail: `${dead ? 'died' : isOut() ? `out after ${secs} s` : 'still in the water'} at (${rel}) in the world's terms | health low ${low}, air low ${minAir} | ${notes.length} runs: ${notes.slice(-3).join(' / ').slice(0, 500)}` };
    } finally {
      clearInterval(watch);
      await tp(c, CX + 0.5, P + 1, CZ + 0.5);
      cmd(`fill ${X0 - 1} ${Y0 - 1} ${Z0 - 1} ${X0 + sx} ${Y0 + sy} ${Z0 + sz} air`);
      cmd(`forceload remove ${X0 - 4} ${Z0 - 4} ${X0 + sx + 4} ${Z0 + sz + 4}`);
    }
  },

  async 'flooded-cave'(c) {
    // A sealed room full of water with the only air 12 blocks off, through a gap in the ceiling at the
    // far end (a bot drowned in a flooded cave in a long run): it has to start for it early and swim
    // there round the walls, not jump at the ceiling.
    const x0 = CX - 26;
    const y0 = P + 10;
    const z0 = CZ - 20;
    cmd(`fill ${x0} ${y0} ${z0 - 2} ${x0 + 16} ${y0 + 4} ${z0 + 2} stone hollow`);
    cmd(`fill ${x0 + 1} ${y0 + 1} ${z0 - 1} ${x0 + 15} ${y0 + 3} ${z0 + 1} water`);
    cmd(`setblock ${x0 + 14} ${y0 + 4} ${z0} air`);
    await sleep(700);
    const action = await c.host.startAction();
    await tp(c, x0 + 2.5, y0 + 1, z0 + 0.5);
    const reason = await Promise.race([action.interrupted, sleep(40_000).then(() => '')]);
    action.stop();
    await waitFor(() => !c.reflexes.busy && c.reflexes.history.some((h) => h.name === 'surface'), 40_000);
    const h = c.reflexes.history.find((x) => x.name === 'surface');
    await sleep(1500); // a death is only recorded a moment after it happens
    const p = c.bot.entity.position.clone();
    const alive = c.host.deaths.length === 0 && c.bot.health > 0 && Math.abs(p.x - (x0 + 8)) < 12 && Math.abs(p.y - y0) < 8;
    cmd(`fill ${x0} ${y0} ${z0 - 2} ${x0 + 16} ${y0 + 5} ${z0 + 2} air`);
    return { ok: alive && /air/.test(reason), detail: `interrupt="${reason}" | ${h?.note ?? h?.error ?? 'nothing'} | health ${c.bot.health} | at ${p.floored()}` };
  },

  async 'flooded-dive'(c) {
    // A sealed room 11 deep, full of water, the bot at its top under the rock: the only air is in a
    // second room 9 blocks down and 5 across, through a passage at the bottom, over water a block
    // deep. A late-chain bot swam out of a flooded cave by a way that went 3 to 6 blocks down before
    // it went across to the air; sinking at half a block a second, it drowned the second time. It has
    // to dive (sneak in water, as a player holds shift) and get there with no health lost to the water.
    const x0 = CX - 26;
    const y0 = P + 22;
    const z0 = CZ - 28;
    cmd(`fill ${x0 - 1} ${y0 - 1} ${z0 - 2} ${x0 + 10} ${y0 + 12} ${z0 + 2} stone`);
    cmd(`fill ${x0} ${y0} ${z0 - 1} ${x0 + 3} ${y0 + 10} ${z0 + 1} water`);
    cmd(`fill ${x0 + 4} ${y0} ${z0} ${x0 + 5} ${y0 + 1} ${z0} water`);
    cmd(`fill ${x0 + 6} ${y0} ${z0 - 1} ${x0 + 8} ${y0 + 1} ${z0 + 1} water`);
    cmd(`fill ${x0 + 6} ${y0 + 2} ${z0 - 1} ${x0 + 8} ${y0 + 4} ${z0 + 1} air`);
    await sleep(700);
    const lost: number[] = [];
    let hp = c.bot.health;
    const onHealth = () => {
      if (c.bot.health < hp && readAir(c.bot) === 0) lost.push(hp - c.bot.health);
      hp = c.bot.health;
    };
    c.bot.on('health', onHealth);
    const before = c.reflexes.history.length;
    const action = await c.host.startAction();
    await tp(c, x0 + 1.5, y0 + 9, z0 + 0.5);
    const t0 = Date.now();
    const reason = await Promise.race([action.interrupted, sleep(40_000).then(() => '')]);
    action.stop();
    const headOut = () => !isWaterBlock(c.bot.blockAt(c.bot.entity.position.offset(0, 1.62, 0)));
    const out = await waitFor(headOut, 40_000);
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    await waitFor(() => !c.reflexes.busy, 30_000);
    await sleep(1500); // a death is only recorded a moment after it happens
    c.bot.removeListener('health', onHealth);
    const p = c.bot.entity.position.clone();
    const drowned = lost.reduce((a, b) => a + b, 0);
    const notes = c.reflexes.history.slice(before).filter((h) => h.name === 'surface' || h.name === 'leave-water').map((h) => `${h.name}: ${h.note ?? h.error}`);
    cmd(`fill ${x0 - 1} ${y0 - 1} ${z0 - 2} ${x0 + 10} ${y0 + 12} ${z0 + 2} air`);
    return {
      ok: out && c.host.deaths.length === 0 && drowned === 0,
      detail: `interrupt="${reason}" | head out of the water ${out ? `${secs} s after the tp` : 'never'}, ${drowned} health lost to the water, health ${c.bot.health}, at ${p.floored()} | ${notes.join(' / ').slice(0, 400) || 'nothing'}`,
    };
  },

  async 'lake-overhang'(c) {
    return lakeOverhang(c, false);
  },

  async 'lake-overhang-drowned'(c) {
    // The same, with a drowned at the bot (as in recording 28): its hits knock the bot off its way.
    return lakeOverhang(c, true);
  },

  async perched(c) {
    // Recording 28 came back from a death onto the crown of a tree whose trunk it had cut at the
    // start: leaves 6 blocks over the ground and nothing under them. Every walk was "No path to the
    // goal!" (the pathfinder drops 3 blocks at most) for 450 turns. It has to jump down, as a player does.
    const x0 = CX + 18;
    const z0 = CZ - 18;
    const leaves = 'oak_leaves[persistent=true]';
    cmd(`fill ${x0 - 2} ${P + 6} ${z0 - 2} ${x0 + 2} ${P + 6} ${z0 + 2} ${leaves}`);
    cmd(`fill ${x0 - 2} ${P + 7} ${z0 - 2} ${x0 + 2} ${P + 8} ${z0 + 2} ${leaves} hollow`);
    cmd(`fill ${x0 - 1} ${P + 7} ${z0 - 1} ${x0 + 1} ${P + 8} ${z0 + 1} air`);
    await sleep(700);
    const ctx = (signal: AbortSignal, ms: number): SkillContext => ({ bot: c.bot, mcData: c.mcData, signal, deadline: Date.now() + ms, log: (m) => log.info(`  ${m}`) });
    try {
      await tp(c, x0 + 0.5, P + 7, z0 + 0.5);
      await sleep(1000);
      const before = c.bot.health;
      const action = await c.host.startAction();
      let walk = '';
      try {
        await gotoGoal(ctx(new AbortController().signal, 40_000), new goals.GoalNear(x0 + 10, P + 1, z0, 1), 30_000);
        walk = 'got there';
      } catch (e) {
        walk = (e as Error).message;
      } finally {
        action.stop();
      }
      await sleep(1500); // a death is only recorded a moment after it happens
      const p = c.bot.entity.position.clone();
      const there = p.distanceTo(new Vec3(x0 + 10.5, P + 1, z0 + 0.5)) < 2.5;
      return {
        ok: there && c.host.deaths.length === 0 && c.bot.health >= 14,
        detail: `${walk.slice(0, 120)} | health ${before} → ${c.bot.health} | at ${p.floored()}`,
      };
    } finally {
      cmd(`fill ${x0 - 2} ${P + 6} ${z0 - 2} ${x0 + 2} ${P + 8} ${z0 + 2} air`);
    }
  },

  async 'steep-pool'(c) {
    // Idle in a 3-deep pool whose banks stand 2 blocks over the water: no jumping out from the
    // surface. A long-run bot in a pool like this was lifted to the surface 30 times in a row while
    // the action that could have dug it out waited; it has to dig a step into the bank and get out.
    const x0 = CX + 26;
    const y0 = P + 10;
    const z0 = CZ + 20;
    cmd(`fill ${x0 - 4} ${y0} ${z0 - 4} ${x0 + 4} ${y0 + 5} ${z0 + 4} stone`);
    cmd(`fill ${x0 - 1} ${y0 + 4} ${z0 - 1} ${x0 + 1} ${y0 + 5} ${z0 + 1} air`);
    cmd(`fill ${x0 - 1} ${y0 + 1} ${z0 - 1} ${x0 + 1} ${y0 + 3} ${z0 + 1} water`);
    cmd(`give ${c.name} stone_pickaxe`);
    await sleep(700);
    await tp(c, x0 + 0.5, y0 + 1, z0 + 0.5);
    const wet = () => Boolean((c.bot.entity as unknown as { isInWater?: boolean }).isInWater);
    const out = await waitFor(() => !wet() && c.bot.entity.onGround && c.bot.entity.position.y >= y0 + 4.5, 75_000);
    await waitFor(() => !c.reflexes.busy, 20_000);
    const p = c.bot.entity.position.clone();
    const notes = c.reflexes.history.filter((h) => h.name === 'leave-water').map((h) => h.note ?? h.error);
    cmd(`fill ${x0 - 4} ${y0} ${z0 - 4} ${x0 + 4} ${y0 + 6} ${z0 + 4} air`);
    return {
      ok: out && c.host.deaths.length === 0,
      detail: `${out ? 'out' : 'still in'} at ${p.floored()} after ${notes.length} leave-water run(s) | ${notes.at(-1) ?? 'none'}`,
    };
  },

  async 'steep-pool-low-air'(c) {
    // Recording 37 drowned in a pool like this: at the bottom of water 4 deep with half its air, banks
    // too high to jump onto from the surface. It came up for air, could not climb out, and dug at the
    // bank from the bottom (five times as slow under water) until the air ran out. Here the bot's air
    // is run down under a lid with the reflexes off, then the lid comes off and they take over.
    const x0 = CX + 26;
    const y0 = P + 10;
    const z0 = CZ + 20;
    cmd(`fill ${x0 - 4} ${y0} ${z0 - 4} ${x0 + 4} ${y0 + 6} ${z0 + 4} stone`);
    cmd(`fill ${x0 - 1} ${y0 + 1} ${z0 - 1} ${x0 + 1} ${y0 + 4} ${z0 + 1} water`);
    cmd(`give ${c.name} iron_pickaxe`);
    await sleep(700);
    let minAir = 20;
    let watch: ReturnType<typeof setInterval> | undefined;
    c.reflexes.stop();
    try {
      await tp(c, x0 + 0.5, y0 + 1, z0 + 0.5);
      await waitFor(() => readAir(c.bot) <= 9, 20_000);
      const startAir = readAir(c.bot);
      cmd(`fill ${x0 - 1} ${y0 + 5} ${z0 - 1} ${x0 + 1} ${y0 + 6} ${z0 + 1} air`);
      await sleep(300);
      watch = setInterval(() => (minAir = Math.min(minAir, readAir(c.bot))), 100);
      c.reflexes.start();
      const wet = () => Boolean((c.bot.entity as unknown as { isInWater?: boolean }).isInWater);
      const out = await waitFor(() => !wet() && c.bot.entity.onGround && c.bot.entity.position.y >= y0 + 6.5, 90_000);
      await waitFor(() => !c.reflexes.busy, 20_000);
      await sleep(1500); // a death is only recorded a moment after it happens
      const p = c.bot.entity.position.clone();
      const notes = c.reflexes.history.filter((h) => h.name === 'surface' || h.name === 'leave-water').map((h) => `${h.name}: ${h.note ?? h.error}`);
      return {
        ok: out && c.host.deaths.length === 0,
        detail: `air at the start ${startAir}, lowest ${minAir} | ${out ? 'out' : 'still in'} at ${p.floored()}, health ${c.bot.health} | ${notes.slice(-2).join(' / ') || 'no runs'}`,
      };
    } finally {
      if (watch) clearInterval(watch);
      c.reflexes.start();
      await tp(c, CX + 0.5, P + 1, CZ + 0.5);
      cmd(`fill ${x0 - 4} ${y0} ${z0 - 4} ${x0 + 4} ${y0 + 7} ${z0 + 4} air`);
    }
  },

  async 'flooded-shaft'(c) {
    // Recording 57: it dug down to water it sensed and dropped into a cave full of it, its head up its
    // own one-wide shaft in the cave's rock roof, 5 blocks under the tunnel it had dug down from. With
    // no bank within 5 blocks over its feet, the reflex came up for air and stopped there ("no dry
    // ground within 12 blocks"), 217 times in 25 minutes. Here: a cave 4 deep under a stone roof, a
    // shaft one wide up through the roof, a tunnel off it at the top; the bot in the water under the
    // shaft with cobblestone and a pickaxe, the reflexes on.
    const x0 = CX + 26;
    const y0 = P + 10;
    const z0 = CZ + 20;
    cmd(`fill ${x0 - 5} ${y0} ${z0 - 5} ${x0 + 5} ${y0 + 11} ${z0 + 5} stone`);
    cmd(`fill ${x0 - 4} ${y0 + 1} ${z0 - 4} ${x0 + 4} ${y0 + 4} ${z0 + 4} water`);
    cmd(`fill ${x0} ${y0 + 5} ${z0} ${x0} ${y0 + 10} ${z0} air`);
    cmd(`fill ${x0} ${y0 + 9} ${z0 - 4} ${x0} ${y0 + 10} ${z0 - 1} air`);
    cmd(`give ${c.name} iron_pickaxe`);
    cmd(`give ${c.name} cobblestone 16`);
    await sleep(700);
    try {
      const t0 = Date.now();
      await tp(c, x0 + 0.5, y0 + 3, z0 + 0.5);
      const wet = () => Boolean((c.bot.entity as unknown as { isInWater?: boolean }).isInWater);
      const out = await waitFor(() => !wet() && c.bot.entity.onGround && c.bot.entity.position.y >= y0 + 8.5, 60_000);
      const secs = ((Date.now() - t0) / 1000).toFixed(1);
      await waitFor(() => !c.reflexes.busy, 20_000);
      await sleep(1500); // a death is only recorded a moment after it happens
      const p = c.bot.entity.position.clone();
      const notes = c.reflexes.history.filter((h) => h.name === 'surface' || h.name === 'leave-water').map((h) => `${h.name}: ${h.note ?? h.error}`);
      return {
        ok: out && c.host.deaths.length === 0,
        detail: `${out ? `out in ${secs}s` : 'still in'} at ${p.floored()}, health ${c.bot.health}, ${notes.length} water reflex run(s) | ${notes.at(-1) ?? 'none'}`,
      };
    } finally {
      await tp(c, CX + 0.5, P + 1, CZ + 0.5);
      cmd(`fill ${x0 - 5} ${y0} ${z0 - 5} ${x0 + 5} ${y0 + 11} ${z0 + 5} air`);
    }
  },

  async 'pool-drowned'(c) {
    // Recording 44 died so: up from a swim with half its air, in water whose banks stood 3 blocks
    // over it, it had its air back and spent 18 s trying to climb out while a drowned hit it from 16
    // health to 0 at arm's length, never swinging back. Here the air is run down to 6 under a lid with
    // the reflexes off; then the lid comes off and the reflexes take over (surface first), and 3 s on,
    // while it tries to climb out, a drowned (empty-handed) goes in beside it.
    const x0 = CX + 26;
    const y0 = P + 10;
    const z0 = CZ + 20;
    cmd(`fill ${x0 - 5} ${y0} ${z0 - 5} ${x0 + 5} ${y0 + 6} ${z0 + 5} stone`);
    cmd(`fill ${x0 - 2} ${y0 + 1} ${z0 - 2} ${x0 + 2} ${y0 + 4} ${z0 + 2} water`);
    for (const g of ['iron_sword', 'iron_chestplate', 'iron_leggings', 'iron_pickaxe']) cmd(`give ${c.name} ${g}`);
    await sleep(700);
    await waitFor(() => !c.reflexes.busy, 8000); // the armour goes on
    let minHp = 20;
    let watch: ReturnType<typeof setInterval> | undefined;
    c.reflexes.stop();
    try {
      await tp(c, x0 + 0.5, y0 + 1, z0 + 0.5);
      await waitFor(() => readAir(c.bot) <= 6, 25_000);
      cmd(`fill ${x0 - 2} ${y0 + 5} ${z0 - 2} ${x0 + 2} ${y0 + 6} ${z0 + 2} air`);
      await sleep(300);
      watch = setInterval(() => (minHp = Math.min(minHp, c.bot.health)), 100);
      c.reflexes.start();
      await sleep(3000);
      const me = c.bot.entity.position.floored();
      cmd(`summon drowned ${me.x + 1} ${y0 + 3} ${me.z}`);
      await sleep(400);
      cmd(`item replace entity @e[type=drowned,x=${x0},y=${y0},z=${z0},distance=..8] weapon.mainhand with air`);
      const drowned = () => Object.values(c.bot.entities).some((e) => e.name === 'drowned' && e.position.distanceTo(c.bot.entity.position) < 16);
      const wet = () => Boolean((c.bot.entity as unknown as { isInWater?: boolean }).isInWater);
      await waitFor(() => c.host.deaths.length > 0 || (!drowned() && !c.reflexes.busy) || (!wet() && c.bot.entity.onGround && !drowned()), 60_000);
      await sleep(1500); // a death is only recorded a moment after it happens
      const alive = c.host.deaths.length === 0;
      const killed = c.reflexes.history.some((h) => h.name === 'fight' && /killed/.test(h.note ?? '') && /drowned/.test(h.note ?? ''));
      const notes = c.reflexes.history.filter((h) => ['surface', 'leave-water', 'fight', 'flee'].includes(h.name)).map((h) => `${h.name}: ${(h.note ?? h.error ?? '').slice(0, 90)}`);
      return {
        ok: alive && (killed || !drowned()),
        detail: `${alive ? 'alive' : 'died'}, lowest health ${minHp.toFixed(1)}, drowned ${killed ? 'killed' : drowned() ? 'still there' : 'gone'} | ${notes.slice(-3).join(' / ') || 'no runs'}`,
      };
    } finally {
      if (watch) clearInterval(watch);
      c.reflexes.start();
      cmd(`kill @e[type=drowned,x=${x0},y=${y0},z=${z0},distance=..12]`);
      await tp(c, CX + 0.5, P + 1, CZ + 0.5);
      cmd(`fill ${x0 - 5} ${y0} ${z0 - 5} ${x0 + 5} ${y0 + 7} ${z0 + 5} air`);
    }
  },

  async 'waterfall-step'(c) {
    // Recording 38 drowned three times in a stream one block wide that pours down a step: at the foot
    // of the fall the head is in falling water (a full block of it), so the air runs out, while a
    // ledge a block up beside it is dry. Its surface and leave-water reflexes ran out their 30 s, and
    // reported "5 blocks of swimming from the nearest air". Here the stream comes down 3 blocks; the
    // bot's air is run down at the foot of the fall (the way on held shut with glass), then the glass
    // goes and the reflexes take over.
    const x0 = CX + 26;
    const y0 = P + 10;
    const z0 = CZ - 20;
    cmd(`fill ${x0 - 7} ${y0 - 1} ${z0 - 3} ${x0 + 7} ${y0 + 6} ${z0 + 3} air`);
    cmd(`fill ${x0 - 6} ${y0 - 1} ${z0 - 2} ${x0 + 7} ${y0} ${z0 + 2} stone`);
    // The upper channel (floor at y0 + 3) and its walls, west of the fall.
    cmd(`fill ${x0 - 6} ${y0 + 1} ${z0 - 2} ${x0 - 1} ${y0 + 3} ${z0 + 2} stone`);
    // Shut at its west end: water runs only towards the nearest drop, and an open end is one.
    cmd(`fill ${x0 - 7} ${y0 + 1} ${z0 - 2} ${x0 - 7} ${y0 + 5} ${z0 + 2} stone`);
    cmd(`fill ${x0 - 6} ${y0 + 4} ${z0 - 2} ${x0 - 1} ${y0 + 5} ${z0 - 1} stone`);
    cmd(`fill ${x0 - 6} ${y0 + 4} ${z0 + 1} ${x0 - 1} ${y0 + 5} ${z0 + 2} stone`);
    // The lower channel: a wall to the north up to the upper floor, a dry ledge a block up to the south.
    cmd(`fill ${x0} ${y0 + 1} ${z0 - 2} ${x0 + 7} ${y0 + 4} ${z0 - 1} stone`);
    cmd(`fill ${x0} ${y0 + 1} ${z0 + 1} ${x0 + 7} ${y0 + 1} ${z0 + 2} grass_block`);
    cmd(`setblock ${x0 + 7} ${y0 + 1} ${z0} stone`);
    cmd(`give ${c.name} iron_pickaxe`);
    cmd(`give ${c.name} cobblestone 32`);
    await sleep(700);
    let minAir = 20;
    let watch: ReturnType<typeof setInterval> | undefined;
    c.reflexes.stop();
    try {
      // Held shut: the stream fills the foot of the fall.
      cmd(`fill ${x0 + 1} ${y0 + 1} ${z0} ${x0 + 1} ${y0 + 3} ${z0} glass`);
      cmd(`setblock ${x0 - 6} ${y0 + 4} ${z0} water`);
      await sleep(3000);
      await tp(c, x0 + 0.5, y0 + 1, z0 + 0.5);
      await sleep(1000);
      const cell = (dy: number) => {
        const b = c.bot.blockAt(new Vec3(x0, y0 + dy, z0));
        return `${b?.name}:${b?.metadata}`;
      };
      log.info(`  waterfall-step: at ${c.bot.entity.position.toString()}, cells y+1..y+4 ${[1, 2, 3, 4].map(cell).join(' ')}, upper ${[-7, -6, -5, -4, -3, -2, -1, 0].map((dx) => c.bot.blockAt(new Vec3(x0 + dx, y0 + 4, z0))?.name).join(' ')}, floor ${c.bot.blockAt(new Vec3(x0 - 3, y0 + 3, z0))?.name}`);
      await waitFor(() => readAir(c.bot) <= 9, 20_000);
      const startAir = readAir(c.bot);
      cmd(`fill ${x0 + 1} ${y0 + 1} ${z0} ${x0 + 1} ${y0 + 3} ${z0} air`);
      await sleep(300);
      watch = setInterval(() => (minAir = Math.min(minAir, readAir(c.bot))), 100);
      c.reflexes.start();
      const wet = () => Boolean((c.bot.entity as unknown as { isInWater?: boolean }).isInWater);
      // Breathing again, head out of the water (the shallow stream below the fall is no danger).
      const breathing = await waitFor(() => !headUnderWater(c.bot) && readAir(c.bot) >= 18, 60_000);
      await waitFor(() => !c.reflexes.busy, 20_000);
      await sleep(1500); // a death is only recorded a moment after it happens
      const p = c.bot.entity.position.clone();
      const notes = c.reflexes.history.filter((h) => h.name === 'surface' || h.name === 'leave-water').map((h) => `${h.name}: ${h.note ?? h.error}`);
      return {
        ok: breathing && !headUnderWater(c.bot) && c.host.deaths.length === 0,
        detail: `air at the start ${startAir}, lowest ${minAir} | ${breathing ? 'breathing' : 'not breathing'}, ${wet() ? 'in the stream' : 'on dry ground'} at ${p.floored()}, health ${c.bot.health} | ${notes.slice(-3).join(' / ') || 'no runs'}`,
      };
    } finally {
      if (watch) clearInterval(watch);
      c.reflexes.start();
      await tp(c, CX + 0.5, P + 1, CZ + 0.5);
      cmd(`fill ${x0 - 7} ${y0 - 1} ${z0 - 3} ${x0 + 7} ${y0 + 6} ${z0 + 3} air`);
    }
  },

  async 'drowning-waterlogged'(c) {
    // Lush caves: the block at the eyes is a waterlogged dripleaf stem, not water, and it must
    // still count as water for the surface reflex.
    const { x, z } = POOL;
    cmd(`setblock ${x} ${P - 6} ${z} dirt`);
    cmd(`fill ${x} ${P - 5} ${z} ${x} ${P - 1} ${z} big_dripleaf_stem[waterlogged=true,facing=north]`);
    cmd(`setblock ${x} ${P} ${z} big_dripleaf[waterlogged=true,facing=north]`);
    await sleep(500);
    try {
      const action = await c.host.startAction();
      await tp(c, x + 0.5, P - 5, z + 0.5);
      const head = c.bot.blockAt(c.bot.entity.position.offset(0, 1.62, 0))?.name;
      const reason = await Promise.race([action.interrupted, sleep(40_000).then(() => '')]);
      action.stop();
      await waitFor(() => !c.reflexes.busy && c.reflexes.history.some((h) => h.name === 'surface'), 40_000);
      const h = c.reflexes.history.find((x) => x.name === 'surface');
      // The dripleaf's leaf blocks the way straight up, so the bot swims round it and takes some
      // drowning damage on the way (9 of 20 health in testing). Before waterlogged blocks counted
      // as water it never surfaced at all and drowned.
      return {
        ok: /air/.test(reason) && c.bot.health >= 8 && !(c.bot.entity as unknown as { isInWater?: boolean }).isInWater,
        detail: `head in ${head} | interrupt="${reason}" | ${h?.note ?? h?.error ?? 'nothing'} | health ${c.bot.health}`,
      };
    } finally {
      cmd(`fill ${x} ${P - 6} ${z} ${x} ${P} ${z} water`);
    }
  },

  async 'fall-with-bucket'(c) {
    cmd(`give ${c.name} water_bucket`);
    await sleep(500);
    await tp(c, CX + 8.5, P + 30, CZ + 8.5);
    await waitFor(() => c.bot.entity.onGround || Boolean((c.bot.entity as unknown as { isInWater?: boolean }).isInWater), 10_000);
    await sleep(2000);
    const note = c.host.notes.find((n) => n.includes('Fell'));
    return {
      ok: c.bot.health >= 18 && Boolean(note?.includes('poured')) && countItem(c.bot, 'water_bucket') === 1,
      detail: `${note ?? 'no note'} | health ${c.bot.health} | water_bucket ${countItem(c.bot, 'water_bucket')}`,
    };
  },

  async 'fall-full-bag'(c) {
    // Recording 78: a bot with a full bag fell 25 blocks down its own mine shaft, a water bucket in
    // its bag. The fall guard stopped its code and took the bucket out; with the code stopped, the
    // auto-drop reflex started at once for the full bag, and the bot hit the floor and died. Here:
    // the code running (so nothing starts before the fall), a full bag, and a shaft one block wide
    // and 30 deep to fall down (in the open, junk goes over the edge; in a shaft, into a dug hole).
    const x = CX + 8;
    const z = CZ + 8;
    cmd(`fill ${x - 1} ${P + 1} ${z - 1} ${x + 1} ${P + 31} ${z + 1} stone`);
    cmd(`fill ${x} ${P + 1} ${z} ${x} ${P + 31} ${z} air`);
    try {
      const action = await c.host.startAction();
      cmd(`give ${c.name} water_bucket`);
      cmd(`give ${c.name} stone_pickaxe`);
      for (let i = 0; i < 34; i++) cmd(`give ${c.name} cobblestone 64`);
      const full = await waitFor(() => countItem(c.bot, 'cobblestone') >= 34 * 64 && countItem(c.bot, 'water_bucket') === 1, 5000);
      await tp(c, x + 0.5, P + 31, z + 0.5);
      const reason = await Promise.race([action.interrupted, sleep(10_000).then(() => '')]);
      action.stop();
      const wet = () => Boolean((c.bot.entity as unknown as { isInWater?: boolean }).isInWater);
      await waitFor(() => (c.bot.entity.onGround || wet()) && c.bot.entity.position.y < P + 3, 10_000);
      await sleep(2000);
      const note = c.host.notes.find((n) => n.includes('Fell'));
      const ran = c.reflexes.history.map((h) => `${h.name}: ${h.note ?? h.error ?? ''}`.slice(0, 120)).join(' / ');
      return {
        ok: full && c.host.deaths.length === 0 && c.bot.health >= 18 && Boolean(note?.includes('poured')),
        detail: `bag full ${full} | interrupt "${reason}" | ${note ?? 'no note'} | health ${c.bot.health} | deaths ${c.host.deaths.length} | reflexes run: ${ran || 'none'}`,
      };
    } finally {
      cmd(`fill ${x - 1} ${P + 1} ${z - 1} ${x + 1} ${P + 31} ${z + 1} air`);
    }
  },

  async 'calm-after-landing'(c) {
    // Recording 42: the fall reflex cut a dig short 24 blocks up and the next turn began at once, its
    // code digging and walking in mid-air. waitForCalm (what the agent does before each turn) must not
    // say calm until the bot is down.
    cmd(`give ${c.name} water_bucket`);
    await sleep(500);
    await tp(c, CX + 8.5, P + 30, CZ + 8.5);
    await waitFor(() => (c.bot.entity as unknown as { velocity: { y: number } }).velocity.y < -0.5, 5000);
    const t0 = Date.now();
    const calm = await c.reflexes.waitForCalm(15_000);
    const ms = Date.now() - t0;
    const e = c.bot.entity as unknown as { onGround: boolean; isInWater?: boolean; position: { y: number } };
    const down = e.onGround || Boolean(e.isInWater);
    const y = e.position.y;
    await sleep(2000);
    return {
      ok: calm && down && y < P + 3,
      detail: `calm ${calm} after ${ms} ms, on the ground ${e.onGround}, in water ${Boolean(e.isInWater)}, y ${y.toFixed(1)} (floor ${P})`,
    };
  },

  async 'fall-without-bucket'(c) {
    await tp(c, CX + 8.5, P + 11, CZ - 8.5);
    await waitFor(() => c.bot.entity.onGround, 10_000);
    await sleep(1500);
    const note = c.host.notes.find((n) => n.includes('Fell'));
    return { ok: Boolean(note?.includes('damage')), detail: `${note ?? 'no note'} | health ${c.bot.health}` };
  },

  async 'death-record'(c) {
    cmd(`give ${c.name} cobblestone 5`);
    cmd(`give ${c.name} wooden_pickaxe`);
    await waitFor(() => countItem(c.bot, 'cobblestone') === 5, 3000);
    await sleep(500);
    const before = c.host.deaths.length;
    cmd(`damage ${c.name} 40 minecraft:fall`);
    const recorded = await waitFor(() => c.host.deaths.length > before, 15_000);
    const d = c.host.deaths.at(-1);
    await waitFor(() => c.host.notes.some((n) => n.startsWith('You died')), 5000);
    const note = c.host.notes.find((n) => n.startsWith('You died'));
    return {
      ok: recorded && /ground|fell/i.test(d?.cause ?? '') && /5 cobblestone/.test(d?.lost ?? '') && /wooden_pickaxe/.test(d?.lost ?? ''),
      detail: `${JSON.stringify(d)} | note: ${note}`,
    };
  },

  async 'hide-on-pillar'(c) {
    // Health 4 with zombies a few blocks away: no time to dig a hole (they'd drop in after the
    // bot), so build up three blocks where they can't reach, hit them from there, come down later.
    cmd(`give ${c.name} dirt 8`);
    cmd(`damage ${c.name} 16 minecraft:generic`);
    await waitFor(() => c.bot.health <= 4 && countItem(c.bot, 'dirt') === 8, 3000);
    cmd(`summon zombie ${CX + 4} ${P + 1} ${CZ}`);
    cmd(`summon zombie ${CX - 4} ${P + 1} ${CZ}`);
    const up = await waitFor(() => c.reflexes.sheltered?.type === 'pillar', 20_000);
    const top = c.bot.entity.position.y;
    const h0 = c.bot.health;
    await trace(c, 10_000);
    const safe = c.bot.health >= h0 && c.host.deaths.length === 0;
    cmd(`kill @e[type=zombie,x=${CX},y=${P},z=${CZ},distance=..40]`);
    const down = await waitFor(() => !c.reflexes.sheltered && !c.reflexes.busy, 60_000);
    const notes = c.reflexes.history.filter((h) => ['hide', 'hit-from-pillar', 'dig-out'].includes(h.name)).map((h) => `${h.name}: ${h.note ?? h.error}`);
    return {
      ok: up && top >= P + 3.9 && safe && down && c.bot.entity.position.y < P + 1.5 && countItem(c.bot, 'dirt') >= 6,
      detail: `${notes.join(' / ')} | top y=${top.toFixed(1)} | health ${h0}→${c.bot.health} | back y=${c.bot.entity.position.y.toFixed(1)}, dirt ${countItem(c.bot, 'dirt')}`,
    };
  },

  async 'pillar-cave'(c) {
    return pillarCave(c);
  },

  async 'pillar-ghast'(c) {
    // Recording 40's bot, up a hide pillar in the Nether at 3 health after an enderman, healed only to
    // 9 on top in 30 s, and a ghast set it alight up there: dead. In the Nether, hurt on a pillar with
    // a ghast in sight of it, it has to get down into a hole or walls and a roof.
    const x = 7300;
    const y = 100;
    const z = 7300;
    const nether = (s: string) => cmd(`execute in minecraft:the_nether run ${s}`);
    nether(`forceload add ${x - 40} ${z - 40} ${x + 40} ${z + 40}`);
    // A room of air 41 across and 28 high on a netherrack floor 3 thick (two fills: one may change
    // at most 32768 blocks).
    nether(`fill ${x - 20} ${y - 3} ${z - 20} ${x + 20} ${y - 1} ${z + 20} netherrack`);
    nether(`fill ${x - 20} ${y} ${z - 20} ${x + 20} ${y + 13} ${z + 20} air`);
    nether(`fill ${x - 20} ${y + 14} ${z - 20} ${x + 20} ${y + 27} ${z + 20} air`);
    nether(`kill @e[type=!player,x=${x},y=${y},z=${z},distance=..60]`);
    cmd(`give ${c.name} iron_pickaxe`);
    cmd(`give ${c.name} stone_sword`);
    cmd(`give ${c.name} cobblestone 24`);
    await sleep(500);
    const moved = once(c.bot as unknown as NodeJS.EventEmitter, 'forcedMove');
    nether(`tp ${c.name} ${x + 0.5} ${y} ${z + 0.5}`);
    await Promise.race([moved, sleep(5000)]);
    await waitFor(() => /nether/.test(String(c.bot.game?.dimension ?? '')), 10_000);
    await c.bot.waitForChunksToLoad();
    await sleep(1500);
    // No food, saturation spent and food under 18, so it does not heal: the recording's bot healed 6
    // in 30 s, eating; one with the saturation reset gives healed 13 in 8 s and came down before the
    // ghast came.
    cmd(`effect give ${c.name} hunger 10 255 true`);
    await waitFor(() => c.bot.food <= 17, 10_000);
    cmd(`effect clear ${c.name} hunger`);
    // Health 4, as hide-on-pillar: at 5 it ran from the zombies round the open room instead.
    cmd(`damage ${c.name} 16 minecraft:generic`);
    await waitFor(() => c.bot.health <= 4, 3000);
    const food = c.bot.food;
    nether(`summon zombie ${x + 3} ${y} ${z}`);
    nether(`summon zombie ${x - 3} ${y} ${z}`);
    const up = await waitFor(() => c.reflexes.sheltered?.type === 'pillar' && !c.reflexes.busy, 20_000);
    const first = c.reflexes.sheltered?.type ?? 'none';
    nether(`kill @e[type=zombie,x=${x},y=${y},z=${z},distance=..40]`);
    await sleep(1000);
    const h0 = c.bot.health;
    nether(`summon ghast ${x + 16} ${y + 12} ${z + 5}`);
    const covered = up && (await waitFor(() => ['hole', 'box'].includes(c.reflexes.sheltered?.type ?? '') && !c.reflexes.busy, 30_000));
    await sleep(15_000);
    const died = c.host.deaths.length > 0;
    const notes = c.reflexes.history.filter((h) => ['hide', 'dig-out', 'leave-fire'].includes(h.name)).map((h) => `${h.name}: ${h.note ?? h.error}`);
    const h1 = c.bot.health;
    const now = c.reflexes.sheltered?.type ?? 'none';
    nether(`kill @e[type=!player,x=${x},y=${y},z=${z},distance=..60]`);
    nether(`forceload remove ${x - 40} ${z - 40} ${x + 40} ${z + 40}`);
    return {
      ok: up && covered && !died,
      detail: `${notes.slice(-4).join(' / ')} | food ${food}; first ${first}; health ${h0.toFixed(1)} when the ghast came, ${died ? 'died' : `${h1.toFixed(1)} 15 s after cover`}; now in ${now}`,
    };
  },

  async 'pillar-crossbow'(c) {
    // Side run 15's bot, up its hide pillar five high in the Nether from four piglins (no gold on),
    // with a bow, 46 arrows and a shield, was shot about 15 times in 20 s by crossbows 5 to 7 blocks
    // off, ate twice, and died; no reflex answered the shots (each read as a piglin jumping at it,
    // and the pillar was raised). Here it goes up its pillar from two zombies at 4 health (as
    // pillar-ghast), in iron but for the helmet, a shield in its off hand; up there it is given food,
    // and three piglins with crossbows are put 6 blocks round the pillar's foot. It should shoot them
    // and live.
    const x = 8300;
    const y = 100;
    const z = 8300;
    const nether = (s: string) => cmd(`execute in minecraft:the_nether run ${s}`);
    nether(`forceload add ${x - 40} ${z - 40} ${x + 40} ${z + 40}`);
    // A room of air 57 across and 20 high on a netherrack floor 3 thick (in slabs, as pillar-piglin-blaze).
    nether(`fill ${x - 28} ${y - 3} ${z - 28} ${x + 28} ${y - 1} ${z + 28} netherrack`);
    for (let y0 = y; y0 <= y + 19; y0 += 5) nether(`fill ${x - 28} ${y0} ${z - 28} ${x + 28} ${y0 + 4} ${z + 28} air`);
    nether(`kill @e[type=!player,x=${x},y=${y},z=${z},distance=..70]`);
    for (const item of ['iron_pickaxe', 'iron_sword', 'cobblestone 32', 'bow', 'arrow 46']) cmd(`give ${c.name} ${item}`);
    for (const [slot, item] of [['armor.chest', 'iron_chestplate'], ['armor.legs', 'iron_leggings'], ['armor.feet', 'iron_boots'], ['weapon.offhand', 'shield']]) cmd(`item replace entity ${c.name} ${slot} with ${item}`);
    await sleep(500);
    const moved = once(c.bot as unknown as NodeJS.EventEmitter, 'forcedMove');
    nether(`tp ${c.name} ${x + 0.5} ${y} ${z + 0.5}`);
    await Promise.race([moved, sleep(5000)]);
    await waitFor(() => /nether/.test(String(c.bot.game?.dimension ?? '')), 10_000);
    await c.bot.waitForChunksToLoad();
    await sleep(1500);
    // Food under 18 and none carried, so it goes up rather than eat (as pillar-ghast).
    cmd(`effect give ${c.name} hunger 10 255 true`);
    await waitFor(() => c.bot.food <= 17, 10_000);
    cmd(`effect clear ${c.name} hunger`);
    cmd(`damage ${c.name} 16 minecraft:generic`);
    await waitFor(() => c.bot.health <= 4, 3000);
    nether(`summon zombie ${x + 3.5} ${y} ${z + 0.5}`);
    nether(`summon zombie ${x - 2.5} ${y} ${z + 0.5}`);
    const up = await waitFor(() => c.reflexes.sheltered?.type === 'pillar' && !c.reflexes.busy, 20_000);
    nether(`kill @e[type=zombie,x=${x},y=${y},z=${z},distance=..60]`);
    cmd(`give ${c.name} cooked_mutton 8`);
    await sleep(1000);
    const top = c.bot.entity.position.y;
    const px = Math.floor(c.bot.entity.position.x);
    const pz = Math.floor(c.bot.entity.position.z);
    const h0 = c.bot.health;
    const piglins = () => Object.values(c.bot.entities).filter((e) => e.name === 'piglin' && e.isValid && e.position.distanceTo(c.bot.entity.position) < 40);
    for (const [dx, dz] of [[6, 0], [-4, 4], [-4, -4]]) {
      nether(`summon piglin ${px + 0.5 + dx!} ${y} ${pz + 0.5 + dz!} {IsImmuneToZombification:1b,PersistenceRequired:1b,equipment:{mainhand:{id:"minecraft:crossbow",count:1}},drop_chances:{mainhand:0.0f}}`);
    }
    await waitFor(() => piglins().length === 3, 5000);
    const arrows0 = c.bot.inventory.items().filter((i) => i.name === 'arrow').reduce((n, i) => n + i.count, 0);
    const t0 = Date.now();
    let lowest = h0;
    // Its own death watch: the reflexes record a death only after the respawn, too late for the
    // check below (the old code's deaths here passed it).
    let diedAt = 0;
    const onDeath = () => {
      diedAt ||= Date.now();
    };
    c.bot.on('death', onDeath);
    await waitFor(() => {
      if (!diedAt && c.bot.health > 0) lowest = Math.min(lowest, c.bot.health);
      return diedAt > 0 || c.bot.health <= 0 || piglins().length === 0;
    }, 45_000);
    const secs = ((diedAt || Date.now()) - t0) / 1000;
    // Counted before anything else: once dead and respawned, the piglins are out of sight and the
    // arrows gone with the rest of the bag.
    const left = piglins().length;
    const arrows1 = c.bot.inventory.items().filter((i) => i.name === 'arrow').reduce((n, i) => n + i.count, 0);
    await waitFor(() => !c.reflexes.busy, 5000);
    c.bot.removeListener('death', onDeath);
    const died = diedAt > 0 || c.bot.health <= 0;
    const names = ['shoot-from-pillar', 'shield-on-pillar', 'raise-pillar', 'hit-from-pillar', 'hide', 'dig-out'];
    const ran = names.map((n) => `${n} ${c.reflexes.history.filter((h) => h.name === n).length}`).join(', ');
    const notes = c.reflexes.history.filter((h) => names.includes(h.name) && h.note).map((h) => `${h.name}: ${h.note}`);
    nether(`kill @e[type=!player,x=${x},y=${y},z=${z},distance=..70]`);
    nether(`forceload remove ${x - 40} ${z - 40} ${x + 40} ${z + 40}`);
    return {
      ok: up && !died && left <= 1,
      detail: `${notes.slice(-3).join(' / ')} | ran: ${ran} | top y=${top.toFixed(1)}; health ${h0.toFixed(1)} when the piglins came, lowest ${lowest.toFixed(1)}, ${died ? `died ${secs.toFixed(0)} s after they came` : `now ${c.bot.health.toFixed(1)}; ${3 - left} of 3 piglins dead after ${secs.toFixed(0)} s; ${arrows0 - arrows1} arrows shot`}`,
    };
  },

  async 'pillar-piglin-blaze'(c) {
    // Side run 13's bot, up its hide pillar by a fortress from angry zombified piglins, was taken down
    // off it twice for a blaze 24 and 26 blocks off that could see it (dig-out: "sees the pillar: down
    // to cover"), none of the piglins counted as hitting it just then (one at the pillar's foot had
    // last hit it 16 s before); down, they were on it at once, and the second time it died 18 s
    // later. Here three zombified piglins in a glass pen 10 blocks off are
    // turned on it and one hits it (by command: angry, in sight, out of reach), it goes up its pillar
    // from two zombies at 4 health (as pillar-ghast), and once up a blaze, held still, is put 26
    // blocks off at the pillar's top. It should stay up there (walls round the top), not come down.
    // (The hit comes before the pillar: one taken up there reads as a mob reaching it, and the pillar
    // is raised.)
    const x = 7900;
    const y = 100;
    const z = 7900;
    const nether = (s: string) => cmd(`execute in minecraft:the_nether run ${s}`);
    nether(`forceload add ${x - 40} ${z - 40} ${x + 40} ${z + 40}`);
    // A room of air 57 across and 20 high on a netherrack floor 3 thick (in slabs: one fill may change
    // at most 32768 blocks). The bot 12 blocks west of the middle.
    nether(`fill ${x - 28} ${y - 3} ${z - 28} ${x + 28} ${y - 1} ${z + 28} netherrack`);
    for (let y0 = y; y0 <= y + 19; y0 += 5) nether(`fill ${x - 28} ${y0} ${z - 28} ${x + 28} ${y0 + 4} ${z + 28} air`);
    nether(`kill @e[type=!player,x=${x},y=${y},z=${z},distance=..70]`);
    const bx = x - 12;
    for (const item of ['iron_pickaxe', 'stone_sword', 'cobblestone 32']) cmd(`give ${c.name} ${item}`);
    cmd(`item replace entity ${c.name} armor.head with golden_helmet`);
    await sleep(500);
    const moved = once(c.bot as unknown as NodeJS.EventEmitter, 'forcedMove');
    nether(`tp ${c.name} ${bx + 0.5} ${y} ${z + 0.5}`);
    await Promise.race([moved, sleep(5000)]);
    await waitFor(() => /nether/.test(String(c.bot.game?.dimension ?? '')), 10_000);
    await c.bot.waitForChunksToLoad();
    await sleep(1500);
    // No food and food under 18, so it does not heal its way down (as pillar-ghast).
    cmd(`effect give ${c.name} hunger 10 255 true`);
    await waitFor(() => c.bot.food <= 17, 10_000);
    cmd(`effect clear ${c.name} hunger`);
    // The pen 10 blocks north of the bot: glass walls round 3 by 3 cells, 4 high, roofed (out of the
    // line to the blaze, which is east).
    nether(`fill ${bx - 2} ${y} ${z - 12} ${bx + 2} ${y + 4} ${z - 8} glass hollow`);
    const pen = `x=${bx},y=${y},z=${z - 10},distance=..4`;
    const pigs = () => Object.values(c.bot.entities).filter((e) => e.name === 'zombified_piglin' && Math.abs(e.position.x - bx - 0.5) < 2 && Math.abs(e.position.z - z + 9.5) < 2);
    for (const dx of [-1, 0, 1]) nether(`summon zombified_piglin ${bx + 0.5 + dx} ${y + 1} ${z - 9.5}`);
    await waitFor(() => pigs().length === 3, 5000);
    // Health 5, then one of them, turned on the bot as by a stray arrow (one is hurt by it and the
    // rest join in), hits it to 4.
    cmd(`damage ${c.name} 15 minecraft:generic`);
    await waitFor(() => c.bot.health <= 5, 3000);
    await sleep(1000); // past the half second after a hurt in which a smaller one is not taken
    nether(`damage @e[type=zombified_piglin,${pen},limit=1] 1 minecraft:player_attack by ${c.name}`);
    nether(`damage ${c.name} 1 minecraft:mob_attack by @e[type=zombified_piglin,${pen},limit=1]`);
    await waitFor(() => c.bot.health <= 4, 3000);
    nether(`summon zombie ${bx + 3.5} ${y} ${z + 0.5}`);
    nether(`summon zombie ${bx - 2.5} ${y} ${z + 0.5}`);
    const up = await waitFor(() => c.reflexes.sheltered?.type === 'pillar' && !c.reflexes.busy, 20_000);
    nether(`kill @e[type=zombie,x=${x},y=${y},z=${z},distance=..60]`);
    await sleep(1500);
    const top = c.bot.entity.position.y;
    const px = Math.floor(c.bot.entity.position.x);
    nether(`summon blaze ${px + 26.5} ${top + 1} ${Math.floor(c.bot.entity.position.z) + 0.5} {NoAI:1b}`);
    const t0 = Date.now();
    let low = top;
    await waitFor(() => {
      low = Math.min(low, c.bot.entity.position.y);
      return c.host.deaths.length > 0;
    }, 20_000);
    await waitFor(() => !c.reflexes.busy, 5000);
    const died = c.host.deaths.length > 0;
    const now = c.reflexes.sheltered?.type ?? 'none';
    const notes = c.reflexes.history.filter((h) => ['hide', 'dig-out', 'hit-from-pillar', 'raise-pillar'].includes(h.name)).map((h) => `${h.name}: ${h.note ?? h.error}`);
    const left = pigs().length;
    nether(`kill @e[type=!player,x=${x},y=${y},z=${z},distance=..70]`);
    nether(`forceload remove ${x - 40} ${z - 40} ${x + 40} ${z + 40}`);
    return {
      ok: up && !died && low >= top - 0.6,
      detail: `${notes.slice(-4).join(' / ')} | ${left} piglins penned; top y=${top.toFixed(1)}, lowest after the blaze ${low.toFixed(1)} in ${((Date.now() - t0) / 1000).toFixed(0)} s; ${died ? 'died' : `health ${c.bot.health.toFixed(1)}`}; now in ${now}`,
    };
  },

  async 'tower-blaze'(c) {
    // A blaze stage bot built a one-wide tower toward a fortress floor in the open Nether, 33 blocks
    // over the lava sea; on top, hit three times by a ghast and set alight by a blaze 23 blocks off, it
    // was knocked one block sideways at 12 health and fell into the lava, dead. On such a perch, with a
    // blaze in sight, it walls in at any health (full here).
    const x = 7600;
    const y = 100;
    const z = 7600;
    const nether = (s: string) => cmd(`execute in minecraft:the_nether run ${s}`);
    nether(`forceload add ${x - 28} ${z - 28} ${x + 28} ${z + 28}`);
    // Open air 49 across from the lava up to 12 over the top (in slabs: one fill may change at most
    // 32768 blocks), the tower in the middle.
    nether(`fill ${x - 24} ${y - 27} ${z - 24} ${x + 24} ${y - 27} ${z + 24} lava`);
    for (let y0 = y - 26; y0 <= y + 12; y0 += 10) nether(`fill ${x - 24} ${y0} ${z - 24} ${x + 24} ${Math.min(y + 12, y0 + 9)} ${z + 24} air`);
    nether(`fill ${x} ${y - 26} ${z} ${x} ${y - 1} ${z} netherrack`);
    nether(`kill @e[type=!player,x=${x},y=${y},z=${z},distance=..60]`);
    // No bow: with one, the bot on the code before shot the blaze down from the open top (2 of 2), and
    // the knock never came. Without one the blaze keeps shooting, as more blazes or a ghast would.
    for (const item of ['iron_sword', 'shield', 'netherrack 64', 'cooked_beef 16']) cmd(`give ${c.name} ${item}`);
    for (const [slot, item] of [['head', 'golden_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
      cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
    }
    await sleep(500);
    const moved = once(c.bot as unknown as NodeJS.EventEmitter, 'forcedMove');
    nether(`tp ${c.name} ${x + 0.5} ${y} ${z + 0.5}`);
    await Promise.race([moved, sleep(5000)]);
    await waitFor(() => /nether/.test(String(c.bot.game?.dimension ?? '')), 10_000);
    await c.bot.waitForChunksToLoad();
    await sleep(1500);
    let low = c.bot.entity.position.y;
    const track = setInterval(() => (low = Math.min(low, c.bot.entity.position.y)), 50);
    // One blaze 23 to 24 blocks off, as on the tower: past the hide's 22 for a lone blaze at 12 health.
    nether(`summon blaze ${x + 20} ${y + 1} ${z + 12}`);
    await sleep(40_000);
    clearInterval(track);
    const died = c.host.deaths.length > 0;
    const walled = c.reflexes.history.some((h) => h.name === 'hide' && /perch/.test(h.reason));
    const notes = c.reflexes.history.map((h) => `${h.name}: ${(h.note ?? h.error ?? '').slice(0, 90)}`);
    const h1 = c.bot.health;
    // The tower stays: taking it down with the bot on it is a fall the bot would be blamed for.
    nether(`kill @e[type=!player,x=${x},y=${y},z=${z},distance=..60]`);
    nether(`forceload remove ${x - 28} ${z - 28} ${x + 28} ${z + 28}`);
    return {
      ok: !died && low > y - 4,
      detail: `${notes.slice(-6).join(' / ')} | walled for the perch ${walled}; lowest ${(low - y).toFixed(1)} from the top; ${died ? 'died' : `health ${h1.toFixed(1)}`}`,
    };
  },

  async 'perch-calm'(c) {
    // The tower of tower-blaze-far, the blaze shut in on its pad once the walls are up (out of view,
    // 28 blocks off): the window fight finds nothing in view and ends, the walls stay up while it is
    // within 32 blocks, and waitForCalm (the agent's wait before each turn) should let the next turn
    // plan 20 s in, not 2 minutes. Recording 75's bot, at full health on its own stair up to a
    // fortress, a blaze hidden 25 blocks off and a ghast 45 off, waited 100 s and then 92 s in its
    // walls after its window fight had found nothing in view.
    return perchCalm(c, 'hide');
  },

  async 'perch-calm-fight'(c) {
    // As perch-calm, the blaze left in view: the wait lets the window fight finish before the next turn.
    return perchCalm(c, 'view');
  },

  async 'perch-edge'(c) {
    // As perch-calm, the blaze moved to 33 blocks off as the walls go up, just past the 32
    // that holds them: they should stay up 20 s, not come down at once. A bench bot walled in for a
    // blaze 32 blocks off had them down 2 s later and walled in again 4 s after that at 31.
    return perchCalm(c, 'edge');
  },

  async 'bridge-ghast-above'(c) {
    // Recording 89's end: on its own bridge one block wide by a fortress, it was walled in 13 times in
    // 14 minutes for ghasts 17 to 64 blocks off, the agent's code digging out after each 30 s wait, and
    // not one fireball came its way. A ghast takes a player for its target only within 4 blocks of its
    // own height (see ghast-target). The agent's code walks 18 blocks along such a bridge with a ghast
    // (no AI) 14 above it and about 33 off, in sight: it should walk on, not be walled in.
    return bridgeGhast(c, 14);
  },

  async 'bridge-ghast-below'(c) {
    // As bridge-ghast-above, the ghast 12 below the bridge, over the lava.
    return bridgeGhast(c, -12);
  },

  async 'bridge-ghast-level'(c) {
    // As bridge-ghast-above, the ghast 2 above the bridge, where it can take the bot for its target:
    // walls, as before.
    return bridgeGhast(c, 2);
  },

  async 'ghast-target'(c) {
    // The game's rule the bridge checks rest on, with a live ghast (it cannot be hurt, and is put back
    // in its place each second): 30 blocks off the bot on a platform, first 10 above it for 45 s, then
    // 1 above for 25 s, then 10 above again for 30 s. Expected: no fireball the first 45 s; fireballs
    // once it is level; and, as it keeps a target it sees, more when it is back up. Each fireball
    // at the bot should come from a ghast the reflexes had seen level with it (ghastSeenLevel).
    return ghastTarget(c);
  },

  async 'tower-ghast'(c) {
    // The tower of tower-blaze with a ghast 32 blocks off in sight and no blaze: the hide's rules for
    // walls counted fireballers within 24 blocks only, so on a perch with a ghast further off the hide
    // was called and then turned down for want of a plan (a stage bot on a bridge one wide, a ghast 51
    // blocks off, walked on along it). And walls on a perch stay up while the ghast is within 64 (a
    // stage bot's came down at full health 30 s in with a ghast 23 blocks off; it was hit a second
    // later and fell 38 blocks into the lava). A ghast without AI: it neither moves nor shoots. 3 above
    // the bot, where a ghast can take it for its target (8 above until the code of 17 December, when
    // the walls stopped going up for ghasts that cannot: see bridge-ghast-above).
    return towerGhast(c, [22, 3, 22]);
  },

  async 'tower-ghast-ahead'(c) {
    // As tower-ghast, the ghast straight off one side of the perch (20 blocks off), as recording 55's
    // was when its walls came and went five times in 3.5 minutes (that ghast hovered 41 to 64 blocks
    // off, past the room this one has cleared).
    return towerGhast(c, [0, 3, -20]);
  },

  async 'tower-ghast-gone'(c) {
    // As tower-ghast, the ghast gone 8 s after the walls went up: they stay up 20 s after it was last
    // in range, not just while it is. Recording 55's came down 4 to 27 s after they went up, five
    // times in 3.5 minutes, a ghast hovering 41 to 64 blocks off, and went up again as it came back.
    return towerGhast(c, [22, 3, 22], 8000);
  },

  async 'perch-walls-twice'(c) {
    // On a bridge one block wide 26 over the Nether's lava, a ghast (no AI) 33 blocks off: walls go
    // up for the perch, the ghast goes, they come down; then again. Recording 72's bot had its walls
    // on such a bridge taken down five times in 11 minutes and put up again each time; the blocks dug
    // from the two sides over the drop fell into it, and the sixth time it was out of blocks, left a
    // gap and burned to death. The sides stay up when the walls come down, and serve again: with
    // them standing the bridge is no longer a perch a fireball can knock it off (nothing open at its
    // sides), so the second time the walls need not go up at all. With a stone pickaxe, as recording
    // 72's bot had two, so the blocks dug come back.
    const x = 7600;
    const y = 100;
    const z = 7600;
    const nether = (s: string) => cmd(`execute in minecraft:the_nether run ${s}`);
    nether(`forceload add ${x - 28} ${z - 28} ${x + 28} ${z + 28}`);
    nether(`fill ${x - 24} ${y - 27} ${z - 24} ${x + 24} ${y - 27} ${z + 24} lava`);
    for (let y0 = y - 26; y0 <= y + 12; y0 += 10) nether(`fill ${x - 24} ${y0} ${z - 24} ${x + 24} ${Math.min(y + 12, y0 + 9)} ${z + 24} air`);
    nether(`fill ${x - 6} ${y - 1} ${z} ${x + 6} ${y - 1} ${z} nether_bricks`);
    nether(`kill @e[type=!player,x=${x},y=${y},z=${z},distance=..60]`);
    for (const item of ['iron_sword', 'stone_pickaxe', 'shield', 'netherrack 64', 'cooked_beef 16']) cmd(`give ${c.name} ${item}`);
    for (const [slot, item] of [['head', 'golden_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
      cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
    }
    await waitFor(() => countItem(c.bot, 'netherrack') === 64, 3000);
    const moved = once(c.bot as unknown as NodeJS.EventEmitter, 'forcedMove');
    nether(`tp ${c.name} ${x + 0.5} ${y} ${z + 0.5}`);
    await Promise.race([moved, sleep(5000)]);
    await waitFor(() => /nether/.test(String(c.bot.game?.dimension ?? '')), 10_000);
    await c.bot.waitForChunksToLoad();
    await sleep(1500);
    let low = c.bot.entity.position.y;
    const track = setInterval(() => (low = Math.min(low, c.bot.entity.position.y)), 50);
    const n0 = countItem(c.bot, 'netherrack');
    const rounds: string[] = [];
    let ok = true;
    const sideCells = () => [[0, 1], [0, -1]].flatMap(([dx, dz]) => [-1, 0, 1].map((dy) => new Vec3(x + dx!, y + dy, z + dz!))).filter((p) => c.bot.blockAt(p)?.boundingBox === 'block').length;
    for (let i = 0; i < 2; i++) {
      const guarded = sideCells() === 6;
      nether(`summon ghast ${x + 22} ${y + 3} ${z + 22} {NoAI:1b}`);
      const walled = await waitFor(() => c.reflexes.sheltered?.type === 'box', 15_000);
      const placed = c.reflexes.sheltered?.placed?.length ?? 0;
      await sleep(4000);
      nether(`kill @e[type=ghast,x=${x},y=${y},z=${z},distance=..60]`);
      const down = await waitFor(() => !c.reflexes.sheltered && !c.reflexes.busy, 60_000);
      await sleep(1500);
      const sides = sideCells();
      rounds.push(
        `round ${i + 1}: ${walled ? `walled (${placed} placed)` : guarded ? 'not walled, the sides left from before guarding it' : 'not walled'}, down ${down}, ${sides} of 6 side cells standing (the sides and the blocks under them), netherrack ${countItem(c.bot, 'netherrack')}`,
      );
      ok &&= (walled || guarded) && down;
    }
    clearInterval(track);
    const used = n0 - countItem(c.bot, 'netherrack');
    const notes = c.reflexes.history.filter((h) => ['hide', 'dig-out'].includes(h.name)).map((h) => `${h.name}: ${(h.note ?? h.error ?? '').slice(0, 70)}`);
    const died = c.host.deaths.length > 0;
    nether(`kill @e[type=!player,x=${x},y=${y},z=${z},distance=..60]`);
    nether(`fill ${x - 6} ${y - 1} ${z - 1} ${x + 6} ${y + 3} ${z + 1} air`);
    nether(`forceload remove ${x - 28} ${z - 28} ${x + 28} ${z + 28}`);
    return {
      // Six stay in the walls (the four sides and the two blocks under them); two more for a dug block
      // that bounces off a bridge one block wide.
      ok: ok && !died && low > y - 2 && used <= 8,
      detail: `${notes.slice(-4).join(' / ')} | ${rounds.join('; ')}; ${used} netherrack gone in all (8 at most); lowest ${(low - y).toFixed(1)}; ${died ? 'died' : `health ${c.bot.health.toFixed(1)}`}`,
    };
  },

  async 'tower-ghast-bow'(c) {
    // The tower of tower-ghast with a bow and arrows, and a ghast that moves and shoots, 25 blocks off.
    // Recording 54's bot, on a bridge one wide with a ghast 19 to 32 blocks off, waited in its perch
    // walls 2 minutes at full health, went on one block at its next turn, was walled in again, and so
    // on three times (6 minutes, 3 blocks). From a window in the walls it should shoot the ghast down,
    // and then the walls can come down.
    const x = 7600;
    const y = 100;
    const z = 7600;
    const nether = (s: string) => cmd(`execute in minecraft:the_nether run ${s}`);
    nether(`forceload add ${x - 28} ${z - 28} ${x + 28} ${z + 28}`);
    nether(`fill ${x - 24} ${y - 27} ${z - 24} ${x + 24} ${y - 27} ${z + 24} lava`);
    for (let y0 = y - 26; y0 <= y + 12; y0 += 10) nether(`fill ${x - 24} ${y0} ${z - 24} ${x + 24} ${Math.min(y + 12, y0 + 9)} ${z + 24} air`);
    nether(`fill ${x} ${y - 26} ${z} ${x} ${y - 1} ${z} netherrack`);
    nether(`kill @e[type=!player,x=${x},y=${y},z=${z},distance=..70]`);
    for (const item of ['iron_sword', 'iron_pickaxe', 'shield', 'bow', 'arrow 32', 'cobblestone 64', 'cooked_beef 16']) cmd(`give ${c.name} ${item}`);
    for (const [slot, item] of [['head', 'golden_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
      cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
    }
    await sleep(500);
    const moved = once(c.bot as unknown as NodeJS.EventEmitter, 'forcedMove');
    nether(`tp ${c.name} ${x + 0.5} ${y} ${z + 0.5}`);
    await Promise.race([moved, sleep(5000)]);
    await waitFor(() => /nether/.test(String(c.bot.game?.dimension ?? '')), 10_000);
    await c.bot.waitForChunksToLoad();
    await sleep(1500);
    let low = c.bot.entity.position.y;
    const track = setInterval(() => (low = Math.min(low, c.bot.entity.position.y)), 50);
    let ghastDied = false;
    const onDead = (e: { name?: string }) => {
      if (e.name === 'ghast') ghastDied = true;
    };
    c.bot.on('entityDead', onDead as never);
    nether(`summon ghast ${x + 18} ${y + 3} ${z + 16}`);
    const walled = await waitFor(() => c.reflexes.sheltered?.type === 'box', 15_000);
    const t0 = Date.now();
    const gone = await waitFor(() => ghastDied || !Object.values(c.bot.entities).some((e) => e.name === 'ghast'), 90_000);
    const took = Math.round((Date.now() - t0) / 1000);
    await sleep(3000);
    clearInterval(track);
    c.bot.removeListener('entityDead', onDead as never);
    const died = c.host.deaths.length > 0;
    const perch = c.reflexes.history.some((h) => h.name === 'hide' && /perch/.test(h.reason));
    const fought = c.reflexes.history.filter((h) => h.name === 'cover-fight').length;
    const notes = c.reflexes.history.map((h) => `${h.name}: ${(h.note ?? h.error ?? '').slice(0, 110)}`);
    const h1 = c.bot.health;
    nether(`kill @e[type=!player,x=${x},y=${y},z=${z},distance=..70]`);
    nether(`forceload remove ${x - 28} ${z - 28} ${x + 28} ${z + 28}`);
    return {
      ok: walled && perch && ghastDied && !died && low > y - 4,
      detail: `${notes.slice(-6).join(' / ')} | walled ${walled} (for the perch ${perch}); window fights ${fought}; ghast ${ghastDied ? `killed ${took} s after the walls` : gone ? 'gone (not killed)' : 'still there after 90 s'}; lowest ${(low - y).toFixed(1)} from the top; ${died ? 'died' : `health ${h1.toFixed(1)}`}`,
    };
  },

  async 'tower-blaze-far'(c) {
    return towerBlazeFar(c, 'arrows');
  },

  async 'tower-blaze-snow'(c) {
    // The same with a bow, no arrows and 32 snowballs, as recording 77's bot had by its fortress: walled
    // in 10 times in 6 minutes on its own bridge over a 32-block drop for blazes 18 to 32 blocks off,
    // it opened no window, as the window fight wanted arrows. It should throw the snowballs (3 a hit,
    // seven to a blaze) from a window and kill the blaze.
    return towerBlazeFar(c, 'snowballs');
  },

  async 'ghast-strike'(c) {
    return ghastStrike(c, true);
  },

  async 'ghast-strike-off'(c) {
    // The same with the fireball guard off: what the ghast does to a bot that does not strike back.
    return ghastStrike(c, false);
  },

  async 'blaze-in-walls'(c) {
    // Walled in from three blazes (no AI) on a fortress floor; then a wall cell opens and a blaze is in
    // it, as when one floated into the cell a dash for a rod had left open: a stage bot stood in its
    // walls with one there and was shot from 20 health to dead in 12 s, as the fight stands down in a
    // shelter and the cell can't be mended with the blaze in it. It should kill the blaze there.
    const y = P + 44;
    const x = CX - 30;
    const z = CZ - 30;
    cmd(`fill ${x - 8} ${y} ${z - 8} ${x + 8} ${y} ${z + 8} nether_bricks`);
    for (const item of ['iron_sword', 'shield', 'cooked_beef 16', 'netherrack 32']) cmd(`give ${c.name} ${item}`);
    for (const [slot, item] of [['head', 'iron_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
      cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
    }
    await waitFor(() => countItem(c.bot, 'netherrack') === 32, 3000);
    await tp(c, x + 0.5, y + 1, z + 0.5);
    await sleep(500);
    for (const [dx, dy, dz] of [[-6, 4, -4], [-7, 3, 3], [-5, 5, 0]] as const) cmd(`summon blaze ${x + dx} ${y + dy} ${z + dz} {NoAI:1b}`);
    const walled = await waitFor(() => c.reflexes.sheltered?.type === 'box', 12_000);
    await waitFor(() => !c.reflexes.busy, 8000);
    const o = c.reflexes.sheltered?.origin ?? new Vec3(x, y + 1, z);
    // The east wall's two blocks out, as a dash for a rod opens them, and a blaze in the gap. (With the
    // upper one left in, the blaze choked in it and died in 10 s on the code before, unhit.)
    cmd(`fill ${o.x + 1} ${o.y} ${o.z} ${o.x + 1} ${o.y + 1} ${o.z} air`);
    cmd(`summon blaze ${o.x + 1.5} ${o.y} ${o.z + 0.5} {NoAI:1b,Tags:["inwall"]}`);
    const t0 = Date.now();
    const inWall = () => Object.values(c.bot.entities).find((e) => e.name === 'blaze' && Math.abs(e.position.x - (o.x + 1.5)) < 0.6 && Math.abs(e.position.z - (o.z + 0.5)) < 0.6);
    const seen = await waitFor(() => Boolean(inWall()), 3000);
    // Killed, not just out of the list: the server's death event for that very blaze.
    const id = inWall()?.id;
    let killed = false;
    const onDead = (e: { id: number }) => {
      if (e.id === id) killed = true;
    };
    c.bot.on('entityDead', onDead);
    const gone = await waitFor(() => killed, 12_000);
    c.bot.off('entityDead', onDead);
    const took = (Date.now() - t0) / 1000;
    const still = id !== undefined && Boolean(c.bot.entities[id]?.isValid);
    // mend-box tries again 5 s after a try that put nothing in (the dying blaze is still in the gap).
    await sleep(7000);
    const mended = [o.offset(1, 0, 0), o.offset(1, 1, 0)].every((q) => !['air', 'cave_air'].includes(c.bot.blockAt(q)?.name ?? 'air'));
    const notes = c.reflexes.history.map((h) => `${h.name}: ${(h.note ?? h.error ?? '').slice(0, 80)}`);
    cmd(`kill @e[type=blaze,x=${x},y=${y},z=${z},distance=..40]`);
    await tp(c, CX + 0.5, P + 1, CZ + 0.5);
    cmd(`fill ${x - 8} ${y} ${z - 8} ${x + 8} ${y + 8} ${z + 8} air`);
    return {
      ok: walled && seen && gone && c.bot.health > 0,
      detail: `${notes.slice(-5).join(' / ')} | walled ${walled}; blaze in the wall seen ${seen}, ${gone ? `killed in ${took.toFixed(1)} s` : `not killed (${still ? 'still there' : 'gone from the list'})`}; cell mended ${mended} | health ${c.bot.health.toFixed(1)}`,
    };
  },

  async 'raw-chicken-in-walls'(c) {
    // Walled in from three blazes (no AI) at 11 health and food 17, too low for health to come back,
    // with only raw chicken to eat. Recording 54's bot stood in its walls like that at 10.4 health
    // for 5 minutes, twice, 6 raw chicken in its bag: it ate them only at 10 health or less, and the
    // walls wait for 14. It should eat and heal to 14.
    const y = P + 44;
    const x = CX + 30;
    const z = CZ - 30;
    cmd(`fill ${x - 8} ${y} ${z - 8} ${x + 8} ${y} ${z + 8} nether_bricks`);
    for (const item of ['iron_sword', 'shield', 'chicken 6', 'netherrack 32']) cmd(`give ${c.name} ${item}`);
    for (const [slot, item] of [['head', 'iron_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
      cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
    }
    await waitFor(() => countItem(c.bot, 'netherrack') === 32 && countItem(c.bot, 'chicken') === 6, 3000);
    await tp(c, x + 0.5, y + 1, z + 0.5);
    await sleep(500);
    for (const [dx, dy, dz] of [[-6, 4, -4], [-7, 3, 3], [-5, 5, 0]] as const) cmd(`summon blaze ${x + dx} ${y + dy} ${z + dz} {NoAI:1b}`);
    const walled = await waitFor(() => c.reflexes.sheltered?.type === 'box', 12_000);
    await waitFor(() => !c.reflexes.busy, 8000);
    cmd(`effect give ${c.name} hunger 10 255 true`);
    await waitFor(() => c.bot.food <= 17, 10_000);
    cmd(`effect clear ${c.name} hunger`);
    for (let i = 0; i < 20 && c.bot.health > 11.5; i++) {
      cmd(`damage ${c.name} 1 minecraft:generic`);
      await sleep(600);
    }
    const h0 = c.bot.health;
    const food0 = c.bot.food;
    const t0 = Date.now();
    const healed = await waitFor(() => c.bot.health >= 14, 120_000);
    const took = (Date.now() - t0) / 1000;
    const eaten = 6 - countItem(c.bot, 'chicken');
    const stillIn = c.reflexes.sheltered?.type === 'box';
    const notes = c.reflexes.history.filter((h) => h.name === 'eat').map((h) => (h.note ?? h.error ?? '').slice(0, 90));
    cmd(`kill @e[type=blaze,x=${x},y=${y},z=${z},distance=..40]`);
    await tp(c, CX + 0.5, P + 1, CZ + 0.5);
    cmd(`fill ${x - 8} ${y} ${z - 8} ${x + 8} ${y + 8} ${z + 8} air`);
    return {
      ok: walled && healed && c.host.deaths.length === 0,
      detail: `${notes.slice(-3).join(' / ')} | walled ${walled}; health ${h0.toFixed(1)} (food ${food0}) → ${healed ? `14 in ${took.toFixed(0)} s` : `${c.bot.health.toFixed(1)} after 120 s`}; ate ${eaten} raw chicken; still walled ${stillIn}`,
    };
  },

  async 'raw-chicken-bow-walls'(c) {
    // Walled in from three blazes (no AI) at 14 to 16 health and food 17, too low for health to come
    // back, with a bow, 32 arrows and only raw chicken to eat. The window fight waits for 16 health;
    // eating in the walls stopped at 14. Side run 11's bot sat like that 6 minutes by a spawner at
    // 15.9 health with 8 raw chicken and 5 blazes round its walls. It should eat, heal to 16 and shoot.
    const y = P + 44;
    const x = CX + 30;
    const z = CZ - 30;
    cmd(`fill ${x - 8} ${y} ${z - 8} ${x + 8} ${y} ${z + 8} nether_bricks`);
    for (const item of ['iron_sword', 'shield', 'chicken 6', 'netherrack 32']) cmd(`give ${c.name} ${item}`);
    for (const [slot, item] of [['head', 'iron_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
      cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
    }
    await waitFor(() => countItem(c.bot, 'netherrack') === 32 && countItem(c.bot, 'chicken') === 6, 3000);
    await tp(c, x + 0.5, y + 1, z + 0.5);
    await sleep(500);
    for (const [dx, dy, dz] of [[-6, 4, -4], [-7, 3, 3], [-5, 5, 0]] as const) cmd(`summon blaze ${x + dx} ${y + dy} ${z + dz} {NoAI:1b}`);
    const walled = await waitFor(() => c.reflexes.sheltered?.type === 'box', 12_000);
    await waitFor(() => !c.reflexes.busy, 8000);
    cmd(`effect give ${c.name} hunger 10 255 true`);
    await waitFor(() => c.bot.food <= 17, 10_000);
    cmd(`effect clear ${c.name} hunger`);
    for (let i = 0; i < 20 && c.bot.health > 15.6; i++) {
      cmd(`damage ${c.name} 1 minecraft:generic`);
      await sleep(600);
    }
    // The bow only now, so no window fight starts at full health before the test.
    for (const item of ['bow', 'arrow 32']) cmd(`give ${c.name} ${item}`);
    await waitFor(() => countItem(c.bot, 'arrow') === 32, 3000);
    const h0 = c.bot.health;
    const food0 = c.bot.food;
    const t0 = Date.now();
    const start = c.reflexes.history.length;
    let healedAt = 0;
    const fought = await waitFor(() => {
      if (!healedAt && c.bot.health >= 16) healedAt = Date.now();
      return c.reflexes.busyWith === 'cover-fight' || c.reflexes.history.slice(start).some((h) => h.name === 'cover-fight');
    }, 90_000);
    const took = (Date.now() - t0) / 1000;
    const eaten = 6 - countItem(c.bot, 'chicken');
    const shots = 32 - countItem(c.bot, 'arrow');
    const notes = c.reflexes.history.slice(start).map((h) => `${h.name}: ${(h.note ?? h.error ?? '').slice(0, 80)}`);
    cmd(`kill @e[type=blaze,x=${x},y=${y},z=${z},distance=..40]`);
    await waitFor(() => !c.reflexes.busy, 10_000);
    await tp(c, CX + 0.5, P + 1, CZ + 0.5);
    cmd(`fill ${x - 8} ${y} ${z - 8} ${x + 8} ${y + 8} ${z + 8} air`);
    return {
      ok: walled && h0 < 16 && h0 >= 14 && food0 < 18 && fought && c.host.deaths.length === 0,
      detail: `${notes.slice(-3).join(' / ')} | walled ${walled}; health ${h0.toFixed(1)} (food ${food0}); ${healedAt ? `16 at ${((healedAt - t0) / 1000).toFixed(0)} s` : 'never 16'}; window fight ${fought ? `at ${took.toFixed(0)} s` : 'none in 90 s'}; ate ${eaten} raw chicken; ${shots} arrows shot`,
    };
  },

  async 'window-far-walker'(c) {
    // Walled in on a nether-brick floor in the sky from three blazes (no AI), at full health with a bow and 32
    // arrows, a skeleton 12 blocks off at the same level and a wither skeleton 13 blocks off and 5
    // below (no AI, so they stay there). Recording 72's bot, at 20 health in walls on a bridge 8
    // blocks from a spawner for 15 minutes (taken down and put up again five times), with a bow and
    // 25 arrows, opened no window while 3 blazes became 15. Its saved entities had a skeleton 12
    // blocks off, a hoglin 10.5 and a wither skeleton 14. A window
    // waited for nothing but blazes within 16, though the fight shuts it for a mob within 8.
    // It should open a window and shoot.
    return windowWalker(c, [
      ['skeleton', 12, 0, 1],
      ['wither_skeleton', 3, -5, 13],
    ], true);
  },

  async 'window-near-walker'(c) {
    // As window-far-walker, with the skeleton 6 blocks off: the window stays shut.
    return windowWalker(c, [['skeleton', 6, 0, 1]], false);
  },

  async 'window-small-cube'(c) {
    // As window-far-walker, with a small magma cube (4 health) 5 blocks off instead: the reflex opens
    // the window with one about (see smallCube), and the window fight shut it at once for it. Bench
    // job1254's bot, walled in by a spawner with 8 to 16 blazes round it and a small magma cube 7 to
    // 8 blocks off, did so 89 times in 7 minutes, 85 with no window opened. It should open one and shoot.
    return windowWalker(c, [['magma_cube', 5, 0, 1, 'Size:1']], true);
  },

  async 'window-crowd'(c) {
    // Recording 81's bot, at full health in walls 16 blocks from a spawner with 14 blazes about,
    // opened a window and went from 20 health to 8 in 9 s for one blaze killed with 7 shots. Here the
    // code before killed all eight but shut its window at 10 or 11 and burned on down to 7.6 (see
    // WINDOW_SHUT_BURNING). See windowCrowd.
    return windowCrowd(c);
  },

  async 'mob-in-corner'(c) {
    // Walled in from three blazes (no AI), then a skeleton (no AI) in a corner beside the walls: outside
    // them, as the walls are the four sides and the roof. The evict counted it as in the shelter: a
    // stage bot at 6 health hit one there once a second for a minute, and each hit stopped its eating.
    const y = P + 44;
    const x = CX - 30;
    const z = CZ + 30;
    cmd(`fill ${x - 8} ${y} ${z - 8} ${x + 8} ${y} ${z + 8} nether_bricks`);
    for (const item of ['iron_sword', 'shield', 'cooked_beef 16', 'netherrack 32']) cmd(`give ${c.name} ${item}`);
    await waitFor(() => countItem(c.bot, 'netherrack') === 32, 3000);
    await tp(c, x + 0.5, y + 1, z + 0.5);
    await sleep(500);
    for (const [dx, dy, dz] of [[-6, 4, -4], [-7, 3, 3], [-5, 5, 0]] as const) cmd(`summon blaze ${x + dx} ${y + dy} ${z + dz} {NoAI:1b}`);
    const walled = await waitFor(() => c.reflexes.sheltered?.type === 'box', 12_000);
    await waitFor(() => !c.reflexes.busy, 8000);
    const o = c.reflexes.sheltered?.origin ?? new Vec3(x, y + 1, z);
    cmd(`fill ${o.x + 1} ${o.y} ${o.z + 1} ${o.x + 1} ${o.y + 1} ${o.z + 1} air`);
    cmd(`summon skeleton ${o.x + 1.5} ${o.y} ${o.z + 1.5} {NoAI:1b,Tags:["corner"]}`);
    const seen = await waitFor(() => Object.values(c.bot.entities).some((e) => e.name === 'skeleton' && e.position.distanceTo(c.bot.entity.position) < 3), 3000);
    const n0 = c.reflexes.history.length;
    await sleep(8000);
    const evicts = c.reflexes.history.slice(n0).filter((h) => h.name === 'evict').length;
    const still = Object.values(c.bot.entities).some((e) => e.name === 'skeleton' && e.position.distanceTo(c.bot.entity.position) < 3);
    const notes = c.reflexes.history.map((h) => `${h.name}: ${(h.note ?? h.error ?? '').slice(0, 80)}`);
    cmd(`kill @e[type=blaze,x=${x},y=${y},z=${z},distance=..40]`);
    cmd(`kill @e[type=skeleton,x=${x},y=${y},z=${z},distance=..40]`);
    await tp(c, CX + 0.5, P + 1, CZ + 0.5);
    cmd(`fill ${x - 8} ${y} ${z - 8} ${x + 8} ${y + 8} ${z + 8} air`);
    return {
      ok: walled && seen && evicts === 0 && c.bot.health > 0,
      detail: `${notes.slice(-4).join(' / ')} | walled ${walled}; skeleton in the corner seen ${seen}, still there ${still}; evicts ${evicts} | health ${c.bot.health.toFixed(1)}`,
    };
  },

  async 'leave-walls-by-travel'(c) {
    // As leave-walls-by-code, but the code is travelTo to a far place (the portal 80 blocks off), as
    // recording 52's bot, out of food in its walls by a spawner, went back for food: mend-box stopped
    // it at once every 30 s for 20 minutes and more.
    const y = P + 38;
    const x = CX + 30;
    const z = CZ + 30;
    cmd(`fill ${x - 8} ${y - 3} ${z - 90} ${x + 8} ${y} ${z + 8} netherrack`);
    cmd(`fill ${x - 8} ${y} ${z - 8} ${x + 8} ${y} ${z + 8} nether_bricks`);
    for (const item of ['iron_sword', 'shield', 'cooked_beef 16', 'netherrack 32', 'diamond_pickaxe']) cmd(`give ${c.name} ${item}`);
    await waitFor(() => countItem(c.bot, 'netherrack') === 32, 3000);
    await tp(c, x + 0.5, y + 1, z + 0.5);
    await sleep(500);
    for (const [dx, dz, tag] of [[-5.5, 8.5, 'go'], [6.5, 7.5, 'go'], [0.5, 9.5, 'stay']] as const) cmd(`summon blaze ${x + dx} ${y + 4} ${z + dz} {NoAI:1b,Tags:["${tag}"]}`);
    const walled = await waitFor(() => c.reflexes.sheltered?.type === 'box', 12_000);
    await sleep(2000);
    cmd(`kill @e[type=blaze,tag=go]`);
    await waitFor(() => !c.reflexes.busy, 8000);
    const ctx = (signal: AbortSignal, ms: number): SkillContext => ({ bot: c.bot, mcData: c.mcData, signal, deadline: Date.now() + ms, log: (m) => log.info(`  ${m}`) });
    const action = await c.host.startAction();
    let walk = '';
    const ac = new AbortController();
    void action.interrupted.then(() => ac.abort());
    const timer = setTimeout(() => ac.abort(), 25_000);
    try {
      walk = await travelTo(ctx(ac.signal, 60_000), x + 0.5, y + 1, z - 80);
    } catch (e) {
      walk = (e as Error).message;
    } finally {
      clearTimeout(timer);
      action.stop();
    }
    const reason = c.host.interrupts.at(-1) ?? '';
    const p = c.bot.entity.position.clone();
    const out = p.distanceTo(new Vec3(x + 0.5, y + 1, z + 0.5)) >= 6;
    const notes = c.reflexes.history.map((h) => `${h.name}: ${h.note ?? h.error}`);
    cmd(`kill @e[type=blaze,x=${x},y=${y},z=${z},distance=..100]`);
    await tp(c, CX + 0.5, P + 1, CZ + 0.5);
    cmd(`fill ${x - 9} ${y - 3} ${z - 91} ${x + 9} ${y + 8} ${z + 9} air`);
    return {
      ok: walled && out && !/lets fire in/.test(reason) && c.bot.health > 0,
      detail: `${notes.slice(-4).join(' / ')} | walled ${walled}, walk "${walk.slice(0, 80)}", interrupt "${reason}", out ${out} at ${p.floored()} | health ${c.bot.health.toFixed(1)}`,
    };
  },

  async 'mend-stops-code'(c) {
    // Walled in; then, three times, the agent's code starts and a wall cell goes to air without a dig
    // the reflexes see (a server command here): recording 52's bot, sent back for food, was stopped by
    // mend-box within a second of each start, a turn every 30 s for over 10 minutes. Twice is mend-box's; the third time
    // the walls are the code's.
    const y = P + 38;
    const x = CX - 14;
    const z = CZ + 14;
    cmd(`fill ${x - 8} ${y} ${z - 8} ${x + 8} ${y} ${z + 8} nether_bricks`);
    for (const item of ['iron_sword', 'shield', 'cooked_beef 16', 'netherrack 32', 'diamond_pickaxe']) cmd(`give ${c.name} ${item}`);
    await waitFor(() => countItem(c.bot, 'netherrack') === 32, 3000);
    await tp(c, x + 0.5, y + 1, z + 0.5);
    await sleep(500);
    for (const [dx, dz, tag] of [[-5.5, 8.5, 'go'], [6.5, 7.5, 'go'], [0.5, 9.5, 'stay']] as const) cmd(`summon blaze ${x + dx} ${y + 4} ${z + dz} {NoAI:1b,Tags:["${tag}"]}`);
    const walled = await waitFor(() => c.reflexes.sheltered?.type === 'box', 12_000);
    await sleep(2000);
    cmd(`kill @e[type=blaze,tag=go]`);
    await waitFor(() => !c.reflexes.busy, 8000);
    const o = c.reflexes.sheltered?.origin ?? new Vec3(x, y + 1, z);
    const stops: boolean[] = [];
    for (let i = 0; i < 3; i++) {
      await waitFor(() => !c.reflexes.busy, 8000);
      const before = c.host.interrupts.length;
      const action = await c.host.startAction();
      cmd(`setblock ${o.x} ${o.y + 1} ${o.z - 1} air`);
      stops.push(await waitFor(() => c.host.interrupts.length > before, 3000));
      action.stop();
      await sleep(1500);
    }
    const left = c.reflexes.sheltered === undefined;
    const notes = c.reflexes.history.map((h) => `${h.name}: ${(h.note ?? h.error ?? '').slice(0, 70)}`);
    cmd(`kill @e[type=blaze,x=${x},y=${y},z=${z},distance=..40]`);
    await tp(c, CX + 0.5, P + 1, CZ + 0.5);
    cmd(`fill ${x - 9} ${y} ${z - 9} ${x + 9} ${y + 8} ${z + 9} air`);
    return {
      ok: walled && stops[0] === true && stops[2] === false && left && c.bot.health > 0,
      detail: `${notes.slice(-3).join(' / ')} | walled ${walled}; code stopped by mend-box: ${stops.join(', ')}; walls left to the code ${left} | health ${c.bot.health.toFixed(1)}`,
    };
  },

  async 'nether-no-food-comes-out'(c) {
    // In the Nether with nothing to eat and food 17, no day comes and health never will: after the
    // 90 s it comes out once nothing is near (to go back through the portal for food), rather than
    // wait there for good. The code before did so too, as mineflayer reads the Nether's time as day
    // (a 26.1 server sends it no clock for it); this keeps it so. At midnight all the same.
    cmd('time set midnight');
    const x = 7400;
    const y = 100;
    const z = 7400;
    const nether = (s: string) => cmd(`execute in minecraft:the_nether run ${s}`);
    nether(`forceload add ${x - 40} ${z - 40} ${x + 40} ${z + 40}`);
    nether(`fill ${x - 20} ${y - 3} ${z - 20} ${x + 20} ${y - 1} ${z + 20} netherrack`);
    nether(`fill ${x - 20} ${y} ${z - 20} ${x + 20} ${y + 13} ${z + 20} air`);
    nether(`fill ${x - 20} ${y + 14} ${z - 20} ${x + 20} ${y + 27} ${z + 20} air`);
    nether(`kill @e[type=!player,x=${x},y=${y},z=${z},distance=..60]`);
    cmd(`give ${c.name} iron_pickaxe`);
    cmd(`give ${c.name} stone_sword`);
    cmd(`give ${c.name} cobblestone 24`);
    await sleep(500);
    const moved = once(c.bot as unknown as NodeJS.EventEmitter, 'forcedMove');
    nether(`tp ${c.name} ${x + 0.5} ${y} ${z + 0.5}`);
    await Promise.race([moved, sleep(5000)]);
    await waitFor(() => /nether/.test(String(c.bot.game?.dimension ?? '')), 10_000);
    await c.bot.waitForChunksToLoad();
    await sleep(1500);
    cmd(`effect give ${c.name} hunger 10 255 true`);
    await waitFor(() => c.bot.food <= 17, 10_000);
    cmd(`effect clear ${c.name} hunger`);
    cmd(`damage ${c.name} 16 minecraft:generic`);
    await waitFor(() => c.bot.health <= 4, 3000);
    const food = c.bot.food;
    nether(`summon zombie ${x + 3} ${y} ${z}`);
    nether(`summon zombie ${x - 3} ${y} ${z}`);
    const hid = await waitFor(() => c.reflexes.sheltered !== undefined && !c.reflexes.busy, 20_000);
    const kind = c.reflexes.sheltered?.type ?? 'none';
    nether(`kill @e[type=zombie,x=${x},y=${y},z=${z},distance=..40]`);
    const t0 = Date.now();
    // Not before the 90 s (health 4 is no health to come out at), and soon after them.
    const early = hid && (await waitFor(() => !c.reflexes.sheltered, 80_000));
    const out = hid && !early && (await waitFor(() => !c.reflexes.sheltered && !c.reflexes.busy, 40_000));
    const notes = c.reflexes.history.filter((h) => ['hide', 'dig-out'].includes(h.name)).map((h) => `${h.name}: ${h.note ?? h.error}`);
    const health = c.bot.health;
    nether(`kill @e[type=!player,x=${x},y=${y},z=${z},distance=..60]`);
    nether(`forceload remove ${x - 40} ${z - 40} ${x + 40} ${z + 40}`);
    cmd('time set day');
    return {
      ok: hid && !early && out && c.host.deaths.length === 0,
      detail: `${notes.slice(-3).join(' / ')} | food ${food}; sheltered in ${kind}; ${early ? 'out too early' : out ? `out ${((Date.now() - t0) / 1000).toFixed(0)} s after the zombies went` : 'still in'}; health ${health.toFixed(1)}`,
    };
  },

  async 'nether-starving-calm'(c) {
    // Recording 88's bot, in the Nether at 3.7 health with nothing to eat, stood 64 s in its own
    // tunnel before its next turn, the agent waiting for calm (up to two minutes at 6 health or
    // less while a mob is about), until a piglin came and killed it. Health cannot come back there:
    // the wait only gives the mob time. A piglin that does not move (no AI) 12 blocks off in plain
    // sight, the bot at 5 health with food under 18 and nothing to eat: the agent's wait for calm
    // has to end within 10 s.
    const x = 7460;
    const y = 100;
    const z = 7400;
    const nether = (s: string) => cmd(`execute in minecraft:the_nether run ${s}`);
    nether(`forceload add ${x - 40} ${z - 40} ${x + 40} ${z + 40}`);
    nether(`fill ${x - 20} ${y - 3} ${z - 20} ${x + 20} ${y - 1} ${z + 20} netherrack`);
    nether(`fill ${x - 20} ${y} ${z - 20} ${x + 20} ${y + 13} ${z + 20} air`);
    nether(`kill @e[type=!player,x=${x},y=${y},z=${z},distance=..60]`);
    cmd(`give ${c.name} stone_sword`);
    cmd(`give ${c.name} stone_pickaxe`);
    cmd(`give ${c.name} netherrack 32`);
    await sleep(500);
    const moved = once(c.bot as unknown as NodeJS.EventEmitter, 'forcedMove');
    nether(`tp ${c.name} ${x + 0.5} ${y} ${z + 0.5}`);
    await Promise.race([moved, sleep(5000)]);
    await waitFor(() => /nether/.test(String(c.bot.game?.dimension ?? '')), 10_000);
    await c.bot.waitForChunksToLoad();
    await sleep(1500);
    cmd(`effect give ${c.name} hunger 10 255 true`);
    await waitFor(() => c.bot.food <= 17, 10_000);
    cmd(`effect clear ${c.name} hunger`);
    cmd(`damage ${c.name} 15 minecraft:generic`);
    await waitFor(() => c.bot.health <= 5, 3000);
    nether(`summon piglin ${x + 12.5} ${y} ${z + 0.5} {NoAI:1b,PersistenceRequired:1b}`);
    const seen = await waitFor(
      () => Object.values(c.bot.entities).some((e) => e.name === 'piglin' && e.position.distanceTo(new Vec3(x + 12.5, y, z + 0.5)) < 2),
      5000,
    );
    await sleep(1000);
    const t0 = Date.now();
    const calm = await Promise.race([c.reflexes.waitForCalm(30_000).then(() => true), sleep(40_000).then(() => false)]);
    const took = (Date.now() - t0) / 1000;
    // The nearest piglin: the Nether's own may be in the bot's list too, further off.
    const near = Object.values(c.bot.entities)
      .filter((e) => e.name === 'piglin' && c.bot.entity)
      .map((e) => e.position.distanceTo(c.bot.entity.position))
      .sort((a, b) => a - b)[0];
    const dist = near === undefined ? 'none' : near.toFixed(1);
    const notes = c.reflexes.history.slice(-3).map((h) => `${h.name}: ${h.note ?? h.error}`);
    const health = c.bot.health;
    const food = c.bot.food;
    nether(`kill @e[type=!player,x=${x},y=${y},z=${z},distance=..60]`);
    nether(`forceload remove ${x - 40} ${z - 40} ${x + 40} ${z + 40}`);
    return {
      ok: seen && calm && took <= 10 && c.host.deaths.length === 0,
      detail: `${notes.join(' / ') || 'no reflex'} | piglin ${seen ? `seen, ${dist} blocks off` : 'never seen'}; the wait for calm ${calm ? `ended after ${took.toFixed(1)} s` : 'still going after 40 s'}; health ${health.toFixed(1)}, food ${food}`,
    };
  },

  async 'rotten-flesh-to-heal'(c) {
    // Recording 43's bot sat at 6 health and food 17 (too low for health to come back) for 9 minutes
    // with 2 rotten flesh in its bag. A player eats it in a pinch: food goes to 18 or more and health
    // comes back. A spider eye in the bag too stays uneaten (it poisons).
    cmd(`give ${c.name} rotten_flesh 2`);
    cmd(`give ${c.name} spider_eye 1`);
    cmd(`effect give ${c.name} hunger 10 255 true`);
    await waitFor(() => c.bot.food <= 17, 10_000);
    cmd(`effect clear ${c.name} hunger`);
    cmd(`damage ${c.name} 14 minecraft:generic`);
    await waitFor(() => c.bot.health <= 6, 3000);
    const h0 = c.bot.health;
    const food0 = c.bot.food;
    const ate = await waitFor(() => countItem(c.bot, 'rotten_flesh') < 2, 15_000);
    await sleep(20_000);
    const notes = c.reflexes.history.filter((h) => h.name === 'eat').map((h) => h.note ?? h.error);
    return {
      ok: ate && c.bot.health > h0 && countItem(c.bot, 'spider_eye') === 1 && c.host.deaths.length === 0,
      detail: `${notes.join(' / ')} | food ${food0} → ${c.bot.food}; health ${h0.toFixed(1)} → ${c.bot.health.toFixed(1)} 20 s after; rotten flesh left ${countItem(c.bot, 'rotten_flesh')}, spider eye ${countItem(c.bot, 'spider_eye')}`,
    };
  },

  async 'magma-swarm'(c) {
    // Six small magma cubes (what a big one splits into) round a bot at full health with an iron
    // sword and armour: each dies to one hit, so a player swats them rather than run, as one bot
    // did four times in its last seven turns at a fortress.
    cmd(`give ${c.name} iron_sword`);
    for (const [slot, item] of [['head', 'iron_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
      cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
    }
    await sleep(500);
    for (const [dx, dz] of [[4, 0], [-4, 0], [0, 4], [0, -4], [3, 3], [-3, -3]]) cmd(`summon magma_cube ${CX + dx} ${P + 1} ${CZ + dz} {Size:1}`);
    const cubes = () => Object.values(c.bot.entities).filter((e) => e.name === 'magma_cube').length;
    await waitFor(() => cubes() >= 6, 5000);
    await sleep(300);
    const sizes = Object.values(c.bot.entities).filter((e) => e.name === 'magma_cube').map((e) => String((e.metadata as unknown[] | undefined)?.[16]));
    const killed = await waitFor(() => cubes() === 0 || c.host.deaths.length > 0, 60_000);
    await waitFor(() => !c.reflexes.busy, 5000);
    const runs = c.reflexes.history.filter((h) => h.name === 'flee').length;
    return {
      ok: killed && cubes() === 0 && runs === 0 && c.host.deaths.length === 0,
      detail: `${c.reflexes.history.map((h) => `${h.name}: ${h.note ?? h.error}`).join(' / ')} | health ${c.bot.health} | sizes seen ${sizes.join(',')}`,
    };
  },

  async 'wither-pair'(c) {
    return witherPair(c, 5);
  },

  async 'wither-one'(c) {
    // One wither skeleton on a bot at full health, iron armour, sword and shield, no healing: a fight,
    // fought shield up with critical hits. The detail line says how much health it cost.
    return witherPair(c, 4, 1, 0);
  },

  async 'wither-one-mid'(c) {
    // Recording 86's bot, at 10 health in a fortress (iron chestplate, leggings and boots, no helmet,
    // iron sword and shield), fought one wither skeleton; a second came 1 s later, and it was hit
    // from 10 to 1.4 in 2 s and died running. One 4 blocks off, another 10 blocks off 2 s later.
    return witherPair(c, 4, 1, 10, false, { late: 10, bare: true });
  },

  async 'wither-pair-light'(c) {
    // Side run 13's bot at full health in a fortress, in an iron chestplate and boots only (no
    // helmet or leggings), iron sword and shield: two wither skeletons 5.5 and 7 blocks off, a third
    // 2 s later. It fought the two, walked into them, was hit from 20 to 12.5 in a second, could not
    // build up with one in its cell, ran, and was dead 19 s later.
    return witherPair(c, 5.5, 2, 0, false, { late: 10, light: true });
  },

  async 'wither-one-low'(c) {
    // One wither skeleton on a bot at 8 health: a hit or two from dead, and no outrunning it. Up a
    // pillar out of its reach, and hit it from there (a bot that fought, then ran, died in a fortress).
    return witherPair(c, 4, 1, 12);
  },

  async 'enderman-low'(c) {
    // An enderman turns on a bot at 11 health in the open, 10 blocks off (sword, chestplate,
    // shovel): running is no use and a pillar little (it teleports up beside one). Into a nook two
    // high while it comes, out of its reach, and kill it from there. A bot that ran, pillared and
    // ran again died so in a warped forest.
    return endermanOn(c, 10, 9, 'enderman-nook');
  },

  async 'enderman-close'(c) {
    // The same one at the bot's side at 8 health: little time to dig a nook (one took 11 health in
    // three seconds there, and the nook dug with it 4 blocks off ended at 0.35 health in 2 runs of 7).
    // Up out of its reach at once (a pillar five high: it reaches the top of three with a jump), where
    // it cannot get at the bot. Not running, not a fight in the open.
    return endermanOn(c, 1.5, 12, 'hide|enderman-nook', true);
  },
  async 'enderman-wall'(c) {
    // A floor one block thick over a cave, so no pit can be dug (a pearl hunt fought two endermen in
    // the open on such ground and died), and a hill rising to the west. Into the hillside at the
    // bot's own level, two blocks in, out of the enderman's reach, and kill it from there.
    cmd(`fill ${CX - 6} ${P - 2} ${CZ - 6} ${CX + 12} ${P - 1} ${CZ + 6} air`);
    cmd(`fill ${CX - 8} ${P + 1} ${CZ - 5} ${CX - 1} ${P + 6} ${CZ + 5} dirt`);
    await sleep(500);
    const r = await endermanOn(c, 10, 9, 'enderman-nook');
    const p = c.bot.entity.position.floored();
    // Or one block further into the hillside: the fight steps in there when an enderman takes a roof
    // block (this hill is dirt) and stands at the gap.
    const inWall = (p.x === CX - 2 || p.x === CX - 3) && p.y === P + 1 && p.z === CZ;
    return { ok: r.ok && inWall, detail: `${r.detail}${inWall ? ` (in the hillside${p.x === CX - 3 ? ', one block further in' : ''})` : ' (not in the hillside nook)'}` };
  },

  async 'enderman-roof-taken'(c) {
    const ENDER_TAKES = /^(dirt|grass_block|coarse_dirt|sand|gravel)$/;
    // The enderman-wall hillside. Once the bot is fighting from its nook with the enderman close, the
    // roof over the tunnel's first block goes, as when an enderman takes it (one did, stepped into
    // the column it opened, three high then, and hit the bot at the end from 11 health to 7, then
    // came back through it after teleporting off and killed it). An enderman takes a block from
    // beside it, so it is often in the column before the block can go back: the bot lives, and the
    // roof is back by the end.
    cmd(`fill ${CX - 6} ${P - 2} ${CZ - 6} ${CX + 12} ${P - 1} ${CZ + 6} air`);
    cmd(`fill ${CX - 8} ${P + 1} ${CZ - 5} ${CX - 1} ${P + 6} ${CZ + 5} dirt`);
    await sleep(500);
    const roof = new Vec3(CX - 1, P + 3, CZ);
    let taken = false;
    const take = (async () => {
      const ready = await waitFor(() => {
        const p = c.bot.entity.position.floored();
        const e = Object.values(c.bot.entities).find((x) => x.name === 'enderman');
        return p.x === CX - 2 && p.y === P + 1 && p.z === CZ && Boolean(e && e.position.distanceTo(c.bot.entity.position) < 5);
      }, 40_000);
      if (!ready) return;
      cmd(`setblock ${roof.x} ${roof.y} ${roof.z} air`);
      taken = true;
    })();
    const r = await endermanOn(c, 10, 9, 'enderman-nook');
    await take;
    const now = c.bot.blockAt(roof)?.name ?? '?';
    const mends = c.reflexes.history.filter((h) => h.name === 'mend-nook').length;
    // Killed, or alive in a whole nook (this one with its roof back, or another dug since) once it
    // teleported off and stayed away.
    const alive = c.host.deaths.length === 0 && c.bot.health > 0;
    const safe = safeInNook(c.bot);
    const mended = now !== 'air' && !ENDER_TAKES.test(now);
    return {
      ok: taken && alive && (r.ok || safe),
      detail: `${r.detail} | roof taken: ${taken}, now ${now}${mended ? ' (mended)' : ''}; mend-nook runs: ${mends}${safe ? ' | safe in a nook' : ''}`,
    };
  },

  async 'enderman-cap'(c) {
    // On a huge fungus's cap: wart blocks one thick with air under them (no pit, no nook) and another
    // cap 3 blocks over (no room for a pillar). A pearl hunter fought an enderman in the open there
    // from 20 health to 7 with no reflex taking it on, then ran, and died. At 12 health with one
    // coming: walls and a roof of netherrack, where it cannot see the bot or take the blocks out.
    cmd(`fill ${CX - 6} ${P - 3} ${CZ - 6} ${CX + 12} ${P - 1} ${CZ + 6} air`);
    cmd(`fill ${CX - 6} ${P} ${CZ - 6} ${CX + 12} ${P} ${CZ + 6} warped_wart_block`);
    cmd(`fill ${CX - 6} ${P + 4} ${CZ - 6} ${CX + 12} ${P + 4} ${CZ + 6} warped_wart_block`);
    await sleep(500);
    const r = await endermanOn(c, 5, 8, 'enderman-nook|hide', true);
    const boxed = /sheltered in: box/.test(r.detail);
    return { ok: r.ok && boxed, detail: `${r.detail}${boxed ? '' : ' (not walled in)'}` };
  },

  async 'enderman-pressed'(c) {
    // An angry enderman against a bot at 6 health in iron, close enough to stand in the cell the
    // pillar's first block goes in (a bot whose pillar never went up so died at 3 health in a warped
    // forest). Up three if the block goes in; if not, two down into a covered hole. Either way, live.
    return endermanPressed(c, 0);
  },

  async 'enderman-pinned'(c) {
    // The same, with the enderman held for 3 s where its body takes a fifth of the bot's own cell, so
    // the pillar's first block cannot go in there: the bot steps to a free cell and builds up from it.
    return endermanPressed(c, 3000);
  },

  async 'enderman-water'(c) {
    // Two angry endermen at the side of a bot at 16 health in iron, with a sword and a water bucket
    // (dragon1's bot, so caught on the End island with the dragon's breath about, went from 20 to
    // dead in 10 s). Water at its feet, which they will not walk or teleport into, until their anger
    // passes; then the water back in the bucket. Live through 45 s, the bucket carried at the end.
    return endermenWater(c);
  },

  async 'enderman-water-eat'(c) {
    // As enderman-water, with food: it eats while it waits in the water, and the bite takes the empty
    // bucket out of its hand (a bench bot then left the water there, and had none for the next
    // endermen). The bucket carried at the end, and at least one bite.
    return endermenWater(c, true);
  },

  async 'enderman-in-breath'(c) {
    // In the dragon's breath at 8 health with an angry enderman coming: out of the breath first.
    // A dragon bench bot at 6 health walking out of a fireball's cloud was stopped there by the nook
    // reflex to dig in, and the cloud took it to 0.6 health in 2 s.
    return endermanInBreath(c);
  },

  async 'enderman-away'(c) {
    // An enderman the bot is fighting teleports 12 blocks off. A player waits for it where it
    // stands (it comes back to hit); a dragon bench bot in the pit under the perch ran after one
    // that had gone 15 blocks off, out of the pit and into the landing dragon's head.
    return endermanAway(c);
  },

  async 'enderman-water-lift'(c) {
    // As enderman-water, the bot lifted out of its water for a second once it stands in it (as a hit
    // does): a knock-up in the air over the cell is not being carried out of it. A dragon bench bot,
    // lifted 1.2 blocks by an enderman's hit, picked its water up, and two took it from 19 to 8 health.
    return endermenWater(c, false, false, true);
  },

  async 'enderman-water-slope'(c) {
    // As enderman-water, with the ground a block lower two blocks off. Water finds a way down
    // within 4 blocks and runs only that way: poured there, it ran down the step, the cells round
    // the bot stayed dry, and its pull carried a dragon bench bot down out of it (two endermen took
    // it from 15 health to dead in 30 s). Water on level ground, stepped to first if need be.
    return endermenWater(c, false, true);
  },

  async 'perch-water'(c) {
    // Two angry endermen beside a bot 6 blocks from a dragon sitting on the fountain. A late chain's
    // bot, under the perched dragon's middle, was taken by the water reflex to a cell 5.7 blocks from
    // it, and stood in its water while the dragon's head, turned to it, took it from 20 health to
    // dead in 3 s. Water only where the head cannot reach, from the fountain whichever way it turns.
    // The dragon has no AI here (its head hurts nothing), and the dragon-head reflex is held off, as
    // the dragon fight holds it off: the pour spot alone.
    return perchWater(c);
  },

  async 'perch-head'(c) {
    // A live dragon sitting on the fountain, the bot idle 6 blocks from its middle at full health in
    // iron: it turns to the bot and its head hits twice a second (in the first perch-water check,
    // before the dragon there lost its AI, a bot standing so went from 20 health to 4 in 3 s). Out of
    // the head's reach, whichever way it turns, and of the breath it aims there next.
    return perchWater(c, true);
  },

  async 'perch-approach'(c) {
    // The tenth late chain's bot, 16 blocks out as the dragon sat down on the fountain and turned to
    // face it, walked in for the pit under its middle and through its head: three of the head's hits
    // in 2 s through iron (18.4 health to 9.1), and a fourth before the dragon head reflex took it out
    // at 5.9.
    return perchApproach(c);
  },

  async 'perch-approach-low'(c) {
    // The same with the dragon on its low seat, level with the top bedrock (as the tenth late chain's
    // sat, 67 and a bit): its head and neck a block lower, over the ground round the pit.
    return perchApproach(c, 67.2);
  },

  async 'perch-approach-wide'(c) {
    // The same with the pit a square 7 wide (wider than the game makes it): the walk in to a spot in
    // it goes nearer the head, as the tenth late chain's did. The check's first arena; the code before
    // the swept head cost was hit on the way in in 3 of 4 runs here, with the game's own pit in none.
    return perchApproach(c, 68, true);
  },

  async 'junk-in-tunnel'(c) {
    // A bag full of cobblestone in a tunnel two high, roofed and walled: nowhere to throw it that the
    // bot won't walk back over. It digs a hole two deep beside it, tosses the junk in, covers it, and
    // walking the tunnel both ways over the hole picks none of it back up (recording 25 dropped the
    // same 180 cobbled deepslate twice in 9 s in such tunnels).
    const y = P - 6;
    cmd(`fill ${CX - 8} ${P - 12} ${CZ - 3} ${CX + 8} ${P - 4} ${CZ + 3} stone`);
    cmd(`fill ${CX - 6} ${y} ${CZ} ${CX + 6} ${y + 1} ${CZ} air`);
    await sleep(500);
    await tp(c, CX + 0.5, y, CZ + 0.5);
    cmd(`give ${c.name} stone_pickaxe`);
    for (let i = 0; i < 34; i++) cmd(`give ${c.name} cobblestone 64`);
    const full = await waitFor(() => countItem(c.bot, 'cobblestone') >= 34 * 64, 5000);
    const dropped = await waitFor(() => c.reflexes.history.some((h) => h.name === 'auto-drop'), 20_000);
    await waitFor(() => !c.reflexes.busy, 8000);
    const note = c.reflexes.history.find((h) => h.name === 'auto-drop');
    const after = countItem(c.bot, 'cobblestone');
    const stacks = Object.values(c.bot.entities)
      .filter((e) => e.name === 'item' && e.position.distanceTo(c.bot.entity.position) < 6)
      .map((e) => `${e.position.x.toFixed(1)},${e.position.y.toFixed(1)},${e.position.z.toFixed(1)}`);
    log.info(`junk-in-tunnel: bot at ${c.bot.entity.position.floored()}, stacks at ${stacks.join(' ') || 'none in sight'}`);
    // Covered: one cell of the tunnel floor beside where it stood is no longer stone but a block put back.
    const floor = [-1, 1].map((dx) => c.bot.blockAt(new Vec3(CX + dx, y - 1, CZ))?.name ?? '?');
    const covered = floor.some((n) => n !== 'stone' && n !== 'air' && n !== '?');
    // Along the tunnel and back, over the hole.
    const ctx: SkillContext = { bot: c.bot, mcData: c.mcData, signal: new AbortController().signal, deadline: Date.now() + 30_000, log: () => {} };
    for (const x of [CX - 5, CX + 5, CX]) await gotoGoal(ctx, new goals.GoalBlock(x, y, CZ), 10_000).catch(() => {});
    await sleep(1500);
    const back = countItem(c.bot, 'cobblestone');
    const loose = Object.values(c.bot.entities).filter((e) => e.name === 'item' && e.position.y >= y - 0.5 && Math.abs(e.position.z - (CZ + 0.5)) < 2).length;
    return {
      ok: full && dropped && Boolean(note?.note?.includes('into a covered hole')) && covered && back <= after + 4 && loose === 0,
      detail: `${note?.note ?? note?.error ?? 'no auto-drop'} | floor beside: ${floor.join(', ')} | cobblestone ${34 * 64}→${after}→${back} after walking the tunnel | loose stacks in the tunnel: ${loose}`,
    };
  },

  async 'junk-no-hole'(c) {
    // A full bag at the end of a dead-end tunnel three long over bedrock (recording 28's bot by a lava
    // lake at y -55): no lava, no room to throw, no floor to dig a hole in. It used to keep the junk,
    // and mined two turns of obsidian it could not pick up. Now it drops it on the floor down the
    // tunnel, out of the pickup reach, and the room stays free.
    const y = P - 6;
    const z = CZ + 10;
    cmd(`fill ${CX - 6} ${P - 12} ${z - 3} ${CX + 6} ${P - 4} ${z + 3} stone`);
    cmd(`fill ${CX - 1} ${y - 2} ${z - 1} ${CX + 4} ${y - 1} ${z + 1} bedrock`);
    cmd(`fill ${CX} ${y} ${z} ${CX + 3} ${y + 1} ${z} air`);
    await sleep(500);
    await tp(c, CX + 0.5, y, z + 0.5);
    cmd(`give ${c.name} stone_pickaxe`);
    for (let i = 0; i < 35; i++) cmd(`give ${c.name} cobblestone 64`);
    const full = await waitFor(() => countItem(c.bot, 'cobblestone') >= 35 * 64, 5000);
    const dropped = await waitFor(() => c.reflexes.history.some((h) => h.name === 'auto-drop'), 20_000);
    await waitFor(() => !c.reflexes.busy, 8000);
    const note = c.reflexes.history.find((h) => h.name === 'auto-drop');
    const after = countItem(c.bot, 'cobblestone');
    // Past the pickup delay: still out of reach, the room still free.
    await sleep(4000);
    const later = countItem(c.bot, 'cobblestone');
    const free = freeSlots(c.bot);
    return {
      // On the floor, or thrown down the tunnel when the bot stands a little off the middle of its cell
      // and the way just counts as room to throw (3 blocks out either way).
      ok: full && dropped && /on the floor|dropped \d+ cobblestone\.$/.test(note?.note ?? '') && free >= 2 && later <= after,
      detail: `${note?.note ?? note?.error ?? 'no auto-drop'} | cobblestone ${35 * 64}→${after}→${later} 4 s later | free slots ${free}`,
    };
  },

  async 'junk-on-perch'(c) {
    // A full bag on a walkway one block wide, 12 blocks over the ground (recording 62's bot, on a
    // perch over a 19-block drop, threw its junk along the walkway five times in four minutes and
    // walked back over it each time). Over the side with it: then along the walkway and back, and the
    // bag stays as it was.
    const x0 = CX - 60;
    const z0 = CZ + 60;
    const y = P + 12;
    cmd(`fill ${x0 - 5} ${P} ${z0 - 6} ${x0 + 5} ${P + 16} ${z0 + 6} air`);
    cmd(`fill ${x0 - 5} ${P} ${z0 - 6} ${x0 + 5} ${P} ${z0 + 6} stone`);
    cmd(`fill ${x0} ${y} ${z0 - 4} ${x0} ${y} ${z0 + 4} stone`);
    await sleep(500);
    await tp(c, x0 + 0.5, y + 1, z0 + 0.5);
    cmd(`give ${c.name} stone_pickaxe`);
    for (let i = 0; i < 35; i++) cmd(`give ${c.name} cobblestone 64`);
    const full = await waitFor(() => countItem(c.bot, 'cobblestone') >= 35 * 64, 5000);
    const dropped = await waitFor(() => c.reflexes.history.some((h) => h.name === 'auto-drop'), 20_000);
    await waitFor(() => !c.reflexes.busy, 8000);
    const note = c.reflexes.history.find((h) => h.name === 'auto-drop');
    const after = countItem(c.bot, 'cobblestone');
    await sleep(3000);
    const stacks = Object.values(c.bot.entities).filter((e) => e.name === 'item' && Math.abs(e.position.x - x0 - 0.5) < 8 && Math.abs(e.position.z - z0 - 0.5) < 8);
    const below = stacks.filter((e) => e.position.y < y - 2).length;
    // Along the walkway to each end and back.
    const ctx: SkillContext = { bot: c.bot, mcData: c.mcData, signal: new AbortController().signal, deadline: Date.now() + 40_000, log: () => {} };
    for (const z of [z0 - 4, z0 + 4, z0]) await gotoGoal(ctx, new goals.GoalBlock(x0, y + 1, z), 10_000).catch(() => {});
    await sleep(1500);
    const back = countItem(c.bot, 'cobblestone');
    const at = c.bot.entity.position;
    const onWalk = Math.abs(at.y - (y + 1)) < 0.6;
    return {
      ok: full && dropped && Boolean(note?.note?.includes('over the edge')) && back <= after + 4 && onWalk && freeSlots(c.bot) >= 2,
      detail: `${note?.note ?? note?.error ?? 'no auto-drop'} | ${stacks.length} stacks about, ${below} down below | cobblestone ${35 * 64}→${after}→${back} after walking the walkway | bot at ${at.x.toFixed(1)}, ${at.y.toFixed(1)}, ${at.z.toFixed(1)} | free slots ${freeSlots(c.bot)}`,
    };
  },

  async 'lavafall-by-bridge'(c) {
    // The fortress benchmark's death (job762, run 3): on its own bridge one wide beside a lavafall
    // down a cliff, the bot put a block in the fall at head height; the fall spread over the bridge
    // and it burned to death. Here a fall down a cliff face, passing the bridge's side a block off: it
    // falls on past, and the bot leaves it be and stays dry.
    const x0 = CX + 60;
    const z0 = CZ - 60;
    const y = P + 12;
    const box = `${x0 - 6} ${P} ${z0 - 6} ${x0 + 6} ${y + 10} ${z0 + 6}`;
    cmd(`fill ${box} air`);
    cmd(`fill ${x0 - 6} ${P} ${z0 - 6} ${x0 + 6} ${P} ${z0 + 6} stone`);
    cmd(`fill ${x0} ${y} ${z0 - 4} ${x0} ${y} ${z0 + 4} stone`);
    cmd(`fill ${x0 - 2} ${P + 1} ${z0 - 2} ${x0 - 2} ${y + 8} ${z0 + 2} stone`);
    // The source in a notch in the cliff (stone on its three open sides), so it only falls.
    cmd(`fill ${x0 - 1} ${y + 8} ${z0 - 1} ${x0} ${y + 9} ${z0 + 1} stone`);
    cmd(`fill ${x0 - 1} ${P + 1} ${z0} ${x0 - 1} ${y + 7} ${z0} lava[level=8]`);
    cmd(`setblock ${x0 - 1} ${y + 8} ${z0} lava`);
    cmd(`give ${c.name} cobblestone 32`);
    await sleep(2000);
    await tp(c, x0 + 0.5, y + 1, z0 + 0.5);
    const h0 = c.bot.health;
    let low = h0;
    const watch = () => {
      low = Math.min(low, c.bot.health);
    };
    c.bot.on('health', watch);
    const n0 = c.reflexes.history.length;
    await sleep(15_000);
    c.bot.removeListener('health', watch);
    const fired = c.reflexes.history.slice(n0).map((h) => h.name);
    const lavaOnBridge = [-2, -1, 0, 1, 2].some((dz) => [1, 2].some((dy) => c.bot.blockAt(new Vec3(x0, y + dy, z0 + dz))?.name === 'lava'));
    const fall = [1, 2].map((dy) => c.bot.blockAt(new Vec3(x0 - 1, y + dy, z0))?.name ?? '?').join('/');
    const at = c.bot.entity.position.clone();
    await tp(c, CX + 0.5, P + 1, CZ + 0.5);
    cmd(`fill ${box} air`);
    return {
      ok: !fired.includes('block-lava') && !fired.includes('escape-lava') && low >= h0 && !lavaOnBridge,
      detail: `reflexes ${fired.join(',') || 'none'} | fall beside feet/head ${fall} | lava on the bridge ${lavaOnBridge} | health ${h0}, lowest ${low} | bot at ${at.x.toFixed(1)}, ${at.y.toFixed(1)}, ${at.z.toFixed(1)}`,
    };
  },

  async 'junk-in-shaft'(c) {
    // A full bag at the foot of a 1x1 shaft (recording 43's bot, digging down to gravel for flint with
    // 63 cobbled deepslate, failed at 5 gravel in 1 s: "There are no defined chest locations!"). No
    // side is open to toss through: it cuts an opening into the wall, digs the hole under it, tosses
    // the junk in and covers it, and the room stays free.
    const y = P - 8;
    const z = CZ - 10;
    cmd(`fill ${CX - 4} ${y - 4} ${z - 4} ${CX + 4} ${P - 1} ${z + 4} stone`);
    cmd(`fill ${CX} ${y} ${z} ${CX} ${P - 1} ${z} air`);
    await sleep(500);
    await tp(c, CX + 0.5, y, z + 0.5);
    cmd(`give ${c.name} stone_pickaxe`);
    for (let i = 0; i < 35; i++) cmd(`give ${c.name} cobblestone 64`);
    const full = await waitFor(() => countItem(c.bot, 'cobblestone') >= 35 * 64, 5000);
    const dropped = await waitFor(() => c.reflexes.history.some((h) => h.name === 'auto-drop'), 20_000);
    await waitFor(() => !c.reflexes.busy, 10_000);
    const note = c.reflexes.history.find((h) => h.name === 'auto-drop');
    const after = countItem(c.bot, 'cobblestone');
    await sleep(4000);
    const later = countItem(c.bot, 'cobblestone');
    const free = freeSlots(c.bot);
    const at = c.bot.entity.position;
    return {
      ok: full && dropped && Boolean(note?.note?.includes('into a covered hole')) && free >= 2 && later <= after,
      detail: `${note?.note ?? note?.error ?? 'no auto-drop'} | cobblestone ${35 * 64}→${after}→${later} 4 s later | free slots ${free} | bot at ${at.x.toFixed(1)}, ${at.y.toFixed(1)}, ${at.z.toFixed(1)}`,
    };
  },

  async 'wither-pair-fight'(c) {
    // Two at full health: it takes them on, and builds up out of reach if health drops under 16.
    return witherPair(c, 4, 2, 0);
  },

  async 'wither-pair-close'(c) {
    // The same with them 2 blocks off, so they hit it while the pillar goes up: a hit taken then
    // made the reflexes think something had climbed up, and the bot ran off its pillar and died.
    return witherPair(c, 2);
  },

  async 'wither-pair-in-hole'(c) {
    // The pair 2 blocks off a bot standing in a hole one deep: a pillar three up from the hole's
    // floor left its feet two over the skeletons, inside their reach, and one like it died on top.
    return witherPair(c, 2, 2, 9, true);
  },

  async 'wither-by-spawner'(c) {
    // One wither skeleton coming along a fortress bridge (a drop on each side) at a bot in iron
    // armour beside a blaze spawner, bow in hand: one like it killed a bot there in 12 s while the
    // fight swung once. It should be killed, and the bot should live.
    const y = P + 20;
    const x = CX - 12;
    const z = CZ + 12;
    cmd(`fill ${x - 1} ${y} ${z - 7} ${x + 1} ${y} ${z + 7} nether_bricks`);
    cmd(`setblock ${x + 1} ${y + 1} ${z} spawner`);
    for (const item of ['iron_sword', 'shield', 'bow', 'arrow 32']) cmd(`give ${c.name} ${item}`);
    for (const [slot, item] of [['head', 'iron_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
      cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
    }
    await waitFor(() => countItem(c.bot, 'bow') === 1 && countItem(c.bot, 'shield') === 1, 3000);
    await tp(c, x + 0.5, y + 1, z - 0.5);
    const bow = c.bot.inventory.items().find((i) => i.name === 'bow');
    if (bow) await c.bot.equip(bow, 'hand').catch(() => {});
    const skels = () => Object.values(c.bot.entities).filter((e) => e.name === 'wither_skeleton').length;
    cmd(`summon wither_skeleton ${x + 0.5} ${y + 1} ${z + 5.5}`);
    const seen = await waitFor(() => skels() === 1, 5000);
    const killed = await waitFor(() => skels() === 0 || c.host.deaths.length > 0, 40_000);
    await waitFor(() => !c.reflexes.busy, 5000);
    const notes = c.reflexes.history.map((h) => `${h.name}: ${h.note ?? h.error}`);
    const at = c.bot.entity.position;
    cmd(`kill @e[type=wither_skeleton,x=${x},y=${y},z=${z},distance=..40]`);
    cmd(`fill ${x - 3} ${y} ${z - 8} ${x + 3} ${y + 3} ${z + 8} air`);
    return {
      ok: seen && killed && skels() === 0 && c.host.deaths.length === 0,
      detail: `${notes.join(' / ')} | health ${c.bot.health} | at ${at.toString()}`,
    };
  },

  async 'wither-trio'(c) {
    return witherTrio(c, 'none');
  },

  async 'wither-trio-blaze'(c) {
    // The same with a blaze held in place over it: it doesn't shoot, but it counted against building up.
    return witherTrio(c, 'still');
  },

  async 'wither-trio-live-blaze'(c) {
    return witherTrio(c, 'live');
  },

  async 'pillar-blaze'(c) {
    return pillarBlaze(c, 90);
  },

  async 'pillar-blaze-long'(c) {
    // The same for 4 minutes: past the 3 minutes the walls on top are held, with the blaze still there.
    return pillarBlaze(c, 240);
  },

  async 'wither-and-blaze'(c) {
    // At a fortress: a blaze 2 blocks off and a wither skeleton walking up from 7, at a bot in iron
    // armour with sword and shield at 15 health. One like it hit the blaze while the skeleton hit it,
    // from 12 health to 4 in three seconds, and died of the withering. The skeleton should go first,
    // and the bot should live. (The blaze is held in place, as that one hung beside the bot: a free
    // one flies off and the bot fights the skeleton alone.)
    const y = P + 20;
    const x = CX + 12;
    const z = CZ - 12;
    cmd(`fill ${x - 2} ${y} ${z - 9} ${x + 2} ${y} ${z + 9} nether_bricks`);
    for (const item of ['iron_sword', 'shield', 'cooked_beef 16']) cmd(`give ${c.name} ${item}`);
    for (const [slot, item] of [['head', 'iron_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
      cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
    }
    await waitFor(() => countItem(c.bot, 'shield') === 1, 3000);
    await tp(c, x + 0.5, y + 1, z + 0.5);
    cmd(`damage ${c.name} 5 minecraft:generic`);
    await waitFor(() => c.bot.health <= 15.5, 3000);
    const mobs = (name: string) => Object.values(c.bot.entities).filter((e) => e.name === name).length;
    let skelGone = 0;
    let blazeGone = 0;
    const t0 = Date.now();
    cmd(`summon blaze ${x + 2.5} ${y + 1} ${z + 0.5} {NoAI:1b}`);
    cmd(`summon wither_skeleton ${x + 0.5} ${y + 1} ${z + 7.5}`);
    const seen = await waitFor(() => mobs('blaze') === 1 && mobs('wither_skeleton') === 1, 5000);
    let low = c.bot.health;
    const done = await waitFor(() => {
      low = Math.min(low, c.bot.health);
      if (!skelGone && mobs('wither_skeleton') === 0) skelGone = Date.now() - t0;
      if (!blazeGone && mobs('blaze') === 0) blazeGone = Date.now() - t0;
      return Boolean(skelGone) || c.host.deaths.length > 0;
    }, 40_000);
    await waitFor(() => !c.reflexes.busy, 5000);
    const notes = c.reflexes.history.map((h) => `${h.name}: ${h.note ?? h.error}`);
    cmd(`kill @e[type=blaze,x=${x},y=${y},z=${z},distance=..40]`);
    cmd(`kill @e[type=wither_skeleton,x=${x},y=${y},z=${z},distance=..40]`);
    cmd(`fill ${x - 3} ${y} ${z - 10} ${x + 3} ${y + 4} ${z + 10} air`);
    await tp(c, CX + 0.5, P + 1, CZ + 0.5);
    return {
      ok: seen && done && Boolean(skelGone) && c.host.deaths.length === 0 && c.bot.health > 0,
      detail: `${notes.join(' / ')} | skeleton dead at ${(skelGone / 1000).toFixed(1)} s, blaze ${blazeGone ? `${(blazeGone / 1000).toFixed(1)} s` : 'alive'} | lowest health ${low.toFixed(1)}, now ${c.bot.health.toFixed(1)}`,
    };
  },

  async 'wither-blaze-bridge'(c) {
    // Recording 89's bot on a fortress bridge (three wide inside its low walls), on its way back for
    // arrows with none left, at 15.5 health in a golden helmet and an iron chestplate with an iron
    // sword and a shield: it fought a blaze 2 blocks off, and a wither skeleton came along the bridge,
    // a second behind it. With the skeleton 6 blocks off the bot ran, the blaze after it, shooting;
    // the skeleton caught it, and it was dead 5 s later. In the Nether (where the burning counts), a
    // live blaze 2.5 blocks off, a skeleton 8 blocks along the bridge a second later, another 14
    // blocks along 5 s after that (in recording 89 the second was 9.6 blocks off when the bot ran).
    const x = 7300;
    const y = 100;
    const z = 7600;
    const nether = (s: string) => cmd(`execute in minecraft:the_nether run ${s}`);
    nether(`forceload add ${x - 16} ${z - 26} ${x + 16} ${z + 26}`);
    // A hall of air 23 wide, 20 high and 43 long in a netherrack shell, lit, with the bridge along it
    // 10 blocks over its floor.
    nether(`fill ${x - 12} ${y - 11} ${z - 22} ${x + 12} ${y + 10} ${z + 22} netherrack`);
    nether(`fill ${x - 11} ${y - 10} ${z - 21} ${x + 11} ${y + 9} ${z + 21} air`);
    nether(`fill ${x - 11} ${y + 9} ${z - 21} ${x + 11} ${y + 9} ${z + 21} light[level=15]`);
    nether(`fill ${x - 2} ${y} ${z - 21} ${x + 2} ${y} ${z + 21} nether_bricks`);
    nether(`fill ${x - 2} ${y + 1} ${z - 21} ${x - 2} ${y + 1} ${z + 21} nether_bricks`);
    nether(`fill ${x + 2} ${y + 1} ${z - 21} ${x + 2} ${y + 1} ${z + 21} nether_bricks`);
    nether(`kill @e[type=!player,x=${x},y=${y},z=${z},distance=..40]`);
    for (const item of ['iron_sword', 'shield', 'cooked_mutton 8', 'netherrack 32']) cmd(`give ${c.name} ${item}`);
    cmd(`item replace entity ${c.name} armor.head with golden_helmet`);
    cmd(`item replace entity ${c.name} armor.chest with iron_chestplate`);
    await waitFor(() => countItem(c.bot, 'shield') === 1 && countItem(c.bot, 'netherrack') === 32, 3000);
    const moved = once(c.bot as unknown as NodeJS.EventEmitter, 'forcedMove');
    nether(`tp ${c.name} ${x + 0.5} ${y + 1} ${z + 0.5}`);
    await Promise.race([moved, sleep(5000)]);
    await waitFor(() => /nether/.test(String(c.bot.game?.dimension ?? '')), 10_000);
    await c.bot.waitForChunksToLoad();
    await sleep(1500);
    // No saturation left, and food under 18, so it can't heal its way through.
    cmd(`effect give ${c.name} hunger 10 255 true`);
    await waitFor(() => c.bot.food <= 17, 10_000);
    cmd(`effect clear ${c.name} hunger`);
    cmd(`damage ${c.name} 4.5 minecraft:generic`);
    await waitFor(() => c.bot.health <= 15.6, 3000);
    const mobs = (name: string) => Object.values(c.bot.entities).filter((e) => e.name === name).length;
    // The lowest health from the blaze's first second on, at every change (the hits come a second apart).
    let low = c.bot.health;
    const onHealth = () => {
      low = Math.min(low, c.bot.health);
    };
    c.bot.on('health', onHealth);
    const t0 = Date.now();
    nether(`summon blaze ${x + 0.5} ${y + 2.5} ${z + 2.5}`);
    const seen = await waitFor(() => mobs('blaze') === 1, 5000);
    await sleep(1000);
    nether(`summon wither_skeleton ${x + 0.5} ${y + 1} ${z + 8.5}`);
    await sleep(5000);
    nether(`summon wither_skeleton ${x + 0.5} ${y + 1} ${z + 14.5}`);
    let skelsSeen = 0;
    const done = await waitFor(() => {
      skelsSeen = Math.max(skelsSeen, mobs('wither_skeleton'));
      return (skelsSeen === 2 && mobs('wither_skeleton') === 0) || c.host.deaths.length > 0;
    }, 60_000);
    await waitFor(() => !c.reflexes.busy, 5000);
    c.bot.removeListener('health', onHealth);
    const notes = c.reflexes.history.map((h) => `${h.name}: ${h.note ?? h.error}`);
    const left = `${mobs('blaze')} blaze, ${mobs('wither_skeleton')} wither skeletons left`;
    nether(`kill @e[type=!player,x=${x},y=${y},z=${z},distance=..40]`);
    nether(`forceload remove ${x - 16} ${z - 26} ${x + 16} ${z + 26}`);
    return {
      ok: seen && c.host.deaths.length === 0 && c.bot.health > 0,
      detail: `${notes.join(' / ')} | ${done ? 'ended' : 'still going after 60 s'} at ${((Date.now() - t0) / 1000).toFixed(0)} s; ${left} | lowest health ${low.toFixed(1)}, now ${c.bot.health.toFixed(1)}`,
    };
  },

  async 'piglin-hoglin-pack'(c) {
    // Side run 18's bot, out through a fortress into a crimson forest with no gold on (the helmet set
    // aside for want of gold), at 20 health in an iron chestplate with an iron sword and a shield:
    // three piglins 5 to 7 blocks off, fought one at a time; two hoglins came 4 s in, it ran at 13.6
    // health with four on it, was hit to 7.6, could not build up (a piglin in its cell) and was dead
    // 10 s after the fight began. Here: an open crimson floor in the Nether, the piglins (two golden
    // swords, a crossbow) 5 to 7 blocks off, the hoglins summoned 12 blocks off 3 s later.
    const x = 7360;
    const y = 100;
    const z = 7600;
    const nether = (s: string) => cmd(`execute in minecraft:the_nether run ${s}`);
    nether(`forceload add ${x - 16} ${z - 26} ${x + 16} ${z + 26}`);
    // A hall of air 23 wide, 11 high and 43 long in a netherrack shell, lit, floored with nylium.
    nether(`fill ${x - 12} ${y - 2} ${z - 22} ${x + 12} ${y + 11} ${z + 22} netherrack`);
    nether(`fill ${x - 11} ${y} ${z - 21} ${x + 11} ${y + 10} ${z + 21} air`);
    nether(`fill ${x - 11} ${y + 10} ${z - 21} ${x + 11} ${y + 10} ${z + 21} light[level=15]`);
    nether(`fill ${x - 11} ${y - 1} ${z - 21} ${x + 11} ${y - 1} ${z + 21} crimson_nylium`);
    nether(`kill @e[type=!player,x=${x},y=${y},z=${z},distance=..40]`);
    for (const item of ['iron_sword', 'shield', 'cooked_chicken 8', 'nether_bricks 21', 'nether_wart_block 20']) cmd(`give ${c.name} ${item}`);
    cmd(`item replace entity ${c.name} armor.chest with iron_chestplate`);
    await waitFor(() => countItem(c.bot, 'shield') === 1 && countItem(c.bot, 'nether_wart_block') === 20, 3000);
    const moved = once(c.bot as unknown as NodeJS.EventEmitter, 'forcedMove');
    nether(`tp ${c.name} ${x + 0.5} ${y} ${z + 0.5} 0 0`);
    await Promise.race([moved, sleep(5000)]);
    await waitFor(() => /nether/.test(String(c.bot.game?.dimension ?? '')), 10_000);
    await c.bot.waitForChunksToLoad();
    await sleep(2000);
    // Only those in the hall: a test bot killed the last of the three summoned 37 s in, and a piglin
    // was still counted for the rest of the 90 s; any from outside the hall are left out now.
    const inHall = (e: { position: Vec3 }) => Math.abs(e.position.x - (x + 0.5)) <= 12 && Math.abs(e.position.z - (z + 0.5)) <= 22 && e.position.y >= y - 1 && e.position.y <= y + 11;
    const mobs = (name: string) => Object.values(c.bot.entities).filter((e) => e.name === name && !(e as { dying?: number }).dying && inHall(e)).length;
    let low = c.bot.health;
    const onHealth = () => {
      low = Math.min(low, c.bot.health);
    };
    c.bot.on('health', onHealth);
    // Its own death watch: the reflexes record a death only after the respawn.
    let diedAt = 0;
    const onDeath = () => {
      diedAt ||= Date.now();
    };
    c.bot.on('death', onDeath);
    const t0 = Date.now();
    const kit = ['golden_sword', 'golden_sword', 'crossbow'];
    for (const [i, [dx, dz]] of ([[0, 5], [2, 6], [-2, 6.4]] as const).entries()) {
      nether(`summon piglin ${x + 0.5 + dx} ${y} ${z + 0.5 + dz} {IsImmuneToZombification:1b,PersistenceRequired:1b,equipment:{mainhand:{id:"minecraft:${kit[i]}",count:1}},drop_chances:{mainhand:0.0f}}`);
    }
    const seen = await waitFor(() => mobs('piglin') === 3, 5000);
    await sleep(3000);
    for (const dx of [-1, 1]) nether(`summon hoglin ${x + 0.5 + dx} ${y} ${z + 12.5} {IsImmuneToZombification:1b,PersistenceRequired:1b}`);
    let most = 0;
    // With DEBUG=1, every half second: the bot and the mobs, and the threats as the reflexes see them
    // (seen or not, and how long since each last shot at the bot). A test bot up its pillar was shot
    // from 20 to 1.7 over a minute by the crossbow piglin, and the shield never went up.
    const peek = c.reflexes as unknown as { threatsNow(): Array<{ name: string; dist: number; visible: boolean; entity: { id: number } }>; shooters: Map<number, number> };
    const tracer = setInterval(() => {
      traceLine(c);
      if (!process.env.DEBUG) return;
      const now = Date.now();
      const seen = peek.threatsNow().map((t) => {
        const shot = peek.shooters.get(t.entity.id);
        return `${t.name}@${t.dist.toFixed(1)}${t.visible ? '' : ' unseen'}${shot ? ` shot ${((now - shot) / 1000).toFixed(1)} s ago` : ''}`;
      });
      log.debug(`trace: threats ${seen.join(', ') || '-'}`);
    }, 500);
    const done = await waitFor(() => {
      most = Math.max(most, mobs('hoglin'));
      return (most === 2 && mobs('hoglin') + mobs('piglin') === 0) || Boolean(diedAt);
    }, 90_000);
    clearInterval(tracer);
    await waitFor(() => !c.reflexes.busy || Boolean(diedAt), 5000);
    c.bot.removeListener('health', onHealth);
    c.bot.removeListener('death', onDeath);
    const notes = c.reflexes.history.map((h) => `${h.name}: ${h.note ?? h.error}`);
    const left = `${mobs('piglin')} piglins, ${mobs('hoglin')} hoglins left`;
    nether(`kill @e[type=!player,x=${x},y=${y},z=${z},distance=..40]`);
    nether(`forceload remove ${x - 16} ${z - 26} ${x + 16} ${z + 26}`);
    const alive = !diedAt && c.host.deaths.length === 0 && c.bot.health > 0;
    return {
      ok: seen && alive,
      detail: `${notes.join(' / ')} | ${diedAt ? `died at ${((diedAt - t0) / 1000).toFixed(0)} s` : done ? `ended at ${((Date.now() - t0) / 1000).toFixed(0)} s` : 'still going after 90 s'}; ${left} | lowest health ${low.toFixed(1)}, now ${c.bot.health.toFixed(1)}`,
    };
  },

  async 'blaze-out-of-reach'(c) {
    // A blaze hovering 6 up and 8 off a nether-brick floor, shooting at a bot with a sword, a bow and
    // arrows while its action runs. With the sword alone one bot was hit down in each of nine fights
    // with a blaze it could not get at and killed none; the fight should shoot it.
    const y = P + 20;
    const x = CX - 12;
    const z = CZ + 12;
    cmd(`fill ${x - 6} ${y} ${z - 6} ${x + 6} ${y} ${z + 6} nether_bricks`);
    for (const item of ['iron_sword', 'shield', 'bow', 'arrow 32', 'cooked_beef 16']) cmd(`give ${c.name} ${item}`);
    for (const [slot, item] of [['head', 'iron_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
      cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
    }
    await waitFor(() => countItem(c.bot, 'arrow') === 32, 3000);
    await tp(c, x + 0.5, y + 1, z + 0.5);
    const action = await c.host.startAction();
    const t0 = Date.now();
    cmd(`summon blaze ${x + 0.5} ${y + 7} ${z + 8.5}`);
    const mobs = () => Object.values(c.bot.entities).filter((e) => e.name === 'blaze').length;
    const seen = await waitFor(() => mobs() === 1, 5000);
    let gone = 0;
    let low = c.bot.health;
    await waitFor(() => {
      low = Math.min(low, c.bot.health);
      if (!gone && mobs() === 0) gone = Date.now() - t0;
      return Boolean(gone) || c.host.deaths.length > 0;
    }, 45_000);
    action.stop();
    await waitFor(() => !c.reflexes.busy, 5000);
    const notes = c.reflexes.history.map((h) => `${h.name}: ${h.note ?? h.error}`);
    const arrowsLeft = countItem(c.bot, 'arrow');
    cmd(`kill @e[type=blaze,x=${x},y=${y},z=${z},distance=..40]`);
    cmd(`fill ${x - 7} ${y} ${z - 7} ${x + 7} ${y + 8} ${z + 7} air`);
    await tp(c, CX + 0.5, P + 1, CZ + 0.5);
    return {
      ok: seen && Boolean(gone) && arrowsLeft < 32 && c.host.deaths.length === 0 && c.bot.health > 0,
      detail: `${notes.join(' / ')} | blaze ${gone ? `dead at ${(gone / 1000).toFixed(1)} s` : 'alive'}, ${32 - arrowsLeft} arrows used | lowest health ${low.toFixed(1)}, now ${c.bot.health.toFixed(1)}`,
    };
  },

  async 'blaze-behind-wall'(c) {
    // A blaze that has just shot the bot, hanging over the drop behind a nether-brick wall: out of
    // sword reach, out of sight, and no floor under it to step to; four steps along the wall, past its
    // end, it is in plain sight. Side run 11's bot, with a bow and 32 arrows, stood twice 8 s by a
    // blaze 4 to 5.5 blocks off behind a fortress's walls, no shot and no step, until the fight gave
    // up. A player steps along to where the wall ends and shoots.
    const y = P + 20;
    const x = CX - 40;
    const z = CZ + 40;
    cmd(`fill ${x - 10} ${y} ${z - 10} ${x + 10} ${y} ${z + 2} nether_bricks`);
    cmd(`fill ${x - 10} ${y} ${z + 3} ${x + 1} ${y + 7} ${z + 3} nether_bricks`);
    for (const item of ['iron_sword', 'shield', 'bow', 'arrow 32', 'cooked_beef 16']) cmd(`give ${c.name} ${item}`);
    for (const [slot, item] of [['head', 'iron_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
      cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
    }
    await waitFor(() => countItem(c.bot, 'arrow') === 32, 3000);
    await tp(c, x + 0.5, y + 1, z + 0.5);
    await sleep(500);
    cmd(`summon blaze ${x - 0.5} ${y + 2.5} ${z + 7} {NoAI:1b,Tags:["bw"]}`);
    const blaze = () => Object.values(c.bot.entities).find((e) => e.name === 'blaze' && !(e as { dying?: number }).dying);
    const seen = await waitFor(() => Boolean(blaze()), 5000);
    const start = c.bot.entity.position.clone();
    const sight = (() => {
      const b = blaze();
      if (!b) return 'no blaze';
      const eye = c.bot.entity.position.offset(0, 1.62, 0);
      const to = b.position.offset(0, 1.44, 0);
      const hit = (c.bot.world as unknown as { raycast: (f: Vec3, d: Vec3, r: number) => unknown }).raycast(eye, to.minus(eye).normalize(), eye.distanceTo(to));
      return hit ? 'out of sight' : 'IN SIGHT (set-up failed)';
    })();
    const t0 = Date.now();
    cmd(`damage ${c.name} 1 minecraft:mob_projectile by @e[type=blaze,tag=bw,limit=1]`);
    let gone = 0;
    let low = c.bot.health;
    let moved = 0;
    await waitFor(() => {
      low = Math.min(low, c.bot.health);
      moved = Math.max(moved, c.bot.entity.position.distanceTo(start));
      if (!gone && !blaze()) gone = Date.now() - t0;
      return Boolean(gone) || c.host.deaths.length > 0;
    }, 25_000);
    await waitFor(() => !c.reflexes.busy, 5000);
    const notes = c.reflexes.history.map((h) => `${h.name}: ${h.note ?? h.error}`);
    const arrowsLeft = countItem(c.bot, 'arrow');
    cmd(`kill @e[type=blaze,x=${x},y=${y},z=${z},distance=..40]`);
    cmd(`fill ${x - 10} ${y} ${z - 10} ${x + 10} ${y + 8} ${z + 12} air`);
    await tp(c, CX + 0.5, P + 1, CZ + 0.5);
    return {
      ok: seen && sight === 'out of sight' && Boolean(gone) && c.host.deaths.length === 0 && c.bot.health > 0,
      detail: `${notes.join(' / ')} | at the start the blaze was ${sight}; it was ${gone ? `dead at ${(gone / 1000).toFixed(1)} s` : 'alive after 25 s'}, ${32 - arrowsLeft} arrows used, the bot went up to ${moved.toFixed(1)} blocks from its start | lowest health ${low.toFixed(1)}, now ${c.bot.health.toFixed(1)}`,
    };
  },

  async 'rod-outside-walls'(c) {
    // Walled in from three blazes (no AI: they hang there and never come or go), with no bow, so no
    // window fight; then a blaze rod lies 3 blocks off on the floor. A player dashes out for it and
    // back in. Rods of blazes shot from the walls fell 2 to 9 blocks off, and with the crowd about
    // the walls never came down: a test bot had none after 10 kills and 10 turns.
    return rodOutsideWalls(c, 3);
  },

  async 'rod-far-outside-walls'(c) {
    // As rod-outside-walls, the rod 6 blocks off. Recording 88's bot went out of its walls twice at
    // 07:07 for a rod 4 blocks off and gave up both walks out, 3 moves long, after 2 s: the time a
    // reflex walk had with gotoGoal's 3 s kept back. On this open floor the walk takes under 2 s.
    return rodOutsideWalls(c, 6);
  },
  async 'leave-walls-by-code'(c) {
    // Walled in from three blazes (no AI), two of which then go; the agent's code digs through the
    // wall away from the third and walks off (back to the portal for food, say). The walls are the
    // code's to open: mend-box stopped it at the first block, so recording 51's bot, out of food in
    // its walls by a blaze spawner, was sent back for food and stopped there every 30 s.
    const y = P + 38;
    const x = CX + 14;
    const z = CZ - 14;
    cmd(`fill ${x - 8} ${y} ${z - 8} ${x + 8} ${y} ${z + 8} nether_bricks`);
    for (const item of ['iron_sword', 'shield', 'cooked_beef 16', 'netherrack 32', 'diamond_pickaxe']) cmd(`give ${c.name} ${item}`);
    for (const [slot, item] of [['head', 'iron_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
      cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
    }
    await waitFor(() => countItem(c.bot, 'netherrack') === 32, 3000);
    await tp(c, x + 0.5, y + 1, z + 0.5);
    await sleep(500);
    for (const [dx, dz, tag] of [[-5.5, 8.5, 'go'], [6.5, 7.5, 'go'], [0.5, -9.5, 'stay']] as const) cmd(`summon blaze ${x + dx} ${y + 4} ${z + dz} {NoAI:1b,Tags:["${tag}"]}`);
    const walled = await waitFor(() => c.reflexes.sheltered?.type === 'box', 12_000);
    await sleep(2000);
    cmd(`kill @e[type=blaze,tag=go]`);
    await waitFor(() => !c.reflexes.busy, 8000);
    const ctx = (signal: AbortSignal, ms: number): SkillContext => ({ bot: c.bot, mcData: c.mcData, signal, deadline: Date.now() + ms, log: (m) => log.info(`  ${m}`) });
    const action = await c.host.startAction();
    let walk = '';
    const ac = new AbortController();
    void action.interrupted.then(() => ac.abort());
    try {
      await gotoGoal(ctx(ac.signal, 30_000), new goals.GoalBlock(x, y + 1, z + 6), 20_000);
      walk = 'walked out';
    } catch (e) {
      walk = (e as Error).message;
    } finally {
      action.stop();
    }
    const reason = c.host.interrupts.at(-1) ?? '';
    const p = c.bot.entity.position.clone();
    const out = p.distanceTo(new Vec3(x + 0.5, y + 1, z + 0.5)) >= 4;
    const notes = c.reflexes.history.map((h) => `${h.name}: ${h.note ?? h.error}`);
    cmd(`kill @e[type=blaze,x=${x},y=${y},z=${z},distance=..40]`);
    cmd(`fill ${x - 9} ${y} ${z - 9} ${x + 9} ${y + 8} ${z + 9} air`);
    await tp(c, CX + 0.5, P + 1, CZ + 0.5);
    return {
      ok: walled && out && !/lets fire in/.test(reason) && c.bot.health > 0,
      detail: `${notes.join(' / ')} | walled ${walled}, walk "${walk.slice(0, 60)}", interrupt "${reason}", out ${out} at ${p.floored()} | health ${c.bot.health.toFixed(1)}`,
    };
  },

  async 'slip-away'(c) {
    return slipCase(c, false);
  },

  async 'slip-away-hole'(c) {
    return slipCase(c, true);
  },

  async 'slip-away-low'(c) {
    // As slip-away, at 9 health: the dig into the rock is cover too, not a reason to flee out of it.
    return slipCase(c, false, 'slipAway', 11);
  },

  async 'slip-away-travel-low'(c) {
    return lowCrowdTravel(c);
  },

  async 'crowd-round'(c) {
    return crowdRound(c);
  },

  async 'slip-away-explore'(c) {
    // As slip-away-hole, but the code that runs is explore('random', 32), the rethink's "move on".
    return slipCase(c, true, 'explore');
  },

  async 'covered-hole'(c) {
    return coveredHole(c);
  },

  async 'blaze-pair-close'(c) {
    // Two blazes at a bot at 13 health in iron with a sword, shield, bow and arrows, one of them 2
    // blocks off: the hide leaves walling in to the fight then, and the fight called it a crowd and
    // ran (with the bow and then the pickaxe in hand for its last swings), onto a fungus canopy, where
    // a fireball knocked it 19 blocks down. It should stand and kill the close one, sword in hand.
    const y = P + 30;
    const x = CX + 12;
    const z = CZ + 12;
    cmd(`fill ${x - 6} ${y} ${z - 6} ${x + 6} ${y} ${z + 6} nether_bricks`);
    for (const item of ['iron_sword', 'shield', 'bow', 'arrow 32', 'cooked_beef 16', 'netherrack 32']) cmd(`give ${c.name} ${item}`);
    for (const [slot, item] of [['head', 'iron_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
      cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
    }
    await waitFor(() => countItem(c.bot, 'arrow') === 32, 3000);
    await tp(c, x + 0.5, y + 1, z + 0.5);
    cmd(`damage ${c.name} 7 minecraft:generic`);
    await waitFor(() => c.bot.health <= 13.5, 3000);
    const mobs = () => Object.values(c.bot.entities).filter((e) => e.name === 'blaze').length;
    const t0 = Date.now();
    cmd(`summon blaze ${x + 2.5} ${y + 1.5} ${z + 0.5}`);
    cmd(`summon blaze ${x - 3.5} ${y + 2} ${z + 2.5}`);
    const seen = await waitFor(() => mobs() === 2, 5000);
    let first = 0;
    let fledFirst = false;
    let low = c.bot.health;
    await waitFor(() => {
      low = Math.min(low, c.bot.health);
      if (!first && mobs() < 2) first = Date.now() - t0;
      if (!first && c.reflexes.history.some((h) => h.name === 'flee')) fledFirst = true;
      return Boolean(first) || c.host.deaths.length > 0;
    }, 40_000);
    await waitFor(() => !c.reflexes.busy, 8000);
    const notes = c.reflexes.history.map((h) => `${h.name}: ${h.note ?? h.error}`);
    cmd(`kill @e[type=blaze,x=${x},y=${y},z=${z},distance=..40]`);
    cmd(`fill ${x - 7} ${y} ${z - 7} ${x + 7} ${y + 6} ${z + 7} air`);
    await tp(c, CX + 0.5, P + 1, CZ + 0.5);
    return {
      ok: seen && Boolean(first) && !fledFirst && c.host.deaths.length === 0 && c.bot.health > 0,
      detail: `${notes.join(' / ')} | first blaze ${first ? `dead at ${(first / 1000).toFixed(1)} s` : 'alive'}${fledFirst ? ', ran before that' : ''} | lowest health ${low.toFixed(1)}, now ${c.bot.health.toFixed(1)}`,
    };
  },

  async 'piglin-chase'(c) {
    // Three angry zombified piglins at a bot at 8 health in iron, with a sword, a shield and blocks, on
    // open ground (a fortress run on b1f098f: it ran 25 blocks from one at 12 health and alight, the
    // fire went out and it turned to fight it at 8, ran again at 7.6 with two more on it, and was dead
    // 8 s later in the open). It should live: under cover from them, not in a fight with three.
    const x = CX + 60;
    const z = CZ - 60;
    cmd(`fill ${x - 20} ${P} ${z - 20} ${x + 20} ${P} ${z + 20} stone`);
    cmd(`fill ${x - 20} ${P + 1} ${z - 20} ${x + 20} ${P + 6} ${z + 20} air`);
    for (const item of ['iron_sword', 'shield', 'cooked_beef 16', 'netherrack 64', 'diamond_pickaxe']) cmd(`give ${c.name} ${item}`);
    for (const [slot, item] of [['head', 'golden_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
      cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
    }
    await waitFor(() => countItem(c.bot, 'shield') === 1 && countItem(c.bot, 'netherrack') >= 64, 3000);
    await tp(c, x + 0.5, P + 1, z + 0.5);
    await sleep(500);
    cmd(`damage ${c.name} 12 minecraft:generic`);
    await waitFor(() => c.bot.health <= 8.5, 3000);
    const mobs = () => Object.values(c.bot.entities).filter((e) => e.name === 'zombified_piglin');
    const t0 = Date.now();
    for (const [dx, dz] of [[10, 0], [10, 3], [11, -3]]) cmd(`summon zombified_piglin ${x + 0.5 + dx} ${P + 1} ${z + 0.5 + dz}`);
    const seen = await waitFor(() => mobs().length === 3, 5000);
    // Turned on the bot, as by a stray arrow: one is hurt by it and the rest join in.
    cmd(`damage @e[type=zombified_piglin,x=${x},y=${P},z=${z},distance=..30,limit=1,sort=nearest] 1 minecraft:player_attack by ${c.name}`);
    let low = c.bot.health;
    await waitFor(() => {
      low = Math.min(low, c.bot.health);
      return c.host.deaths.length > 0;
    }, 40_000);
    await waitFor(() => !c.reflexes.busy, 5000);
    const notes = c.reflexes.history.map((h) => `${h.name}: ${h.note ?? h.error}`);
    const dead = c.host.deaths.length > 0;
    cmd(`kill @e[type=zombified_piglin,x=${x},y=${P},z=${z},distance=..60]`);
    await tp(c, CX + 0.5, P + 1, CZ + 0.5);
    cmd(`fill ${x - 20} ${P - 3} ${z - 20} ${x + 20} ${P + 6} ${z + 20} air`);
    return {
      ok: seen && !dead,
      detail: `${notes.join(' / ')} | ${dead ? 'died' : 'alive'} after ${((Date.now() - t0) / 1000).toFixed(1)} s | lowest health ${low.toFixed(1)}, now ${c.bot.health.toFixed(1)}`,
    };
  },

  async 'piglin-pair'(c) {
    // Two piglins (no gold worn, so they go for the bot) at a bot in iron armour with sword and
    // shield at full health. One like it swung at least nine times at a pair, killed neither, and
    // went from 16 health to 7 in five seconds. Both should die, and the bot live.
    const x = CX - 14;
    const z = CZ - 14;
    cmd(`fill ${x - 8} ${P} ${z - 8} ${x + 8} ${P} ${z + 8} stone`);
    for (const item of ['iron_sword', 'shield', 'cooked_beef 16']) cmd(`give ${c.name} ${item}`);
    for (const [slot, item] of [['head', 'iron_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
      cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
    }
    await waitFor(() => countItem(c.bot, 'shield') === 1, 3000);
    await tp(c, x + 0.5, P + 1, z + 0.5);
    const mobs = () => Object.values(c.bot.entities).filter((e) => e.name === 'piglin');
    let hurt = 0;
    const onHurt = (e: { name?: string }) => {
      if (e.name === 'piglin') hurt++;
    };
    c.bot.on('entityHurt', onHurt as never);
    const t0 = Date.now();
    for (const dx of [4, -4]) cmd(`summon piglin ${x + 0.5 + dx} ${P + 1} ${z + 0.5} {IsImmuneToZombification:1b}`);
    const seen = await waitFor(() => mobs().length === 2, 5000);
    let low = c.bot.health;
    const done = await waitFor(() => {
      low = Math.min(low, c.bot.health);
      return mobs().length === 0 || c.host.deaths.length > 0;
    }, 40_000);
    c.bot.removeListener('entityHurt', onHurt as never);
    await waitFor(() => !c.reflexes.busy, 5000);
    const notes = c.reflexes.history.map((h) => `${h.name}: ${h.note ?? h.error}`);
    const left = mobs().length;
    cmd(`kill @e[type=piglin,x=${x},y=${P},z=${z},distance=..40]`);
    await tp(c, CX + 0.5, P + 1, CZ + 0.5);
    cmd(`fill ${x - 8} ${P} ${z - 8} ${x + 8} ${P} ${z + 8} air`);
    return {
      ok: seen && done && left === 0 && c.host.deaths.length === 0 && c.bot.health > 0,
      detail: `${notes.join(' / ')} | ${2 - left} of 2 killed in ${((Date.now() - t0) / 1000).toFixed(1)} s, ${hurt} piglin hurts seen | lowest health ${low.toFixed(1)}, now ${c.bot.health.toFixed(1)}`,
    };
  },

  async 'magma-tip'(c) {
    // On a magma block at the end of a spit of stone, the goal 20 blocks on across open air, nothing
    // to bridge with: every search for a way ends where it began, on the magma. Recording 71's bot
    // stood so at the tip of a spit in the Nether's lava sea, walk after walk, and was burned off it
    // by the hot-floor reflex three turns running (health 17 to 5). Three walks in a row, as a skill
    // tries again: crouched while the way is searched, it should lose no health there and the
    // reflex should not need to move it.
    const y = P + 20;
    const x = CX - 30;
    const z = CZ;
    cmd(`fill ${x - 40} ${y} ${z - 20} ${x - 1} ${y} ${z + 20} stone`);
    cmd(`setblock ${x} ${y} ${z} magma_block`);
    cmd(`effect give ${c.name} hunger 10 255 true`);
    await waitFor(() => c.bot.food <= 17, 10_000);
    cmd(`effect clear ${c.name} hunger`);
    await tp(c, x + 0.5, y + 1, z + 0.5);
    await waitFor(() => c.bot.entity.onGround, 3000);
    await sleep(500);
    const h0 = c.bot.health;
    let low = h0;
    const onHealth = () => {
      low = Math.min(low, c.bot.health);
    };
    c.bot.on('health', onHealth);
    let crouchedSeen = false;
    const peek = setInterval(() => (crouchedSeen ||= c.bot.getControlState('sneak')), 100);
    const action = await c.host.startAction();
    const ac = new AbortController();
    void action.interrupted.then(() => ac.abort());
    const notes: string[] = [];
    const t0 = Date.now();
    try {
      const ctx: SkillContext = { bot: c.bot, mcData: c.mcData, signal: ac.signal, deadline: Date.now() + 40_000, log: (m) => log.info(`  ${m}`) };
      for (let i = 0; i < 3 && !ac.signal.aborted; i++) {
        await gotoGoal(ctx, new goals.GoalNear(x + 20, y + 1, z, 1), 10_000).then(
          () => void notes.push('reached'),
          (e: Error) => void notes.push(e.message.slice(0, 90)),
        );
      }
    } finally {
      action.stop();
      clearInterval(peek);
      c.bot.removeListener('health', onHealth);
    }
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    const reason = c.host.interrupts.at(-1) ?? '';
    const onMagma = c.bot.blockAt(c.bot.entity.position.offset(0, -0.2, 0).floored())?.name === 'magma_block';
    const hist = c.reflexes.history.map((h) => `${h.name}: ${(h.note ?? h.error ?? '').slice(0, 80)}`);
    const alive = c.host.deaths.length === 0 && c.bot.health > 0;
    await tp(c, CX + 0.5, P + 1, CZ + 0.5);
    cmd(`fill ${x - 40} ${y} ${z - 20} ${x} ${y} ${z + 20} air`);
    return {
      ok: alive && !reason && low >= h0 - 1 && !c.reflexes.history.some((h) => h.name === 'hot-floor'),
      detail: `${hist.join(' / ') || 'no reflex'} | walks: ${notes.join(' ; ')} in ${secs} s | crouched ${crouchedSeen}, on magma at the end ${onMagma} | health ${h0.toFixed(1)}, lowest ${low.toFixed(1)}, now ${c.bot.health.toFixed(1)} | interrupt "${reason}"`,
    };
  },

  async 'piglin-low'(c) {
    // At 6 health with a stone sword and no gold on (no healing: food 17), a piglin with a golden
    // sword 7 blocks off. Piglins go for a player with no gold on from the moment they see one.
    // Recording 71's bot, at 5 health by its Nether portal with its golden helmet lost, took no notice
    // of one (a neutral mob to the reflexes until it hits) and was killed by its first blow. A reflex
    // should take it on (fight, run or hide) before it lands a hit, and the bot live.
    const x = CX - 14;
    const z = CZ + 14;
    cmd(`fill ${x - 10} ${P} ${z - 10} ${x + 10} ${P} ${z + 10} stone`);
    cmd(`give ${c.name} stone_sword`);
    cmd(`give ${c.name} cobblestone 32`);
    cmd(`effect give ${c.name} hunger 10 255 true`);
    await waitFor(() => c.bot.food <= 17, 10_000);
    cmd(`effect clear ${c.name} hunger`);
    await tp(c, x + 0.5, P + 1, z + 0.5);
    cmd(`damage ${c.name} 14 minecraft:generic`);
    await waitFor(() => c.bot.health <= 6.5 && countItem(c.bot, 'stone_sword') === 1, 3000);
    const piglin = () => Object.values(c.bot.entities).find((e) => e.name === 'piglin' && !(e as { dying?: number }).dying);
    let firstHurt = 0;
    const h0 = c.bot.health;
    let last = c.bot.health;
    const onHealth = () => {
      if (c.bot.health < last - 0.5 && !firstHurt) firstHurt = Date.now();
      last = c.bot.health;
    };
    c.bot.on('health', onHealth);
    const t0 = Date.now();
    cmd(`summon piglin ${x + 7.5} ${P + 1} ${z + 0.5} {IsImmuneToZombification:1b,equipment:{mainhand:{id:"minecraft:golden_sword",count:1}}}`);
    const seen = await waitFor(() => Boolean(piglin()), 5000);
    const FIRST = /^(fight|flee|hide|dig-in|wall-in)/;
    let tookAt = 0;
    const took = await waitFor(() => {
      if (!tookAt && (c.reflexes.history.some((h) => FIRST.test(h.name)) || FIRST.test(c.reflexes.busyWith ?? ''))) tookAt = Date.now();
      return Boolean(tookAt) || c.host.deaths.length > 0;
    }, 15_000);
    await waitFor(() => !piglin() || c.host.deaths.length > 0, 30_000);
    await waitFor(() => !c.reflexes.busy || c.host.deaths.length > 0, 8000);
    c.bot.removeListener('health', onHealth);
    const notes = c.reflexes.history.map((h) => `${h.name}: ${h.note ?? h.error}`);
    const alive = c.host.deaths.length === 0 && c.bot.health > 0;
    const before = Boolean(tookAt) && (!firstHurt || tookAt <= firstHurt);
    const left = Boolean(piglin());
    cmd(`kill @e[type=piglin,x=${x},y=${P},z=${z},distance=..48]`);
    await tp(c, CX + 0.5, P + 1, CZ + 0.5);
    cmd(`fill ${x - 10} ${P} ${z - 10} ${x + 10} ${P} ${z + 10} air`);
    return {
      ok: seen && took && before && alive,
      detail: `${notes.join(' / ') || 'no reflex'} | reflex at ${tookAt ? `${((tookAt - t0) / 1000).toFixed(1)} s` : 'never'}, first hurt ${firstHurt ? `${((firstHurt - t0) / 1000).toFixed(1)} s` : 'never'} | health ${h0.toFixed(1)}→${alive ? c.bot.health.toFixed(1) : 'dead'} | piglin ${left ? 'still there' : 'gone'}`,
    };
  },

  async 'pillar-raise'(c) {
    // On its 3-block hide pillar at 12 health, bare-handed, with a wither skeleton penned on a step
    // a block up beside it: its head comes over the pillar's top, and it hits the bot there. The bot
    // should not come down into it but put a block more under itself, out of its reach.
    const x = CX + 14;
    const z = CZ + 14;
    cmd(`fill ${x} ${P + 1} ${z} ${x} ${P + 3} ${z} netherrack`);
    cmd(`setblock ${x + 1} ${P + 1} ${z} stone`);
    cmd(`fill ${x + 2} ${P + 1} ${z - 1} ${x + 2} ${P + 4} ${z + 1} glass`);
    cmd(`fill ${x + 1} ${P + 1} ${z - 1} ${x + 1} ${P + 4} ${z - 1} glass`);
    cmd(`fill ${x + 1} ${P + 1} ${z + 1} ${x + 1} ${P + 4} ${z + 1} glass`);
    cmd(`damage ${c.name} 8 minecraft:generic`);
    cmd(`give ${c.name} netherrack 16`);
    for (const [slot, item] of [['head', 'iron_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
      cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
    }
    await waitFor(() => countItem(c.bot, 'netherrack') === 16 && c.bot.health <= 12.5, 3000);
    await tp(c, x + 0.5, P + 4, z + 0.5);
    (c.reflexes as unknown as { shelter?: unknown }).shelter = {
      type: 'pillar',
      origin: new Vec3(x, P + 1, z),
      cover: new Vec3(x, P + 3, z),
      kind: 'emergency',
      since: Date.now(),
    };
    const skels = () => Object.values(c.bot.entities).filter((e) => e.name === 'wither_skeleton');
    cmd(`summon wither_skeleton ${x + 1.5} ${P + 2} ${z + 0.5}`);
    const seen = await waitFor(() => skels().length === 1, 5000);
    const raised = await waitFor(() => c.reflexes.history.some((h) => h.name === 'raise-pillar') || c.host.deaths.length > 0, 25_000);
    await waitFor(() => !c.reflexes.busy, 6000);
    const h = c.reflexes.history.find((q) => q.name === 'raise-pillar');
    const top = c.bot.blockAt(new Vec3(x, P + 4, z))?.name;
    const at = c.bot.entity.position.clone();
    const alive = c.bot.health > 0 && c.host.deaths.length === 0;
    const notes = c.reflexes.history.map((q) => `${q.name}: ${q.note ?? q.error}`);
    cmd(`kill @e[type=wither_skeleton,x=${x},y=${P},z=${z},distance=..20]`);
    await tp(c, CX + 0.5, P + 1, CZ + 0.5);
    cmd(`fill ${x - 1} ${P + 1} ${z - 2} ${x + 3} ${P + 8} ${z + 2} air`);
    return {
      ok: seen && raised && alive && Boolean(h?.note && /block higher/.test(h.note)) && top === 'netherrack' && at.y >= P + 4.9,
      detail: `${notes.join(' / ')} | top ${top} | health ${c.bot.health} | at ${at.floored()}`,
    };
  },

  async 'hide-from-skeleton'(c) {
    // Health 4, a shovel, and a skeleton shooting from 12 blocks: time enough to dig a covered
    // hole (arrows can't reach it) before the skeleton walks over and drops in.
    cmd(`give ${c.name} stone_shovel`);
    // Empty stomach, so it can't heal its way out of the scenario.
    cmd(`effect give ${c.name} hunger 8 255 true`);
    await waitFor(() => c.bot.food === 0, 10_000);
    cmd(`damage ${c.name} 16 minecraft:generic`);
    await waitFor(() => c.bot.health <= 4 && countItem(c.bot, 'stone_shovel') === 1, 3000);
    cmd(`effect give ${c.name} resistance 60 3 true`); // keep the test about the decision, not luck
    cmd(`summon skeleton ${CX + 12} ${P + 1} ${CZ}`);
    const hid = await waitFor(() => c.reflexes.sheltered?.type === 'hole' && !c.reflexes.busy, 25_000);
    const feetY = c.bot.entity.position.y;
    await trace(c, 5000);
    cmd(`kill @e[type=skeleton,x=${CX},y=${P},z=${CZ},distance=..40]`);
    cmd(`effect give ${c.name} instant_health 1 2 true`); // heal up so the reflexes climb out
    const out = await waitFor(() => !c.reflexes.sheltered && !c.reflexes.busy, 90_000);
    const notes = c.reflexes.history.filter((h) => ['hide', 'dig-out'].includes(h.name)).map((h) => `${h.name}: ${h.note ?? h.error}`);
    return {
      ok: hid && feetY < P - 1 && c.host.deaths.length === 0 && out && c.bot.entity.position.y >= P + 0.9,
      detail: `${notes.join(' / ')} | sheltered feet y=${feetY.toFixed(1)} | health ${c.bot.health} | out y=${c.bot.entity.position.y.toFixed(1)}`,
    };
  },

  async 'hole-waits-out-archer'(c) {
    // Recording 35: health 2, no food, in a covered hole in the day: out after 90 s with a skeleton
    // about, and running from it again at once. At 6 health or less it waits for the archer to go,
    // then comes out (in the day, health or not: there is no healing without food).
    cmd('time set day');
    cmd(`give ${c.name} stone_shovel`);
    cmd(`effect give ${c.name} hunger 8 255 true`);
    await waitFor(() => c.bot.food === 0, 10_000);
    cmd(`damage ${c.name} 16 minecraft:generic`);
    await waitFor(() => c.bot.health <= 4 && countItem(c.bot, 'stone_shovel') === 1, 3000);
    cmd(`effect give ${c.name} resistance 200 3 true`); // keep the test about the decision, not luck
    const sel = `@e[type=skeleton,x=${CX},y=${P},z=${CZ},distance=..30,limit=1]`;
    cmd(`summon skeleton ${CX + 12} ${P + 1} ${CZ}`);
    cmd(`item replace entity ${sel} armor.head with leather_helmet`); // no burning in the sun
    const hid = await waitFor(() => c.reflexes.sheltered?.type === 'hole' && !c.reflexes.busy, 25_000);
    // Held where it stands, 16 blocks or less off, for the length of the wait.
    cmd(`data merge entity ${sel} {NoAI:1b}`);
    const skel = () => Object.values(c.bot.entities).find((e) => e.name === 'skeleton');
    const offAt = skel()?.position.distanceTo(c.bot.entity.position);
    const stayed = hid && !(await waitFor(() => !c.reflexes.sheltered || c.host.deaths.length > 0, 100_000));
    cmd(`kill @e[type=skeleton,x=${CX},y=${P},z=${CZ},distance=..40]`);
    // 20 s of that is the wait to be sure the archer is gone (see hole-archer-steps-back).
    const t0 = Date.now();
    const out = await waitFor(() => !c.reflexes.sheltered && !c.reflexes.busy, 40_000);
    const notes = c.reflexes.history.filter((h) => ['hide', 'dig-out'].includes(h.name)).map((h) => `${h.name}: ${h.note ?? h.error}`);
    return {
      ok: hid && stayed && out && c.host.deaths.length === 0 && c.bot.entity.position.y >= P + 0.9,
      detail: `${notes.join(' / ')} | skeleton ${offAt?.toFixed(1) ?? '?'} off | stayed in 100 s: ${stayed} | out: ${out ? `${((Date.now() - t0) / 1000).toFixed(0)} s after the kill` : 'no'} | health ${c.bot.health}`,
    };
  },

  async 'hole-archer-steps-back'(c) {
    // Recording 42: health 3, no food, in its hole by day, a skeleton within 16 blocks at one check
    // and past it 5 s later; out it came, and was shot dead 16 s after with the skeleton 5 to 7
    // blocks off. Here the skeleton steps back to 20 blocks, then to 28, then comes back to 12, 10 s
    // or less at each: the bot stays in throughout, and comes out once it has been gone a while.
    cmd('time set day');
    cmd(`give ${c.name} stone_shovel`);
    cmd(`effect give ${c.name} hunger 8 255 true`);
    await waitFor(() => c.bot.food === 0, 10_000);
    cmd(`damage ${c.name} 16 minecraft:generic`);
    await waitFor(() => c.bot.health <= 4 && countItem(c.bot, 'stone_shovel') === 1, 3000);
    cmd(`effect give ${c.name} resistance 300 3 true`); // keep the test about the decision, not luck
    const sel = `@e[type=skeleton,x=${CX},y=${P},z=${CZ},distance=..32,limit=1]`;
    cmd(`summon skeleton ${CX + 12} ${P + 1} ${CZ}`);
    cmd(`item replace entity ${sel} armor.head with leather_helmet`); // no burning in the sun
    const hid = await waitFor(() => c.reflexes.sheltered?.type === 'hole' && !c.reflexes.busy, 25_000);
    cmd(`data merge entity ${sel} {NoAI:1b}`);
    // Past the 90 s after which it comes out by day.
    let stayed = hid && !(await waitFor(() => !c.reflexes.sheltered || c.host.deaths.length > 0, 95_000));
    const steps: string[] = [];
    for (const [dx, ms] of [[20, 10_000], [28, 10_000], [12, 8000]] as const) {
      cmd(`tp ${sel} ${CX + dx} ${P + 1} ${CZ}`);
      const left = await waitFor(() => !c.reflexes.sheltered || c.host.deaths.length > 0, ms);
      steps.push(`${dx} off: ${left ? 'out' : 'in'}`);
      if (left) stayed = false;
    }
    cmd(`kill @e[type=skeleton,x=${CX},y=${P},z=${CZ},distance=..40]`);
    const t0 = Date.now();
    const out = await waitFor(() => !c.reflexes.sheltered && !c.reflexes.busy, 45_000);
    const notes = c.reflexes.history.filter((h) => ['hide', 'dig-out'].includes(h.name)).map((h) => `${h.name}: ${h.note ?? h.error}`);
    return {
      ok: hid && stayed && out && c.host.deaths.length === 0 && c.bot.entity.position.y >= P + 0.9,
      detail: `${notes.join(' / ')} | ${steps.join(', ')} | out ${out ? `${((Date.now() - t0) / 1000).toFixed(0)} s after the kill` : 'never'} | health ${c.bot.health}`,
    };
  },

  async 'hide-from-zombie-and-skeletons'(c) {
    // Health 4, a zombie 5 blocks off and two skeletons shooting from 10: a pillar would get it away
    // from the zombie and lift it into the archers' view (a bot was shot dead on top of one). It
    // digs in instead, and takes on the zombie down there if it follows. (At 6 the hide reflex
    // waits for a flee to fail first, and in the open arena the flee works.)
    cmd(`give ${c.name} stone_shovel`);
    cmd(`give ${c.name} stone_sword`);
    cmd(`give ${c.name} dirt 8`);
    cmd(`effect give ${c.name} hunger 8 255 true`);
    await waitFor(() => c.bot.food === 0, 10_000);
    cmd(`damage ${c.name} 16 minecraft:generic`);
    await waitFor(() => c.bot.health <= 4 && countItem(c.bot, 'dirt') === 8, 3000);
    cmd(`effect give ${c.name} resistance 60 2 true`); // keep the test about the decision, not luck
    cmd(`summon zombie ${CX + 5} ${P + 1} ${CZ}`);
    cmd(`summon skeleton ${CX - 10} ${P + 1} ${CZ + 2}`);
    cmd(`summon skeleton ${CX - 9} ${P + 1} ${CZ - 3}`);
    const hid = await waitFor(() => Boolean(c.reflexes.sheltered) || c.host.deaths.length > 0, 25_000);
    const kind = c.reflexes.sheltered?.type ?? 'none';
    await trace(c, 6000);
    const alive = c.host.deaths.length === 0;
    cmd(`kill @e[type=!player,x=${CX},y=${P},z=${CZ},distance=..40]`);
    const notes = c.reflexes.history.filter((h) => ['hide', 'flee', 'fight', 'hit-from-pillar'].includes(h.name)).map((h) => `${h.name}: ${h.note ?? h.error}`);
    return {
      ok: hid && kind === 'hole' && alive,
      detail: `${notes.join(' / ')} | shelter ${kind} | health ${c.bot.health}`,
    };
  },

  async 'pit-pinned-by-archers'(c) {
    // Recording 59: three minutes in, with a wooden pickaxe and no weapon, the bot dug into a cave's
    // roof and dropped 5 blocks into it, skeletons and creepers about. It ran on the spot nine times
    // in 2 minutes ("could not move from here"), from 20 health to 4, and a creeper blew it up there.
    // No hide came: no hole with a creeper within 10 blocks, and no cover above 10 health. Here a pit
    // walled with bedrock stands in for whatever kept it from running there (with dirt walls the
    // flee digs steps out, as it should; what held it there is not known, the blast took the ledge
    // away), two skeletons shoot in from the rim and a creeper stands on it (held still, so the test
    // is about the arrows): once running has got it nowhere and an archer has hit it, it digs into
    // the floor, with health to spare, and stays there until the archers have gone.
    // Walls 5 high and 3 thick round a 5 by 5 floor, built round the bot where it stands, and down
    // through the platform as well: with them standing on it, the flee tunnelled out underneath. The
    // floor is the platform's dirt and stone, rock enough under it for a hole after the flee has dug
    // down a block or two.
    const top = P + 5;
    cmd(`fill ${CX - 5} ${P - 8} ${CZ - 5} ${CX - 3} ${top} ${CZ + 5} bedrock`);
    cmd(`fill ${CX + 3} ${P - 8} ${CZ - 5} ${CX + 5} ${top} ${CZ + 5} bedrock`);
    cmd(`fill ${CX - 2} ${P - 8} ${CZ - 5} ${CX + 2} ${top} ${CZ - 3} bedrock`);
    cmd(`fill ${CX - 2} ${P - 8} ${CZ + 3} ${CX + 2} ${top} ${CZ + 5} bedrock`);
    cmd(`give ${c.name} wooden_pickaxe`);
    cmd(`give ${c.name} dirt 2`);
    await waitFor(() => countItem(c.bot, 'dirt') === 2, 3000);
    cmd(`effect give ${c.name} resistance 200 2 true`); // hit, but alive long enough to show what it does
    cmd(`summon creeper ${CX + 4.5} ${top + 1} ${CZ - 3.5} {NoAI:1b}`);
    cmd(`summon skeleton ${CX + 4.5} ${top + 1} ${CZ + 0.5}`);
    cmd(`summon skeleton ${CX - 3.5} ${top + 1} ${CZ + 3.5}`);
    const t0 = Date.now();
    let low = 20;
    const hid = await waitFor(() => {
      low = Math.min(low, c.bot.health);
      return c.reflexes.sheltered?.type === 'hole' || c.host.deaths.length > 0;
    }, 75_000);
    const secs = ((Date.now() - t0) / 1000).toFixed(0);
    const kind = c.reflexes.sheltered?.type ?? 'none';
    const feetY = c.bot.entity.position.y;
    // In it stays while they are about, health or not: out, it is back under their arrows.
    const stayed = hid && kind === 'hole' && !(await waitFor(() => !c.reflexes.sheltered || c.host.deaths.length > 0, 40_000));
    const alive = c.host.deaths.length === 0;
    cmd(`kill @e[type=!player,x=${CX},y=${P},z=${CZ},distance=..40]`);
    // And out once they have been gone a while (20 s of it, see hole-archer-steps-back). Healed first:
    // skeletons that drop into the pit can follow it into the hole, and a bot hurt in that fight
    // waits for health 14 (or 90 s), another rule's business.
    cmd(`effect give ${c.name} instant_health 1 2 true`);
    const t1 = Date.now();
    const out = stayed && (await waitFor(() => !c.reflexes.sheltered && !c.reflexes.busy, 45_000));
    const notes = c.reflexes.history.filter((h) => ['hide', 'flee', 'fight', 'dig-out'].includes(h.name)).map((h) => `${h.name}: ${h.note ?? h.error}`);
    return {
      ok: hid && kind === 'hole' && alive && feetY < P && stayed && out,
      detail: `${notes.join(' / ')} | shelter ${kind} after ${secs} s, feet y=${feetY.toFixed(1)} | stayed in 40 s: ${stayed} | out: ${out ? `${((Date.now() - t1) / 1000).toFixed(0)} s after the kill` : 'no'} | lowest health ${low.toFixed(1)} | health ${c.bot.health.toFixed(1)}`,
    };
  },

  async 'pillar-archer'(c) {
    return pillarArcher(c, true);
  },

  async 'pillar-archer-no-shield'(c) {
    return pillarArcher(c, false);
  },

  async 'shield-angle'(c) {
    return shieldAngle(c, 20);
  },

  async 'shield-angle-axis'(c) {
    return shieldAngle(c, 0);
  },

  async horde(c) {
    // Recording 27: a bot ran from five mobs at night, could not get away, and was caught by ten
    // (eight zombies, a spider, a skeleton); it fought them from 14 health to dead in 7 s with 145
    // cobblestone on it. Penned in here so that running fails as it did there: it should build up
    // out of their reach once it has, and live through the night's worth of them up there.
    for (const item of ['stone_sword', 'cobblestone 64', 'cooked_beef 4']) cmd(`give ${c.name} ${item}`);
    cmd(`item replace entity ${c.name} armor.chest with iron_chestplate`);
    cmd(`item replace entity ${c.name} weapon.offhand with shield`);
    await waitFor(() => countItem(c.bot, 'cobblestone') === 64, 3000);
    // A bedrock pen 11 blocks across inside, four high: nowhere to run to.
    const R = 6;
    for (const [x1, z1, x2, z2] of [[-R, -R, R, -R], [-R, R, R, R], [-R, -R, -R, R], [R, -R, R, R]]) {
      cmd(`fill ${CX + x1!} ${P + 1} ${CZ + z1!} ${CX + x2!} ${P + 4} ${CZ + z2!} bedrock`);
    }
    let died = false;
    const onDeath = () => {
      died = true;
    };
    c.bot.on('death', onDeath);
    const mobs = ['zombie', 'zombie', 'zombie', 'zombie', 'spider', 'zombie', 'zombie', 'zombie', 'zombie', 'skeleton'];
    mobs.forEach((m, i) => {
      const a = (i / mobs.length) * 2 * Math.PI;
      cmd(`summon ${m} ${(CX + 0.5 + Math.cos(a) * 4.5).toFixed(1)} ${P + 1} ${(CZ + 0.5 + Math.sin(a) * 4.5).toFixed(1)}`);
    });
    const up = await waitFor(() => c.reflexes.sheltered?.type === 'pillar' || died, 30_000);
    const hUp = c.bot.health;
    const top = c.bot.entity.position.y;
    await trace(c, 30_000);
    const alive = !died && c.bot.health > 0;
    const hEnd = c.bot.health;
    c.bot.removeListener('death', onDeath);
    cmd(`kill @e[type=!player,x=${CX},y=${P},z=${CZ},distance=..40]`);
    const notes = c.reflexes.history.filter((h) => ['hide', 'flee', 'fight', 'hit-from-pillar', 'raise-pillar', 'eat'].includes(h.name)).map((h) => `${h.name}: ${h.note ?? h.error}`);
    return {
      ok: up && !died && top >= P + 3.9 && alive,
      detail: `${notes.join(' / ')} | ${up && !died ? `up at y=${top.toFixed(1)} with health ${hUp}` : 'never got up'} | health after 30 s ${died ? 'dead' : hEnd} | shield raised ${c.reflexes.history.filter((h) => h.name === 'shield-on-pillar').length} times`,
    };
  },

  async 'wall-in-on-bridge'(c) {
    // Three blazes round a bot on a narrow bridge in the air (a fortress bridge over the lava sea):
    // no hole can be dug and running gives them more shots, so it walls itself in where it stands.
    const y = P + 20;
    const x = CX + 12;
    const z = CZ + 12;
    cmd(`fill ${x - 1} ${y} ${z - 5} ${x + 1} ${y} ${z + 5} nether_bricks`);
    cmd(`give ${c.name} iron_sword`);
    cmd(`give ${c.name} netherrack 32`);
    cmd(`effect give ${c.name} resistance 60 2 true`); // keep the test about the decision, not luck
    await sleep(700);
    // At the edge: one wall goes over the drop, on a block put under it first.
    await tp(c, x + 1.5, y + 1, z + 0.5);
    for (const [dx, dz] of [[5, 2], [-5, -2], [2, 6]]) cmd(`summon blaze ${x + dx} ${y + 3} ${z + dz}`);
    const walled = await waitFor(() => c.reflexes.sheltered?.type === 'box' && !c.reflexes.busy, 25_000);
    const at = c.bot.entity.position.clone();
    await trace(c, 4000);
    cmd(`kill @e[type=blaze,x=${x},y=${y},z=${z},distance=..40]`);
    cmd(`effect give ${c.name} instant_health 1 2 true`);
    const out = await waitFor(() => !c.reflexes.sheltered && !c.reflexes.busy, 90_000);
    const notes = c.reflexes.history.filter((h) => ['hide', 'dig-out', 'flee', 'fight'].includes(h.name)).map((h) => `${h.name}: ${h.note ?? h.error}`);
    const left = countItem(c.bot, 'netherrack');
    cmd(`fill ${x - 3} ${y} ${z - 6} ${x + 3} ${y + 3} ${z + 6} air`);
    return {
      ok: walled && c.host.deaths.length === 0 && out && Math.abs(at.y - (y + 1)) < 0.5 && Math.floor(at.x) === x + 1,
      detail: `${notes.join(' / ')} | health ${c.bot.health} | netherrack ${left}`,
    };
  },

  async 'wall-in-hungry'(c) {
    // A stage bot walled in by a blaze spawner sat 4½ minutes at 7 health with food 17, too low to
    // heal: a blaze by the wall counted as a fight, so it never ate. Fed, it healed in 10 s. A player
    // in a bunker eats. Walled in by three blazes, then hurt to 8 and made hungry: it must eat there.
    const y = P + 20;
    const x = CX - 12;
    const z = CZ + 12;
    cmd(`fill ${x - 1} ${y} ${z - 5} ${x + 1} ${y} ${z + 5} nether_bricks`);
    cmd(`give ${c.name} iron_sword`);
    cmd(`give ${c.name} netherrack 32`);
    cmd(`give ${c.name} cooked_beef 8`);
    cmd(`effect give ${c.name} resistance 90 2 true`); // keep the test about eating, not luck
    await sleep(700);
    await tp(c, x + 0.5, y + 1, z + 0.5);
    for (const [dx, dz] of [[5, 2], [-5, -2], [2, 6]]) cmd(`summon blaze ${x + dx} ${y + 3} ${z + dz}`);
    const walled = await waitFor(() => c.reflexes.sheltered?.type === 'box' && !c.reflexes.busy, 25_000);
    const n0 = c.reflexes.history.length;
    // And one pressed against the wall, 2 blocks from the bot, as in that run (still, so it stays):
    // one that close counts as engaged, seen or not, and the eat reflex held off for it.
    const f = c.bot.entity.position.floored();
    cmd(`summon blaze ${f.x + 2.5} ${f.y} ${f.z + 0.5} {NoAI:1b}`);
    await sleep(1000);
    cmd(`effect give ${c.name} hunger 8 255 true`);
    await waitFor(() => c.bot.food <= 14, 10_000);
    cmd(`effect clear ${c.name} hunger`);
    cmd(`effect clear ${c.name} resistance`);
    await sleep(300);
    cmd(`damage ${c.name} ${Math.max(0, c.bot.health - 8)}`);
    cmd(`effect give ${c.name} resistance 60 2 true`);
    await sleep(500);
    const h0 = c.bot.health;
    const f0 = c.bot.food;
    const ate = await waitFor(() => c.reflexes.history.slice(n0).some((h) => (h.name === 'eat' || h.name === 'snack') && !h.error), 20_000);
    const stillIn = Boolean(c.reflexes.sheltered);
    const blazes = Object.values(c.bot.entities).filter((e) => e.name === 'blaze' && e.position.distanceTo(c.bot.entity.position) < 24).length;
    await sleep(10_000);
    const h1 = c.bot.health;
    cmd(`kill @e[type=blaze,x=${x},y=${y},z=${z},distance=..40]`);
    cmd(`effect give ${c.name} instant_health 1 2 true`);
    await waitFor(() => !c.reflexes.sheltered && !c.reflexes.busy, 90_000);
    const notes = c.reflexes.history.slice(n0).filter((h) => ['eat', 'snack', 'hide', 'cover-fight'].includes(h.name)).map((h) => `${h.name}: ${h.note ?? h.error}`);
    cmd(`fill ${x - 3} ${y} ${z - 6} ${x + 3} ${y + 3} ${z + 6} air`);
    return {
      ok: walled && ate && stillIn && blazes > 0 && c.host.deaths.length === 0,
      detail: `${notes.slice(-4).join(' / ')} | health ${h0.toFixed(1)} food ${f0} → health ${h1.toFixed(1)} 10 s after, food ${c.bot.food} | ${stillIn ? 'still walled in' : 'out'} with ${blazes} blaze(s) about`,
    };
  },

  async 'wall-in-by-fence'(c) {
    // A fortress corridor's window: nether brick fences at the bot's side. The game's data calls a
    // fence a block, and a box once counted them as its wall; fireballs flew in between the posts and
    // the bot burned to death inside from 19 health. Walling in here, the fences have to come out and
    // whole blocks go in, and no fireball may get in once the walls are up.
    const y = P + 20;
    const x = CX + 12;
    const z = CZ - 12;
    cmd(`fill ${x - 2} ${y} ${z - 5} ${x + 2} ${y} ${z + 5} nether_bricks`);
    cmd(`setblock ${x + 1} ${y + 1} ${z} nether_brick_fence`);
    cmd(`setblock ${x + 1} ${y + 2} ${z} nether_brick_fence`);
    cmd(`setblock ${x - 1} ${y + 2} ${z} nether_brick_fence`);
    cmd(`give ${c.name} iron_pickaxe`);
    cmd(`give ${c.name} iron_sword`);
    cmd(`give ${c.name} netherrack 32`);
    cmd(`effect give ${c.name} resistance 60 2 true`); // keep the test about the walls, not luck
    await sleep(700);
    await tp(c, x + 0.5, y + 1, z + 0.5);
    for (const [dx, dz] of [[6, 1], [-6, -1], [5, 4]]) cmd(`summon blaze ${x + dx} ${y + 2} ${z + dz}`);
    let hurtAfter = 0;
    let walledAt = 0;
    const onHurt = (e: { id: number }) => {
      if (e === c.bot.entity && walledAt && Date.now() - walledAt > 9000) hurtAfter++;
    };
    c.bot.on('entityHurt', onHurt as never);
    try {
      const walled = await waitFor(() => c.reflexes.sheltered?.type === 'box' && !c.reflexes.busy, 25_000);
      walledAt = Date.now();
      const { seals } = await import('../../src/reflex/senses.js');
      const f = c.bot.entity.position.floored();
      const cells = [[1, 0], [-1, 0], [0, 1], [0, -1]].flatMap(([dx, dz]) => [f.offset(dx!, 0, dz!), f.offset(dx!, 1, dz!)]).concat([f.offset(0, 2, 0)]);
      // Past the fire it caught on the way in (5 to 8 s), then 10 s with the blazes still shooting.
      await sleep(19_000);
      const open = cells.filter((q) => !seals(c.bot.blockAt(q))).map((q) => `${q} ${c.bot.blockAt(q)?.name}`);
      const notes = c.reflexes.history.filter((h) => ['hide', 'mend-box', 'flee', 'fight'].includes(h.name)).map((h) => `${h.name}: ${h.note ?? h.error}`);
      cmd(`kill @e[type=blaze,x=${x},y=${y},z=${z},distance=..40]`);
      cmd(`effect give ${c.name} instant_health 1 2 true`);
      await waitFor(() => !c.reflexes.sheltered && !c.reflexes.busy, 90_000);
      return {
        ok: walled && open.length === 0 && hurtAfter === 0 && c.host.deaths.length === 0,
        detail: `${notes.slice(-3).join(' / ')} | open cells: ${open.join(', ') || 'none'} | hurt ${hurtAfter} time(s) from 9 s after walling in | health ${c.bot.health}`,
      };
    } finally {
      c.bot.removeListener('entityHurt', onHurt as never);
      cmd(`kill @e[type=blaze,x=${x},y=${y},z=${z},distance=..40]`);
      await tp(c, CX + 0.5, P + 1, CZ + 0.5);
      cmd(`fill ${x - 3} ${y} ${z - 6} ${x + 3} ${y + 4} ${z + 6} air`);
    }
  },

  async 'wall-in-fire-gap'(c) {
    // A fireball's fire where a wall block was (the window of a fight from the walls, left open with a
    // blaze in it): the bot would not put a block into fire ("occupied by fire") and burned to death
    // through the gap. Walled in from three blazes, one wall cell is set to fire; mend-box must put a
    // block back in it.
    const y = P + 20;
    const x = CX - 12;
    const z = CZ - 12;
    cmd(`fill ${x - 3} ${y} ${z - 3} ${x + 3} ${y} ${z + 3} nether_bricks`);
    cmd(`give ${c.name} bow`);
    cmd(`give ${c.name} arrow 32`);
    cmd(`give ${c.name} netherrack 32`);
    cmd(`effect give ${c.name} resistance 60 2 true`);
    await sleep(700);
    await tp(c, x + 0.5, y + 1, z + 0.5);
    await sleep(1000);
    for (const [dx, dz] of [[7, 2], [-7, -2], [2, 8]]) cmd(`summon blaze ${x + dx} ${y + 3} ${z + dz}`);
    try {
      const walled = await waitFor(() => c.reflexes.sheltered?.type === 'box' && !c.reflexes.busy, 25_000);
      const sh = c.reflexes.sheltered;
      const { seals } = await import('../../src/reflex/senses.js');
      if (!walled || !sh) return { ok: false, detail: 'never walled in' };
      // The upper wall cell on the side away from the first blaze (not the window side, if one is open).
      const cell = [[-1, 0], [0, 1], [1, 0], [0, -1]].map(([dx, dz]) => sh.origin.offset(dx!, 1, dz!)).find((q) => !sh.window?.equals(q))!;
      cmd(`setblock ${cell.x} ${cell.y} ${cell.z} fire`);
      const lit = await waitFor(() => c.bot.blockAt(cell)?.name === 'fire', 3000);
      const mended = await waitFor(() => seals(c.bot.blockAt(cell)), 15_000);
      const notes = c.reflexes.history.filter((h) => ['hide', 'mend-box', 'shut-window'].includes(h.name)).map((h) => `${h.name}: ${h.note ?? h.error}`);
      return {
        ok: lit && mended && c.host.deaths.length === 0,
        detail: `${notes.slice(-2).join(' / ')} | fire at ${cell} ${lit ? 'seen' : 'never seen'}, now ${c.bot.blockAt(cell)?.name} | health ${c.bot.health}`,
      };
    } finally {
      cmd(`kill @e[type=blaze,x=${x},y=${y},z=${z},distance=..40]`);
      await tp(c, CX + 0.5, P + 1, CZ + 0.5);
      cmd(`fill ${x - 3} ${y} ${z - 3} ${x + 3} ${y + 4} ${z + 3} air`);
    }
  },

  async 'wall-on-fire'(c) {
    return wallOnFire(c, false);
  },

  async 'wall-on-soul-fire'(c) {
    return wallOnFire(c, true);
  },

  async 'wall-in-gravel-gap'(c) {
    // Out of blocks that stay put, with gravel in the bag: recording 71's bot, walled in on a perch
    // with blazes about, had put its last block in its walls when a cell at head height opened; it
    // carried 16 gravel and mended "0 of 1" every 5 s for 70 s, and burned to death. Walled in from
    // three blazes with just its walls' blocks, a head-height wall cell is taken out: mend-box must put
    // gravel in it (the cell at the feet holds it up).
    const y = P + 20;
    const x = CX + 12;
    const z = CZ - 12;
    cmd(`fill ${x - 3} ${y} ${z - 3} ${x + 3} ${y} ${z + 3} nether_bricks`);
    cmd(`give ${c.name} bow`);
    cmd(`give ${c.name} arrow 32`);
    cmd(`give ${c.name} netherrack 12`);
    cmd(`give ${c.name} gravel 16`);
    cmd(`effect give ${c.name} resistance 60 2 true`);
    await sleep(700);
    await tp(c, x + 0.5, y + 1, z + 0.5);
    await sleep(1000);
    for (const [dx, dz] of [[7, 2], [-7, -2], [2, 8]]) cmd(`summon blaze ${x + dx} ${y + 3} ${z + dz}`);
    try {
      const walled = await waitFor(() => c.reflexes.sheltered?.type === 'box' && !c.reflexes.busy, 25_000);
      const sh = c.reflexes.sheltered;
      const { seals } = await import('../../src/reflex/senses.js');
      if (!walled || !sh) return { ok: false, detail: 'never walled in' };
      cmd(`clear ${c.name} netherrack`);
      await sleep(500);
      // The upper wall cell on the side away from the first blaze (not the window side, if one is open).
      const cell = [[-1, 0], [0, 1], [1, 0], [0, -1]].map(([dx, dz]) => sh.origin.offset(dx!, 1, dz!)).find((q) => !sh.window?.equals(q) && seals(c.bot.blockAt(q.offset(0, -1, 0))))!;
      cmd(`setblock ${cell.x} ${cell.y} ${cell.z} air`);
      const opened = await waitFor(() => c.bot.blockAt(cell)?.name === 'air', 3000);
      const mended = await waitFor(() => seals(c.bot.blockAt(cell)), 15_000);
      const notes = c.reflexes.history.filter((h) => ['hide', 'mend-box', 'shut-window'].includes(h.name)).map((h) => `${h.name}: ${h.note ?? h.error}`);
      return {
        ok: opened && mended && c.bot.blockAt(cell)?.name === 'gravel' && c.host.deaths.length === 0,
        detail: `${notes.slice(-2).join(' / ')} | ${cell} ${opened ? 'opened' : 'never seen open'}, now ${c.bot.blockAt(cell)?.name} | health ${c.bot.health}`,
      };
    } finally {
      cmd(`kill @e[type=blaze,x=${x},y=${y},z=${z},distance=..40]`);
      await tp(c, CX + 0.5, P + 1, CZ + 0.5);
      cmd(`fill ${x - 3} ${y} ${z - 3} ${x + 3} ${y + 4} ${z + 3} air`);
      cmd(`clear ${c.name} gravel`);
    }
  },

  async 'wall-in-on-soul-sand'(c) {
    // The soul sand valley: soul sand is 7/8 of a block high, so a bot on it stands inside its
    // floor's cell, and every shelter was planned a block too low ("box: not standing on a solid
    // block", "hole: cannot dig air"); one alight with 6 rods burned to death so. Three blazes with a
    // bow in hand: it walls in, on top of the soul sand.
    const y = P + 20;
    const x = CX - 12;
    const z = CZ + 12;
    cmd(`fill ${x - 3} ${y} ${z - 3} ${x + 3} ${y} ${z + 3} soul_sand`);
    cmd(`give ${c.name} bow`);
    cmd(`give ${c.name} arrow 32`);
    cmd(`give ${c.name} netherrack 32`);
    cmd(`effect give ${c.name} resistance 60 2 true`);
    await sleep(700);
    await tp(c, x + 0.5, y + 1, z + 0.5);
    await sleep(1000);
    for (const [dx, dz] of [[7, 2], [-7, -2], [2, 8]]) cmd(`summon blaze ${x + dx} ${y + 3} ${z + dz}`);
    try {
      const walled = await waitFor(() => c.reflexes.sheltered?.type === 'box' && !c.reflexes.busy, 25_000);
      const sh = c.reflexes.sheltered;
      const { seals } = await import('../../src/reflex/senses.js');
      const f = sh?.origin;
      const open = f
        ? [[1, 0], [-1, 0], [0, 1], [0, -1]].flatMap(([dx, dz]) => [f.offset(dx!, 0, dz!), f.offset(dx!, 1, dz!)]).concat([f.offset(0, 2, 0)]).filter((q) => !seals(c.bot.blockAt(q)))
        : [];
      const notes = c.reflexes.history.filter((h) => ['hide', 'flee', 'fight'].includes(h.name)).map((h) => `${h.name}: ${h.note ?? h.error}`);
      return {
        ok: walled && f?.y === y + 1 && open.length === 0 && c.host.deaths.length === 0,
        detail: `${notes.slice(-2).join(' / ')} | box at y ${f?.y ?? '-'} (floor ${y}) | open ${open.length} | health ${c.bot.health}`,
      };
    } finally {
      cmd(`kill @e[type=blaze,x=${x},y=${y},z=${z},distance=..40]`);
      cmd(`effect give ${c.name} instant_health 1 2 true`);
      await waitFor(() => !c.reflexes.sheltered && !c.reflexes.busy, 90_000);
      await tp(c, CX + 0.5, P + 1, CZ + 0.5);
      cmd(`fill ${x - 4} ${y} ${z - 4} ${x + 4} ${y + 4} ${z + 4} air`);
    }
  },

  async 'pause-shelter'(c) {
    c.host.paused = true;
    const dug = await waitFor(() => Boolean(c.reflexes.sheltered) && !c.reflexes.busy, 60_000);
    const sh = c.reflexes.sheltered;
    const feetY = c.bot.entity.position.y;
    const roof = sh ? c.bot.blockAt(sh.cover)?.name : undefined;
    // Mobs right next to the hole, and one standing on the roof, can't get at the bot.
    cmd(`summon zombie ${CX + 0.5} ${P + 1} ${CZ + 0.5}`);
    cmd(`summon zombie ${CX + 2} ${P + 1} ${CZ}`);
    cmd(`summon zombie ${CX - 2} ${P + 1} ${CZ}`);
    cmd(`summon skeleton ${CX} ${P + 1} ${CZ + 3}`);
    const h0 = c.bot.health;
    await sleep(15_000);
    const safe = c.bot.health >= h0;
    cmd(`kill @e[type=!player,x=${CX},y=${P},z=${CZ},distance=..40]`);
    await sleep(500);
    c.host.paused = false;
    const out = await waitFor(() => !c.reflexes.sheltered && !c.reflexes.busy, 60_000);
    const back = c.bot.entity.position.y >= P + 0.9;
    const notes = c.reflexes.history.filter((h) => h.name.startsWith('dig')).map((h) => h.note ?? h.error);
    return {
      ok: dug && roof === 'dirt' && feetY < P - 1 && safe && out && back,
      detail: `${notes.join(' / ')} | sheltered feet y=${feetY.toFixed(1)}, roof=${roof}, health ${h0}→${c.bot.health} | out y=${c.bot.entity.position.y.toFixed(1)}`,
    };
  },
};

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Reflex${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  log.info(`Connected as ${name}`);
  cmd('gamerule spawn_mobs false');
  cmd('gamerule advance_time false');
  cmd('gamerule advance_weather false');
  cmd('weather clear');
  buildArena();
  await sleep(2000);
  const host = new FakeHost();
  const reflexes = new Reflexes(bot, mcData, host);
  reflexes.start();
  const c: Ctx = { bot, mcData, host, reflexes, name };
  await tp(c, CX + 0.5, P + 1, CZ + 0.5);
  await bot.waitForChunksToLoad();

  const only = values.only?.split(',').map((s) => s.trim());
  const results: Array<{ scenario: string; ok: boolean; detail: string; secs: number }> = [];
  for (const [id, run] of Object.entries(scenarios)) {
    if (only && !only.includes(id)) continue;
    log.info(`=== ${id}`);
    const t0 = Date.now();
    let r: Check;
    // A death from the scenario's own reset on counts against it, even one a moment after its check:
    // a bot left at 2.5 health beside two wither skeletons passed wither-pair-fight, died a second
    // later, and the death was put down to the next scenario.
    let diedAt = 0;
    const onDeath = () => {
      diedAt ||= Date.now();
    };
    try {
      if (bot.health <= 0) await once(bot as unknown as NodeJS.EventEmitter, 'spawn');
      await reset(c);
      bot.on('death', onDeath);
      r = await run(c);
    } catch (err) {
      r = { ok: false, detail: `threw: ${(err as Error).stack}` };
    }
    const checked = Date.now();
    // Give a death a moment to happen and be recorded before the next reset moves the bot: 3 s, or
    // while it is still withering (up to 12 s). A bot left at 0.5 health withering on a pillar died
    // two seconds into the next scenario's reset, and its respawn and fall landed in that scenario.
    const witherId = mcData.effectsByName?.Wither?.id ?? mcData.effectsByName?.wither?.id;
    const withering = () => witherId !== undefined && Boolean((bot.entity as unknown as { effects?: Record<string, unknown> }).effects?.[witherId]);
    await waitFor(() => diedAt > 0 || (Date.now() - checked >= 3000 && !withering()), 12_000);
    bot.removeListener('death', onDeath);
    // death-record kills the bot itself (its death can land a moment before the check returns).
    if (diedAt && r.ok && id !== 'death-record') r = { ok: false, detail: `died ${((diedAt - checked) / 1000).toFixed(1)} s after the check passed: ${r.detail}` };
    log.info(`${r.ok ? 'PASS' : 'FAIL'} ${id}: ${r.detail}`);
    results.push({ scenario: id, ok: r.ok, detail: r.detail.slice(0, 160), secs: Math.round((Date.now() - t0) / 1000) });
  }
  reflexes.stop();
  if (!values['keep-rules']) {
    cmd('gamerule spawn_mobs true');
    cmd('gamerule advance_time true');
    cmd('gamerule advance_weather true');
  }
  cmd(`forceload remove ${CX - 32} ${CZ - 32} ${CX + 32} ${CZ + 32}`);
  bot.quit();
  console.table(results.map(({ scenario, ok, secs, detail }) => ({ scenario, ok, secs, detail })));
  const failed = results.filter((r) => !r.ok).length;
  console.log(`${results.length - failed}/${results.length} scenarios passed`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

/** tower-blaze-far and tower-blaze-snow: a blaze 28 blocks off a tower one block wide, shot from perch walls with arrows or thrown at with snowballs. */
async function towerBlazeFar(c: Ctx, ammo: 'arrows' | 'snowballs'): Promise<Check> {
  // The tower of tower-ghast-bow, with a blaze 28 blocks off that shoots but does not come closer
  // (its speed set to 0, on a pad of its own, walled on its two far sides and roofed: an arrow's
  // knock-back carried a first one from 28 to 42 blocks off, and with no speed it never came back,
  // where a live one flies back in). Recording 74's bot, on its own bridge one wide 32
  // blocks over the drop, a lone blaze hovering 26 to 32 blocks off, was walled in for the perch
  // each time it went on, and its window fight shot only at blazes within 24: 8 times in 16
  // minutes, a block or two each. From a window in the walls it should shoot the blaze down.
  const x = 7600;
  const y = 100;
  const z = 7600;
  const nether = (s: string) => cmd(`execute in minecraft:the_nether run ${s}`);
  nether(`forceload add ${x - 28} ${z - 28} ${x + 28} ${z + 28}`);
  nether(`fill ${x - 24} ${y - 27} ${z - 24} ${x + 24} ${y - 27} ${z + 24} lava`);
  for (let y0 = y - 26; y0 <= y + 12; y0 += 10) nether(`fill ${x - 24} ${y0} ${z - 24} ${x + 24} ${Math.min(y + 12, y0 + 9)} ${z + 24} air`);
  nether(`fill ${x} ${y - 26} ${z} ${x} ${y - 1} ${z} netherrack`);
  nether(`fill ${x + 19} ${y + 1} ${z + 18} ${x + 21} ${y + 1} ${z + 20} netherrack`);
  nether(`fill ${x + 21} ${y + 2} ${z + 18} ${x + 21} ${y + 3} ${z + 20} netherrack`);
  nether(`fill ${x + 19} ${y + 2} ${z + 20} ${x + 21} ${y + 3} ${z + 20} netherrack`);
  nether(`fill ${x + 19} ${y + 4} ${z + 18} ${x + 21} ${y + 4} ${z + 20} netherrack`);
  nether(`kill @e[type=!player,x=${x},y=${y},z=${z},distance=..70]`);
  for (const item of ['iron_sword', 'iron_pickaxe', 'shield', ...(ammo === 'arrows' ? ['bow', 'arrow 32'] : ['bow', 'snowball 16', 'snowball 16']), 'cobblestone 64', 'cooked_beef 16']) cmd(`give ${c.name} ${item}`);
  for (const [slot, item] of [['head', 'golden_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
    cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
  }
  await sleep(500);
  const moved = once(c.bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  nether(`tp ${c.name} ${x + 0.5} ${y} ${z + 0.5}`);
  await Promise.race([moved, sleep(5000)]);
  await waitFor(() => /nether/.test(String(c.bot.game?.dimension ?? '')), 10_000);
  await c.bot.waitForChunksToLoad();
  await sleep(1500);
  let low = c.bot.entity.position.y;
  let far = Infinity;
  let near = 0;
  const track = setInterval(() => {
    low = Math.min(low, c.bot.entity.position.y);
    const b = Object.values(c.bot.entities).find((e) => e.name === 'blaze');
    if (b) {
      const d = b.position.distanceTo(c.bot.entity.position);
      far = Math.min(far, d);
      near = Math.max(near, d);
    }
  }, 100);
  let blazeDied = false;
  const onDead = (e: { name?: string }) => {
    if (e.name === 'blaze') blazeDied = true;
  };
  c.bot.on('entityDead', onDead as never);
  nether(`summon blaze ${x + 20.5} ${y + 2} ${z + 19.5} {PersistenceRequired:1b}`);
  await sleep(300);
  nether(`attribute @e[type=blaze,x=${x + 20},y=${y + 2},z=${z + 19},distance=..3,limit=1] minecraft:movement_speed base set 0`);
  nether(`attribute @e[type=blaze,x=${x + 20},y=${y + 2},z=${z + 19},distance=..3,limit=1] minecraft:flying_speed base set 0`);
  const walled = await waitFor(() => c.reflexes.sheltered?.type === 'box', 15_000);
  const t0 = Date.now();
  await waitFor(() => blazeDied, 90_000);
  const took = Math.round((Date.now() - t0) / 1000);
  await sleep(3000);
  clearInterval(track);
  c.bot.removeListener('entityDead', onDead as never);
  const died = c.host.deaths.length > 0;
  const perch = c.reflexes.history.some((h) => h.name === 'hide' && /perch/.test(h.reason));
  const fought = c.reflexes.history.filter((h) => h.name === 'cover-fight').length;
  const notes = c.reflexes.history.map((h) => `${h.name}: ${(h.note ?? h.error ?? '').slice(0, 110)}`);
  const h1 = c.bot.health;
  nether(`kill @e[type=!player,x=${x},y=${y},z=${z},distance=..70]`);
  nether(`forceload remove ${x - 28} ${z - 28} ${x + 28} ${z + 28}`);
  return {
    ok: walled && perch && blazeDied && !died && low > y - 4,
    detail: `${notes.slice(-6).join(' / ')} | walled ${walled} (for the perch ${perch}); window fights ${fought}; blaze ${far === Infinity ? 'never seen' : `${far.toFixed(1)} to ${near.toFixed(1)} blocks off`}, ${blazeDied ? `killed ${took} s after the walls` : 'not killed in 90 s'}; lowest ${(low - y).toFixed(1)} from the top; ${died ? 'died' : `health ${h1.toFixed(1)}`}${ammo === 'snowballs' ? `; ${c.bot.inventory.items().filter((i) => i.name === 'snowball').reduce((n, i) => n + i.count, 0)} of 32 snowballs left` : ''}`,
  };
}

/** The tower and pad of tower-blaze-far; 'hide' shuts the blaze in once the walls are up, 'edge' moves it to 33 blocks off. How long waitForCalm holds the next turn back. */
async function perchCalm(c: Ctx, mode: 'hide' | 'view' | 'edge'): Promise<Check> {
  const hide = mode === 'hide';
  const x = 7600;
  const y = 100;
  const z = 7600;
  const nether = (s: string) => cmd(`execute in minecraft:the_nether run ${s}`);
  nether(`forceload add ${x - 28} ${z - 28} ${x + 28} ${z + 28}`);
  nether(`fill ${x - 24} ${y - 27} ${z - 24} ${x + 24} ${y - 27} ${z + 24} lava`);
  for (let y0 = y - 26; y0 <= y + 12; y0 += 10) nether(`fill ${x - 24} ${y0} ${z - 24} ${x + 24} ${Math.min(y + 12, y0 + 9)} ${z + 24} air`);
  nether(`fill ${x} ${y - 26} ${z} ${x} ${y - 1} ${z} netherrack`);
  nether(`fill ${x + 19} ${y + 1} ${z + 18} ${x + 21} ${y + 1} ${z + 20} netherrack`);
  nether(`fill ${x + 21} ${y + 2} ${z + 18} ${x + 21} ${y + 3} ${z + 20} netherrack`);
  nether(`fill ${x + 19} ${y + 2} ${z + 20} ${x + 21} ${y + 3} ${z + 20} netherrack`);
  nether(`fill ${x + 19} ${y + 4} ${z + 18} ${x + 21} ${y + 4} ${z + 20} netherrack`);
  nether(`kill @e[type=!player,x=${x},y=${y},z=${z},distance=..70]`);
  for (const item of ['iron_sword', 'iron_pickaxe', 'shield', 'bow', 'arrow 32', 'cobblestone 64', 'cooked_beef 16']) cmd(`give ${c.name} ${item}`);
  for (const [slot, item] of [['head', 'golden_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
    cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
  }
  await sleep(500);
  const moved = once(c.bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  nether(`tp ${c.name} ${x + 0.5} ${y} ${z + 0.5}`);
  await Promise.race([moved, sleep(5000)]);
  await waitFor(() => /nether/.test(String(c.bot.game?.dimension ?? '')), 10_000);
  await c.bot.waitForChunksToLoad();
  await sleep(1500);
  let low = c.bot.entity.position.y;
  const track = setInterval(() => (low = Math.min(low, c.bot.entity.position.y)), 100);
  nether(`summon blaze ${x + 20.5} ${y + 2} ${z + 19.5} {PersistenceRequired:1b}`);
  await sleep(300);
  nether(`attribute @e[type=blaze,x=${x + 20},y=${y + 2},z=${z + 19},distance=..3,limit=1] minecraft:movement_speed base set 0`);
  nether(`attribute @e[type=blaze,x=${x + 20},y=${y + 2},z=${z + 19},distance=..3,limit=1] minecraft:flying_speed base set 0`);
  // Edge: just past the 32 blocks that hold perch walls up the moment the hide starts (it drifts), so
  // it is 33 off when the walls are up.
  if (mode === 'edge' && (await waitFor(() => c.reflexes.busyWith === 'hide', 15_000))) {
    nether(`tp @e[type=blaze,x=${x + 20},y=${y + 2},z=${z + 19},distance=..3,limit=1] ${x + 24.5} ${y + 2} ${z + 23.5}`);
  }
  const walled = await waitFor(() => c.reflexes.sheltered?.type === 'box', 15_000);
  const t0 = Date.now();
  // Its two open sides shut: out of view from anywhere, still 28 blocks off.
  if (hide) {
    nether(`fill ${x + 19} ${y + 2} ${z + 18} ${x + 19} ${y + 3} ${z + 19} netherrack`);
    nether(`fill ${x + 20} ${y + 2} ${z + 18} ${x + 20} ${y + 3} ${z + 18} netherrack`);
  }
  // How long the walls stand (dig-out takes them down).
  let downAt = 0;
  const watch = setInterval(() => {
    const s0 = c.reflexes.sheltered;
    if (!downAt && (!s0 || c.bot.blockAt(s0.cover)?.boundingBox !== 'block')) downAt = Date.now();
  }, 200);
  // The agent's wait before its next turn, from when the walls went up, as after the interrupted action.
  const calm = await c.reflexes.waitForCalm(30_000);
  const waited = Math.round((Date.now() - t0) / 1000);
  if (mode === 'edge') await waitFor(() => downAt > 0, 15_000);
  clearInterval(watch);
  const stood = Math.round(((downAt || Date.now()) - t0) / 1000);
  const busy = c.reflexes.busyWith;
  const sh = c.reflexes.sheltered;
  const up = sh?.type === 'box' && [sh.cover, ...[[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dz]) => sh.origin.offset(dx!, 1, dz!))].every((p) => p && c.bot.blockAt(p)?.boundingBox === 'block');
  const blaze = Object.values(c.bot.entities).some((e) => e.name === 'blaze');
  clearInterval(track);
  const died = c.host.deaths.length > 0;
  const perch = c.reflexes.history.some((h) => h.name === 'hide' && /perch/.test(h.reason));
  const fights = c.reflexes.history.filter((h) => h.name === 'cover-fight');
  const fightDone = fights.length > 0 && fights.every((h) => h.note !== undefined || h.error !== undefined);
  const notes = c.reflexes.history.map((h) => `${h.name}: ${(h.note ?? h.error ?? '').slice(0, 110)}`);
  const h1 = c.bot.health;
  nether(`kill @e[type=!player,x=${x},y=${y},z=${z},distance=..70]`);
  nether(`forceload remove ${x - 28} ${z - 28} ${x + 28} ${z + 28}`);
  // Hidden: the next turn within 45 s of the walls, the walls still up, the window fight over. In view:
  // not in the middle of the window fight (it shoots the blaze dead, or gives up on it).
  // Edge: the walls up 15 s or more (not down at once), the next turn within 45 s.
  const ok =
    mode === 'edge'
      ? walled && perch && !died && low > y - 4 && stood >= 15 && waited <= 45
      : walled && perch && !died && low > y - 4 && busy !== 'cover-fight' && fightDone && (hide ? waited <= 45 && up && blaze : true);
  return {
    ok,
    detail: `${notes.slice(-5).join(' / ')} | walled ${walled} (for the perch ${perch}); walls stood ${downAt ? `${stood} s` : `${stood} s and more`}; the next turn ${waited} s after the walls (${calm ? 'calm' : 'planning anyway'}), ${busy ? `${busy} running` : 'no reflex running'}; walls ${up ? 'up' : 'down'}; blaze ${blaze ? 'still there' : 'gone'}; window fights ${fights.length}; lowest ${(low - y).toFixed(1)} from the top; ${died ? 'died' : `health ${h1.toFixed(1)}`}`,
  };
}

/** See bridge-ghast-above: the agent's code walks a bridge one wide 26 over lava, a ghast (no AI) `dy` above it. */
async function bridgeGhast(c: Ctx, dy: number): Promise<Check> {
  const x = 7600;
  const y = 100;
  const z = 7600;
  const nether = (s: string) => cmd(`execute in minecraft:the_nether run ${s}`);
  nether(`forceload add ${x - 40} ${z - 40} ${x + 40} ${z + 40}`);
  nether(`fill ${x - 36} ${y - 27} ${z - 36} ${x + 36} ${y - 27} ${z + 36} lava`);
  for (let y0 = y - 26; y0 <= y + 22; y0 += 6) nether(`fill ${x - 36} ${y0} ${z - 36} ${x + 36} ${Math.min(y + 22, y0 + 5)} ${z + 36} air`);
  nether(`fill ${x - 10} ${y - 1} ${z} ${x + 10} ${y - 1} ${z} nether_bricks`);
  nether(`kill @e[type=!player,x=${x},y=${y},z=${z},distance=..70]`);
  for (const item of ['iron_sword', 'stone_pickaxe', 'shield', 'netherrack 64', 'cooked_beef 16']) cmd(`give ${c.name} ${item}`);
  for (const [slot, item] of [['head', 'golden_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
    cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
  }
  await waitFor(() => countItem(c.bot, 'netherrack') === 64, 3000);
  const moved = once(c.bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  nether(`tp ${c.name} ${x - 8.5} ${y} ${z + 0.5}`);
  await Promise.race([moved, sleep(5000)]);
  await waitFor(() => /nether/.test(String(c.bot.game?.dimension ?? '')), 10_000);
  await c.bot.waitForChunksToLoad();
  await sleep(1500);
  let low = c.bot.entity.position.y;
  const track = setInterval(() => (low = Math.min(low, c.bot.entity.position.y)), 50);
  nether(`summon ghast ${x + 4} ${y + dy} ${z + 32} {NoAI:1b}`);
  await waitFor(() => Object.values(c.bot.entities).some((e) => e.name === 'ghast'), 5000);
  await sleep(1000);
  const ghast = Object.values(c.bot.entities).find((e) => e.name === 'ghast');
  const seen = ghast ? canSeeFrom(c.bot, ghast.position.offset(0, 3.2, 0)) : false;
  // The agent's code: along the bridge to its far end.
  const ac = new AbortController();
  const a = await c.host.startAction();
  void a.interrupted.then(() => ac.abort());
  const sc: SkillContext = { bot: c.bot, mcData: c.mcData, signal: ac.signal, deadline: Date.now() + 45_000, log: (m) => log.info(`  ${m}`) };
  const walk = await gotoGoal(sc, new goals.GoalBlock(x + 9, y, z), 40_000).then(
    () => 'reached the far end',
    (e: Error) => e.message,
  );
  const interrupt = await Promise.race([a.interrupted, sleep(10).then(() => '')]);
  a.stop();
  await sleep(3000);
  clearInterval(track);
  const walled = c.reflexes.history.some((h) => h.name === 'hide' && /perch/.test(h.reason));
  const p = c.bot.entity.position.clone();
  const died = c.host.deaths.length > 0;
  const notes = c.reflexes.history.filter((h) => ['hide', 'dig-out'].includes(h.name)).map((h) => `${h.name}: ${(h.reason ?? '').slice(0, 90)}`);
  nether(`kill @e[type=!player,x=${x},y=${y},z=${z},distance=..70]`);
  nether(`fill ${x - 10} ${y - 1} ${z - 1} ${x + 10} ${y + 3} ${z + 1} air`);
  nether(`forceload remove ${x - 40} ${z - 40} ${x + 40} ${z + 40}`);
  const reached = p.x >= x + 8.5 && p.y > y - 0.5;
  const level = Math.abs(dy) <= 4;
  return {
    ok: (level ? walled : !walled && reached) && seen && !died && low > y - 2,
    detail: `ghast ${Math.abs(dy)} ${dy > 0 ? 'above' : 'below'}, ${ghast ? Math.round(ghast.position.distanceTo(c.bot.entity.position)) : '?'} off, in sight ${seen} | walk: ${walk.slice(0, 70)}${interrupt ? ` (interrupted: ${interrupt.slice(0, 70)})` : ''} | walled ${walled}; at ${p.floored()}; ${notes.slice(-2).join(' / ')} | lowest ${(low - y).toFixed(1)}; ${died ? 'died' : `health ${c.bot.health.toFixed(1)}`}`,
  };
}

/** Can the bot's eyes see this point (no full block in between)? */
function canSeeFrom(bot: Bot, target: Vec3): boolean {
  const eye = bot.entity.position.offset(0, 1.62, 0);
  const dist = eye.distanceTo(target);
  const hit = (bot.world as unknown as { raycast: (from: Vec3, dir: Vec3, range: number) => unknown }).raycast(eye, target.minus(eye).normalize(), dist);
  return !hit;
}

/** See ghast-target: when a live ghast shoots at the bot, by its height. */
async function ghastTarget(c: Ctx): Promise<Check> {
  const x = 7600;
  const y = 100;
  const z = 7600;
  const nether = (s: string) => cmd(`execute in minecraft:the_nether run ${s}`);
  nether(`forceload add ${x - 40} ${z - 40} ${x + 40} ${z + 40}`);
  for (let y0 = y - 26; y0 <= y + 22; y0 += 6) nether(`fill ${x - 36} ${y0} ${z - 36} ${x + 36} ${Math.min(y + 22, y0 + 5)} ${z + 36} air`);
  nether(`fill ${x - 2} ${y - 1} ${z - 2} ${x + 2} ${y - 1} ${z + 2} nether_bricks`);
  nether(`kill @e[type=!player,x=${x},y=${y},z=${z},distance=..70]`);
  for (const [slot, item] of [['head', 'golden_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
    cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
  }
  cmd(`give ${c.name} cooked_beef 16`);
  const moved = once(c.bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  nether(`tp ${c.name} ${x + 0.5} ${y} ${z + 0.5}`);
  await Promise.race([moved, sleep(5000)]);
  await waitFor(() => /nether/.test(String(c.bot.game?.dimension ?? '')), 10_000);
  await c.bot.waitForChunksToLoad();
  // Nothing of the fireballs that get through hurts it (the guard strikes most back).
  cmd(`effect give ${c.name} resistance 200 4 true`);
  cmd(`effect give ${c.name} fire_resistance 200 0 true`);
  cmd(`effect give ${c.name} slow_falling 200 0 true`);
  await sleep(1500);
  const gx = x + 30;
  let gy = y + 10;
  nether(`summon ghast ${gx} ${gy} ${z} {Invulnerable:1b,PersistenceRequired:1b}`);
  const hold = setInterval(() => nether(`tp @e[type=ghast,x=${x},y=${y},z=${z},distance=..80] ${gx} ${gy} ${z}`), 1000);
  const phases = [0, 0, 0];
  let phase = 0;
  let unflagged = 0;
  const shots: string[] = [];
  const client = (c.bot as unknown as { _client: { on: (ev: string, f: (p: { entityId: number; type: number; objectData?: number }) => void) => void; removeListener: (ev: string, f: unknown) => void } })._client;
  const onSpawn = (packet: { entityId: number; type: number; objectData?: number }) => {
    const name = (c.mcData.entities as Record<number, { name: string } | undefined>)[packet.type]?.name;
    if (name !== 'fireball' || !packet.objectData) return;
    const owner = c.bot.entities[packet.objectData];
    const shot = c.bot.entities[packet.entityId];
    if (!owner || owner.name !== 'ghast' || !shot || !aimedAt(shot.position, shot.velocity, c.bot.entity.position, 64)) return;
    phases[phase]!++;
    const flagged = c.reflexes.ghastSeenLevel(owner.id);
    if (!flagged) unflagged++;
    shots.push(`${phase + 1}:${Math.round(owner.position.y - c.bot.entity.position.y)}${flagged ? '' : '!'}`);
  };
  client.on('spawn_entity', onSpawn);
  try {
    await sleep(45_000);
    phase = 1;
    gy = y + 1;
    await sleep(25_000);
    phase = 2;
    gy = y + 10;
    await sleep(30_000);
  } finally {
    clearInterval(hold);
    client.removeListener('spawn_entity', onSpawn);
  }
  const struck = c.reflexes.fireballs.struck;
  const died = c.host.deaths.length > 0;
  nether(`kill @e[type=!player,x=${x},y=${y},z=${z},distance=..80]`);
  nether(`fill ${x - 2} ${y - 1} ${z - 2} ${x + 2} ${y - 1} ${z + 2} air`);
  nether(`forceload remove ${x - 40} ${z - 40} ${x + 40} ${z + 40}`);
  cmd(`effect clear ${c.name}`);
  return {
    ok: phases[0] === 0 && phases[1]! >= 1 && unflagged === 0 && !died,
    detail: `fireballs at the bot: ${phases[0]} with the ghast 10 above (45 s), ${phases[1]} with it 1 above (25 s), ${phases[2]} with it 10 above again (30 s); ${unflagged} from a ghast not seen level; shots (phase:height, ! not flagged) ${shots.join(' ') || 'none'}; struck back ${struck}; ${died ? 'died' : `health ${c.bot.health.toFixed(1)}`}`,
  };
}

/** The tower of tower-blaze, a ghast without AI at `at` from its top: walls for the perch that stay up (see tower-ghast). */
async function towerGhast(c: Ctx, at: [number, number, number], goneAfter?: number): Promise<Check> {
  const x = 7600;
  const y = 100;
  const z = 7600;
  const nether = (s: string) => cmd(`execute in minecraft:the_nether run ${s}`);
  nether(`forceload add ${x - 28} ${z - 28} ${x + 28} ${z + 28}`);
  nether(`fill ${x - 24} ${y - 27} ${z - 24} ${x + 24} ${y - 27} ${z + 24} lava`);
  for (let y0 = y - 26; y0 <= y + 12; y0 += 10) nether(`fill ${x - 24} ${y0} ${z - 24} ${x + 24} ${Math.min(y + 12, y0 + 9)} ${z + 24} air`);
  nether(`fill ${x} ${y - 26} ${z} ${x} ${y - 1} ${z} netherrack`);
  nether(`kill @e[type=!player,x=${x},y=${y},z=${z},distance=..60]`);
  for (const item of ['iron_sword', 'shield', 'netherrack 64', 'cooked_beef 16']) cmd(`give ${c.name} ${item}`);
  for (const [slot, item] of [['head', 'golden_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) {
    cmd(`item replace entity ${c.name} armor.${slot} with ${item}`);
  }
  await sleep(500);
  const moved = once(c.bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  nether(`tp ${c.name} ${x + 0.5} ${y} ${z + 0.5}`);
  await Promise.race([moved, sleep(5000)]);
  await waitFor(() => /nether/.test(String(c.bot.game?.dimension ?? '')), 10_000);
  await c.bot.waitForChunksToLoad();
  await sleep(1500);
  let low = c.bot.entity.position.y;
  const track = setInterval(() => (low = Math.min(low, c.bot.entity.position.y)), 50);
  nether(`summon ghast ${x + at[0]} ${y + at[1]} ${z + at[2]} {NoAI:1b}`);
  const walled = await waitFor(() => c.reflexes.sheltered?.type === 'box', 15_000);
  const t0 = Date.now();
  if (goneAfter !== undefined) {
    // The ghast gone (out of range, or killed) a while after the walls went up: they stay 20 s more.
    await sleep(goneAfter);
    nether(`kill @e[type=ghast,x=${x},y=${y},z=${z},distance=..60]`);
    await sleep(12_000);
  } else await sleep(45_000);
  // Up, and not being taken down: dig-out keeps the shelter while it digs the 14 blocks out.
  const sh = c.reflexes.sheltered;
  const cells = sh ? [sh.cover, ...[[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dz]) => sh.origin.offset(dx!, 1, dz!))] : [];
  const stillUp = sh?.type === 'box' && cells.every((p) => c.bot.blockAt(p)?.boundingBox === 'block');
  clearInterval(track);
  const died = c.host.deaths.length > 0;
  const perch = c.reflexes.history.some((h) => h.name === 'hide' && /perch/.test(h.reason));
  const notes = c.reflexes.history.map((h) => `${h.name}: ${(h.note ?? h.error ?? '').slice(0, 90)}`);
  const h1 = c.bot.health;
  nether(`kill @e[type=!player,x=${x},y=${y},z=${z},distance=..60]`);
  nether(`forceload remove ${x - 28} ${z - 28} ${x + 28} ${z + 28}`);
  return {
    ok: walled && perch && stillUp && !died && low > y - 4,
    detail: `${notes.slice(-6).join(' / ')} | walled ${walled} (for the perch ${perch}); walls up ${Math.round((Date.now() - t0) / 1000)} s later ${stillUp}; lowest ${(low - y).toFixed(1)} from the top; ${died ? 'died' : `health ${h1.toFixed(1)}`}`,
  };
}
