import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { buriedIn } from '../../src/reflex/behaviours.js';

type Cell = { name: string; boundingBox: 'block' | 'empty'; shapes?: number[][] };

/** A bot standing at `pos` among the given blocks (keyed "x,y,z"); everything else is air. */
function botAt(pos: Vec3, cells: Record<string, Cell>) {
  const blockAt = (p: Vec3) => {
    const c = cells[`${p.x},${p.y},${p.z}`] ?? { name: 'air', boundingBox: 'empty', shapes: [] };
    return { ...c, position: p };
  };
  return { entity: { position: pos }, blockAt } as unknown as Bot;
}

test('buriedIn: gravel that fell into the head cell, or onto the feet, buries the bot', () => {
  const at = new Vec3(0.5, 6, 0.5);
  assert.equal(buriedIn(botAt(at, {}))?.name, undefined, 'open air');
  assert.equal(buriedIn(botAt(at, { '0,7,0': { name: 'gravel', boundingBox: 'block' } }))?.name, 'gravel');
  assert.equal(buriedIn(botAt(at, { '0,6,0': { name: 'sand', boundingBox: 'block' } }))?.name, 'sand');
  // Gravel over the head, not in it, is a roof.
  assert.equal(buriedIn(botAt(at, { '0,8,0': { name: 'gravel', boundingBox: 'block' } })), undefined);
});

test('buriedIn: water, leaves and a slab or carpet the bot stands on are no burial', () => {
  const on = new Vec3(0.5, 6.5, 0.5); // standing on a bottom slab in cell y 6
  const slab = { name: 'stone_slab', boundingBox: 'block' as const, shapes: [[0, 0, 0, 1, 0.5, 1]] };
  assert.equal(buriedIn(botAt(on, { '0,6,0': slab })), undefined);
  const carpet = { name: 'white_carpet', boundingBox: 'block' as const, shapes: [[0, 0, 0, 1, 0.0625, 1]] };
  assert.equal(buriedIn(botAt(new Vec3(0.5, 6.0625, 0.5), { '0,6,0': carpet })), undefined);
  const at = new Vec3(0.5, 6, 0.5);
  assert.equal(buriedIn(botAt(at, { '0,7,0': { name: 'water', boundingBox: 'block' } })), undefined);
  assert.equal(buriedIn(botAt(at, { '0,7,0': { name: 'oak_leaves', boundingBox: 'block' } })), undefined);
});
