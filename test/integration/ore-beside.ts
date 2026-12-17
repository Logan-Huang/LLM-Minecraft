// mineBlock against a real server, no LLM: a coal ore 4 blocks down and 2 across from where the bot
// stands, in dirt, at the bottom of a hole 3 deep and 2 long beside it (in sight from the rim, out of
// reach; one right under the rim is not: the line from the eyes goes through the corner of the block
// under the bot's feet).
// The way to it is down, into the hole or through the dirt under the bot's feet. Side run 13's bot
// dropped into the cell beside such an ore, put a block back in it to stand on, dug it out again,
// and went on so for the whole walk, twice. (Until the code of 17 December the coal was 2 down,
// shut in the dirt with no hole: the bot found it through the dirt. Ore is now looked for only in
// sight.)
//
//   npm run test:ore-beside -- [--server-cmd server/cmd.txt] [--runs 3]
//
// Builds a block of dirt in the sky at x/z 6300 (y 150 to 170) with one coal ore at y 167, 2 blocks
// east of the bot's column, the hole over it and the cell west of that, and gives the bot a stone pickaxe and 16 dirt. Passes with coal in 20 s.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { createAgentBot } from '../../src/bot/createBot.js';
import { countItem } from '../../src/bot/inventory.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { SkillRegistry } from '../../src/skills/registry.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' }, runs: { type: 'string', default: '1' } } });
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const C = 6300, TOP = 170, ORE = { x: C + 2, y: TOP - 3, z: C };

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Ore${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`forceload add ${C - 12} ${C - 12} ${C + 12} ${C + 12}`);
  let passed = 0;
  const runs = Number(values.runs);
  for (let run = 1; run <= runs; run++) {
    // Out of the way first: the last run left the bot down in the dirt about to be filled in.
    const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
    cmd(`gamemode creative ${name}`);
    cmd(`tp ${name} ${C + 0.5} ${TOP + 3} ${C + 0.5}`);
    await Promise.race([moved, sleep(5000)]);
    cmd(`fill ${C - 6} 150 ${C - 6} ${C + 6} ${TOP} ${C + 6} dirt`);
    cmd(`fill ${C - 6} ${TOP + 1} ${C - 6} ${C + 6} ${TOP + 4} ${C + 6} air`);
    cmd(`fill ${ORE.x - 1} ${ORE.y + 1} ${ORE.z} ${ORE.x} ${TOP} ${ORE.z} air`);
    cmd(`setblock ${ORE.x} ${ORE.y} ${ORE.z} coal_ore`);
    cmd(`kill @e[type=item,x=${C},y=${TOP},z=${C},distance=..12]`);
    cmd(`clear ${name}`);
    cmd(`give ${name} stone_pickaxe`);
    cmd(`give ${name} dirt 16`);
    const down = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
    cmd(`tp ${name} ${C + 0.5} ${TOP + 1} ${C + 0.5}`);
    cmd(`gamemode survival ${name}`);
    await Promise.race([down, sleep(5000)]);
    await bot.waitForChunksToLoad();
    await sleep(2000);
    // How often the walk put a block back where it had dug one out.
    let refilled = 0;
    const dug = new Set<string>();
    const onBlock = (o: { position: { x: number; y: number; z: number }; name: string } | null, n: { name: string } | null) => {
      if (!o || !n) return;
      const k = `${o.position.x},${o.position.y},${o.position.z}`;
      if (o.name !== 'air' && n.name === 'air') dug.add(k);
      else if (o.name === 'air' && n.name !== 'air' && dug.has(k)) refilled++;
    };
    bot.on('blockUpdate', onBlock as never);
    const mine = new SkillRegistry().get('mineBlock')!;
    const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 40_000, log: (...a: unknown[]) => log.info(`  ${a.map(String).join(' ')}`) };
    const t0 = Date.now();
    let result: string;
    try {
      result = String(await mine.run(ctx, 'coal_ore', 1));
    } catch (err) {
      result = `threw: ${(err as Error).message}`;
    }
    bot.removeListener('blockUpdate', onBlock as never);
    const secs = (Date.now() - t0) / 1000;
    const coal = countItem(bot, 'coal');
    const ok = coal >= 1 && secs <= 20;
    if (ok) passed++;
    log.info(`${ok ? 'PASS' : 'FAIL'} run ${run}: mineBlock('coal_ore') down a hole beside the bot: ${result.slice(0, 300)} | coal ${coal}, ${secs.toFixed(1)} s, ${refilled} blocks put back where dug, at ${bot.entity.position.floored()}`);
  }
  log.info(`${passed} of ${runs} passed`);
  cmd(`forceload remove ${C - 12} ${C - 12} ${C + 12} ${C + 12}`);
  bot.quit();
  setTimeout(() => process.exit(passed === runs ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
