// A collect task of mineflayer-collectblock's left over from an earlier call.
//
// collectBlock.collect() first waits for the task before it to end (cancelTask: stop the pathfinder,
// then wait for 'collectBlock_finished'). A task that is waiting for a drop to be picked up is not
// walking, so stopping the pathfinder does not end it: it waits for the item to go, which for one
// that never gets picked up is the five minutes until it despawns. Until then every collect waits
// behind it, standing, with no path asked for. Recording 71's bot, after a walk to iron ore ran out of
// time at 00:24:20, failed every block it went for that way, coal and six birch logs within reach, for
// five minutes ("took longer than 20s (pathfinder: no plan yet; standing, had not moved)"), and Node
// warned of 11 'collectBlock_finished' listeners left waiting.
//
// The task is dropped here: its list of targets is emptied and swapped for a new one (so the old
// loop, if its item ever goes, finds nothing left and does not take the new call's targets), and
// whoever waits for it to end is let go.
import type { Bot } from 'mineflayer';

interface TargetList {
  empty: boolean;
  clear(): void;
}

function targetsOf(bot: Bot): { targets: TargetList } | undefined {
  const cb = (bot as unknown as { collectBlock?: { targets?: TargetList } }).collectBlock;
  return cb?.targets ? (cb as { targets: TargetList }) : undefined;
}

/** Whether a collect task is still on (it has targets left). */
export function collectOn(bot: Bot): boolean {
  const cb = targetsOf(bot);
  return Boolean(cb && !cb.targets.empty);
}

/**
 * Ends a collect task still on from before: no call of ours waits for it any more. Returns whether
 * there was one.
 */
export function dropStaleCollect(bot: Bot): boolean {
  const cb = targetsOf(bot);
  if (!cb || cb.targets.empty) return false;
  const old = cb.targets;
  old.clear();
  const Fresh = old.constructor as new (bot: Bot) => TargetList;
  cb.targets = new Fresh(bot);
  (bot as unknown as NodeJS.EventEmitter).emit('collectBlock_finished');
  return true;
}
