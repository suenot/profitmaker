import { createSignal } from 'solid-js';

export const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export type Change = ReturnType<typeof createChange>;

/** One change of a form at a time: whether it runs, and the error it ended with. */
export function createChange(onSignedOut?: () => void) {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  // A signal is written on the next microtask; a second click may come before it.
  let running = false;
  return {
    busy,
    error,
    fail: (text: string) => void setError(text),
    /** What the user types answers the error shown. */
    clear: () => void setError(null),
    async run(job: () => Promise<void>): Promise<void> {
      if (running) return;
      running = true;
      setBusy(true);
      setError(null);
      try {
        await job();
      } catch (err) {
        if ((err as { code?: unknown }).code === 'UNAUTHORIZED') onSignedOut?.();
        setError(message(err));
      } finally {
        running = false;
        setBusy(false);
      }
    },
  };
}
