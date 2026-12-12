// Mob spawners, against a real server, no LLM: breakSpawner walks over to a cave spider spawner and
// breaks it with a stone pickaxe; leaveSpawner, with no pickaxe, walks 40 blocks away from one and
// keeps away from it after.
//
//   npm run test:spawner -- [--server-cmd server/cmd.txt]
//
// Builds a stone platform in the sky at x/z 6400 (y 190), 70 blocks long, with a cave spider spawner
// at its west end that never spawns anything (MaxNearbyEntities 0), and puts the bot 7 blocks east
// of it.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { zonesToAvoid } from '../../src/bot/danger.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { breakSpawner, leaveSpawner, spawnersNear } from '../../src/skills/spawners.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' } } });
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = 6400, Y = 190, Z = 6400;
const SPAWNER = `spawner{SpawnData:{entity:{id:"minecraft:cave_spider"}},MaxNearbyEntities:0s}`;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Cage${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`forceload add ${X - 8} ${Z - 8} ${X + 72} ${Z + 8}`);
  cmd(`fill ${X - 4} ${Y} ${Z - 4} ${X + 66} ${Y} ${Z + 4} stone`);
  cmd(`fill ${X - 4} ${Y + 1} ${Z - 4} ${X + 66} ${Y + 6} ${Z + 4} air`);
  cmd(`kill @e[type=!player,x=${X + 30},y=${Y},z=${Z},distance=..60]`);
  cmd(`gamemode survival ${name}`);
  cmd(`effect clear ${name}`);
  await sleep(1500);
  const place = async (items: string[]) => {
    cmd(`setblock ${X} ${Y + 1} ${Z} ${SPAWNER}`);
    cmd(`clear ${name}`);
    for (const it of items) cmd(`give ${name} ${it}`);
    const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
    cmd(`tp ${name} ${X + 7.5} ${Y + 1} ${Z + 0.5}`);
    await Promise.race([moved, sleep(5000)]);
    await sleep(1500);
  };
  const ctx = (): SkillContext => ({ bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 90_000, log: (m) => log.info(`  ${m}`) });
  let ok = true;

  // A stone pickaxe: over to it and break it.
  await place(['stone_pickaxe', 'stone_sword']);
  const seen = spawnersNear(bot, 20)[0];
  const mobOk = seen?.mob === 'cave_spider';
  log.info(`${mobOk ? 'PASS' : 'FAIL'} spawner seen: ${seen ? `${seen.mob ?? 'no mob read'} at ${seen.pos} ${seen.dist.toFixed(1)} blocks off` : 'none'}`);
  ok &&= mobOk;
  const t0 = Date.now();
  let res = '';
  try {
    res = await breakSpawner(ctx());
  } catch (err) {
    res = `threw: ${(err as Error).message}`;
  }
  await sleep(500);
  const gone = bot.blockAt(new Vec3(X, Y + 1, Z))?.name !== 'spawner';
  const broke = gone && /^Broke the cave_spider spawner/.test(res) && Date.now() - t0 < 20_000;
  log.info(`${broke ? 'PASS' : 'FAIL'} break: ${res} (block now ${bot.blockAt(new Vec3(X, Y + 1, Z))?.name}, ${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  ok &&= broke;

  // No pickaxe: 40 blocks away, and it stays somewhere to keep away from.
  await place(['stone_sword']);
  const t1 = Date.now();
  let res2 = '';
  try {
    res2 = await breakSpawner(ctx());
    res2 = `breakSpawner did not refuse: ${res2}`;
  } catch (err) {
    res2 = (err as Error).message;
  }
  const refused = /No pickaxe/.test(res2);
  log.info(`${refused ? 'PASS' : 'FAIL'} no pickaxe, no break: ${res2}`);
  ok &&= refused;
  try {
    res2 = await leaveSpawner(ctx());
  } catch (err) {
    res2 = `threw: ${(err as Error).message}`;
  }
  const far = bot.entity.position.distanceTo(new Vec3(X + 0.5, Y + 1.5, Z + 0.5));
  const zone = zonesToAvoid(bot).find((z) => z.pos.distanceTo(new Vec3(X, Y + 1, Z)) < 2);
  const left = far > 30 && Boolean(zone) && bot.blockAt(new Vec3(X, Y + 1, Z))?.name === 'spawner';
  log.info(`${left ? 'PASS' : 'FAIL'} leave: ${res2} (${far.toFixed(1)} blocks off after ${((Date.now() - t1) / 1000).toFixed(1)} s; zone ${zone ? `${zone.radius} round it: ${zone.why}` : 'none'})`);
  ok &&= left;

  cmd(`fill ${X - 4} ${Y} ${Z - 4} ${X + 66} ${Y + 6} ${Z + 4} air`);
  cmd(`forceload remove ${X - 8} ${Z - 8} ${X + 72} ${Z + 8}`);
  bot.quit();
  log.info(ok ? 'PASS: spawner' : 'FAIL: spawner');
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
