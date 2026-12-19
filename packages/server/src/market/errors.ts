import {
  errorBody,
  HTTP_STATUS_BY_ERROR,
  type ErrorBody,
  type ErrorCode,
} from '@profitmaker/types/contract';
import { getCachedEgressIp } from '../services/egressIp';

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
  if (is('NetworkError') || is('ExchangeNotAvailable') || is('OnMaintenance') || is('ExchangeError')) {
    return 'UPSTREAM_UNAVAILABLE';
  }
  return 'INTERNAL';
}

/**
 * Any thrown value as a {@link ContractError}. ccxt and demo errors are read
 * by class name; the message is replaced by a fixed one for the code.
 */
export function toContractError(error: unknown, provider?: string): ContractError {
  if (error instanceof ContractError) {
    if (provider === undefined || error.body.provider !== undefined) return error;
    return new ContractError({ ...error.body, provider });
  }
  if (!(error instanceof Error)) return ContractError.of('INTERNAL', MESSAGES.INTERNAL, provider ? { provider } : {});
  const code = codeFor(error);
  let message = MESSAGES[code];
  if (code === 'EXCHANGE_IP_NOT_ALLOWED') {
    const ip = getCachedEgressIp();
    if (ip) message = `The exchange rejected the API key IP address. Add the server egress IP ${ip} to the key's IP whitelist.`;
  }
  return ContractError.of(code, message, provider ? { provider } : {});
}

/** Errors that say something about the provider's health (not about the request). */
export function countsAgainstHealth(code: ErrorCode): boolean {
  return code === 'UPSTREAM_UNAVAILABLE' || code === 'TIMEOUT' || code === 'RATE_LIMITED' || code === 'INTERNAL';
}

/** Errors after which another provider may still answer. */
export function allowsFailover(code: ErrorCode): boolean {
  return countsAgainstHealth(code) || code === 'NOT_SUPPORTED' || code === 'BAD_SYMBOL' || code === 'NO_PROVIDER';
}
