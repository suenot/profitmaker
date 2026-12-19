/** A message to the other tabs: these documents were saved. */
export interface DocsMessage {
  type: 'docs';
  names: string[];
  tab: string;
}

export interface Channel {
  post(message: DocsMessage): void;
  listen(fn: (message: DocsMessage) => void): () => void;
  close(): void;
}

export const CHANNEL_NAME = 'profitmaker.docs';

function isDocsMessage(v: unknown): v is DocsMessage {
  const m = v as Partial<DocsMessage> | null;
  return !!m && m.type === 'docs' && typeof m.tab === 'string' && Array.isArray(m.names) && m.names.every((n) => typeof n === 'string');
}

/** Tabs of one origin follow each other through BroadcastChannel; null where it is missing. */
export function broadcastChannel(name = CHANNEL_NAME): Channel | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  const bc = new BroadcastChannel(name);
  return {
    post: (message) => bc.postMessage(message),
    listen(fn) {
      const handler = (e: MessageEvent) => {
        if (isDocsMessage(e.data)) fn(e.data);
      };
      bc.addEventListener('message', handler);
      return () => bc.removeEventListener('message', handler);
    },
    close: () => bc.close(),
  };
}

/** Channels between hosts of one test, delivered on a microtask like a real one. */
export function memoryChannelHub(): { open(): Channel } {
  const members = new Set<(m: DocsMessage) => void>();
  return {
    open() {
      const mine = new Set<(m: DocsMessage) => void>();
      return {
        post(message) {
          const copy = structuredClone(message);
          for (const fn of members) if (!mine.has(fn)) queueMicrotask(() => fn(copy));
        },
        listen(fn) {
          mine.add(fn);
          members.add(fn);
          return () => {
            mine.delete(fn);
            members.delete(fn);
          };
        },
        close() {
          for (const fn of mine) members.delete(fn);
          mine.clear();
        },
      };
    },
  };
}
