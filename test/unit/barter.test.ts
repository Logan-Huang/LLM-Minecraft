import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Bot } from 'mineflayer';
import type { Entity } from 'prismarine-entity';
import { Vec3 } from 'vec3';
import { ADMIRE_MS, barterTargets, barterWithPiglins, viewPiglin, type PiglinView } from '../../src/skills/barter.js';
import type { SkillContext } from '../../src/skills/types.js';

const view = (over: Partial<PiglinView>): PiglinView => ({ id: 1, name: 'piglin', distance: 5, baby: false, admiring: false, seen: true, ...over });

test('barterTargets: adult piglins in plain sight, nearest first', () => {
  const views = [view({ id: 1, distance: 9 }), view({ id: 2, distance: 4 }), view({ id: 3, distance: 6 })];
  assert.deepEqual(barterTargets(views, new Map(), new Set(), 0).map((v) => v.id), [2, 3, 1]);
});

test('barterTargets: no babies, brutes, piglins looking gold over, out of sight or too far', () => {
  const views = [
    view({ id: 1, baby: true }),
    view({ id: 2, name: 'piglin_brute' }),
    view({ id: 3, admiring: true }),
    view({ id: 4, seen: false }),
    view({ id: 5, distance: 30 }),
    view({ id: 6, name: 'zombified_piglin' }),
    view({ id: 7 }),
  ];
  assert.deepEqual(barterTargets(views, new Map(), new Set(), 0).map((v) => v.id), [7]);
});

test('barterTargets: one handed an ingot is left alone while it looks it over, then taken again', () => {
  const views = [view({ id: 1, distance: 3 }), view({ id: 2, distance: 8 })];
  const given = new Map([[1, 10_000]]);
  assert.deepEqual(barterTargets(views, given, new Set(), 10_000 + ADMIRE_MS - 500).map((v) => v.id), [2]);
  assert.deepEqual(barterTargets(views, given, new Set(), 10_000 + ADMIRE_MS + 500).map((v) => v.id), [1, 2]);
  assert.deepEqual(barterTargets(views, given, new Set([2]), 10_000).map((v) => v.id), []);
});

function fakeBot(opts: { dimension?: string; head?: string; ingots?: number }): Bot {
  const slots: Array<{ name: string; count: number } | null> = new Array(46).fill(null);
  if (opts.head) slots[5] = { name: opts.head, count: 1 };
  if (opts.ingots) slots[36] = { name: 'gold_ingot', count: opts.ingots };
  return {
    game: { dimension: opts.dimension ?? 'the_nether' },
    inventory: { slots, items: () => slots.slice(9).filter(Boolean) },
    entity: { position: new Vec3(0, 64, 0) },
    entities: {},
    health: 20,
  } as unknown as Bot;
}

const ctxOf = (bot: Bot): SkillContext =>
  ({ bot, mcData: {} as never, signal: new AbortController().signal, deadline: Date.now() + 60_000, log: () => undefined }) as SkillContext;

test('barterWithPiglins: only in the Nether, only wearing gold, only with ingots', async () => {
  await assert.rejects(barterWithPiglins(ctxOf(fakeBot({ dimension: 'overworld', head: 'golden_helmet', ingots: 4 }))), /Nether only/);
  await assert.rejects(barterWithPiglins(ctxOf(fakeBot({ head: 'iron_helmet', ingots: 4 }))), /no gold armour/);
  await assert.rejects(barterWithPiglins(ctxOf(fakeBot({ head: 'golden_helmet' }))), /no gold ingots/);
  await assert.rejects(barterWithPiglins(ctxOf(fakeBot({ head: 'golden_helmet', ingots: 4 }))), /no adult piglin in plain sight/);
});

test('viewPiglin: the baby flag and the gold in its off hand', () => {
  const bot = { entity: { position: new Vec3(0, 64, 0) }, world: {} } as unknown as Bot;
  const meta: unknown[] = [];
  meta[17] = true;
  const baby = { id: 4, name: 'piglin', position: new Vec3(3, 64, 4), metadata: meta, equipment: [undefined, undefined] } as unknown as Entity;
  const busy = { id: 5, name: 'piglin', position: new Vec3(0, 64, 2), metadata: [], equipment: [{ name: 'golden_sword' }, { name: 'gold_ingot' }] } as unknown as Entity;
  assert.deepEqual(viewPiglin(bot, baby), { id: 4, name: 'piglin', distance: 5, baby: true, admiring: false, seen: true });
  assert.equal(viewPiglin(bot, busy).admiring, true);
  assert.equal(viewPiglin(bot, busy).baby, false);
});
