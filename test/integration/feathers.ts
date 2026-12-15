// Feathers from chickens against a real server, no LLM: makeArrows(32) with flint and sticks to hand.
//
//   npm run test:feathers -- [--server-cmd server/cmd.txt] [--runs 2] [--chickens 6]
//
// Recording 72's bot killed 8 chickens for its arrows and came away with 3 feathers (a chicken drops 0
// to 2, one on average), ran out of arrows 5 minutes into the Nether and fought blazes with a sword
// from then on. Builds a grass pen in the sky at x/z 7600 (y 200, fenced, 15 across), puts the bot in
// its middle with an iron sword, 8 flint and 8 sticks, and lets the chickens in. Each run calls
// makeArrows(ctx, 32) for up to 90 s, then counts the feathers taken (held, or crafted: one an arrow
// craft) and the feathers left lying in the pen. Passes when none is left lying and at least one
// chicken died.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { createAgentBot } from '../../src/bot/createBot.js';
import { countItem } from '../../src/bot/inventory.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { makeArrows } from '../../src/skills/ranged.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({
  options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' }, runs: { type: 'string', default: '2' }, chickens: { type: 'string', default: '6' } },
});
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = 7600, Y = 200, Z = 7600, R = 7;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Feath${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`forceload add ${X - R - 2} ${Z - R - 2} ${X + R + 2} ${Z + R + 2}`);
  cmd(`gamemode survival ${name}`);
  cmd('time set day');
  let failed = 0;
  const runs = Math.max(1, Number(values.runs) || 1);
  const n = Math.max(1, Number(values.chickens) || 6);
  const lying = () =>
    Object.values(bot.entities).filter((e) => {
      if (e.name !== 'item' || Math.abs(e.position.x - X - 0.5) > R + 1 || Math.abs(e.position.z - Z - 0.5) > R + 1) return false;
      const item = (e as unknown as { getDroppedItem?: () => { name: string; count: number } | null }).getDroppedItem?.();
      return item?.name === 'feather';
    });
  const chickens = () => Object.values(bot.entities).filter((e) => e.name === 'chicken' && Math.abs(e.position.x - X - 0.5) <= R + 1 && Math.abs(e.position.z - Z - 0.5) <= R + 1).length;
  for (let run = 1; run <= runs; run++) {
    cmd(`fill ${X - R - 1} ${Y} ${Z - R - 1} ${X + R + 1} ${Y} ${Z + R + 1} grass_block`);
    cmd(`fill ${X - R - 1} ${Y + 1} ${Z - R - 1} ${X + R + 1} ${Y + 5} ${Z + R + 1} air`);
    // Four fence walls (a fill's outline of a two-high box would fill it all).
    for (const s of [-1, 1]) {
      cmd(`fill ${X + s * (R + 1)} ${Y + 1} ${Z - R - 1} ${X + s * (R + 1)} ${Y + 1} ${Z + R + 1} oak_fence`);
      cmd(`fill ${X - R - 1} ${Y + 1} ${Z + s * (R + 1)} ${X + R + 1} ${Y + 1} ${Z + s * (R + 1)} oak_fence`);
    }
    cmd(`kill @e[type=item,x=${X},y=${Y},z=${Z},distance=..16]`);
    cmd(`kill @e[type=chicken,x=${X},y=${Y},z=${Z},distance=..16]`);
    const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
    cmd(`tp ${name} ${X + 0.5} ${Y + 1} ${Z + 0.5}`);
    await Promise.race([moved, sleep(5000)]);
    cmd(`clear ${name}`);
    cmd(`effect clear ${name}`);
    await sleep(500);
    for (const g of ['iron_sword', 'flint 8', 'stick 8', 'crafting_table']) cmd(`give ${name} ${g}`);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      cmd(`summon chicken ${(X + 0.5 + Math.cos(a) * 5).toFixed(1)} ${Y + 1} ${(Z + 0.5 + Math.sin(a) * 5).toFixed(1)}`);
    }
    await sleep(2500);
    const before = chickens();
    const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 90_000, log: (...m: unknown[]) => log.debug(`skill: ${m.join(" ")}`) };
    const t0 = Date.now();
    let result: string;
    try {
      result = await makeArrows(ctx, 32);
    } catch (err) {
      result = `threw: ${(err as Error).message}`;
    }
    const secs = (Date.now() - t0) / 1000;
    await sleep(1500);
    const killed = before - chickens();
    const held = countItem(bot, 'feather');
    const crafted = countItem(bot, 'arrow') / 4;
    const left = lying().reduce((k, e) => k + ((e as unknown as { getDroppedItem?: () => { count: number } | null }).getDroppedItem?.()?.count ?? 1), 0);
    const ok = left === 0 && killed > 0;
    if (!ok) failed++;
    log.info(
      `${ok ? 'PASS' : 'FAIL'} run ${run}: ${result} | ${killed} of ${before} chickens killed, feathers taken ${held + crafted} (${held} held, ${crafted} crafted), ${left} left lying, ${secs.toFixed(1)} s`,
    );
  }
  cmd(`clear ${name}`);
  cmd(`kill @e[type=chicken,x=${X},y=${Y},z=${Z},distance=..16]`);
  cmd(`kill @e[type=item,x=${X},y=${Y},z=${Z},distance=..16]`);
  cmd(`fill ${X - R - 1} ${Y} ${Z - R - 1} ${X + R + 1} ${Y + 5} ${Z + R + 1} air`);
  cmd(`forceload remove ${X - R - 2} ${Z - R - 2} ${X + R + 2} ${Z + R + 2}`);
  await sleep(500);
  bot.quit();
  log.info(`${runs - failed} of ${runs} runs passed`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
