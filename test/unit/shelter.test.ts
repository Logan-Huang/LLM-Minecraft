import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import type { IndexedData } from 'minecraft-data';
import { boxPlan } from '../../src/reflex/behaviours.js';

/** A 3-wide nether-brick bridge along z at y 63 with nothing under it; `solid` adds blocks. */
function bridgeBot(carried: Array<{ name: string; count: number }>, solid: Vec3[] = []) {
  const key = (p: Vec3) => `${p.x},${p.y},${p.z}`;
  const extra = new Set(solid.map(key));
  const blockAt = (p: Vec3) => {
    const bridge = p.y === 63 && Math.abs(p.x) <= 1;
    return bridge || extra.has(key(p)) ? { name: 'nether_bricks', boundingBox: 'block', position: p } : { name: 'air', boundingBox: 'empty', position: p };
  };
  const bot = { blockAt, inventory: { items: () => carried } } as unknown as Bot;
  const mcData = {
    blocksByName: { netherrack: { boundingBox: 'block' }, cobblestone: { boundingBox: 'block' }, torch: { boundingBox: 'empty' } },
  } as unknown as IndexedData;
  return { bot, mcData };
}

test('boxPlan: four sides at feet and head height and a roof, with a block for the roof to lean on', () => {
  const feet = new Vec3(0, 64, 0);
  const { bot, mcData } = bridgeBot([{ name: 'netherrack', count: 10 }]);
  const plan = boxPlan(bot, mcData, feet);
  assert.ok(plan.ok);
  assert.equal(plan.cells.length, 9);
  assert.ok(plan.cells.some((p) => p.equals(new Vec3(0, 66, 0))), 'roof over the head');
  // Nine is one short: the roof needs a tenth block beside it to be placed against.
  const short = bridgeBot([{ name: 'netherrack', count: 9 }]);
  const r = boxPlan(short.bot, short.mcData, feet);
  assert.ok(!r.ok && /10 blocks needed, 9 carried/.test(r.why));
});

test('boxPlan: walls already there need no blocks, and torches are no cover', () => {
  const feet = new Vec3(0, 64, 0);
  const wall = [new Vec3(1, 64, 0), new Vec3(1, 65, 0), new Vec3(1, 66, 0)];
  const { bot, mcData } = bridgeBot(
    [
      { name: 'netherrack', count: 4 },
      { name: 'cobblestone', count: 3 },
      { name: 'torch', count: 16 },
    ],
    wall,
  );
  const plan = boxPlan(bot, mcData, feet);
  assert.ok(plan.ok);
  assert.equal(plan.cells.length, 7);
  const torches = bridgeBot([{ name: 'torch', count: 64 }]);
  assert.equal(boxPlan(torches.bot, torches.mcData, feet).ok, false);
});

test('boxPlan: needs solid footing', () => {
  const { bot, mcData } = bridgeBot([{ name: 'netherrack', count: 32 }]);
  const r = boxPlan(bot, mcData, new Vec3(5, 64, 0));
  assert.ok(!r.ok && /not standing on a solid block/.test(r.why));
});
