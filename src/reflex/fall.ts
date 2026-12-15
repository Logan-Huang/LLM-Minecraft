// Fall damage: watch every physics tick while airborne. If the drop ahead is big enough to hurt and
// the bot carries a water bucket, look down and pour water just before landing ("water clutch"),
// then scoop it back up. Too time-critical for the 250 ms reflex tick or the control lock.

import type { Bot } from 'mineflayer';
import type { Block } from 'prismarine-block';
import { Vec3 } from 'vec3';
import { isWater } from './senses.js';

export interface FallHooks {
  /** Stop the LLM's action (it was probably the cause, and is now moot). */
  interrupt(reason: string): void;
  /** The bucket is coming out: stop any reflex that is running, as it would take the hand or the look. */
  clutch?(reason: string): void;
  note(text: string): void;
  log(text: string): void;
}

/** Landing on these doesn't hurt (or hurts much less). */
const SOFT = new Set(['water', 'bubble_column', 'slime_block', 'hay_block', 'cobweb', 'powder_snow', 'honey_block', 'scaffolding', 'sweet_berry_bush', 'vine', 'ladder', 'twisting_vines', 'weeping_vines']);
const CLIMBABLE = new Set(['ladder', 'vine', 'scaffolding', 'twisting_vines', 'twisting_vines_plant', 'weeping_vines', 'weeping_vines_plant', 'cave_vines', 'cave_vines_plant']);
/** Fall damage is (distance - 3); only bother above this. */
const CLUTCH_FROM = 5;
/**
 * Eyes are 1.62 above the feet and reach is 4.5, so the floor is in reach from 2.8 blocks up.
 * 'physicsTick' fires before mineflayer sends that tick's position, so the server still has the
 * bot where it was a tick ago when the bucket is used: measure from there.
 */
const POUR_AT = 2.7;

export class FallGuard {
  private peak?: number;
  /** y as of the last position packet (what the server knows). */
  private sentY?: number;
  private falling?: { startHealth: number; peak: number; prepared: boolean; poured?: Vec3; groundTop?: number };
  private enabled = true;
  /** Deaths so far: a fall told of after the bot died is no fall broken. */
  private deaths = 0;
  /** An equip of the bucket under way. */
  private equipping = false;

  constructor(
    private readonly bot: Bot,
    private readonly hooks: FallHooks,
  ) {
    bot.on('physicsTick', () => {
      try {
        this.tick();
      } catch (err) {
        hooks.log(`fall guard error: ${(err as Error).message}`);
      }
    });
    bot.on('death', () => {
      this.deaths++;
      this.falling = undefined;
      this.peak = undefined;
    });
  }

  setEnabled(on: boolean): void {
    this.enabled = on;
  }

  /** Falling now (off the ground, out of water, going down), whether or not the bucket comes out. */
  get airborne(): boolean {
    return this.falling !== undefined;
  }

  /**
   * Falling with the water bucket out (or coming out) and not yet poured: no reflex may start now,
   * as any of them would take the hand or the look. Recording 78's bot, with a full bag, fell 25
   * blocks down its own mine shaft; the code stopped for the fall let the auto-drop reflex start, and
   * the bot hit the floor with no water poured and died.
   */
  get clutching(): boolean {
    return Boolean(this.falling?.prepared && !this.falling.poured);
  }

  private tick(): void {
    const bot = this.bot;
    const e = bot.entity as unknown as { position: Vec3; velocity: Vec3; onGround: boolean; isInWater?: boolean; isInLava?: boolean; isInWeb?: boolean; yaw: number };
    if (!e || bot.health <= 0) return;
    const y = e.position.y;
    const serverY = this.sentY;
    this.sentY = y; // mineflayer sends this position right after the handlers run
    const f0 = this.falling;
    // Pour as soon as the floor is in reach from where the server thinks we are. On the landing tick
    // itself this still works: the bucket packet goes out before the landing position.
    if (f0?.prepared && !f0.poured && f0.groundTop !== undefined && serverY !== undefined && serverY - f0.groundTop <= POUR_AT) {
      if (bot.heldItem?.name === 'water_bucket') {
        void bot.look(e.yaw, -Math.PI / 2, true);
        bot.activateItem();
        f0.poured = new Vec3(Math.floor(e.position.x), Math.round(f0.groundTop), Math.floor(e.position.z));
      }
    }
    const feet = bot.blockAt(e.position.floored());
    const supported = e.onGround || e.isInWater || e.isInLava || e.isInWeb || (feet && CLIMBABLE.has(feet.name));
    if (supported) {
      if (this.falling) this.landed(this.falling);
      this.falling = undefined;
      this.peak = y;
      return;
    }
    this.peak = Math.max(this.peak ?? y, y);
    if (e.velocity.y > -0.25) return; // still rising or barely falling
    if (!this.falling) this.falling = { startHealth: bot.health, peak: this.peak, prepared: false };
    this.falling.peak = this.peak;
    if (!this.enabled || this.falling.poured) return;

    const ground = groundBelow(bot, e.position, 48);
    if (!ground) return;
    const total = this.peak - ground.top;
    if (total < CLUTCH_FROM || SOFT.has(ground.block.name) || isWater(ground.block)) return;
    // Water boils away the moment it is poured in the Nether: nothing to break a fall with there.
    if (/nether/.test(String(bot.game?.dimension ?? ''))) return;
    const bucket = bot.inventory.items().find((i) => i.name === 'water_bucket');
    if (!bucket && bot.heldItem?.name !== 'water_bucket') return;

    this.falling.groundTop = ground.top;
    if (!this.falling.prepared) {
      this.falling.prepared = true;
      const why = `falling about ${Math.round(total)} blocks`;
      this.hooks.interrupt(why);
      this.hooks.clutch?.(why);
      this.equipBucket();
      void bot.look(e.yaw, -Math.PI / 2, true);
    } else this.equipBucket();
  }

  /** The bucket into the hand, again if something else took the hand since (one equip at a time). */
  private equipBucket(): void {
    const bot = this.bot;
    if (this.equipping || bot.heldItem?.name === 'water_bucket') return;
    const bucket = bot.inventory.items().find((i) => i.name === 'water_bucket');
    if (!bucket) return;
    this.equipping = true;
    void bot
      .equip(bucket, 'hand')
      .catch(() => {})
      .finally(() => (this.equipping = false));
  }

  private landed(f: { startHealth: number; peak: number; poured?: Vec3 }): void {
    const bot = this.bot;
    const dist = Math.round(f.peak - bot.entity.position.y);
    if (dist < 4 && !f.poured) return;
    const poured = f.poured;
    const deaths = this.deaths;
    setTimeout(() => {
      // Died of it (the death is told of on its own): a test bot that fell 31 blocks to its death in
      // the Nether was told it had poured the bucket and lost 0 health, its health read after the respawn.
      if (this.deaths !== deaths || bot.health <= 0) return;
      const lost = Math.max(0, Math.round(f.startHealth - bot.health));
      if (poured) {
        // Scoop the water back up so the bucket isn't wasted.
        if (bot.heldItem?.name === 'bucket') {
          void bot
            .look(bot.entity.yaw, -Math.PI / 2, true)
            .then(() => bot.activateItem())
            .catch(() => {});
        }
        const text = `Fell ${dist} blocks; poured the water bucket to break the fall (lost ${lost} health, health ${Math.round(bot.health)}/20).`;
        this.hooks.log(text);
        this.hooks.note(text);
      } else if (lost > 0) {
        const text = `Fell ${dist} blocks and took ${lost} damage (health ${Math.round(bot.health)}/20).` + (dist >= 8 ? ' A water bucket would let the reflexes break falls like this.' : '');
        this.hooks.log(text);
        this.hooks.note(text);
      }
    }, 400);
  }
}

/** First block below `pos` that the bot would land on, and the height of its top. */
export function groundBelow(bot: Bot, pos: Vec3, maxDepth: number): { block: Block; top: number } | undefined {
  const start = pos.floored();
  for (let dy = 0; dy <= maxDepth; dy++) {
    const b = bot.blockAt(new Vec3(start.x, start.y - dy, start.z));
    if (!b) return undefined;
    if (isWater(b) || SOFT.has(b.name)) return { block: b, top: b.position.y + 1 };
    if (b.boundingBox === 'block') {
      const shapes = (b as unknown as { shapes?: number[][] }).shapes;
      const top = shapes?.length ? Math.max(...shapes.map((s) => s[4]!)) : 1;
      if (b.position.y + top <= pos.y + 0.01) return { block: b, top: b.position.y + top };
    }
  }
  return undefined;
}
