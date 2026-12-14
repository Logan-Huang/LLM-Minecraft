import { test } from 'node:test';
import assert from 'node:assert/strict';
import minecraftData from 'minecraft-data';
import { scaffoldIds } from '../../src/bot/scaffold.js';

const mc = minecraftData('26.1');
const carrying = (items: Array<[string, number]>) => ({ inventory: { items: () => items.map(([name, count]) => ({ name, count })) } }) as never;
const names = (ids: number[]) => ids.map((id) => mc.items[id]!.name);

test('cobblestone is built with only beyond what is kept for tools', () => {
  assert.ok(!names(scaffoldIds(carrying([['cobblestone', 20]]), mc)).includes('cobblestone'));
  assert.ok(names(scaffoldIds(carrying([['cobblestone', 40], ['cobblestone', 10]]), mc)).includes('cobblestone'));
  assert.ok(names(scaffoldIds(carrying([['cobbled_deepslate', 64]]), mc)).includes('cobbled_deepslate'));
  assert.ok(names(scaffoldIds(carrying([]), mc)).includes('dirt'));
});

test('the Nether\'s own rock and nether bricks are built with', () => {
  const got = names(scaffoldIds(carrying([]), mc));
  for (const n of ['netherrack', 'basalt', 'blackstone', 'nether_bricks', 'nether_wart_block', 'warped_wart_block']) assert.ok(got.includes(n), n);
});
