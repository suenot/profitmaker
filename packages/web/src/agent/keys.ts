// Which keys the agent's terminal keeps from the program it runs, and how input is paced for it.

/** What Claude Code reads as "new line, do not submit" (ESC CR). */
export const SHIFT_ENTER = '\x1b\r';

type Key = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>;

/** Ctrl+` alone opens and closes the agent column. Read from the physical key, so any keyboard layout works. */
export const isToggleChord = (e: Key): boolean => e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && (e.code === 'Backquote' || e.key === '`');

/**
 * Where a key goes: `page` bubbles up (the toggle chord works while the
 * terminal has the focus), `newline` sends SHIFT_ENTER, `program` is the
 * terminal's as usual, Escape included.
 */
export function keyRoute(e: Key): 'page' | 'newline' | 'program' {
  if (isToggleChord(e)) return 'page';
  if (e.key === 'Enter' && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) return 'newline';
  return 'program';
}

/**
 * How long a lone Enter waits after a chunk of text. A CLI such as Claude Code
 * takes several characters that arrive at once (a paste, dictation) for a
 * paste, and an Enter inside that window for a new line, not a submit.
 */
export const ENTER_SETTLE_MS = 250;

/**
 * The input path of the terminal. `send` gets every chunk in order. A lone CR
 * that follows a chunk of two or more characters (not an escape sequence) by
 * less than ENTER_SETTLE_MS waits until that time has passed, and what arrives
 * meanwhile queues behind it. Single typed keys never wait.
 */
export function enterPacer(
  send: (chunk: string) => void,
  now: () => number = () => performance.now(),
  later: (fn: () => void, ms: number) => void = (fn, ms) => void setTimeout(fn, ms),
): (chunk: string) => void {
  let chunkAt = Number.NEGATIVE_INFINITY;
  let held: string[] | null = null;
  return (chunk) => {
    if (held) return void held.push(chunk);
    const since = now() - chunkAt;
    if (chunk === '\r' && since < ENTER_SETTLE_MS) {
      held = [chunk];
      later(() => {
        const queue = held ?? [];
        held = null;
        for (const x of queue) send(x);
      }, ENTER_SETTLE_MS - since);
      return;
    }
    if (chunk.length > 1 && !chunk.startsWith('\x1b')) chunkAt = now();
    send(chunk);
  };
}
