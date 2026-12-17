// Crafting checks against a real server, no LLM: recipes that take one kind of planks when the
// inventory holds several kinds of wood.
//
//   npm run test:crafting -- [--server-cmd server/cmd.txt]
//
// Connects one bot on a stone platform in the sky (x/z 5100, y 200) with a crafting table, then for
// each case clears the inventory, gives the items with console commands and calls craftItem (or smeltItem).

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { countItem } from '../../src/bot/inventory.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { inFurnace } from '../../src/skills/base.js';
import { SkillRegistry } from '../../src/skills/registry.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' }, case: { type: 'string' } } });
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = 5100, Y = 200, Z = 5100;

const CASES: Array<{
  name: string;
  give: Array<[string, number]>;
  craft?: [string, number];
  smelt?: [string, string, number];
  expect: Record<string, number>;
  /** No crafting table on the platform: the craft has to make and place one. */
  noTable?: boolean;
  /** The craft should fail with an error matching this (and still meet `expect`). */
  throws?: RegExp;
  /** The action's time limit (default 60 s). */
  limitMs?: number;
  /** Then a second call, smeltItem(input, 'auto', 0), that goes back and collects what is left cooking. */
  collectAfter?: boolean;
  /** Given between the first call and the collecting one. */
  between?: Array<[string, number]>;
  /** The platform's table moved 14 blocks off, at the end of a stone walkway. */
  farTable?: boolean;
  /** The bot should end within this many blocks of where it started. */
  stayWithin?: number;
  /** A furnace beside the platform opened just before, and left open. */
  strayFurnace?: boolean;
  /** One of the bag's stacks of its second item picked up onto the cursor, and the slot it left filled again. */
  cursorStack?: boolean;
}> = [
  // Two oak planks and a dark oak log: no third oak plank, so make a full set of dark oak planks.
  { name: 'mixed wood, no log of the short kind', give: [['oak_planks', 2], ['dark_oak_log', 1], ['stick', 2]], craft: ['wooden_pickaxe', 1], expect: { wooden_pickaxe: 1 } },
  // Two oak planks and an oak log: top up the oak planks.
  { name: 'mixed wood, log of the short kind', give: [['oak_planks', 2], ['oak_log', 1], ['birch_log', 1], ['stick', 2]], craft: ['wooden_pickaxe', 1], expect: { wooden_pickaxe: 1, birch_log: 1 } },
  // Planks of two kinds where any will do, no logs (recording 34: "2 more oak_planks (need 6, have 4)").
  { name: 'shield from oak and birch planks', give: [['oak_planks', 4], ['birch_planks', 2], ['iron_ingot', 1]], craft: ['shield', 1], expect: { shield: 1 } },
  { name: 'table from oak and spruce planks', give: [['oak_planks', 2], ['spruce_planks', 2]], craft: ['crafting_table', 1], noTable: true, expect: { crafting_table: 1 } },
  // Logs only: planks and sticks on the way.
  { name: 'logs only', give: [['spruce_log', 2]], craft: ['wooden_pickaxe', 1], expect: { wooden_pickaxe: 1 } },
  // No table near and wood for the bed or the table, not both (run 14 made the table from the log the
  // bed's planks were to come from, then had 1 plank at the table): keep the wood, and say to mine a log.
  {
    name: 'bed, no table near, wood for only one of them',
    give: [['brown_wool', 3], ['oak_planks', 1], ['acacia_log', 1]],
    craft: ['brown_bed', 1],
    noTable: true,
    throws: /more planks: mine a log/,
    expect: { brown_wool: 3, planks: 5 },
  },
  // No table near and wood for both: the table first, from planks left over after the bed's three.
  { name: 'bed, no table near, wood for both', give: [['white_wool', 3], ['oak_log', 2]], craft: ['white_bed', 1], noTable: true, expect: { white_bed: 1 } },
  // Wood for the table and not much more (run 18 left its table with one log, made sticks from the
  // log down a mine and could not make the table its pickaxe needed): take the table along.
  { name: 'little wood left: take the table along', give: [['oak_log', 2], ['stick', 2], ['cobblestone', 3]], craft: ['stone_pickaxe', 1], noTable: true, expect: { stone_pickaxe: 1, crafting_table: 1, oak_log: 1 } },
  // Recording 44's bag in the Nether: a table carried, 3 planks, 2 feathers, 8 flint and no sticks.
  { name: 'arrows from feathers and flint, sticks on the way', give: [['crafting_table', 1], ['oak_planks', 3], ['feather', 2], ['flint', 8]], craft: ['arrow', 8], noTable: true, expect: { arrow: 8, flint: 6, feather: 0 } },
  // A table in the bag and the only one put down 14 blocks off: put this one down, don't walk there.
  { name: 'table in the bag, old one far off', give: [['crafting_table', 1], ['stick', 2], ['cobblestone', 3]], craft: ['stone_pickaxe', 1], farTable: true, stayWithin: 4, expect: { stone_pickaxe: 1, crafting_table: 1 } },
  // A furnace put down to smelt is picked up again once it is empty, to carry on.
  {
    name: 'smelt and take the furnace along',
    give: [['furnace', 1], ['stone_pickaxe', 1], ['raw_iron', 2], ['coal', 1]],
    smelt: ['raw_iron', 'auto', 2],
    expect: { iron_ingot: 2, furnace: 1 },
  },
  // More than one action's time to smelt (10 s an ingot): the first call leaves some cooking, and
  // inFurnace() counts them; collecting waits for them and takes the furnace along after.
  {
    name: 'smelt past the time limit, then collect',
    give: [['furnace', 1], ['stone_pickaxe', 1], ['raw_iron', 4], ['coal', 1]],
    smelt: ['raw_iron', 'auto', 4],
    limitMs: 17_000,
    collectAfter: true,
    expect: { iron_ingot: 4, furnace: 1 },
  },
  // The fire goes out after one ingot (a spare wooden pickaxe was all there was to burn), and coal
  // turns up later: collecting lights it again (recording 34 waited 56 s a turn by the cold furnace,
  // coal in its bag, for 10 minutes).
  {
    name: 'cold furnace, coal found since',
    give: [['furnace', 1], ['stone_pickaxe', 1], ['wooden_pickaxe', 1], ['raw_iron', 3]],
    smelt: ['raw_iron', 'auto', 3],
    limitMs: 40_000,
    collectAfter: true,
    between: [['coal', 1]],
    expect: { iron_ingot: 3 },
  },
  // The same with nothing to burn: the raw iron comes back out, to go in again once there is fuel.
  {
    name: 'cold furnace, nothing to burn',
    give: [['furnace', 1], ['stone_pickaxe', 1], ['wooden_pickaxe', 1], ['raw_iron', 3]],
    smelt: ['raw_iron', 'auto', 3],
    limitMs: 40_000,
    collectAfter: true,
    expect: { iron_ingot: 1, raw_iron: 2 },
  },
  // Planks the only fuel: two are kept back for sticks (recording 62 burnt its last wood 25 blocks
  // down and then had none for sticks when its iron pickaxe wore out).
  {
    name: 'two planks kept back from the fire',
    give: [['furnace', 1], ['stone_pickaxe', 1], ['raw_iron', 2], ['oak_planks', 3]],
    smelt: ['raw_iron', 'auto', 2],
    limitMs: 40_000,
    expect: { iron_ingot: 1, oak_planks: 2 },
  },
  // Nothing to burn at all: the food stays in the bag, not shut in a cold furnace (recording 46 put 9
  // raw mutton in one with no fuel and went off to mine coal).
  {
    name: 'nothing to burn: the meat stays in the bag',
    give: [['furnace', 1], ['mutton', 9]],
    smelt: ['mutton', 'auto', 9],
    limitMs: 30_000,
    throws: /No fuel/,
    expect: { mutton: 9 },
  },
  // A full bag: 8 logs in one slot and dirt in the other 35. The planks need a slot of their own
  // (recording 41: "Crafting oak_planks produced nothing" with no slot free); junk makes one.
  { name: 'full bag: planks from a stack of logs', give: [['oak_log', 8], ['dirt', 35 * 64]], craft: ['oak_planks', 4], expect: { oak_planks: 4 } },
  // A furnace left open (an action cut short, or a block put against it): the server ignores clicks
  // in the inventory until it is shut. Recording 45 failed makeIronArmor three turns running on "The
  // server did not answer a click on slot 18 (window 0)", until it walked off far enough for the
  // server to shut it.
  { name: 'a furnace left open: planks in the inventory grid', give: [['oak_log', 1]], craft: ['oak_planks', 4], strayFurnace: true, expect: { oak_planks: 4 } },
  // Recording 59's leggings and boots: 11 raw iron, coal, a furnace and cobblestone for two more by
  // the table. In one furnace that is 110 s, two actions and more; in three, one action, and the
  // furnaces come along after.
  {
    name: 'a big batch in three furnaces at once',
    give: [['furnace', 1], ['stone_pickaxe', 1], ['raw_iron', 11], ['coal', 5], ['cobblestone', 40]],
    smelt: ['raw_iron', 'auto', 11],
    expect: { iron_ingot: 11, furnace: 3 },
  },
  // The same cut short: what is left in each of the three is collected by the next call.
  // A full bag and a stack on the cursor (side run 15: every craft failed at once on "Inventory is
  // full; cannot put the held item back", four turns in three seconds). With junk in the bag, the
  // craft makes room before it starts; with none, the cursor's stack is thrown out.
  { name: 'a stack on the cursor and a full bag of junk', give: [['oak_log', 1], ['dirt', 35 * 64]], craft: ['oak_planks', 4], cursorStack: true, expect: { oak_planks: 4 } },
  { name: 'a stack on the cursor and a full bag, no junk', give: [['oak_log', 1], ['raw_iron', 35 * 64]], craft: ['oak_planks', 4], cursorStack: true, expect: { oak_planks: 4, raw_iron: 35 * 64 } },
  {
    name: 'a big batch past the time limit, then collect from every furnace',
    give: [['furnace', 3], ['stone_pickaxe', 1], ['raw_iron', 11], ['coal', 5]],
    smelt: ['raw_iron', 'auto', 11],
    limitMs: 34_000,
    collectAfter: true,
    expect: { iron_ingot: 11, furnace: 3 },
  },
];

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Craft${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`forceload add ${X - 8} ${Z - 8} ${X + 8} ${Z + 8}`);
  cmd(`fill ${X - 4} ${Y} ${Z - 4} ${X + 4} ${Y} ${Z + 4} stone`);
  cmd(`fill ${X - 4} ${Y + 1} ${Z - 4} ${X + 4} ${Y + 4} ${Z + 4} air`);
  cmd(`setblock ${X + 2} ${Y + 1} ${Z} crafting_table`);
  await sleep(1500);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${X + 0.5} ${Y + 1} ${Z + 0.5}`);
  await Promise.race([moved, sleep(5000)]);
  await sleep(1500);
  const skills = new SkillRegistry().all();
  const craft = skills.find((d) => d.name === 'craftItem')!;
  const smelt = skills.find((d) => d.name === 'smeltItem')!;
  let failed = 0;
  const cases = CASES.filter((c) => !values.case || c.name.includes(values.case));
  for (const c of cases) {
    cmd(`clear ${name}`);
    if (c.noTable || c.farTable) cmd(`setblock ${X + 2} ${Y + 1} ${Z} air`);
    if (c.farTable) {
      cmd(`fill ${X + 5} ${Y} ${Z} ${X + 14} ${Y} ${Z} stone`);
      cmd(`setblock ${X + 14} ${Y + 1} ${Z} crafting_table`);
    }
    if (c.stayWithin) {
      cmd(`tp ${name} ${X + 0.5} ${Y + 1} ${Z + 0.5}`);
      await sleep(500);
    }
    const start = bot.entity.position.clone();
    await sleep(500);
    for (const [item, n] of c.give) cmd(`give ${name} ${item} ${n}`);
    await sleep(1000);
    if (c.strayFurnace) {
      cmd(`setblock ${X - 2} ${Y + 1} ${Z} furnace`);
      await sleep(800);
      const furnace = bot.blockAt(new Vec3(X - 2, Y + 1, Z));
      const opened = once(bot as unknown as NodeJS.EventEmitter, 'windowOpen', { signal: AbortSignal.timeout(5000) }).catch(() => undefined);
      if (furnace) await bot.activateBlock(furnace).catch(() => {});
      await opened;
      log.info(`  open before the craft: ${bot.currentWindow ? String(bot.currentWindow.type) : 'nothing'}`);
    }
    if (c.cursorStack) {
      const filler = c.give[1]![0];
      const stack = bot.inventory.items().find((i) => i.name === filler);
      if (stack) await bot.clickWindow(stack.slot, 0, 0).catch(() => {});
      await sleep(500);
      cmd(`give ${name} ${filler} 64`);
      await sleep(1000);
      const held = (bot.inventory as unknown as { selectedItem?: { count: number; name: string } | null }).selectedItem;
      log.info(`  before the craft: ${held ? `${held.count} ${held.name}` : 'nothing'} on the cursor, ${bot.inventory.emptySlotCount()} slots free`);
    }
    const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + (c.limitMs ?? 60_000), log: () => {} };
    let result: string;
    try {
      result = String(c.smelt ? await smelt.run(ctx, ...c.smelt) : await craft.run(ctx, ...c.craft!));
      if (c.collectAfter && c.smelt) {
        const left = inFurnace(ctx, c.smelt[0]);
        for (const [item, n] of c.between ?? []) cmd(`give ${name} ${item} ${n}`);
        if (c.between) await sleep(1000);
        const ctx2: SkillContext = { ...ctx, deadline: Date.now() + 60_000 };
        result += ` | ${left} left in the furnace | then: ${String(await smelt.run(ctx2, c.smelt[0], 'auto', 0))} | left now ${inFurnace(ctx2, c.smelt[0])}`;
        if (left === 0 || inFurnace(ctx2, c.smelt[0]) !== 0) result = `threw: expected some left cooking after the first call and none after collecting: ${result}`;
      }
    } catch (err) {
      result = `threw: ${(err as Error).message}`;
    }
    const threw = result.startsWith('threw: ');
    const moved = bot.entity.position.distanceTo(start);
    if (c.stayWithin && moved > c.stayWithin) result += ` | moved ${moved.toFixed(1)} blocks`;
    const ok =
      Object.entries(c.expect).every(([item, n]) => countItem(bot, item) >= n) &&
      (c.throws ? threw && c.throws.test(result) : !threw) &&
      (!c.stayWithin || moved <= c.stayWithin);
    if (!ok) failed++;
    const inv = bot.inventory.items().map((i) => `${i.count} ${i.name}`).join(', ');
    log.info(`${ok ? 'PASS' : 'FAIL'} ${c.name}: ${result} | inventory: ${inv}`);
    if (c.strayFurnace) cmd(`setblock ${X - 2} ${Y + 1} ${Z} air`);
    if (c.cursorStack) {
      // The thrown stack, before the next case's bag picks it up.
      cmd(`kill @e[type=item,x=${X},y=${Y},z=${Z},distance=..16]`);
      await sleep(500);
    }
    if (c.smelt) {
      // Furnaces left standing (with something still in them, say): gone before the next case.
      cmd(`fill ${X - 4} ${Y + 1} ${Z - 4} ${X + 4} ${Y + 4} ${Z + 4} air replace furnace`);
      await sleep(500);
    }
    if (c.noTable || c.farTable) {
      // Take away a table the craft put down, and put the platform's back.
      cmd(`fill ${X - 4} ${Y + 1} ${Z - 4} ${X + 4} ${Y + 4} ${Z + 4} air`);
      if (c.farTable) cmd(`fill ${X + 5} ${Y} ${Z} ${X + 14} ${Y + 1} ${Z} air`);
      cmd(`setblock ${X + 2} ${Y + 1} ${Z} crafting_table`);
      await sleep(500);
    }
  }
  cmd(`clear ${name}`);
  cmd(`fill ${X - 4} ${Y + 1} ${Z - 4} ${X + 4} ${Y + 4} ${Z + 4} air`);
  bot.quit();
  log.info(failed ? `${failed} of ${cases.length} crafting cases failed` : `PASS: all ${cases.length} crafting cases`);
  setTimeout(() => process.exit(failed ? 1 : 0), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
