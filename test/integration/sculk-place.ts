// A block put down where sculk vein lies, against a real server, no LLM. Recording 75's bot, looking
// for lava in the deep dark at y 7, had a digDown stair step and a tunnel step refused 9 times in
// 18 turns: "Cannot place at (-301, 6, 822): occupied by sculk_vein". Sculk vein is a thin
// growth on a block's face, like glow lichen: the game puts a placed block in its cell, as it does
// for glow lichen, and the bot's list of cells a block can go into left it out.
//
//   npm run test:sculk-place -- [--server-cmd server/cmd.txt]
//
// At y 150 over x/z 7900: a stone floor 9 by 9, the bot in the middle with 8 cobblestone, and sculk
// vein lying on the floor in the three cells east, south and west of it. It puts a cobblestone into
// each (placeAt). It passes when all three cells hold cobblestone.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { placeAt } from '../../src/skills/base.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' } } });
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const C = 7900, Y = 150;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Scu${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`forceload add ${C - 8} ${C - 8} ${C + 8} ${C + 8}`);
  cmd(`fill ${C - 6} ${Y - 2} ${C - 6} ${C + 6} ${Y + 4} ${C + 6} air`);
  cmd(`fill ${C - 4} ${Y - 1} ${C - 4} ${C + 4} ${Y - 1} ${C + 4} stone`);
  const cells = [new Vec3(C + 1, Y, C), new Vec3(C, Y, C + 1), new Vec3(C - 1, Y, C)];
  for (const c of cells) cmd(`setblock ${c.x} ${c.y} ${c.z} sculk_vein[down=true]`);
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`give ${name} cobblestone 8`);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${C + 0.5} ${Y} ${C + 0.5}`);
  await Promise.race([moved, sleep(5000)]);
  await bot.waitForChunksToLoad();
  await sleep(2000);
  log.info(`  the cells beside the bot hold ${cells.map((c) => bot.blockAt(c)?.name ?? '?').join(', ')}`);
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 60_000, log: (...a: unknown[]) => log.info(`  ${a.map(String).join(' ')}`) };
  const results: string[] = [];
  for (const c of cells) {
    try {
      results.push(await placeAt(ctx, 'cobblestone', c));
    } catch (err) {
      results.push(`threw: ${(err as Error).message}`);
    }
  }
  await sleep(1000);
  const now = cells.map((c) => bot.blockAt(c)?.name ?? '?');
  const ok = now.every((n) => n === 'cobblestone');
  log.info(`${ok ? 'PASS' : 'FAIL'} a block where sculk vein lies: ${results.join(' / ')} | the cells now hold ${now.join(', ')}`);
  cmd(`forceload remove ${C - 8} ${C - 8} ${C + 8} ${C + 8}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
