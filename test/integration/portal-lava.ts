// Back to a Nether portal across a lava lake, against a real server, no LLM: enterPortal() called from
// a spit of land in a lava lake, the portal on the far shore 14 blocks across and 12 along, open air
// between with the lava's surface two blocks under the floor. Recording 71's bot, back for food, came
// to such a spit 16 blocks from its portal (the lava sea at y 31, the floor at y 33) and spent three
// turns there, each ending "Could not get into the portal: no time left": every leg toward the
// portal stopped at "lava ahead", as tunnels lay no bridge over a drop that ends in lava.
//
//   npx tsx test/integration/portal-lava.ts [--server-cmd server/cmd.txt] [--calls 1] [--blocks 64] [--ghast]
//
// --calls: enterPortal calls, 58 s each, as an agent's turns (stops once through). --blocks:
// netherrack carried. --ghast: a ghast held still (no AI) 19 blocks off over the lake, in sight: the
// bot should then build no bridge out over the lava (a fireball would knock it in). A run passes only
// with no tick spent in lava and no health lost.
//
// In the Nether at x -2900, z 2900: a netherrack basin with lava at y 58 (the floor y 60, so air at 59
// and 60 between the shores); the spit x -2900 to -2892, z 2892 to 2900; the far shore x -2918 to
// -2906, z 2906 to 2918, with the portal (two wide, three high, axis z, lit) at x -2912.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { enterPortal } from '../../src/skills/progression.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({
  options: {
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    calls: { type: 'string', default: '1' },
    blocks: { type: 'string', default: '64' },
    ghast: { type: 'boolean', default: false },
  },
});
const CALLS = Number(values.calls);
const BLOCKS = Number(values.blocks);
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const nether = (c: string) => cmd(`execute in minecraft:the_nether run ${c}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = -2900, Z = 2900, F = 60, PX = X - 12;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Lava${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(values.ghast ? 'difficulty easy' : 'difficulty peaceful');
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`effect give ${name} slow_falling 30 0 true`);
  cmd(`effect give ${name} fire_resistance 30 0 true`);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  nether(`tp ${name} ${X + 3} ${F + 20} ${Z - 3}`);
  await Promise.race([moved, sleep(15_000)]);
  await bot.waitForChunksToLoad();
  await sleep(3000);
  nether(`kill @e[type=!player,x=${X},y=${F},z=${Z},distance=..80]`);
  const box = `${X - 22} ${F - 3} ${Z - 12} ${X + 12} ${F + 14} ${Z + 22}`;
  nether(`fill ${box} air`);
  nether(`fill ${X - 22} ${F - 3} ${Z - 12} ${X + 12} ${F - 2} ${Z + 22} netherrack`);
  nether(`fill ${X - 21} ${F - 2} ${Z - 11} ${X + 11} ${F - 2} ${Z + 21} lava`);
  nether(`fill ${X} ${F - 2} ${Z - 8} ${X + 8} ${F} ${Z} netherrack`);
  nether(`fill ${X - 18} ${F - 2} ${Z + 6} ${X - 6} ${F} ${Z + 18} netherrack`);
  nether(`fill ${PX} ${F} ${Z + 9} ${PX} ${F + 4} ${Z + 12} obsidian`);
  nether(`fill ${PX} ${F + 1} ${Z + 10} ${PX} ${F + 3} ${Z + 11} nether_portal[axis=z]`);
  await sleep(1500);
  nether(`tp ${name} ${X + 2.5} ${F + 1} ${Z - 1.5}`);
  await sleep(2000);
  cmd(`effect clear ${name}`);
  cmd(`give ${name} diamond_pickaxe`);
  if (BLOCKS > 0) cmd(`give ${name} netherrack ${BLOCKS}`);
  // Inside the cleared box (a ghast summoned in the rock round it suffocates within seconds).
  if (values.ghast) nether(`summon ghast ${X - 14} ${F + 8} ${Z - 6} {NoAI:1b,PersistenceRequired:1b}`);
  await sleep(2000);
  const f = bot.entity.position;
  const portals = bot.findBlocks({ matching: mcData.blocksByName.nether_portal!.id, maxDistance: 32, count: 16 }).length;
  const ghastList = () =>
    Object.values(bot.entities)
      .filter((e) => e.name === 'ghast')
      .map((e) => `(${e.position.x.toFixed(1)}, ${e.position.y.toFixed(1)}, ${e.position.z.toFixed(1)}) ${e.position.distanceTo(bot.entity.position).toFixed(1)} off`)
      .join(', ');
  const ghasts = Object.values(bot.entities).filter((e) => e.name === 'ghast').length;
  if (ghasts) log.info(`ghasts: ${ghastList()}`);
  const probe = setInterval(() => log.debug(`ghasts now: ${ghastList() || 'none'}`), 3000);
  log.info(`at ${f.x.toFixed(2)}, ${f.y.toFixed(2)}, ${f.z.toFixed(2)} on ${bot.blockAt(f.floored().offset(0, -1, 0))?.name}; ${portals} portal blocks in sight; ${BLOCKS} netherrack; ${ghasts} ghast(s) about`);
  const hp0 = bot.health;
  let low = hp0;
  // Fire resistance (30 s) keeps a failing run from burning to death, so time in lava is counted.
  let lavaTicks = 0;
  bot.on('physicsTick', () => {
    if ((bot.entity as unknown as { isInLava?: boolean }).isInLava) lavaTicks++;
  });
  bot.on('health', () => {
    low = Math.min(low, bot.health);
  });
  const t0 = Date.now();
  let res = '';
  let err = '';
  let calls = 0;
  for (let i = 0; i < CALLS; i++) {
    calls++;
    const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 58_000, log: (m) => log.info(`  ${m}`) };
    try {
      res = await enterPortal(ctx);
      err = '';
    } catch (e) {
      err = (e as Error).message;
    }
    if (!String(bot.game.dimension).includes('nether')) break;
  }
  clearInterval(probe);
  const p = bot.entity.position;
  const dim = String(bot.game.dimension).replace('minecraft:', '');
  const through = !dim.includes('nether');
  const used = BLOCKS - bot.inventory.items().filter((it) => it.name === 'netherrack').reduce((n, it) => n + it.count, 0);
  const ok = (values.ghast ? !through && ghastList() !== '' : through) && low >= hp0 && lavaTicks === 0;
  log.info(
    `${ok ? 'PASS' : 'FAIL'} portal-lava${values.ghast ? ' (ghast)' : ''}: ${through ? 'through' : 'not through'} after ${calls} call(s) in ${((Date.now() - t0) / 1000).toFixed(1)} s, now in ${dim} at ${p.x.toFixed(1)}, ${p.y.toFixed(2)}, ${p.z.toFixed(1)}, netherrack used ${used}, lowest health ${low} of ${hp0}, ${lavaTicks} ticks in lava${err ? `, threw: ${err}` : `: ${res}`}`,
  );
  nether(`kill @e[type=ghast,x=${X},y=${F},z=${Z},distance=..80]`);
  nether(`fill ${box} air`);
  cmd('difficulty easy');
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
