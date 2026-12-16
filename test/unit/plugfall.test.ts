import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Bot } from 'mineflayer';
import type { Block } from 'prismarine-block';
import { Vec3 } from 'vec3';
import { fallingLava, plugLava } from '../../src/skills/progression.js';
import type { SkillContext } from '../../src/skills/types.js';

function lava(level: number): Block {
  return { name: 'lava', metadata: level, boundingBox: 'empty', getProperties: () => ({ level }) } as unknown as Block;
}

test('fallingLava: level 8 and up is a fall; a source, flowing lava and other blocks are not', () => {
  assert.equal(fallingLava(lava(8)), true);
  assert.equal(fallingLava(lava(15)), true);
  assert.equal(fallingLava(lava(0)), false);
  assert.equal(fallingLava(lava(7)), false);
  assert.equal(fallingLava(null), false);
  assert.equal(fallingLava({ name: 'netherrack', metadata: 9 } as unknown as Block), false);
});

test('plugLava puts nothing into a lavafall on the line (the blaze bench death on an open floor)', async () => {
  // The bot at x 5 on a floor at y 99; the fall's column at x 6 from y 99 (the hole in the floor) up.
  const blockAt = (q: Vec3) => {
    const p = q.floored();
    if (p.x === 6 && p.z === 0 && p.y >= 99) return { ...lava(8), position: p };
    if (p.y === 99) return { name: 'netherrack', boundingBox: 'block', position: p };
    return { name: 'air', boundingBox: 'empty', position: p };
  };
  let asked = 0;
  const bot = {
    blockAt,
    entity: { position: new Vec3(5.5, 100, 0.5) },
    inventory: {
      items: () => {
        asked++;
        return [{ name: 'netherrack', count: 32 }];
      },
    },
  } as unknown as Bot;
  const ctx = { bot, signal: new AbortController().signal, deadline: Date.now() + 10_000, log: () => {} } as unknown as SkillContext;
  const front = new Vec3(6, 100, 0);
  const placed = await plugLava(ctx, [front.offset(0, 1, 0), front, new Vec3(5, 100, 0), new Vec3(5, 101, 0)], [new Vec3(5, 100, 0), new Vec3(5, 101, 0)]);
  assert.equal(placed, false);
  assert.equal(asked, 0, 'no block taken out to put in the fall');
});
