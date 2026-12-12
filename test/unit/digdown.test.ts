import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { Vec3 } from 'vec3';

const require = createRequire(import.meta.url);
const mcData = require('minecraft-data')('1.21.4');
const World = require('prismarine-world')('1.21.4');
const Chunk = require('prismarine-chunk')('1.21.4');

/** Stone from y 0 to 63 with a cave below the bot's column: air from `top` down to `floor`, water on the floor. */
async function caveUnder(top: number, floor: number) {
  const world = new World(null);
  await world.setColumn(0, 0, new Chunk({ minY: -64, worldHeight: 384 }));
  for (let x = 0; x < 16; x++)
    for (let z = 0; z < 16; z++)
      for (let y = 0; y <= 63; y++) {
        const inCave = Math.abs(x - 8) <= 3 && Math.abs(z - 8) <= 3 && y <= top && y >= floor;
        const name = inCave ? (y === floor ? 'water' : 'air') : 'stone';
        if (name !== 'air') await world.setBlockStateId(new Vec3(x, y, z), mcData.blocksByName[name].defaultState);
      }
  return world.sync;
}

async function movesDown(top: number, floor: number) {
  const { configureMovements } = await import('../../src/bot/createBot.js');
  const world = await caveUnder(top, floor);
  const bot = {
    registry: mcData,
    game: { minY: -64 },
    entity: { position: new Vec3(8.5, 64, 8.5), effects: {} },
    inventory: { items: () => [], slots: [] },
    heldItem: null,
    pathfinder: { bestHarvestTool: () => ({ type: mcData.itemsByName.diamond_pickaxe.id }), setMovements: () => {} },
    collectBlock: {},
    blockAt: (p: Vec3) => world.getBlock(p),
    on: () => {},
  };
  const m = configureMovements(bot as never, mcData) as unknown as { getMoveDown: (n: unknown, out: Array<{ y: number }>) => void };
  const out: Array<{ y: number }> = [];
  m.getMoveDown({ x: 8, y: 64, z: 8, remainingBlocks: 0 }, out);
  return out;
}

test('digging down stops above a drop into a cave, even with water on its floor', async () => {
  // Recording 32: the bot dug through the roof of a flooded cave and fell 13 blocks beside the water.
  assert.deepEqual(await movesDown(62, 50), [], 'no dig into a cave 13 deep');
  // A shallow one is a step down like any other.
  const near = await movesDown(62, 61);
  assert.equal(near.length, 1);
  assert.ok(64 - near[0]!.y <= 3, `lands within 3 blocks, at y ${near[0]!.y}`);
});
