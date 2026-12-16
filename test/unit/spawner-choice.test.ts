import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refundSpawnerTry, spawnerChoice } from '../../src/skills/spawners.js';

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

test('break turns cut short by a reflex are not counted, four times at most (recording 85)', () => {
  // Recording 85: two break turns at a zombie spawner, each cut short by a zombie from the cage.
  const t = { breaks: 0, leaves: 0 };
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(spawnerChoice({ ...base, mob: 'zombie', ...t }), { act: 'break' });
    t.breaks++;
    assert.equal(refundSpawnerTry(t, 'break'), true);
  }
  // Before, the third turn was sent away: "could not break it".
  assert.deepEqual(spawnerChoice({ ...base, mob: 'zombie', breaks: 2 }), { act: 'leave', why: 'could not break it' });
  assert.deepEqual(spawnerChoice({ ...base, mob: 'zombie', ...t }), { act: 'break' });
  // Two more cut short, then they count.
  t.breaks++;
  assert.equal(refundSpawnerTry(t, 'break'), true);
  t.breaks++;
  assert.equal(refundSpawnerTry(t, 'break'), true);
  t.breaks += 2;
  assert.equal(refundSpawnerTry(t, 'break'), false);
  assert.deepEqual(spawnerChoice({ ...base, mob: 'zombie', ...t }), { act: 'leave', why: 'could not break it' });
  // A leave turn the same way.
  const l = { breaks: 2, leaves: 1 };
  assert.equal(refundSpawnerTry(l, 'leave'), true);
  assert.deepEqual(l, { breaks: 2, leaves: 0, refunds: 1 });
});
