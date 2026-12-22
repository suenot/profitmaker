/**
 * Requests whose outcome can stay unknown (#348).
 *
 * A command here may move money or leave an order on guard, so it must not be
 * sent twice on a guess. When its answer never came, the error says so with
 * `outcome: 'unknown'` and `retryable: false`, and its message says what to
 * check first. The server uses this for a silent exchange, the terminal page
 * for a silent server.
 *
 * Without zod, so the page can import it as a value.
 */
const CHECK_FIRST = {
  'orders.place': 'The order may still have been placed: check the open orders and positions before you place it again.',
  'orders.confirmProposal': 'The order may still have been placed: check the open orders and positions before you place it again.',
  'conditional.create': 'The order may still have been kept: check the orders kept by the server before you send it again.',
  'account.transfer': 'The funds may still have moved: check both wallets before you send the transfer again.',
} as const;

export type SentOnceCommand = keyof typeof CHECK_FIRST;

export function isSentOnce(command: string): command is SentOnceCommand {
  return Object.prototype.hasOwnProperty.call(CHECK_FIRST, command);
}

/** The message of an unknown outcome: what happened, then what to check. */
export function unknownOutcomeText(command: SentOnceCommand, whatHappened: string): string {
  return `${whatHappened} ${CHECK_FIRST[command]}`;
}
