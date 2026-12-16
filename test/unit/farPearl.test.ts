import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { farPearl } from '../../src/skills/endgame.js';

const item = (id: number, name: string, p: Vec3) => ({ id, name: 'item', position: p, getDroppedItem: () => ({ name }) });

test('farPearl: the nearest pearl 8 to 24 blocks off, once each (pearls bench: one left 13 blocks off in a dip)', () => {
  const me = new Vec3(168.5, 41, 56.5);
  const entities: Record<number, unknown> = {
    1: item(1, 'ender_pearl', new Vec3(156, 33, 52)), // 13 off, 8 down: the bench's pearl
    2: item(2, 'ender_pearl', new Vec3(170, 41, 58)), // 2 off: the kill's own pick-up takes it
    3: item(3, 'ender_pearl', new Vec3(168, 41, 90)), // 34 off: too far
    4: item(4, 'netherrack', new Vec3(160, 41, 50)), // not a pearl
    5: item(5, 'ender_pearl', new Vec3(150, 41, 40)), // 25 off: too far
    6: { id: 6, name: 'enderman', position: new Vec3(158, 41, 56) },
  };
  // No world to cast rays in: everything counts as in sight.
  const bot = { entity: { position: me }, entities } as unknown as Bot;
  const tried = new Set<number>();
  assert.equal(farPearl(bot, tried)?.id, 1);
  tried.add(1);
  assert.equal(farPearl(bot, tried), undefined, 'each one tried once');
  // A nearer one 10 off comes first.
  entities[7] = item(7, 'ender_pearl', new Vec3(178, 41, 60));
  tried.clear();
  assert.equal(farPearl(bot, tried)?.id, 7);
});

test('farPearl: not one out of sight behind rock', () => {
  const me = new Vec3(0.5, 64, 0.5);
  const entities: Record<number, unknown> = { 1: item(1, 'ender_pearl', new Vec3(12.5, 64, 0.5)) };
  // A wall at x 5: every ray cast hits it.
  const world = { raycast: () => ({ position: new Vec3(5, 65, 0) }) };
  const bot = { entity: { position: me }, entities, world } as unknown as Bot;
  assert.equal(farPearl(bot, new Set()), undefined);
  const open = { entity: { position: me }, entities, world: { raycast: () => null } } as unknown as Bot;
  assert.equal(farPearl(open, new Set())?.id, 1);
});
