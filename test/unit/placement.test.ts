import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { blockedByEntity, findPlacementSpots } from '../../src/skills/helpers.js';
import type { SkillContext } from '../../src/skills/types.js';

/** Stone everywhere but a 1x2 tunnel along x at z 0 (feet y 64); the bot stands in it at `x`. */
function tunnelBot(x: number, mobs: Array<{ name: string; position: Vec3; width: number; height: number }> = []) {
  const blockAt = (p: Vec3) => {
    const air = p.z === 0 && (p.y === 64 || p.y === 65) && Math.abs(p.x) <= 6;
    return air ? { name: 'air', boundingBox: 'empty', position: p } : { name: 'stone', boundingBox: 'block', position: p };
  };
  const self = { name: 'player', position: new Vec3(x, 64, 0.5), width: 0.6, height: 1.8 };
  const entities: Record<number, unknown> = { 1: self };
  mobs.forEach((m, i) => (entities[i + 2] = m));
  const bot = { entity: self, entities, blockAt } as unknown as Bot;
  return { bot, ctx: { bot } as unknown as SkillContext };
}

test('placement spots skip the cell the bot leans into, and cells with a mob in them', () => {
  // In the middle of its block: the cells either side along the tunnel are free.
  const mid = tunnelBot(0.5);
  assert.deepEqual(findPlacementSpots(mid.ctx).slice(0, 2).map((p) => p.x).sort(), [-1, 1]);
  // At x 0.8 its body (0.6 wide) reaches into x 1: the server refuses a block there.
  const off = tunnelBot(0.8);
  assert.ok(blockedByEntity(off.bot, new Vec3(1, 64, 0)));
  assert.ok(!findPlacementSpots(off.ctx).some((p) => p.x === 1));
  assert.equal(findPlacementSpots(off.ctx)[0]!.x, -1);
  // A zombie standing at x -1.5: not there either. A dropped item doesn't count.
  const zombie = tunnelBot(0.5, [
    { name: 'zombie', position: new Vec3(-1.5, 64, 0.5), width: 0.6, height: 1.95 },
    { name: 'item', position: new Vec3(1.5, 64, 0.5), width: 0.25, height: 0.25 },
  ]);
  assert.equal(blockedByEntity(zombie.bot, new Vec3(-2, 64, 0))?.name, 'zombie');
  assert.equal(blockedByEntity(zombie.bot, new Vec3(1, 64, 0)), undefined);
  assert.deepEqual(findPlacementSpots(zombie.ctx).map((p) => p.x).sort(), [-1, 1, 2]);
});

test('placeAt breaks weeping vines in the cell first, as a player does; a torch or stone is left as it was', async () => {
  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url);
  const Block = require('prismarine-block')('1.21.4');
  const mcData = require('minecraft-data')('1.21.4');
  const { placeAt, softPlant } = await import('../../src/skills/base.js');
  const of = (name: string) => Block.fromProperties(name, {}, 0);
  for (const name of ['weeping_vines_plant', 'weeping_vines', 'twisting_vines', 'poppy', 'oak_sapling', 'crimson_fungus']) assert.ok(softPlant(of(name)), name);
  for (const name of ['torch', 'redstone_wire', 'tripwire', 'stone', 'air', 'short_grass', 'water', 'lava', 'fire']) assert.ok(!softPlant(of(name)), name);

  // A netherrack ledge at x <= 0 (floor y 63); the floor cell ahead, (1, 63, 0), holds weeping vines
  // hanging down over a drop (recording 72's tunnel leg).
  const key = (p: Vec3) => `${p.x},${p.y},${p.z}`;
  const set = new Map<string, string>([[key(new Vec3(1, 63, 0)), 'weeping_vines_plant']]);
  const blockAt = (p: Vec3) => {
    const name = set.get(key(p)) ?? (p.y <= 63 && p.x <= 0 ? 'netherrack' : 'air');
    const b = of(name);
    b.position = p;
    return b;
  };
  const dug: string[] = [];
  const self = { name: 'player', position: new Vec3(0.5, 64, 0.5), width: 0.6, height: 1.8 };
  const bot = {
    entity: self,
    entities: { 1: self },
    blockAt,
    canDigBlock: () => true,
    dig: async (b: { name: string; position: Vec3 }) => {
      dug.push(b.name);
      set.set(key(b.position), 'air');
    },
    stopDigging: () => {},
    inventory: { items: () => [{ name: 'netherrack', count: 12 }] },
    equip: async () => {},
    placeBlock: async (ref: { position: Vec3 }, face: Vec3) => {
      set.set(key(ref.position.plus(face)), 'netherrack');
    },
  } as unknown as Bot;
  const ctx = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 60_000, log: () => {} } as unknown as SkillContext;
  const r = await placeAt(ctx, 'netherrack', new Vec3(1, 63, 0));
  assert.deepEqual(dug, ['weeping_vines_plant']);
  assert.match(r, /Placed netherrack at \(1, 63, 0\)/);

  // A torch there: not broken, and the place fails as before.
  set.set(key(new Vec3(1, 63, 0)), 'torch');
  dug.length = 0;
  await assert.rejects(placeAt(ctx, 'netherrack', new Vec3(1, 63, 0)), /occupied by torch/);
  assert.deepEqual(dug, []);
});
