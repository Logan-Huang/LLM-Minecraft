import assert from 'node:assert/strict';
import { test } from 'node:test';
import { safePitch, staresAt } from '../../src/bot/gaze.js';

// mineflayer's convention: yaw 0 looks north (-z), pitch 0 is level, up is positive.
const me = { x: 0, y: 65.62, z: 0 };
const lookAt = (e: { x: number; y: number; z: number }) => ({
  yaw: Math.atan2(-(e.x - me.x), -(e.z - me.z)),
  pitch: Math.atan2(e.y - me.y, Math.hypot(e.x - me.x, e.z - me.z)),
});

test('looking straight at an enderman’s eyes counts as a stare; looking well away does not', () => {
  const eye = { x: 0, y: 66.55, z: -20 };
  const v = lookAt(eye);
  assert.equal(staresAt(me, v.yaw, v.pitch, [eye]), true);
  assert.equal(staresAt(me, v.yaw + 0.5, v.pitch, [eye]), false);
  assert.equal(staresAt(me, v.yaw, v.pitch - 0.3, [eye]), false);
});

test('a level walk towards a far enderman is tipped down just enough, and other looks are left alone', () => {
  const eye = { x: 0, y: 66.2, z: -30 }; // about 1° above level, 30 blocks north
  assert.equal(staresAt(me, 0, 0, [eye]), true);
  const p = safePitch(me, 0, 0, [eye]);
  assert.ok(p < 0 && p > -0.5, `pitch ${p}`);
  assert.equal(staresAt(me, 0, p, [eye]), false);
  // Facing east: nothing to avoid.
  assert.equal(safePitch(me, -Math.PI / 2, 0, [eye]), 0);
  assert.equal(safePitch(me, 0, 0, []), 0);
});

test('looking an enderman in the eye on purpose lands inside the stare cone', async () => {
  const { lookAngles, staresAt } = await import('../../src/bot/gaze.js');
  const from = { x: 0.5, y: 65.62, z: 0.5 };
  for (const eye of [{ x: 20.5, y: 66.55, z: -7.5 }, { x: -40, y: 80, z: 10 }, { x: 3, y: 60, z: 30 }]) {
    const { yaw, pitch } = lookAngles(from, eye);
    assert.ok(staresAt(from, yaw, pitch, [eye]), JSON.stringify(eye));
  }
});

test('onNetherRoof: endermen stranded on the bedrock roof are not hunted', async () => {
  const { onNetherRoof } = await import('../../src/skills/endgame.js');
  const { Vec3 } = await import('vec3');
  const nether = { game: { dimension: 'minecraft:the_nether' } } as unknown as import('mineflayer').Bot;
  const overworld = { game: { dimension: 'minecraft:overworld' } } as unknown as import('mineflayer').Bot;
  assert.ok(onNetherRoof(nether, { position: new Vec3(141.5, 128, -63.5) }), 'standing on the roof');
  assert.ok(!onNetherRoof(nether, { position: new Vec3(141.5, 101, -63.5) }), 'down in the forest');
  assert.ok(!onNetherRoof(overworld, { position: new Vec3(141.5, 128, -63.5) }), 'no roof in the Overworld');
});
