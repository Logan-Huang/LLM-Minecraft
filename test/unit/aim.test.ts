import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ARROW, SNOWBALL, solveArcs, solvePitch } from '../../src/bot/aim.js';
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
  // Past the blaze, where a miss flies on (a stray arrow into one far side of a blaze turns them all).
  const on = { beyond: 24 };
  assert.equal(inLineOfFire([mob(1, 'zombified_piglin', 30, 1)], eye, blaze, 9, on), 'zombified_piglin past the target', '10 past the blaze, a block aside');
  assert.equal(inLineOfFire([mob(1, 'zombified_piglin', 30, 3)], eye, blaze, 9, on), undefined, '3 blocks aside, past it');
  assert.equal(inLineOfFire([mob(1, 'zombified_piglin', 50, 0)], eye, blaze, 9, on), undefined, '30 past it: the arrow is down by then');
  assert.equal(inLineOfFire([mob(1, 'zombified_piglin', 30, 0, 69)], eye, blaze, 9, on), undefined, 'well over the line past it');
  assert.equal(inLineOfFire([mob(1, 'zombified_piglin', 30, 0, 63)], eye, blaze, 9, on), 'zombified_piglin past the target', 'under the line past it, where the arrow drops to');
  assert.equal(inLineOfFire([mob(1, 'zombified_piglin', 30, 0)], eye, blaze, 9, { ...on, open: () => false }), undefined, 'behind a wall past it');
  assert.equal(inLineOfFire([mob(1, 'skeleton', 30, 0)], eye, blaze, 9, on), undefined, 'a hostile mob past it');
});

test('arcBlocker: a level shot leaves a one-block window; a steep one hits the wall over it', async () => {
  const { arcBlocker } = await import('../../src/skills/end.js');
  // The bot at (0, 64, 0), walled in round its cell two high with a roof, a window at head height east.
  const solid = new Set<string>();
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const dy of [0, 1]) solid.add(`${dx},${64 + dy},${dz}`);
  solid.add('0,66,0');
  solid.delete('1,65,0');
  const bot = {
    blockAt: (p: Vec3) => ({ name: solid.has(`${p.x},${p.y},${p.z}`) ? 'netherrack' : 'air', boundingBox: solid.has(`${p.x},${p.y},${p.z}`) ? 'block' : 'empty', position: p }),
  } as never;
  const eye = new Vec3(0.5, 65.62, 0.5);
  const shot = (target: Vec3) => {
    const arc = solveArcs(ARROW, Math.hypot(target.x - eye.x, target.z - eye.z), target.y - eye.y)[0]!;
    return arcBlocker(bot, eye, target, arc);
  };
  assert.equal(shot(new Vec3(15.5, 65.6, 0.5)), undefined);
  // A blaze 8 up and 15 out: the arrow leaves the window before it has climbed into the wall over it.
  assert.equal(shot(new Vec3(15.5, 73.6, 0.5)), undefined);
  // One 12 up and 8 out: it climbs too steeply and hits the roof or the block over the window.
  assert.match(shot(new Vec3(8.5, 77.6, 0.5)) ?? '', /netherrack at \([01], 66, 0\)/);
  // Out the other way there is no window at all.
  assert.match(shot(new Vec3(-14.5, 65.6, 0.5)) ?? '', /netherrack at \(-1, 65, 0\)/);
});

test('arcBlocker: an arrow passes beside the post of a fence but not through the post', async () => {
  const { arcBlocker } = await import('../../src/skills/end.js');
  // A fence at (3, 65, 0) with only its post, from x 3.375 to 3.625 and z 0.375 to 0.625.
  const bot = {
    blockAt: (p: Vec3) =>
      p.x === 3 && p.y === 65 && p.z === 0
        ? { name: 'nether_brick_fence', boundingBox: 'block', position: p, shapes: [[0.375, 0, 0.375, 0.625, 1.5, 0.625]] }
        : { name: 'air', boundingBox: 'empty', position: p, shapes: [] },
  } as never;
  const eye = new Vec3(0.5, 65.62, 0.5);
  const shot = (target: Vec3) => arcBlocker(bot, eye, target, solveArcs(ARROW, Math.hypot(target.x - eye.x, target.z - eye.z), target.y - eye.y)[0]!);
  assert.match(shot(new Vec3(12.5, 65.6, 0.5)) ?? '', /nether_brick_fence at \(3, 65, 0\)/);
  assert.equal(shot(new Vec3(12.5, 65.6, -1.5)), undefined);
});
