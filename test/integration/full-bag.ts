// Mining into a full bag against a real server, no LLM (recording 46): every slot taken by things
// kept (cobblestone a block over two stacks), gravel behind stone. mineBlock makes room first; one
// slot freed is filled by the stone dug on the way, and the gravel has nowhere to go.
//
//   npm run test:full-bag -- [--server-cmd server/cmd.txt] [--case gravel|hunt|shaft|pocket]
//
// A box of stone in the sky at x/z 5400, y 200: the bot in a cell two high, andesite two blocks deep
// in front of it, then two gravel. mineBlock('gravel', 2) has to dig through to them.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { freeSlots } from '../../src/bot/housekeeping.js';
import { countItem } from '../../src/bot/inventory.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { SkillRegistry } from '../../src/skills/registry.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' }, case: { type: 'string', default: 'gravel' } } });
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = 5400, Y = 200, Z = 5400;

// 33 slots of things a player keeps, and 129 cobblestone (three slots): 36, the whole bag.
const KEPT: Array<[string, number]> = [
  ['iron_pickaxe', 1], ['stone_shovel', 1], ['iron_sword', 1], ['bow', 1], ['flint_and_steel', 1], ['bucket', 1],
  ['water_bucket', 1], ['white_bed', 1], ['torch', 6], ['coal', 5], ['diamond', 3], ['raw_gold', 3],
  ['cooked_mutton', 5], ['oak_log', 2], ['stick', 1], ['arrow', 8], ['string', 1], ['egg', 2], ['potato', 1],
  ['cooked_chicken', 2], ['flint', 8], ['emerald', 1], ['lapis_lazuli', 4], ['redstone', 4], ['iron_ingot', 3],
  ['gold_ingot', 2], ['oak_planks', 4], ['birch_planks', 4], ['feather', 1], ['leather', 1], ['paper', 1],
  ['book', 1], ['bread', 2],
];

// Recording 69's bag back at the surface after the Nether: no slot free, nothing in it that counted as
// junk, and 30 animals killed in 33 turns for no meat. The 'hunt' case: a cow beside the bot on a
// grass floor in the sky; attack('cow') has to make room for the beef.
const R69: Array<[string, number]> = [
  ['nether_brick_fence', 15], ['redstone', 13], ['torch', 8], ['arrow', 7], ['gold_nugget', 7], ['lapis_lazuli', 7], ['black_wool', 7], ['cobblestone', 7],
  ['coal', 5], ['rotten_flesh', 5], ['warped_stem', 4], ['gravel', 4], ['bone', 4], ['stick', 4], ['cooked_mutton', 3], ['raw_copper', 3], ['raw_iron', 3],
  ['blaze_rod', 3], ['diamond', 2], ['stone_pickaxe', 1], ['stone_pickaxe', 1], ['furnace', 2], ['cobbled_deepslate', 2], ['bucket', 1], ['crafting_table', 1],
  ['spruce_sapling', 1], ['warped_planks', 1], ['bow', 1], ['carrot', 1], ['water_bucket', 1], ['flint_and_steel', 1], ['white_bed', 1], ['stone_shovel', 1],
  ['iron_sword', 1], ['stone_axe', 1], ['stone_sword', 1],
];

async function hunt() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Hunt${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  const HX = X + 40;
  cmd(`forceload add ${HX - 10} ${Z - 10} ${HX + 10} ${Z + 10}`);
  cmd(`fill ${HX - 6} ${Y} ${Z - 6} ${HX + 6} ${Y + 4} ${Z + 6} glass`);
  cmd(`fill ${HX - 5} ${Y} ${Z - 5} ${HX + 5} ${Y} ${Z + 5} grass_block`);
  cmd(`fill ${HX - 5} ${Y + 1} ${Z - 5} ${HX + 5} ${Y + 4} ${Z + 5} air`);
  cmd(`kill @e[type=!player,x=${HX},y=${Y},z=${Z},distance=..20]`);
  cmd(`gamemode survival ${name}`);
  await sleep(1500);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${HX + 0.5} ${Y + 1} ${Z + 0.5} 0 0`);
  await Promise.race([moved, sleep(5000)]);
  await sleep(1000);
  cmd(`clear ${name}`);
  await sleep(500);
  for (const [item, n] of R69) cmd(`give ${name} ${item} ${n}`);
  cmd(`summon cow ${HX + 0.5} ${Y + 1} ${Z + 3.5} {NoAI:1b}`);
  await sleep(2000);
  const free0 = freeSlots(bot);
  const attack = new SkillRegistry().get('attack')!;
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 40_000, log: (m) => log.info(`  ${m}`) };
  let result: string;
  try {
    result = String(await attack.run(ctx, 'cow', 25));
  } catch (err) {
    result = `threw: ${(err as Error).message}`;
  }
  await sleep(1500);
  const beef = countItem(bot, 'beef');
  const ok = free0 === 0 && beef >= 1;
  log.info(`${ok ? 'PASS' : 'FAIL'} full bag, cow: ${result} | free slots at the start ${free0}, beef ${beef}, now free ${freeSlots(bot)}`);
  cmd(`clear ${name}`);
  cmd(`kill @e[type=item,x=${HX},y=${Y},z=${Z},distance=..20]`);
  cmd(`forceload remove ${HX - 10} ${Z - 10} ${HX + 10} ${Z + 10}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

// Recording 76's bag in the Nether (turn 180): no slot free, 204 netherrack, the stone pickaxe just
// worn out, at the foot of a shaft it had dug 17 down. Crafting sticks for a new pickaxe "produced
// nothing: no free slot in the bag for it, and nothing to drop as junk". The 'shaft' case: a 1x1
// netherrack shaft in the sky, the bot at its foot with that bag (armour and shield worn), and the
// plan's own two crafts, sticks and then a stone pickaxe.
const R76: Array<[string, number]> = [
  ['netherrack', 204], ['arrow', 29], ['cobblestone', 23], ['oak_planks', 4], ['cooked_mutton', 4], ['string', 4], ['coal', 3], ['cooked_porkchop', 3],
  ['cooked_chicken', 3], ['raw_iron', 3], ['oak_log', 3], ['porkchop', 3], ['torch', 2], ['mossy_cobblestone', 2], ['raw_gold', 2], ['feather', 2],
  ['gravel', 2], ['crimson_stem', 2], ['furnace', 2], ['stone_axe', 1], ['flint_and_steel', 1], ['bucket', 1], ['white_bed', 1], ['chicken', 1],
  ['bow', 1], ['oak_sapling', 1], ['iron_sword', 1], ['snowball', 1], ['beef', 1], ['stone_sword', 1], ['leather', 1], ['crafting_table', 1],
  ['water_bucket', 1],
];

async function shaft() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Shaft${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  const SX = X + 80;
  cmd(`forceload add ${SX - 10} ${Z - 10} ${SX + 10} ${Z + 10}`);
  cmd(`fill ${SX - 4} ${Y - 3} ${Z - 4} ${SX + 4} ${Y + 6} ${Z + 4} netherrack`);
  cmd(`fill ${SX} ${Y + 1} ${Z} ${SX} ${Y + 6} ${Z} air`);
  cmd(`kill @e[type=item,x=${SX},y=${Y},z=${Z},distance=..20]`);
  cmd(`gamemode survival ${name}`);
  await sleep(1500);
  // A loaded server runs the commands late (18 s behind once, generating these chunks): wait for each.
  const until = async (done: () => boolean, ms: number) => {
    for (const end = Date.now() + ms; !done() && Date.now() < end; ) await sleep(250);
  };
  cmd(`tp ${name} ${SX + 0.5} ${Y + 1} ${Z + 0.5} 0 0`);
  await until(() => bot.entity.position.distanceTo(new Vec3(SX + 0.5, Y + 1, Z + 0.5)) < 1 && bot.blockAt(new Vec3(SX + 1, Y + 1, Z))?.name === 'netherrack', 40_000);
  await sleep(1000);
  cmd(`clear ${name}`);
  await sleep(500);
  cmd(`item replace entity ${name} armor.head with golden_helmet`);
  cmd(`item replace entity ${name} armor.chest with iron_chestplate`);
  cmd(`item replace entity ${name} armor.feet with iron_boots`);
  cmd(`item replace entity ${name} weapon.offhand with shield`);
  for (const [item, n] of R76) cmd(`give ${name} ${item} ${n}`);
  await until(() => countItem(bot, 'water_bucket') > 0 && bot.inventory.slots[45]?.name === 'shield', 40_000);
  await sleep(1000);
  const free0 = freeSlots(bot);
  const { craftItem } = await import('../../src/skills/base.js');
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 60_000, log: (m) => log.info(`  ${m}`) };
  let result: string;
  try {
    if (countItem(bot, 'stick') < 2) await craftItem(ctx, 'stick', 4);
    result = String(await craftItem(ctx, 'stone_pickaxe', 1));
  } catch (err) {
    result = `threw: ${(err as Error).message}`;
  }
  const picks = countItem(bot, 'stone_pickaxe');
  const ok = free0 === 0 && picks >= 1;
  log.info(`${ok ? 'PASS' : 'FAIL'} full bag, shaft: ${result} | free slots at the start ${free0}, stone pickaxes ${picks}, sticks ${countItem(bot, 'stick')}, netherrack ${countItem(bot, 'netherrack')}, now free ${freeSlots(bot)}`);
  cmd(`clear ${name}`);
  cmd(`kill @e[type=item,x=${SX},y=${Y},z=${Z},distance=..20]`);
  cmd(`fill ${SX - 4} ${Y - 3} ${Z - 4} ${SX + 4} ${Y + 6} ${Z + 4} air`);
  cmd(`forceload remove ${SX - 10} ${Z - 10} ${SX + 10} ${Z + 10}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

// Recording 77's bag at its gold (turn 78): no slot free, 6 gold ingots, and only 9 redstone over
// what is kept. It had mined the gold out of the deepslate by the bedrock: no junk hole to dig (it
// needs two blocks down), no room to throw. Its golden helmet "produced nothing: no free slot in the
// bag for it, and nothing to drop as junk", 5 turns running. The 'pocket' case: the bot in a cell
// two high in a box of bedrock, a crafting table in its wall, iron armour and the shield worn (the
// helmet slot empty), that bag, and the plan's craft.
const R77: Array<[string, number]> = [
  ['cobbled_deepslate', 79], ['snowball', 44], ['cobblestone', 36], ['redstone', 9], ['arrow', 8], ['torch', 7], ['gold_ingot', 6], ['rotten_flesh', 5],
  ['flint', 5], ['cooked_mutton', 4], ['raw_gold', 4], ['leather', 3], ['gravel', 3], ['cooked_chicken', 2], ['coal', 2], ['oak_sapling', 2],
  ['cooked_beef', 2], ['stick', 2], ['furnace', 2], ['water_bucket', 1], ['string', 1], ['beef', 1], ['bucket', 1], ['stone_pickaxe', 1],
  ['flint_and_steel', 1], ['raw_iron', 1], ['iron_pickaxe', 1], ['diamond', 1], ['iron_sword', 1], ['white_bed', 1], ['bow', 1], ['stone_axe', 1],
  ['diamond_pickaxe', 1],
];

async function pocket() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Pocket${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  const PX = X + 160;
  cmd(`forceload add ${PX - 10} ${Z - 10} ${PX + 10} ${Z + 10}`);
  cmd(`fill ${PX - 3} ${Y - 3} ${Z - 3} ${PX + 3} ${Y + 5} ${Z + 3} bedrock`);
  cmd(`fill ${PX} ${Y + 1} ${Z} ${PX} ${Y + 2} ${Z} air`);
  cmd(`setblock ${PX + 1} ${Y + 1} ${Z} crafting_table`);
  cmd(`kill @e[type=item,x=${PX},y=${Y},z=${Z},distance=..20]`);
  cmd(`gamemode survival ${name}`);
  await sleep(1500);
  const until = async (done: () => boolean, ms: number) => {
    for (const end = Date.now() + ms; !done() && Date.now() < end; ) await sleep(250);
  };
  cmd(`tp ${name} ${PX + 0.5} ${Y + 1} ${Z + 0.5} 0 0`);
  await until(() => bot.entity.position.distanceTo(new Vec3(PX + 0.5, Y + 1, Z + 0.5)) < 1 && bot.blockAt(new Vec3(PX + 1, Y + 1, Z))?.name === 'crafting_table', 40_000);
  await sleep(1000);
  cmd(`clear ${name}`);
  await sleep(500);
  cmd(`item replace entity ${name} armor.chest with iron_chestplate`);
  cmd(`item replace entity ${name} armor.legs with iron_leggings`);
  cmd(`item replace entity ${name} armor.feet with iron_boots`);
  cmd(`item replace entity ${name} weapon.offhand with shield`);
  for (const [item, n] of R77) cmd(`give ${name} ${item} ${n}`);
  await until(() => countItem(bot, 'diamond_pickaxe') > 0 && bot.inventory.slots[45]?.name === 'shield', 40_000);
  await sleep(1000);
  const free0 = freeSlots(bot);
  const { craftItem } = await import('../../src/skills/base.js');
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 60_000, log: (m) => log.info(`  ${m}`) };
  let result: string;
  try {
    result = String(await craftItem(ctx, 'golden_helmet', 1));
  } catch (err) {
    result = `threw: ${(err as Error).message}`;
  }
  await sleep(3000);
  const helmets = countItem(bot, 'golden_helmet');
  const ok = free0 === 0 && helmets >= 1;
  log.info(`${ok ? 'PASS' : 'FAIL'} full bag, pocket: ${result} | free slots at the start ${free0}, golden helmets ${helmets}, gold ingots ${countItem(bot, 'gold_ingot')}, redstone ${countItem(bot, 'redstone')}, cobbled deepslate ${countItem(bot, 'cobbled_deepslate')}, now free ${freeSlots(bot)}`);
  cmd(`clear ${name}`);
  cmd(`kill @e[type=item,x=${PX},y=${Y},z=${Z},distance=..20]`);
  cmd(`fill ${PX - 3} ${Y - 3} ${Z - 3} ${PX + 3} ${Y + 5} ${Z + 3} air`);
  cmd(`forceload remove ${PX - 10} ${Z - 10} ${PX + 10} ${Z + 10}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

async function main() {
  if (values.case === 'hunt') return hunt();
  if (values.case === 'shaft') return shaft();
  if (values.case === 'pocket') return pocket();
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Bag${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`forceload add ${X - 8} ${Z - 8} ${X + 8} ${Z + 8}`);
  cmd(`fill ${X - 4} ${Y - 2} ${Z - 3} ${X + 4} ${Y + 5} ${Z + 6} stone`);
  cmd(`fill ${X} ${Y + 1} ${Z} ${X} ${Y + 2} ${Z} air`);
  cmd(`fill ${X} ${Y + 1} ${Z + 1} ${X} ${Y + 2} ${Z + 2} andesite`);
  cmd(`fill ${X} ${Y + 1} ${Z + 3} ${X} ${Y + 2} ${Z + 3} gravel`);
  cmd(`kill @e[type=item,x=${X},y=${Y},z=${Z},distance=..20]`);
  cmd(`gamemode survival ${name}`);
  await sleep(1500);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${X + 0.5} ${Y + 1} ${Z + 0.5} 0 0`);
  await Promise.race([moved, sleep(5000)]);
  await sleep(1000);
  cmd(`clear ${name}`);
  await sleep(500);
  cmd(`give ${name} cobblestone 129`);
  for (const [item, n] of KEPT) cmd(`give ${name} ${item} ${n}`);
  await sleep(1500);
  const free0 = freeSlots(bot);
  const before = countItem(bot, 'gravel') + countItem(bot, 'flint');
  const mine = new SkillRegistry().get('mineBlock')!;
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 60_000, log: (m) => log.info(`  ${m}`) };
  let result: string;
  try {
    result = String(await mine.run(ctx, 'gravel', 2));
  } catch (err) {
    result = `threw: ${(err as Error).message}`;
  }
  const got = countItem(bot, 'gravel') + countItem(bot, 'flint') - before;
  const ok = free0 === 0 && got >= 2 && !result.startsWith('threw');
  const left = ['cobblestone', 'andesite'].map((n) => `${n} ${countItem(bot, n)}`).join(', ');
  log.info(`${ok ? 'PASS' : 'FAIL'} full bag, gravel behind stone: ${result} | free slots at the start ${free0}, gravel and flint got ${got}, now ${left}, free ${freeSlots(bot)}`);
  cmd(`clear ${name}`);
  cmd(`forceload remove ${X - 8} ${Z - 8} ${X + 8} ${Z + 8}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
