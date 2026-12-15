import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { buriedIn, digOut, moreAbove, sideways } from '../../src/reflex/behaviours.js';

type Cell = { name: string; boundingBox: 'block' | 'empty'; shapes?: number[][]; diggable?: boolean };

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

test('sideways: out of a gravel column into the rock beside it, not under more gravel', () => {
  // A 1x1 shaft in stone (floor at y 5) with gravel coming down it from y 7 up.
  const stone: Cell = { name: 'stone', boundingBox: 'block', diggable: true };
  const gravel: Cell = { name: 'gravel', boundingBox: 'block', diggable: true };
  const cells: Record<string, Cell> = {};
  for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) for (let y = 5; y <= 12; y++) if (x || z || y === 5) cells[`${x},${y},${z}`] = stone;
  for (let y = 7; y <= 12; y++) cells[`0,${y},0`] = gravel;
  const at = new Vec3(0.5, 6, 0.5);
  const side = sideways(botAt(at, cells));
  assert.ok(side, 'a way out');
  assert.equal(side!.y, 6);
  assert.equal(Math.abs(side!.x) + Math.abs(side!.z), 1, 'next to the bot');
  // Gravel over three of the four: the fourth.
  for (const [x, z] of [[1, 0], [0, 1], [0, -1]]) cells[`${x},8,${z}`] = gravel;
  assert.deepEqual(sideways(botAt(at, cells))?.toArray(), [-1, 6, 0]);
  // Gravel over all four: no way out sideways.
  cells['-1,8,0'] = gravel;
  assert.equal(sideways(botAt(at, cells)), undefined);
});

test('moreAbove: gravel over the head, standing or already falling, means more to come', () => {
  const at = new Vec3(0.5, 6, 0.5);
  const gravel: Cell = { name: 'gravel', boundingBox: 'block' };
  const head = { position: new Vec3(0, 7, 0) } as never;
  const bot = (cells: Record<string, Cell>, entities: Array<{ name: string; position: Vec3 }> = []) =>
    Object.assign(botAt(at, cells), { entities: Object.fromEntries(entities.map((e, i) => [i, e])) }) as Bot;
  assert.equal(moreAbove(bot({ '0,8,0': gravel }), head), true, 'a block of it over the head cell');
  assert.equal(moreAbove(bot({}), head), false, 'open air over the head');
  // Once the first block is dug the rest of the column comes down as falling blocks.
  assert.equal(moreAbove(bot({}, [{ name: 'falling_block', position: new Vec3(0.5, 11.3, 0.5) }]), head), true);
  assert.equal(moreAbove(bot({}, [{ name: 'falling_block', position: new Vec3(3.5, 11.3, 0.5) }]), head), false, 'one off to the side');
  assert.equal(moreAbove(bot({}, [{ name: 'zombie', position: new Vec3(0.5, 9, 0.5) }]), head), false);
});

test('buriedIn: a bot asleep in bed lies with its eyes by the wall; that is no burial', () => {
  const inBed = new Vec3(0.5, 6.5625, 0.5);
  const cells: Record<string, Cell> = { '0,8,0': { name: 'diorite', boundingBox: 'block' } };
  assert.equal(buriedIn(botAt(inBed, cells))?.name, 'diorite', 'awake, its eyes would be in the rock');
  assert.equal(buriedIn(Object.assign(botAt(inBed, cells), { isSleeping: true }) as Bot), undefined);
});

test('digOut: a box comes down, but not a wall with lava behind it', async () => {
  // Boxed in at (0, 6, 0): four walls at feet and head height and a roof; lava against the east wall.
  const placed: Vec3[] = [];
  const cells: Record<string, Cell> = {};
  for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]])
    for (const y of [6, 7]) {
      placed.push(new Vec3(x, y, z));
      cells[`${x},${y},${z}`] = { name: 'netherrack', boundingBox: 'block' };
    }
  placed.push(new Vec3(0, 8, 0));
  cells['0,8,0'] = { name: 'netherrack', boundingBox: 'block' };
  cells['2,6,0'] = { name: 'lava', boundingBox: 'empty' };
  // On the ground (walls over a drop are left standing: see sideOverDrop).
  for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) cells[`${x},5,${z}`] = { name: 'netherrack', boundingBox: 'block' };
  const dug: string[] = [];
  const bot = Object.assign(botAt(new Vec3(0.5, 6, 0.5), cells), {
    tool: { equipForBlock: async () => {} },
    dig: async (b: { position: Vec3 }) => {
      dug.push(b.position.toString());
      delete cells[`${b.position.x},${b.position.y},${b.position.z}`];
    },
  }) as unknown as Bot;
  const c = { bot, mcData: {} as never, signal: new AbortController().signal, fleeMovements: undefined };
  const note = await digOut(c, { type: 'box', origin: new Vec3(0, 6, 0), cover: new Vec3(0, 8, 0), kind: 'emergency', since: 0, placed });
  assert.equal(dug.length, 8, 'the roof and seven walls');
  assert.ok(!dug.includes(new Vec3(1, 6, 0).toString()), 'not the wall with lava against it');
  assert.match(note, /left 1 with lava behind/);
});

test('digOut: walls on a bridge one wide leave the four side cells over the drop standing', async () => {
  // A bridge along x at y 5 (x -3..3, z 0 only), walled in at (0, 6, 0); as boxIn does, a block
  // under each side cell off the bridge first, to place it against.
  const placed: Vec3[] = [];
  const cells: Record<string, Cell> = {};
  for (let x = -3; x <= 3; x++) cells[`${x},5,0`] = { name: 'nether_bricks', boundingBox: 'block' };
  for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]])
    for (const y of z ? [5, 6, 7] : [6, 7]) {
      placed.push(new Vec3(x, y, z));
      cells[`${x},${y},${z}`] = { name: 'netherrack', boundingBox: 'block' };
    }
  placed.push(new Vec3(0, 8, 0));
  cells['0,8,0'] = { name: 'netherrack', boundingBox: 'block' };
  const dug: string[] = [];
  const bot = Object.assign(botAt(new Vec3(0.5, 6, 0.5), cells), {
    tool: { equipForBlock: async () => {} },
    dig: async (b: { position: Vec3 }) => {
      dug.push(b.position.toString());
      delete cells[`${b.position.x},${b.position.y},${b.position.z}`];
    },
  }) as unknown as Bot;
  const c = { bot, mcData: {} as never, signal: new AbortController().signal, fleeMovements: undefined };
  const note = await digOut(c, { type: 'box', origin: new Vec3(0, 6, 0), cover: new Vec3(0, 8, 0), kind: 'emergency', since: 0, placed, perch: true });
  assert.deepEqual(dug.sort(), ['(-1, 6, 0)', '(-1, 7, 0)', '(0, 8, 0)', '(1, 6, 0)', '(1, 7, 0)'].sort(), 'the roof and the two ends on the bridge');
  assert.match(note, /left 6 over the drop/);
});

test('fallsSettled: waits for gravel on its way down into a dug cell, not after plain stone', async () => {
  const { fallsSettled } = await import('../../src/skills/helpers.js');
  const p = new Vec3(0, 7, 0);
  const cells: Record<string, Cell> = {};
  const entities: Record<number, { name: string; position: Vec3 }> = {};
  const bot = { entity: { position: new Vec3(0.5, 6, 0.5) }, entities, blockAt: botAt(new Vec3(0, 0, 0), cells).blockAt } as unknown as Bot;
  const ctx = { bot, signal: new AbortController().signal, deadline: Date.now() + 60_000 } as never;
  // Nothing over the cell: back after the first look.
  let t = Date.now();
  await fallsSettled(ctx, p);
  assert.ok(Date.now() - t < 400, `quick with nothing over it (${Date.now() - t} ms)`);
  // Gravel resting over the cell, starting to fall 300 ms on and landing 600 ms on (recording 68's
  // tunnel saw the cell still open 120 ms after the dig, and the bot stepped in under the gravel).
  cells['0,8,0'] = { name: 'gravel', boundingBox: 'block' };
  setTimeout(() => {
    delete cells['0,8,0'];
    entities[1] = { name: 'falling_block', position: new Vec3(0.5, 8, 0.5) };
  }, 300);
  setTimeout(() => {
    delete entities[1];
    cells['0,7,0'] = { name: 'gravel', boundingBox: 'block' };
  }, 600);
  t = Date.now();
  await fallsSettled(ctx, p);
  const waited = Date.now() - t;
  assert.ok(waited >= 550 && waited < 1000, `waited for it to land (${waited} ms)`);
  assert.equal(bot.blockAt(p)!.name, 'gravel', 'landed in the cell, to be dug again');
});
