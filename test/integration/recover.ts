// recoverItems against a real server, no LLM: the bot walks down its stairs into a mine, dies there
// with iron gear, respawns 72 blocks off on the surface and goes back for its things.
//
//   npm run test:recover -- [--server-cmd server/cmd.txt] [--mode sealed]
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

async function main() {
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
  await gotoGoal(ctx(60_000), new goals.GoalBlock(ROOM.x + 1, ROOM.y, ROOM.z), 50_000).catch((e) => log.warn(`walk in: ${(e as Error).message}`));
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
