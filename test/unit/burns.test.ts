import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { burnAhead, burnStepCost, nearBurn, noteBurn } from '../../src/bot/burns.js';
import { lavaComing } from '../../src/reflex/senses.js';

function botAt(pos: Vec3, lava: string[]) {
  const set = new Set(lava);
  const blockAt = (p: Vec3) => ({ name: set.has(`${p.x},${p.y},${p.z}`) ? 'lava' : 'air', position: p });
  return { entity: { position: pos }, blockAt } as unknown as Bot;
}

test('burns: the lava it touched keeps the next walk well clear, for 10 minutes', () => {
  const bot = botAt(new Vec3(57.6, 63.2, -59.7), ['58,63,-60', '58,64,-60', '70,63,-60']);
  const t0 = Date.now();
  assert.equal(noteBurn(bot, t0), 2, 'the two lava blocks beside it, not the far one');
  assert.equal(noteBurn(bot, t0), 0, 'not twice');
  assert.ok(nearBurn(bot, { x: 56, y: 63, z: -61 }, t0 + 1000));
  assert.ok(nearBurn(bot, { x: 60, y: 62, z: -58 }, t0 + 1000));
  assert.ok(!nearBurn(bot, { x: 61, y: 63, z: -60 }, t0 + 1000), 'three blocks off');
  assert.ok(!nearBurn(bot, { x: 58, y: 67, z: -60 }, t0 + 1000), 'well above');
  assert.ok(!nearBurn(bot, { x: 57, y: 63, z: -60 }, t0 + 11 * 60_000), 'forgotten after 10 minutes');
  const cost = burnStepCost(bot);
  assert.ok(cost({ position: new Vec3(57, 63, -60) }) > 40);
  assert.equal(cost({ position: new Vec3(40, 63, -60) }), 0);
  assert.equal(cost(null), 0);
  // Another bot remembers nothing.
  assert.ok(!nearBurn(botAt(new Vec3(57.6, 63.2, -59.7), []), { x: 57, y: 63, z: -60 }, t0));
});

test('burnAhead: no step on toward lava it got out of lately; a step away or along beside it is fine (bench run 3)', () => {
  // Bench run 3: tunnelling west at y 78 in the Nether, lava ran in from over the roof at x -119947.
  const bot = botAt(new Vec3(-119946.5, 78, 60167.5), ['-119947,78,60167', '-119947,79,60167', '-119947,80,60167']);
  const t0 = Date.now();
  assert.equal(noteBurn(bot, t0), 3);
  const feet = new Vec3(-119943, 78, 60167);
  // Back west from where it got out to: toward it, once within 2 blocks of it.
  assert.equal(burnAhead(bot, feet, new Vec3(-119944, 78, 60167), t0 + 1000), undefined, 'three blocks off: not yet');
  const f2 = new Vec3(-119945, 78, 60167);
  assert.equal(String(burnAhead(bot, new Vec3(-119944, 78, 60167), f2, t0 + 1000)), '(-119947, 78, 60167)');
  // Standing next to it: north, south and east are away from it.
  const by = new Vec3(-119946, 78, 60167);
  assert.equal(burnAhead(bot, by, by.offset(0, 0, -1), t0 + 1000), undefined, 'north');
  assert.equal(burnAhead(bot, by, by.offset(0, 0, 1), t0 + 1000), undefined, 'south');
  assert.equal(burnAhead(bot, by, by.offset(1, 0, 0), t0 + 1000), undefined, 'east');
  assert.ok(burnAhead(bot, by, by.offset(-1, 0, 0), t0 + 1000), 'west, into it');
  // A level well below (lava two over the roof is still in reach; five below is not).
  assert.equal(burnAhead(bot, by.offset(0, -5, 0), by.offset(-1, -5, 0), t0 + 1000), undefined, 'five below');
  assert.equal(burnAhead(bot, by, by.offset(-1, 0, 0), t0 + 11 * 60_000), undefined, 'forgotten after 10 minutes');
});

test('lavaTop: how high the pool the bot floats in comes, so a lip a block above it is dug at once', async () => {
  const { lavaTop } = await import('../../src/reflex/behaviours.js');
  // Two blocks of lava (y 198 and 199) under a ring of netherrack at 200.
  const pool = ['5008,198,4986', '5008,199,4986'];
  assert.equal(lavaTop(botAt(new Vec3(5008.5, 199.4, 4986.5), pool)), 200, 'floating in the top block');
  assert.equal(lavaTop(botAt(new Vec3(5008.5, 198.1, 4986.5), pool)), 200, 'sunk to the bottom');
  assert.equal(lavaTop(botAt(new Vec3(5008.5, 197.6, 4986.5), pool)), 200, 'feet below, head in it');
  assert.equal(lavaTop(botAt(new Vec3(5010.5, 199.4, 4986.5), pool)), undefined, 'beside it, not in it');
});

test('lavaComing: lava level with the feet or head runs in, as does lava over the head; diagonal and lower lava do not', () => {
  const at = (lava: string[]) => botAt(new Vec3(10.5, 64, 10.5), lava);
  assert.deepEqual(lavaComing(at(['11,64,10'])).map(String), ['(11, 64, 10)']);
  assert.deepEqual(lavaComing(at(['10,65,9'])).map(String), ['(10, 65, 9)']);
  assert.deepEqual(lavaComing(at(['10,66,10'])).map(String), ['(10, 66, 10)']);
  // A mould's lava, a block below the feet beside it, and a pool a block below: not running in.
  assert.deepEqual(lavaComing(at(['11,63,10', '12,63,10', '11,64,11'])), []);
});

test('lavaComing: a lavafall past the side of a bridge falls on past; lava with a floor under it runs in', () => {
  // Lava cells given as "x,y,z:level" (0 a source, 8 falling); solid cells as "x,y,z".
  const world = (lava: string[], solid: string[]) => {
    const levels = new Map(lava.map((l) => [l.split(':')[0]!, Number(l.split(':')[1] ?? 0)]));
    const rock = new Set(solid);
    const blockAt = (p: Vec3) => {
      const k = `${p.x},${p.y},${p.z}`;
      if (levels.has(k)) return { name: 'lava', position: p, boundingBox: 'empty', getProperties: () => ({ level: levels.get(k) }) };
      return rock.has(k) ? { name: 'netherrack', position: p, boundingBox: 'block' } : { name: 'air', position: p, boundingBox: 'empty' };
    };
    return { entity: { position: new Vec3(10.5, 64, 10.5) }, blockAt } as unknown as Bot;
  };
  // The bridge under the bot only (10, 63, 10). The benchmark's fall: falling lava beside the feet and head, air under.
  const fall = ['9,66,10:8', '9,65,10:8', '9,64,10:8', '9,63,10:8', '9,62,10:8'];
  assert.deepEqual(lavaComing(world(fall, ['10,63,10'])), []);
  // The same fall onto a floor level with the bridge: it lands beside the feet and spreads in.
  assert.deepEqual(lavaComing(world(fall.slice(0, 3), ['10,63,10', '9,63,10'])).map(String), ['(9, 64, 10)', '(9, 65, 10)']);
  // A source beside the feet spreads every way, floor or none; so does flowing lava with a floor under it.
  assert.deepEqual(lavaComing(world(['9,64,10:0'], ['10,63,10'])).map(String), ['(9, 64, 10)']);
  assert.deepEqual(lavaComing(world(['9,64,10:3'], ['10,63,10', '9,63,10'])).map(String), ['(9, 64, 10)']);
  // Over the head it falls in, whatever its level.
  assert.deepEqual(lavaComing(world(['10,66,10:8'], ['10,63,10'])).map(String), ['(10, 66, 10)']);
});
