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

/** Sea from y 56 to 62 over stone, a strip of shore (stone to y 62, air above) at x >= 12, and lava at the water's edge. */
async function seaWithLava() {
  const world = new World(null);
  await world.setColumn(0, 0, new Chunk({ minY: -64, worldHeight: 384 }));
  const set = (x: number, y: number, z: number, name: string) => world.setBlockStateId(new Vec3(x, y, z), mcData.blocksByName[name].defaultState);
  for (let x = 0; x < 16; x++)
    for (let z = 0; z < 16; z++)
      for (let y = 50; y <= 62; y++) await set(x, y, z, y < 56 || x >= 12 ? 'stone' : 'water');
  await set(8, 63, 5, 'lava'); // a lava fall on the water's edge
  await set(13, 63, 5, 'lava'); // and a pool on the shore
  return world.sync;
}

test('a swim beside lava is ruled out; a walk beside it only costs more', async () => {
  // A bot swimming for a mountain bobbed out of the water into a lava fall at its edge, twice in a
  // minute: the step beside the lava cost 40, and the way round was four swims at 12 each.
  const { configureMovements } = await import('../../src/bot/createBot.js');
  const world = await seaWithLava();
  const bot = {
    registry: mcData,
    game: { minY: -64, dimension: 'overworld' },
    entity: { position: new Vec3(4.5, 62, 8.5), effects: {} },
    entities: {},
    inventory: { items: () => [], slots: [] },
    heldItem: null,
    pathfinder: { bestHarvestTool: () => null, setMovements: () => {} },
    collectBlock: {},
    blockAt: (p: Vec3) => world.getBlock(p),
    on: () => {},
  };
  const m = configureMovements(bot as never, mcData) as unknown as { exclusionStep: (b: unknown) => number };
  const cost = (x: number, y: number, z: number) => m.exclusionStep(world.getBlock(new Vec3(x, y, z)));
  assert.ok(cost(8, 62, 6) > 100, `swim diagonal-beside the lava fall: ${cost(8, 62, 6)}`);
  assert.ok(cost(9, 62, 6) > 100, `swim corner-beside the lava fall: ${cost(9, 62, 6)}`);
  const walk = cost(13, 63, 6);
  assert.ok(walk >= 40 && walk < 100, `walk beside the pool: ${walk}`);
  assert.equal(cost(4, 62, 10), 0, 'open water well away from it');
});

test('a tower goes up over a drop; a bridge over one does not', async () => {
  // The drop check looked for a floor within 3 blocks under each placed block, and a pillar's floor is
  // the blocks it has yet to place: every tower stopped at 3 (a bot 8 blocks down a shaft with 40
  // cobblestone found no way out).
  const { configureMovements } = await import('../../src/bot/createBot.js');
  const world = new World(null);
  await world.setColumn(0, 0, new Chunk({ minY: -64, worldHeight: 384 }));
  await world.setBlockStateId(new Vec3(8, 52, 8), mcData.blocksByName.stone.defaultState);
  const sync = world.sync;
  const bot = {
    registry: mcData,
    game: { minY: -64, dimension: 'overworld' },
    entity: { position: new Vec3(8.5, 57, 8.5), effects: {} },
    entities: {},
    inventory: { items: () => [], slots: [] },
    heldItem: null,
    pathfinder: { bestHarvestTool: () => null, setMovements: () => {} },
    collectBlock: {},
    blockAt: (p: Vec3) => sync.getBlock(p),
    on: () => {},
  };
  const m = configureMovements(bot as never, mcData) as unknown as {
    getMoveUp: (n: unknown, out: Array<{ y: number }>) => void;
    exclusionPlace: (b: unknown) => number;
  };
  const up: Array<{ y: number }> = [];
  m.getMoveUp({ x: 8, y: 57, z: 8, remainingBlocks: 10 }, up);
  assert.equal(up.length, 1, 'a tower 5 blocks over the floor');
  assert.equal(up[0]!.y, 58);
  assert.ok(m.exclusionPlace(sync.getBlock(new Vec3(9, 57, 8))) > 100, 'a bridging block there is still ruled out');
});

test('no route digs a block with lava over it or beside it', async () => {
  // collectBlock turns the pathfinder's own check (dontCreateFlow) off for good on the first block it
  // mines; a dug block beside lava lets it run into the tunnel the bot stands in.
  const { configureMovements } = await import('../../src/bot/createBot.js');
  const world = new World(null);
  await world.setColumn(0, 0, new Chunk({ minY: -64, worldHeight: 384 }));
  const set = (x: number, y: number, z: number, name: string) => world.setBlockStateId(new Vec3(x, y, z), mcData.blocksByName[name].defaultState);
  for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) for (let y = 50; y <= 63; y++) await set(x, y, z, 'dirt');
  await set(8, 61, 8, 'lava'); // lava beside (9, 61, 8) and over (8, 60, 8)
  const sync = world.sync;
  const bot = {
    registry: mcData,
    game: { minY: -64, dimension: 'overworld' },
    entity: { position: new Vec3(4.5, 64, 4.5), effects: {} },
    entities: {},
    inventory: { items: () => [], slots: [] },
    heldItem: null,
    pathfinder: { bestHarvestTool: () => null, setMovements: () => {} },
    collectBlock: {},
    blockAt: (p: Vec3) => sync.getBlock(p),
    on: () => {},
  };
  const m = configureMovements(bot as never, mcData) as unknown as { safeToBreak: (b: unknown) => boolean; dontCreateFlow: boolean };
  m.dontCreateFlow = false; // as collectBlock leaves it
  const safe = (x: number, y: number, z: number) => m.safeToBreak(sync.getBlock(new Vec3(x, y, z)));
  assert.equal(safe(9, 61, 8), false, 'lava beside it');
  assert.equal(safe(8, 60, 8), false, 'lava over it');
  assert.equal(safe(8, 62, 8), true, 'lava under it: the lava stays put');
  assert.equal(safe(4, 61, 4), true, 'well away from it');
});

/** Stone to y 63 over a cave from y 40 to 62 under the bot's column, a stalactite hanging from its roof at y 62. */
async function stalactiteCave() {
  const world = new World(null);
  await world.setColumn(0, 0, new Chunk({ minY: -64, worldHeight: 384 }));
  for (let x = 0; x < 16; x++)
    for (let z = 0; z < 16; z++)
      for (let y = 0; y <= 63; y++) {
        const inCave = Math.abs(x - 8) <= 3 && Math.abs(z - 8) <= 3 && y <= 62 && y >= 40;
        const name = x === 8 && z === 8 && y === 62 ? 'pointed_dripstone' : inCave ? 'air' : 'stone';
        if (name !== 'air') await world.setBlockStateId(new Vec3(x, y, z), mcData.blocksByName[name].defaultState);
      }
  return world.sync;
}

test('a stalactite under the block to dig is no floor: no dig down, and the shaft check says no', async () => {
  // Recording 42: the stairs broke into a cave 24 blocks deep over a stalactite read as solid ground;
  // the stalactite fell after the bot and killed it.
  const { configureMovements } = await import('../../src/bot/createBot.js');
  const { standable } = await import('../../src/skills/progression.js');
  const world = await stalactiteCave();
  assert.equal(standable(world.getBlock(new Vec3(8, 62, 8))), false);
  assert.equal(standable(world.getBlock(new Vec3(8, 63, 8))), true);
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
  assert.deepEqual(out, [], 'no dig down onto the stalactite');
});

test('no drop onto a stalactite from beside it either (side run 16)', async () => {
  // Side run 16's bot, its stairs down over a dripstone cave, stood on a dripstone block with a
  // stalactite under it and the cell east of it dug out. The pathfinder planned a step east and a
  // drop back west onto the stalactite, breaking that block; it cut the step (the bot stood nearer the
  // drop's end), so the bot dug its own floor, and fell 14 blocks with the stalactite.
  const { configureMovements } = await import('../../src/bot/createBot.js');
  const world = await stalactiteCave();
  const bot = {
    registry: mcData,
    game: { minY: -64, dimension: 'overworld' },
    entity: { position: new Vec3(8.5, 64, 8.5), effects: {} },
    entities: {},
    inventory: { items: () => [], slots: [] },
    heldItem: null,
    pathfinder: { bestHarvestTool: () => ({ type: mcData.itemsByName.diamond_pickaxe.id }), setMovements: () => {} },
    collectBlock: {},
    blockAt: (p: Vec3) => world.getBlock(p),
    on: () => {},
  };
  const m = configureMovements(bot as never, mcData) as unknown as { getNeighbors: (n: unknown) => Array<{ x: number; y: number; z: number }> };
  const from = (x: number) => m.getNeighbors({ x, y: 64, z: 8, remainingBlocks: 0, toBreak: [], toPlace: [], cost: 0 });
  const onto = (moves: Array<{ x: number; y: number; z: number }>) => moves.filter((mv) => mv.x === 8 && mv.z === 8 && mv.y < 64);
  assert.deepEqual(onto(from(9)), [], 'no drop from the cell beside it onto the stalactite');
  assert.deepEqual(onto(from(8)), [], 'nor straight down');
  // Away from the cave, a drop breaking the floor beside the bot is still a move.
  assert.ok(from(12).some((mv) => mv.x === 13 && mv.y === 63), 'a drop beside, on stone, is kept');
});

test('the fall guard says when the bot is in the air, so no turn starts mid-fall', async () => {
  const { FallGuard } = await import('../../src/reflex/fall.js');
  const handlers: Record<string, () => void> = {};
  const entity = { position: new Vec3(0.5, 40, 0.5), velocity: new Vec3(0, 0, 0), onGround: true, yaw: 0 };
  const bot = {
    entity,
    health: 20,
    heldItem: null,
    inventory: { items: () => [] },
    blockAt: (p: Vec3) => ({ name: p.y < 10 ? 'stone' : 'air', boundingBox: p.y < 10 ? 'block' : 'empty', position: p }),
    on: (ev: string, fn: () => void) => (handlers[ev] = fn),
  };
  const guard = new FallGuard(bot as never, { interrupt: () => {}, log: () => {}, note: () => {} });
  handlers.physicsTick!();
  assert.equal(guard.airborne, false, 'standing');
  entity.onGround = false;
  entity.velocity = new Vec3(0, 0.4, 0);
  handlers.physicsTick!();
  assert.equal(guard.airborne, false, 'a jump going up');
  entity.velocity = new Vec3(0, -1.2, 0);
  entity.position = new Vec3(0.5, 30, 0.5);
  handlers.physicsTick!();
  assert.equal(guard.airborne, true, 'falling');
  entity.onGround = true;
  entity.position = new Vec3(0.5, 10, 0.5);
  handlers.physicsTick!();
  assert.equal(guard.airborne, false, 'landed');
});

test('a step toward a chunk not yet loaded, by a danger zone, neither throws nor ends the walk (recording 70)', async () => {
  // Recording 70 came out of its portal into the Nether by a danger zone it had marked there, and the
  // pathfinder's step hook read the position of a block in a chunk not yet loaded (a stub with none):
  // the TypeError ended the process. A hook that throws now costs that move 101 (left out).
  const { configureMovements } = await import('../../src/bot/createBot.js');
  const { markDanger } = await import('../../src/bot/danger.js');
  const world = await caveUnder(40, 30);
  const bot = {
    registry: mcData,
    game: { minY: -64, dimension: 'the_nether' },
    entity: { position: new Vec3(15.5, 64, 8.5), effects: {} },
    entities: {},
    inventory: { items: () => [], slots: [] },
    heldItem: null,
    pathfinder: { bestHarvestTool: () => null, setMovements: () => {} },
    collectBlock: {},
    blockAt: (p: Vec3) => world.getBlock(p),
    on: () => {},
  };
  markDanger(bot as never, new Vec3(15, 64, 8), 'swarmed by 2 zombified piglins', 'the_nether');
  const m = configureMovements(bot as never, mcData) as unknown as {
    exclusionStep: (b: unknown) => number;
    exclusionAreasStep: Array<(b: unknown) => number>;
    getMoveForward: (n: unknown, dir: unknown, out: unknown[]) => void;
  };
  const out: unknown[] = [];
  assert.doesNotThrow(() => m.getMoveForward({ x: 15, y: 64, z: 8, remainingBlocks: 0 }, { x: 1, z: 0 }, out));
  assert.equal(m.exclusionStep({ position: new Vec3(15, 64, 8) }) >= 8, true, 'the zone still costs a step in it');
  m.exclusionAreasStep.push(() => {
    throw new Error('a broken hook');
  });
  assert.equal(m.exclusionStep({ position: new Vec3(3, 64, 3) }), 101);
});
