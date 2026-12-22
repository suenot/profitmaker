import { z } from 'zod';

/**
 * Error codes of the contract. A client branches on the code, never on the
 * message: messages are for people and may change.
 */
export const ERROR_CODES = [
  'BAD_REQUEST',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'MODE_MISMATCH',
  'NOT_SUPPORTED',
  'NO_PROVIDER',
  'BAD_SYMBOL',
  'RATE_LIMITED',
  'TIMEOUT',
  'UPSTREAM_UNAVAILABLE',
  'EXCHANGE_ACCESS_DENIED',
  'EXCHANGE_IP_NOT_ALLOWED',
  'INSUFFICIENT_FUNDS',
  'INVALID_ORDER',
  'NO_UI_CLIENT',
  'INTERNAL',
] as const;
export const errorCodeSchema = z.enum(ERROR_CODES).meta({ id: 'ErrorCode' });
export type ErrorCode = z.infer<typeof errorCodeSchema>;

/** HTTP status the server answers with for each code. */
export const HTTP_STATUS_BY_ERROR: Readonly<Record<ErrorCode, number>> = Object.freeze({
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  MODE_MISMATCH: 409,
  NOT_SUPPORTED: 501,
  NO_PROVIDER: 503,
  BAD_SYMBOL: 400,
  RATE_LIMITED: 429,
  TIMEOUT: 504,
  UPSTREAM_UNAVAILABLE: 502,
  EXCHANGE_ACCESS_DENIED: 403,
  EXCHANGE_IP_NOT_ALLOWED: 403,
  INSUFFICIENT_FUNDS: 400,
  INVALID_ORDER: 400,
  NO_UI_CLIENT: 503,
  INTERNAL: 500,
});

/** Codes worth retrying later with the same request. */
export const RETRYABLE_ERRORS: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  'NO_PROVIDER',
  'RATE_LIMITED',
  'TIMEOUT',
  'UPSTREAM_UNAVAILABLE',
]);

export const errorBodySchema = z
  .object({
    code: errorCodeSchema,
    message: z.string().describe('For people; may change between versions.'),
    retryable: z.boolean(),
    retry_after_ms: z.number().int().nonnegative().optional(),
    provider: z.string().optional().describe('Provider that failed, when one did.'),
    outcome: z
      .literal('unknown')
      .optional()
      .describe('Set when an order or a transfer got no clear answer: it may have been carried out. Check before you send it again. Since contract 1.23.0.'),
    details: z.record(z.string(), z.unknown()).optional(),
  })
  .meta({ id: 'ErrorBody' });
export type ErrorBody = z.infer<typeof errorBodySchema>;

export const apiErrorSchema = z
  .object({ error: errorBodySchema })
  .meta({ id: 'ApiError', description: 'Body of every failed v2 request.' });
export type ApiError = z.infer<typeof apiErrorSchema>;

/** Error body with `retryable` filled from the code. */
export function errorBody(code: ErrorCode, message: string, extra: Partial<Omit<ErrorBody, 'code' | 'message'>> = {}): ErrorBody {
  return { code, message, retryable: RETRYABLE_ERRORS.has(code), ...extra };
}
