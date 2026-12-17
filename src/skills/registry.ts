import { ADVANCED_SKILLS } from './advanced.js';
import { BASE_SKILLS } from './base.js';
import { checkAbort } from './helpers.js';
import { PROGRESSION_SKILLS } from './progression.js';
import { END_SKILLS } from './end.js';
import { ENDGAME_SKILLS } from './endgame.js';
import { NETHER_SKILLS } from './nether.js';
import { RANGED_SKILLS } from './ranged.js';
import { SURVIVAL_SKILLS } from './survival.js';
import { SPAWNER_SKILLS } from './spawners.js';
import { BARTER_SKILLS } from './barter.js';
import type { SkillContext, SkillDef } from './types.js';

export class SkillRegistry {
  private readonly skills = new Map<string, SkillDef>();

  constructor(defs: SkillDef[] = [...BASE_SKILLS, ...ADVANCED_SKILLS, ...PROGRESSION_SKILLS, ...NETHER_SKILLS, ...ENDGAME_SKILLS, ...END_SKILLS, ...SURVIVAL_SKILLS, ...RANGED_SKILLS, ...SPAWNER_SKILLS, ...BARTER_SKILLS]) {
    for (const d of defs) this.add(d);
  }

  add(def: SkillDef): void {
    this.skills.set(def.name, def);
  }

  get(name: string): SkillDef | undefined {
    return this.skills.get(name);
  }

  all(): SkillDef[] {
    return [...this.skills.values()];
  }

  /** Skills to list in this turn's prompt. Base skills are always included. */
  forPrompt(): SkillDef[] {
    return this.all();
  }

  static describe(defs: SkillDef[]): string {
    return defs.map((d) => `- ${d.signature} — ${d.description}`).join('\n');
  }

  /** Functions exposed to sandboxed code, each bound to this action's context. */
  /** Skills keep their own sync/async shape: countItem() returns a number, mineBlock() a Promise. */
  bind(ctx: SkillContext): Record<string, (...args: unknown[]) => unknown> {
    const out: Record<string, (...args: unknown[]) => unknown> = {};
    for (const def of this.skills.values()) {
      out[def.name] = (...args: unknown[]) => {
        checkAbort(ctx);
        return def.run(ctx, ...args);
      };
    }
    return out;
  }
}
