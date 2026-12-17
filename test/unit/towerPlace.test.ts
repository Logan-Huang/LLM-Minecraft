import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import { boxInCell, inPlanStart, installTowerPlace, TOWER_WAIT_TICKS, trackPlanStart } from '../../src/bot/towerPlace.js';

// Feet heights over the take-off floor, tick by tick, of a jump as prismarine-physics steps it.
const JUMP = [0.42, 0.753, 1.0013, 1.166, 1.249, 1.2527, 1.1775, 1.0249, 0.797, 0.494, 0.117, 0];

/** A bot on a pillar top at y 151 (block at 150) that jumps while jump is held, one tick per `tick()`. */
function fakeBot(y = 151) {
  const ee = new EventEmitter();
  const calls: Array<{ how: string; y: number; opts?: object }> = [];
  let air = -1;
  const bot = Object.assign(ee, {
    entity: { position: new Vec3(8700.5, y, 8700.5), onGround: true },
    jump: true,
    getControlState: (_k: 'jump') => bot.jump,
    placeBlock: async (_ref: unknown, _face: Vec3) => {
      calls.push({ how: 'turned', y: bot.entity.position.y });
    },
    _placeBlockWithOptions: async (_ref: unknown, _face: Vec3, opts: object) => {
      calls.push({ how: 'snapped', y: bot.entity.position.y, opts });
    },
    /** One physics tick: move, emit physicsTick (the position goes out after it). */
    tick() {
      if (bot.entity.onGround && bot.jump) air = 0;
      if (air >= 0) {
        bot.entity.position.y = y + JUMP[air]!;
        air++;
        bot.entity.onGround = air >= JUMP.length;
        if (bot.entity.onGround) air = -1;
      }
      ee.emit('physicsTick');
    },
  });
  return { bot, calls };
}

const ref = { position: new Vec3(8700, 150, 8700) };
const up = new Vec3(0, 1, 0);
const flush = () => new Promise((r) => setImmediate(r));

test('boxInCell: feet in the cell, touching its top, a rounding error over it, beside it', () => {
  const cell = { x: 8700, y: 151, z: 8700 };
  assert.equal(boxInCell({ x: 8700.5, y: 151, z: 8700.5 }, cell), true);
  assert.equal(boxInCell({ x: 8700.5, y: 151 + 3e-14, z: 8700.5 }, cell), true);
  assert.equal(boxInCell({ x: 8700.5, y: 151.999, z: 8700.5 }, cell), true);
  assert.equal(boxInCell({ x: 8700.5, y: 152, z: 8700.5 }, cell), false);
  assert.equal(boxInCell({ x: 8700.5, y: 152.0013, z: 8700.5 }, cell), false);
  // The head in the cell from below.
  assert.equal(boxInCell({ x: 8700.5, y: 149.5, z: 8700.5 }, cell), true);
  assert.equal(boxInCell({ x: 8700.5, y: 149.2, z: 8700.5 }, cell), false);
  // A box 0.3 from the cell's side touches it, 0.29 is in it.
  assert.equal(boxInCell({ x: 8699.7, y: 151, z: 8700.5 }, cell), false);
  assert.equal(boxInCell({ x: 8699.71, y: 151, z: 8700.5 }, cell), true);
});

test('installTowerPlace: a tower block asked for on the ground goes out snapped once the feet are above the cell', async () => {
  const { bot, calls } = fakeBot(151 + 3e-14);
  installTowerPlace(bot);
  let done = false;
  const p = bot.placeBlock(ref, up).then(() => (done = true));
  for (let i = 0; i < 6 && !done; i++) {
    await flush();
    bot.tick();
    await flush();
  }
  await p;
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.how, 'snapped');
  assert.ok(calls[0]!.y >= 152, `sent at feet ${calls[0]!.y}`);
  assert.deepEqual(calls[0]!.opts, { swingArm: 'right', forceLook: true });
});

test('installTowerPlace: a placement out of the bot\'s box is as before; into it on the ground with no jump, it fails at once', async () => {
  const { bot, calls } = fakeBot();
  installTowerPlace(bot);
  await bot.placeBlock({ position: new Vec3(8702, 150, 8700) }, up);
  bot.jump = false;
  await bot.placeBlock({ position: new Vec3(8701, 151, 8700) }, new Vec3(0, 0, 1));
  // Recording 82: the step aside dropped, the block asked for in the cell the bot stands in.
  await assert.rejects(bot.placeBlock(ref, up), /standing in that cell/);
  assert.deepEqual(
    calls.map((c) => c.how),
    ['turned', 'turned'],
  );
});

test('trackPlanStart / inPlanStart: the cells the bot stood in when the last search began', () => {
  const searches: unknown[][] = [];
  const bot = {
    entity: { position: new Vec3(8700.5, 151, 8700.63) },
    pathfinder: { getPathTo: (...a: unknown[]) => (searches.push(a), 'path') },
  };
  trackPlanStart(bot as never);
  assert.equal(inPlanStart(bot, { x: 8700, y: 151, z: 8700 }), true);
  assert.equal(inPlanStart(bot, { x: 8700, y: 152, z: 8700 }), true);
  assert.equal(inPlanStart(bot, { x: 8700, y: 153, z: 8700 }), false);
  assert.equal(inPlanStart(bot, { x: 8700, y: 151, z: 8701 }), false);
  bot.entity.position = new Vec3(8700.5, 151, 8701.5);
  // Not until a search begins.
  assert.equal(inPlanStart(bot, { x: 8700, y: 151, z: 8700 }), true);
  assert.equal(bot.pathfinder.getPathTo('movements', 'goal'), 'path');
  assert.deepEqual(searches, [['movements', 'goal']]);
  assert.equal(inPlanStart(bot, { x: 8700, y: 151, z: 8700 }), false);
  assert.equal(inPlanStart(bot, { x: 8700, y: 151, z: 8701 }), true);
  // Once a bot.
  trackPlanStart(bot as never);
  bot.pathfinder.getPathTo();
  assert.equal(searches.length, 2);
});

test('installTowerPlace: jump let go on the ground, or feet that never clear the cell, give up with an error', async () => {
  const a = fakeBot();
  installTowerPlace(a.bot);
  const p = assert.rejects(a.bot.placeBlock(ref, up), /no longer jumping/);
  a.bot.jump = false;
  a.bot.entity.onGround = true;
  a.bot.tick();
  await p;
  assert.equal(a.calls.length, 0);

  const b = fakeBot();
  installTowerPlace(b.bot);
  // A ceiling over the head: the jump never gets the feet up.
  b.bot.tick = () => b.bot.emit('physicsTick');
  const q = assert.rejects(b.bot.placeBlock(ref, up), /did not get above the cell/);
  for (let i = 0; i <= TOWER_WAIT_TICKS; i++) {
    await flush();
    b.bot.tick();
  }
  await q;
  assert.equal(b.calls.length, 0);
});

test('installTowerPlace: a refused placement logs what was in hand when it went out, and what is now (recording 89)', async () => {
  // The pathfinder equips the block, the placement goes out, and by the server's answer a dig has
  // put the pickaxe back in hand: the line names both.
  const held = { name: 'netherrack' };
  const bot = {
    entity: { position: new Vec3(0.5, 64, 0.5), onGround: true },
    heldItem: held as { name: string } | null,
    getControlState: () => false,
    once: () => undefined,
    removeListener: () => undefined,
    blockAt: () => ({ name: 'air' }),
    _genericPlace: async () => undefined,
    placeBlock: async function (this: unknown, ..._args: unknown[]) {
      await bot._genericPlace();
      bot.heldItem = { name: 'stone_pickaxe' };
      throw new Error('Server refused to place stone_pickaxe at (3, 63, 0): the block is still air');
    },
  };
  installTowerPlace(bot as never);
  const lines: string[] = [];
  const was = process.env.DEBUG;
  process.env.DEBUG = '1';
  const orig = console.log;
  console.log = (s: string) => void lines.push(String(s));
  try {
    await assert.rejects(bot.placeBlock({ position: new Vec3(3, 62, 0) } as never, new Vec3(0, 1, 0)));
  } finally {
    console.log = orig;
    if (was === undefined) delete process.env.DEBUG;
    else process.env.DEBUG = was;
  }
  assert.ok(lines.some((l) => /placeBlock: netherrack \(now stone_pickaxe\) into \(3, 63, 0\)/.test(l)), lines.join('\n'));
});
