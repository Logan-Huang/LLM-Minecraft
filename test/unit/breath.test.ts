import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { breathAt, clearLine } from '../../src/bot/breath.js';
import { claim, claimed } from '../../src/bot/claims.js';
import { ringSpot } from '../../src/skills/end.js';

function botWithClouds(me: Vec3, clouds: Vec3[]) {
  const entities: Record<string, unknown> = {};
  clouds.forEach((p, i) => (entities[i] = { name: 'area_effect_cloud', position: p, metadata: [] }));
  return { entity: { position: me }, entities } as unknown as Bot;
}

test('a claim holds until every holder lets go, and letting go twice does nothing', () => {
  const bot = {};
  assert.equal(claimed(bot, 'breath'), false);
  const a = claim(bot, 'breath');
  const b = claim(bot, 'breath');
  a();
  a();
  assert.equal(claimed(bot, 'breath'), true, 'b still holds it');
  b();
  assert.equal(claimed(bot, 'breath'), false);
  assert.equal(claimed({}, 'breath'), false, 'claims are per bot');
});

test('clearLine sees a cloud across the way, and not one off to the side', () => {
  const bot = botWithClouds(new Vec3(0, 64, 0), [new Vec3(5, 64, 0)]);
  assert.equal(clearLine(bot, new Vec3(0, 64, 0), new Vec3(10, 64, 0)), false);
  assert.equal(clearLine(bot, new Vec3(0, 64, 0), new Vec3(0, 64, 10)), true);
  assert.equal(breathAt(bot), undefined, 'the bot is not in it');
});

test('ringSpot keeps the bearing when it is clear and goes round a cloud on the way', () => {
  const top = new Vec3(0, 64, 0);
  const me = new Vec3(24, 64, 0);
  const clear = ringSpot(botWithClouds(me, []), top, 13)!;
  assert.ok(Math.abs(clear.x - 13) < 0.01 && Math.abs(clear.z) < 0.01, `straight in: ${clear}`);
  const round = ringSpot(botWithClouds(me, [new Vec3(14, 64, 0)]), top, 13)!;
  assert.ok(round, 'a way round');
  assert.ok(Math.abs(round.z) > 3, `not straight through the cloud: ${round}`);
  assert.ok(Math.abs(Math.hypot(round.x, round.z) - 13) < 0.01);
  // Clouds all round: nowhere to go.
  const ring = Array.from({ length: 12 }, (_, i) => new Vec3(Math.cos((i * Math.PI) / 6) * 13, 64, Math.sin((i * Math.PI) / 6) * 13));
  assert.equal(ringSpot(botWithClouds(me, ring), top, 13), undefined);
});

test('the dragon phase comes from entity data 16, and a sidestep is square to its line', async () => {
  const { dragonPhase, sidestep } = await import('../../src/skills/end.js');
  const md: unknown[] = [];
  md[9] = 150;
  md[16] = 6;
  assert.equal(dragonPhase({ metadata: md } as never), 6);
  assert.equal(dragonPhase({ metadata: [] } as never), undefined);
  const s = sidestep(new Vec3(10, 64, 0), new Vec3(0, 70, 0), 6);
  assert.ok(Math.abs(s.x - 10) < 1e-9 && Math.abs(Math.abs(s.z) - 6) < 1e-9, `${s}`);
});
