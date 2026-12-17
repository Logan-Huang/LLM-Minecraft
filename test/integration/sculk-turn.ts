// getDiamonds against a real server, no LLM: down at diamond depth with the deep dark ahead. The
// branch mine should turn round and dig on the other way at the same depth, as a player does, not
// climb back toward the surface to look elsewhere.
//
//   npm run test:sculk-turn -- [--server-cmd server/cmd.txt] [--case sculk|water|boxed]
//
// At x 8300, z -6300 fills a block of deepslate from y -58 to -40 (forceloaded), with a two-high
// pocket at y -50 for the bot, facing east. A sculk shrieker sits in the rock 6 blocks east, on the
// mine's line; one deepslate diamond ore sits in the north wall 9 blocks west, at head height, where
// a tunnel west comes past it. Gives an iron pickaxe and 8 torches, and calls getDiamonds(3) once for
// 60 s. Passes with a diamond and the bot never above y -45. (With the code of 17 December 01:40 the
// mine stopped at any sculk within 10 blocks and went off up and round: on the ore A/B bench's spot 4
// it climbed from y -50 to y 1 and back down twice.)
//
// --case water: no shrieker; a water source 2 blocks east of the pocket, on the mine's line (the cell
// between it and the bot is deepslate with water beside it), and a deepslate diamond ore at head
// height 6 blocks north and 6 south, a block east of the line a tunnel that way takes. getDiamonds is
// called again and again for 60 s, as the planner would; passes with a diamond and the bot never above
// y -45. (Side run 16's bot at y -50, 17 December 07:11, tunnelled "ahead" only, 0 blocks into the
// water's side four times a call, a call a second.)
// --case boxed: water sources 2 blocks off on every side, no ore: passes with the bot 3 blocks or more
// from its start and never above y -40 at the end of the 60 s.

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

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' }, case: { type: 'string', default: 'sculk' } } });
const CASE = values.case === 'water' || values.case === 'boxed' ? values.case : 'sculk';
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = 8300, Z = -6300, Y = -50;
const SCULK = { x: X + 6, y: Y, z: Z };
const ORE = { x: X - 9, y: Y + 1, z: Z - 1 };

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Dark${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`forceload add ${X - 34} ${Z - 10} ${X + 14} ${Z + 10}`);
  cmd(`fill ${X - 32} -58 ${Z - 8} ${X + 12} -40 ${Z + 8} deepslate`);
  cmd(`fill ${X} ${Y} ${Z} ${X} ${Y + 1} ${Z} air`);
  if (CASE === 'sculk') {
    cmd(`setblock ${SCULK.x} ${SCULK.y} ${SCULK.z} sculk_shrieker`);
    cmd(`setblock ${ORE.x} ${ORE.y} ${ORE.z} deepslate_diamond_ore`);
  } else {
    for (const [dx, dz] of CASE === 'water' ? [[2, 0]] : [[2, 0], [-2, 0], [0, 2], [0, -2]]) cmd(`setblock ${X + dx} ${Y} ${Z + dz} water`);
    if (CASE === 'water') for (const dz of [-6, 6]) cmd(`setblock ${X + 1} ${Y + 1} ${Z + dz} deepslate_diamond_ore`);
  }
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`effect clear ${name}`);
  cmd(`give ${name} iron_pickaxe`);
  cmd(`give ${name} torch 8`);
  cmd(`give ${name} bread 8`);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${X + 0.5} ${Y} ${Z + 0.5} -90 0`);
  await Promise.race([moved, sleep(5000)]);
  await bot.waitForChunksToLoad();
  await sleep(2000);
  const at0 = bot.entity.position.floored();
  log.info(`start at ${at0}; ${CASE === 'sculk' ? `shrieker at (${SCULK.x}, ${SCULK.y}, ${SCULK.z}), ore at (${ORE.x}, ${ORE.y}, ${ORE.z})` : CASE === 'water' ? 'water 2 east, ore 6 north and 6 south' : 'water 2 off every way'}`);
  let top = bot.entity.position.y;
  const watch = setInterval(() => (top = Math.max(top, bot.entity.position.y)), 200);
  const skill = new SkillRegistry().get('getDiamonds')!;
  const end = Date.now() + 60_000;
  const t0 = Date.now();
  let result = '';
  let calls = 0;
  // The sculk case: one call of 60 s, as before. The others: calls again until the 60 s are up, as the
  // planner calls again after a call that comes back short.
  do {
    calls++;
    const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: CASE === 'sculk' ? end : Math.min(end, Date.now() + 55_000), log: (...a: unknown[]) => log.info(`  ${a.map(String).join(' ')}`) };
    try {
      result = String(await skill.run(ctx, 3));
    } catch (err) {
      result = `threw: ${(err as Error).message}`;
    }
    log.info(`call ${calls}: ${result.slice(0, 400)}`);
    if (CASE === 'water' && countItem(bot, 'diamond') >= 1) break;
    await sleep(500);
  } while (CASE !== 'sculk' && Date.now() < end - 5000);
  clearInterval(watch);
  const got = countItem(bot, 'diamond');
  const away = bot.entity.position.floored().distanceTo(at0);
  const ok = CASE === 'boxed' ? away >= 3 && top < -40 : got >= 1 && top < -45;
  log.info(`${ok ? 'PASS' : 'FAIL'} sculk-turn${CASE === 'sculk' ? '' : ` --case ${CASE}`}: ${result.slice(0, 600)} | diamonds ${got}, highest y ${top.toFixed(1)}, ${calls} call(s), ${Math.round((Date.now() - t0) / 1000)} s, ${away.toFixed(1)} blocks from the start, at ${bot.entity.position.floored()}`);
  cmd(`forceload remove ${X - 34} ${Z - 10} ${X + 14} ${Z + 10}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
