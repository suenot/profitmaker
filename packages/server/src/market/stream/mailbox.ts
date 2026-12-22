/**
 * A queue between callbacks and an async generator. The reader takes all that
 * waits at once, so a burst of messages becomes one update.
 */
export class Mailbox<T> {
  private items: T[] = [];
  private failure: { error: unknown } | null = null;
  private wake: (() => void) | null = null;

  push(item: T): void {
    this.items.push(item);
    this.wake?.();
  }

  /** End the queue: what was pushed before is still read, then the reader gets the error. */
  fail(error: unknown): void {
    this.failure ??= { error };
    this.wake?.();
  }

  /** Everything queued, waiting for the first item; empty only when the signal aborts. */
  async take(signal: AbortSignal): Promise<T[]> {
    while (this.items.length === 0 && !signal.aborted) {
      if (this.failure) throw this.failure.error;
      await new Promise<void>((resolve) => {
        const done = () => {
          signal.removeEventListener('abort', done);
          this.wake = null;
          resolve();
        };
        this.wake = done;
        signal.addEventListener('abort', done, { once: true });
      });
    }
    if (signal.aborted) return [];
    const items = this.items;
    this.items = [];
    return items;
  }
}
