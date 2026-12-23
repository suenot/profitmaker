import { z } from 'zod';

/**
 * local: installed on the owner's machine (SQLite, own agent, keychain);
 * cloud: the hosted terminal (SSO, Postgres, no local files);
 * selfhost: an own server without the local agent.
 */
export const runtimeModeSchema = z.enum(['local', 'cloud', 'selfhost']).meta({ id: 'RuntimeMode' });
export type RuntimeMode = z.infer<typeof runtimeModeSchema>;

export const runtimeInfoSchema = z
  .object({
    mode: runtimeModeSchema,
    version: z.string().describe('Server release, SemVer.'),
    contract: z.object({
      version: z.string(),
      major: z.number().int().positive(),
    }),
    demo: z.boolean().describe('Invented market data and paper accounts only.'),
    features: z.object({
      agent_dock: z.boolean().describe('A local agent host is available for the agent column.'),
      local_files: z.boolean(),
      keychain: z.boolean().describe('Exchange keys live in the OS keychain.'),
      sso: z.boolean().describe('Sign-in through auth.marketmaker.cc.'),
      email_sign_in: z.boolean().optional().describe('Sign-in with an email and a password kept by this server: POST /api/auth/login (1.20.0).'),
      email_sign_up: z.boolean().optional().describe('Anyone may create such an account: POST /api/auth/register (1.20.0).'),
      stream_v2: z.boolean().describe('WebSocket /api/v2/stream is served.'),
      news: z.boolean().optional().describe('Headlines are available: the news.* commands answer.'),
      signals: z.boolean().optional().describe('Trading signals are available to a signed-in user who may see them: signals.list answers.'),
      conditional_needs_sign_in: z.boolean().optional().describe("Conditional orders on MarketMaker accounts fire only while their owner's sign-in lasts (see sign_in_until_ts_us of an order), or for as long as an order was allowed to work without it."),
      conditional_steps: z.boolean().optional().describe('conditional.create takes steps: a distance that changes with time (1.25.0).'),
    }),
    limits: z
      .object({
        conditional_without_sign_in_us: z
          .number()
          .int()
          .nonnegative()
          .optional()
          .describe("The longest without_sign_in_us that conditional.create takes here, in microseconds; 0: orders work only while their owner's sign-in lasts. Absent where they need none."),
      })
      .optional()
      .describe('What the operator allows at most (1.24.0).'),
  })
  .meta({ id: 'RuntimeInfo', description: 'Answer of GET /api/runtime.' });
export type RuntimeInfo = z.infer<typeof runtimeInfoSchema>;
