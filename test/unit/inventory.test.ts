import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gainedWorth, inventoryCounts, inventoryDelta } from '../../src/bot/inventory.js';
import type { Bot } from 'mineflayer';

test('gainedWorth: raw ore and ingots count; stone cut through and mob drops do not', () => {
  // The gold helmet's turns: a dig that cooked its raw gold away gained only stone; the next gained ore.
  assert.deepEqual(gainedWorth(inventoryDelta({ coal: 3, crafting_table: 1 }, { coal: 2, cobbled_deepslate: 55 })), []);
  assert.deepEqual(gainedWorth({ cobbled_deepslate: 58, raw_gold: 2, coal: -1, furnace: -1 }), ['raw_gold']);
  assert.deepEqual(gainedWorth({ gold_ingot: 3, cobblestone: 29 }), ['gold_ingot']);
  assert.deepEqual(gainedWorth({ rotten_flesh: 2, bone: 1, oak_sapling: 1, dirt: 4 }), []);
  assert.deepEqual(gainedWorth({ raw_iron: -3, iron_ingot: 0 }), []);
});

test('inventoryCounts: an item on the cursor mid-move still counts', () => {
  const sword = { name: 'iron_sword', count: 1 };
  const slots: Array<{ name: string; count: number } | null> = new Array(46).fill(null);
  slots[6] = { name: 'iron_chestplate', count: 1 };
  const inventory = { slots, items: () => [{ name: 'cobblestone', count: 12 }], selectedItem: sword as typeof sword | null };
  const bot = { inventory, currentWindow: null } as unknown as Bot;
  assert.deepEqual(inventoryCounts(bot), { cobblestone: 12, iron_chestplate: 1, iron_sword: 1 });
  // Put down in the hotbar: counted once, from there.
  inventory.selectedItem = null;
  inventory.items = () => [{ name: 'cobblestone', count: 12 }, sword];
  assert.deepEqual(inventoryCounts(bot), { cobblestone: 12, iron_sword: 1, iron_chestplate: 1 });
  // A furnace open: its cursor counts, the bag's is the same object only once.
  (bot as unknown as { currentWindow: unknown }).currentWindow = { selectedItem: { name: 'raw_iron', count: 3 } };
  assert.equal(inventoryCounts(bot).raw_iron, 3);
});
