import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Entity } from 'prismarine-entity';
import { Vec3 } from 'vec3';
import { drawingAt } from '../../src/reflex/senses.js';

const SKELETON = ['shared_flags', 'air_supply', 'custom_name', 'custom_name_visible', 'silent', 'no_gravity', 'pose', 'ticks_frozen', 'living_entity_flags', 'health'];
const PIGLIN = [...SKELETON, 'effect_particles', 'effect_ambience', 'arrow_count', 'stinger_count', 'sleeping_pos', 'mob_flags', 'immune_to_zombification', 'baby', 'is_charging_crossbow', 'is_dancing'];

/** A mob at (0, 64, 0) whose head points along `yaw` (mineflayer's: 0 looks toward -z). */
function mob(name: string, yaw: number, meta: Record<number, unknown>): Entity {
  const metadata: unknown[] = [];
  for (const [k, v] of Object.entries(meta)) metadata[Number(k)] = v;
  return { name, position: new Vec3(0, 64, 0), yaw, headYaw: yaw, metadata } as unknown as Entity;
}

const bot = new Vec3(0, 67, -8); // 8 blocks toward -z, on a 3-high pillar

test('a skeleton drawing its bow with its head toward the bot is drawing at it', () => {
  assert.equal(drawingAt(mob('skeleton', 0, { 8: 1 }), bot, SKELETON), true);
  // Its bow in the off hand (flags 1 | 2) still counts.
  assert.equal(drawingAt(mob('skeleton', 0, { 8: 3 }), bot, SKELETON), true);
});

test('not drawing, or drawing at something else, is no shot at the bot', () => {
  assert.equal(drawingAt(mob('skeleton', 0, { 8: 0 }), bot, SKELETON), false);
  assert.equal(drawingAt(mob('skeleton', 0, {}), bot, SKELETON), false);
  // Head turned 90 degrees away (toward -x).
  assert.equal(drawingAt(mob('skeleton', Math.PI / 2, { 8: 1 }), bot, SKELETON), false);
  // 30 degrees off is still aimed this way; 40 is not.
  assert.equal(drawingAt(mob('skeleton', (30 * Math.PI) / 180, { 8: 1 }), bot, SKELETON), true);
  assert.equal(drawingAt(mob('skeleton', (40 * Math.PI) / 180, { 8: 1 }), bot, SKELETON), false);
});

test('a piglin winding its crossbow counts; a zombie with its hand busy does not', () => {
  assert.equal(drawingAt(mob('piglin', 0, { 18: true }), bot, PIGLIN), true);
  assert.equal(drawingAt(mob('piglin', 0, { 8: 1 }), bot, PIGLIN), true);
  assert.equal(drawingAt(mob('piglin', 0, { 18: false, 8: 0 }), bot, PIGLIN), false);
  assert.equal(drawingAt(mob('zombie', 0, { 8: 1 }), bot, SKELETON), false);
});

test('right below the bot any facing counts, and no metadata names is no answer', () => {
  assert.equal(drawingAt(mob('skeleton', Math.PI, { 8: 1 }), new Vec3(0.5, 67, 0.5), SKELETON), true);
  assert.equal(drawingAt(mob('skeleton', 0, { 8: 1 }), bot, undefined), false);
});
