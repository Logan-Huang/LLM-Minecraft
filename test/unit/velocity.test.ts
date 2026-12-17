import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { fixPackedSpeeds, sendsPackedSpeeds } from '../../src/bot/velocity.js';

test('26.1 sends entity speeds packed in blocks a tick; 1.21.4 does not', () => {
  assert.equal(sendsPackedSpeeds('26.1'), true);
  assert.equal(sendsPackedSpeeds('1.21.4'), false);
  assert.equal(sendsPackedSpeeds('no such version'), false);
});

function fakeBot(version: string, injected = false) {
  const client = new EventEmitter();
  const bot = new EventEmitter() as EventEmitter & Record<string, unknown>;
  bot._client = client;
  bot.version = version;
  const me = { id: 1, velocity: new Vec3(0, 0, 0) };
  const zombie = { id: 2, velocity: new Vec3(0, 0, 0) };
  // mineflayer's own handler: the packed speed divided by 8000 as an old whole-number one. Its plugins
  // go on at 'inject_allowed', after createBot has handed the bot back (and after fixPackedSpeeds).
  const mineflayers = (p: { entityId: number; velocity: { x: number; y: number; z: number } }) => {
    const e = p.entityId === 1 ? me : zombie;
    e.velocity.set(p.velocity.x / 8000, p.velocity.y / 8000, p.velocity.z / 8000);
  };
  bot.once('inject_allowed', () => {
    bot.entity = me;
    bot.entities = { 1: me, 2: zombie };
    client.on('entity_velocity', mineflayers);
    client.on('spawn_entity', mineflayers);
  });
  if (injected) bot.emit('inject_allowed');
  return { client, me, zombie, bot: bot as unknown as Bot, inject: () => bot.emit('inject_allowed') };
}

test("a zombie's knock-back moves the bot at the speed the server sent (it read 8000 times too small)", () => {
  const { client, me, zombie, bot, inject } = fakeBot('26.1');
  fixPackedSpeeds(bot);
  inject();
  // The probe's hit: 0.22 blocks a tick away from the zombie and 0.28 up.
  client.emit('entity_velocity', { entityId: 1, velocity: { x: -0.2184, y: 0.2752, z: 0 } });
  assert.ok(Math.abs(me.velocity.x + 0.2184) < 1e-9 && Math.abs(me.velocity.y - 0.2752) < 1e-9, String(me.velocity));
  // A fireball's or zombie's speed at its spawn too.
  client.emit('spawn_entity', { entityId: 2, velocity: { x: 0.1, y: 0, z: -0.05 } });
  assert.ok(Math.abs(zombie.velocity.x - 0.1) < 1e-9 && Math.abs(zombie.velocity.z + 0.05) < 1e-9);
});

test('put on a bot whose plugins are already in, it still has the last word', () => {
  const { client, me, bot } = fakeBot('26.1', true);
  fixPackedSpeeds(bot);
  client.emit('entity_velocity', { entityId: 1, velocity: { x: 0.3, y: 0.1, z: 0 } });
  assert.ok(Math.abs(me.velocity.x - 0.3) < 1e-9, String(me.velocity));
});

test('old versions keep mineflayer reading', () => {
  const { client, me, bot, inject } = fakeBot('1.21.4');
  fixPackedSpeeds(bot);
  inject();
  client.emit('entity_velocity', { entityId: 1, velocity: { x: -1747, y: 2201, z: 0 } });
  assert.ok(Math.abs(me.velocity.x + 1747 / 8000) < 1e-9);
});
