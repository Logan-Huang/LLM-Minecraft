/**
 * Hit a ghast's fireball back at it, as a player does: a fireball struck with the hand or a sword
 * flies off the way the player is looking, and one that hits the ghast that shot it kills it.
 *
 * The server updates a fireball's position only now and then (vanilla tracks one every 10 ticks),
 * and one crosses 6 blocks in four or five ticks near the end of a 25-block flight, so where it is
 * between those updates comes from how it flies: in a straight line, starting at 0.1 blocks a tick, each tick
 * 0.1 faster and then 5% slower (towards 1.9). Each tick, when the fireball is within reach and
 * coming at the bot, look at the ghast and strike it. The look is sent at the end of the physics
 * tick, so the strike goes out just after it.
 */
import type { Bot } from 'mineflayer';
import type { Entity } from 'prismarine-entity';
import { Vec3 } from 'vec3';

/** How far a fireball has flown n ticks after it was shot (blocks). */
const FLOWN: number[] = (() => {
  const out = [0];
  let v = 0.1;
  for (let n = 1; n <= 400; n++) {
    out.push(out[n - 1]! + v);
    v = (v + 0.1) * 0.95;
  }
  return out;
})();
const flown = (ticks: number): number => {
  const n = Math.max(0, Math.min(399, ticks));
  const i = Math.floor(n);
  return FLOWN[i]! + (FLOWN[i + 1]! - FLOWN[i]!) * (n - i);
};

interface Track {
  e: Entity;
  owner?: Entity;
  /** When it was shot (ms), going by when the spawn packet came. */
  born: number;
  /** Where it was at the last update, and when (ms). */
  at: Vec3;
  atTime: number;
  first: Vec3;
  dir?: Vec3;
  struck?: number;
  /** Seen flying off another way after the strike, and at what. */
  ours?: boolean;
  aimAt?: Entity;
}

/** Eye height of a standing player. */
const EYE = 1.62;
/** Strike once the fireball's middle is this close to the eye (the server takes up to 6). */
export const STRIKE_AT = 4.5;

export class FireballGuard {
  enabled = true;
  /** Fireballs struck, and those seen to fly off another way after it. */
  struck = 0;
  turned = 0;
  /** Ghasts dead within 5 s of a fireball sent back at them. */
  kills = 0;
  private readonly tracks = new Map<number, Track>();

  constructor(
    private readonly bot: Bot,
    private readonly note: (t: string) => void = () => {},
  ) {
    const client = (bot as unknown as { _client?: { on: (ev: string, f: (p: { entityId: number; objectData?: number }) => void) => void } })._client;
    client?.on('spawn_entity', (p) => {
      const e = bot.entities[p.entityId];
      if (!e || e.name !== 'fireball') return;
      this.tracks.set(e.id, { e, owner: p.objectData ? bot.entities[p.objectData] : undefined, born: Date.now(), at: e.position.clone(), atTime: Date.now(), first: e.position.clone() });
    });
    bot.on('entityMoved', (e: Entity) => {
      const t = this.tracks.get(e.id);
      if (!t) return;
      // Its heading since the last update: back the other way after a strike is ours now.
      const step = e.position.minus(t.at);
      if (t.struck && !t.ours && t.dir && step.norm() > 0.3 && step.normalize().dot(t.dir) < 0) {
        t.ours = true;
        this.turned++;
        const h = step.normalize();
        this.note(`fireball ${e.id} turned after the strike (heading ${h.x.toFixed(2)},${h.y.toFixed(2)},${h.z.toFixed(2)})`);
      }
      const moved = e.position.minus(t.first);
      if (!t.struck && moved.norm() > 0.5) t.dir = moved.normalize();
      t.at = e.position.clone();
      t.atTime = Date.now();
    });
    // Kept a while after it goes (an explosion), to credit the ghast's death to it.
    bot.on('entityGone', (e: Entity) => {
      const t = this.tracks.get(e.id);
      if (!t?.struck) this.tracks.delete(e.id);
    });
    bot.on('entityDead', (e: Entity) => {
      if (e.name !== 'ghast') return;
      for (const t of this.tracks.values()) {
        // Struck back at it, whether or not an update showed it turn before it hit.
        if (t.aimAt === e && t.struck && Date.now() - t.struck < 5000) {
          this.kills++;
          this.tracks.delete(t.e.id);
          this.note(`the ghast ${e.id} died ${((Date.now() - t.struck) / 1000).toFixed(1)} s after its fireball was struck back at it`);
          return;
        }
      }
    });
    bot.on('physicsTick', () => this.tick());
  }

  /** Where the fireball is now, by its flight since the last update. */
  private where(t: Track, now: number): Vec3 {
    if (!t.dir) return t.at;
    const ageThen = (t.atTime - t.born) / 50;
    const ageNow = (now - t.born) / 50;
    return t.at.plus(t.dir.scaled(flown(ageNow) - flown(ageThen)));
  }

  private tick(): void {
    if (!this.enabled || !this.tracks.size || !this.bot.entity) return;
    const now = Date.now();
    const eye = this.bot.entity.position.offset(0, EYE, 0);
    for (const t of this.tracks.values()) {
      if ((!t.e.isValid && !t.struck) || now - t.born > 15_000 || (t.struck && now - t.struck > 6000)) {
        this.tracks.delete(t.e.id);
        continue;
      }
      if (t.ours || !t.e.isValid || (t.struck && now - t.struck < 400)) continue;
      const dir = t.dir ?? (t.e.velocity.norm() > 0 ? t.e.velocity.normalize() : undefined);
      if (!dir) continue;
      t.dir ??= dir;
      const p = this.where(t, now);
      const toEye = eye.minus(p);
      const along = toEye.dot(dir);
      // Going away, or passing wide.
      if (along < -0.5) continue;
      const wide = toEye.minus(dir.scaled(along)).norm();
      if (wide > 3.5) continue;
      if (toEye.norm() > STRIKE_AT) continue;
      // Send it back at the one that shot it (or the nearest ghast back along its line).
      const owner = t.owner?.isValid ? t.owner : this.shooter(p, dir);
      const aim = owner ? owner.position.offset(0, (owner.height ?? 4) / 2, 0) : p.minus(dir.scaled(20));
      // Struck, it flies off from where it is along the look: so the look is from there (a tick on,
      // when the strike lands) to the ghast, not from the eye.
      const look = aim.minus(this.where(t, now + 50));
      t.aimAt = owner;
      const yaw = Math.atan2(-look.x, -look.z);
      const pitch = Math.atan2(look.y, Math.hypot(look.x, look.z));
      void this.bot.look(yaw, pitch, true);
      t.struck = now;
      this.struck++;
      const e = t.e;
      // After the look goes out at the end of this tick.
      queueMicrotask(() => {
        if (e.isValid) this.bot.attack(e);
      });
      this.note(`struck fireball ${e.id} ${toEye.norm().toFixed(1)} blocks off, back at ${owner ? `the ghast ${owner.position.distanceTo(eye).toFixed(0)} blocks off` : 'where it came from'}`);
    }
  }

  private shooter(p: Vec3, dir: Vec3): Entity | undefined {
    let best: Entity | undefined;
    let bestCos = 0.9;
    for (const e of Object.values(this.bot.entities)) {
      if (e.name !== 'ghast') continue;
      const v = e.position.offset(0, 2, 0).minus(p);
      const cos = -v.dot(dir) / (v.norm() || 1);
      if (cos > bestCos) {
        bestCos = cos;
        best = e;
      }
    }
    return best;
  }
}
