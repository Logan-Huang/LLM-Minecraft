import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { installFastBlockSearch } from '../../src/bot/fastSearch.js';

const require = createRequire(import.meta.url);

type Section = { palette?: number[]; set(pos: { x: number; y: number; z: number }, id: number): void };
type Column = { sections: Section[] };

test('uniform chunk sections get a one-entry palette, so block searches can skip them', () => {
  installFastBlockSearch();
  const ChunkColumn = require('prismarine-chunk')('1.21.4') as new (o: object) => Column;
  const col = new ChunkColumn({ minY: -64, worldHeight: 384 });
  // A fresh section is all air: mineflayer's findBlocks used to read all 4096 of its blocks.
  assert.deepEqual(col.sections[10]!.palette, [0]);
  // A section with something in it keeps its real palette, both blocks listed.
  col.sections[3]!.set({ x: 1, y: 2, z: 3 }, 1);
  assert.deepEqual([...col.sections[3]!.palette!].sort(), [0, 1]);
  // And installing twice changes nothing.
  installFastBlockSearch();
  assert.deepEqual(col.sections[11]!.palette, [0]);
});
