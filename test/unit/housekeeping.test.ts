import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Bot } from 'mineflayer';
import { armourUpgrades, junk, lavaToToss, tossLanding, tossPitch } from '../../src/bot/housekeeping.js';
import { Vec3 } from 'vec3';
import { saplingFor } from '../../src/skills/base.js';

/** A bot with these inventory stacks, wearing `worn` (armour slot number → item name). */
function botWith(stacks: Array<[string, number]>, worn: Record<number, string> = {}): Bot {
  const items = stacks.map(([name, count], i) => ({ name, count, type: 1000 + i }));
  const slots: Array<{ name: string } | null> = new Array(46).fill(null);
  for (const [slot, name] of Object.entries(worn)) slots[Number(slot)] = { name };
  return { inventory: { items: () => items, slots } } as unknown as Bot;
}

test('armour: a better piece in the bag is an upgrade, a worse one is not', () => {
  const bot = botWith(
    [
      ['iron_helmet', 1],
      ['iron_chestplate', 1],
      ['leather_boots', 1],
    ],
    { 5: 'leather_helmet', 6: 'diamond_chestplate' },
  );
  const ups = armourUpgrades(bot).map((u) => `${u.item.name}->${u.dest}`);
  assert.deepEqual(ups.sort(), ['iron_helmet->head', 'leather_boots->feet']);
});

test('junk: keeps useful amounts and drops the rest, never valuables', () => {
  const bot = botWith([
    ['dirt', 40],
    ['andesite', 5],
    ['poisonous_potato', 3],
    ['oak_sapling', 10],
    ['diamond', 20],
    ['cobblestone', 64],
  ]);
  const out = Object.fromEntries(junk(bot).map((j) => [j.name, j.count]));
  assert.deepEqual(out, { dirt: 8, andesite: 5, poisonous_potato: 3, oak_sapling: 6 });
});

test('saplings: each log names the sapling that grows it', () => {
  assert.equal(saplingFor('oak_log'), 'oak_sapling');
  assert.equal(saplingFor('dark_oak_log'), 'dark_oak_sapling');
  assert.equal(saplingFor('mangrove_log'), 'mangrove_propagule');
  assert.equal(saplingFor('stripped_oak_log'), undefined);
  assert.equal(saplingFor('crimson_stem'), undefined);
});

test('junk tossed into lava: aimed to land on it, near or far, level or below; not past a toss', () => {
  // Thrown level from the eyes it lands a little under 3 blocks off.
  assert.ok(tossLanding(0, 1.6) > 2.5 && tossLanding(0, 1.6) < 3.2);
  for (const drop of [1.6, 2.6, 4.6]) {
    for (const dist of [1.5, 2.5, 3.4]) {
      const t = tossPitch(dist, drop);
      assert.ok(t.miss < 0.2, `dist ${dist} drop ${drop}: misses by ${t.miss.toFixed(2)}`);
      assert.ok(Math.abs(tossLanding(t.pitch, drop) - dist) < 0.2);
    }
  }
  // Further off needs a higher throw, and 6 blocks is past any toss from level ground.
  assert.ok(tossPitch(3.4, 1.6).pitch > tossPitch(2, 1.6).pitch);
  assert.ok(tossPitch(6, 1.6).miss > 1);
});

test('lava to toss into: 1.5 to 4 blocks off, not above the feet, in sight', () => {
  const lava = new Map<string, boolean>([
    ['1,63,0', true], // under the bot's toes: too close
    ['3,63,0', true], // fine, but out of sight
    ['0,63,3', true], // fine
    ['3,65,0', true], // above the feet
  ]);
  const bot = {
    registry: { blocksByName: { lava: { id: 9 } } },
    entity: { position: new Vec3(0.5, 64, 0.5) },
    findBlocks: () => [...lava.keys()].map((k) => new Vec3(...(k.split(',').map(Number) as [number, number, number]))),
    blockAt: (p: Vec3) => ({ position: p }),
    canSeeBlock: (b: { position: Vec3 }) => !(b.position.x === 3 && b.position.y === 63),
  } as unknown as Bot;
  assert.deepEqual(lavaToToss(bot), new Vec3(0, 63, 3));
  lava.delete('0,63,3');
  assert.equal(lavaToToss(bot), undefined);
});
