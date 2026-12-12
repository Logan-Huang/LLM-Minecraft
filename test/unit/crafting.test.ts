import assert from 'node:assert/strict';
import { test } from 'node:test';
import minecraftData from 'minecraft-data';
import { anyPlanks, enoughWithAnyPlanks } from '../../src/bot/crafting.js';

test('anyPlanks: a shield, a table, sticks, a bed take any planks; a door, a boat, a sign take their own', () => {
  for (const r of ['shield', 'crafting_table', 'stick', 'chest', 'wooden_pickaxe', 'white_bed', 'bowl']) assert.equal(anyPlanks(r, 'oak_planks'), true, r);
  assert.equal(anyPlanks('oak_door', 'oak_planks'), false);
  assert.equal(anyPlanks('dark_oak_boat', 'dark_oak_planks'), false);
  assert.equal(anyPlanks('crimson_sign', 'crimson_planks'), false);
  assert.equal(anyPlanks('bamboo_raft', 'bamboo_planks'), false);
  // Oak is no part of "dark_oak" here: the dark oak door's planks are its own.
  assert.equal(anyPlanks('dark_oak_door', 'oak_planks'), true);
  assert.equal(anyPlanks('shield', 'iron_ingot'), false);
});

test('enoughWithAnyPlanks: 4 oak and 2 birch planks and an ingot make a shield, as in the game', () => {
  const mc = minecraftData('26.1');
  const id = (n: string) => mc.itemsByName[n]!.id;
  const nameOf = (i: number) => mc.items[i]?.name ?? '';
  // The oak variant, as minecraft-data lists it: 6 oak planks and an iron ingot.
  const shield = { result: { id: id('shield') }, delta: [{ id: id('oak_planks'), count: -6 }, { id: id('iron_ingot'), count: -1 }, { id: id('shield'), count: 1 }] };
  const held = [
    { name: 'oak_planks', count: 4 },
    { name: 'birch_planks', count: 2 },
    { name: 'iron_ingot', count: 1 },
  ];
  assert.equal(enoughWithAnyPlanks(shield, 1, nameOf, held), true);
  assert.equal(enoughWithAnyPlanks(shield, 1, nameOf, held.slice(0, 2)), false, 'no ingot');
  assert.equal(enoughWithAnyPlanks(shield, 1, nameOf, [{ name: 'oak_planks', count: 4 }, { name: 'iron_ingot', count: 1 }]), false, '4 planks');
  // A door takes its own planks only.
  const door = { result: { id: id('oak_door') }, delta: [{ id: id('oak_planks'), count: -6 }, { id: id('oak_door'), count: 3 }] };
  assert.equal(enoughWithAnyPlanks(door, 1, nameOf, held), false);
});
