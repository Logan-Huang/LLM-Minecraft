import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mock, test } from 'node:test';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { FireballGuard, STRIKE_AT } from '../../src/bot/deflect.js';

interface FakeEntity {
  id: number;
  name: string;
  height: number;
  position: Vec3;
  velocity: Vec3;
  isValid: boolean;
}

function setup() {
  const bot = new EventEmitter() as EventEmitter & Record<string, unknown>;
  const client = new EventEmitter();
  const looks: Array<{ yaw: number; pitch: number }> = [];
  const attacks: number[] = [];
  const me = { id: 1, name: 'player', height: 1.8, position: new Vec3(0.5, 64, 0.5), velocity: new Vec3(0, 0, 0), isValid: true };
  const ghast: FakeEntity = { id: 2, name: 'ghast', height: 4, position: new Vec3(20.5, 68, 0.5), velocity: new Vec3(0, 0, 0), isValid: true };
  const entities: Record<number, FakeEntity> = { 1: me, 2: ghast };
  Object.assign(bot, {
    _client: client,
    entity: me,
    entities,
    look: async (yaw: number, pitch: number) => {
      looks.push({ yaw, pitch });
    },
    attack: (e: FakeEntity) => attacks.push(e.id),
  });
  const notes: string[] = [];
  const guard = new FireballGuard(bot as unknown as Bot, (t) => notes.push(t));
  const shoot = (id: number, from: Vec3, dir: Vec3) => {
    const fb: FakeEntity = { id, name: 'fireball', height: 1, position: from.clone(), velocity: dir.scaled(0.1), isValid: true };
    entities[id] = fb;
    client.emit('spawn_entity', { entityId: id, objectData: 2 });
    return fb;
  };
  return { bot, client, guard, looks, attacks, notes, ghast, entities, shoot };
}

test('fireball guard: strikes a ghast fireball within reach, aimed back at the ghast', async () => {
  mock.timers.enable({ apis: ['Date'] });
  try {
    const s = setup();
    const from = new Vec3(16.5, 69, 0.5);
    const dir = new Vec3(-1, -0.2, 0).normalize();
    const fb = s.shoot(10, from, dir);
    let struckAt: Vec3 | undefined;
    for (let tick = 0; tick < 60 && !s.attacks.length; tick++) {
      mock.timers.tick(50);
      // The server's position updates every 10 ticks, as for real fireballs.
      if (tick % 10 === 9) {
        let v = 0.1;
        let d = 0;
        for (let n = 0; n <= tick; n++) {
          d += v;
          v = (v + 0.1) * 0.95;
        }
        fb.position = from.plus(dir.scaled(d));
        s.bot.emit('entityMoved', fb);
      }
      s.bot.emit('physicsTick');
      if (s.looks.length && !struckAt) struckAt = fb.position.clone();
      await new Promise((r) => setImmediate(r));
    }
    assert.deepEqual(s.attacks, [10], 'struck once');
    assert.equal(s.guard.struck, 1);
    // Looking out towards the ghast (east, +x): mineflayer's yaw for +x is -pi/2.
    const look = s.looks[0]!;
    assert.ok(Math.abs(look.yaw + Math.PI / 2) < 0.25, `yaw ${look.yaw}`);
    assert.ok(look.pitch > 0, 'up at the ghast, above the fireball');
    assert.match(s.notes[0] ?? '', /struck fireball 10 [\d.]+ blocks off, back at the ghast/);
    const off = Number(/struck fireball 10 ([\d.]+)/.exec(s.notes[0]!)![1]);
    assert.ok(off <= STRIKE_AT && off > 1.5, `struck ${off} blocks off`);
    // It comes back the other way at the next update: counted as turned.
    fb.position = fb.position.plus(new Vec3(-1, 0, 0));
    s.bot.emit('entityMoved', fb);
    fb.position = fb.position.plus(new Vec3(3, 0.5, 0));
    s.bot.emit('entityMoved', fb);
    assert.equal(s.guard.turned, 1);
    // The fireball goes (it hit), and the ghast dies: a kill by its own fireball.
    fb.isValid = false;
    s.bot.emit('entityGone', fb);
    mock.timers.tick(600);
    s.bot.emit('physicsTick');
    s.bot.emit('entityDead', s.ghast);
    assert.equal(s.guard.kills, 1);
    assert.match(s.notes.at(-1) ?? '', /the ghast 2 died [\d.]+ s after its fireball was struck back at it/);
  } finally {
    mock.timers.reset();
  }
});

test('fireball guard: lets one that passes wide or flies away go, and does nothing when off', async () => {
  mock.timers.enable({ apis: ['Date'] });
  try {
    const s = setup();
    // 8 blocks to the side of the bot, going past.
    s.shoot(11, new Vec3(16.5, 66, 8.5), new Vec3(-1, 0, 0));
    // Close by, going away.
    s.shoot(12, new Vec3(2.5, 66, 0.5), new Vec3(1, 0, 0));
    for (let tick = 0; tick < 40; tick++) {
      mock.timers.tick(50);
      s.bot.emit('physicsTick');
      await new Promise((r) => setImmediate(r));
    }
    assert.equal(s.attacks.length, 0);
    const off = setup();
    off.guard.enabled = false;
    off.shoot(13, new Vec3(3.5, 65.6, 0.5), new Vec3(-1, 0, 0));
    for (let tick = 0; tick < 10; tick++) {
      mock.timers.tick(50);
      off.bot.emit('physicsTick');
      await new Promise((r) => setImmediate(r));
    }
    assert.equal(off.attacks.length, 0);
  } finally {
    mock.timers.reset();
  }
});
