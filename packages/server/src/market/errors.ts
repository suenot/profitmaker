import {
  errorBody,
  HTTP_STATUS_BY_ERROR,
  type ErrorBody,
  type ErrorCode,
} from '@profitmaker/types/contract';
import { unknownOutcomeText, type SentOnceCommand } from '@profitmaker/types/unknown-outcome';
import { getEgressIp, recentEgressIps } from '../services/egressIp';

/** An error that already speaks the contract: a code and a message for people. */
export class ContractError extends Error {
  readonly body: ErrorBody;

  constructor(body: ErrorBody) {
    super(body.message);
    this.name = 'ContractError';
    this.body = body;
  }

  get status(): number {
    return HTTP_STATUS_BY_ERROR[this.body.code];
  }

  static of(code: ErrorCode, message: string, extra: Partial<Omit<ErrorBody, 'code' | 'message'>> = {}): ContractError {
    return new ContractError(errorBody(code, message, extra));
  }
}

/** Fixed messages: an upstream message may carry request details, so it never reaches a client. */
const MESSAGES: Record<ErrorCode, string> = {
  BAD_REQUEST: 'The request is invalid.',
  UNAUTHORIZED: 'Sign in first.',
  FORBIDDEN: 'Not allowed.',
  NOT_FOUND: 'Not found.',
  CONFLICT: 'Conflicts with the current state.',
  MODE_MISMATCH: 'The server restarted in another mode; reload the page.',
  NOT_SUPPORTED: 'The provider does not support this request.',
  NO_PROVIDER: 'No provider serves this request.',
  BAD_SYMBOL: 'The exchange does not list this symbol.',
  RATE_LIMITED: 'Exchange rate limit exceeded. Try again later.',
  TIMEOUT: 'The exchange did not answer in time. Try again.',
  UPSTREAM_UNAVAILABLE: 'The exchange is temporarily unavailable.',
  EXCHANGE_ACCESS_DENIED: 'The exchange rejected the API credentials or permissions.',
  EXCHANGE_IP_NOT_ALLOWED: "The exchange rejected the API key IP address. Check the key's IP whitelist.",
  INSUFFICIENT_FUNDS: 'Not enough funds.',
  INVALID_ORDER: 'The exchange rejected the order.',
  NO_UI_CLIENT: 'No terminal page is connected. Open the terminal and try again.',
  INTERNAL: 'Internal server error.',
};

/** Error class names from the instance up its prototype chain (ccxt subclasses keep theirs). */
function errorNames(error: Error): string[] {
  const names = [error.name];
  for (let proto = Object.getPrototypeOf(error); proto && proto !== Error.prototype; proto = Object.getPrototypeOf(proto)) {
    const name = (proto.constructor as { name?: string } | undefined)?.name;
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

/** Codes of a connection that failed: Node, Bun and undici name them differently. */
const NETWORK_CODES: ReadonlySet<string> = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'ECONNABORTED', 'EPIPE', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH',
  'ConnectionRefused', 'ConnectionClosed', 'FailedToOpenSocket', 'UND_ERR_SOCKET',
]);
const TIMEOUT_CODES: ReadonlySet<string> = new Set([
  'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT',
]);

/**
 * A plain `fetch` that lost its connection (ccxt has a few outside its own
 * error classes). Bun puts the code on the error, undici on the cause of a
 * TypeError. The cause of any other error stays unread: a failed database
 * query carries the same codes there, and it is not the exchange (#368).
 */
function networkCode(error: Error): ErrorCode | null {
  const codeOf = (e: unknown) => (e as { code?: unknown } | null | undefined)?.code;
  const code = codeOf(error) ?? (error instanceof TypeError ? codeOf(error.cause) : undefined);
  if (typeof code !== 'string') return null;
  return TIMEOUT_CODES.has(code) ? 'TIMEOUT' : NETWORK_CODES.has(code) ? 'UPSTREAM_UNAVAILABLE' : null;
}

function codeFor(error: Error): ErrorCode {
  const names = errorNames(error);
  const is = (name: string) => names.includes(name);
  if (is('PermissionDenied') && /unmatched ip|bound ip|ip address/i.test(error.message)) return 'EXCHANGE_IP_NOT_ALLOWED';
  if (is('AuthenticationError') || is('PermissionDenied') || is('AccountSuspended') || is('AccountNotEnabled')) {
    return 'EXCHANGE_ACCESS_DENIED';
  }
  if (is('RateLimitExceeded') || is('DDoSProtection')) return 'RATE_LIMITED';
  if (is('RequestTimeout') || error.name === 'TimeoutError') return 'TIMEOUT';
  if (is('BadSymbol')) return 'BAD_SYMBOL';
  if (is('NotSupported') || /does not support|not supported/i.test(error.message)) return 'NOT_SUPPORTED';
  if (is('InsufficientFunds')) return 'INSUFFICIENT_FUNDS';
  if (is('OrderNotFound')) return 'NOT_FOUND';
  if (is('InvalidOrder')) return 'INVALID_ORDER';
  if (is('BadRequest') || is('ArgumentsRequired')) return 'BAD_REQUEST';
  if (is('NetworkError') || is('ExchangeNotAvailable') || is('OnMaintenance') || is('ExchangeError') || is('OperationFailed')) {
    return 'UPSTREAM_UNAVAILABLE';
  }
  return networkCode(error) ?? 'INTERNAL';
}

/** What to do about a refused address: name every address the exchange may have seen. */
function ipAdvice(): string | null {
  const ips = recentEgressIps();
  void getEgressIp(); // looks again when the last look is old: the address may have changed
  if (ips.length === 0) return null;
  if (ips.length === 1) return `The exchange rejected the API key IP address. Add the server egress IP ${ips[0]} to the key's IP whitelist. If it is already there, the server uses more than one address.`;
  return `The exchange rejected the API key IP address. This server uses several addresses: ${ips.join(', ')} in the last 24 hours. Add all of them to the key's IP whitelist.`;
}

/** The exchange does not accept these keys at all (not: they may not do this, or not from this address). */
export function keysRefused(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const names = errorNames(error);
  return names.includes('AuthenticationError') && !names.includes('PermissionDenied') && !names.includes('AccountSuspended');
}

/** Codes about the request itself, where the exchange's reason tells the user what to change. */
const WITH_REASON: ReadonlySet<ErrorCode> = new Set(['BAD_REQUEST', 'INVALID_ORDER', 'INSUFFICIENT_FUNDS']);
// Long tokens (keys, signatures, ids) never leave the server.
const SECRETISH = /[A-Za-z0-9+/=_-]{24,}/g;

function reasonOf(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  // OKX puts the per-order reason in data[0].sMsg and a summary ("All operations failed") in msg.
  if (Array.isArray(b.data)) {
    const item = b.data[0] as Record<string, unknown> | undefined;
    if (item && typeof item.sMsg === 'string' && item.sMsg) return item.sMsg;
  }
  for (const key of ['retMsg', 'msg', 'message', 'error_description', 'sMsg']) if (typeof b[key] === 'string' && b[key]) return b[key] as string;
  if (b.error && typeof b.error === 'object') return reasonOf(b.error);
  if (Array.isArray(b.data)) return reasonOf(b.data[0]);
  return null;
}

/**
 * The exchange's own reason for a refused request, made safe to show: the
 * demo venue's message (our own text), or the message field of the JSON an
 * exchange answered (bybit retMsg, binance msg, okx sMsg), without long
 * tokens, at most 160 characters. Null when there is none.
 */
export function exchangeReason(error: Error): string | null {
  const names = errorNames(error);
  let text: string | null = null;
  if (names.includes('DemoExchangeError')) text = error.message;
  else {
    const at = error.message.indexOf('{');
    if (at >= 0) {
      try {
        text = reasonOf(JSON.parse(error.message.slice(at)));
      } catch {
        text = null;
      }
    }
  }
  if (!text) return null;
  const clean = text.replace(SECRETISH, '…').replace(/\p{Cc}+/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!clean || clean.toLowerCase() === 'ok') return null;
  return clean.length > 160 ? `${clean.slice(0, 159)}…` : clean;
}

/**
 * Any thrown value as a {@link ContractError}. ccxt and demo errors are read
 * by class name; the message is a fixed one for the code, followed by the
 * exchange's reason for a refused request (see {@link exchangeReason}).
 */
export function toContractError(error: unknown, provider?: string): ContractError {
  if (error instanceof ContractError) {
    if (provider === undefined || error.body.provider !== undefined) return error;
    return new ContractError({ ...error.body, provider });
  }
  if (!(error instanceof Error)) return ContractError.of('INTERNAL', MESSAGES.INTERNAL, provider ? { provider } : {});
  const code = codeFor(error);
  let message = MESSAGES[code];
  const reason = WITH_REASON.has(code) ? exchangeReason(error) : null;
  if (reason) message = `${message.replace(/\.$/, '')}: ${reason.replace(/\.?$/, '.')}`;
  if (code === 'EXCHANGE_IP_NOT_ALLOWED') {
    message = ipAdvice() ?? message;
  }
  return ContractError.of(code, message, provider ? { provider } : {});
}

/** What happened when a request got no clear answer, by code. Every other code is a refusal. */
const NO_CLEAR_ANSWER: Partial<Record<ErrorCode, string>> = {
  TIMEOUT: 'The exchange did not answer in time.',
  UPSTREAM_UNAVAILABLE: 'The exchange gave no clear answer.',
  INTERNAL: 'The server failed while it sent the request.',
};
/** ccxt classes of an exchange that did answer, with a no. */
const REFUSALS = ['ExchangeError', 'OnMaintenance', 'InvalidNonce'];

/**
 * The error of a request that must not be sent twice (an order, a transfer).
 * Unless the exchange refused it, the outcome is unknown: the error is not
 * retryable and says what to check first (#348). `lookedFor` adds what a
 * search for the order showed (#356).
 */
export function sentOnceError(error: unknown, command: SentOnceCommand, lookedFor?: string): ContractError {
  const failure = toContractError(error);
  const what = NO_CLEAR_ANSWER[failure.body.code];
  if (!what || failure.body.outcome) return failure;
  const refused = error instanceof Error && errorNames(error).some((name) => REFUSALS.includes(name));
  if (refused) return new ContractError({ ...failure.body, retryable: false });
  return new ContractError({ ...failure.body, message: unknownOutcomeText(command, lookedFor ? `${what} ${lookedFor}` : what), retryable: false, outcome: 'unknown' });
}

/** Errors that say something about the provider's health (not about the request). */
export function countsAgainstHealth(code: ErrorCode): boolean {
  return code === 'UPSTREAM_UNAVAILABLE' || code === 'TIMEOUT' || code === 'RATE_LIMITED' || code === 'INTERNAL';
}

/** Errors after which another provider may still answer. */
export function allowsFailover(code: ErrorCode): boolean {
  return countsAgainstHealth(code) || code === 'NOT_SUPPORTED' || code === 'BAD_SYMBOL' || code === 'NO_PROVIDER';
}
