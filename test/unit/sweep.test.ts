import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import { installSweepGuard, sweepCatches } from '../../src/bot/sweep.js';

const me = { x: 0, y: 64, z: 0 };
const zombie = (x: number, z: number, y = 64) => ({ x, y, z, width: 0.6, height: 1.95 });
const piglin = zombie;

test('a piglin a block from the target is caught by the sweep; one three blocks off, or far from the bot, is not', () => {
  assert.equal(sweepCatches(me, zombie(0, -2), piglin(1, -2)), true);
  assert.equal(sweepCatches(me, zombie(0, -2), piglin(0.8, -2.6)), true);
  assert.equal(sweepCatches(me, zombie(0, -2), piglin(3, -2)), false);
  // Beside the target but over 3 blocks from the bot.
  assert.equal(sweepCatches(me, zombie(0, -2.5), piglin(0, -3.9)), false);
});

test('one on a ledge well above or below the target is out of the sweep', () => {
  assert.equal(sweepCatches(me, zombie(0, -2), piglin(1, -2, 66.5)), false);
  assert.equal(sweepCatches(me, zombie(0, -2), piglin(1, -2, 61.5)), false);
});

test('the guard lets through a hit on a target with no position (a part of the dragon) with an enderman about', () => {
  const hits: number[] = [];
  const enderman = { id: 7, name: 'enderman', position: new Vec3(30, 64, 0), width: 0.6, height: 2.9, isValid: true };
  const bot = {
    heldItem: { name: 'iron_sword' },
    entity: { onGround: true, position: new Vec3(0, 64, 0) },
    entities: { 7: enderman },
    attack: (t: { id: number }) => hits.push(t.id),
  };
  installSweepGuard(bot as never);
  (bot.attack as (t: unknown) => void)({ id: 5 });
  assert.deepEqual(hits, [5]);
  // One right beside the target is still held.
  const zombie = { id: 9, name: 'zombie', position: new Vec3(0, 64, -2), width: 0.6, height: 1.95, isValid: true };
  enderman.position = new Vec3(1, 64, -2);
  (bot.attack as (t: unknown) => void)(zombie);
  assert.deepEqual(hits, [5]);
});
