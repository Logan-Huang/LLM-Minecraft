// Gold ore with a piglin about, against a real server, no LLM. Breaking gold ore (or any block of the
// tag minecraft:guarded_by_piglins) turns every piglin within 16 blocks of the player on them, seen or
// not, gold armour or no (see src/bot/piglinGuard.ts).
//
//   npm run test:piglin-gold -- [--server-cmd server/cmd.txt] [--case mine|walk] [--no-piglin]
//
// In the Nether at x 9400, z -9400: a glass room 19 by 19 inside and 4 high, with a netherrack floor.
// A piglin is penned in glass in its north-west corner, where it cannot get out or reach the bot, 9
// blocks from the bot. The bot wears a golden helmet, holds a diamond pickaxe and carries bread and
// no blocks. Whether the piglin is angry is asked of the server (its angry_at memory, by data get,
// read from the console log) every 3 s while the bot acts and once after.
// --case mine (the default): three nether gold ore set in the floor 3 to 4 blocks east of the bot,
// in plain sight; mineBlock('nether_gold_ore', 2). Passes when the piglin never got angry and the
// ore is still there. With --no-piglin (no piglin summoned): passes when 2 or more gold nuggets came.
// --case walk: a wall of nether gold ore across the room, floor to ceiling, 4 blocks east of the bot,
// with a gap one block wide at its south end; gotoGoal to the cell 4 blocks past the wall (8 east of
// the bot). Straight through is 8 blocks and two ore; round by the gap is about 20. Passes when the
// bot gets there, the piglin never got angry and no ore of the wall is gone. With --no-piglin: passes
// when the bot gets there.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import pathfinderPkg from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { countItem } from '../../src/bot/inventory.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { mineBlock } from '../../src/skills/base.js';
import { gotoGoal } from '../../src/skills/helpers.js';
import type { SkillContext } from '../../src/skills/types.js';

const { goals } = pathfinderPkg;
const { values } = parseArgs({
  options: {
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    case: { type: 'string', default: 'mine' },
    'no-piglin': { type: 'boolean', default: false },
  },
});
const CASE = values.case === 'walk' ? 'walk' : 'mine';
const PIGLIN = !values['no-piglin'];
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const consoleLog = path.join(path.dirname(cmdFile), 'console.log');
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const nether = (c: string) => cmd(`execute in minecraft:the_nether run ${c}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = 9400, Y = 100, Z = -9400;
const TAG = 'pgguard';

/** Is the penned piglin angry (an angry_at memory), as the server has it? undefined: no answer. */
async function piglinAngry(): Promise<boolean | undefined> {
  const start = fs.existsSync(consoleLog) ? fs.statSync(consoleLog).size : 0;
  nether(`data get entity @e[type=piglin,tag=${TAG},limit=1] Brain.memories`);
  for (let i = 0; i < 16; i++) {
    await sleep(250);
    const text = fs.readFileSync(consoleLog, 'utf8').slice(start);
    if (/has the following entity data|Found no elements|No entity was found/.test(text)) return /angry_at/.test(text);
  }
  return undefined;
}

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Pgld${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  const until = async (done: () => boolean, ms: number) => {
    for (const end = Date.now() + ms; !done() && Date.now() < end; ) await sleep(250);
  };
  cmd('gamerule spawn_mobs false');
  cmd('difficulty easy');
  cmd(`gamemode survival ${name}`);
  nether(`forceload add ${X - 16} ${Z - 16} ${X + 16} ${Z + 16}`);
  await sleep(2000);
  nether(`fill ${X - 10} ${Y - 3} ${Z - 10} ${X + 10} ${Y + 4} ${Z + 10} glass`);
  nether(`fill ${X - 9} ${Y - 2} ${Z - 9} ${X + 9} ${Y - 1} ${Z + 9} netherrack`);
  nether(`fill ${X - 9} ${Y} ${Z - 9} ${X + 9} ${Y + 3} ${Z + 9} air`);
  nether(`kill @e[type=!player,x=${X},y=${Y},z=${Z},distance=..24]`);
  // The piglin's pen, in the north-west corner.
  nether(`fill ${X - 9} ${Y} ${Z - 9} ${X - 7} ${Y + 2} ${Z - 7} glass`);
  nether(`fill ${X - 8} ${Y} ${Z - 8} ${X - 8} ${Y + 1} ${Z - 8} air`);
  const ore: Vec3[] = [];
  if (CASE === 'mine') {
    for (const [dx, dz] of [[-1, 0], [-1, 1], [0, 0]]) ore.push(new Vec3(X + dx!, Y - 1, Z + dz!));
  } else {
    for (let z = Z - 9; z <= Z + 8; z++) for (let y = Y; y <= Y + 3; y++) ore.push(new Vec3(X, y, z));
  }
  if (CASE === 'mine') for (const p of ore) nether(`setblock ${p.x} ${p.y} ${p.z} nether_gold_ore`);
  else nether(`fill ${X} ${Y} ${Z - 9} ${X} ${Y + 3} ${Z + 8} nether_gold_ore`);
  await sleep(1000);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  nether(`tp ${name} ${X - 3.5} ${Y} ${Z + 0.5} -90 30`);
  await Promise.race([moved, sleep(15_000)]);
  await until(() => /nether/.test(String(bot.game?.dimension ?? '')) && bot.entity.position.distanceTo(new Vec3(X - 3.5, Y, Z + 0.5)) < 1.5, 40_000);
  await until(() => bot.blockAt(ore[0]!)?.name === 'nether_gold_ore' && bot.blockAt(new Vec3(X - 3, Y - 1, Z))?.name === 'netherrack', 20_000);
  cmd(`clear ${name}`);
  cmd(`effect clear ${name}`);
  await sleep(500);
  cmd(`item replace entity ${name} armor.head with golden_helmet`);
  for (const [item, n] of [['diamond_pickaxe', 1], ['bread', 8]] as const) cmd(`give ${name} ${item} ${n}`);
  await until(() => countItem(bot, 'diamond_pickaxe') === 1 && countItem(bot, 'bread') === 8 && bot.inventory.slots[5]?.name === 'golden_helmet', 20_000);
  const pick = bot.inventory.items().find((i) => i.name === 'diamond_pickaxe');
  if (pick) await bot.equip(pick, 'hand');
  if (PIGLIN) {
    nether(`summon piglin ${X - 7.5} ${Y} ${Z - 7.5} {PersistenceRequired:1b,Tags:["${TAG}"]}`);
    await until(() => Object.values(bot.entities).some((e) => e.name === 'piglin'), 10_000);
  }
  await sleep(2000);
  const pig = Object.values(bot.entities).find((e) => e.name === 'piglin');
  const calmAtStart = PIGLIN ? await piglinAngry() : false;
  log.info(`case ${CASE}: piglin ${pig ? `${pig.position.distanceTo(bot.entity.position).toFixed(1)} blocks off, angry at start ${calmAtStart}` : 'none'}; ore ${ore.filter((p) => bot.blockAt(p)?.name === 'nether_gold_ore').length} of ${ore.length}; holding ${bot.heldItem?.name}, head ${bot.inventory.slots[5]?.name}`);

  let angered = false;
  let watching = PIGLIN;
  const watch = (async () => {
    while (watching) {
      if ((await piglinAngry()) === true) angered = true;
      await sleep(3000);
    }
  })();
  const ac = new AbortController();
  const ctx: SkillContext = { bot, mcData, signal: ac.signal, deadline: Date.now() + 60_000, log: (m) => log.info(`  ${m}`) };
  const t0 = Date.now();
  let res = '';
  let ok = false;
  const goal = new Vec3(X + 4, Y, Z);
  try {
    if (CASE === 'mine') res = await mineBlock(ctx, 'nether_gold_ore', 2);
    else res = (await gotoGoal(ctx, new goals.GoalBlock(goal.x, goal.y, goal.z), 45_000), 'arrived');
    ok = true;
  } catch (e) {
    res = (e as Error).message;
  }
  watching = false;
  await watch;
  if (PIGLIN && (await piglinAngry()) === true) angered = true;
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  const left = ore.filter((p) => bot.blockAt(p)?.name === 'nether_gold_ore').length;
  const nuggets = countItem(bot, 'gold_nugget');
  const at = bot.entity.position;
  const there = Math.abs(at.x - (goal.x + 0.5)) < 1 && Math.abs(at.z - (goal.z + 0.5)) < 1 && Math.abs(at.y - goal.y) < 1.1;
  const pass =
    CASE === 'mine'
      ? PIGLIN
        ? !angered && left === ore.length && calmAtStart === false
        : nuggets >= 2
      : PIGLIN
        ? there && !angered && left === ore.length && calmAtStart === false
        : there;
  log.info(
    `${pass ? 'PASS' : 'FAIL'} piglin-gold (${CASE}${PIGLIN ? '' : ', no piglin'}): ${ok ? 'OK' : 'FAILED'} in ${secs} s → ${res.slice(0, 300)} | piglin ${PIGLIN ? (angered ? 'ANGERED' : 'calm') : 'none'}, ore left ${left} of ${ore.length}, gold nuggets ${nuggets}, at ${at.x.toFixed(1)} ${at.y.toFixed(1)} ${at.z.toFixed(1)}${CASE === 'walk' ? ` (${there ? 'at the goal' : 'not at the goal'})` : ''}`,
  );
  cmd(`clear ${name}`);
  nether(`kill @e[type=!player,x=${X},y=${Y},z=${Z},distance=..24]`);
  nether(`forceload remove ${X - 16} ${Z - 16} ${X + 16} ${Z + 16}`);
  cmd('gamerule spawn_mobs true');
  await sleep(500);
  bot.quit();
  setTimeout(() => process.exit(pass ? 0 : 1), 300);
}

main().catch((e) => {
  console.error(e);
  cmd('gamerule spawn_mobs true');
  process.exit(1);
});
