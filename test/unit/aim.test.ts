import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ARROW, SNOWBALL, solvePitch } from '../../src/bot/aim.js';

test('a near target at eye height is aimed almost straight at', () => {
  const s = solvePitch(SNOWBALL, 5, 0)!;
  assert.ok(s, 'in range');
  assert.ok(Math.abs(s.pitch) < 0.15, `pitch ${s.pitch}`);
});

test('a far target is aimed higher than the straight line, and arrows fly flatter than snowballs', () => {
  const straight = Math.atan2(20, 30);
  const snow = solvePitch(SNOWBALL, 30, 20)!;
  const arrow = solvePitch(ARROW, 30, 20)!;
  assert.ok(snow.pitch > straight + 0.05, `snowball ${snow.pitch} vs line ${straight}`);
  assert.ok(arrow.pitch > straight && arrow.pitch < snow.pitch, `arrow ${arrow.pitch}`);
});

test('a target out of reach has no solution', () => {
  assert.equal(solvePitch(SNOWBALL, 20, 60), undefined);
});
