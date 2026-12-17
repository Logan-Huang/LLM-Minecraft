import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { DigLedger, installDigAck, multiBlockCells } from '../../src/bot/digAck.js';
import { isPlacedForm } from '../../src/skills/base.js';

const STONE = 1;

/** A bot with a world of stone, mineflayer's local air on a finished dig, and the packets it sent. */
function fakeBot() {
  const client = new EventEmitter() as EventEmitter & { write: (name: string, p: Record<string, unknown>) => void };
  const sent: Array<{ name: string; params: Record<string, unknown> }> = [];
  client.write = (name, params) => {
    sent.push({ name, params });
  };
  const cells = new Map<string, number>();
  const k = (p: Vec3) => `${p.x},${p.y},${p.z}`;
  const stateAt = (p: Vec3) => cells.get(k(p)) ?? STONE;
  const bot = {
    _client: client,
    world: { getBlockStateId: (p: Vec3) => stateAt(p) },
    blockAt: (p: Vec3) => ({ type: stateAt(p), name: stateAt(p) === 0 ? 'air' : 'stone', position: p }),
    _updateBlockState: (p: Vec3, s: number) => cells.set(k(p), s),
    supportFeature: () => true,
  };
  installDigAck(bot as unknown as Bot);
  // What mineflayer's finishDigging does: send "finished", then set the cell to air in its own world.
  const dig = (p: Vec3) => {
    client.write('block_dig', { status: 0, location: p, face: 1 });
    client.write('block_dig', { status: 2, location: p, face: 1 });
    bot._updateBlockState(p, 0);
  };
  return { client, sent, bot, dig, stateAt };
}

test('digs, placings and item uses are numbered in order; other actions are not', () => {
  const { client, sent, dig } = fakeBot();
  dig(new Vec3(1, 2, 3));
  client.write('block_place', { location: new Vec3(0, 1, 0), sequence: 0 });
  client.write('use_item', { hand: 0, sequence: 7 });
  client.write('block_dig', { status: 5, location: new Vec3(0, 0, 0), face: 0, sequence: 0 });
  assert.deepEqual(sent.map((s) => s.params.sequence), [1, 2, 3, 4, 0]);
});

test('a dig the server acknowledges without sending its cell gets the block back', () => {
  const { client, dig, stateAt } = fakeBot();
  const p = new Vec3(1, 2, 3);
  dig(p);
  assert.equal(stateAt(p), 0);
  client.emit('acknowledge_player_digging', { sequenceId: 2 });
  assert.equal(stateAt(p), STONE);
});

test('a dig the server answered with its cell is left as the server said', () => {
  const { client, dig, stateAt, bot } = fakeBot();
  const p = new Vec3(1, 2, 3);
  dig(p);
  client.emit('block_change', { location: p, type: 0 });
  bot._updateBlockState(p, 0);
  client.emit('acknowledge_player_digging', { sequenceId: 2 });
  assert.equal(stateAt(p), 0);
});

test('an acknowledgement of earlier packets only leaves a later dig waiting', () => {
  const { client, dig, stateAt } = fakeBot();
  const p = new Vec3(1, 2, 3);
  dig(p);
  client.emit('acknowledge_player_digging', { sequenceId: 1 });
  assert.equal(stateAt(p), 0);
  client.emit('acknowledge_player_digging', { sequenceId: 2 });
  assert.equal(stateAt(p), STONE);
});

test('two digs in a row (a tunnel: head, then feet), the second dropped by the server', () => {
  const { client, dig, stateAt } = fakeBot();
  const head = new Vec3(5, 13, 0);
  const feet = new Vec3(5, 12, 0);
  dig(head);
  client.emit('block_change', { location: head, type: 0 });
  dig(feet);
  client.emit('acknowledge_player_digging', { sequenceId: 4 });
  assert.equal(stateAt(head), 0);
  assert.equal(stateAt(feet), STONE);
});

test('a chunk sent again takes the place of the ledger', () => {
  const { client, dig, stateAt } = fakeBot();
  const p = new Vec3(17, 12, 33);
  dig(p);
  client.emit('map_chunk', { x: 1, z: 2 });
  client.emit('acknowledge_player_digging', { sequenceId: 2 });
  assert.equal(stateAt(p), 0);
});

test('a cell sent in a multi-block update counts as answered', () => {
  const { client, dig, stateAt } = fakeBot();
  const p = new Vec3(17, 12, 33);
  dig(p);
  // Section (1, 0, 2); the record packs the state over x << 8 | z << 4 | y.
  const record = (0 << 12) | (1 << 8) | (1 << 4) | 12;
  client.emit('multi_block_change', { chunkCoordinates: { x: 1, y: 0, z: 2 }, records: [record] });
  client.emit('acknowledge_player_digging', { sequenceId: 2 });
  assert.equal(stateAt(p), 0);
});

test('multi-block cells read as mineflayer reads them', () => {
  const cells = multiBlockCells({ chunkCoordinates: { x: -1, y: 4, z: 3 }, records: [(9 << 12) | (15 << 8) | (2 << 4) | 7] }, true, true);
  assert.deepEqual(cells.map((c) => [c.x, c.y, c.z]), [[-1, 71, 50]]);
});

test('the ledger waits for its own number, and gives up on an answer 10 s overdue', () => {
  const l = new DigLedger();
  l.sent(new Vec3(0, 0, 0), 3, 9, 0);
  assert.equal(l.size, 1);
  assert.deepEqual(l.acked(2, 0), []);
  assert.equal(l.size, 1);
  assert.equal(l.acked(3, 0).length, 1);
  assert.equal(l.size, 0);
  l.sent(new Vec3(0, 0, 0), 5, 9, 0);
  assert.deepEqual(l.acked(4, 20_000), []);
  assert.equal(l.size, 0, 'an answer 10 s overdue is given up on');
});

test('placed forms: the block itself, its wall form, concrete from powder; not stone for a table', () => {
  assert.equal(isPlacedForm('crafting_table', 'crafting_table'), true);
  assert.equal(isPlacedForm('stone', 'crafting_table'), false);
  assert.equal(isPlacedForm('wall_torch', 'torch'), true);
  assert.equal(isPlacedForm('soul_wall_torch', 'soul_torch'), true);
  assert.equal(isPlacedForm('oak_wall_sign', 'oak_sign'), true);
  assert.equal(isPlacedForm('white_concrete', 'white_concrete_powder'), true);
  assert.equal(isPlacedForm('andesite', 'cobblestone'), false);
});
