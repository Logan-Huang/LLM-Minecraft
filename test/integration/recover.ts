// recoverItems against a real server, no LLM: the bot walks down its stairs into a mine, dies there
// with iron gear, respawns 72 blocks off on the surface and goes back for its things.
//
//   npm run test:recover -- [--server-cmd server/cmd.txt] [--mode sealed|valley|walled]
//
// Builds a block of stone in the sky (x 5880 to 5915, z 5890 to 5900, y 160 to 195) with a staircase
// from its west end down to a small room 29 blocks under the top, and a road east from the block to
// the respawn point. In a straight line the room is nearer the respawn than the stairs are: the way
// back is the bot's own trail, down the stairs it walked.
//
// sealed: the stairs filled back in with stone once it has died, and three oak logs standing at the
// end of the road; the bot comes back with nothing. Recording 42's bot died 26 blocks under the
// ground with its diamond pickaxe and iron gear and came back with no pickaxe: "Could not find a way
// to the death spot", and its things despawned.
//
// walled: the stairs and the rock round the room turned to bedrock once it has died, so that no way
// leads there. Side run 2's bot, its gear by a blaze spawner beyond lava, was stuck on the same spot
// 22 blocks short three times running; it should leave them after the third, not go on trying.
//
// valley: a pond at the foot of a hill (x 5880 to 5945, z 5925 to 5945, ground at y 180, the hill 10
// high), the respawn on top. The bot goes down to the pond by an old tunnel through the hill and dies
// in it; the tunnel is then filled in, and open stairs down the hill's side are the way back. Recording
// 49's bot drowned in a swamp pool 9 blocks below where it came back to life, went back along its
// trail through its old mine, dug 222 blocks in four calls, and its things despawned 36 blocks short.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import pathfinderPkg from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { deathSpot } from '../../src/bot/deathSpot.js';
import { inventoryCounts } from '../../src/bot/inventory.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { DeathTracker } from '../../src/reflex/deaths.js';
import { gotoGoal } from '../../src/skills/helpers.js';
import { SkillRegistry } from '../../src/skills/registry.js';
import type { SkillContext } from '../../src/skills/types.js';

const { goals } = pathfinderPkg;
const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' }, mode: { type: 'string', default: '' } } });
const SEALED = values.mode === 'sealed';
const VALLEY = values.mode === 'valley';
const WALLED = values.mode === 'walled';
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X0 = 5880, X1 = 5915, Z0 = 5890, Z1 = 5900, Z = 5895, TOP = 195;
const STEPS = 30; // step i: floor at y TOP - i, at x X0 + 3 + i
const ROOM = { x: X0 + 3 + STEPS - 1, y: TOP - STEPS + 2, z: Z }; // feet in the room
const SPAWN = { x: 5985, y: TOP + 1, z: Z };

function build(): void {
  cmd(`forceload add ${X0 - 8} ${Z0 - 8} ${SPAWN.x + 8} ${Z1 + 8}`);
  cmd(`fill ${X0} 160 ${Z0} ${X1} ${TOP} ${Z1} stone`);
  cmd(`fill ${X0 - 4} ${TOP + 1} ${Z0 - 4} ${SPAWN.x + 4} ${TOP + 5} ${Z1 + 4} air`);
  cmd(`fill ${X1 + 1} ${TOP} ${Z - 1} ${SPAWN.x + 2} ${TOP} ${Z + 1} stone`);
  for (let i = 0; i < STEPS; i++) {
    const x = X0 + 3 + i;
    cmd(`fill ${x} ${TOP + 1 - i} ${Z} ${x} ${TOP + 3 - i} ${Z} air`);
  }
  cmd(`fill ${ROOM.x} ${ROOM.y} ${Z - 1} ${ROOM.x + 2} ${ROOM.y + 2} ${Z + 1} air`);
  // Light in the room's ceiling, so that nothing spawns in it once the stairs are sealed and it is
  // dark: in one sealed run the iron pickaxe, chestplate and shield were gone when the bot got there.
  cmd(`setblock ${ROOM.x + 2} ${ROOM.y + 3} ${Z + 1} glowstone`);
  cmd(`kill @e[type=item,x=${(X0 + SPAWN.x) / 2},y=${TOP},z=${Z},distance=..80]`);
  // By day, with nothing hostile about: the reflexes are off here (a sealed run was shot dead by a
  // skeleton at night on its way back down).
  cmd('time set 1000');
  cmd(`kill @e[type=!player,type=!item,x=${(X0 + SPAWN.x) / 2},y=${TOP},z=${Z},distance=..100]`);
}

// The valley: ground at G, the hill from x HX east and up to HTOP, the tunnel along z TZ, the open
// stairs (cut once the bot has died) along z SZ - 1 to SZ + 1.
const V = { x0: 5880, x1: 5945, z0: 5925, z1: 5945 };
const G = 180, HX = 5915, HTOP = 190, TZ = 5928, SZ = 5935;
const POND = { x: 5885, z: 5935 };
const VSPAWN = { x: 5932, y: HTOP + 1, z: SZ };

function buildValley(): void {
  cmd(`forceload add ${V.x0 - 8} ${V.z0 - 8} ${V.x1 + 8} ${V.z1 + 8}`);
  cmd(`fill ${V.x0} ${G - 5} ${V.z0} ${V.x1} ${G} ${V.z1} stone`);
  cmd(`fill ${V.x0} ${G + 1} ${V.z0} ${V.x1} ${HTOP + 8} ${V.z1} air`);
  cmd(`fill ${HX} ${G + 1} ${V.z0} ${V.x1} ${HTOP} ${V.z1} stone`);
  cmd(`fill ${POND.x - 1} ${G - 1} ${POND.z - 1} ${POND.x + 1} ${G} ${POND.z + 1} water`);
  tunnel('air');
  cmd(`kill @e[type=item,x=${(V.x0 + V.x1) / 2},y=${G},z=${SZ},distance=..60]`);
  cmd('time set 1000');
  cmd(`kill @e[type=!player,type=!item,x=${(V.x0 + V.x1) / 2},y=${G},z=${SZ},distance=..80]`);
}

/** The old tunnel: stairs down westwards from the top of the hill, then a passage out at its foot. */
function tunnel(fill: string): void {
  for (let i = 0; i < 10; i++) cmd(`fill ${V.x1 - 6 - i} ${HTOP - i} ${TZ} ${V.x1 - 6 - i} ${HTOP + 2 - i} ${TZ} ${fill}`);
  cmd(`fill ${HX} ${G + 1} ${TZ} ${V.x1 - 16} ${G + 2} ${TZ} ${fill}`);
}

async function valley(): Promise<void> {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Val${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  const records: string[] = [];
  const tracker = new DeathTracker(bot, {
    turn: () => 0,
    record: (d) => records.push(`${d.cause} at ${d.position}, lost ${d.lost}`),
    note: (t) => log.info(`note → ${t}`),
    log: (t) => log.info(t),
  });
  cmd(`gamemode survival ${name}`);
  cmd(`gamerule keep_inventory false`);
  cmd(`gamerule keepInventory false`);
  buildValley();
  await sleep(2000);
  const ctx = (ms: number): SkillContext => ({ bot, mcData, signal: new AbortController().signal, deadline: Date.now() + ms, log: (m) => log.info(`  ${m}`) });
  cmd(`clear ${name}`);
  cmd(`spawnpoint ${name} ${VSPAWN.x} ${VSPAWN.y} ${VSPAWN.z}`);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${V.x1 - 3.5} ${HTOP + 1} ${TZ + 0.5}`);
  await Promise.race([moved, sleep(5000)]);
  for (const item of ['iron_pickaxe', 'iron_chestplate', 'shield', 'bucket', 'cobblestone 32', 'bread 5']) cmd(`give ${name} ${item}`);
  await bot.waitForChunksToLoad();
  await sleep(1500);

  // Down through the tunnel to the pond, leaving a trail: through it, not up out of it and over the
  // hill (noClimb), as recording 49's bot went by its own tunnels.
  for (const [x, y, z] of [[V.x1 - 15, G + 1, TZ], [HX - 2, G + 1, TZ], [POND.x, G - 1, POND.z]] as const) {
    await gotoGoal(ctx(40_000), new goals.GoalNear(x, y, z, 1), 30_000, { noClimb: true }).catch((e) => log.warn(`walk in to ${x} ${y} ${z}: ${(e as Error).message}`));
  }
  const inPond = bot.entity.position.distanceTo(new Vec3(POND.x + 0.5, G - 1, POND.z + 0.5)) < 2.5;
  log.info(`walked in: at ${bot.entity.position.floored()} (pond ${inPond ? 'reached' : 'NOT reached'})`);
  await sleep(1000);
  tracker.sample();

  const respawned = once(bot as unknown as NodeJS.EventEmitter, 'spawn');
  cmd(`kill ${name}`);
  await Promise.race([respawned, sleep(10_000)]);
  // The tunnel caved in; open stairs down the side of the hill; logs by the respawn, for a pickaxe.
  tunnel('stone');
  for (let i = 0; i < 10; i++) cmd(`fill ${HX + i} ${G + 1 + i} ${SZ - 1} ${HX + i} ${HTOP + 1} ${SZ + 1} air`);
  cmd(`fill ${VSPAWN.x + 3} ${HTOP + 1} ${VSPAWN.z + 3} ${VSPAWN.x + 3} ${HTOP + 3} ${VSPAWN.z + 3} oak_log`);
  await sleep(3000);
  const spot = deathSpot(bot);
  log.info(`respawned at ${bot.entity.position.floored()}; death: ${records.join(' / ') || 'not recorded'}; spot ${spot?.pos.floored()} surface ${spot?.surface ?? '-'}`);

  let dug = 0;
  const onDug = (): void => {
    dug++;
  };
  bot.on('diggingCompleted', onDug);
  const t0 = Date.now();
  const recover = new SkillRegistry().get('recoverItems')!;
  const results: string[] = [];
  for (let call = 0; call < 4 && deathSpot(bot); call++) {
    try {
      results.push(String(await recover.run(ctx(90_000))));
    } catch (err) {
      results.push(`threw: ${(err as Error).message}`);
      break;
    }
    log.info(`recoverItems #${call + 1}: ${results.at(-1)}`);
    if (!/call recoverItems\(\) again/.test(results.at(-1)!)) break;
  }
  bot.off('diggingCompleted', onDug);
  const secs = Math.round((Date.now() - t0) / 1000);
  const have = inventoryCounts(bot);
  const back = ['iron_pickaxe', 'iron_chestplate', 'shield', 'bucket'].filter((n) => (have[n] ?? 0) > 0 || bot.inventory.slots.some((s) => s?.name === n));
  const ok = inPond && back.length >= 3 && results.length === 1 && /picked up/.test(results[0]!) && dug <= 6;
  log.info(`${ok ? 'PASS' : 'FAIL'} recoverItems (valley): ${secs} s, ${results.length} calls, ${dug} blocks dug | ${results.join(' | ')} | got back ${back.join(', ') || 'nothing'}`);
  cmd(`kill @e[type=item,x=${(V.x0 + V.x1) / 2},y=${G},z=${SZ},distance=..60]`);
  // The logs, which the sealed mode's bot (its own logs 55 blocks off) once walked for.
  cmd(`fill ${VSPAWN.x + 3} ${HTOP + 1} ${VSPAWN.z + 3} ${VSPAWN.x + 3} ${HTOP + 3} ${VSPAWN.z + 3} air`);
  cmd(`forceload remove ${V.x0 - 8} ${V.z0 - 8} ${V.x1 + 8} ${V.z1 + 8}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

/** No way to the room: calls until the bot leaves the items, counting those that found no way there. */
async function walledCalls(bot: import('mineflayer').Bot, ctx: (ms: number) => SkillContext, inRoom: boolean): Promise<void> {
  const recover = new SkillRegistry().get('recoverItems')!;
  const results: string[] = [];
  let died = false;
  bot.once('death', () => {
    died = true;
  });
  for (let call = 0; call < 6 && deathSpot(bot); call++) {
    try {
      results.push(String(await recover.run(ctx(90_000))));
    } catch (err) {
      results.push(`threw: ${(err as Error).message}`);
    }
    log.info(`recoverItems #${call + 1}: ${results.at(-1)}`);
  }
  const noWay = results.filter((r) => /Could not find a way/.test(r)).length;
  const ok = inRoom && !died && !deathSpot(bot) && noWay === 3 && /for the third time[^|]*left the items/.test(results.at(-1)!);
  log.info(`${ok ? 'PASS' : 'FAIL'} recoverItems (walled): ${results.length} calls, ${noWay} found no way, spot ${deathSpot(bot) ? 'still kept' : 'left'}${died ? ', DIED' : ''} | ${results.join(' | ')}`);
  cmd(`fill ${X0} 160 ${Z0} ${X1} ${TOP} ${Z1} stone replace bedrock`);
  cmd(`kill @e[type=item,x=${(X0 + SPAWN.x) / 2},y=${TOP},z=${Z},distance=..80]`);
  cmd(`forceload remove ${X0 - 8} ${Z0 - 8} ${SPAWN.x + 8} ${Z1 + 8}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

async function main() {
  if (VALLEY) return valley();
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Back${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  const records: string[] = [];
  const tracker = new DeathTracker(bot, {
    turn: () => 0,
    record: (d) => records.push(`${d.cause} at ${d.position}, lost ${d.lost}`),
    note: (t) => log.info(`note → ${t}`),
    log: (t) => log.info(t),
  });
  void tracker;
  cmd(`gamemode survival ${name}`);
  cmd(`gamerule keep_inventory false`);
  cmd(`gamerule keepInventory false`);
  build();
  await sleep(2000);
  const tp = async (x: number, y: number, z: number) => {
    const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
    cmd(`tp ${name} ${x + 0.5} ${y} ${z + 0.5}`);
    await Promise.race([moved, sleep(5000)]);
    await sleep(500);
  };
  const ctx = (ms: number): SkillContext => ({ bot, mcData, signal: new AbortController().signal, deadline: Date.now() + ms, log: (m) => log.info(`  ${m}`) });

  // Into the mine with its gear, down the stairs, leaving a trail.
  cmd(`clear ${name}`);
  cmd(`spawnpoint ${name} ${SPAWN.x} ${SPAWN.y} ${SPAWN.z}`);
  await tp(X0 + 2, TOP + 1, Z);
  for (const item of ['iron_pickaxe', 'iron_chestplate', 'shield', 'bucket', 'cobblestone 32', 'bread 5']) cmd(`give ${name} ${item}`);
  await bot.waitForChunksToLoad();
  await sleep(1500);
  const carried = inventoryCounts(bot);
  await gotoGoal(ctx(60_000), new goals.GoalBlock(ROOM.x + 1, ROOM.y, ROOM.z), 50_000, { noClimb: true }).catch((e) => log.warn(`walk in: ${(e as Error).message}`));
  const inRoom = bot.entity.position.distanceTo(new Vec3(ROOM.x + 1.5, ROOM.y, ROOM.z + 0.5)) < 3;
  log.info(`walked in: at ${bot.entity.position.floored()} (room ${inRoom ? 'reached' : 'NOT reached'}), carrying ${Object.keys(carried).length} kinds`);
  await sleep(1000);

  // Dies there; respawns on the road, 72 blocks east and 29 up.
  const respawned = once(bot as unknown as NodeJS.EventEmitter, 'spawn');
  cmd(`kill ${name}`);
  await Promise.race([respawned, sleep(10_000)]);
  await sleep(3000);
  log.info(`respawned at ${bot.entity.position.floored()}; death: ${records.join(' / ') || 'not recorded'}; spot ${deathSpot(bot)?.pos.floored()}`);
  if (SEALED) {
    for (let i = 0; i < STEPS; i++) cmd(`fill ${X0 + 3 + i} ${TOP + 1 - i} ${Z} ${X0 + 3 + i} ${TOP + 3 - i} ${Z} stone`);
    cmd(`fill ${SPAWN.x + 2} ${TOP + 1} ${Z} ${SPAWN.x + 2} ${TOP + 3} ${Z} oak_log`);
    await sleep(1000);
  }
  if (WALLED) {
    for (let i = 0; i < STEPS; i++) cmd(`fill ${X0 + 3 + i} ${TOP + 1 - i} ${Z} ${X0 + 3 + i} ${TOP + 3 - i} ${Z} bedrock`);
    cmd(`fill ${X0} 160 ${Z0} ${X1} ${TOP} ${Z1} bedrock replace stone`);
    await sleep(1000);
    return walledCalls(bot, ctx, inRoom);
  }

  const recover = new SkillRegistry().get('recoverItems')!;
  const results: string[] = [];
  for (let call = 0; call < (SEALED ? 5 : 4) && deathSpot(bot); call++) {
    try {
      results.push(String(await recover.run(ctx(90_000))));
    } catch (err) {
      results.push(`threw: ${(err as Error).message}`);
      break;
    }
    log.info(`recoverItems #${call + 1}: ${results.at(-1)}`);
    if (!/call recoverItems\(\) again/.test(results.at(-1)!)) break;
  }
  const have = inventoryCounts(bot);
  const back = ['iron_pickaxe', 'iron_chestplate', 'shield', 'bucket'].filter((n) => (have[n] ?? 0) > 0 || bot.inventory.slots.some((s) => s?.name === n));
  const ok = inRoom && back.length >= 3 && results.some((r) => /picked up/.test(r));
  log.info(`${ok ? 'PASS' : 'FAIL'} recoverItems: ${results.join(' | ')} | got back ${back.join(', ') || 'nothing'}`);
  cmd(`kill @e[type=item,x=${(X0 + SPAWN.x) / 2},y=${TOP},z=${Z},distance=..80]`);
  if (SEALED) cmd(`fill ${SPAWN.x - 4} ${TOP + 1} ${Z - 4} ${SPAWN.x + 4} ${TOP + 5} ${Z + 4} air`);
  cmd(`forceload remove ${X0 - 8} ${Z0 - 8} ${SPAWN.x + 8} ${Z1 + 8}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
