import type { Order } from '@profitmaker/types/contract';
import { ContractError, sentOnceError } from './errors';

/**
 * Sends an order and, when no answer comes, looks for it on the exchange
 * (#356). A timeout does not say whether the order was taken; the list of
 * orders does, once the order is in it. An order that is not in the list may
 * still be on its way, so the result is then the same unknown outcome as
 * before, never "not placed".
 */
export interface LookupTimes {
  /** How long the order may go without an answer before the first look. */
  quietMs: number;
  /** The pause after a look; each next one is half as long again, up to maxPauseMs. */
  pauseMs: number;
  maxPauseMs: number;
  /** How long to go on looking after the request has failed. */
  afterFailureMs: number;
}

/** The terminal page waits 15 s for an answer, so a found order has to be back well before that. */
export const LOOKUP_TIMES: LookupTimes = { quietMs: 5_000, pauseMs: 1_000, maxPauseMs: 5_000, afterFailureMs: 5_000 };

/**
 * @param place sends the order, once
 * @param find reads the orders of the account; null when the order is not there; null instead of the function when it cannot be looked up
 */
export function placeAndFind(place: () => Promise<Order>, find: (() => Promise<Order | null>) | null, times: LookupTimes = LOOKUP_TIMES): Promise<Order> {
  if (!find) return place();
  return new Promise<Order>((resolve, reject) => {
    let done = false;
    let looking = false;
    let looked = false;
    let failure: unknown = null;
    let pause = times.pauseMs;
    let next: ReturnType<typeof setTimeout> | undefined;
    let limit: ReturnType<typeof setTimeout> | undefined;

    const finish = (settle: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(next);
      clearTimeout(limit);
      settle();
    };

    const look = async () => {
      looking = true;
      try {
        const order = await find();
        looked = true;
        if (order) finish(() => resolve(order));
      } catch {
        // The exchange may be silent for this read too: the next look may get through.
      }
      looking = false;
      if (done) return;
      next = setTimeout(look, pause);
      pause = Math.min(pause * 1.5, times.maxPauseMs);
    };

    next = setTimeout(look, times.quietMs);
    // Inside a promise, so that a throw before the first await also ends the looking.
    Promise.resolve().then(place).then(
      (order) => finish(() => resolve(order)),
      (error: unknown) => {
        // The order was found while this request was still out.
        if (done) return;
        if (sentOnceError(error, 'orders.place').body.outcome !== 'unknown') return finish(() => reject(error));
        failure = error;
        pause = times.pauseMs;
        limit = setTimeout(() => finish(() => reject(looked ? notFound(failure) : failure)), times.afterFailureMs);
        if (!looking) {
          clearTimeout(next);
          void look();
        }
      },
    );
  });
}

/** The unknown outcome, and that the order was looked for. */
function notFound(error: unknown): ContractError {
  const { body } = sentOnceError(error, 'orders.place', 'The server looked for the order there and did not find it.');
  return new ContractError(body);
}
