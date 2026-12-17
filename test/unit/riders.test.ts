import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { trackRiders } from '../../src/bot/riders.js';

type Ent = { id: number; name: string; position: Vec3; height: number; passengers: Ent[]; vehicle?: Ent | null };

function world() {
  const bot = new EventEmitter() as EventEmitter & { _client: EventEmitter; entities: Record<number, Ent>; entity: Ent };
  bot._client = new EventEmitter();
  const me: Ent = { id: 1, name: 'player', position: new Vec3(0, 64, 0), height: 1.8, passengers: [] };
  const chicken: Ent = { id: 2, name: 'chicken', position: new Vec3(20, 64, 0), height: 0.7, passengers: [] };
  // A rider's position as it got on, far off: the server never sends it again while it rides.
  const zombie: Ent = { id: 3, name: 'zombie', position: new Vec3(20, 64.35, 0), height: 0.975, passengers: [] };
  bot.entity = me;
  bot.entities = { 1: me, 2: chicken, 3: zombie };
  trackRiders(bot as unknown as Bot);
  return { bot, me, chicken, zombie };
}

test('riders: a baby zombie on a chicken goes where the chicken goes (recording 88)', () => {
  const { bot, chicken, zombie } = world();
  bot._client.emit('set_passengers', { entityId: 2, passengers: [3] });
  assert.equal(zombie.vehicle, chicken);
  // The chicken runs up to the bot; only its moves come in.
  chicken.position = new Vec3(0.5, 64, 0.8);
  bot.emit('entityMoved', chicken);
  assert.ok(zombie.position.distanceTo(new Vec3(0.5, 64.35, 0.8)) < 1e-9, `zombie at ${zombie.position}`);
  assert.ok(zombie.position.distanceTo(bot.entity.position) < 2);
});

test('riders: one that gets down is let go, and its own moves count again', () => {
  const { bot, chicken, zombie } = world();
  bot._client.emit('set_passengers', { entityId: 2, passengers: [3] });
  bot._client.emit('set_passengers', { entityId: 2, passengers: [] });
  assert.equal(zombie.vehicle, undefined);
  assert.deepEqual(chicken.passengers, []);
  zombie.position = new Vec3(5, 64, 5);
  chicken.position = new Vec3(9, 64, 9);
  bot.emit('entityMoved', chicken);
  assert.deepEqual([zombie.position.x, zombie.position.z], [5, 5]);
});

test('riders: the bot itself on a mount is left to its own physics', () => {
  const { bot, me, chicken } = world();
  bot._client.emit('set_passengers', { entityId: 2, passengers: [1] });
  chicken.position = new Vec3(3, 64, 3);
  bot.emit('entityMoved', chicken);
  assert.deepEqual([me.position.x, me.position.y, me.position.z], [0, 64, 0]);
});

test('riders: a mount gone leaves its riders on foot', () => {
  const { bot, chicken, zombie } = world();
  bot._client.emit('set_passengers', { entityId: 2, passengers: [3] });
  bot.emit('entityGone', chicken);
  assert.equal(zombie.vehicle, undefined);
});
