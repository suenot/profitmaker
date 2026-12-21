import type { Order, OrderProposal } from '@profitmaker/types/contract';

/**
 * Orders an agent proposes and the owner confirms in the terminal page
 * (orders.propose, contract 1.7.0). A proposal lives in this process: it is
 * pending until the owner confirms or rejects it, or until it expires; once
 * settled it cannot change, so a confirm from a second tab never places a
 * second order. Settled proposals are kept an hour for late reads.
 */

export const PROPOSAL_TTL_MS = 10 * 60_000;
const KEEP_SETTLED_MS = 60 * 60_000;

export type ProposalStatus = OrderProposal['status'];

export interface Proposal<Input = unknown> {
  id: string;
  userId: string;
  input: Input;
  note: string | null;
  expires_ts_us: number;
  /** 'placing' while the confirm runs: nothing else may settle it meanwhile. */
  status: ProposalStatus | 'placing';
  order: Order | null;
  message: string | null;
}

const store = new Map<string, Proposal>();
const waiters = new Map<string, Set<() => void>>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
let onSettledHook: ((p: Proposal) => void) | null = null;

/** Called once for every settled proposal (the server tells the open pages to close its dialog). */
export function onProposalSettled(fn: (p: Proposal) => void): void {
  onSettledHook = fn;
}

export function view(p: Proposal): OrderProposal {
  return { proposal_id: p.id, status: p.status === 'placing' ? 'pending' : p.status, order: p.order, message: p.message, expires_ts_us: p.expires_ts_us };
}

export function createProposal<Input>(userId: string, input: Input, note: string | null, now = Date.now()): Proposal<Input> {
  const p: Proposal<Input> = { id: crypto.randomUUID(), userId, input, note, expires_ts_us: (now + PROPOSAL_TTL_MS) * 1000, status: 'pending', order: null, message: null };
  store.set(p.id, p as Proposal);
  timers.set(
    p.id,
    setTimeout(() => {
      if (p.status === 'pending') settle(p as Proposal, 'expired', null, 'nobody answered in time');
    }, PROPOSAL_TTL_MS),
  );
  return p;
}

/** The user's proposal, or null (another user's proposal is not found either). */
export function getProposal(id: string, userId: string): Proposal | null {
  const p = store.get(id);
  return p && p.userId === userId ? p : null;
}

/** Marks a pending proposal as being placed; false when it is no longer pending (exactly once). */
export function claim(p: Proposal): boolean {
  if (p.status !== 'pending') return false;
  p.status = 'placing';
  return true;
}

export function settle(p: Proposal, status: ProposalStatus, order: Order | null = null, message: string | null = null): void {
  if (p.status !== 'pending' && p.status !== 'placing') return;
  p.status = status;
  p.order = order;
  p.message = message;
  clearTimeout(timers.get(p.id));
  timers.delete(p.id);
  for (const fn of waiters.get(p.id) ?? []) fn();
  waiters.delete(p.id);
  onSettledHook?.(p);
  setTimeout(() => store.delete(p.id), KEEP_SETTLED_MS).unref?.();
}

/** Resolves when the proposal settles or after `ms`, with its state then. */
export function waitFor(p: Proposal, ms: number): Promise<Proposal> {
  if (p.status !== 'pending' && p.status !== 'placing') return Promise.resolve(p);
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(t);
      waiters.get(p.id)?.delete(done);
      resolve(p);
    };
    const t = setTimeout(done, ms);
    let set = waiters.get(p.id);
    if (!set) waiters.set(p.id, (set = new Set()));
    set.add(done);
  });
}
