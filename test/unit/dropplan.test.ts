import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import type { IndexedData } from 'minecraft-data';
import { dropPlan, groundFoeRange } from '../../src/skills/nether.js';
import type { SkillContext } from '../../src/skills/types.js';

/** Metadata with a slime's or magma cube's size where the server sends it (index 16). */
function sized(n: number): unknown[] {
  const md: unknown[] = [];
  md[16] = n;
  return md;
}

/**
 * The `bridge` case's ground: the bot in its walls on a bridge one wide at y 60, warped nylium on
 * netherrack 10 blocks below (its top at y 50), air between; `mobs` about.
 */
function bridgeCtx(mobs: Array<{ name: string; at: Vec3; metadata?: unknown[] }>, health = 20): SkillContext {
  const blockAt = (p: Vec3) => {
    const name = p.x === 0 && p.y === 60 && p.z === 0 ? 'netherrack' : p.y === 50 ? 'warped_nylium' : p.y < 50 ? 'netherrack' : 'air';
    const solid = name !== 'air';
    return { name, boundingBox: solid ? 'block' : 'empty', diggable: solid, position: p, type: 1, digTime: () => 400 };
  };
  const entity = { position: new Vec3(0.5, 61, 0.5) };
  const entities: Record<number, unknown> = { 0: entity };
  mobs.forEach((m, i) => (entities[i + 1] = { name: m.name, position: m.at, metadata: m.metadata ?? [] }));
  const bot = { blockAt, entity, entities, health, inventory: { items: () => [{ name: 'netherrack', count: 12, type: 1 }] } } as unknown as Bot;
  return { bot, mcData: { blocksByName: {}, blocks: {}, items: {} } as unknown as IndexedData } as unknown as SkillContext;
}

test('groundFoeRange: 8 blocks for mobs on foot; a magma cube by its size, a tiny one never', () => {
  assert.equal(groundFoeRange({ name: 'wither_skeleton' }), 8);
  assert.equal(groundFoeRange({ name: 'magma_cube', metadata: sized(4) }), 6);
  assert.equal(groundFoeRange({ name: 'magma_cube', metadata: sized(2) }), 3);
  assert.equal(groundFoeRange({ name: 'magma_cube', metadata: [] }), 0);
});

test('dropPlan: down 10 blocks off its bridge to a hole in the ground, unless a foe is by the spot', () => {
  const clear = dropPlan(bridgeCtx([]));
  assert.ok(!('why' in clear), JSON.stringify(clear));
  assert.equal(clear.drop, 10);
  assert.ok(clear.landing.equals(new Vec3(0, 51, 0)));
  // A small magma cube 5 blocks from the spot, or a tiny one at 2: down all the same.
  for (const m of [{ name: 'magma_cube', at: new Vec3(5, 51, 0), metadata: sized(2) }, { name: 'magma_cube', at: new Vec3(2, 51, 0) }]) {
    assert.ok(!('why' in dropPlan(bridgeCtx([m]))), `${m.name} at ${m.at}`);
  }
  // A big one 5 blocks off, a small one at 2, a wither skeleton at 7: it stays up.
  for (const m of [
    { name: 'magma_cube', at: new Vec3(5, 51, 0), metadata: sized(4) },
    { name: 'magma_cube', at: new Vec3(2, 51, 0), metadata: sized(2) },
    { name: 'wither_skeleton', at: new Vec3(7, 51, 0) },
  ]) {
    const r = dropPlan(bridgeCtx([m]));
    assert.ok('why' in r && r.why.startsWith(`${m.name} by the spot`), JSON.stringify(r));
  }
  // At 12 health the fall (7) would leave 5.
  const low = dropPlan(bridgeCtx([], 12));
  assert.ok('why' in low && /10-block fall at health 12/.test(low.why), JSON.stringify(low));
});
