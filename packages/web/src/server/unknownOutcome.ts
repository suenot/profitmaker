import { isSentOnce, unknownOutcomeText } from '@profitmaker/types/unknown-outcome';
import { ApiError } from './http';

/**
 * Orders and transfers the server never answered (#348). The page gives up
 * after 15 s, or the connection drops, while the server may still be sending
 * the order: the error says so instead of inviting a second try. Errors of
 * other commands, and answers that say no, pass unchanged.
 */
export function orUnknownOutcome(command: string, err: unknown): unknown {
  if (!isSentOnce(command) || !(err instanceof ApiError) || err.outcomeUnknown) return err;
  // INTERNAL is a clear answer only in a contract error body: that one is not retryable and has a status.
  const lost = err.code === 'NETWORK' || (err.code === 'INTERNAL' && (err.status === 0 || err.retryable));
  if (!lost && err.code !== 'TIMEOUT') return err;
  const what = lost ? 'The connection to the server broke off.' : 'The server did not answer in time.';
  return new ApiError(err.code, unknownOutcomeText(command, what), err.status, false, true);
}

/** Whether an order or a transfer may have been carried out although it failed here. */
export const outcomeUnknown = (err: unknown): boolean => err instanceof ApiError && err.outcomeUnknown;
