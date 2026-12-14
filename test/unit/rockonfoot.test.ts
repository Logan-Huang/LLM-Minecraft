import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { rockOnFoot } from '../../src/skills/nether.js';

/** A bot at `at` in a world of air but for the given blocks. */
function worldBot(at: Vec3, blocks: Map<string, string>) {
  const key = (p: Vec3) => `${p.x},${p.y},${p.z}`;
  const blockAt = (q: Vec3) => {
    const p = q.floored();
    const name = blocks.get(key(p)) ?? 'air';
    return { name, boundingBox: name === 'air' ? 'empty' : 'block', position: p };
  };
  return { blockAt, entity: { position: at } } as unknown as Bot;
}

function put(blocks: Map<string, string>, name: string, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) {
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) blocks.set(`${x},${y},${z}`, name);
}

/**
 * Recording 41's spot: a one-wide bridge at y 49 from x -1 to 111 over open air, rock at its east
 * end, the bot on a block at y 51 over its west end (two more beside it), and an island of rock 14
 * blocks off across the air.
 */
function stranded(withShore = true) {
  const blocks = new Map<string, string>();
  put(blocks, 'netherrack', -1, 111, 49, 49, 0, 0);
  put(blocks, 'netherrack', 0, 0, 51, 51, 0, 0);
  put(blocks, 'netherrack', -1, -1, 50, 51, 0, 0);
  if (withShore) put(blocks, 'netherrack', 109, 116, 49, 54, 1, 5);
  put(blocks, 'netherrack', -20, -12, 52, 60, -12, -6);
  return worldBot(new Vec3(0.5, 52, 0.5), blocks);
}

test('rockOnFoot: off the perch onto the bridge and back along it to the rock at the far end', () => {
  const way = rockOnFoot(stranded());
  assert.ok(way, 'found a way');
  assert.ok(way[0]!.equals(new Vec3(0, 52, 0)), 'starts at the bot');
  assert.ok(way[1]!.equals(new Vec3(1, 50, 0)), `drops onto the bridge first, got ${way[1]}`);
  const end = way.at(-1)!;
  assert.equal(end.y, 50);
  assert.ok(end.x >= 105 && end.x <= 111 && end.z === 0, `ends on the bridge by the rock, got ${end}`);
  for (let i = 1; i < way.length; i++) assert.equal(Math.abs(way[i]!.x - way[i - 1]!.x) + Math.abs(way[i]!.z - way[i - 1]!.z), 1, 'one cell at a time');
});

test('rockOnFoot: the rock across the air and the few blocks of the perch do not count', () => {
  assert.equal(rockOnFoot(stranded(false)), undefined);
});

test('rockOnFoot: no drop of more than 3, and a step up needs head room', () => {
  const blocks = new Map<string, string>();
  put(blocks, 'netherrack', 0, 0, 63, 63, 0, 0); // the bot's block
  put(blocks, 'netherrack', 1, 10, 59, 59, 0, 0); // feet 4 down: too far
  put(blocks, 'netherrack', 8, 12, 59, 62, 2, 4);
  assert.equal(rockOnFoot(worldBot(new Vec3(0.5, 64, 0.5), blocks)), undefined);
  put(blocks, 'netherrack', 1, 1, 60, 60, 0, 0); // a step with the feet 3 down
  const way = rockOnFoot(worldBot(new Vec3(0.5, 64, 0.5), blocks));
  assert.ok(way && way[1]!.equals(new Vec3(1, 61, 0)), `down 3 onto the step, got ${way?.[1]}`);
  // A step up onto rock beyond it, and the same with a ceiling over the bot: its head would hit it.
  const step = new Map<string, string>();
  put(step, 'netherrack', -1, 1, 63, 63, 0, 0);
  put(step, 'netherrack', 1, 1, 64, 64, 0, 0);
  put(step, 'netherrack', 2, 3, 64, 64, 0, 0);
  put(step, 'netherrack', 4, 7, 65, 67, -2, 2);
  const up = rockOnFoot(worldBot(new Vec3(0.5, 64, 0.5), step));
  assert.ok(up && up[1]!.equals(new Vec3(1, 65, 0)), `up the step, got ${up?.[1]}`);
  put(step, 'netherrack', 0, 0, 66, 66, 0, 0);
  assert.equal(rockOnFoot(worldBot(new Vec3(0.5, 64, 0.5), step)), undefined, 'no head room for the step');
});

test('one list of bridging blocks: basalt counts and is laid (recording 50 stuck on its bridge with 8 basalt)', async () => {
  const { FILLER_BLOCKS } = await import('../../src/skills/progression.js');
  for (const n of ['netherrack', 'cobblestone', 'cobbled_deepslate', 'basalt', 'blackstone', 'dirt', 'nether_wart_block']) assert.ok(FILLER_BLOCKS.test(n), n);
  for (const n of ['obsidian', 'crafting_table', 'gravel', 'sand', 'oak_planks']) assert.equal(FILLER_BLOCKS.test(n), false, n);
});
