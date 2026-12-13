import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { Vec3 } from 'vec3';

const require = createRequire(import.meta.url);
const mcData = require('minecraft-data')('1.21.4');
const World = require('prismarine-world')('1.21.4');
const Chunk = require('prismarine-chunk')('1.21.4');

/** Stone from y 0 to 40 over the whole chunk (the ground to stand on at y 41), then `set` changes blocks. */
async function ground(set: Array<[number, number, number, string]> = []) {
  const world = new World(null);
  await world.setColumn(0, 0, new Chunk({ minY: -64, worldHeight: 384 }));
  for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) for (let y = 0; y <= 40; y++) await world.setBlockStateId(new Vec3(x, y, z), mcData.blocksByName.stone.defaultState);
  for (const [x, y, z, name] of set) await world.setBlockStateId(new Vec3(x, y, z), mcData.blocksByName[name].defaultState);
  const sync = world.sync;
  return (feet: Vec3) => ({ blockAt: (p: Vec3) => sync.getBlock(p), entity: { position: feet.offset(0.5, 0, 0.5) } });
}

const column = (x: number, z: number, y0: number, y1: number, name = 'air') => Array.from({ length: y1 - y0 + 1 }, (_, i): [number, number, number, string] => [x, y0 + i, z, name]);

test('dugIn: down a shaft or a low tunnel it dug, not out in the open, in a shallow pit or in a cave', async () => {
  const { dugIn } = await import('../../src/skills/progression.js');
  // A shaft 11 deep, open to the sky: out on the ground at y 41 beside it.
  const shaft = await ground(column(8, 8, 30, 40));
  assert.deepEqual(dugIn(shaft(new Vec3(8, 30, 8)) as never), { top: 41, depth: 11 });
  // Half way up it, 6 to go.
  assert.deepEqual(dugIn(shaft(new Vec3(8, 35, 8)) as never), { top: 41, depth: 6 });
  // A tunnel off its foot (under rock, not under the sky) is still down the shaft.
  const foot = await ground([...column(8, 8, 30, 40), ...column(9, 8, 30, 31), ...column(10, 8, 30, 31)]);
  assert.deepEqual(dugIn(foot(new Vec3(8, 30, 8)) as never), { top: 41, depth: 11 });
  // Along that tunnel, with rock over the head: the ground over it is the way out.
  assert.deepEqual(dugIn(foot(new Vec3(10, 30, 8)) as never), { top: 41, depth: 11 });
  // Out on the ground, and in a pit 2 deep: not dug in.
  assert.equal(dugIn(shaft(new Vec3(3, 41, 3)) as never), undefined);
  assert.equal(dugIn((await ground(column(8, 8, 39, 40)))(new Vec3(8, 39, 8)) as never), undefined);
  // In a cave with its roof well over the head (6 blocks of air), under rock: left to the walk.
  const cave: Array<[number, number, number, string]> = [];
  for (let x = 6; x <= 10; x++) for (let z = 6; z <= 10; z++) cave.push(...column(x, z, 20, 25));
  assert.equal(dugIn((await ground(cave))(new Vec3(8, 20, 8)) as never), undefined);
  // Under a roof or a block or two over the head, out on the ground: not dug in.
  assert.equal(dugIn((await ground([[3, 44, 3, 'stone']]))(new Vec3(3, 41, 3)) as never), undefined);
  // A tree over a shaft is not rock.
  const tree = await ground([...column(8, 8, 30, 40), ...column(8, 8, 46, 50, 'oak_leaves')]);
  assert.deepEqual(dugIn(tree(new Vec3(8, 30, 8)) as never), { top: 41, depth: 11 });
  // In water down a flooded shaft: the swimming reflexes' business.
  assert.equal(dugIn((await ground(column(8, 8, 30, 40, 'water')))(new Vec3(8, 30, 8)) as never), undefined);
});

test('skyOver: out under the sky, not under rock; trees do not count', async () => {
  const { skyOver } = await import('../../src/skills/progression.js');
  const at = await ground([[5, 50, 5, 'oak_log'], [6, 55, 6, 'stone'], ...column(8, 8, 30, 40)]);
  const bot = at(new Vec3(0, 41, 0));
  assert.equal(skyOver(bot as never, new Vec3(3, 41, 3)), true);
  assert.equal(skyOver(bot as never, new Vec3(5, 41, 5)), true);
  assert.equal(skyOver(bot as never, new Vec3(6, 41, 6)), false);
  assert.equal(skyOver(bot as never, new Vec3(3, 20, 3)), false);
  // Down the shaft: open all the way up.
  assert.equal(skyOver(bot as never, new Vec3(8, 30, 8)), true);
});

/** A giant jungle tree: a 2x2 trunk at x 7-8, z 7-8 from the ground (y 41) to y 70, a canopy of leaves at y 66 to 68, a branch at y 62. */
function jungleTree(): Array<[number, number, number, string]> {
  const out: Array<[number, number, number, string]> = [];
  for (let x = 3; x <= 12; x++) for (let z = 3; z <= 12; z++) for (let y = 66; y <= 68; y++) out.push([x, y, z, 'jungle_leaves']);
  for (const [x, z] of [[7, 7], [7, 8], [8, 7], [8, 8]]) for (let y = 41; y <= 70; y++) out.push([x!, y, z!, 'jungle_log']);
  out.push([9, 62, 8, 'jungle_log'], [10, 62, 8, 'jungle_log']);
  return out;
}

test('upATree: high in a tree, not on the ground or a small tree; dugIn: a tree is not a hole', async () => {
  const { upATree, dugIn } = await import('../../src/skills/progression.js');
  const at = await ground([...jungleTree(), [2, 41, 2, 'oak_log'], [2, 42, 2, 'oak_log'], [2, 43, 2, 'oak_log'], [2, 44, 2, 'oak_leaves']]);
  // On top of the canopy, 28 over the ground.
  assert.deepEqual(upATree(at(new Vec3(4, 69, 4)) as never), { ground: 41, height: 28 });
  assert.equal(dugIn(at(new Vec3(4, 69, 4)) as never), undefined);
  // On the branch under the canopy: the leaves over it are no way out of a hole.
  assert.deepEqual(upATree(at(new Vec3(10, 63, 8)) as never), { ground: 41, height: 22 });
  assert.equal(dugIn(at(new Vec3(10, 63, 8)) as never), undefined);
  // On the ground, or on top of a small tree 4 up.
  assert.equal(upATree(at(new Vec3(5, 41, 5)) as never), undefined);
  assert.equal(upATree(at(new Vec3(2, 45, 2)) as never), undefined);
  assert.deepEqual(upATree(at(new Vec3(2, 45, 2)) as never, 4), { ground: 41, height: 4 });
});

test('trunkColumns: the trunk down to the ground, not the branch; nearest first', async () => {
  const { trunkColumns } = await import('../../src/skills/progression.js');
  const at = await ground(jungleTree());
  // From the canopy top: the trunk's four columns, level with the leaves the bot stands on.
  const fromTop = trunkColumns(at(new Vec3(4, 69, 4)) as never);
  assert.deepEqual(fromTop.map((p) => `${p.x},${p.y},${p.z}`).sort(), ['7,68,7', '7,68,8', '8,68,7', '8,68,8']);
  assert.equal(`${fromTop[0]!.x},${fromTop[0]!.z}`, '7,7');
  // From the branch: the trunk beside it, dug into from the side; the branch itself goes nowhere.
  const fromBranch = trunkColumns(at(new Vec3(10, 63, 8)) as never);
  assert.ok(fromBranch.length >= 2);
  assert.ok(fromBranch.every((p) => p.y === 62 && (p.x === 7 || p.x === 8)));
  assert.equal(`${fromBranch[0]!.x},${fromBranch[0]!.z}`, '8,8');
});
