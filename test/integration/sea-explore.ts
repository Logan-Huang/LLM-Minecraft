// Out of the sea by exploring, against a real server, no LLM (the re-gear check): its bot was set
// down in the sea off the spawn with string for a bow and no crafting table; it could not set one
// down in the water, and explore("random") went nowhere, twice: "moved 0 blocks", the walk's way
// going 11 blocks under water along the bottom with no air on the way. Here the bot is put at that
// spot in the sea and explores at random, three calls of 60 s at most, as three turns: it passes
// once it is out of the water on dry ground, alive.
//
//   npm run test:sea-explore -- [--server-cmd server/cmd.txt]
//
// Real terrain (seed 12345): the sea at (29, 61, 22), the nearest land about 90 blocks east.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { readAir } from '../../src/bot/water.js';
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

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Sea${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`gamemode survival ${name}`);
  cmd('time set noon');
  cmd(`effect clear ${name}`);
  await sleep(1500);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} 29.5 61 22.5 0 0`);
  await Promise.race([moved, sleep(5000)]);
  await sleep(2500);
  cmd(`clear ${name}`);
  await sleep(300);
  for (const [item, n] of [['oak_log', 8], ['string', 3], ['cooked_beef', 8]] as const) cmd(`give ${name} ${item} ${n}`);
  await sleep(1500);
  let died = false;
  bot.on('death', () => {
    died = true;
  });
  let lowAir = 20;
  let lowHealth = bot.health;
  const watch = setInterval(() => {
    lowAir = Math.min(lowAir, readAir(bot));
    lowHealth = Math.min(lowHealth, bot.health);
  }, 100);
  const wet = () => (bot.entity as unknown as { isInWater?: boolean }).isInWater === true;
  const out = () => !died && !wet() && bot.entity.onGround;
  const start = bot.entity.position.clone();
  const startWet = wet();
  const skill = new SkillRegistry().get('explore')!;
  const t0 = Date.now();
  const results: string[] = [];
  for (let turn = 1; turn <= 3 && !out() && !died; turn++) {
    const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 60_000, log: (m) => log.info(`  ${m}`) };
    try {
      results.push(`turn ${turn}: ${String(await skill.run(ctx, 'random', 32)).slice(0, 260)}`);
    } catch (err) {
      results.push(`turn ${turn} threw: ${(err as Error).message.slice(0, 200)}`);
    }
    log.info(`  ${results.at(-1)}`);
    await sleep(1000);
  }
  clearInterval(watch);
  const end = bot.entity.position;
  const ok = startWet && out() && bot.health > 0;
  log.info(
    `${ok ? 'PASS' : 'FAIL'} out of the sea by exploring: ${out() ? 'out on dry ground' : died ? 'died' : 'still in the water'} at (${Math.floor(end.x)}, ${Math.floor(end.y)}, ${Math.floor(end.z)}), ${Math.round(Math.hypot(end.x - start.x, end.z - start.z))} blocks from the start (in the water there: ${startWet}), ${results.length} calls, ${((Date.now() - t0) / 1000).toFixed(1)}s | air low ${lowAir}, health low ${lowHealth.toFixed(1)}`,
  );
  cmd(`clear ${name}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
