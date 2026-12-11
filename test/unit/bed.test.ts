import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { bedSpots } from '../../src/skills/advanced.js';

/** Stone everywhere but `open` cells (air), the bot standing at `feet`. */
function caveBot(feet: Vec3, open: Vec3[], water: Vec3[] = []) {
  const key = (p: Vec3) => `${p.x},${p.y},${p.z}`;
  const air = new Set(open.map(key));
  const wet = new Set(water.map(key));
  const blockAt = (p: Vec3) =>
    wet.has(key(p))
      ? { name: 'water', boundingBox: 'empty', position: p }
      : air.has(key(p))
        ? { name: 'air', boundingBox: 'empty', position: p }
        : { name: 'stone', boundingBox: 'block', position: p };
  return { blockAt, entity: { position: feet.offset(0.5, 0, 0.5) } } as unknown as Bot;
}

/** A 1-wide, 2-high tunnel along x from x0 to x1 at y 64, z 0. */
const tunnel = (x0: number, x1: number) => {
  const cells: Vec3[] = [];
  for (let x = x0; x <= x1; x++) cells.push(new Vec3(x, 64, 0), new Vec3(x, 65, 0));
  return cells;
};

test('bedSpots: in a 1-wide tunnel the bed lies along it, placed from behind its foot', () => {
  const bot = caveBot(new Vec3(0, 64, 0), tunnel(0, 5));
  const spots = bedSpots(bot);
  assert.ok(spots.length > 0);
  for (const { foot, stand } of spots) {
    const dir = foot.minus(stand);
    assert.equal(Math.abs(dir.x) + Math.abs(dir.z), 1, 'stands next to the foot');
    assert.equal(dir.z, 0, 'along the tunnel, never into its wall');
    const head = foot.plus(dir);
    assert.ok(head.x >= 0 && head.x <= 5, `head ${head} inside the tunnel`);
    assert.ok(!head.equals(new Vec3(0, 64, 0)), 'not on the bot');
  }
  // Nearest first: the bot can place it from where it stands.
  assert.ok(spots[0].stand.equals(new Vec3(0, 64, 0)));
  assert.ok(spots[0].foot.equals(new Vec3(1, 64, 0)));
});

test('bedSpots: no room in a 2-long nook, and none over water', () => {
  assert.equal(bedSpots(caveBot(new Vec3(0, 64, 0), tunnel(0, 1))).length, 0);
  const wet = [new Vec3(1, 64, 0), new Vec3(2, 64, 0), new Vec3(3, 64, 0)];
  const bot = caveBot(new Vec3(0, 64, 0), tunnel(0, 3), wet);
  assert.equal(bedSpots(bot).length, 0);
});
