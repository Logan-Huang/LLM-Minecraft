import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { lavaRunsIn } from '../../src/bot/lavaFlow.js';
import { findMould, openSafety } from '../../src/skills/progression.js';

/** Named blocks with a lava level: the given cells, stone up to y 63, air above. */
function world(cells: Map<string, string>) {
  const key = (p: Vec3) => `${p.x},${p.y},${p.z}`;
  const blockAt = (p: Vec3) => {
    const [name, level] = (cells.get(key(p)) ?? (p.y <= 63 ? 'stone' : 'air')).split(':');
    return { name: name!, metadata: Number(level ?? 0), position: p, boundingBox: name === 'air' || name === 'lava' ? 'empty' : 'block' };
  };
  return { blockAt };
}

test('lavaRunsIn: a lava source beside the feet or head, or lava over the head', () => {
  const at = (extra: Array<[string, string]>) => {
    const w = world(new Map([['0,64,0', 'air'], ['0,65,0', 'air'], ...extra]));
    return lavaRunsIn(w.blockAt, new Vec3(0, 64, 0));
  };
  assert.equal(at([]), false);
  assert.equal(at([['1,64,0', 'lava']]), true); // a source by the feet
  assert.equal(at([['0,65,-1', 'lava']]), true); // by the head
  assert.equal(at([['0,66,0', 'lava:4']]), true); // over the head, flowing or not
  assert.equal(at([['1,64,0', 'lava:2']]), false); // flowing lava beside: no source to feed it
  assert.equal(at([['1,64,1', 'lava']]), false); // corner to corner: lava does not run that way
  assert.equal(at([['0,63,0', 'lava'], ['1,63,0', 'lava']]), false); // under the feet and below them
});

test('findMould: not the cell the bucket was just filled from, at the edge of a lava lake (recording 63)', () => {
  // The bot on the flat top of the rock at y 64 (no notch there: the cells beside it are air), and
  // the cell it filled its bucket from at (2, 63, 0), open to the sky, rock round it.
  const scooped = (lake: boolean) => {
    const cells = new Map<string, string>([['2,63,0', 'air']]);
    if (lake) cells.set('2,63,1', 'lava');
    return Object.assign(world(cells), { entity: { position: new Vec3(0.5, 64, 0.5) } }) as unknown as Bot;
  };
  // Without the lake it is a fine place to stand and cast.
  assert.deepEqual(findMould(scooped(false))?.stand, new Vec3(2, 63, 0));
  // With a source beside it the lava runs back in the moment the bot is down there.
  assert.equal(findMould(scooped(true)), undefined);
});

test('openSafety: an open cell with lava in it, beside it or over it is no place to step (side run 6)', () => {
  const at = (extra: Array<[string, string]>) => {
    const w = world(new Map([['0,64,0', 'air'], ...extra])) as unknown as Bot;
    return openSafety(w, new Vec3(0, 64, 0));
  };
  assert.equal(at([]).ok, true);
  assert.match(at([['0,64,0', 'lava:3']]).why ?? '', /^lava in/);
  assert.match(at([['1,64,0', 'lava:7']]).why ?? '', /^lava next to/); // flowing, at the end of its run
  assert.match(at([['0,65,0', 'lava:2']]).why ?? '', /^lava next to/); // over it
  assert.equal(at([['0,63,0', 'lava']]).ok, true); // under it: lava does not run up
  assert.equal(at([['1,65,0', 'lava']]).ok, true); // corner to corner
});
