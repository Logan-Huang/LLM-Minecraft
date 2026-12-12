import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gainedWorth, inventoryDelta } from '../../src/bot/inventory.js';

test('gainedWorth: raw ore and ingots count; stone cut through and mob drops do not', () => {
  // The gold helmet's turns: a dig that cooked its raw gold away gained only stone; the next gained ore.
  assert.deepEqual(gainedWorth(inventoryDelta({ coal: 3, crafting_table: 1 }, { coal: 2, cobbled_deepslate: 55 })), []);
  assert.deepEqual(gainedWorth({ cobbled_deepslate: 58, raw_gold: 2, coal: -1, furnace: -1 }), ['raw_gold']);
  assert.deepEqual(gainedWorth({ gold_ingot: 3, cobblestone: 29 }), ['gold_ingot']);
  assert.deepEqual(gainedWorth({ rotten_flesh: 2, bone: 1, oak_sapling: 1, dirt: 4 }), []);
  assert.deepEqual(gainedWorth({ raw_iron: -3, iron_ingot: 0 }), []);
});
