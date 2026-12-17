// Mob spawners, against a real server, no LLM: breakSpawner walks over to a cave spider spawner and
// breaks it with a stone pickaxe; leaveSpawner, with no pickaxe, walks 40 blocks away from one and
// keeps away from it after.
//
//   npm run test:spawner -- [--server-cmd server/cmd.txt]
//
// Builds a stone platform in the sky at x/z 6400 (y 190), 70 blocks long, with a cave spider spawner
// at its west end that never spawns anything (MaxNearbyEntities 0), and puts the bot 7 blocks east
// of it.
//
// With --rock, down a mine instead: a block of stone at x 6400, z 6480, y 12 to 28, a dungeon room
// round a zombie spawner (which spawns nothing) at its west end and the bot in a pocket of its own 14
// blocks east, 10 blocks of stone between. The bot must not see the spawner through the rock (as a
// player can't); once a tunnel is opened between them it must see it; and keeping away from it, with
// a stone pickaxe, it must tunnel off east at its own level (no more than 2 blocks up or down) to 30
// or more blocks from it, not climb out of the rock.
//
//   npm run test:spawner -- --rock [--server-cmd server/cmd.txt]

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

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' }, rock: { type: 'boolean', default: false } } });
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
  if (values.rock) return rock(bot, mcData, name);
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

// --rock: see the doc at the top.
async function rock(bot: Awaited<ReturnType<typeof createAgentBot>>['bot'], mcData: Awaited<ReturnType<typeof createAgentBot>>['mcData'], name: string) {
  const RX = 6400, RY = 20, RZ = 6480;
  const sp = new Vec3(RX, RY + 1, RZ);
  cmd(`forceload add ${RX - 12} ${RZ - 12} ${RX + 56} ${RZ + 12}`);
  cmd(`fill ${RX - 8} ${RY - 8} ${RZ - 8} ${RX + 52} ${RY + 8} ${RZ + 8} stone`);
  cmd(`fill ${RX - 2} ${RY + 1} ${RZ - 2} ${RX + 2} ${RY + 4} ${RZ + 2} air`);
  cmd(`fill ${RX - 2} ${RY} ${RZ - 2} ${RX + 2} ${RY} ${RZ + 2} mossy_cobblestone`);
  cmd(`setblock ${sp.x} ${sp.y} ${sp.z} spawner{SpawnData:{entity:{id:"minecraft:zombie"}},MaxNearbyEntities:0s}`);
  cmd(`fill ${RX + 13} ${RY + 1} ${RZ} ${RX + 14} ${RY + 2} ${RZ} air`);
  cmd(`kill @e[type=!player,x=${RX + 20},y=${RY},z=${RZ},distance=..50]`);
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`effect clear ${name}`);
  for (const it of ['stone_pickaxe', 'stone_sword', 'torch 16']) cmd(`give ${name} ${it}`);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${RX + 14.5} ${RY + 1} ${RZ + 0.5} -90 0`);
  await Promise.race([moved, sleep(5000)]);
  await sleep(2500);
  let ok = true;
  const hidden = spawnersNear(bot, 20);
  const notSeen = hidden.length === 0;
  log.info(`${notSeen ? 'PASS' : 'FAIL'} not seen through rock: ${hidden.length ? `saw the ${hidden[0]!.mob ?? ''} spawner at ${hidden[0]!.pos}, ${hidden[0]!.dist.toFixed(1)} blocks off, through 10 blocks of stone` : 'none seen'}`);
  ok &&= notSeen;
  cmd(`fill ${RX + 3} ${RY + 1} ${RZ} ${RX + 12} ${RY + 2} ${RZ} air`);
  await sleep(2000);
  const open = spawnersNear(bot, 20)[0];
  const seen = open?.pos.equals(sp) ?? false;
  log.info(`${seen ? 'PASS' : 'FAIL'} seen down the tunnel: ${open ? `${open.mob ?? 'no mob read'} at ${open.pos}` : 'none'}`);
  ok &&= seen;
  const y0 = bot.entity.position.y;
  const t1 = Date.now();
  let res = '';
  let lo = y0, hi = y0;
  const track = setInterval(() => {
    lo = Math.min(lo, bot.entity.position.y);
    hi = Math.max(hi, bot.entity.position.y);
  }, 200);
  try {
    res = await leaveSpawner({ bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 54_000, log: (m) => log.info(`  ${m}`) });
  } catch (err) {
    res = `threw: ${(err as Error).message}`;
  }
  clearInterval(track);
  const far = bot.entity.position.distanceTo(sp.offset(0.5, 0.5, 0.5));
  const level = hi - y0 <= 2 && y0 - lo <= 2;
  const left = far >= 30 && level;
  log.info(`${left ? 'PASS' : 'FAIL'} leave down a mine: ${res} (${far.toFixed(1)} blocks off, y ${Math.floor(lo)} to ${Math.floor(hi)} from ${Math.floor(y0)}, ${((Date.now() - t1) / 1000).toFixed(1)} s)`);
  ok &&= left;
  cmd(`fill ${RX - 8} ${RY - 8} ${RZ - 8} ${RX + 52} ${RY + 8} ${RZ + 8} stone`);
  cmd(`forceload remove ${RX - 12} ${RZ - 12} ${RX + 56} ${RZ + 12}`);
  bot.quit();
  log.info(ok ? 'PASS: spawner --rock' : 'FAIL: spawner --rock');
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
