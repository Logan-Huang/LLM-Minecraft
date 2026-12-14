import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Bot } from 'mineflayer';
import { pickaxeMakings, pickaxeUsesLeft } from '../../src/skills/nether.js';

const bag = (items: Array<[string, number, number?, number?]>) =>
  ({ inventory: { items: () => items.map(([name, count, maxDurability, durabilityUsed]) => ({ name, count, maxDurability, durabilityUsed })) } }) as unknown as Bot;

test('pickaxeUsesLeft: the uses left in every pickaxe carried, together', () => {
  // Side run 8 at 10:45: a stone one at 18, an iron one, the diamond one at 244.
  assert.equal(pickaxeUsesLeft(bag([['stone_pickaxe', 1, 131, 113], ['iron_pickaxe', 1, 250, 150], ['diamond_pickaxe', 1, 1561, 1317], ['netherrack', 64]])), 18 + 100 + 244);
  assert.equal(pickaxeUsesLeft(bag([['iron_sword', 1, 250, 0], ['netherrack', 64]])), 0, 'no pickaxe');
});

test('pickaxeMakings: the best pickaxe the bag makes, sticks from logs or planks too (side run 8)', () => {
  // Side run 8, all three worn out: 4 diamonds, 14 stone, a log, a stem pair and 1 plank, no sticks.
  const side8: Array<[string, number]> = [['diamond', 4], ['cobblestone', 5], ['cobbled_deepslate', 5], ['blackstone', 4], ['crimson_stem', 2], ['acacia_log', 1], ['oak_log', 1], ['acacia_planks', 1], ['crafting_table', 1]];
  assert.equal(pickaxeMakings(bag(side8)), 'diamond_pickaxe');
  assert.equal(pickaxeMakings(bag(side8.filter(([n]) => n !== 'diamond'))), 'stone_pickaxe');
  assert.equal(pickaxeMakings(bag([...side8.filter(([n]) => n !== 'diamond'), ['iron_ingot', 3]])), 'iron_pickaxe');
  assert.equal(pickaxeMakings(bag(side8.filter(([n]) => !/_(?:log|stem|planks)$/.test(n)))), undefined, 'nothing for sticks');
  assert.equal(pickaxeMakings(bag([['stick', 2], ['blackstone', 3]])), 'stone_pickaxe');
  assert.equal(pickaxeMakings(bag([['stick', 2], ['netherrack', 64], ['diamond', 2]])), undefined, 'nothing to make the head of');
});
