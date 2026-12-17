import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shieldFacing } from '../../src/bot/combat.js';

/** The facing's angle from +z toward +x, in degrees. */
const deg = (f: { x: number; z: number }) => (Math.atan2(f.x, f.z) * 180) / Math.PI;

test('an archer 20 degrees off the box axis: face the diagonal on its side', () => {
  // The crossbow piglin of the test run, 1.9 west and 5.2 south of the bot (-20 degrees).
  assert.equal(Math.round(deg(shieldFacing(-1.89, 5.24))), -45);
  assert.equal(Math.round(deg(shieldFacing(Math.sin(0.35), Math.cos(0.35)))), 45);
  // In the other quadrants too.
  assert.equal(Math.round(deg(shieldFacing(5, -2))), 135);
  assert.equal(Math.round(deg(shieldFacing(-5, -2))), -135);
});

test('an archer right on an axis: face it; just off it: the diagonal on its side', () => {
  assert.equal(Math.round(deg(shieldFacing(0, 8))), 0);
  assert.equal(Math.round(deg(shieldFacing(8, 0))), 90);
  assert.equal(Math.round(deg(shieldFacing(0, -8))), 180);
  assert.equal(Math.round(deg(shieldFacing(Math.sin(0.035), Math.cos(0.035)))), 45);
});

test('an archer on the diagonal: face it', () => {
  assert.equal(Math.round(deg(shieldFacing(4, 4))), 45);
});

test('the facing is a unit vector', () => {
  const f = shieldFacing(3, -7);
  assert.ok(Math.abs(Math.hypot(f.x, f.z) - 1) < 1e-9);
});
