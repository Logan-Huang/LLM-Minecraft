import type { Vec3 } from 'vec3';

/**
 * Lava about to run into the cell where the bot would stand: a lava source straight beside its feet
 * or its head (a source spreads into the air at its own level), or lava over its head. Such a cell is
 * air only for the moment after the bot has dug it out or scooped the lava from it. Recording 63's bot
 * filled its bucket from a source at the edge of a lava lake, took the empty cell for the place to
 * stand while it cast obsidian, dropped into it, and the lake ran back in: dead, with its diamond
 * pickaxe and all its gear.
 */
export function lavaRunsIn(blockAt: (p: Vec3) => { name: string; metadata?: number } | null | undefined, feet: Vec3): boolean {
  if (blockAt(feet.offset(0, 2, 0))?.name === 'lava') return true;
  for (const dy of [0, 1]) {
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const b = blockAt(feet.offset(dx, dy, dz));
      if (b?.name === 'lava' && (b.metadata ?? 0) === 0) return true;
    }
  }
  return false;
}
