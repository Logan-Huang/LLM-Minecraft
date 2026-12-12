import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sweepCatches } from '../../src/bot/sweep.js';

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
