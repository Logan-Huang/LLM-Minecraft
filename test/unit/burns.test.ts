import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { burnStepCost, nearBurn, noteBurn } from '../../src/bot/burns.js';

function botAt(pos: Vec3, lava: string[]) {
  const set = new Set(lava);
  const blockAt = (p: Vec3) => ({ name: set.has(`${p.x},${p.y},${p.z}`) ? 'lava' : 'air', position: p });
  return { entity: { position: pos }, blockAt } as unknown as Bot;
}

test('burns: the lava it touched keeps the next walk well clear, for 10 minutes', () => {
  const bot = botAt(new Vec3(57.6, 63.2, -59.7), ['58,63,-60', '58,64,-60', '70,63,-60']);
  const t0 = Date.now();
  assert.equal(noteBurn(bot, t0), 2, 'the two lava blocks beside it, not the far one');
  assert.equal(noteBurn(bot, t0), 0, 'not twice');
  assert.ok(nearBurn(bot, { x: 56, y: 63, z: -61 }, t0 + 1000));
  assert.ok(nearBurn(bot, { x: 60, y: 62, z: -58 }, t0 + 1000));
  assert.ok(!nearBurn(bot, { x: 61, y: 63, z: -60 }, t0 + 1000), 'three blocks off');
  assert.ok(!nearBurn(bot, { x: 58, y: 67, z: -60 }, t0 + 1000), 'well above');
  assert.ok(!nearBurn(bot, { x: 57, y: 63, z: -60 }, t0 + 11 * 60_000), 'forgotten after 10 minutes');
  const cost = burnStepCost(bot);
  assert.ok(cost({ position: new Vec3(57, 63, -60) }) > 40);
  assert.equal(cost({ position: new Vec3(40, 63, -60) }), 0);
  assert.equal(cost(null), 0);
  // Another bot remembers nothing.
  assert.ok(!nearBurn(botAt(new Vec3(57.6, 63.2, -59.7), []), { x: 57, y: 63, z: -60 }, t0));
});
