import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { dropJunk, nearPile, notePile, openRun, tossLanding } from '../../src/bot/housekeeping.js';
import { junkHoleSpot } from '../../src/reflex/behaviours.js';
import { junkLast } from '../../src/skills/progression.js';

type Cell = { name: string; boundingBox: 'block' | 'empty'; hardness?: number; harvestTools?: Record<string, boolean> };
const AIR: Cell = { name: 'air', boundingBox: 'empty', hardness: 0 };
const STONE: Cell = { name: 'stone', boundingBox: 'block', hardness: 1.5, harvestTools: { 1: true } };
const DIRT: Cell = { name: 'dirt', boundingBox: 'block', hardness: 0.5 };

/**
 * A bot at (0.5, 64, 0.5) facing -z (yaw 0), so behind it is +z. Stone up to y 63; `carve` gives
 * cells of its own (a tunnel's walls, lava). With `stacks` in the bag.
 */
function world(carve: (x: number, y: number, z: number) => Cell | undefined, stacks: Array<[string, number]> = [['stone_pickaxe', 1]]): Bot {
  const items = stacks.map(([name, count], i) => ({ name, count, type: 1000 + i }));
  const blockAt = (p: Vec3) => {
    const own = carve(p.x, p.y, p.z);
    const c = own ?? (p.y <= 63 ? STONE : AIR);
    return { ...c, position: p, type: 0 };
  };
  const bot = Object.assign(new EventEmitter(), {
    entity: { position: new Vec3(0.5, 64, 0.5), yaw: 0 },
    entities: {} as Record<number, { position: Vec3 }>,
    inventory: { items: () => items, slots: new Array(46).fill(null), inventoryStart: 9, inventoryEnd: 45 },
    blockAt,
  });
  return bot as unknown as Bot;
}

test('junk hole: behind the bot, two deep in solid ground, where it can toss into it', () => {
  // Open ground: straight behind, the bottom cell two under the block beside the feet.
  assert.deepEqual(junkHoleSpot(world(() => undefined)), new Vec3(0, 62, 1));
  // A tunnel along x (walls at z = 1 and z = -1): not into the wall behind, but along the tunnel.
  const tunnel = world((x, y, z) => (y >= 64 && y <= 65 && z !== 0 ? STONE : y === 66 ? STONE : undefined));
  const along = junkHoleSpot(tunnel);
  assert.ok(along && along.z === 0 && Math.abs(along.x) === 1 && along.y === 62, `along the tunnel, got ${along}`);
  // Stone needs a pickaxe; dirt does not.
  assert.equal(junkHoleSpot(world(() => undefined, [])), undefined);
  assert.deepEqual(junkHoleSpot(world((_x, y) => (y <= 63 ? DIRT : undefined), [])), new Vec3(0, 62, 1));
  // Never next to lava, which the hole would let in: behind is out, so another side.
  const lavaBehind = world((x, y, z) => (x === 0 && y === 62 && z === 2 ? { name: 'lava', boundingBox: 'empty' } : undefined));
  const spot = junkHoleSpot(lavaBehind);
  assert.ok(spot && !(spot.x === 0 && spot.z === 1), `not beside the lava, got ${spot}`);
  // In a 1x1 shaft there is no cell beside the feet to toss through: none, unless an opening may be
  // cut (then behind the bot, two blocks out: digging on down the shaft past a hole right beside it,
  // recording 53's bot picked its junk back up through the rock), and not under gravel that would
  // fall into it.
  const shaft = world((x, y, z) => (y >= 64 && (x !== 0 || z !== 0) ? STONE : undefined));
  assert.equal(junkHoleSpot(shaft), undefined);
  assert.deepEqual(junkHoleSpot(shaft, true), new Vec3(0, 62, 2));
  // Where two out can't be opened (gravel over it, that would come down), one out still.
  const GRAVEL: Cell = { name: 'gravel', boundingBox: 'block', hardness: 0.6 };
  const gravelTwoOut = world((x, y, z) => (y === 66 && Math.abs(x) + Math.abs(z) === 2 ? GRAVEL : y >= 64 && (x !== 0 || z !== 0) ? STONE : undefined));
  const one = junkHoleSpot(gravelTwoOut, true);
  assert.ok(one && Math.abs(one.x) + Math.abs(one.z) === 1 && one.y === 62, `one out, got ${one}`);
  const gravelOver = world((x, y, z) => (y === 66 && x !== 0 ? { name: 'gravel', boundingBox: 'block', hardness: 0.6 } : y === 66 && z !== 0 ? { name: 'gravel', boundingBox: 'block', hardness: 0.6 } : y >= 64 && (x !== 0 || z !== 0) ? STONE : undefined));
  assert.equal(junkHoleSpot(gravelOver, true), undefined);
});

test('openRun: as far as the cells at the feet and the head are open', () => {
  const tunnel = world((x, y, z) => (y >= 64 && y <= 65 && z !== 0 ? STONE : y === 66 ? STONE : undefined));
  assert.equal(openRun(tunnel, -Math.PI / 2), 6, 'along the tunnel (+x)');
  assert.equal(openRun(tunnel, Math.PI), 0, 'into the wall (+z)');
});

test('dropJunk under a roof: into a hole beside the bot, then covered over', async () => {
  const bot = world((x, y, z) => (y >= 64 && y <= 65 && z !== 0 ? STONE : y === 66 ? STONE : undefined), [['cobblestone', 64 * 4]]);
  let looked: { yaw: number; pitch: number } | undefined;
  const tossed: number[] = [];
  let covered = false;
  Object.assign(bot, {
    look: async (yaw: number, pitch: number) => {
      looked = { yaw, pitch };
    },
    toss: async (_type: number, _meta: null, count: number) => {
      tossed.push(count);
    },
  });
  const at = new Vec3(1, 62, 0);
  const dropped = await dropJunk(bot, 4, {
    hole: async () => ({
      at,
      cover: async () => {
        covered = true;
      },
    }),
  });
  assert.deepEqual(dropped, ['128 cobblestone into a covered hole']);
  assert.deepEqual(tossed, [128]);
  assert.ok(covered, 'the hole was covered');
  // Noted, for the pathfinder and the staircase to keep off (pickup reaches through the rock).
  assert.equal(nearPile(bot, at.offset(-1, 2, 0)), true, 'by the hole');
  // A hole two out east of a shaft: a staircase or a sidestep over a cave goes west first.
  const shaft = world(() => undefined);
  notePile(shaft, new Vec3(2.5, 62, 0.5));
  assert.deepEqual(junkLast(shaft, new Vec3(0, 64, 0), ['east', 'north', 'west', 'south']), ['west', 'north', 'south', 'east']);
  // One out (beside a staircase): still away from it first, and past it last.
  const stairs = world(() => undefined);
  notePile(stairs, new Vec3(1.5, 62, 0.5));
  assert.deepEqual(junkLast(stairs, new Vec3(0, 64, 0), ['east', 'north', 'west', 'south']), ['west', 'north', 'south', 'east']);
  // Far off: the order as it was.
  const far = world(() => undefined);
  notePile(far, new Vec3(9.5, 62, 0.5));
  assert.deepEqual(junkLast(far, new Vec3(0, 64, 0), ['east', 'north', 'west', 'south']), ['east', 'north', 'west', 'south']);
  // Towards +x (mineflayer yaw -PI/2), looking well down, so the stacks cross the floor inside the
  // opening (0.5 to 1.5 blocks out, less half a stack's width), not on its rim.
  assert.ok(looked && Math.abs(looked.yaw + Math.PI / 2) < 0.01, `aim ${JSON.stringify(looked)}`);
  const atFloor = tossLanding(looked!.pitch, 1.62);
  assert.ok(atFloor > 0.65 && atFloor < 1.2, `crosses the floor ${atFloor.toFixed(2)} out`);
});

test('dropJunk: where the stacks really land is noted, not where the throw should put them', async () => {
  const bot = world(() => undefined, [['cobblestone', 64 * 4]]);
  let next = 100;
  Object.assign(bot, {
    look: async () => {},
    toss: async () => {
      // The stack bounced off something and came to rest a block from the bot, to its side.
      const id = next++;
      (bot.entities as Record<number, unknown>)[id] = { position: new Vec3(2.2, 64, 0.5) };
      bot.emit('entitySpawn', { id, name: 'item' } as never);
    },
  });
  const dropped = await dropJunk(bot);
  assert.deepEqual(dropped, ['128 cobblestone']);
  assert.equal(nearPile(bot, { x: 2, y: 64, z: 0 }), true, 'where it landed');
  assert.equal(nearPile(bot, { x: 0, y: 64, z: 5 }), false, 'not 4 blocks behind, where it was thrown');
});

test('dropJunk: nowhere to throw it and no hole: keeps it', async () => {
  const shaft = world((x, y, z) => (y >= 64 && (x !== 0 || z !== 0) ? STONE : undefined), [['cobblestone', 64 * 4]]);
  Object.assign(shaft, {
    look: async () => {},
    toss: async () => assert.fail('tossed in a shaft'),
  });
  assert.deepEqual(await dropJunk(shaft), []);
});
