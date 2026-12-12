import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ARROW, SNOWBALL, solvePitch } from '../../src/bot/aim.js';
import { Vec3 } from 'vec3';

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

test('no shot with a zombified piglin in the line of fire', async () => {
  const { inLineOfFire } = await import('../../src/skills/end.js');
  const eye = new Vec3(0, 65.62, 0);
  const blaze = new Vec3(20, 66, 0);
  const mob = (id: number, name: string, x: number, z: number, y = 64) => ({ id, name, position: new Vec3(x, y, z), height: 1.95 });
  assert.equal(inLineOfFire([mob(1, 'zombified_piglin', 10, 0.5)], eye, blaze, 9), 'zombified_piglin', 'halfway, on the line');
  assert.equal(inLineOfFire([mob(1, 'zombified_piglin', 10, 3)], eye, blaze, 9), undefined, '3 blocks to the side');
  assert.equal(inLineOfFire([mob(1, 'zombified_piglin', -5, 0)], eye, blaze, 9), undefined, 'behind the bot');
  assert.equal(inLineOfFire([mob(1, 'zombified_piglin', 25, 0)], eye, blaze, 9), undefined, 'beyond the blaze');
  assert.equal(inLineOfFire([mob(1, 'zombified_piglin', 10, 0, 61)], eye, blaze, 9), undefined, 'on the floor below the line');
  assert.equal(inLineOfFire([mob(1, 'skeleton', 10, 0)], eye, blaze, 9), undefined, 'a hostile mob can take the arrow');
  assert.equal(inLineOfFire([mob(9, 'zombified_piglin', 20, 0, 65)], eye, blaze, 9), undefined, 'the target itself');
});
