// Casting obsidian where the only spot for the mould is a pit a block below the floor, against a real
// server, no LLM (recording 50): the bot came back to its mould with a full bucket, dropping a block
// into the stand, and poured on arriving, still in the air. The look was worked out from the eye up
// there and the server followed it from the eye on the ground, lower down, where the line met the
// stand's own floor: the lava went in at the bot's feet (health 20 to 9).
//
//   npm run test:obsidian-cast -- [--server-cmd server/cmd.txt] [--n 3]
//
// At y 150 over x/z 7400: a room 13 by 9 with an obsidian floor and walls (no mould in those: too
// hard to dig). The only rock that is not obsidian is one block of stone in the floor beside a
// one-block pit at the west end, and the rock under the floor: so the only mould is the pit, one
// block down, with its notch to the west. A pool of 9 lava sources in the floor at the east end.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { countItem } from '../../src/bot/inventory.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { SkillRegistry } from '../../src/skills/registry.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' }, n: { type: 'string', default: '3' } } });
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = 7400, Y = 150, Z = 7400;
const want = Math.max(1, Number(values.n) || 3);

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Cast${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  const r = (x: number, y: number, z: number) => `${X + x} ${Y + y} ${Z + z}`;
  cmd(`forceload add ${X - 8} ${Z - 8} ${X + 24} ${Z + 20}`);
  cmd(`fill ${r(-2, -6, -2)} ${r(16, 8, 12)} air`);
  cmd(`fill ${r(0, -4, 0)} ${r(14, -1, 10)} stone`);
  cmd(`fill ${r(0, 0, 0)} ${r(14, 3, 10)} obsidian`);
  cmd(`fill ${r(1, 1, 1)} ${r(13, 3, 9)} air`);
  // The pit, a block below the floor: the stand. The one block of stone beside it, west, away from
  // the lava: the notch. So the bot comes back from the lava over the obsidian east of the pit and
  // drops straight into it, as recording 50's did.
  cmd(`setblock ${r(3, 0, 5)} air`);
  cmd(`setblock ${r(2, 0, 5)} stone`);
  cmd(`fill ${r(9, 0, 4)} ${r(11, 0, 6)} lava`);
  cmd(`kill @e[type=item,x=${X},y=${Y},z=${Z},distance=..40]`);
  cmd('time set day');
  cmd(`gamemode survival ${name}`);
  await sleep(1500);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${X + 7.5} ${Y + 1} ${Z + 5.5} 90 0`);
  await Promise.race([moved, sleep(5000)]);
  await sleep(2000);
  cmd(`clear ${name}`);
  cmd(`effect clear ${name}`);
  await sleep(300);
  for (const [item, n] of [['diamond_pickaxe', 1], ['water_bucket', 1], ['bucket', 1], ['cooked_porkchop', 8]] as const) cmd(`give ${name} ${item} ${n}`);
  await sleep(1500);
  const lava = mcData.blocksByName.lava!.id;
  const sources = bot.findBlocks({ matching: lava, maxDistance: 32, count: 20 }).length;
  const skill = new SkillRegistry().get('makeObsidian')!;
  const ac = new AbortController();
  const ctx: SkillContext = { bot, mcData, signal: ac.signal, deadline: Date.now() + 40_000 + want * 35_000, log: (m) => log.info(`  ${m}`) };
  const trail: string[] = [];
  let burnt = '';
  let low = bot.health;
  const watch = setInterval(() => {
    const p = bot.entity.position;
    const c = `${Math.floor(p.x) - X},${Math.floor(p.y) - Y},${Math.floor(p.z) - Z}`;
    if (trail.at(-1) !== c) trail.push(c);
    low = Math.min(low, bot.health);
    // Any of the cells the bot's body is in.
    for (const dx of [-0.3, 0.3]) for (const dz of [-0.3, 0.3]) for (const dy of [0.1, 1.5]) {
      if (!burnt && bot.blockAt(p.offset(dx, dy, dz))?.name === 'lava') {
        burnt = `lava at ${c} (health ${bot.health.toFixed(0)})`;
        ac.abort(new Error('in lava'));
      }
    }
  }, 50);
  const t0 = Date.now();
  let result: string;
  try {
    result = String(await skill.run(ctx, want));
  } catch (err) {
    result = `threw: ${(err as Error).message}`;
  }
  clearInterval(watch);
  if (burnt) {
    cmd(`tp ${name} ${X + 7.5} ${Y + 1} ${Z + 2.5}`);
    await sleep(1000);
  }
  const made = countItem(bot, 'obsidian');
  log.info(`  trail (x, y, z from x/z 7400, y 150): ${trail.slice(0, 60).join(' ')}`);
  const ok = sources >= 9 && !burnt && made >= want && low >= 19;
  log.info(`${ok ? 'PASS' : 'FAIL'} a mould in a pit a block down: ${result} | ${made}/${want} obsidian, ${burnt || 'never in lava'}, lowest health ${low.toFixed(0)}, ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  cmd(`clear ${name}`);
  cmd(`forceload remove ${X - 8} ${Z - 8} ${X + 24} ${Z + 20}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
