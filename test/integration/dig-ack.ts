// Digs the server dropped, against a real server, no LLM. mineflayer sets a dug block to air in the
// bot's world when it sends "finished digging", whatever the server makes of it. A server short of
// ticks counts the dig as unfinished, finishes the first such dig a few ticks later, and drops a
// second one sent while that one waits, saying nothing. A tunnel step digs two blocks in a row (head,
// then feet). Recording 91's bot was left with air in its world where the server had stone: its walk
// "had not moved", and its crafting table, put down in that cell, was refused, mineflayer took the
// server's answer (stone) for a block put down, and the bot was told "Placed a crafting table but it
// is out of reach" with the table in its hand. See src/bot/digAck.ts.
//
//   npm run test:dig-ack -- [--server-cmd server/cmd.txt] [--case pair|table|walk] [--rate 6]
//
// The server's tick rate is put down to --rate (6: under a third of 20) while the bot digs, to stand
// in for a server short of ticks, and back to 20 after.
// --case pair (the default): the bot, in a cell of air 2 high in a block of stone, digs the head
// block and then the feet block of the cell ahead with a stone pickaxe, as a tunnel step does. After
// the rate is back and 3 s, the two cells as the bot's world has them are set against the server's
// (asked with execute if block, read from the server's console log). Passes when they agree.
// --case table: the same two digs, then craftItem('stone_pickaxe') with a crafting table, 3
// cobblestone and 2 sticks carried and no table near (it puts its table down within 2 blocks).
// Passes when the stone pickaxe is made.
// --case walk: gotoGoal to the cell 8 blocks ahead through the stone, at the slow rate (walks of 20
// s, three of them). Passes when the bot gets there and its world agrees with the server's on the
// tunnel's 16 cells.
//
// In the Overworld at x 3200, z -3200, the bot's feet at y 12.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import pathfinderPkg from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { gotoGoal } from '../../src/skills/helpers.js';
import { craftItem } from '../../src/skills/base.js';
import type { SkillContext } from '../../src/skills/types.js';

const { goals } = pathfinderPkg;
const { values } = parseArgs({
  options: {
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    case: { type: 'string', default: 'pair' },
    rate: { type: 'string', default: '6' },
  },
});
const CASE = values.case === 'table' || values.case === 'walk' ? values.case : 'pair';
const RATE = Math.max(1, Math.min(20, Number(values.rate) || 6));
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const consoleLog = path.join(path.dirname(cmdFile), 'console.log');
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = 3200, Z = -3200, Y = 12;

/** Air or not at each cell, as the server has it: asked through the console, read from its log. */
async function serverAir(cells: Vec3[]): Promise<Map<string, boolean>> {
  const tag = `digack${Math.random().toString(16).slice(2, 8)}`;
  const start = fs.existsSync(consoleLog) ? fs.statSync(consoleLog).size : 0;
  for (const c of cells) {
    cmd(`execute if block ${c.x} ${c.y} ${c.z} minecraft:air run say ${tag} AIR ${c.x} ${c.y} ${c.z}`);
    cmd(`execute unless block ${c.x} ${c.y} ${c.z} minecraft:air run say ${tag} SOLID ${c.x} ${c.y} ${c.z}`);
  }
  const out = new Map<string, boolean>();
  for (let i = 0; i < 40 && out.size < cells.length; i++) {
    await sleep(250);
    const text = fs.readFileSync(consoleLog, 'utf8').slice(start);
    for (const m of text.matchAll(new RegExp(`${tag} (AIR|SOLID) (-?\\d+) (-?\\d+) (-?\\d+)`, 'g'))) out.set(`${m[2]},${m[3]},${m[4]}`, m[1] === 'AIR');
  }
  return out;
}

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Ack${Math.random().toString(16).slice(2, 7)}` });
  const { bot } = await createAgentBot(config);
  const name = bot.username;
  cmd('tick rate 20');
  cmd('difficulty peaceful');
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`forceload add ${X - 16} ${Z - 16} ${X + 16} ${Z + 16}`);
  await sleep(4000);
  cmd(`fill ${X - 4} ${Y - 4} ${Z - 4} ${X + 12} ${Y + 5} ${Z + 4} stone`);
  cmd(`fill ${X} ${Y} ${Z} ${X} ${Y + 1} ${Z} air`);
  await sleep(1500);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${X + 0.5} ${Y} ${Z + 0.5} -90 0`);
  await Promise.race([moved, sleep(15_000)]);
  await bot.waitForChunksToLoad();
  await sleep(2000);
  cmd(`effect clear ${name}`);
  cmd(`give ${name} stone_pickaxe`);
  if (CASE === 'table') {
    cmd(`give ${name} crafting_table`);
    cmd(`give ${name} cobblestone 3`);
    cmd(`give ${name} stick 2`);
  }
  await sleep(1500);
  const pick = bot.inventory.items().find((i) => i.name === 'stone_pickaxe');
  if (pick) await bot.equip(pick, 'hand');
  const f0 = bot.entity.position.clone();
  log.info(`case ${CASE}, tick rate ${RATE}: at ${f0.x.toFixed(2)}, ${f0.y.toFixed(2)}, ${f0.z.toFixed(2)}; holding ${bot.heldItem?.name ?? 'nothing'}`);
  const ac = new AbortController();
  const ctx: SkillContext = { bot, mcData: bot.registry as never, signal: ac.signal, deadline: Date.now() + 120_000, log: (m) => log.info(`  ${m}`) };

  let ok = false;
  let res = '';
  let cells: Vec3[] = [];
  const head = new Vec3(X + 1, Y + 1, Z), feet = new Vec3(X + 1, Y, Z);
  cmd(`tick rate ${RATE}`);
  await sleep(1000);
  if (CASE === 'pair' || CASE === 'table') {
    for (const b of [head, feet]) {
      const t = Date.now();
      await bot.dig(bot.blockAt(b)!, true);
      log.info(`dug at ${b} in ${Date.now() - t} ms (the bot's world: ${bot.blockAt(b)?.name})`);
    }
    cells = [head, feet];
  }
  if (CASE === 'walk') {
    const goal = new goals.GoalBlock(X + 8, Y, Z);
    for (let i = 1; i <= 3 && !ok; i++) {
      const t = Date.now();
      try {
        await gotoGoal(ctx, goal, 20_000);
        res = `walk ${i} got there`;
      } catch (e) {
        res = `walk ${i}: ${(e as Error).message.slice(0, 200)}`;
      }
      const p = bot.entity.position;
      log.info(`${res} (${((Date.now() - t) / 1000).toFixed(1)} s; at ${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)})`);
      ok = p.floored().equals(new Vec3(X + 8, Y, Z));
    }
    for (let dx = 1; dx <= 8; dx++) cells.push(new Vec3(X + dx, Y, Z), new Vec3(X + dx, Y + 1, Z));
  }
  cmd('tick rate 20');
  await sleep(3000);
  if (CASE === 'table') {
    const before = bot.inventory.items().filter((i) => i.name === 'stone_pickaxe').reduce((n, i) => n + i.count, 0);
    try {
      res = await craftItem(ctx, 'stone_pickaxe', 1);
    } catch (e) {
      res = `craftItem threw: ${(e as Error).message.slice(0, 200)}`;
    }
    await sleep(500);
    const after = bot.inventory.items().filter((i) => i.name === 'stone_pickaxe').reduce((n, i) => n + i.count, 0);
    ok = after > before;
    res = `${res} (stone pickaxes ${before} → ${after}, tables carried ${bot.inventory.items().filter((i) => i.name === 'crafting_table').length})`;
  }
  const server = await serverAir(cells);
  const differ = cells.filter((c) => {
    const s = server.get(`${c.x},${c.y},${c.z}`);
    return s !== undefined && s !== (bot.blockAt(c)?.name === 'air');
  });
  const dropped = cells.filter((c) => server.get(`${c.x},${c.y},${c.z}`) === false).length;
  const agree = server.size === cells.length && differ.length === 0;
  const summary = `${dropped} of ${cells.length} dug cells still stone on the server; the bot's world ${agree ? 'agrees' : `differs at ${differ.map((c) => `(${c.x}, ${c.y}, ${c.z}) ${bot.blockAt(c)?.name}`).join(', ') || 'no answer from the server'}`}`;
  if (CASE === 'pair') {
    ok = agree;
    res = summary;
  } else if (CASE === 'walk') {
    ok = ok && agree;
    res = `${res}; ${summary}`;
  } else {
    res = `${res}; ${summary}`;
  }
  log.info(`${ok ? 'PASS' : 'FAIL'} dig-ack (${CASE}): ${res}`);
  cmd('tick rate 20');
  cmd(`fill ${X - 4} ${Y - 4} ${Z - 4} ${X + 12} ${Y + 5} ${Z + 4} stone`);
  cmd(`forceload remove ${X - 16} ${Z - 16} ${X + 16} ${Z + 16}`);
  bot.quit();
  await sleep(500);
  process.exit(ok ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  try {
    cmd('tick rate 20');
  } catch {
    /* the pipe is gone */
  }
  process.exit(1);
});
