// The wither effect gone with the bot's life. mineflayer kept one entity for the bot across a death,
// and its effects with it: recording 80's bot, killed by a wither skeleton in the Nether, was still
// counted as withering 9 minutes later in the Overworld and fled from a skeleton at 13 health.
// The check gives the bot wither, kills it (/kill), waits for the respawn, and passes when the
// reflexes count no withering to come (`witherLeft` 0) and the effect is off the bot's entity.
//
//   npm run test:effects-death -- [--server-cmd server/cmd.txt] [--at 7300,150,7300]

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { witherLeft } from '../../src/reflex/senses.js';

const { values } = parseArgs({
  options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' }, at: { type: 'string', default: '7300,150,7300' } },
});
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const [X, Y, Z] = values.at!.split(',').map(Number) as [number, number, number];

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Wither${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  const ee = bot as unknown as NodeJS.EventEmitter;
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`fill ${X - 3} ${Y - 1} ${Z - 3} ${X + 3} ${Y - 1} ${Z + 3} minecraft:stone`);
  cmd(`fill ${X - 3} ${Y} ${Z - 3} ${X + 3} ${Y + 3} ${Z + 3} minecraft:air`);
  // The respawn here too, out of the way of anything else on the server.
  cmd(`spawnpoint ${name} ${X} ${Y} ${Z}`);
  const moved = once(ee, 'forcedMove');
  cmd(`tp ${name} ${X + 0.5} ${Y} ${Z + 0.5}`);
  await Promise.race([moved, sleep(5000)]);
  await bot.waitForChunksToLoad();
  await sleep(1500);
  cmd(`effect give ${name} minecraft:wither 60 0`);
  const t0 = Date.now();
  while (witherLeft(bot, mcData) === 0 && Date.now() - t0 < 5000) await sleep(100);
  const before = witherLeft(bot, mcData);
  const died = once(ee, 'death');
  cmd(`kill ${name}`);
  await Promise.race([died, sleep(5000)]);
  await Promise.race([once(ee, 'spawn'), sleep(8000)]);
  await sleep(3000);
  const after = witherLeft(bot, mcData);
  const effects = Object.keys((bot.entity as unknown as { effects?: Record<string, unknown> }).effects ?? {}).length;
  const ok = before > 0 && after === 0 && effects === 0;
  log.info(`${ok ? 'PASS' : 'FAIL'} wither gone after a death: withering to come ${before} before the death, ${after} after the respawn; effects on the entity now ${effects}; health ${bot.health}`);
  cmd(`spawnpoint ${name} 0 64 0`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
