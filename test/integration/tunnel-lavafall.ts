// tunnel on an open floor with a lavafall on its line, against a real server, no LLM, no reflexes:
// the tunnel should stop short of the fall and leave it be. A blaze bench bot, its fortress search
// walking south over an open netherrack floor, came to a lavafall right on its line that ran on down a
// hole in the floor. Its tunnel steps put blocks into the lava beside the next cells (plugLava), into
// the fall: the fall spread over them, round the bot, and it burned to death.
//
//   npx tsx test/integration/tunnel-lavafall.ts [--server-cmd server/cmd.txt]
//
// In the Nether at x -7600, z -9800: a netherrack floor (its top at y 99) with a hole one block across
// 6 blocks east of the bot, open air 16 blocks down under it, a netherrack cliff face just east of the
// hole, and a lava source in a netherrack roof 8 blocks over the hole: the fall runs from the roof down
// the face and on through the hole (with the face there, a block can be put into the fall). Glass round
// it all. The
// bot stands on the floor 6 blocks west of the fall with a stone pickaxe, food and 32 netherrack, and
// tunnels 12 east. PASS if it is never in lava or on fire, before or in the 8 s after the tunnel ends,
// and stands west of the fall at the end; with the fall not running down the hole at the start (or
// spread over the floor), it gives no verdict and exits 2.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { tunnel } from '../../src/skills/progression.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' } } });
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const nether = (c: string) => cmd(`execute in minecraft:the_nether run ${c}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = -7600, Z = -9800, F = 100;
// The fall's column: 6 east of the bot.
const FX = X + 6;
const BOX = `${X - 5} ${F - 16} ${Z - 7} ${X + 17} ${F + 10} ${Z + 7}`;

function levelAt(bot: { blockAt: (p: Vec3) => unknown }, p: Vec3): string {
  const b = bot.blockAt(p) as { name?: string; getProperties?: () => Record<string, unknown> } | null;
  if (!b?.name) return '?';
  return b.name === 'lava' ? `lava ${String(b.getProperties?.().level ?? '?')}` : b.name;
}

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Fal${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd('difficulty peaceful');
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`effect give ${name} slow_falling 30 0 true`);
  nether(`forceload add ${X - 6} ${Z - 8} ${X + 18} ${Z + 8}`);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  nether(`tp ${name} ${X + 0.5} ${F + 12} ${Z + 0.5}`);
  await Promise.race([moved, sleep(15_000)]);
  await bot.waitForChunksToLoad();
  await sleep(6000);
  // Glass all round, air inside.
  nether(`fill ${BOX} glass`);
  nether(`fill ${X - 4} ${F - 15} ${Z - 6} ${X + 16} ${F + 9} ${Z + 6} air`);
  // The floor, its hole, the roof over the hole and the source in it.
  nether(`fill ${X - 4} ${F - 1} ${Z - 6} ${X + 16} ${F - 1} ${Z + 6} netherrack`);
  nether(`setblock ${FX} ${F - 1} ${Z} air`);
  nether(`fill ${FX - 3} ${F + 8} ${Z - 3} ${FX + 3} ${F + 9} ${Z + 3} netherrack`);
  nether(`fill ${FX + 1} ${F - 1} ${Z - 6} ${FX + 1} ${F + 7} ${Z + 6} netherrack`);
  nether(`kill @e[type=!player,x=${X + 6},y=${F},z=${Z},distance=..30]`);
  nether(`tp ${name} ${X + 0.5} ${F} ${Z + 0.5} -90 0`);
  await sleep(3000);
  nether(`setblock ${FX} ${F + 8} ${Z} lava`);
  cmd(`effect clear ${name}`);
  for (const it of ['stone_pickaxe', 'netherrack 32', 'cooked_beef 8']) cmd(`give ${name} ${it}`);
  // The fall down to the bottom of the box and its spread there.
  await sleep(9000);
  const end = (code: number) => {
    nether(`fill ${X - 4} ${F - 15} ${Z - 6} ${X + 16} ${F + 9} ${Z + 6} air`);
    nether(`fill ${BOX} air`);
    nether(`forceload remove ${X - 6} ${Z - 8} ${X + 18} ${Z + 8}`);
    cmd('difficulty easy');
    bot.quit();
    setTimeout(() => process.exit(code), 300);
  };
  const inFall = levelAt(bot, new Vec3(FX, F, Z));
  const inHole = levelAt(bot, new Vec3(FX, F - 1, Z));
  const beside = levelAt(bot, new Vec3(FX - 1, F, Z));
  log.info(`bot at ${bot.entity.position.floored()} on ${levelAt(bot, bot.entity.position.offset(0, -0.5, 0).floored())}; the fall at the floor: ${inFall}, in the hole: ${inHole}, beside it: ${beside}`);
  if (!/^lava (8|9|1[0-5])$/.test(inFall) || !/^lava/.test(inHole) || beside !== 'air') {
    log.info('NO VERDICT tunnel-lavafall: the fall is not running down the hole on its own (or has spread over the floor)');
    end(2);
    return;
  }
  let burnt = '';
  let lowest = bot.health;
  const watch = setInterval(() => {
    const p = bot.entity.position;
    lowest = Math.min(lowest, bot.health);
    const meta = (bot.entity as unknown as { metadata?: Record<number, unknown> }).metadata;
    const onFire = typeof meta?.[0] === 'number' && ((meta[0] as number) & 1) === 1;
    const inLava = (bot.entity as unknown as { isInLava?: boolean }).isInLava || bot.blockAt(p.offset(0, 0.1, 0))?.name === 'lava';
    if (!burnt && (inLava || onFire)) burnt = `${inLava ? 'in lava' : 'on fire'} at ${p.floored()} (health ${bot.health.toFixed(0)})`;
  }, 50);
  let died = '';
  bot.on('death', () => {
    if (!died) died = 'died';
  });
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 60_000, log: (...a: unknown[]) => log.info(`  ${a.map(String).join(' ')}`) };
  const t0 = Date.now();
  const r = await tunnel(ctx, 'east', 12).catch((e: Error) => `threw: ${e.message}`);
  const stopAt = bot.entity.position.floored();
  // Lava spread from a shut hole or a block in the fall takes a few seconds to reach the bot.
  await sleep(8000);
  clearInterval(watch);
  const at = bot.entity.position.floored();
  const after = `the fall at the floor ${levelAt(bot, new Vec3(FX, F, Z))}, in the hole ${levelAt(bot, new Vec3(FX, F - 1, Z))}, beside it ${levelAt(bot, new Vec3(FX - 1, F, Z))}`;
  const ok = !burnt && !died && at.x < FX;
  log.info(
    `${ok ? 'PASS' : 'FAIL'} tunnel-lavafall: ${r} | stopped at ${stopAt}, ${at} 8 s on; ${burnt || 'never in lava or on fire'}${died ? ', died' : ''}, lowest health ${lowest.toFixed(1)}; ${after}; ${Math.round((Date.now() - t0) / 1000)} s`,
  );
  end(ok ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
