// A running skill that deals with something itself (the dragon fight stepping out of its breath)
// says so, and the reflex for that thing holds off for a moment to let the skill do it, instead of
// stopping the whole action and leaving the agent to start it again next turn.

const held = new WeakMap<object, Map<string, number>>();

/** Say this skill handles `what` until the returned function is called. */
export function claim(bot: object, what: string): () => void {
  let m = held.get(bot);
  if (!m) held.set(bot, (m = new Map()));
  const map = m;
  map.set(what, (map.get(what) ?? 0) + 1);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const n = (map.get(what) ?? 1) - 1;
    if (n <= 0) map.delete(what);
    else map.set(what, n);
  };
}

export function claimed(bot: object, what: string): boolean {
  return (held.get(bot)?.get(what) ?? 0) > 0;
}
