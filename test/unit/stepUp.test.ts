import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import { installStepUp, stepHeights, type PhysicsLike, type WorldLike } from '../../src/bot/stepUp.js';

const require = createRequire(import.meta.url);
const VERSION = '1.21.4';
const registry = require('prismarine-registry')(VERSION);
const Block = require('prismarine-block')(registry);
const { Physics, PlayerState } = require('prismarine-physics') as {
  Physics: (r: unknown, w: WorldLike) => PhysicsLike;
  PlayerState: new (bot: unknown, control: Record<string, boolean>) => Parameters<PhysicsLike['simulatePlayer']>[0];
};

const kinds = new Map<string, unknown>();
function kind(full: string) {
  let k = kinds.get(full);
  if (!k) {
    const [n, st] = full.split('[') as [string, string | undefined];
    const props: Record<string, string> = {};
    if (st) for (const kv of st.slice(0, -1).split(',')) props[kv.split('=')[0]!] = kv.split('=')[1]!;
    kinds.set(full, (k = Block.fromProperties(registry.blocksByName[n].id, props, 0)));
  }
  return k;
}
/** A world from a function of block coordinates to a block name. */
function world(nameAt: (x: number, y: number, z: number) => string): WorldLike {
  return {
    getBlock(p: Vec3) {
      const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
      const b = Object.create(kind(nameAt(x, y, z)) as object);
      b.position = new Vec3(x, y, z);
      return b;
    },
  };
}

/** Walks the bot from `from` toward `to` for `ticks` ticks, keys as the pathfinder holds them; the feet each tick. */
function walk(w: WorldLike, from: Vec3, to: Vec3, ticks: number, stepUp: boolean): Vec3[] {
  const physics = Physics(registry, w);
  if (stepUp) installStepUp(physics);
  const bot = {
    version: VERSION,
    entity: { position: from.clone(), velocity: new Vec3(0, 0, 0), onGround: true, isInWater: false, isInLava: false, isInWeb: false, isCollidedHorizontally: false, isCollidedVertically: true, elytraFlying: false, yaw: 0, pitch: 0, effects: {} },
    jumpTicks: 0,
    jumpQueued: false,
    fireworkRocketDuration: 0,
    inventory: { slots: [] },
  };
  const s = new PlayerState(bot, { forward: true, back: false, left: false, right: false, jump: false, sprint: false, sneak: false }) as ReturnType<PhysicsLike['simulatePlayer']> & { yaw: number };
  const out: Vec3[] = [];
  for (let t = 0; t < ticks; t++) {
    s.yaw = Math.atan2(-(to.x - s.pos.x), -(to.z - s.pos.z));
    physics.simulatePlayer(s, w);
    out.push(s.pos.clone());
  }
  return out;
}
const reached = (p: Vec3, to: Vec3) => Math.abs(p.x - to.x) <= 0.35 && Math.abs(p.z - to.z) <= 0.35 && Math.abs(p.y - to.y) < 1;

// Recording 87's spot, from its world: soul sand under the bot, netherrack an eighth higher to the
// east with a netherrack ceiling two blocks over it.
const fix = JSON.parse(fs.readFileSync(new URL('../integration/fixtures/soul87.json', import.meta.url), 'utf8')) as {
  origin: [number, number, number];
  palette: Record<string, string>;
  layers: string[][];
};
const rec87 = world((x, y, z) => {
  const [ox, oy, oz] = fix.origin;
  const row = fix.layers[y - oy]?.[z - oz];
  const c = row?.[x - ox];
  return c === undefined ? 'netherrack' : fix.palette[c]!;
});
const FROM87 = new Vec3(-489.5, 78.875, 84.4);
const TO87 = new Vec3(-488.5, 79, 84.5); // the next point of its path

test('recording 87: the physics alone never gets the bot off the soul sand onto the step under the ceiling', () => {
  const track = walk(rec87, FROM87, TO87, 100, false);
  assert.ok(track.every((p) => p.x <= -489.3 + 1e-6 && p.y < 79 - 1e-6), `got to ${track.at(-1)}`);
});

test('recording 87: with the step up it walks onto the step and gets to the next point', () => {
  const track = walk(rec87, FROM87, TO87, 100, true);
  const at = track.findIndex((p) => reached(p, TO87));
  assert.ok(at >= 0 && at < 60, `got to ${track.at(-1)}`);
  assert.ok(Math.abs(track[at]!.y - 79) < 1e-6, `feet at ${track[at]!.y}`);
  assert.deepEqual(stepHeights(rec87, FROM87), [0.125]);
});

// A made-up floor at y 63 (soul sand under the start), a step to the east at x 1.
function stepCase(stepBlock: string, ceilingY: number | null, floor = 'soul_sand') {
  return world((x, y, z) => {
    if (y === 63) return x <= 0 ? floor : 'stone';
    if (x === 1 && z === 0 && y === 64 && stepBlock !== 'air') return stepBlock;
    if (ceilingY !== null && y === ceilingY) return 'stone';
    if (y < 63) return 'stone';
    return 'air';
  });
}

test('the step up takes no wall a block high, nor a lip under a ceiling too low to stand under', () => {
  for (const w of [stepCase('stone', null, 'stone'), stepCase('stone', 66, 'stone')]) {
    const track = walk(w, new Vec3(0.5, 64, 0.5), new Vec3(1.5, 65, 0.5), 60, true);
    assert.ok(track.every((p) => p.x <= 0.7 + 1e-6 && p.y < 64 + 1e-6), `got to ${track.at(-1)}`);
  }
  // Soul sand to stone an eighth higher, a top slab 1.5 over the step: no room to stand there.
  const low = world((x, y) => (y === 63 ? (x <= 0 ? 'soul_sand' : 'stone') : y < 63 ? 'stone' : x >= 1 && y === 65 ? 'stone_slab[type=top]' : 'air'));
  const track = walk(low, new Vec3(0.5, 63.875, 0.5), new Vec3(1.5, 64, 0.5), 60, true);
  assert.ok(track.every((p) => p.x <= 0.7 + 1e-6), `got to ${track.at(-1)}`);
});

test('the step up changes nothing where the physics steps up by itself (a slab, open sky)', () => {
  const w = stepCase('stone_slab[type=bottom]', null, 'stone');
  const a = walk(w, new Vec3(0.5, 64, 0.5), new Vec3(2.5, 64.5, 0.5), 40, false);
  const b = walk(w, new Vec3(0.5, 64, 0.5), new Vec3(2.5, 64.5, 0.5), 40, true);
  assert.deepEqual(b.map((p) => p.toArray()), a.map((p) => p.toArray()));
  assert.ok(reached(a.at(-1)!, new Vec3(2.5, 64.5, 0.5)) || a.at(-1)!.x > 1.2, `got to ${a.at(-1)}`);
});

test('soul sand to the next block an eighth higher under a ceiling two over it: made-up case', () => {
  const w = world((x, y) => {
    if (y < 63) return 'stone';
    if (y === 63) return x <= 0 ? 'soul_sand' : 'netherrack';
    if (x >= 1 && y === 66) return 'netherrack';
    return 'air';
  });
  const from = new Vec3(0.5, 63.875, 0.5);
  const to = new Vec3(1.5, 64, 0.5);
  assert.ok(!walk(w, from, to, 60, false).some((p) => reached(p, to) && p.y >= 64 - 1e-6), 'the physics alone gets there');
  assert.ok(walk(w, from, to, 60, true).some((p) => reached(p, to) && Math.abs(p.y - 64) < 1e-6), 'the step up does not get there');
});
