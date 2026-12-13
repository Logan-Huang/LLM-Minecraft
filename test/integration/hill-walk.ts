// A long walk over hills against a real server, no LLM: how long it takes and how much it digs.
// Recording 49's bot came back to life about 110 blocks from where it had drowned, on higher ground,
// and walked back at 10 to 30 blocks a minute, digging 222 cobblestone and 20 gravel; its iron gear
// despawned with 36 blocks to go. Over that ground, fresh from the seed, this walk took 33 to 35 s and
// dug nothing: the digging came from recoverItems going by the bot's trail through its old tunnels
// (see `test:recover -- --mode valley`). Legs of up to 60 s, as recoverItems walks, until it is there.
//
//   npm run test:hill-walk -- [--server-cmd server/cmd.txt] [--from 2199728,78,-1800659]
//     [--to 2199649,64,-1800745] [--give "stone_pickaxe 1"] [--secs 240] [--dig-cost 1]
//
// --dig-cost: the pathfinder's cost of digging a block (its default is 1), to compare.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import pathfinderPkg from 'mineflayer-pathfinder';
import { createAgentBot } from '../../src/bot/createBot.js';
import { countItem } from '../../src/bot/inventory.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { gotoGoal } from '../../src/skills/helpers.js';
import type { SkillContext } from '../../src/skills/types.js';

const { goals } = pathfinderPkg;
const { values } = parseArgs({
  options: {
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    from: { type: 'string', default: '2199728,78,-1800659' },
    to: { type: 'string', default: '2199649,64,-1800745' },
    give: { type: 'string', default: 'stone_pickaxe 1' },
    secs: { type: 'string', default: '240' },
    'dig-cost': { type: 'string' },
  },
});
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const [FX, FY, FZ] = values.from!.split(',').map(Number) as [number, number, number];
const [TX, TY, TZ] = values.to!.split(',').map(Number) as [number, number, number];

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Walk${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  if (values['dig-cost']) (bot.pathfinder.movements as unknown as { digCost: number }).digCost = Number(values['dig-cost']);
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`effect clear ${name}`);
  cmd('time set day');
  cmd('gamerule spawn_mobs false');
  cmd(`kill @e[type=!player,x=${(FX + TX) / 2},y=${(FY + TY) / 2},z=${(FZ + TZ) / 2},distance=..160]`);
  for (const entry of values.give!.split(',').map((x) => x.trim()).filter(Boolean)) {
    const [item, n] = entry.split(/\s+/);
    cmd(`give ${name} ${item} ${n ?? 1}`);
  }
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${FX + 0.5} ${FY} ${FZ + 0.5}`);
  await Promise.race([moved, sleep(5000)]);
  await bot.waitForChunksToLoad();
  await sleep(3000);
  const from = bot.entity.position.clone();
  const start = from.distanceTo({ x: TX + 0.5, y: TY, z: TZ + 0.5 } as never);
  const t0 = Date.now();
  const end = t0 + Number(values.secs) * 1000;
  const dug0 = bot.inventory.items().reduce((n, i) => n + i.count, 0) - countItem(bot, 'stone_pickaxe');
  const notes: string[] = [];
  const left = () => bot.entity.position.distanceTo({ x: TX + 0.5, y: TY, z: TZ + 0.5 } as never);
  while (Date.now() < end && left() > 3) {
    const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Math.min(end, Date.now() + 60_000), log: () => {} };
    const before = left();
    const legT = Date.now();
    try {
      await gotoGoal(ctx, new goals.GoalNear(TX, TY, TZ, 2));
      notes.push(`leg ${Math.round((Date.now() - legT) / 1000)} s, ${Math.round(before - left())} nearer`);
    } catch (err) {
      notes.push(`leg ${Math.round((Date.now() - legT) / 1000)} s, ${Math.round(before - left())} nearer: ${(err as Error).message.slice(0, 160)}`);
    }
  }
  const secs = Math.round((Date.now() - t0) / 1000);
  const picked = bot.inventory.items().reduce((n, i) => n + i.count, 0) - countItem(bot, 'stone_pickaxe') - dug0;
  const there = left() <= 3;
  log.info(
    `${there ? 'PASS' : 'FAIL'} hill walk${values['dig-cost'] ? ` (dig cost ${values['dig-cost']})` : ''}: ${there ? `there in ${secs} s` : `${Math.round(left())} of ${Math.round(start)} blocks still to go after ${secs} s`}, ${Math.round(start)} blocks in a line, ${picked} blocks dug and picked up | ${notes.join(' / ')}`,
  );
  cmd('gamerule spawn_mobs true');
  bot.quit();
  setTimeout(() => process.exit(there ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
