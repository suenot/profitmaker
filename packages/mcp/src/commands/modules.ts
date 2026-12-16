import { z } from 'zod';
import { ApiError, type ApiClient } from '../client';
import { defineCommand, type Command } from '../command';

const OPERATOR_NOTE =
  'Operator only: needs PROFITMAKER_MODULES_ADMIN_TOKEN set to the server\'s MODULES_ADMIN_TOKEN, or a PROFITMAKER_TOKEN of a user with an admin/superuser role.';

/**
 * Call a module lifecycle route with the operator header. A 403/503 is turned
 * into an error that says which credential is missing, so an agent can tell
 * the user what to configure instead of retrying.
 */
async function operatorPost(api: ApiClient, path: string, body: unknown) {
  try {
    return await api.post(path, body, { modulesAdmin: true });
  } catch (err) {
    if (err instanceof ApiError && (err.status === 403 || err.status === 503)) {
      const hint = api.hasModulesAdminToken
        ? 'PROFITMAKER_MODULES_ADMIN_TOKEN is set but the server rejected it: it must equal the server\'s MODULES_ADMIN_TOKEN.'
        : 'Set PROFITMAKER_MODULES_ADMIN_TOKEN in the MCP server env to the server\'s MODULES_ADMIN_TOKEN, or use a PROFITMAKER_TOKEN of an admin user.';
      throw new ApiError(`${err.message}. ${hint}`, err.status, err.body);
    }
    throw err;
  }
}

export const moduleCommands: Command[] = [
  defineCommand({
    name: 'modules_search',
    description: 'Search the npm registry for installable Profitmaker modules (packages with the profitmaker-module keyword).',
    input: z.object({ query: z.string().describe('Search text') }),
    run: async ({ api }, { query }) => {
      // The server answers { results: [{ name, version, description, keywords }] }.
      const r = await api.get(`/api/modules/search?q=${encodeURIComponent(query)}`);
      return r.results ?? r;
    },
  }),

  defineCommand({
    name: 'modules_install',
    description: `Install a Profitmaker module from npm by package name. It becomes available with no server restart. It runs third-party code on the server, so ask the user first. ${OPERATOR_NOTE}`,
    input: z.object({ name: z.string(), version: z.string().optional() }),
    run: async ({ api }, body) => operatorPost(api, '/api/modules/install', body),
  }),

  defineCommand({
    name: 'modules_enable',
    description: `Enable an installed module by id (registers its widgets/backend, no restart). ${OPERATOR_NOTE}`,
    input: z.object({ id: z.string() }),
    run: async ({ api }, { id }) => operatorPost(api, `/api/modules/${encodeURIComponent(id)}/enable`, {}),
  }),

  defineCommand({
    name: 'modules_disable',
    description: `Disable an installed module by id (unregisters it, no restart). ${OPERATOR_NOTE}`,
    input: z.object({ id: z.string() }),
    run: async ({ api }, { id }) => operatorPost(api, `/api/modules/${encodeURIComponent(id)}/disable`, {}),
  }),
];
