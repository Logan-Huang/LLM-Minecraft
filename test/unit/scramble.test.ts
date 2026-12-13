import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { scrambleControls } from '../../src/reflex/behaviours.js';

const lava = { wet: false, lava: true, collided: false };

test('out of lava onto a way out below: let go and sink, centred on it', () => {
  // The ender pearl stage's death: 1.5 over the way out at (103, 37, -88), 0.28 off its centre.
  const c = scrambleControls(new Vec3(103.22, 38.55, -87.5), new Vec3(103, 37, -88), lava);
  assert.equal(c.jump, false);
  assert.equal(c.over, false, 'still reaching into the lava beside it: on to the centre');
  assert.equal(scrambleControls(new Vec3(103.45, 38.55, -87.5), new Vec3(103, 37, -88), lava).over, true);
});

test('out of lava onto a bank level with or over it: keep jumping', () => {
  // Floating in a pool, the bank flush with the lava's top or a step up.
  assert.equal(scrambleControls(new Vec3(10.5, 40.4, 10.5), new Vec3(11, 40, 10), lava).jump, true);
  assert.equal(scrambleControls(new Vec3(10.5, 40.4, 10.5), new Vec3(11, 41, 10), lava).jump, true);
  // Below, but not yet near it: swim on toward it.
  assert.equal(scrambleControls(new Vec3(8.5, 40.6, 10.5), new Vec3(11, 39, 10), lava).jump, true);
});

test('in water nothing changes: jump to stay up, over the spot within 0.3', () => {
  const water = { wet: true, lava: false, collided: false };
  assert.equal(scrambleControls(new Vec3(103.22, 38.55, -87.5), new Vec3(103, 37, -88), water).jump, true);
  assert.equal(scrambleControls(new Vec3(103.22, 38.55, -87.5), new Vec3(103, 37, -88), water).over, true);
  // On dry ground: jump only up a step or against a wall.
  const dry = { wet: false, lava: false, collided: false };
  assert.equal(scrambleControls(new Vec3(5.5, 64, 5.5), new Vec3(6, 64, 5), dry).jump, false);
  assert.equal(scrambleControls(new Vec3(5.5, 64, 5.5), new Vec3(6, 65, 5), dry).jump, true);
});
