import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { searchOn } from '../../src/skills/endgame.js';

const fakeCtx = (ac: AbortController, logs: string[]) => {
  const bot = { entity: { position: new Vec3(0.5, 64, 0.5) }, game: { dimension: 'the_nether' }, inventory: { items: () => [], slots: new Array(46).fill(null) }, entities: {} } as unknown as Bot;
  return { bot, signal: ac.signal, deadline: Date.now() + 60_000, log: (m: string) => logs.push(m), mcData: {} as never } as never;
};

test('searchOn: a leg stopped with the whole action ends the search, with no turn round (pearls bench)', async () => {
  // The pearls bench's bot, its travel leg stopped by a perch-walls reflex, logged "no way on" for
  // all four ways in the same second: each leg after the first threw at once and was swallowed.
  const ac = new AbortController();
  const logs: string[] = [];
  let legs = 0;
  const leg = async () => {
    legs++;
    ac.abort(new Error('Interrupted by reflex: on a one-wide perch'));
    throw new Error('Action stopped');
  };
  await assert.rejects(searchOn(fakeCtx(ac, logs), 40, () => false, leg), /Interrupted by reflex/);
  assert.equal(legs, 1, 'one leg, then out');
  assert.deepEqual(logs.filter((l) => /no way on/.test(l)), [], 'no turning while stopped');
});

test('searchOn: legs that get nowhere still turn to the next way, up to all four', async () => {
  const ac = new AbortController();
  const logs: string[] = [];
  const ways: string[] = [];
  const leg = async (_c: unknown, dx: number, dz: number) => {
    ways.push(`${dx},${dz}`);
    return 0;
  };
  const moved = await searchOn(fakeCtx(ac, logs), 40, () => false, leg);
  assert.equal(moved, 0);
  assert.equal(new Set(ways).size, 4, 'all four ways tried');
  assert.equal(logs.filter((l) => /no way on/.test(l)).length, 4);
  // A leg that fails on its own (not a stop of the action) is a way with no way on, as before.
  const logs2: string[] = [];
  let n = 0;
  const failing = async () => {
    if (n++ === 0) throw new Error('stopped: lava ahead');
    return 10;
  };
  assert.equal(await searchOn(fakeCtx(new AbortController(), logs2), 40, () => false, failing), 10);
  assert.equal(logs2.filter((l) => /no way on/.test(l)).length, 1);
});

test('searchOn: a blocked way turns right, then left, then back; the way back comes last (side run 15)', async () => {
  // Side run 15's pearl hunt, between lava seas in a crimson forest, turned right twice in a row (north,
  // east, south) and so went back over the ground it had just crossed, to and fro for 18 calls.
  const ac = new AbortController();
  const logs: string[] = [];
  const ways: string[] = [];
  const leg = async (_c: unknown, dx: number, dz: number) => {
    ways.push(`${dx},${dz}`);
    return 0;
  };
  await searchOn(fakeCtx(ac, logs), 40, () => false, leg);
  const first = ways[0]!.split(',').map(Number) as [number, number];
  const back = `${-first[0]},${-first[1]}`;
  assert.equal(ways.length, 4);
  assert.equal(ways[3], back, `the way back last (${ways.join(' ')})`);
  assert.notEqual(ways[1], back);
  assert.notEqual(ways[2], back);
  // Right is the next heading round (east to south): first right, then left.
  const right = `${-first[1]},${first[0]}`;
  assert.equal(ways[1], right, `right first (${ways.join(' ')})`);
});

test('searchOn: a leg that dug blocks at the shore for a lava sea is no reason to turn', async () => {
  const ac = new AbortController();
  const logs: string[] = [];
  let legs = 0;
  const leg = async (_c: unknown, _dx: number, _dz: number, _b: number, seen: { restocked?: boolean }) => {
    legs++;
    seen.restocked = true;
    return 1;
  };
  assert.equal(await searchOn(fakeCtx(ac, logs), 40, () => false, leg), 1);
  assert.equal(legs, 1, 'one leg: the next call crosses');
  assert.deepEqual(logs.filter((l) => /no way on/.test(l)), []);
});
