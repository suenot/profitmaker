import { Elysia } from 'elysia';
import {
  CONTRACT_MAJOR,
  CONTRACT_VERSION,
  runtimeModeSchema,
  type RuntimeInfo,
  type RuntimeMode,
} from '@profitmaker/types/contract';
import { isDemoMode } from '../providers/demoMode';
import { localKeychainStore } from '../keys/registry';
import { hasPageToken } from '../local';
import { readAgentHost } from '../services/agentHost';
import { keysNeedSignIn } from '../services/authAccounts';
import { longestWithoutSignInUs } from '../services/standingGrants';
import { registrationOpen } from '../services/registration';
import { hasNews } from '../services/newsConfig';
import { hasSignals } from '../services/signalsConfig';
import { RELEASE_VERSION } from '../version';

type Env = Record<string, string | undefined>;

/**
 * Where this server runs (PROFITMAKER_MODE): local (the owner's machine),
 * cloud (the hosted terminal) or selfhost (an own server, the default). A bad
 * value throws, so a typo stops the start.
 */
export function readRuntimeMode(env: Env = process.env): RuntimeMode {
  const raw = env.PROFITMAKER_MODE?.trim();
  if (!raw) return 'selfhost';
  const parsed = runtimeModeSchema.safeParse(raw.toLowerCase());
  if (!parsed.success) throw new RangeError(`PROFITMAKER_MODE: expected local, cloud or selfhost, got ${raw}`);
  return parsed.data;
}

/**
 * The answer of GET /api/runtime. Features name what this build serves:
 * the keychain (exchange keys in the OS keychain) on a local install whose OS
 * has one, the agent column while the local agent host runs, news when a news
 * warehouse is set, signals when a control panel is set and there is a sign-in
 * to ask it with, an email sign-in on an own server, and whether orders the
 * server keeps end with the owner's sign-in, with the longest time an order may
 * be let to outlive it. Local files arrive later.
 */
export function runtimeInfo(env: Env = process.env): RuntimeInfo {
  const mode = readRuntimeMode(env);
  const needsSignIn = mode !== 'local' && keysNeedSignIn(env);
  return {
    mode,
    version: RELEASE_VERSION,
    contract: { version: CONTRACT_VERSION, major: CONTRACT_MAJOR },
    demo: isDemoMode(env),
    features: {
      agent_dock: mode === 'local' && hasPageToken() && readAgentHost() !== null,
      local_files: false,
      keychain: mode === 'local' && localKeychainStore() !== null && hasPageToken(),
      sso: mode !== 'local',
      email_sign_in: mode === 'selfhost',
      email_sign_up: mode === 'selfhost' && registrationOpen(env),
      stream_v2: true,
      news: hasNews(env),
      signals: hasSignals(mode, env),
      conditional_needs_sign_in: needsSignIn,
      conditional_steps: true,
    },
    ...(needsSignIn ? { limits: { conditional_without_sign_in_us: longestWithoutSignInUs(env) } } : {}),
  };
}

/** Public: a page reads it before sign-in to pick the sign-in flow and check the contract major. */
export const runtimeRoutes = new Elysia().get('/api/runtime', () => runtimeInfo());
