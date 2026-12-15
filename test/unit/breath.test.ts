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

test('the flame cloud shows which way the perched dragon faces', async () => {
  const { flameDir } = await import('../../src/skills/end.js');
  const dragon = new Vec3(0, 68, 0);
  const seen = new Map<number, number | undefined>();
  const bot = (clouds: Array<{ id: number; p: Vec3; r?: number }>) =>
    ({
      entity: { position: new Vec3(20, 64, 0) },
      entities: Object.fromEntries(clouds.map((c) => [c.id, { id: c.id, name: 'area_effect_cloud', position: c.p, metadata: { 8: c.r ?? 5 } }])),
    }) as unknown as Bot;
  // An old fireball cloud seen before it breathed doesn't count; the one that shows up while it breathes does.
  const old = { id: 1, p: new Vec3(8, 64, 0), r: 3 };
  assert.equal(flameDir(bot([old]), dragon, 0, seen), undefined);
  const flame = { id: 2, p: new Vec3(0, 64, -9) };
  const f = flameDir(bot([old, flame]), dragon, 5, seen)!;
  assert.equal(f.id, 2);
  assert.ok(Math.abs(f.dir.z + 1) < 1e-9 && Math.abs(f.dir.x) < 1e-9);
});

test('noStepOff: up a tower against a pillar there is nowhere to step; a floor or a short drop beside is a way', async () => {
  const { noStepOff } = await import('../../src/reflex/behaviours.js');
  const solid = new Set<string>();
  const put = (x: number, y: number, z: number) => solid.add(`${x},${y},${z}`);
  const bot = (feet: Vec3) =>
    ({
      entity: { position: feet },
      blockAt: (p: Vec3) => ({ boundingBox: solid.has(`${p.x},${p.y},${p.z}`) ? 'block' : 'empty' }),
    }) as unknown as Bot;
  // A tower at x 0 from y 1 to 13 on a floor at y 0, the pillar's obsidian at x 1 up to y 20.
  for (let x = -6; x <= 6; x++) for (let z = -6; z <= 6; z++) put(x, 0, z);
  for (let y = 1; y <= 13; y++) put(0, y, 0);
  for (let y = 1; y <= 20; y++) put(1, y, 0);
  assert.equal(noStepOff(bot(new Vec3(0.5, 14, 0.5))), true, 'top of the tower: a wall one side, drops of 13 the others');
  assert.equal(noStepOff(bot(new Vec3(0.5, 4, 0.5))), false, 'three up: a drop of 3 beside is a way down');
  assert.equal(noStepOff(bot(new Vec3(-2.5, 1, 0.5))), false, 'on the floor');
  // A one-block hole in the floor, walls all round at the feet.
  for (const [x, z] of [[-4, 2], [-3, 1], [-3, 3], [-2, 2]]) put(x!, 1, z!);
  assert.equal(noStepOff(bot(new Vec3(-2.5, 1, 2.5))), true, 'in a one-block hole');
});
