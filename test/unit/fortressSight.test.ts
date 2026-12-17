import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { blockInSight } from '../../src/bot/sightings.js';

const BRICKS = 7;
const IDS: Record<string, number> = { air: 0, netherrack: 1, nether_bricks: BRICKS, lava: 3 };

/**
 * Netherrack everywhere but the open cells (`open` says which) and the bricks. The bot stands at
 * (0.5, 64, 0.5). findBlocks returns the bricks within range that pass useExtraInfo; the world's
 * raycast is a ray marched in short steps (full blocks only), as in the sightings tests.
 */
function nether(open: (p: Vec3) => boolean, bricks: Vec3[]) {
  const brickKeys = new Set(bricks.map((b) => b.toString()));
  const nameAt = (p: Vec3) => (brickKeys.has(p.toString()) ? 'nether_bricks' : open(p) ? 'air' : 'netherrack');
  const block = (p: Vec3) => {
    const f = p.floored();
    const name = nameAt(f);
    return { name, type: IDS[name], position: f, shapes: name === 'air' ? [] : [[0, 0, 0, 1, 1, 1]] };
  };
  const me = new Vec3(0.5, 64, 0.5);
  const bot = {
    entity: { position: me },
    blockAt: block,
    findBlocks: ({ matching, maxDistance, useExtraInfo }: { matching: number[]; maxDistance: number; useExtraInfo?: (b: { position: Vec3 }) => boolean }) =>
      matching.includes(BRICKS)
        ? bricks.filter((b) => b.distanceTo(me) <= maxDistance && (typeof useExtraInfo !== 'function' || useExtraInfo(block(b))))
        : [],
    world: {
      raycast(from: Vec3, dir: Vec3, range: number, matcher: (b: unknown, it: unknown) => unknown) {
        let last = '';
        for (let t = 0; t <= range; t += 0.05) {
          const b = block(from.plus(dir.scaled(t)));
          const k = b.position.toString();
          if (k === last || b.name === 'air') continue;
          last = k;
          if (matcher(b, { intersect: () => true })) return b;
        }
        return null;
      },
    },
  };
  return bot as unknown as Bot;
}

/** A wall of bricks one block thick at x = `x`, 9 wide and 6 high. */
function wall(x: number): Vec3[] {
  const out: Vec3[] = [];
  for (let z = -4; z <= 4; z++) for (let y = 62; y <= 67; y++) out.push(new Vec3(x, y, z));
  return out;
}

test('a fortress wall across an open cavern is in sight', () => {
  const cavern = (p: Vec3) => p.x >= -10 && p.x < 60 && p.y >= 60 && p.y <= 75 && p.z >= -12 && p.z <= 12;
  const bot = nether(cavern, wall(50));
  const seen = blockInSight(bot, [BRICKS], 96);
  assert.ok(seen, 'seen');
  assert.equal(seen!.x, 50);
});

test('a fortress inside the netherrack is not in sight (recording 86: one "in sight" 103 blocks off)', () => {
  // The bot's cave ends at x 30; the fortress's own corridor lies past its far wall.
  const cave = (p: Vec3) => (p.x >= -10 && p.x < 30 && p.y >= 60 && p.y <= 75 && Math.abs(p.z) <= 12) || (p.x > 50 && p.x < 56 && p.y >= 62 && p.y <= 67 && Math.abs(p.z) <= 4);
  assert.equal(blockInSight(nether(cave, wall(50)), [BRICKS], 96), undefined, 'its open side faces away');
  // Open toward the bot, but 15 blocks of rock between.
  const pocket = (p: Vec3) => (p.x >= -10 && p.x < 30 && p.y >= 60 && p.y <= 75 && Math.abs(p.z) <= 12) || (p.x >= 45 && p.x < 50 && p.y >= 62 && p.y <= 67 && Math.abs(p.z) <= 4);
  assert.equal(blockInSight(nether(pocket, wall(50)), [BRICKS], 96), undefined, 'rock between');
  // Once the bot's tunnel breaks into that pocket, the wall is in sight.
  const tunnel = (p: Vec3) => pocket(p) || (p.x >= 29 && p.x < 46 && (p.y === 64 || p.y === 65) && p.z === 0);
  const seen = blockInSight(nether(tunnel, wall(50)), [BRICKS], 96);
  assert.ok(seen, 'seen down the tunnel');
  assert.equal(seen!.x, 50);
});

test('a fortress past the Nether fog is not in sight', () => {
  const cavern = (p: Vec3) => p.x >= -10 && p.x < 130 && p.y >= 60 && p.y <= 75 && p.z >= -12 && p.z <= 12;
  assert.equal(blockInSight(nether(cavern, wall(110)), [BRICKS], 96), undefined);
  assert.ok(blockInSight(nether(cavern, wall(90)), [BRICKS], 96));
});
