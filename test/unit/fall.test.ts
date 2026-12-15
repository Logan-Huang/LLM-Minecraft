import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import { FallGuard } from '../../src/reflex/fall.js';

/**
 * A bot falling down an open shaft onto stone at y 50, a water bucket in its bag. `tick(y)` puts it
 * at that height (falling fast, or on the ground at 51) and runs one physics tick.
 */
function faller(dimension: string) {
  const bot = Object.assign(new EventEmitter(), {
    game: { dimension },
    health: 20,
    heldItem: null as { name: string } | null,
    entity: { position: new Vec3(0.5, 80, 0.5), velocity: new Vec3(0, -1, 0), onGround: false, yaw: 0 },
    inventory: { items: () => [{ name: 'water_bucket' }] },
    blockAt: (p: Vec3) => (p.y <= 50 ? { name: 'stone', boundingBox: 'block', position: p.floored() } : { name: 'air', boundingBox: 'empty', position: p.floored() }),
    equip: async () => {},
    look: async () => {},
    activateItem: () => {},
  });
  const said: string[] = [];
  const stopped: string[] = [];
  const guard = new FallGuard(bot as never, { interrupt: (r) => stopped.push(r), note: (t) => said.push(t), log: () => {} });
  const tick = (y: number) => {
    bot.entity.position = new Vec3(0.5, y, 0.5);
    bot.entity.onGround = y <= 51;
    bot.entity.velocity = new Vec3(0, y <= 51 ? 0 : -1, 0);
    bot.emit('physicsTick');
  };
  return { bot, guard, said, stopped, tick };
}

test('fall guard: gets the bucket out for a long fall in the Overworld', () => {
  const f = faller('minecraft:overworld');
  f.tick(80);
  f.tick(78);
  assert.equal(f.stopped.length, 1);
  assert.match(f.stopped[0]!, /falling about 29 blocks/);
});

test('fall guard: no bucket in the Nether, where water boils away', () => {
  const f = faller('minecraft:the_nether');
  f.tick(80);
  f.tick(78);
  assert.deepEqual(f.stopped, []);
  assert.equal(f.guard.airborne, true);
});

test('fall guard: says nothing of a fall the bot died of, bucket or no bucket', async () => {
  const f = faller('minecraft:overworld');
  f.bot.heldItem = { name: 'water_bucket' };
  f.tick(80);
  f.tick(60);
  f.tick(53);
  f.tick(52); // pours: the floor is in reach from where the server has it
  f.tick(51); // lands
  f.bot.emit('death');
  f.bot.health = 20; // respawned before the report
  await new Promise((r) => setTimeout(r, 500));
  assert.deepEqual(f.said, []);
});

test('fall guard: tells of a fall it lived through', async () => {
  const f = faller('minecraft:the_nether');
  f.tick(80);
  f.tick(60);
  f.tick(51);
  f.bot.health = 9;
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(f.said.length, 1);
  assert.match(f.said[0]!, /Fell 29 blocks and took 11 damage/);
});

test('fall guard: the bucket goes back into the hand when something else took it mid-fall', () => {
  // Recording 78: the auto-drop reflex started as the bot fell down its own shaft with a full bag.
  const f = faller('minecraft:overworld');
  const equipped: string[] = [];
  const clutched: string[] = [];
  (f.bot as unknown as { equip: (item: { name: string }) => Promise<void> }).equip = async (item) => {
    equipped.push(item.name);
    f.bot.heldItem = { name: item.name };
  };
  (f.guard as unknown as { hooks: { clutch: (r: string) => void } }).hooks.clutch = (r) => clutched.push(r);
  f.tick(80);
  f.tick(78);
  assert.equal(f.guard.clutching, true);
  assert.equal(clutched.length, 1);
  assert.deepEqual(equipped, ['water_bucket']);
  return new Promise<void>((done) => {
    setImmediate(() => {
      f.bot.heldItem = { name: 'stone_pickaxe' }; // a reflex's junk hole
      f.tick(70);
      assert.deepEqual(equipped, ['water_bucket', 'water_bucket']);
      setImmediate(() => {
        f.tick(60);
        f.tick(53);
        f.tick(52); // pours: the floor is in reach from where the server has it
        assert.equal(f.guard.clutching, false);
        done();
      });
    });
  });
});
