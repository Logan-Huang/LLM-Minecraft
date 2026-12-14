// Wires config, provider, bot, viewer and agent together. Used by src/index.ts and the integration test.

import path from 'node:path';
import type { Bot } from 'mineflayer';
import { Agent, type RunOutcome } from './agent/loop.js';
import { createAgentBot } from './bot/createBot.js';
import { assertSubscriptionAuth, ConfigError, type Config } from './config.js';
import { curriculumUntil, customGoalMilestone } from './goals/curriculum.js';
import { ProgressStore, type ProgressState } from './goals/progress.js';
import { createProvider, type LLMProvider } from './llm/index.js';
import { Reflexes } from './reflex/index.js';
import { log } from './log/logger.js';
import { TurnLog } from './log/turnLog.js';
import { SkillRegistry } from './skills/registry.js';
import { SkillLibrary } from './skills/library.js';
import { startViewer, type ViewerHandle } from './viewer/index.js';

export interface RunAgentOptions {
  /** Use this provider instead of the one named in config (tests). */
  provider?: LLMProvider;
  /** Register SIGINT handling (the CLI does; tests don't). */
  handleSignals?: boolean;
  /** Called once the bot has spawned, before the first turn (tests use it to teleport). */
  onSpawn?: (bot: Bot) => Promise<void> | void;
  /** Called with the agent and reflexes before the first turn (tests use it to watch); awaited. */
  onStart?: (agent: Agent, reflexes: Reflexes) => Promise<void> | void;
  /** Called when the loop has ended, while the bot and viewer are still up (the timelapse recorder). */
  onEnd?: (outcome: RunOutcome) => Promise<void> | void;
}

export interface RunAgentResult {
  outcome: RunOutcome;
  progress: ProgressState;
  logFile: string;
  milestones: number;
}

export async function runAgent(config: Config, opts: RunAgentOptions = {}): Promise<RunAgentResult> {
  if (!opts.provider && config.llm.provider === 'claude-agent-sdk') assertSubscriptionAuth();

  const progress = ProgressStore.open(config.dataDir, config.goal, config.fresh);
  const turnLog = new TurnLog(path.join(config.dataDir, 'logs'));
  const provider = opts.provider ?? createProvider(config);
  log.info(
    `Provider: ${provider.name}` +
      (provider.name === 'claude-agent-sdk' ? ` (model ${config.llm.model}, effort ${config.llm.effort})` : ''),
  );
  log.info(`Logging turns to ${turnLog.file}`);

  log.info(`Connecting to ${config.mc.host}:${config.mc.port} as ${config.mc.username}...`);
  const { bot, mcData } = await createAgentBot(config);
  log.info(`Spawned in Minecraft ${bot.version} at ${bot.entity.position.floored()}`);

  let viewer: ViewerHandle | undefined;
  let reflexes: Reflexes | undefined;
  try {
    await opts.onSpawn?.(bot);
    if (config.viewer) {
      viewer = await startViewer(bot, { port: config.viewerPort, camera: config.viewerCamera, steady: config.viewerSteady, cameraLog: config.viewerCameraLog });
      log.info(`Viewer running at ${viewer.url}`);
    }

    const curriculum = config.goal ? [customGoalMilestone(config.goal, mcData)] : curriculumUntil(config.until);
    if (config.from && !config.goal) {
      const from = curriculum.findIndex((m) => m.id === config.from);
      if (from < 0) throw new ConfigError(`--from ${config.from}: not a milestone of this run (${curriculum.map((m) => m.id).join(', ')})`);
      const st = progress.state;
      if (st.milestoneIndex < from) {
        const at = new Date().toISOString();
        for (let i = st.milestoneIndex; i < from; i++) st.completed.push({ id: curriculum[i]!.id, at, turn: st.turn, llmCalls: 0, implied: true });
        st.milestoneIndex = from;
        progress.save();
      }
    }
    const skills = new SkillRegistry();
    const library = new SkillLibrary(config.skillsDir, skills.all().map((d) => d.name)).load();
    const agent = new Agent({ bot, mcData, provider, config, progress, turnLog, skills, library, curriculum });
    reflexes = new Reflexes(bot, mcData, agent, { enabled: config.reflexes });
    reflexes.start();
    if (config.reflexes) agent.setCalmWaiter((ms) => reflexes!.waitForCalm(ms));
    if (config.reflexes) agent.setShelterProbe(() => reflexes!.sheltered !== undefined);
    if (!config.reflexes) log.warn('Reflexes are off (--no-reflexes): the bot only does what the LLM\'s code tells it.');
    await opts.onStart?.(agent, reflexes);
    const st = progress.state;
    log.goal(
      config.goal
        ? `Custom goal: ${config.goal} (done when: ${curriculum[0]!.doneWhen})`
        : `Curriculum: ${new Set(st.completed.map((c) => c.id)).size}/${curriculum.length} milestones done; next: ${curriculum[st.milestoneIndex]?.title ?? 'none'}` +
            (st.setAside?.length ? `; set aside: ${st.setAside.join(', ')}` : ''),
    );
    turnLog.event('run_start', { goal: config.goal ?? 'curriculum', milestoneIndex: st.milestoneIndex, provider: provider.name, mcVersion: bot.version });

    let interrupts = 0;
    // SIGTERM (a timeout, a process manager) stops the same way, so the run still ends cleanly.
    const onSigint = (signal: NodeJS.Signals) => {
      interrupts++;
      if (interrupts > 1) process.exit(signal === 'SIGTERM' ? 143 : 130);
      log.warn(`Stopping after the current step (${signal === 'SIGTERM' ? 'SIGTERM' : 'Ctrl-C'}; again to force quit)...`);
      agent.stop(signal === 'SIGTERM' ? 'terminated' : 'interrupted by user');
    };
    const signals = ['SIGINT', 'SIGTERM'] as const;
    if (opts.handleSignals) for (const s of signals) process.on(s, onSigint);
    // An error thrown in an event handler (a physics tick, a packet) reaches nothing that catches it,
    // and Node ends the process: recording 70 ended so, 2 hours in, by one bad block read. The CLI
    // logs it, stops the walk under way, and goes on; five within two minutes stop the run cleanly.
    const crashes: number[] = [];
    const onCrash = (err: unknown) => {
      const now = Date.now();
      crashes.push(now);
      while (crashes.length && now - crashes[0]! > 120_000) crashes.shift();
      const text = (err as Error)?.stack ?? String(err);
      log.error(`Uncaught error (${crashes.length} in two minutes), going on: ${text}`);
      turnLog.event('uncaught_error', { error: text.slice(0, 2000) });
      try {
        bot.pathfinder?.setGoal(null);
      } catch {
        // a bot that is gone: the loop finds out on its next step
      }
      if (crashes.length >= 5) agent.stop('repeated uncaught errors');
    };
    if (opts.handleSignals) {
      process.on('uncaughtException', onCrash);
      process.on('unhandledRejection', onCrash);
    }

    const outcome = await agent.run();
    if (opts.handleSignals) for (const s of signals) process.removeListener(s, onSigint);
    if (opts.handleSignals) {
      process.removeListener('uncaughtException', onCrash);
      process.removeListener('unhandledRejection', onCrash);
    }
    await opts.onEnd?.(outcome);
    const s = progress.state.stats;
    log.info(
      `Run ended (${outcome.reason}) after ${outcome.turns} turns. ` +
        // Done, not passed: a milestone set aside (a bed with no sheep about) and never made isn't counted.
        `Milestones ${new Set(progress.state.completed.map((c) => c.id)).size}/${curriculum.length}` +
        (progress.state.setAside?.length ? ` (set aside, not done: ${progress.state.setAside.join(', ')})` : '') +
        `, LLM calls ${s.llmCalls}, deaths ${s.deaths}, usage pauses ${s.usagePauses.length}.`,
    );
    turnLog.event('run_end', { outcome, stats: s, milestoneIndex: progress.state.milestoneIndex });
    return { outcome, progress: progress.state, logFile: turnLog.file, milestones: curriculum.length };
  } finally {
    reflexes?.stop();
    await viewer?.close();
    bot.quit();
  }
}
