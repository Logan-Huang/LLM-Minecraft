import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { watchHurts } from '../../src/reflex/hurtLog.js';

function fakeBot(blocks: Record<string, string> = {}) {
  const bot = new EventEmitter() as EventEmitter & Record<string, unknown>;
  const entity = { position: new Vec3(0.5, 64, 0.5), onGround: true, metadata: { 0: 0 } as Record<number, unknown>, type: 'player' };
  Object.assign(bot, {
    health: 20,
    food: 20,
    oxygenLevel: 20,
    entity,
    entities: {} as Record<number, unknown>,
    blockAt: (p: Vec3) => {
      const f = p.floored();
      const name = blocks[`${f.x},${f.y},${f.z}`] ?? (f.y < 64 ? 'netherrack' : 'air');
      return { name, position: f, boundingBox: name === 'air' || name === 'fire' ? 'empty' : 'block' };
    },
  });
  return { bot: bot as unknown as Bot & EventEmitter, entity };
}

test('hurt log: recording 50 burning in a crimson forest says "on fire", with where and how much', () => {
  const { bot, entity } = fakeBot({ '1,64,0': 'fire' });
  const lines: string[] = [];
  watchHurts(bot, (t) => lines.push(t));
  entity.metadata[0] = 1; // alight
  (bot as unknown as { health: number }).health = 17;
  bot.emit('health');
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /^hurt: 20 → 17 at \(0, 64, 0\): on fire$/);
  // Less than one point lost (regeneration noise, rounding): not logged.
  (bot as unknown as { health: number }).health = 16.5;
  bot.emit('health');
  assert.equal(lines.length, 1);
});

test('hurt log: a hit names the mob, a landing the fall, and nothing seen says so', () => {
  const { bot, entity } = fakeBot();
  const lines: string[] = [];
  const w = watchHurts(bot, (t) => lines.push(t));
  const zombie = { id: 7, name: 'zombie', type: 'hostile', position: new Vec3(1.5, 64, 0.5) };
  (bot as unknown as { entities: Record<number, unknown> }).entities[7] = zombie;
  bot.emit('entityHurt', entity, zombie);
  (bot as unknown as { health: number }).health = 16;
  bot.emit('health');
  assert.match(lines[0]!, /hit by zombie; nearest zombie 1\.0 blocks off$/);
  // A fall: in the air from y 70, landed at 64.
  delete (bot as unknown as { entities: Record<number, unknown> }).entities[7];
  entity.onGround = false;
  entity.position = new Vec3(0.5, 70, 0.5);
  bot.emit('move');
  entity.position = new Vec3(0.5, 64, 0.5);
  entity.onGround = true;
  bot.emit('move');
  assert.deepEqual(w.causes(Date.now() + 1500), [], 'the hit and the landing are old news a second and a half later');
  (bot as unknown as { health: number }).health = 13;
  bot.emit('health');
  // The zombie's hit is still under a second old here, so both are given.
  assert.match(lines[1]!, /: hit by zombie, fell 6\.0 blocks$/);
});

test('hurt log: no cause it can see is said plainly', () => {
  const { bot } = fakeBot();
  const lines: string[] = [];
  watchHurts(bot, (t) => lines.push(t));
  (bot as unknown as { health: number }).health = 18;
  bot.emit('health');
  assert.match(lines[0]!, /: cause not seen$/);
});
