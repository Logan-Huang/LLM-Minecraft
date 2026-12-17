// digTowards against a real server, no LLM: iron ore in the floor of a cave in solid stone, 8 blocks
// east, 3 south and 3 down from the bot (until the code of 17 December it was shut in the stone, with
// no cave: mineBlock now takes only ore in sight, so the bot has to see it when it gets there). It mines a way there (tunnel steps across, stair steps down) until the ore
// is within reach, then mineBlock takes it. The fallback mineBlock uses when a walk to a block close
// by times out (run 18 gave up on iron 7 blocks off, twice, after 30 s each).
//
//   npm run test:dig-towards -- [--server-cmd server/cmd.txt]
//
// Builds a block of stone in the sky at x/z 6400 (y 150 to 190) and gives the bot a stone pickaxe.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { countItem } from '../../src/bot/inventory.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { digTowards } from '../../src/skills/progression.js';
import { SkillRegistry } from '../../src/skills/registry.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' } } });
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const C = 6400, TOP = 190, ORE = new Vec3(C + 8, TOP - 2, C + 3);

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Dig${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`forceload add ${C - 12} ${C - 12} ${C + 12} ${C + 12}`);
  cmd(`fill ${C - 10} 150 ${C - 10} ${C + 10} 170 ${C + 10} stone`);
  cmd(`fill ${C - 10} 171 ${C - 10} ${C + 10} ${TOP} ${C + 10} stone`);
  cmd(`fill ${C - 10} ${TOP + 1} ${C - 10} ${C + 10} ${TOP + 4} ${C + 10} stone`);
  // A 1x2 pocket for the bot, sealed all round.
  cmd(`fill ${C} ${TOP + 1} ${C} ${C} ${TOP + 2} ${C} air`);
  cmd(`fill ${ORE.x - 2} ${ORE.y + 1} ${ORE.z - 2} ${ORE.x + 2} ${ORE.y + 3} ${ORE.z + 2} air`);
  cmd(`setblock ${ORE.x} ${ORE.y} ${ORE.z} iron_ore`);
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`give ${name} stone_pickaxe`);
  cmd(`give ${name} torch 8`);
  cmd(`give ${name} cobblestone 16`);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${C + 0.5} ${TOP + 1} ${C + 0.5}`);
  await Promise.race([moved, sleep(5000)]);
  await bot.waitForChunksToLoad();
  await sleep(2000);
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 90_000, log: (...a: unknown[]) => log.info(`  ${a.map(String).join(' ')}`) };
  const t0 = Date.now();
  let there = false;
  let result = '';
  try {
    there = await digTowards(ctx, ORE, 50_000);
    const secs = Math.round((Date.now() - t0) / 1000);
    result = `${there ? 'within reach' : 'not there'} after ${secs} s at ${bot.entity.position.floored()}`;
    if (there) result += `; ${String(await new SkillRegistry().get('mineBlock')!.run(ctx, 'iron_ore', 1))}`;
  } catch (err) {
    result += ` threw: ${(err as Error).message}`;
  }
  const iron = countItem(bot, 'raw_iron');
  const ok = there && iron >= 1;
  log.info(`${ok ? 'PASS' : 'FAIL'} digTowards(iron_ore 8 east, 3 south, 3 down): ${result} | raw_iron ${iron}, ${Math.round((Date.now() - t0) / 1000)} s`);
  cmd(`forceload remove ${C - 12} ${C - 12} ${C + 12} ${C + 12}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
