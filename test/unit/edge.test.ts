import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import { createRequire } from 'node:module';
import { airborneOverDrop, coastsOverDrop, deepDropAt, edgeAhead, guardJumps, guardRecentre, keepCrouched, landsWithin, standLevel } from '../../src/bot/edge.js';

/** A world from a function of the block position to a name ('air' and the like are empty). */
function world(name: (p: Vec3) => string) {
  return (p: Vec3) => {
    const n = name(p);
    return { name: n, boundingBox: /air|lava|water|portal|torch/.test(n) ? 'empty' : 'block' };
  };
}

// A pillar top at x 66, y 91 (the bot stands at y 92) over the lava sea at y 31 and below; netherrack
// stretches east from x 67 at y 91.
const sea = world((p) => (p.y <= 31 ? 'lava' : p.y === 91 && p.x >= 66 ? 'netherrack' : 'air'));

test('deepDropAt: off the west side of a pillar over the lava sea is a deep drop; east along the floor is not', () => {
  assert.equal(deepDropAt(sea, { x: 65.5, z: 569.5 }, 92, 3), true);
  assert.equal(deepDropAt(sea, { x: 67.5, z: 569.5 }, 92, 3), false);
});

test('edgeAhead: walking west at the pillar edge is caught before the step; walking east is not', () => {
  const at = new Vec3(66.5, 92, 569.5);
  assert.equal(edgeAhead(sea, at, { x: -1, z: 0 }, 3), true);
  assert.equal(edgeAhead(sea, at, { x: 1, z: 0 }, 3), false);
});

test('deepDropAt: a drop the pathfinder may take (3 blocks), or more when allowed, is no edge', () => {
  const ledge = world((p) => (p.y === 63 && p.x < 10 ? 'stone' : p.y === 60 ? 'stone' : p.y === 55 ? 'stone' : 'air'));
  // From y 64 on the ledge, x 10 drops to the floor at y 60: a fall of 3.
  assert.equal(deepDropAt(ledge, { x: 10.5, z: 0.5 }, 64, 3), false);
  // With the floor at y 60 gone, the next is at y 55: a fall of 8, allowed only when the pathfinder may drop 8.
  const deeper = world((p) => (p.y === 63 && p.x < 10 ? 'stone' : p.y === 55 ? 'stone' : 'air'));
  assert.equal(deepDropAt(deeper, { x: 10.5, z: 0.5 }, 64, 3), true);
  assert.equal(deepDropAt(deeper, { x: 10.5, z: 0.5 }, 64, 8), false);
});

test('deepDropAt: water breaks a fall, a wall or a step up is no drop, and lava at any depth is', () => {
  const pool = world((p) => (p.y === 40 ? 'water' : p.y === 63 && p.x < 10 ? 'stone' : 'air'));
  assert.equal(deepDropAt(pool, { x: 10.5, z: 0.5 }, 64, 3), true, 'water 23 below is past the drop the pathfinder takes');
  const shallow = world((p) => (p.y === 62 ? 'water' : p.y === 63 && p.x < 10 ? 'stone' : 'air'));
  assert.equal(deepDropAt(shallow, { x: 10.5, z: 0.5 }, 64, 3), false);
  const wall = world((p) => (p.y <= 63 || p.x >= 10 ? 'stone' : 'air'));
  assert.equal(deepDropAt(wall, { x: 10.5, z: 0.5 }, 64, 3), false);
  const hot = world((p) => (p.y === 62 ? 'lava' : p.y === 63 && p.x < 10 ? 'stone' : 'air'));
  assert.equal(deepDropAt(hot, { x: 10.5, z: 0.5 }, 64, 3), true, 'a step down into lava');
});

test('deepDropAt: an End portal over the stronghold lava pool is a way in, not an edge', () => {
  const room = world((p) => (p.y === 40 && p.x >= 10 ? 'end_portal' : p.y < 40 && p.x >= 10 ? 'lava' : p.y === 40 ? 'stone_bricks' : 'air'));
  // Stepping from the frame (y 41 feet) onto the portal blocks at y 40.
  assert.equal(deepDropAt(room, { x: 10.5, z: 0.5 }, 41, 3), false);
});

// A floor at y 72 (feet at 73) with a crevice at x 12 going down to y 45, and a step up at x 20.
const deltas = world((p) => (p.y <= 45 ? 'basalt' : p.y === 72 && p.x !== 12 ? 'basalt' : p.y === 73 && p.x === 20 ? 'basalt' : 'air'));

test('airborneOverDrop: in the air over the crevice is; on the ground, over the floor or going up the step is not', () => {
  const at = (x: number, y: number, onGround = false) => ({ pos: new Vec3(x, y, 0.5), onGround, isInWater: false });
  assert.equal(airborneOverDrop(deltas, at(12.5, 73.9), 73, 3), true);
  assert.equal(airborneOverDrop(deltas, at(11.5, 73.9), 73, 3), false);
  // Rising up the step at x 20: the block at the take-off foot level is the step itself.
  assert.equal(airborneOverDrop(deltas, at(20.5, 74.2), 73, 3), false);
  // With the pathfinder allowed a drop of 30, the crevice is no drop.
  assert.equal(airborneOverDrop(deltas, at(12.5, 73.9), 73, 30), false);
});

// Side run 10: a soul sand floor one block thick at y 68 (feet at 68.875) for x 0 to 3 and z up to 0,
// over an open cave down to y 40, and the next soul sand a step up at z 1, y 69.
const soulCave = world((p) =>
  p.y <= 40 ? 'netherrack' : p.y === 68 && p.z <= 0 && p.x >= 0 && p.x <= 3 ? 'soul_sand' : p.y === 69 && p.z === 1 && p.x >= 0 && p.x <= 3 ? 'soul_sand' : 'air',
);

test('standLevel: on soul sand or a slab the feet count a cell up; on a full block, or in the air under it, as they are', () => {
  assert.equal(standLevel(68.875), 69);
  assert.equal(standLevel(68.5), 69);
  assert.equal(standLevel(69), 69);
  assert.equal(standLevel(68.2), 68.2);
});

test('airborneOverDrop: up a step of soul sand off soul sand over a cave is no drop; out over the cave is', () => {
  const at = (x: number, y: number, z: number) => ({ pos: new Vec3(x, y, z), onGround: false, isInWater: false });
  // Side run 10's flight up the step: over the step's own block at z 1.11, y 70.05.
  assert.equal(airborneOverDrop(soulCave, at(0.5, 70.05, 1.11), 68.875, 3), false);
  assert.equal(airborneOverDrop(soulCave, at(0.5, 69.6, 0.6), 68.875, 3), false);
  // Past the floor's east end, nothing under it down to y 40.
  assert.equal(airborneOverDrop(soulCave, at(4.3, 69.6, 0.5), 68.875, 3), true);
});

test('edgeAhead: on soul sand, walking at the step up is no edge; at the end of the floor over the cave is', () => {
  assert.equal(edgeAhead(soulCave, new Vec3(0.5, 68.875, 0.4), { x: 0, z: 1 }, 3), false);
  assert.equal(edgeAhead(soulCave, new Vec3(3.5, 68.875, 0.4), { x: 1, z: 0 }, 3), true);
});

test('guardJumps: the pathfinder will not sprint-jump over a crevice, but still jumps up a step', () => {
  guardJumps();
  const Physics = createRequire(import.meta.url)('mineflayer-pathfinder/lib/physics.js') as { prototype: object };
  /** The pathfinder's physics helper, with the simulation replaced by a fixed flight. */
  const helper = (from: Vec3, flight: Array<[number, number, boolean]>) => {
    const h = Object.create(Physics.prototype) as Record<string, unknown>;
    h.bot = { entity: { position: from }, pathfinder: { movements: { maxDropDown: 3 } }, blockAt: (p: Vec3) => deltas(p) };
    h.getController = () => () => {};
    h.simulateUntil = (goal: (s: unknown) => boolean) => {
      let s: unknown;
      for (const [x, y, onGround] of flight) {
        s = { pos: new Vec3(x, y, 0.5), onGround, isInWater: false };
        if (goal(s)) return s;
      }
      return s;
    };
    return h as { canSprintJump: (path: Vec3[]) => boolean; canWalkJump: (path: Vec3[]) => boolean };
  };
  // Over the crevice at x 12 to the floor at x 13: reached, but in the air over 27 blocks of nothing.
  const across = helper(new Vec3(10.5, 73, 0.5), [
    [11.2, 73.4, false],
    [11.9, 73.9, false],
    [12.6, 74.1, false],
    [13.3, 73.8, false],
  ]);
  assert.equal(across.canSprintJump([new Vec3(13.5, 73, 0.5)]), false);
  assert.equal(across.canWalkJump([new Vec3(13.5, 73, 0.5)]), false);
  // Up the step at x 20 onto y 74.
  const up = helper(new Vec3(19.5, 73, 0.5), [
    [19.6, 73.4, false],
    [19.7, 74.1, false],
    [20.3, 74.3, false],
    [20.5, 74.0, true],
  ]);
  assert.equal(up.canSprintJump([new Vec3(20.5, 74, 0.5)]), true);
});

test('coastsOverDrop: in the air over a step with a shaft past it, going on down the shaft is; coming to rest on the step, or on the ground, is not', () => {
  /** A simulation that goes on along a fixed flight (x, y, on the ground, speed across, in lava) from the state it is given. */
  const sim = (flight: Array<[number, number, boolean, number, boolean?]>) => ({
    simulateUntil: (goal: (s: never) => boolean) => {
      let s: { pos: Vec3; vel: Vec3; onGround: boolean; isInWater: boolean; isInLava: boolean } | undefined;
      for (const [x, y, onGround, speed, lava] of flight) {
        s = { pos: new Vec3(x, y, 0.5), vel: new Vec3(speed, 0, 0), onGround, isInWater: false, isInLava: Boolean(lava) };
        if (lava || goal(s as never)) return s;
      }
      return s!;
    },
  });
  // Recording 62: the bot took off from y 60 for the step at y 59 and was over the step's floor, in
  // the air, when its point counted as reached; its feet touched the step's far edge for a tick.
  const air = { pos: new Vec3(-7299837.3, 59.97, 2900536.5), onGround: false, isInWater: false };
  const down = sim([
    [-7299836.9, 59.4, false, 0.2],
    [-7299836.7, 59, true, 0.15],
    [-7299836.6, 58.9, false, 0.1],
    [-7299836.4, 45, false, 0.05],
    [-7299836.3, 33, true, 0],
    [-7299836.3, 33, true, 0],
  ]);
  assert.equal(coastsOverDrop(down, air, 60, 3), true);
  const onStep = sim([
    [-7299837.2, 59.5, false, 0.2],
    [-7299837.1, 59, true, 0.1],
    [-7299837.05, 59, true, 0.005],
    [-7299837.05, 59, true, 0],
  ]);
  assert.equal(coastsOverDrop(onStep, air, 60, 3), false);
  // Into lava, or still falling after the ticks run out.
  assert.equal(coastsOverDrop(sim([[-7299837.1, 59.2, false, 0.1, true]]), air, 60, 3), true);
  assert.equal(coastsOverDrop(sim([[-7299836.9, 58, false, 0.1]]), air, 60, 3), true);
  // A drop the pathfinder may take (3 blocks) is fine; on the ground there is nothing to coast.
  assert.equal(coastsOverDrop(sim([[-7299837, 57, true, 0], [-7299837, 57, true, 0]]), air, 60, 3), false);
  assert.equal(coastsOverDrop(down, { ...air, onGround: true }, 60, 3), false);
});

// Recording 73's basalt delta: the bot came down off a hop onto the edge of a block at z 350 (y 49),
// its middle just past it over z 349, open down to the lava at y 31.
const delta73 = world((p) => (p.y <= 31 ? 'lava' : p.y === 49 && p.z >= 350 ? 'basalt' : 'air'));

test('guardRecentre: a full stop that puts the bot in the middle of an open cell over lava is undone, on the ground or in the air; one onto a floor, or in the air over the drop already, is not', async () => {
  const fake = (pos: Vec3, onGround: boolean) => {
    let cleared = 0;
    const bot = {
      entity: { position: pos, onGround, velocity: new Vec3(0, 0, 0) },
      blockAt: delta73,
      pathfinder: { movements: { maxDropDown: 3 } },
      clearControlStates: () => void cleared++,
    };
    guardRecentre(bot as never);
    // The pathfinder's fullStop: let go of the keys, then the middle of the block.
    const fullStop = () => {
      bot.clearControlStates();
      bot.entity.position.z = Math.floor(bot.entity.position.z) + 0.5;
    };
    return { bot, fullStop, cleared: () => cleared };
  };
  const over = fake(new Vec3(-216.5, 50, 349.95), true);
  over.fullStop();
  assert.equal(over.cleared(), 1);
  await Promise.resolve();
  assert.equal(over.bot.entity.position.z, 349.95, 'back on the edge of its block');
  // Onto the floor: let be.
  const floor = fake(new Vec3(-216.5, 50, 350.95), true);
  floor.fullStop();
  await Promise.resolve();
  assert.equal(floor.bot.entity.position.z, 350.5);
  // In the air over the edge of its floor, put over the open cell: undone too (recording 78's shaft).
  const air = fake(new Vec3(-216.5, 50.4, 349.95), false);
  air.fullStop();
  await Promise.resolve();
  assert.equal(air.bot.entity.position.z, 349.95, 'back over the edge of the floor');
  // In the air over the drop already: going down it anyway, let be.
  const falling = fake(new Vec3(-216.5, 50.4, 349.65), false);
  falling.fullStop();
  await Promise.resolve();
  assert.equal(falling.bot.entity.position.z, 349.5);
  // In the air over the floor, put over the floor: let be.
  const hop = fake(new Vec3(-216.5, 50.4, 350.95), false);
  hop.fullStop();
  await Promise.resolve();
  assert.equal(hop.bot.entity.position.z, 350.5);
});

test('landsWithin: off a one-block step with a shaft past it, feet over the step land; feet over the shaft alone do not', () => {
  // Floor at y 23 from x -249 east (the bot stands at y 24); the step's floor at y 22 at x -250; the
  // shaft at x -251 open down to y -2, rock at y -2.
  const shaft = world((p) => {
    if (p.x >= -249) return p.y <= 23 ? 'stone' : 'air';
    if (p.x === -250) return p.y <= 22 ? 'stone' : 'air';
    if (p.x === -251) return p.y <= -2 ? 'stone' : 'air';
    return p.y <= 23 ? 'stone' : 'air';
  });
  assert.equal(landsWithin(shaft, { x: -250.1, y: 23.3, z: 285.5 }, 3), true, 'feet over the step floor in part');
  assert.equal(landsWithin(shaft, { x: -250.5, y: 23.3, z: 285.5 }, 3), false, 'over the shaft');
  assert.equal(landsWithin(shaft, { x: -249.5, y: 23.3, z: 285.5 }, 3), true);
  assert.equal(landsWithin(sea, { x: 65.5, y: 92, z: 0.5 }, 3), false, 'over the lava sea');
  assert.equal(landsWithin(world((p) => (p.y <= 20 ? 'water' : 'air')), { x: 0.5, y: 23, z: 0.5 }, 3), true, 'water breaks it');
});

// Recording 82's corner: a ledge at x 0 (floor at y 149, z 1..3) beside a dirt bank 2 high at x 1
// (z 1..3), a strip at x 1 north of it (floor at y 149, z -3..0), and x 0 z 0 open down to y 128.
const corner = world((p) => {
  if (p.y === 149 && p.x === 0 && p.z >= 1 && p.z <= 3) return 'stone';
  if (p.y === 149 && p.x === 1 && p.z >= -3 && p.z <= 3) return 'stone';
  if (p.x === 1 && (p.y === 150 || p.y === 151) && p.z >= 1 && p.z <= 3) return 'dirt';
  return p.y <= 128 ? 'bedrock' : 'air';
});

test('keepCrouched: a crouched step pushed along the bank past its corner, wholly over the open cell, is undone; not crouched, onto a floor or over a short drop it is let be', () => {
  const fake = (pos: Vec3, sneak: boolean, blockAt = corner) => ({
    entity: { position: pos, onGround: true, velocity: new Vec3(0, 0, -0.05) },
    blockAt,
    pathfinder: { movements: { maxDropDown: 3 } },
    getControlState: (k: string) => k === 'sneak' && sneak,
  });
  // Against the bank's west face (x 0.7, its feet touching x 1 only at the edge), z 0.75: over the
  // ledge's floor at z 1. The next tick takes it to z 0.69: over x 0 z 0, open 21 blocks down.
  const firm = { x: 0.7, y: 150, z: 0.75, onGround: true };
  const over = fake(new Vec3(0.7, 150, 0.69), true);
  assert.equal(keepCrouched(over as never, firm), true);
  assert.deepEqual([over.entity.position.x, over.entity.position.z], [0.7, 0.75]);
  assert.equal(over.entity.velocity.z, 0);
  // Not crouched: the game would let it walk off too.
  const walking = fake(new Vec3(0.7, 150, 0.69), false);
  assert.equal(keepCrouched(walking as never, firm), false);
  assert.equal(walking.entity.position.z, 0.69);
  // A step that still has the ledge's floor under its feet.
  const along = fake(new Vec3(0.7, 150, 0.72), true);
  assert.equal(keepCrouched(along as never, firm), false);
  // The open cell only 2 deep: a drop the pathfinder takes anyway.
  const shallow = world((p) => (p.y === 147 ? 'stone' : corner(p).name));
  assert.equal(keepCrouched(fake(new Vec3(0.7, 150, 0.69), true, shallow) as never, firm), false);
  // No firm footing last tick (in the air, or moved by the server): nothing to go back to.
  assert.equal(keepCrouched(fake(new Vec3(0.7, 150, 0.69), true) as never, undefined), false);
});
