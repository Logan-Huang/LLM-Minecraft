import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { OPEN_TOWER_COST, openTowerStep } from '../../src/bot/createBot.js';
import { onHighColumn } from '../../src/skills/nether.js';

/** A bot standing at `at` in a world of air but for the given blocks. */
function worldBot(at: Vec3, blocks: Map<string, string>, onGround = true) {
  const key = (p: Vec3) => `${p.x},${p.y},${p.z}`;
  const blockAt = (q: Vec3) => {
    const p = q.floored();
    const name = blocks.get(key(p)) ?? 'air';
    return { name, boundingBox: name === 'air' || name === 'water' ? 'empty' : 'block', position: p };
  };
  return { blockAt, entity: { position: at, onGround } } as unknown as Bot;
}

function put(blocks: Map<string, string>, name: string, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) {
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) blocks.set(`${x},${y},${z}`, name);
}

/** Recording 60's spot: a river at y 82 over a bed at 80, a 13-block column of cobblestone out of it. */
function riverColumn() {
  const blocks = new Map<string, string>();
  put(blocks, 'dirt', -10, 10, 79, 80, -10, 10);
  put(blocks, 'water', -10, 10, 81, 82, -10, 10);
  put(blocks, 'cobblestone', 0, 0, 81, 94, 0, 0);
  return blocks;
}

test('openTowerStep: a tower step in the open, and not beside a wall or in a hole', () => {
  assert.equal(openTowerStep(() => false), true, 'nothing solid beside it');
  assert.equal(openTowerStep((dx, dy, dz) => dx === 1 && dy === 0 && dz === 0), false, 'a block beside the feet');
  assert.equal(openTowerStep((dx, dy, dz) => dx === 0 && dy === 1 && dz === -1), false, 'a ledge a block up');
  assert.equal(openTowerStep((_dx, dy) => dy === -1), true, 'only the ground under the sides: still a free-standing column');
  assert.ok(OPEN_TOWER_COST > 1);
});

test('onHighColumn: on top of the column out of the river', () => {
  assert.equal(onHighColumn(worldBot(new Vec3(0.5, 95, 0.5), riverColumn())), true);
});

test('onHighColumn: not on a low column whose sides drop 3 or less', () => {
  const blocks = riverColumn();
  // Only two blocks of the column stand above the water.
  for (let y = 85; y <= 94; y++) blocks.delete(`0,${y},0`);
  assert.equal(onHighColumn(worldBot(new Vec3(0.5, 85, 0.5), blocks)), false);
});

test('onHighColumn: not on a bridge, on the ground, or in the air', () => {
  const blocks = riverColumn();
  put(blocks, 'cobblestone', 1, 6, 94, 94, 0, 0);
  assert.equal(onHighColumn(worldBot(new Vec3(0.5, 95, 0.5), blocks)), false, 'a bridge goes on east');
  assert.equal(onHighColumn(worldBot(new Vec3(3.5, 81, 3.5), riverColumn())), false, 'on the river bed');
  assert.equal(onHighColumn(worldBot(new Vec3(0.5, 96.2, 0.5), riverColumn(), false)), false, 'jumping');
});
