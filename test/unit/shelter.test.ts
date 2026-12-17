import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import type { IndexedData } from 'minecraft-data';
import { boxPlan, coverItem, coverOrder, pillarPlan, shelterPlan, sideOverDrop } from '../../src/reflex/behaviours.js';

/** A 3-wide nether-brick bridge along z at y 63 with nothing under it; `solid` adds blocks. */
function bridgeBot(carried: Array<{ name: string; count: number }>, solid: Vec3[] = []) {
  const key = (p: Vec3) => `${p.x},${p.y},${p.z}`;
  const extra = new Set(solid.map(key));
  const blockAt = (p: Vec3) => {
    const bridge = p.y === 63 && Math.abs(p.x) <= 1;
    return bridge || extra.has(key(p)) ? { name: 'nether_bricks', boundingBox: 'block', position: p } : { name: 'air', boundingBox: 'empty', position: p };
  };
  const bot = { blockAt, inventory: { items: () => carried } } as unknown as Bot;
  const mcData = {
    blocksByName: { netherrack: { boundingBox: 'block' }, cobblestone: { boundingBox: 'block' }, torch: { boundingBox: 'empty' } },
  } as unknown as IndexedData;
  return { bot, mcData };
}

test('boxPlan: four sides at feet and head height and a roof, with a block for the roof to lean on', () => {
  const feet = new Vec3(0, 64, 0);
  const { bot, mcData } = bridgeBot([{ name: 'netherrack', count: 10 }]);
  const plan = boxPlan(bot, mcData, feet);
  assert.ok(plan.ok);
  assert.equal(plan.cells.length, 9);
  assert.ok(plan.cells.some((p) => p.equals(new Vec3(0, 66, 0))), 'roof over the head');
  // Nine is one short: the roof needs a tenth block beside it to be placed against.
  const short = bridgeBot([{ name: 'netherrack', count: 9 }]);
  const r = boxPlan(short.bot, short.mcData, feet);
  assert.ok(!r.ok && /10 blocks needed, 9 carried/.test(r.why));
});

test('boxPlan: on top of a hide pillar, each side wall on a block put against the pillar (recording 81)', () => {
  // A netherrack pillar 5 high at x 0, z 0 (y 59 to 63), nothing round it.
  const blockAt = (p: Vec3) =>
    p.x === 0 && p.z === 0 && p.y >= 59 && p.y <= 63 ? { name: 'netherrack', boundingBox: 'block', position: p } : { name: 'air', boundingBox: 'empty', position: p };
  const carrying = (count: number) => ({ blockAt, inventory: { items: () => [{ name: 'netherrack', count }] } }) as unknown as Bot;
  const mcData = { blocksByName: { netherrack: { boundingBox: 'block' } } } as unknown as IndexedData;
  const feet = new Vec3(0, 64, 0);
  const plan = boxPlan(carrying(14), mcData, feet);
  assert.ok(plan.ok);
  assert.equal(plan.cells.length, 9);
  // Nine cells, a block for the roof to lean on, and four under the sides at feet height.
  const r = boxPlan(carrying(13), mcData, feet);
  assert.ok(!r.ok && /14 blocks needed, 13 carried/.test(r.why));
});

test('boxPlan: walls already there need no blocks, and torches are no cover', () => {
  const feet = new Vec3(0, 64, 0);
  const wall = [new Vec3(1, 64, 0), new Vec3(1, 65, 0), new Vec3(1, 66, 0)];
  const { bot, mcData } = bridgeBot(
    [
      { name: 'netherrack', count: 4 },
      { name: 'cobblestone', count: 3 },
      { name: 'torch', count: 16 },
    ],
    wall,
  );
  const plan = boxPlan(bot, mcData, feet);
  assert.ok(plan.ok);
  assert.equal(plan.cells.length, 7);
  const torches = bridgeBot([{ name: 'torch', count: 64 }]);
  assert.equal(boxPlan(torches.bot, torches.mcData, feet).ok, false);
});

test('boxPlan: needs solid footing', () => {
  const { bot, mcData } = bridgeBot([{ name: 'netherrack', count: 32 }]);
  const r = boxPlan(bot, mcData, new Vec3(5, 64, 0));
  assert.ok(!r.ok && /not standing on a solid block/.test(r.why));
});

test('coverOrder: the side facing the blaze first, then the roof, then the other sides', () => {
  const feet = new Vec3(0, 64, 0);
  const { bot, mcData } = bridgeBot([{ name: 'netherrack', count: 10 }]);
  const plan = boxPlan(bot, mcData, feet);
  assert.ok(plan.ok);
  // A blaze 10 blocks off to the north (-z) and a little up.
  (bot as unknown as { entities: object }).entities = { 1: { name: 'blaze', position: new Vec3(1, 68, -10) } };
  const order = coverOrder(bot, feet, plan.cells);
  assert.equal(order.length, 9);
  assert.deepEqual(order.slice(0, 2).map((p) => [p.x, p.y, p.z]), [
    [0, 64, -1],
    [0, 65, -1],
  ]);
  assert.ok(order[2]!.equals(new Vec3(0, 66, 0)), 'then the roof');
  // Each other side feet before head height.
  for (let i = 3; i < 9; i += 2) {
    assert.equal(order[i]!.y, 64);
    assert.equal(order[i + 1]!.y, 65);
    assert.ok(order[i]!.x === order[i + 1]!.x && order[i]!.z === order[i + 1]!.z);
  }
  // With nobody shooting: whole sides, the roof last.
  (bot as unknown as { entities: object }).entities = {};
  const calm = coverOrder(bot, feet, plan.cells);
  assert.ok(calm.at(-1)!.equals(new Vec3(0, 66, 0)));
});

test('coverOrder: the side facing a skeleton first, as for a blaze (walls on a hide pillar)', () => {
  const feet = new Vec3(0, 64, 0);
  const { bot, mcData } = bridgeBot([{ name: 'netherrack', count: 10 }]);
  const plan = boxPlan(bot, mcData, feet);
  assert.ok(plan.ok);
  // A skeleton 8 blocks off to the east (+x), 3 blocks down at the pillar's foot.
  (bot as unknown as { entities: object }).entities = { 1: { name: 'skeleton', position: new Vec3(8.5, 61, 0.5) } };
  const order = coverOrder(bot, feet, plan.cells);
  assert.deepEqual(order.slice(0, 2).map((p) => [p.x, p.y, p.z]), [
    [1, 64, 0],
    [1, 65, 0],
  ]);
  // One 30 blocks off is no shooter of this box's: whole sides, the roof last.
  (bot as unknown as { entities: object }).entities = { 1: { name: 'skeleton', position: new Vec3(30.5, 61, 0.5) } };
  assert.ok(coverOrder(bot, feet, plan.cells).at(-1)!.equals(new Vec3(0, 66, 0)));
});

test('pillarPlan: high enough to stand over the heads of the mobs, counting from where they stand', () => {
  const feet = new Vec3(0, 64, 0);
  // A block on the rim at x 1 for the one a block up to stand on.
  const rim = [new Vec3(1, 64, 0)];
  const { bot, mcData } = bridgeBot([{ name: 'netherrack', count: 10 }], rim);
  const zombie = { position: new Vec3(1.5, 64, 0.5), height: 1.95 };
  const wither = (y: number) => ({ position: new Vec3(1.5, y, 0.5), height: 2.4 });
  const h = (mobs: Array<{ position: Vec3; height: number }>) => {
    const r = pillarPlan(bot, mcData, feet, mobs);
    return r.ok ? r.plan.height : r.why;
  };
  assert.equal(h([]), 3);
  // The rim block beside the bot is ground a block up that a walker steps onto (recording 45's
  // zombie walked up onto the floor round a pillar built in a dip, and hit the bot on top of three):
  // three over that ground, wherever the mobs stand now; four over it for a wither skeleton, whose
  // jump reaches the top of three.
  assert.equal(h([zombie]), 4);
  assert.equal(h([wither(64)]), 5);
  // In a hole one deep with wither skeletons round the rim: the same.
  assert.equal(h([wither(64), wither(65)]), 5);
  const plan = pillarPlan(bot, mcData, feet, [wither(65)]);
  assert.ok(plan.ok && plan.plan.topY === 69);
  // Three blocks will not do over a wither skeleton a block up; two do over a zombie on its level.
  const three = bridgeBot([{ name: 'netherrack', count: 3 }], rim);
  const r = pillarPlan(three.bot, three.mcData, feet, [wither(65)]);
  assert.ok(!r.ok && /fewer than 4 blocks/.test(r.why));
  const two = bridgeBot([{ name: 'netherrack', count: 2 }]);
  const z = pillarPlan(two.bot, two.mcData, feet, [zombie]);
  assert.ok(z.ok && z.plan.height === 2);
  // One caught mid-jump on the bot's level (no block under it at 65) counts from the ground: four
  // blocks, low enough to hit it from the edge of the top, not five.
  const level = bridgeBot([{ name: 'netherrack', count: 10 }]);
  const jumping = { position: new Vec3(1.5, 65.1, 0.5), height: 2.4 };
  const j = pillarPlan(level.bot, level.mcData, feet, [jumping]);
  assert.ok(j.ok && j.plan.height === 4, JSON.stringify(j));
});

test('pillarPlan: against an enderman, over the ground beside the pillar too (it teleports up there)', () => {
  const feet = new Vec3(0, 64, 0);
  const enderman = { position: new Vec3(0.5, 64, 2.5), height: 2.9 };
  // Flat bridge: three blocks clear an enderman standing on it, but its jump reaches the top of
  // three, and it takes pillar blocks up to 3 over its feet: five.
  const flat = bridgeBot([{ name: 'netherrack', count: 10 }]);
  const f = pillarPlan(flat.bot, flat.mcData, feet, [enderman]);
  assert.ok(f.ok && f.plan.height === 5, JSON.stringify(f));
  // Only three blocks to hand: three, as before.
  const few = bridgeBot([{ name: 'netherrack', count: 3 }]);
  const w = pillarPlan(few.bot, few.mcData, feet, [enderman]);
  assert.ok(w.ok && w.plan.height === 3, JSON.stringify(w));
  // A block a step up beside the bot: an enderman standing there reaches a three-block pillar.
  const step = bridgeBot([{ name: 'netherrack', count: 10 }], [new Vec3(1, 64, 1)]);
  const s = pillarPlan(step.bot, step.mcData, feet, [enderman]);
  assert.ok(s.ok && s.plan.height === 5, JSON.stringify(s));
  // Under a roof 5 over the feet (room for a pillar of three): three, not none.
  const roofed = bridgeBot([{ name: 'netherrack', count: 10 }], [new Vec3(0, 69, 0)]);
  const r = pillarPlan(roofed.bot, roofed.mcData, feet, [enderman]);
  assert.ok(r.ok && r.plan.height === 3, JSON.stringify(r));
  // A zombie walks up onto the same step: three over it, four in all.
  const z = pillarPlan(step.bot, step.mcData, feet, [{ position: new Vec3(0.5, 64, 2.5), height: 1.95 }]);
  assert.ok(z.ok && z.plan.height === 4, JSON.stringify(z));
});

test('pillarPlan: a wall beside the bot is no ground for a walker, only for an enderman', () => {
  // Cornered by wither skeletons against a wall four high: nothing that walks gets up onto it, so
  // four blocks, as on open ground. An enderman can teleport up there: more.
  const feet = new Vec3(0, 64, 0);
  const wall = [-1, 0, 1].flatMap((z) => [64, 65, 66, 67].map((y) => new Vec3(1, y, z)));
  const walled = bridgeBot([{ name: 'netherrack', count: 10 }], wall);
  const w = pillarPlan(walled.bot, walled.mcData, feet, [{ position: new Vec3(-1.5, 64, 0.5), height: 2.4 }]);
  assert.ok(w.ok && w.plan.height === 4, JSON.stringify(w));
  const e = pillarPlan(walled.bot, walled.mcData, feet, [{ position: new Vec3(-1.5, 64, 0.5), height: 2.9 }]);
  assert.ok(!e.ok || e.plan.height > 5, JSON.stringify(e));
});

test('pillarPlan: in a dip under a low roof, no pillar against zombies (recording 45)', () => {
  // Recording 45: feet at 64 in a dip, the floor beside it a block up on two sides, the roof 5 over
  // the feet. It built three, and a zombie on that floor hit it on top with a jump, from 8 to dead.
  const feet = new Vec3(0, 64, 0);
  const floor = [-1, 0, 1].flatMap((x) => [new Vec3(x, 64, -1)]).concat([new Vec3(-1, 64, 0), new Vec3(-1, 64, 1)]);
  const roof = [-1, 0, 1].flatMap((x) => [-1, 0, 1].map((z) => new Vec3(x, 69, z)));
  const zombie = { position: new Vec3(2.5, 64, 2.5), height: 1.95 };
  const dip = bridgeBot([{ name: 'cobblestone', count: 64 }], [...floor, ...roof]);
  const r = pillarPlan(dip.bot, dip.mcData, feet, [zombie]);
  assert.ok(!r.ok && /no headroom/.test(r.why), JSON.stringify(r));
  // With the roof a block higher: four, out of its reach.
  const high = bridgeBot([{ name: 'cobblestone', count: 64 }], [...floor, ...roof.map((p) => p.offset(0, 1, 0))]);
  const h = pillarPlan(high.bot, high.mcData, feet, [zombie]);
  assert.ok(h.ok && h.plan.height === 4, JSON.stringify(h));
  // The same dip with no roof and the floor level: three, as before.
  const flat = bridgeBot([{ name: 'cobblestone', count: 64 }]);
  const f = pillarPlan(flat.bot, flat.mcData, feet, [zombie]);
  assert.ok(f.ok && f.plan.height === 3, JSON.stringify(f));
});

test('coverItem: dirt first, but not with an enderman about, which takes it out of a wall', () => {
  const carried = [
    { name: 'dirt', count: 40 },
    { name: 'netherrack', count: 12 },
  ];
  const { bot, mcData } = bridgeBot(carried);
  const b = bot as unknown as { entity: { position: Vec3 }; entities: object };
  b.entity = { position: new Vec3(0, 64, 0) };
  b.entities = {};
  assert.equal(coverItem(bot, mcData), 'dirt');
  b.entities = { 1: { name: 'enderman', position: new Vec3(3, 64, 0) } };
  assert.equal(coverItem(bot, mcData), 'netherrack');
  // Far off, or nothing else carried: dirt all the same.
  b.entities = { 1: { name: 'enderman', position: new Vec3(40, 64, 0) } };
  assert.equal(coverItem(bot, mcData), 'dirt');
  const only = bridgeBot([{ name: 'dirt', count: 40 }]);
  Object.assign(only.bot, { entity: { position: new Vec3(0, 64, 0) }, entities: { 1: { name: 'enderman', position: new Vec3(3, 64, 0) } } });
  assert.equal(coverItem(only.bot, only.mcData), 'dirt');
});

test('seals: whole blocks wall a shelter in; a fence, a slab or bars leave gaps fireballs fly through', async () => {
  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url);
  const Block = require('prismarine-block')('1.21.4');
  const { seals } = await import('../../src/reflex/senses.js');
  const of = (name: string, props: Record<string, unknown> = {}) => Block.fromProperties(name, props, 0);
  for (const name of ['stone', 'netherrack', 'nether_bricks', 'cobblestone', 'glass', 'soul_sand']) assert.ok(seals(of(name)), `${name} seals`);
  assert.ok(!seals(of('nether_brick_fence')), 'a fence: the posts leave gaps');
  assert.ok(!seals(of('nether_brick_fence', { north: true, south: true })), 'a fence joined across');
  assert.ok(!seals(of('iron_bars')), 'iron bars');
  assert.ok(!seals(of('nether_brick_slab', { type: 'bottom' })), 'a slab: half open');
  assert.ok(!seals(of('air')));
});

test('boxPlan: a fence in a wall cell (a fortress window) is to be broken and walled over, not counted as a wall', async () => {
  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url);
  const Block = require('prismarine-block')('1.21.4');
  const feet = new Vec3(0, 64, 0);
  const fence = new Vec3(1, 65, 0);
  const base = bridgeBot([{ name: 'netherrack', count: 12 }]);
  const blockAt = (p: Vec3) => {
    if (p.equals(fence)) {
      const b = Block.fromProperties('nether_brick_fence', {}, 0);
      b.position = p;
      return b;
    }
    return (base.bot as unknown as { blockAt: (p: Vec3) => unknown }).blockAt(p);
  };
  const bot = { ...(base.bot as object), blockAt } as unknown as Bot;
  const plan = boxPlan(bot, base.mcData, feet);
  assert.ok(plan.ok, plan.ok ? '' : plan.why);
  assert.equal(plan.cells.length, 9, 'all nine cells, the fence one among them');
  assert.ok(plan.cells.some((p) => p.equals(fence)));
});

test('shelterPlan: dig times with the best tool carried, not the sword in hand (recording 55)', () => {
  // Nether bricks all round: 10 s with a sword or bare hands, 0.4 s with the diamond pickaxe in the bag.
  const PICK = 7;
  const bricks = (p: Vec3) => ({ name: 'nether_bricks', type: 1, boundingBox: 'block', diggable: true, position: p, digTime: (tool: number | null) => (tool === PICK ? 400 : 10_000) });
  const carried = (pick: boolean) => [{ name: 'iron_sword', type: 3, count: 1 }, { name: 'nether_bricks', type: 1, count: 40 }, ...(pick ? [{ name: 'diamond_pickaxe', type: PICK, count: 1 }] : [])];
  const mcData = { blocks: { 1: { drops: [1] } }, items: { 1: { name: 'nether_bricks' } }, blocksByName: { nether_bricks: { boundingBox: 'block' } } } as unknown as IndexedData;
  const make = (pick: boolean) =>
    ({ blockAt: (p: Vec3) => (p.y < 64 ? bricks(p) : { name: 'air', boundingBox: 'empty', position: p }), digTime: () => 10_000, heldItem: { name: 'iron_sword', type: 3 }, inventory: { items: () => carried(pick) }, entity: { position: new Vec3(0.5, 64, 0.5) } }) as unknown as Bot;
  assert.ok(shelterPlan(make(true), mcData, new Vec3(0, 64, 0)).ok);
  const r = shelterPlan(make(false), mcData, new Vec3(0, 64, 0));
  assert.ok(!r.ok && /too long to dig/.test(r.why));
});

test('sideOverDrop: on a bridge one wide, the side cells over the drop stay up; the ends on the bridge and the roof come down', () => {
  // A bridge one wide along z at y 63: only x 0 is solid.
  const blockAt = (p: Vec3) => (p.y === 63 && p.x === 0 ? { boundingBox: 'block' } : { boundingBox: 'empty' });
  const bot = { blockAt } as unknown as Bot;
  const o = new Vec3(0, 64, 0);
  assert.equal(sideOverDrop(bot, o, new Vec3(1, 64, 0)), true);
  assert.equal(sideOverDrop(bot, o, new Vec3(-1, 65, 0)), true);
  assert.equal(sideOverDrop(bot, o, new Vec3(0, 64, 1)), false, 'the bridge goes on there');
  assert.equal(sideOverDrop(bot, o, new Vec3(0, 65, -1)), false);
  assert.equal(sideOverDrop(bot, o, new Vec3(0, 66, 0)), false, 'the roof');
  // With the block put under a side to place it against (boxIn does, off the edge of a bridge): it
  // is the walls' own, not a floor, so the side and the block under it both stay up.
  const under = new Vec3(1, 63, 0);
  const propped = { blockAt: (p: Vec3) => ((p.y === 63 && p.x === 0) || p.equals(under) ? { boundingBox: 'block' } : { boundingBox: 'empty' }) } as unknown as Bot;
  assert.equal(sideOverDrop(propped, o, new Vec3(1, 64, 0)), false, 'a floor that is not the walls\' own');
  assert.equal(sideOverDrop(propped, o, new Vec3(1, 64, 0), [under]), true);
  assert.equal(sideOverDrop(propped, o, under, [under]), true, 'the block under the side');
  assert.equal(sideOverDrop(propped, o, new Vec3(1, 62, 0), [under]), false, 'lower down is none of the walls');
  // On a floor three wide all of it comes down.
  const wide = { blockAt: (p: Vec3) => (p.y === 63 && Math.abs(p.x) <= 1 ? { boundingBox: 'block' } : { boundingBox: 'empty' }) } as unknown as Bot;
  assert.equal(sideOverDrop(wide, o, new Vec3(1, 64, 0)), false);
});
