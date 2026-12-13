import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnerChoice } from '../../src/skills/spawners.js';

const base = { pickaxe: true, health: 20, crowd: 0, covered: false, breaks: 0, leaves: 0 };

test('a skeleton spawner with nothing on to stop the arrows: keep away (side run 2)', () => {
  assert.deepEqual(spawnerChoice({ ...base, mob: 'skeleton' }), { act: 'leave', why: "no chestplate or shield against its skeletons' arrows" });
  assert.equal(spawnerChoice({ ...base, mob: 'stray' })?.act, 'leave');
  // Whose mob the server didn't say: it may be skeletons.
  assert.equal(spawnerChoice({ ...base })?.act, 'leave');
});

test('a chestplate or shield on: break a skeleton spawner', () => {
  assert.deepEqual(spawnerChoice({ ...base, mob: 'skeleton', covered: true }), { act: 'break' });
});

test('zombies, spiders and cave spiders: a sword will do, no armour needed', () => {
  for (const mob of ['zombie', 'spider', 'cave_spider', 'silverfish']) assert.deepEqual(spawnerChoice({ ...base, mob }), { act: 'break' });
});

test('as before: no pickaxe, hurt, or a crowd round it means keep away; twice each at most', () => {
  assert.deepEqual(spawnerChoice({ ...base, mob: 'zombie', pickaxe: false }), { act: 'leave', why: 'no pickaxe' });
  assert.deepEqual(spawnerChoice({ ...base, mob: 'zombie', health: 9.5 }), { act: 'leave', why: 'health 10' });
  assert.deepEqual(spawnerChoice({ ...base, mob: 'zombie', crowd: 4 }), { act: 'leave', why: '4 mobs round it' });
  assert.deepEqual(spawnerChoice({ ...base, mob: 'zombie', breaks: 2 }), { act: 'leave', why: 'could not break it' });
  assert.equal(spawnerChoice({ ...base, mob: 'skeleton', leaves: 2 }), undefined);
});
