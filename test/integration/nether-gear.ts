// Gear dropped in the Nether, against a real server, no LLM: the bot goes through a portal with a
// diamond pickaxe and iron armour, dies 13 blocks from the portal on the Nether side, respawns in the
// Overworld by the portal there, and waits 6 minutes, longer than dropped items last. Then
// recoverItems() goes back through the portal for them. Items age only in ticking chunks, so with
// nobody in the Nether they are still there (recording 40 called them despawned and started over).
//
//   npm run test:nether-gear -- [--server-cmd server/cmd.txt] [--wait-min 6]
//
// Builds a glass platform in the Overworld sky at x 6990 to 7012, z 6994 to 7016, y 100, with a lit
// portal at x 7000 to 7003, z 7000, and a hollow glass box in the Nether at x 866 to 892, z 866 to
// 884, y 100 to 106 (nothing spawns on glass) with the portal it links to at x 874 to 877, z 875.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import pathfinderPkg from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import * as deathSpots from '../../src/bot/deathSpot.js';
import { inventoryCounts } from '../../src/bot/inventory.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { DeathTracker } from '../../src/reflex/deaths.js';
import { gotoGoal } from '../../src/skills/helpers.js';
import { enterPortal } from '../../src/skills/progression.js';
import { SkillRegistry } from '../../src/skills/registry.js';
import type { SkillContext } from '../../src/skills/types.js';

const { goals } = pathfinderPkg;
const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' }, 'wait-min': { type: 'string', default: '6' } } });
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const waitMs = Number(values['wait-min']) * 60_000;
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const nether = (c: string) => cmd(`execute in minecraft:the_nether run ${c}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const SPAWN = { x: 7001, y: 101, z: 7012 };
const DEATH = { x: 888, y: 101, z: 880 };
const GEAR = ['diamond_pickaxe', 'iron_chestplate', 'shield', 'water_bucket', 'flint_and_steel'];

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Gear${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  const records: string[] = [];
  const notes: string[] = [];
  new DeathTracker(bot, {
    turn: () => 0,
    record: (d) => records.push(`${d.cause} at ${d.position}, lost ${d.lost}`),
    note: (t) => notes.push(t),
    log: (t) => log.info(t),
  });
  // The reflex layer brings the items' age up to date every tick (code before this had no such thing).
  const age = (deathSpots as Record<string, unknown>).ageDeathSpot as ((b: typeof bot) => void) | undefined;
  const ager = setInterval(() => age?.(bot), 250);
  cmd(`gamemode survival ${name}`);
  cmd(`gamerule keep_inventory false`);
  cmd(`time set day`);
  // The Overworld side.
  cmd(`forceload add 6984 6984 7020 7020`);
  cmd(`fill 6990 100 6994 7012 108 7016 air`);
  cmd(`fill 6990 100 6994 7012 100 7016 glass`);
  cmd(`fill 7000 100 7000 7003 104 7000 obsidian`);
  cmd(`fill 7001 101 7000 7002 103 7000 nether_portal[axis=x]`);
  // The Nether side: a glass box with the portal the Overworld one links to (7001 / 8 = 875).
  nether(`forceload add 860 860 900 900`);
  await sleep(3000);
  nether(`fill 866 100 866 892 106 884 glass hollow`);
  nether(`fill 874 100 875 877 104 875 obsidian`);
  nether(`fill 875 101 875 876 103 875 nether_portal[axis=x]`);
  nether(`kill @e[type=item,x=880,y=102,z=875,distance=..40]`);
  await sleep(2000);
  // Forced chunks tick: let the Nether ones go before anything drops there.
  nether(`forceload remove 860 860 900 900`);
  cmd(`spawnpoint ${name} ${SPAWN.x} ${SPAWN.y} ${SPAWN.z}`);
  cmd(`clear ${name}`);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} 7001.5 101 7004.5`);
  await Promise.race([moved, sleep(5000)]);
  for (const item of [...GEAR, 'cobblestone 32', 'bread 5']) cmd(`give ${name} ${item}`);
  await bot.waitForChunksToLoad();
  await sleep(2000);
  const ctx = (ms: number): SkillContext => ({ bot, mcData, signal: new AbortController().signal, deadline: Date.now() + ms, log: (m) => log.info(`  ${m}`) });

  // Through the portal, 13 blocks on, and dies there.
  log.info(await enterPortal(ctx(45_000)).catch((e) => `enterPortal threw: ${(e as Error).message}`));
  const inNether = String(bot.game.dimension).includes('nether');
  await gotoGoal(ctx(30_000), new goals.GoalBlock(DEATH.x, DEATH.y, DEATH.z), 25_000).catch((e) => log.warn(`walk on: ${(e as Error).message}`));
  const there = bot.entity.position.distanceTo(new Vec3(DEATH.x + 0.5, DEATH.y, DEATH.z + 0.5)) < 3;
  log.info(`in the Nether: ${inNether}, at ${bot.entity.position.floored()} (${there ? 'there' : 'NOT there'})`);
  const respawned = once(bot as unknown as NodeJS.EventEmitter, 'spawn');
  cmd(`kill ${name}`);
  await Promise.race([respawned, sleep(10_000)]);
  await sleep(3000);
  log.info(`respawned in ${bot.game.dimension} at ${bot.entity.position.floored()}; death: ${records.join(' / ') || 'not recorded'}`);
  log.info(`death note: ${notes.at(-1) ?? 'none'}`);

  // Longer than dropped items last, in the Overworld.
  const t0 = Date.now();
  while (Date.now() - t0 < waitMs) {
    await sleep(60_000);
    log.info(`waited ${Math.round((Date.now() - t0) / 60_000)} min in ${bot.game.dimension}; death spot ${deathSpots.deathSpot(bot) ? 'kept' : 'gone'}`);
  }

  const recover = new SkillRegistry().get('recoverItems')!;
  const results: string[] = [];
  for (let call = 0; call < 4 && deathSpots.deathSpot(bot); call++) {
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
  const back = GEAR.filter((n) => (have[n] ?? 0) > 0 || bot.inventory.slots.some((s) => s?.name === n));
  const ok = inNether && there && back.includes('diamond_pickaxe') && back.length >= 4;
  log.info(`${ok ? 'PASS' : 'FAIL'} nether gear after ${Math.round(waitMs / 60_000)} min away: ${results.join(' | ')} | got back ${back.join(', ') || 'nothing'}`);
  clearInterval(ager);
  nether(`kill @e[type=item,x=880,y=102,z=875,distance=..40]`);
  cmd(`forceload remove 6984 6984 7020 7020`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
