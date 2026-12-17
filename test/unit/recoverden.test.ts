import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { markAvoid, markDanger } from '../../src/bot/danger.js';
import { deathSpot, setDeathSpot } from '../../src/bot/deathSpot.js';
import { heldInCover, recoverItems } from '../../src/skills/survival.js';

function overworldBot(items: string[] = []) {
  return {
    game: { dimension: 'minecraft:overworld' },
    entity: { position: new Vec3(0, 64, 0) },
    inventory: { items: () => items.map((name) => ({ name, count: 1 })), slots: Array(46).fill(null) },
    // The portal trip must not start: a call here means the bot was about to walk through.
    findBlock: () => {
      throw new Error('looked for the portal');
    },
  } as never;
}

const ctx = (bot: unknown) => ({ bot, mcData: { blocksByName: { nether_portal: { id: 1 } } }, deadline: Date.now() + 60_000 }) as never;

test('recoverItems: items among piglin brutes are left from this side of the portal (recording 50)', async () => {
  const bot = overworldBot();
  const pos = new Vec3(-412400, 38, -275008);
  setDeathSpot(bot, { at: Date.now(), pos, dimension: 'the_nether', items: { iron_chestplate: 1 } });
  markAvoid(bot, pos.offset(-10, 0, 5), 'piglin brutes (a bastion: they never leave it)', 32, 'the_nether');
  await assert.rejects(recoverItems(ctx(bot)), /piglin brutes[^]*stay there/);
  assert.equal(deathSpot(bot), undefined);
});

test('recoverItems: a dangerous place and no gear: left before the portal; geared: through it', async () => {
  const pos = new Vec3(500, 40, 500);
  const bare = overworldBot();
  setDeathSpot(bare, { at: Date.now(), pos, dimension: 'the_nether', items: {} });
  markDanger(bare, pos, 'blazes killed you there', 'the_nether');
  await assert.rejects(recoverItems(ctx(bare)), /without a sword and armour/);
  // With a sword and two pieces of armour it goes for them (here: looks for the portal).
  const ready = overworldBot(['iron_sword', 'iron_chestplate', 'iron_helmet']);
  setDeathSpot(ready, { at: Date.now(), pos, dimension: 'the_nether', items: { diamond_pickaxe: 1 } });
  markDanger(ready, pos, 'blazes killed you there', 'the_nether');
  await assert.rejects(recoverItems(ctx(ready)), /looked for the portal/);
});

test('recoverItems: only common blocks the other side of the portal: let them go (recording 50, second death)', async () => {
  const bot = overworldBot();
  // What recording 50's bot had on it when a piglin shot it.
  const items = { warped_wart_block: 5, magma_block: 4, oak_planks: 1, oak_log: 2, quartz: 3, leaf_litter: 3, gravel: 1, crafting_table: 1, netherrack: 191, cobblestone: 30, tuff: 5, cobbled_deepslate: 48 };
  setDeathSpot(bot, { at: Date.now(), pos: new Vec3(-412693, 46, -274932), dimension: 'the_nether', items });
  await assert.rejects(recoverItems(ctx(bot)), /Nothing worth a trip/);
  assert.equal(deathSpot(bot), undefined);
  // A stone pickaxe among them: through the portal for it.
  const worth = overworldBot();
  setDeathSpot(worth, { at: Date.now(), pos: new Vec3(-412693, 46, -274932), dimension: 'the_nether', items: { ...items, stone_pickaxe: 1 } });
  await assert.rejects(recoverItems(ctx(worth)), /looked for the portal/);
});

test('recoverItems: a dangerous place far off in this world, no gear: kept for later; near, left (recording 85)', async () => {
  // 666 blocks off, out of the items' tick range: they keep.
  const far = overworldBot();
  setDeathSpot(far, { at: Date.now(), pos: new Vec3(-463, -36, 916), dimension: 'overworld', items: { iron_sword: 1 }, danger: 'zombies from a spawner' });
  await assert.rejects(recoverItems(ctx(far)), /zombies from a spawner\), 1031 blocks off, where they do not age[^]*Back for them once you have those/);
  assert.equal(deathSpot(far)?.danger, 'zombies from a spawner');
  // 100 blocks off they age all the same: left, as before.
  const near = overworldBot();
  setDeathSpot(near, { at: Date.now(), pos: new Vec3(60, 40, 80), dimension: 'overworld', items: { iron_sword: 1 }, danger: 'zombies from a spawner' });
  await assert.rejects(recoverItems(ctx(near)), /without a sword and armour\. Left them/);
  assert.equal(deathSpot(near), undefined);
});

test('recoverItems: a dangerous place on the far side of the portal, no gear: kept for later, not given up (recording 80)', async () => {
  const pos = new Vec3(83, 53, -411);
  const bare = overworldBot();
  // The danger zone itself is long forgotten (15 minutes); the spot carries it.
  setDeathSpot(bare, { at: Date.now(), pos, dimension: 'the_nether', items: { diamond_pickaxe: 1 }, danger: 'swarmed by 2 wither skeletons and a blaze' });
  await assert.rejects(recoverItems(ctx(bare)), /wither skeletons[^]*do not age[^]*without a sword and armour[^]*Back for them/);
  assert.equal(deathSpot(bare)?.danger, 'swarmed by 2 wither skeletons and a blaze');
  // A sword and two pieces of armour: through the portal for them.
  const ready = overworldBot(['iron_sword', 'iron_chestplate', 'golden_helmet']);
  setDeathSpot(ready, { at: Date.now(), pos, dimension: 'the_nether', items: { diamond_pickaxe: 1 }, danger: 'swarmed by 2 wither skeletons and a blaze' });
  await assert.rejects(recoverItems(ctx(ready)), /looked for the portal/);
});

test('heldInCover: no walk out of the reflexes\' walls for the items with blazes about', () => {
  // Side run 13: walled in, the window just shut at 14 health, alight, a blaze 20 blocks off.
  assert.match(heldInCover('box', 3, 4, 2, 14.4, true) ?? '', /2 blazes within 24 blocks \(health 14\/20, alight\)/);
  // A crowd the size walls are kept up against, at full health.
  assert.match(heldInCover('hole', 5, 4, 3, 20, false) ?? '', /5 blazes, wither skeletons/);
  // Healed, not alight, a blaze or two off and no crowd: out for them.
  assert.equal(heldInCover('box', 2, 4, 1, 20, false), undefined);
  // Not in the reflexes' walls or hole: the walk itself sees to danger on the way.
  assert.equal(heldInCover(undefined, 6, 4, 3, 10, true), undefined);
  assert.equal(heldInCover('pillar', 6, 4, 3, 10, true), undefined);
});
