// The inventory as a player sees it, for the recordings: the hotbar with hearts, food, armour, air
// and experience over it, and the inventory window (the player in its armour, the armour and offhand
// slots, the bag and the hotbar). This side reads the bot and picks each item's picture from the
// textures prismarine-viewer ships, the same ones the world is drawn with; the page side
// (scripts/timelapse-hud.js) draws it all with the game's own sprites and font.

import fs from 'node:fs';
import path from 'node:path';
import type { Bot } from 'mineflayer';

/**
 * How an item is drawn in a slot. `flat`: one picture (tools, food, a torch, a flower). `cube`: a
 * block, as the game draws one in a slot, a cube seen from above at an angle, with its top, its
 * front on the left and its side on the right (`half`: a slab or a bed, half as high). `shield`: the
 * front of the shield's plate. `none`: no picture known (an item newer than the textures), a label.
 * Paths are under the viewer's textures folder, without `.png`.
 */
export type Icon =
  | { kind: 'flat'; tex: string; tint?: string }
  | { kind: 'cube'; top: string; left: string; right: string; tint?: [string?, string?, string?]; half?: boolean }
  | { kind: 'shield'; tex: string }
  | { kind: 'none'; label: string };

/** One slot: item name, count, and what is left of its durability (0..1) when it is worn at all. */
export interface HudSlot {
  n: string;
  c: number;
  d?: number;
}

export interface HudState {
  /** The player window's slots as mineflayer numbers them: 5-8 armour, 9-35 bag, 36-44 hotbar, 45 offhand. */
  slots: Array<HudSlot | null>;
  /** The hotbar slot in hand, 0..8. */
  sel: number;
  health: number;
  food: number;
  /** Armour points, 0..20, from what is worn. */
  armor: number;
  /** Air, 0..20; 20 is full (no bubbles shown). */
  air: number;
  level: number;
  /** Progress to the next level, 0..1. */
  xp: number;
  /** A picture for each item name in the slots. */
  icons: Record<string, Icon>;
}

/** Armour points of each piece (as the game counts them), by material and slot. */
const ARMOR_POINTS: Record<string, [number, number, number, number]> = {
  leather: [1, 3, 2, 1],
  chainmail: [2, 5, 4, 1],
  iron: [2, 6, 5, 2],
  golden: [2, 5, 3, 1],
  diamond: [3, 8, 6, 3],
  netherite: [3, 8, 6, 3],
};
const PIECES = ['helmet', 'chestplate', 'leggings', 'boots'];

/** Armour points of one worn piece, 0 for anything that is not armour. */
export function armorPoints(name: string | undefined): number {
  if (!name) return 0;
  if (name === 'turtle_helmet') return 2;
  const m = /^(\w+?)_(helmet|chestplate|leggings|boots)$/.exec(name);
  const pts = m ? ARMOR_POINTS[m[1]] : undefined;
  return pts ? pts[PIECES.indexOf(m![2])] : 0;
}

/** Textures as prismarine-viewer ships them: folder of one version, and its block models. */
export class Textures {
  private models: Record<string, { parent?: string; textures?: Record<string, string> }> = {};
  private itemTex = new Map<string, string>();
  private cache = new Map<string, Icon>();
  private files = new Set<string>();

  /** `root` is the version's folder, such as .../public/textures/1.21.4. */
  constructor(readonly root: string) {
    for (const dir of ['items', 'blocks']) {
      try {
        for (const f of fs.readdirSync(path.join(root, dir))) if (f.endsWith('.png')) this.files.add(`${dir}/${f.slice(0, -4)}`);
      } catch {
        /* no textures: every item gets a label */
      }
    }
    try {
      this.models = JSON.parse(fs.readFileSync(path.join(root, 'blocks_models.json'), 'utf8'));
    } catch {
      /* flat pictures only */
    }
    try {
      for (const e of JSON.parse(fs.readFileSync(path.join(root, 'items_textures.json'), 'utf8')) as Array<{ name: string; texture: string | null }>) {
        if (e.texture) this.itemTex.set(e.name, e.texture);
      }
    } catch {
      /* none */
    }
  }

  /** prismarine-viewer's textures for a version, or undefined when the package isn't there. */
  static find(version: string, from = process.cwd()): Textures | undefined {
    const root = path.join(from, 'node_modules', 'prismarine-viewer', 'public', 'textures', version);
    return fs.existsSync(root) ? new Textures(root) : undefined;
  }

  has(tex: string): boolean {
    return this.files.has(tex);
  }

  /** The folder path of a texture name as the models write it ("minecraft:block/oak_log" → "blocks/oak_log"). */
  private file(ref: string | undefined): string | undefined {
    if (!ref || ref.startsWith('#')) return undefined;
    const p = ref.replace(/^minecraft:/, '').replace(/^block\//, 'blocks/').replace(/^items?\//, 'items/');
    return this.files.has(p) ? p : undefined;
  }

  /** The faces of a block model drawn as a cube in a slot, or undefined for a model that is not a box. */
  private cubeOf(name: string): Icon | undefined {
    const model = this.models[name];
    if (!model) return undefined;
    // Its textures with those of its parents (a model names some, its parent the rest).
    const t: Record<string, string> = {};
    let parent: string | undefined = model.parent;
    Object.assign(t, model.textures);
    for (let i = 0; i < 4 && parent; i++) {
      const p = this.models[parent.replace(/^minecraft:/, '').replace(/^block\//, '')];
      if (!p) break;
      for (const [k, v] of Object.entries(p.textures ?? {})) t[k] ??= v;
      parent = p.parent;
    }
    const kind = (model.parent ?? '').replace(/^minecraft:/, '').replace(/^block\//, '');
    if (!/^(cube|cube_all|cube_column|cube_column_horizontal|cube_bottom_top|cube_top|orientable|orientable_with_bottom|orientable_vertical|leaves|block|cube_mirrored_all|cube_all_inner_faces|slab|slab_top|stairs|template_glazed_terracotta)$/.test(kind)) return undefined;
    const ref = (...keys: string[]) => {
      for (const k of keys) {
        const f = this.file(t[k]);
        if (f) return f;
      }
      return undefined;
    };
    const top = ref('up', 'top', 'end', 'all', 'pattern', 'side');
    const left = ref('north', 'front', 'side', 'all', 'pattern', 'end');
    const right = ref('east', 'side', 'all', 'pattern', 'end');
    if (!top || !left || !right) return undefined;
    const tint = TINTED.test(name) ? (name.includes('grass') ? ['#7cbd6b', undefined, undefined] : ['#59ae30', '#59ae30', '#59ae30']) : undefined;
    return { kind: 'cube', top, left, right, ...(tint ? { tint: tint as [string?, string?, string?] } : {}), ...(/slab/.test(kind) ? { half: true } : {}) };
  }

  /** The picture of an item. */
  icon(name: string): Icon {
    const hit = this.cache.get(name);
    if (hit) return hit;
    const icon = this.resolve(name);
    this.cache.set(name, icon);
    return icon;
  }

  private resolve(name: string): Icon {
    const special = SPECIAL[name];
    if (special && this.has(special)) return { kind: 'flat', tex: special };
    if (name === 'shield') return { kind: 'shield', tex: 'entity/shield_base_nopattern' };
    if (name.endsWith('_bed')) {
      const wool = `blocks/${name.replace(/_bed$/, '_wool')}`;
      if (this.has(wool)) return { kind: 'cube', top: wool, left: 'blocks/oak_planks', right: wool, half: true };
    }
    if (this.has(`items/${name}`)) {
      const tint = name.startsWith('leather_') ? '#a06540' : undefined;
      return { kind: 'flat', tex: `items/${name}`, ...(tint ? { tint } : {}) };
    }
    const cube = this.cubeOf(name);
    if (cube) return cube;
    // The items list's own texture, only when it is named for the item: it gives planks for a
    // chest and soul sand for a wither skeleton skull, drawn by the game from other models.
    const own = this.file(this.itemTex.get(name));
    const words = name.split('_');
    if (own && words.some((w) => w.length > 2 && own.split('/').pop()!.split('_').includes(w))) return { kind: 'flat', tex: own, ...(TINTED.test(name) ? { tint: '#59ae30' } : {}) };
    if (this.has(`blocks/${name}`)) return { kind: 'flat', tex: `blocks/${name}` };
    return { kind: 'none', label: name.replace(/_/g, ' ').slice(0, 6) };
  }
}

/** Grey textures the game colours by the biome (grass, leaves, vines). */
const TINTED = /^(grass_block|short_grass|tall_grass|fern|large_fern|vine|oak_leaves|jungle_leaves|acacia_leaves|dark_oak_leaves|mangrove_leaves)$/;

/** Items whose picture has another name (one frame of an animated one). */
const SPECIAL: Record<string, string> = {
  compass: 'items/compass_00',
  recovery_compass: 'items/recovery_compass_00',
  clock: 'items/clock_00',
  crossbow: 'items/crossbow_standby',
};

/** What the hotbar and the inventory window show now. */
export function hudState(bot: Bot, tex: Textures | undefined): HudState {
  const slots: Array<HudSlot | null> = [];
  const icons: Record<string, Icon> = {};
  for (let i = 0; i <= 45; i++) {
    const it = bot.inventory?.slots[i];
    if (!it) {
      slots.push(null);
      continue;
    }
    const slot: HudSlot = { n: it.name, c: it.count };
    const max = it.maxDurability;
    const used = it.durabilityUsed ?? 0;
    if (max && used > 0) slot.d = Math.max(0, (max - used) / max);
    slots.push(slot);
    icons[it.name] ??= tex ? tex.icon(it.name) : { kind: 'none', label: it.name.slice(0, 6) };
  }
  const air = bot.oxygenLevel;
  return {
    slots,
    sel: bot.quickBarSlot ?? 0,
    health: bot.health ?? 0,
    food: bot.food ?? 0,
    armor: Math.min(20, [5, 6, 7, 8].reduce((a, i) => a + armorPoints(bot.inventory?.slots[i]?.name), 0)),
    air: typeof air === 'number' && air >= 0 ? Math.min(20, air) : 20,
    level: bot.experience?.level ?? 0,
    xp: bot.experience?.progress ?? 0,
    icons,
  };
}
