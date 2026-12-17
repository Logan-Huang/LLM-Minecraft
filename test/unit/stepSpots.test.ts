import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { stepSpots } from '../../src/skills/progression.js';

/**
 * Side run 17's cave, as climb-bare --cave builds it: a room 7 by 7 and 3 high (air for x and z from
 * -3 to 3, y 59 to 61, its floor at y 58) in stone, with a bump of stone at (0, 59, 0) in the middle
 * and the bot on the bump, its feet at (0, 60, 0). `lava` puts lava in those cells.
 */
function caveBot(lava: (p: Vec3) => boolean = () => false): Bot {
  return {
    entity: { position: new Vec3(0.5, 60, 0.5), onGround: true },
    entities: {},
    blockAt: (p: Vec3) => {
      const c = p.floored();
      if (lava(c)) return { name: 'lava', boundingBox: 'empty', position: c };
      const room = Math.abs(c.x) <= 3 && Math.abs(c.z) <= 3 && c.y >= 59 && c.y <= 61;
      const air = room && !(c.x === 0 && c.z === 0 && c.y === 59);
      return { name: air ? 'air' : 'stone', boundingBox: air ? 'empty' : 'block', position: c };
    },
  } as unknown as Bot;
}

const FEET = new Vec3(0, 60, 0);
const been = (p: Vec3) => p.equals(FEET);

test('stepSpots: from a bump in a cave floor, the steps are into the walls, from the floor beside them', () => {
  const spots = stepSpots(caveBot(), FEET, 8, been);
  assert.ok(spots.length > 0);
  for (const s of spots) {
    assert.equal(s.stand.y, 59, `on the floor: ${s.stand}`);
    const wall = s.stand.plus(
      ({ north: new Vec3(0, 0, -1), east: new Vec3(1, 0, 0), south: new Vec3(0, 0, 1), west: new Vec3(-1, 0, 0) } as Record<string, Vec3>)[s.dir]!,
    );
    assert.ok(Math.abs(wall.x) === 4 || Math.abs(wall.z) === 4, `a step into the wall, not onto the bump: ${s.stand} ${s.dir}`);
    assert.equal(s.digs, 2, 'two blocks of the wall over the step');
  }
  // The nearest first among equals: a cell by the middle of a wall, 3 off.
  assert.equal(Math.hypot(spots[0]!.stand.x, spots[0]!.stand.z), 3);
});

test('stepSpots: without the cells it has stood in left out, the bump itself is a step (no digs) and comes first', () => {
  const spots = stepSpots(caveBot(), FEET);
  assert.equal(spots[0]!.digs, 0);
  assert.ok(spots[0]!.stand.plus(new Vec3(0, 1, 0)).distanceTo(FEET) <= 1.5);
});

test('stepSpots: no step where lava is beside a block to dig or the cell to stand in', () => {
  // Lava behind the whole east wall at the height of the step's head cell.
  const spots = stepSpots(caveBot((p) => p.x === 5 && p.y === 61), FEET, 8, been);
  assert.ok(spots.length > 0);
  assert.ok(spots.every((s) => !(s.stand.x === 3 && s.dir === 'east')), 'none into the east wall');
  // Lava in the floor's cells along the north wall: nowhere to stand there.
  const north = stepSpots(caveBot((p) => p.z === -3 && p.y === 59 && p.x !== 0), FEET, 8, been);
  assert.ok(north.every((s) => !(s.stand.z === -3 && s.stand.x !== 0)));
});

test('stepSpots: none within the radius in solid rock', () => {
  const bot = {
    entity: { position: new Vec3(0.5, 60, 0.5) },
    entities: {},
    blockAt: (p: Vec3) => ({ name: 'stone', boundingBox: 'block', position: p.floored() }),
  } as unknown as Bot;
  assert.deepEqual(stepSpots(bot, FEET), []);
});
