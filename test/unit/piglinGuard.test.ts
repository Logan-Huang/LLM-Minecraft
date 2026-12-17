import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import minecraftData from 'minecraft-data';
import { GUARDED_BY_PIGLINS, guardingPiglin, inAngerBox, piglinInAngerBox } from '../../src/bot/piglinGuard.js';
import { installDigGuard } from '../../src/bot/digGuard.js';
import { digSafety } from '../../src/skills/progression.js';

/** The 26.1 tag minecraft:guarded_by_piglins, with its copper chests, shulker boxes and gold ores spelled out. */
const TAG = new Set([
  'gold_block', 'barrel', 'chest', 'ender_chest', 'gilded_blackstone', 'trapped_chest', 'raw_gold_block',
  'gold_ore', 'nether_gold_ore', 'deepslate_gold_ore',
]);

test('the guarded-block pattern matches the 26.1 tag and nothing else', () => {
  const names = Object.keys(minecraftData('26.1').blocksByName);
  const want = names.filter((n) => TAG.has(n) || /shulker_box$/.test(n) || /copper_chest$/.test(n));
  assert.ok(want.length >= 10 + 17 + 8, `${want.length} names`);
  assert.deepEqual(names.filter((n) => GUARDED_BY_PIGLINS.test(n)).sort(), want.sort());
  for (const n of ['netherrack', 'gold_nugget', 'golden_helmet', 'blackstone', 'copper_ore', 'iron_ore', 'chest_minecart']) assert.ok(!GUARDED_BY_PIGLINS.test(n), n);
});

test('the anger box: the player box grown by 16, against a piglin box', () => {
  const feet = { x: 0.5, y: 60, z: 0.5 };
  assert.ok(inAngerBox(feet, { x: 17, y: 60, z: 0.5 }));
  assert.ok(!inAngerBox(feet, { x: 17.2, y: 60, z: 0.5 }));
  assert.ok(inAngerBox(feet, { x: 0.5, y: 77.7, z: 0.5 }));
  assert.ok(!inAngerBox(feet, { x: 0.5, y: 77.9, z: 0.5 }));
  assert.ok(inAngerBox(feet, { x: 0.5, y: 42.1, z: 0.5 }));
  assert.ok(!inAngerBox(feet, { x: 0.5, y: 41.9, z: 0.5 }));
  // A box, not a ball: a corner 16 out each way is inside.
  assert.ok(inAngerBox(feet, { x: 16.5, y: 60, z: 16.5 }));
  assert.ok(!inAngerBox(feet, { x: 18, y: 60, z: 0.5 }));
  assert.ok(inAngerBox(feet, { x: 18, y: 60, z: 0.5 }, 2));
});

/** A bot at x 0.5 standing on netherrack, with gold ore at x 2 by its feet, and these mobs about. */
function fakeBot(mobs: Array<{ name: string; x: number; z?: number; y?: number }>, ore = 'nether_gold_ore') {
  const blocks = new Map<string, string>([['2,60,0', ore]]);
  const blockAt = (p: Vec3) => {
    const name = blocks.get(`${p.x},${p.y},${p.z}`) ?? (p.y < 60 ? 'netherrack' : 'air');
    return { name, position: p, boundingBox: name === 'air' ? 'empty' : 'block', diggable: true };
  };
  const entities: Record<number, unknown> = {};
  mobs.forEach((m, i) => {
    entities[i + 10] = { id: i + 10, name: m.name, position: new Vec3(m.x, m.y ?? 60, m.z ?? 0.5), isValid: true };
  });
  const dug: string[] = [];
  const bot = {
    entity: { position: new Vec3(0.5, 60, 0.5) },
    entities,
    blockAt,
    dig: async (b: { position: Vec3 }) => {
      dug.push(`${b.position.x},${b.position.y},${b.position.z}`);
    },
  };
  return { bot, dug };
}

test('guardingPiglin: gold ore with a piglin, adult or baby, within the box; not brutes, not zombified ones, not other blocks', () => {
  const ore = new Vec3(2, 60, 0);
  assert.ok(guardingPiglin(fakeBot([{ name: 'piglin', x: 12 }]).bot as never, ore));
  assert.ok(guardingPiglin(fakeBot([{ name: 'piglin', x: -14, z: 10 }]).bot as never, ore));
  assert.equal(guardingPiglin(fakeBot([{ name: 'piglin', x: 30 }]).bot as never, ore), undefined);
  assert.equal(guardingPiglin(fakeBot([{ name: 'piglin_brute', x: 5 }, { name: 'zombified_piglin', x: 5 }]).bot as never, ore), undefined);
  assert.equal(guardingPiglin(fakeBot([{ name: 'piglin', x: 5 }], 'netherrack').bot as never, ore), undefined);
  assert.ok(guardingPiglin(fakeBot([{ name: 'piglin', x: 5 }], 'gilded_blackstone').bot as never, ore));
  // 19.5 from the bot, 18 from the ore: in the box of a player at the ore with 2 blocks of slack only.
  assert.ok(guardingPiglin(fakeBot([{ name: 'piglin', x: 20 }]).bot as never, ore, 2));
  assert.equal(guardingPiglin(fakeBot([{ name: 'piglin', x: 20 }]).bot as never, ore, 0), undefined);
});

test('digSafety turns down gold ore with a piglin about, and lets it be dug with none', () => {
  const near = digSafety(fakeBot([{ name: 'piglin', x: 12 }]).bot as never, new Vec3(2, 60, 0));
  assert.equal(near.ok, false);
  assert.match(near.why ?? '', /nether_gold_ore at .* with a piglin 10 blocks off \(breaking it angers them\)/);
  assert.equal(digSafety(fakeBot([{ name: 'piglin', x: 40 }]).bot as never, new Vec3(2, 60, 0)).ok, true);
  assert.equal(digSafety(fakeBot([{ name: 'zombified_piglin', x: 4 }]).bot as never, new Vec3(2, 60, 0)).ok, true);
});

test('the dig guard refuses gold ore with a piglin in the bot\'s anger box, and digs it with none', async () => {
  const near = fakeBot([{ name: 'piglin', x: 12 }]);
  installDigGuard(near.bot as never);
  assert.ok(piglinInAngerBox(near.bot as never));
  await assert.rejects(near.bot.dig({ position: new Vec3(2, 60, 0), name: 'nether_gold_ore' } as never), /Not breaking the nether_gold_ore: a piglin 12 blocks off/);
  await near.bot.dig({ position: new Vec3(3, 60, 0), name: 'netherrack' } as never);
  assert.deepEqual(near.dug, ['3,60,0']);
  const far = fakeBot([{ name: 'piglin', x: 30 }]);
  installDigGuard(far.bot as never);
  await far.bot.dig({ position: new Vec3(2, 60, 0), name: 'nether_gold_ore' } as never);
  assert.deepEqual(far.dug, ['2,60,0']);
});
