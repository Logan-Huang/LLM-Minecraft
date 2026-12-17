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
import type { Item } from 'prismarine-item';
import { log } from '../log/logger.js';
import { junk } from './housekeeping.js';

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
/** The slot number of a click outside the window: it throws out what the cursor holds. */
const OUTSIDE = -999;
const MODE_THROW = 4; // the drop key over a slot; with button 1, the whole stack

interface RawClient {
  write(name: string, params: unknown): void;
}

/**
 * A container window still open (a furnace or table left open when an action was cut short, or one
 * opened by putting a block against it): while the server has it open, it ignores every click in
 * the player's own inventory. Close it first. Returns its type, if there was one.
 */
export function closeStrayWindow(bot: Bot): string | undefined {
  const w = bot.currentWindow as Window | null | undefined;
  if (!w || w.id === 0) return undefined;
  log.debug(`closing a ${w.type} window left open (id ${w.id})`);
  bot.closeWindow(w);
  return String(w.type);
}

/**
 * One click, applied by the server, after which the local window matches the server's. A click in
 * the inventory that gets no answer is tried once more after closing whatever the server may have
 * open: recording 45 failed makeIronArmor three turns running on "The server did not answer a click
 * on slot 18 (window 0)".
 */
export async function confirmedClick(bot: Bot, window: Window, slot: number, button: number, mode: number): Promise<void> {
  if (window.id !== 0) return clickOnce(bot, window, slot, button, mode);
  closeStrayWindow(bot);
  try {
    await clickOnce(bot, window, slot, button, mode);
  } catch (err) {
    if (!/did not answer/.test((err as Error).message)) throw err;
    log.warn(`no answer to a click on inventory slot ${slot}: closing any container the server has open and clicking again`);
    (bot as unknown as { _client: RawClient })._client.write('close_window', { windowId: 0 });
    await clickOnce(bot, window, slot, button, mode);
  }
}

async function clickOnce(bot: Bot, window: Window, slot: number, button: number, mode: number): Promise<void> {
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

/**
 * Whether a recipe for `result` takes any planks where its data names one kind: a shield, a crafting
 * table, sticks, a chest, wooden tools and a bed take any mix of planks in the game; a door, a boat,
 * a sign or stairs take the planks of their own wood. (minecraft-data lists one recipe per kind of
 * planks, so 4 oak and 2 birch planks looked like no shield: recording 34 failed on "2 more
 * oak_planks (need 6, have 4)" twice.)
 */
export function anyPlanks(result: string, planks: string): boolean {
  if (!planks.endsWith('_planks')) return false;
  const wood = planks.slice(0, -'_planks'.length);
  return !result.startsWith(`${wood}_`);
}

/**
 * How many of a recipe's planks may be any kind, and whether the inventory then has all it takes
 * `times` over: the other ingredients counted as they are, the planks pooled across kinds.
 */
export function enoughWithAnyPlanks(
  recipe: { result: { id: number }; delta: Array<{ id: number; count: number }> },
  times: number,
  nameOf: (id: number) => string,
  held: Array<{ name: string; count: number }>,
): boolean {
  const result = nameOf(recipe.result.id);
  const count = (pred: (n: string) => boolean) => held.reduce((n, i) => (pred(i.name) ? n + i.count : n), 0);
  let planks = 0;
  let pooled = false;
  for (const d of recipe.delta) {
    if (d.count >= 0) continue;
    const name = nameOf(d.id);
    const need = -d.count * times;
    if (anyPlanks(result, name)) {
      planks += need;
      pooled = true;
    } else if (count((n) => n === name) < need) return false;
  }
  return pooled && count((n) => n.endsWith('_planks')) >= planks;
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

/**
 * Put whatever the cursor holds back into the inventory, on a stack of its kind with room or in an
 * empty slot (a full stack of its kind takes none of it, and the click left it on the cursor). With
 * no room at all, a junk stack in the bag is thrown out from the window to make a slot, as a player
 * presses the drop key over the cobblestone; with no junk either, what the cursor holds is thrown out
 * of the window (a click outside it), as mineflayer's own put-back does.
 * Side run 15's bot, deep down with a full bag, had a stack on the cursor (how it got there is not
 * known): its stone pickaxe was not made, and four turns after, in three seconds, failed at once on
 * "Inventory is full; cannot put the held item back", until a climb used up blocks and made room.
 */
async function dropCursor(bot: Bot, window: Window, preferSlot?: number): Promise<void> {
  const held = window.selectedItem;
  if (!held) return;
  const takes = (it: Item | null | undefined) => !it || (it.type === held.type && it.count < it.stackSize);
  let target: number | null = preferSlot !== undefined && takes(window.slots[preferSlot]) ? preferSlot : null;
  for (let s = window.inventoryStart; target == null && s < window.inventoryEnd; s++) {
    if (window.slots[s] && takes(window.slots[s])) target = s;
  }
  target ??= firstEmpty(window);
  if (target == null) {
    const spare = junk(bot, true);
    let worst: { slot: number; name: string; count: number } | undefined;
    if (!spare.some((j) => j.name === held.name)) {
      for (let s = window.inventoryStart; s < window.inventoryEnd; s++) {
        const it = window.slots[s];
        const may = it && spare.find((j) => j.name === it.name);
        if (it && may && it.count <= may.count && (!worst || it.count < worst.count)) worst = { slot: s, name: it.name, count: it.count };
      }
    }
    if (!worst) {
      log.warn(`no room in the bag for the ${held.count} ${held.name} on the cursor: thrown out of the window`);
      await confirmedClick(bot, window, OUTSIDE, LEFT, MODE_CLICK);
      return;
    }
    log.warn(`no room in the bag for the ${held.count} ${held.name} on the cursor: ${worst.count} ${worst.name} thrown out to make a slot`);
    await confirmedClick(bot, window, worst.slot, RIGHT, MODE_THROW);
    target = worst.slot;
  }
  await confirmedClick(bot, window, target, LEFT, MODE_CLICK);
}

/** Move anything left in the crafting grid (and the cursor) back into the inventory. */
export async function clearGrid(bot: Bot, window: Window): Promise<void> {
  await dropCursor(bot, window);
  for (const s of gridSlots(window)) {
    if (window.slots[s]) await confirmedClick(bot, window, s, LEFT, MODE_SHIFT);
  }
}

/**
 * A full bag with the ingredients in the grid: a junk stack thrown out from the window, as a player
 * at a table presses the drop key over one, and the result taken straight after, in the slot freed.
 * The thrown stack can't be picked up for 2 s, and with the bag full again it stays where it lies.
 * Dropped before the table opened, it is back in the bag before the last ingredient is in the grid:
 * recording 77's bot, in a pocket it had mined out of the gold ore by the bedrock (no hole to dig for
 * junk, no room to throw it clear), had 9 redstone to give up and 6 gold ingots, and its golden
 * helmet "produced nothing: no free slot" 5 turns running; dropped at its feet first, the helmet was
 * made in 1 of 3 tries on a test server.
 */
async function roomForResult(bot: Bot, window: Window, result: { type: number; count: number; stackSize: number }, room: Array<{ name: string; count: number }>): Promise<void> {
  if (!room.length) return;
  const inv = window.slots.slice(window.inventoryStart, window.inventoryEnd);
  if (inv.some((it) => !it || (it.type === result.type && it.count + result.count <= it.stackSize))) return;
  let best: { slot: number; name: string; count: number } | undefined;
  inv.forEach((it, i) => {
    const may = it && room.find((r) => r.name === it.name);
    if (it && may && it.count <= may.count && (!best || it.count < best.count)) best = { slot: window.inventoryStart + i, name: it.name, count: it.count };
  });
  if (!best) return;
  const { slot, name, count } = best;
  await confirmedClick(bot, window, slot, RIGHT, MODE_THROW);
  const r = room.find((x) => x.name === name)!;
  r.count -= count;
  log.debug(`craft: threw ${count} ${name} out of the ${window.id === 0 ? 'inventory' : 'table'} window to make room for ${bot.registry.items[result.type]?.name ?? result.type}`);
}

async function openTable(bot: Bot, table: Block): Promise<Window> {
  const open = async (): Promise<Window | undefined> => {
    const opened = once(bot as unknown as NodeJS.EventEmitter, 'windowOpen', { signal: AbortSignal.timeout(CLICK_TIMEOUT_MS) }) as Promise<[Window]>;
    await bot.activateBlock(table);
    return opened.then(([w]) => w).catch(() => undefined);
  };
  // Once more if it stays shut, as a player clicks again: in 3 of 12 sealed recovery checks the table
  // did not open for the stone pickaxe, and did for the wooden one tried straight after.
  const window = (await open()) ?? (bot.blockAt(table.position)?.name === 'crafting_table' ? await open() : undefined);
  if (!window) throw new Error('The crafting table did not open');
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
  /** Planks of any kind where the recipe names one (see anyPlanks). */
  mixPlanks = false,
  /**
   * Junk that may be thrown out of the window (name, and how many of it may go) when the result has
   * no slot to go to: see roomForResult.
   */
  room: Array<{ name: string; count: number }> = [],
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
          let src = findSource(window, ing.id, ing.metadata);
          const ingName = bot.registry.items[ing.id]?.name ?? '';
          if (!src && mixPlanks && anyPlanks(bot.registry.items[resultId]?.name ?? '', ingName)) {
            for (const other of Object.values(bot.registry.itemsByName)) {
              if (other.name.endsWith('_planks') && (src = findSource(window, other.id, null))) break;
            }
          }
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
      await roomForResult(bot, window, resultItem, room);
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
