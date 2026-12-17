// mineBlock against a real server, no LLM: down a mine with no ore in sight, it branch-mines, as a
// player does, a tunnel on the way it faces that stops as soon as ore shows in the walls, and takes
// that ore. Ore inside the rock, which no player could see, it leaves be.
//
//   npm run test:branch-mine -- [--server-cmd server/cmd.txt] [--none]
//
// Builds a block of stone in the sky at x/z 6500 (y 150 to 172) with a pocket two blocks high at
// y 160 for the bot, facing east, and gives it a stone pickaxe. One iron ore is in the south wall of
// the tunnel-to-be, 9 blocks east; another is shut in the stone 5 east and 3 south, 2 blocks from
// that wall. Passes with raw iron from the first, the second still in the stone, in the call's 60 s.
// --none: no ore at all; passes when the call says it branch-mined and none showed.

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

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' }, none: { type: 'boolean', default: false } } });
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const C = 6500, Y = 160;
const WALL = { x: C + 9, y: Y, z: C + 1 };
const SHUT = { x: C + 5, y: Y, z: C + 3 };

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Ore${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`forceload add ${C - 8} ${C - 8} ${C + 40} ${C + 8}`);
  cmd(`fill ${C - 6} 150 ${C - 6} ${C + 36} 172 ${C + 6} stone`);
  cmd(`fill ${C} ${Y} ${C} ${C} ${Y + 1} ${C} air`);
  if (!values.none) {
    cmd(`setblock ${WALL.x} ${WALL.y} ${WALL.z} iron_ore`);
    cmd(`setblock ${SHUT.x} ${SHUT.y} ${SHUT.z} iron_ore`);
  }
  cmd(`kill @e[type=item,x=${C},y=${Y},z=${C},distance=..40]`);
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`give ${name} stone_pickaxe`);
  cmd(`give ${name} torch 8`);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  // Facing east (yaw -90): the way the first leg goes.
  cmd(`tp ${name} ${C + 0.5} ${Y} ${C + 0.5} -90 0`);
  await Promise.race([moved, sleep(5000)]);
  await bot.waitForChunksToLoad();
  await sleep(2000);
  const mine = new SkillRegistry().get('mineBlock')!;
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 60_000, log: (...a: unknown[]) => log.info(`  ${a.map(String).join(' ')}`) };
  const t0 = Date.now();
  const start = bot.entity.position.clone();
  let result: string;
  try {
    result = String(await mine.run(ctx, 'iron_ore', 1));
  } catch (err) {
    result = `threw: ${(err as Error).message}`;
  }
  const secs = Math.round((Date.now() - t0) / 1000);
  const iron = countItem(bot, 'raw_iron');
  const shut = bot.blockAt(new Vec3(SHUT.x, SHUT.y, SHUT.z))?.name;
  const ok = values.none ? iron === 0 && /branch-mined \d+ blocks/.test(result) : iron >= 1 && shut === 'iron_ore';
  log.info(`${ok ? 'PASS' : 'FAIL'} mineBlock('iron_ore') down a mine with none in sight${values.none ? ' and none there' : ''}: ${result.slice(0, 300)} | raw_iron ${iron}, ore shut in the stone ${values.none ? 'none placed' : shut === 'iron_ore' ? 'left be' : `now ${shut}`}, ${secs} s, ${Math.round(bot.entity.position.distanceTo(start))} blocks from the start at ${bot.entity.position.floored()}`);
  cmd(`forceload remove ${C - 8} ${C - 8} ${C + 40} ${C + 8}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
