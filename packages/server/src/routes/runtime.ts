import { Elysia } from 'elysia';
import {
  CONTRACT_MAJOR,
  CONTRACT_VERSION,
  runtimeModeSchema,
  type RuntimeInfo,
  type RuntimeMode,
} from '@profitmaker/types/contract';
import { isDemoMode } from '../providers/demoMode';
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
 * the agent column, local files and the keychain arrive with the local mode
 * (Phase 7 of the port), so they are off for now.
 */
export function runtimeInfo(env: Env = process.env): RuntimeInfo {
  const mode = readRuntimeMode(env);
  return {
    mode,
    version: RELEASE_VERSION,
    contract: { version: CONTRACT_VERSION, major: CONTRACT_MAJOR },
    demo: isDemoMode(env),
    features: {
      agent_dock: false,
      local_files: false,
      keychain: false,
      sso: mode !== 'local',
      stream_v2: true,
    },
  };
}

/** Public: a page reads it before sign-in to pick the sign-in flow and check the contract major. */
export const runtimeRoutes = new Elysia().get('/api/runtime', () => runtimeInfo());
