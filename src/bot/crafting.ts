// Crafting that stays correct on 1.21.5+/26.x servers.
//
// mineflayer's bot.craft() predicts each click locally and fires the next one before the server
// has answered. On 26.1 the predictions drift (stale stateIds trigger full resyncs mid-sequence),
// so crafts silently produce nothing or leave ingredients stranded in the 2x2 grid. Here every
// click is sent with stateId -1: the server still applies it, then answers with the full window
// state, so each step acts on what the server actually has. Crafting N times is one shift-click
// on the result slot with N items in each grid slot. Slower than predicted clicks by one local
// round trip per click, which is nothing next to walking to a tree.

import { once } from 'node:events';
import type { Bot } from 'mineflayer';
import type { Window } from 'prismarine-windows';
import type { Block } from 'prismarine-block';

export interface CraftRecipe {
  result: { id: number; count: number };
  inShape?: Array<Array<{ id: number; metadata?: number | null }>> | null;
  ingredients?: Array<{ id: number; metadata?: number | null }> | null;
  requiresTable: boolean;
}

const CLICK_TIMEOUT_MS = 5000;
const LEFT = 0;
const RIGHT = 1;
const MODE_CLICK = 0;
const MODE_SHIFT = 1;

interface RawClient {
  write(name: string, params: unknown): void;
}

/** One click, applied by the server, after which the local window matches the server's. */
export async function confirmedClick(bot: Bot, window: Window, slot: number, button: number, mode: number): Promise<void> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), CLICK_TIMEOUT_MS);
  try {
    const synced = once(bot as unknown as NodeJS.EventEmitter, `setWindowItems:${window.id}`, { signal: ac.signal });
    (bot as unknown as { _client: RawClient })._client.write('window_click', {
      windowId: window.id,
      stateId: -1, // never current: the server applies the click, then sends the whole window
      slot,
      mouseButton: button,
      mode,
      changedSlots: [],
      cursorItem: undefined,
    });
    await synced;
  } catch (err) {
    if (ac.signal.aborted) throw new Error(`The server did not answer a click on slot ${slot} (window ${window.id})`);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function gridSize(window: Window): number {
  return window.id === 0 ? 2 : 3;
}

function gridSlots(window: Window): number[] {
  const n = gridSize(window);
  return Array.from({ length: n * n }, (_, i) => i + 1);
}

/** Ingredient id per grid slot for this recipe (shaped recipes keep their shape). */
function layout(recipe: CraftRecipe, size: number): Map<number, { id: number; metadata?: number | null }> {
  const out = new Map<number, { id: number; metadata?: number | null }>();
  if (recipe.inShape) {
    recipe.inShape.forEach((row, y) =>
      row.forEach((ing, x) => {
        if (ing.id !== -1) out.set(1 + x + size * y, ing);
      }),
    );
  } else {
    (recipe.ingredients ?? []).forEach((ing, i) => out.set(1 + i, ing));
  }
  return out;
}

function findSource(window: Window, id: number, metadata: number | null | undefined, exceptSlot?: number) {
  for (let s = window.inventoryStart; s < window.inventoryEnd; s++) {
    const it = window.slots[s];
    if (it && it.type === id && (metadata == null || it.metadata === metadata) && s !== exceptSlot) return it;
  }
  return null;
}

function firstEmpty(window: Window): number | null {
  for (let s = window.inventoryStart; s < window.inventoryEnd; s++) if (!window.slots[s]) return s;
  return null;
}

/** Put whatever the cursor holds back into the inventory. */
async function dropCursor(bot: Bot, window: Window, preferSlot?: number): Promise<void> {
  const held = window.selectedItem;
  if (!held) return;
  const target =
    preferSlot !== undefined && (!window.slots[preferSlot] || window.slots[preferSlot]!.type === held.type)
      ? preferSlot
      : (findSource(window, held.type, null)?.slot ?? firstEmpty(window));
  if (target == null) throw new Error('Inventory is full; cannot put the held item back');
  await confirmedClick(bot, window, target, LEFT, MODE_CLICK);
}

/** Move anything left in the crafting grid (and the cursor) back into the inventory. */
export async function clearGrid(bot: Bot, window: Window): Promise<void> {
  await dropCursor(bot, window);
  for (const s of gridSlots(window)) {
    if (window.slots[s]) await confirmedClick(bot, window, s, LEFT, MODE_SHIFT);
  }
}

async function openTable(bot: Bot, table: Block): Promise<Window> {
  const opened = once(bot as unknown as NodeJS.EventEmitter, 'windowOpen', { signal: AbortSignal.timeout(CLICK_TIMEOUT_MS) }) as Promise<[Window]>;
  await bot.activateBlock(table);
  const [window] = await opened.catch(() => {
    throw new Error('The crafting table did not open');
  });
  if (!String(window.type).startsWith('minecraft:crafting')) {
    bot.closeWindow(window);
    throw new Error(`Expected a crafting table window, got ${window.type}`);
  }
  // Make sure the window contents (sent right after open_window) have arrived.
  await confirmedClick(bot, window, -999, 2, 5).catch(() => undefined);
  return window;
}

/**
 * Craft `recipe` `times` times. With a recipe that needs a table, `table` must be a crafting
 * table block within reach. Returns how many of the result item were added to the inventory.
 */
export async function craftRecipe(
  bot: Bot,
  recipe: CraftRecipe,
  times: number,
  table: Block | null,
  signal?: AbortSignal,
): Promise<number> {
  if (recipe.requiresTable && !table) throw new Error('This recipe needs a crafting table');
  const window = table ? await openTable(bot, table) : bot.inventory;
  const resultId = recipe.result.id;
  const countResult = () =>
    window.slots
      .slice(window.inventoryStart, window.inventoryEnd)
      .reduce((n, it) => (it && it.type === resultId ? n + it.count : n), 0);
  const before = countResult();

  try {
    if (window.id === 0) await confirmedClick(bot, window, -999, 2, 5).catch(() => undefined); // fresh state
    await clearGrid(bot, window);
    const shape = layout(recipe, gridSize(window));
    let remaining = times;
    while (remaining > 0) {
      signal?.throwIfAborted();
      const batch = Math.min(remaining, 64);
      for (const [gridSlot, ing] of shape) {
        let placed = 0;
        while (placed < batch) {
          signal?.throwIfAborted();
          const src = findSource(window, ing.id, ing.metadata);
          if (!src) throw new Error(`Ran out of ${bot.registry.items[ing.id]?.name ?? ing.id} while crafting`);
          const srcSlot = src.slot;
          await confirmedClick(bot, window, srcSlot, LEFT, MODE_CLICK); // pick up the stack
          while (placed < batch && window.selectedItem) {
            await confirmedClick(bot, window, gridSlot, RIGHT, MODE_CLICK); // drop one
            placed++;
          }
          await dropCursor(bot, window, srcSlot);
        }
      }
      const resultItem = window.slots[0];
      if (!resultItem || resultItem.type !== resultId) {
        throw new Error(`The server shows no ${bot.registry.items[resultId]?.name ?? resultId} for this layout`);
      }
      await confirmedClick(bot, window, 0, LEFT, MODE_SHIFT); // craft as many as the grid allows
      remaining -= batch;
    }
  } finally {
    try {
      await clearGrid(bot, window);
    } catch {
      /* best effort; closing a table window returns its grid anyway */
    }
    if (window !== bot.inventory) bot.closeWindow(window);
  }
  return countResult() - before;
}
