import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { describeSightings, nearestSighting, recordSightings, sightings } from '../../src/bot/sightings.js';

function fakeBot(at: Vec3) {
  const self = { name: 'player', position: at };
  const entities: Record<number, unknown> = { 1: self };
  const bot = { entity: self, entities, game: { dimension: 'minecraft:overworld' } } as unknown as Bot;
  let id = 2;
  return {
    bot,
    add: (name: string, pos: Vec3) => (entities[id++] = { name, position: pos }),
    clear: () => {
      for (const k of Object.keys(entities)) if (k !== '1') delete entities[Number(k)];
    },
    moveTo: (pos: Vec3) => (self.position = pos),
  };
}

test('animals seen are remembered by spot, and the nearest spot of a kind is found later', () => {
  const t0 = 1_000_000;
  const f = fakeBot(new Vec3(0, 64, 0));
  f.add('sheep', new Vec3(40, 64, 0));
  f.add('sheep', new Vec3(43, 64, 2));
  f.add('sheep', new Vec3(45, 64, -3));
  f.add('chicken', new Vec3(-60, 64, 10));
  f.add('zombie', new Vec3(5, 64, 5));
  recordSightings(f.bot, t0);
  // Three sheep close together are one spot of 3; the zombie is not remembered.
  assert.equal(sightings(f.bot).filter((s) => s.kind === 'sheep').length, 1);
  assert.equal(sightings(f.bot).find((s) => s.kind === 'sheep')!.count, 3);
  assert.ok(!sightings(f.bot).some((s) => s.kind === 'zombie'));

  // The bot walks 300 blocks off; the animals are out of range, but remembered.
  f.clear();
  f.moveTo(new Vec3(300, 64, 0));
  recordSightings(f.bot, t0 + 5 * 60_000);
  const sheep = nearestSighting(f.bot, ['sheep']);
  assert.ok(sheep && sheep.pos.distanceTo(new Vec3(40, 64, 0)) < 8);
  assert.match(describeSightings(f.bot, t0 + 5 * 60_000), /3 sheep at \(4\d, 64, -?\d\), 25\d blocks away, 5 min ago/);
  assert.match(describeSightings(f.bot, t0 + 5 * 60_000), /a chicken at \(-60, 64, 10\)/);
  // Out of range for a 200-block search.
  assert.equal(nearestSighting(f.bot, ['sheep'], 200), undefined);
  // In another dimension, none.
  (f.bot.game as { dimension: string }).dimension = 'minecraft:the_nether';
  assert.equal(nearestSighting(f.bot, ['sheep']), undefined);
  (f.bot.game as { dimension: string }).dimension = 'minecraft:overworld';

  // Back at the spot with no sheep about: forgotten.
  f.moveTo(new Vec3(42, 64, 0));
  recordSightings(f.bot, t0 + 6 * 60_000);
  assert.equal(nearestSighting(f.bot, ['sheep']), undefined);
  // The chicken spot is kept, until 20 minutes have gone by.
  assert.ok(nearestSighting(f.bot, ['chicken']));
  recordSightings(f.bot, t0 + 21 * 60_000);
  assert.equal(nearestSighting(f.bot, ['chicken']), undefined);
});

test('a spot follows the animals as they wander, and is not dropped while they are in view', () => {
  const t0 = 2_000_000;
  const f = fakeBot(new Vec3(0, 64, 0));
  const cow = f.add('cow', new Vec3(10, 64, 0)) as { position: Vec3 };
  recordSightings(f.bot, t0);
  for (let i = 1; i <= 10; i++) {
    cow.position = new Vec3(10 + 2 * i, 64, 0);
    recordSightings(f.bot, t0 + i * 2000);
  }
  const s = sightings(f.bot).filter((x) => x.kind === 'cow');
  assert.equal(s.length, 1);
  assert.ok(s[0]!.pos.x > 18, `spot moved with the cow: ${s[0]!.pos.x}`);
  // Within 16 blocks of the spot, but the cow is in view: kept. In sight, so not described.
  assert.ok(nearestSighting(f.bot, ['cow']));
  assert.equal(describeSightings(f.bot, t0 + 20_000), '');
});

test('only animals in plain sight are remembered: not through rock, but through leaves (recording 45)', () => {
  const f = fakeBot(new Vec3(0.5, 64, 0.5));
  // A stone wall to the south (z 10), a wall of leaves to the east (x 10).
  const blocks = new Map<string, string>();
  for (let a = -3; a <= 3; a++) for (let y = 62; y <= 68; y++) {
    blocks.set(`${a},${y},10`, 'stone');
    blocks.set(`10,${y},${a}`, 'oak_leaves');
  }
  // A ray marched in short steps, standing in for the world's raycast (full blocks only).
  (f.bot as unknown as { world: unknown }).world = {
    raycast(from: Vec3, dir: Vec3, range: number, matcher: (b: unknown, it: unknown) => unknown) {
      for (let t = 0; t <= range; t += 0.1) {
        const p = from.plus(dir.scaled(t)).floored();
        const name = blocks.get(`${p.x},${p.y},${p.z}`);
        if (!name) continue;
        const b = { name, position: p, shapes: [[0, 0, 0, 1, 1, 1]] };
        if (matcher(b, { intersect: () => true })) return b;
      }
      return null;
    },
  };
  f.add('cow', new Vec3(0.5, 64, 20.5)); // behind the stone
  f.add('sheep', new Vec3(20.5, 64, 0.5)); // behind the leaves
  f.add('pig', new Vec3(-20.5, 64, 0.5)); // in the open
  recordSightings(f.bot, 1_000_000);
  const kinds = sightings(f.bot).map((s) => s.kind).sort();
  assert.deepEqual(kinds, ['pig', 'sheep']);
});
