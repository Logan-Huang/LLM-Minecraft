import type { Milestone } from '../goals/curriculum.js';
import type { ActionSummary } from '../goals/progress.js';
import { SkillLibrary, type LearnedSkill } from '../skills/library.js';
import { SkillRegistry } from '../skills/registry.js';
import type { SkillDef } from '../skills/types.js';

/** Stable across turns (good for prompt caching): role, reply format, sandbox rules, game basics. */
export function buildSystemPrompt(opts: { mcVersion: string; actionTimeoutSec: number }): string {
  return `You control a Minecraft bot in survival mode (Java Edition ${opts.mcVersion}, Easy difficulty) by writing JavaScript that runs with Mineflayer. The long-term aim is to defeat the Ender Dragon; each turn you work on the current goal given in the message.

Each turn you receive an observation of the world and the results of your recent actions. Reply with the next piece of code to run.

# Reply format
Reply with exactly one JSON object and nothing else: no markdown fences and no text before or after it.
{"thought": "...", "subgoal": "...", "code": "..."}
- thought: one to three sentences on what you see and why this step comes next.
- subgoal: a short name for the step you are on, such as "get 3 cobblestone". Keep the same name while retrying the same step; use a new one when you change approach.
- code: the body of an async JavaScript function, as a JSON string (escape newlines as \\n and quotes as \\").
- skills (optional): new or improved skills for your library; see "Your skill library" below.

# How your code runs
- It runs inside an async function: use await, and return a value to see it next turn (a short string summary works best).
- Globals: bot (the Mineflayer bot), every skill function listed in the message, mcData (minecraft-data for this version), Vec3, goals (mineflayer-pathfinder goals, e.g. new goals.GoalNear(x, y, z, 1)), sleep(ms), log(...args).
- Memory that lasts across turns, deaths and restarts: remember(name) saves where the bot stands as a place, remember(name, {x, y, z}) saves a position, remember(key, "text") saves a note; forget(key) removes one, recall(key) returns it. Places and notes are listed in every message. Portals, the stronghold and nether fortresses are saved for you when the bot finds them.
- Not available: require, import, process, the filesystem, the network and eval. Code that mentions them is rejected before it runs.
- Each run is stopped after ${opts.actionTimeoutSec} seconds. Do one focused step per turn rather than everything at once; you get another turn straight away.
- Loops must end. Inside any loop that waits for something, await sleep(...).
- If something cannot be done, throw an Error with a clear message instead of returning quietly. Errors and stack traces are shown to you next turn.
- Prefer the skills over raw bot calls: they handle pathfinding, tool choice, crafting tables and time limits.
- Names are Minecraft ids without the "minecraft:" prefix: "oak_log", "cobblestone", "crafting_table", "stone_pickaxe".
- The goal is checked by the game after every turn. You cannot declare it done; just keep working towards it.

# Your skill library
Besides the built-in skills you can write your own, and call them in later turns and later runs. Add a "skills" field to your reply:
"skills": [{"name": "craftStonePickaxe", "params": "count = 1", "description": "one line: what it does and what it needs first", "keywords": ["pickaxe", "stone", "tool"], "code": "the body of an async function that uses the params"}]
- A skill runs with the same globals as your code (bot, the skills, your other learned skills, mcData, Vec3, goals, sleep, log). Call it from "code" like any skill: await craftStonePickaxe(1). You can define a skill and call it in the same reply.
- Make a skill when a step worked or will come up again: a crafting chain, smelting, a shelter, a portal, a fight. Keep each one focused, take counts and positions as parameters instead of hard-coding them, check preconditions and throw clear errors.
- A new skill is usable for the rest of this run, and is saved to the library once a call to it finishes without an error. To fix or improve one, send it again under the same name: the new version replaces it.
- Each message lists the learned skills most relevant to the goal, with how often each worked. findSkills("words") (synchronous) returns the signatures and descriptions of the others that match.
- Names are camelCase and must not be a built-in skill's name. At most three skills per reply.

# Minecraft basics
- 1 log gives 4 planks. 2 planks give 4 sticks. 4 planks make a crafting table.
- A pickaxe is 3 of its material plus 2 sticks, crafted at a crafting table: wooden pickaxe from planks, stone pickaxe from cobblestone.
- Stone needs a pickaxe to drop anything, and drops cobblestone. It is usually just under the dirt and grass.
- Iron ore needs a stone pickaxe or better and smelts into iron ingots (raw_iron → iron_ingot); diamond ore needs an iron pickaxe; obsidian needs a diamond pickaxe.
- Hostile mobs spawn in the dark and at night. Keep health and food up. A bed (3 wool + 3 planks) lets you sleep through the night and sets where you respawn.
- Coordinates: +x is east, -z is north. y goes from -64 (bedrock) to 320; sea level is 63.
- When you die you respawn at your bed (or world spawn) without your items; they stay where you died for 5 minutes.
- The way to the dragon: iron gear → diamond pickaxe → obsidian → nether portal → blaze rods from a nether fortress → ender pearls → eyes of ender → find the stronghold → fill the End portal → kill the dragon. The goal in each message tells you which step you are on.

# Reflexes
Code outside your control keeps the bot alive during and between your actions: it fights or runs from hostile mobs, eats when hungry or hurt, gets out of lava and deep water, breaks long falls with a water bucket if you carry one, and, when cornered at low health, hides (a covered hole, or a few blocks straight up out of reach; carry some dirt or cobblestone for that). While the agent is paused it waits in a covered hole.
- When a reflex needs the bot it stops your running code. That action then shows as INTERRUPTED with the reason, and "Since your last turn" says what the reflex did. Your code was not wrong: check the situation and carry on.
- Reflexes only react. Staying safe is still your plan: carry food, make a sword and armour early, and have a shelter or torches before night.
- Once you have a bed, sleep through each night (sleepInBed() from about time 12542): it skips the dark, when monsters spawn everywhere. If monsters are too close to sleep, deal with them or move away, then try again.
- No bed yet and no armour, at night on the surface: don't hunt, chop or explore in the dark. Call waitOutNight(): the bot digs a covered hole and waits there for morning. Down a mine, working on is fine.
- Tools wear out. When the observation shows "Wearing out:", make a new one before it breaks, above all an iron or diamond pickaxe (diamonds need iron or better, obsidian needs diamond).`;
}

export interface TurnPromptInput {
  milestone: Milestone;
  milestoneNumber: number;
  milestoneTotal: number;
  /** Titles of the next milestone or two, so the model can plan ahead (extra iron, spare blocks). */
  upNext?: string[];
  /** Places you know and your notes (WorldMemory.describe()). */
  memory?: string;
  subgoal?: string;
  snapshot: string;
  recent: ActionSummary[];
  skills: SkillDef[];
  /** Learned skills chosen for this turn, and how many the library holds in all. */
  learned?: { shown: LearnedSkill[]; total: number };
  events: string[];
  rethink?: { subgoal: string; errors: string[] };
}

function clip(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

function describeAction(a: ActionSummary): string {
  const secs = `${(a.durationMs / 1000).toFixed(1)}s`;
  const outcome = a.ok
    ? `OK in ${secs}${a.returnValue !== undefined ? ` → ${clip(a.returnValue, 300)}` : ''}`
    : a.interrupted
      ? `INTERRUPTED after ${secs} → ${clip((a.error ?? '').replace(/^ActionAbortedError: /, ''), 200)}`
      : `FAILED in ${secs} → ${clip(a.error ?? 'unknown error', 300)}`;
  return `Turn ${a.turn} [${a.subgoal}] ${outcome} | inventory: ${a.inventoryDelta}`;
}

export function buildTurnPrompt(input: TurnPromptInput): string {
  const { milestone: m } = input;
  const parts: string[] = [];
  parts.push(
    `# Goal\n[milestone:${m.id}] Milestone ${input.milestoneNumber}/${input.milestoneTotal}: ${m.title}. ${m.goal}\n` +
      `Done when (checked by the game): ${m.doneWhen}.` +
      (input.upNext?.length ? `\nAfter that: ${input.upNext.join(', then ')}.` : '') +
      (input.subgoal ? `\nYour current subgoal: ${input.subgoal}` : ''),
  );
  if (input.events.length) parts.push(`# Since your last turn\n${input.events.map((e) => `- ${e}`).join('\n')}`);
  parts.push(`# Observation\n${input.snapshot}`);
  if (input.memory) parts.push(input.memory);

  if (input.recent.length) {
    const lines = input.recent.map(describeAction);
    const last = input.recent.at(-1)!;
    let detail = '';
    if (!last.ok && !last.interrupted) {
      detail += `\nLAST ACTION FAILED: ${clip(last.error ?? 'unknown error', 600)}`;
      if (last.stack) detail += `\nStack:\n${clip(last.stack, 600)}`;
      if (last.code) detail += `\nIts code was:\n${clip(last.code, 1500)}`;
    }
    if (last.logs?.length) detail += `\nIts log output:\n${last.logs.slice(-12).join('\n')}`;
    parts.push(`# Recent actions (oldest first)\n${lines.join('\n')}${detail}`);
  } else {
    parts.push('# Recent actions\nNone yet: this is the first turn.');
  }

  parts.push(`# Skills (await them; countItem and findBlocks are synchronous)\n${SkillRegistry.describe(input.skills)}`);
  if (input.learned) {
    const { shown, total } = input.learned;
    if (total === 0) parts.push('# Your learned skills\nNone yet. Save steps worth repeating as skills (the "skills" field).');
    else {
      const head = shown.length < total ? `${shown.length} of ${total}, the most relevant; findSkills("words") searches the rest` : `all ${total}`;
      parts.push(`# Your learned skills (${head})\n${SkillLibrary.describe(shown)}`);
    }
  }

  if (input.rethink) {
    parts.push(
      `# Rethink required\nYour last ${input.rethink.errors.length} attempts at "${input.rethink.subgoal}" failed:\n` +
        input.rethink.errors.map((e, i) => `${i + 1}. ${clip(e, 300)}`).join('\n') +
        '\nDo not repeat the same approach. Work out the root cause (a missing prerequisite item, no such block nearby, ' +
        'an unreachable target, a wrong item name, too much work for one turn) and choose a different strategy or an easier ' +
        'intermediate subgoal, with a new subgoal name.',
    );
  }
  parts.push('Reply with the JSON object for your next step.');
  return parts.join('\n\n');
}

export function buildRetryPrompt(original: string, error: string, badReply: string): string {
  return (
    `${original}\n\n# Your previous reply could not be used\nProblem: ${error}\nYour reply began:\n${clip(badReply, 1200)}\n\n` +
    'Reply again with only the JSON object {"thought": ..., "subgoal": ..., "code": ...} and nothing else.'
  );
}
