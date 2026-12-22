export type StateDomain = 'dashboard' | 'widget' | 'group' | 'settings' | 'conditional_order';
export type StateAction = 'created' | 'updated' | 'deleted';

export interface StateChangedEvent {
  domain: StateDomain;
  action: StateAction;
  /** Primary id of the affected row (widget/dashboard/group/order id, or settings key). */
  id: string;
  /** Full row after the mutation, or minimal identifying payload for deletes. */
  data: unknown;
  /** Optional client id (X-Client-Id header) of the writer, so it can ignore its own echo. */
  origin?: string;
  /** Monotonically increasing per-user revision; clients drop stale/duplicate events. */
  rev: number;
}

/** Sends an event to the user's v2 stream sockets (set from index.ts). */
let v2Send: ((userId: string, event: StateChangedEvent) => void) | null = null;

/** Wire the v2 stream sockets in (index.ts). */
export function setStateEventsV2(send: (userId: string, event: StateChangedEvent) => void): void {
  v2Send = send;
}

/** Per-user monotonic revision counter for state:changed ordering. */
const revByUser = new Map<string, number>();

function nextRev(userId: string): number {
  const next = (revByUser.get(userId) ?? 0) + 1;
  revByUser.set(userId, next);
  return next;
}

/**
 * Emit a state:changed event to the user's open pages after a successful mutation.
 *
 * Call this AFTER the DB write has committed and pass the full returned row in
 * `data`. `origin` is the writer's X-Client-Id (if any), so the page it came
 * from can ignore its own echo.
 */
export function emitStateChanged(params: {
  userId: string;
  domain: StateDomain;
  action: StateAction;
  id: string;
  data: unknown;
  origin?: string;
}): void {
  if (!v2Send) return;
  const event: StateChangedEvent = {
    domain: params.domain,
    action: params.action,
    id: params.id,
    data: params.data,
    origin: params.origin,
    rev: nextRev(params.userId),
  };
  v2Send(params.userId, event);
}
