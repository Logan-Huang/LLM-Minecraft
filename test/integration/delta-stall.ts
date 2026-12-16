// The fortress search where every leg is blocked by lava under the gaps round it, against a real
// server, no LLM. A blaze bench bot (job1254, run 3) bridged 31 blocks west at y 66 over a basalt
// delta, its search's way south stopped at the lava pools 6 blocks under the bridge; at the bridge's
// west end its legs south and west stopped at once ("lava ahead"), north and east got a block (onto
// a basalt nub beside the bridge), and the four calls after ended in about a second each, 0 or 1
// blocks on, until the planner gave up on the search and sent the bot to explore.
//
//   npx tsx test/integration/delta-stall.ts [--server-cmd server/cmd.txt] [--at=x,y,z] [--dir south] [--calls 4]
//
// On the server's Nether as it stands: made for the bench world job1254 left on server4, where --at
// (the default, -199851,67,60206) is the east end of that bot's bridge, the lava 6 under the floor
// south of it. Peaceful. The bot is given a stone pickaxe, an iron sword, food and 96 netherrack, and
// findFortress(--dir) is called once, then findFortress() up to --calls - 1 more times (54 s each, a
// turn's time). PASS if every call after the first either has a fortress in sight or ends 4 or more
// blocks from where it began, and the bot is never in lava and never dies. With nether bricks within
// 128 blocks of the start, or no floor under --at, it gives no verdict and exits 2.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { findFortress } from '../../src/skills/nether.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({
  options: {
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    at: { type: 'string', default: '-199851,67,60206' },
    dir: { type: 'string', default: 'south' },
    calls: { type: 'string', default: '4' },
  },
});
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const nether = (c: string) => cmd(`execute in minecraft:the_nether run ${c}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const [AX, AY, AZ] = values.at!.split(',').map(Number) as [number, number, number];

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Delta${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd('difficulty peaceful');
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`effect give ${name} fire_resistance 20 0 true`);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  nether(`tp ${name} ${AX + 0.5} ${AY} ${AZ + 0.5}`);
  await Promise.race([moved, sleep(15_000)]);
  await bot.waitForChunksToLoad();
  await sleep(6000);
  nether(`tp ${name} ${AX + 0.5} ${AY} ${AZ + 0.5}`);
  await sleep(2000);
  cmd(`effect clear ${name}`);
  for (const it of ['stone_pickaxe', 'iron_sword', 'netherrack 64', 'netherrack 32', 'cooked_beef 16']) cmd(`give ${name} ${it}`);
  cmd(`item replace entity ${name} armor.head with golden_helmet`);
  await sleep(2500);
  const end = (code: number) => {
    cmd('difficulty easy');
    bot.quit();
    setTimeout(() => process.exit(code), 300);
  };
  const floor = bot.blockAt(bot.entity.position.offset(0, -0.5, 0));
  if (!floor || floor.boundingBox !== 'block') {
    log.info(`NO VERDICT delta-stall: no floor under ${values.at} (${floor?.name ?? 'unloaded'})`);
    end(2);
    return;
  }
  const bricks = bot.findBlocks({ matching: (b) => b.name === 'nether_bricks', maxDistance: 128, count: 4 });
  if (bricks.length) {
    log.info(`NO VERDICT delta-stall: nether bricks within 128 blocks (${bricks.slice(0, 3).join(', ')})`);
    end(2);
    return;
  }
  log.info(`bot at ${bot.entity.position.floored()} on ${floor.name}`);
  let inLava = false;
  let died = false;
  bot.on('death', () => {
    died = true;
  });
  const watch = setInterval(() => {
    const p = bot.entity.position;
    if ([0, 1].some((dy) => bot.blockAt(p.offset(0, dy, 0))?.name === 'lava')) inLava = true;
  }, 100);
  const calls: Array<{ s: number; moved: number; seen: boolean; r: string }> = [];
  for (let i = 1; i <= Number(values.calls); i++) {
    const ctx: SkillContext = {
      bot,
      mcData,
      signal: new AbortController().signal,
      deadline: Date.now() + 54_000,
      log: (...m: unknown[]) => log.info(`  ${m.map(String).join(' ')}`),
    };
    const from = bot.entity.position.clone();
    const t0 = Date.now();
    const r = await findFortress(ctx, i === 1 ? values.dir! : 'ahead').catch((e: Error) => `threw: ${e.message}`);
    bot.pathfinder?.stop();
    bot.clearControlStates();
    const s = (Date.now() - t0) / 1000;
    const dist = Math.round(Math.hypot(bot.entity.position.x - from.x, bot.entity.position.z - from.z));
    const seen = /fortress is in sight|Reached the nether fortress/.test(r);
    calls.push({ s, moved: dist, seen, r });
    log.info(`call ${i}: ${s.toFixed(1)} s, ${dist} blocks from where it began: ${r.slice(0, 300)}; at ${bot.entity.position.floored()}`);
    if (died) break;
    await sleep(1000);
  }
  clearInterval(watch);
  const stalls = calls.slice(1).filter((c) => !c.seen && c.moved < 4);
  const ok = !stalls.length && !inLava && !died && calls.length === Number(values.calls);
  log.info(
    `${ok ? 'PASS' : 'FAIL'} delta-stall: ${calls.map((c, i) => `call ${i + 1} ${c.s.toFixed(1)} s ${c.moved} blocks${c.seen ? ' (fortress in sight)' : ''}`).join(', ')}; ${stalls.length} call(s) after the first under 4 blocks${inLava ? '; in lava' : ''}${died ? '; died' : ''}; at ${bot.entity.position.floored()}`,
  );
  end(ok ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
