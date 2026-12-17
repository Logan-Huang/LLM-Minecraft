import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { blockInSight, facesBot, sightOf } from '../../src/bot/sightings.js';
import { scanBlocks } from '../../src/bot/observe.js';
import type { IndexedData } from 'minecraft-data';

const IRON = 15;
const IDS: Record<string, number> = { air: 0, stone: 1, iron_ore: IRON };

/**
 * Stone everywhere but the open cells and the ore. The bot stands in its own tunnel at (0.5, 64, 0.5);
 * findBlocks finds ore through the stone, as mineflayer's does, unless useExtraInfo turns it down.
 * The world's raycast is a ray marched in short steps (full blocks only), as in the fortress tests.
 */
function mine(open: (p: Vec3) => boolean, ores: Vec3[]) {
  const oreKeys = new Set(ores.map((b) => b.toString()));
  const nameAt = (p: Vec3) => (oreKeys.has(p.toString()) ? 'iron_ore' : open(p) ? 'air' : 'stone');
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
      matching.includes(IRON)
        ? ores.filter((b) => b.distanceTo(me) <= maxDistance && (typeof useExtraInfo !== 'function' || useExtraInfo(block(b))))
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

/** A 1x2 tunnel along x from -2 to 12 at z 0. */
const tunnel = (p: Vec3) => p.z === 0 && p.x >= -2 && p.x <= 12 && (p.y === 64 || p.y === 65);

test('ore in the tunnel wall or roof is in sight; ore inside the rock is not', () => {
  const wallOre = new Vec3(6, 64, 1);
  const roofOre = new Vec3(8, 66, 0);
  const buried = new Vec3(5, 64, 3);
  const bot = mine(tunnel, [wallOre, roofOre, buried]);
  assert.ok(facesBot(bot, wallOre) && facesBot(bot, roofOre), 'open faces');
  assert.equal(facesBot(bot, buried), false, 'no open face');
  assert.ok(sightOf(bot, wallOre, [IRON])?.equals(wallOre), 'wall');
  assert.ok(sightOf(bot, roofOre, [IRON])?.equals(roofOre), 'roof');
  assert.equal(sightOf(bot, buried, [IRON]), undefined, 'buried');
  // The nearest in sight, not the nearest through the rock (5, 64, 3 is 3.9 blocks off; 6, 64, 1 is 5.6).
  assert.ok(blockInSight(bot, [IRON], 48)?.equals(wallOre));
});

test('ore in a cave behind the rock is not in sight until the tunnel breaks in', () => {
  // A cave at x 20-26, its ore in the far wall at x 27, facing the bot down the line of the tunnel.
  const cave = (p: Vec3) => p.x >= 20 && p.x <= 26 && p.y >= 62 && p.y <= 68 && Math.abs(p.z) <= 3;
  const ore = new Vec3(27, 65, 0);
  const shut = mine((p) => tunnel(p) || cave(p), [ore]);
  assert.ok(facesBot(shut, ore), 'its face is open toward the bot');
  assert.equal(sightOf(shut, ore, [IRON]), undefined, '7 blocks of rock between');
  assert.equal(blockInSight(shut, [IRON], 48), undefined);
  const through = mine((p) => tunnel(p) || cave(p) || (p.z === 0 && p.x >= 12 && p.x < 20 && (p.y === 64 || p.y === 65)), [ore]);
  assert.ok(sightOf(through, ore, [IRON])?.equals(ore), 'seen down the tunnel');
});

test('ore on the far side of the block in front: the edge of the vein is what is seen', () => {
  // Two ores in a row in the tunnel's end wall: the near one hides the far one, and is seen instead.
  const near = new Vec3(13, 65, 0);
  const far = new Vec3(14, 65, 0);
  const bot = mine(tunnel, [near, far]);
  assert.equal(facesBot(bot, far), false, 'the far one has no open face');
  assert.ok(sightOf(bot, near, [IRON])?.equals(near));
});

test('the snapshot lists only ore in plain sight: none from inside the rock (side run 16)', () => {
  const wallOre = new Vec3(6, 64, 1);
  const buried = new Vec3(3, 63, 4);
  const bot = mine(tunnel, [wallOre, buried]) as unknown as Record<string, unknown> & { blockAt: (p: Vec3) => { type: number } };
  (bot.world as Record<string, unknown>).getBlockStateId = (p: Vec3) => bot.blockAt(p).type;
  bot.game = { minY: -64, height: 384 };
  const mcData = { blocksByStateId: { 0: { name: 'air' }, 1: { name: 'stone' }, [IRON]: { name: 'iron_ore' } } } as unknown as IndexedData;
  const scan = scanBlocks(bot as unknown as Bot, mcData, 8);
  assert.equal(scan.counts.get('iron_ore'), 1, 'the one in the wall only');
  assert.ok(scan.nearest.get('iron_ore')?.pos.equals(wallOre), 'nearest is the one in sight, not the buried one 4 blocks off');
  assert.ok((scan.counts.get('stone') ?? 0) > 1000, 'rock is still counted');
});
