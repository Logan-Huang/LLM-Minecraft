import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import { demoScript } from '../../src/llm/scripted.js';

const prompt = (inventory: string) =>
  [
    '[milestone:end_portal]',
    '# Observation',
    'Position: x=1825.5 y=-13 z=368.5 (overworld, standing on stone_bricks)',
    'Health: 20/20  Food: 20/20  Saturation: 5',
    'Time: day (6000/24000)',
    'Equipped: hand=empty, offhand=empty, armor=none',
    `Inventory (20 empty slots): ${inventory}`,
  ].join('\n');

test('scripted end_portal: the empty-frame count works on findBlocks results (plain {x, y, z}), as blockAt needs a Vec3', async () => {
  const code = JSON.parse(demoScript({ system: '', prompt: prompt('iron_sword x1'), purpose: 'plan' }, 0)).code as string;
  // findBlocks gives plain objects; blockAt floors its argument, as mineflayer's does.
  const frames = [0, 1, 2].map((i) => ({ x: 1820 + i, y: -13, z: 370, distance: 3 }));
  const filled = new Set(['1820,-13,370']);
  const bot = {
    blockAt: (p: Vec3) => {
      const f = p.floored();
      return { getProperties: () => ({ eye: filled.has(`${f.x},${f.y},${f.z}`) }) };
    },
  };
  const calls: string[] = [];
  const counts: Record<string, number> = { ender_pearl: 2, blaze_powder: 0, blaze_rod: 1 };
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (...a: string[]) => (...v: unknown[]) => Promise<unknown>;
  const run = new AsyncFunction('bot', 'Vec3', 'findBlocks', 'countItem', 'craftItem', 'fillEndPortal', 'huntEndermen', code);
  const out = await run(
    bot,
    Vec3,
    () => frames,
    (name: string) => counts[name] ?? 0,
    async (name: string, n: number) => void calls.push(`craft ${name} ${n}`),
    async () => (calls.push('fill'), 'filled'),
    async (n: number) => (calls.push(`hunt ${n}`), 'hunted'),
  );
  // Two empty frames, two pearls, one rod (two powder): powder, then two eyes, then fill.
  assert.deepEqual(calls, ['craft blaze_powder 1', 'craft ender_eye 2', 'fill']);
  assert.equal(out, 'filled');
});
