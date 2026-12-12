import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { Vec3 } from 'vec3';

const require = createRequire(import.meta.url);
const mcData = require('minecraft-data')('1.21.4');
const World = require('prismarine-world')('1.21.4');
const Chunk = require('prismarine-chunk')('1.21.4');

/**
 * Stone from y 0 to 40, the bot's pocket at y 10 and 11 (x/z 8), `rock` blocks of stone over it, then
 * water `deep` deep over the whole chunk but a rim, air over that; `set` changes blocks after.
 */
async function lakeOver(rock: number, deep: number, set: Array<[number, number, number, string]> = []) {
  const world = new World(null);
  await world.setColumn(0, 0, new Chunk({ minY: -64, worldHeight: 384 }));
  const water0 = 12 + rock;
  for (let x = 0; x < 16; x++)
    for (let z = 0; z < 16; z++)
      for (let y = 0; y <= 40; y++) {
        const rim = x === 0 || z === 0 || x === 15 || z === 15;
        let name = 'stone';
        if (x === 8 && z === 8 && (y === 10 || y === 11)) name = 'air';
        else if (!rim && y >= water0 && y < water0 + deep) name = 'water';
        else if (!rim && y >= water0 + deep) name = 'air';
        else if (rim && y > water0 + deep) name = 'air';
        if (name !== 'air') await world.setBlockStateId(new Vec3(x, y, z), mcData.blocksByName[name].defaultState);
      }
  for (const [x, y, z, name] of set) await world.setBlockStateId(new Vec3(x, y, z), mcData.blocksByName[name].defaultState);
  const sync = world.sync;
  return { blockAt: (p: Vec3) => sync.getBlock(p) };
}

test('swimWay: up through a lake over the mine, not through a pocket of water shut in the rock', async () => {
  const { swimWay } = await import('../../src/skills/progression.js');
  const feet = new Vec3(8, 10, 8);
  // Two blocks of rock, then 4 of water, then air: dig both, swim 4.
  const lake = swimWay((await lakeOver(2, 4)) as never, feet);
  assert.ok(lake);
  assert.deepEqual(lake.rock.map((p) => p.y), [12, 13]);
  assert.equal(lake.water, 4);
  assert.equal(lake.top.y, 18);
  // Water straight over the head: nothing to dig.
  assert.equal(swimWay((await lakeOver(0, 4)) as never, feet)?.rock.length, 0);
  // Rock 5 deep: more than can be dug standing.
  assert.equal(swimWay((await lakeOver(5, 4)) as never, feet), undefined);
  // An aquifer: water with rock over it, not air.
  assert.equal(swimWay((await lakeOver(2, 4, [[8, 18, 8, 'stone']])) as never, feet), undefined);
  // Too deep to swim on one breath.
  assert.equal(swimWay((await lakeOver(1, 20)) as never, feet), undefined);
  // Water beside the lower block of rock: it would come in before the digging was done.
  assert.equal(swimWay((await lakeOver(2, 4, [[9, 12, 8, 'water']])) as never, feet), undefined);
  // Lava beside the way up.
  assert.equal(swimWay((await lakeOver(2, 4, [[7, 15, 8, 'lava']])) as never, feet), undefined);
  // Gravel in the rock.
  assert.equal(swimWay((await lakeOver(2, 4, [[8, 13, 8, 'gravel']])) as never, feet), undefined);
});
