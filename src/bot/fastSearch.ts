// Fast block searches over uniform chunk sections.
//
// bot.findBlocks skips a 16×16×16 section when the block isn't in the section's palette, and reads
// all 4096 blocks one by one when the section has no palette. prismarine-chunk stores a uniform
// section (all air above the ground and in the End's void, all stone or deepslate deep down) as a
// SingleValueContainer, which has no palette, so mineflayer reads every block of those too. One
// 160-block search in the End read about seven million blocks and froze the bot for 8 seconds,
// long enough for an enderman to kill it with no reflex running. A one-entry palette is exact for a
// uniform section, so with it those sections are skipped like any other.

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

let installed = false;

export function installFastBlockSearch(): void {
  if (installed) return;
  installed = true;
  let container: { prototype: object } | undefined;
  try {
    container = (require('prismarine-chunk/src/pc/common/PaletteContainer.js') as { SingleValueContainer?: { prototype: object } }).SingleValueContainer;
  } catch {
    return; // another layout of prismarine-chunk: searches stay as they were
  }
  if (!container || Object.getOwnPropertyDescriptor(container.prototype, 'palette')) return;
  Object.defineProperty(container.prototype, 'palette', {
    get(this: { value: number }) {
      return [this.value];
    },
    configurable: true,
  });
}
