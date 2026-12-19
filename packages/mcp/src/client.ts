import type { ErrorBody } from '@profitmaker/types/contract';

/**
 * HTTP client for a running Profitmaker server, shared by the MCP server and
 * the CLI. Everything goes through `POST /api/v2/commands/:name`, so the
 * server is the only implementation of each command.
 *
 * Config from the environment by default: PROFITMAKER_URL (default
 * http://localhost:3001) and PROFITMAKER_TOKEN (Bearer: the server's API_TOKEN
 * is the bootstrap user; a session or SSO token works too). Module install,
 * enable and disable also need operator rights: PROFITMAKER_MODULES_ADMIN_TOKEN
 * (sent only on those commands as X-Modules-Admin-Token) or a token of a user
 * with an admin or superuser role.
 */
export interface ApiClientOptions {
  baseUrl?: string;
  token?: string;
  /** Operator secret for the module lifecycle commands (X-Modules-Admin-Token). */
  modulesAdminToken?: string;
}

export const MODULES_ADMIN_HEADER = 'x-modules-admin-token';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** The contract error, when the server sent one. */
    readonly error?: ErrorBody,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export class ApiClient {
  readonly baseUrl: string;
  private readonly token: string | undefined;
  private readonly modulesAdminToken: string | undefined;

  constructor(opts: ApiClientOptions = {}) {
    this.baseUrl = (opts.baseUrl || process.env.PROFITMAKER_URL || 'http://localhost:3001').replace(/\/$/, '');
    this.token = opts.token ?? process.env.PROFITMAKER_TOKEN ?? undefined;
    this.modulesAdminToken = opts.modulesAdminToken ?? (process.env.PROFITMAKER_MODULES_ADMIN_TOKEN || undefined);
  }

  /** Whether an operator secret is configured for the module lifecycle commands. */
  get hasModulesAdminToken(): boolean {
    return Boolean(this.modulesAdminToken);
  }

  /**
   * Run a catalog command. On failure throws an ApiError with the server's
   * code and message, e.g. `NO_UI_CLIENT: No terminal page is connected`.
   */
  async command<T = unknown>(name: string, input: unknown, opts: { operator?: boolean } = {}): Promise<T> {
    const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json' };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    if (opts.operator && this.modulesAdminToken) headers[MODULES_ADMIN_HEADER] = this.modulesAdminToken;
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/api/v2/commands/${encodeURIComponent(name)}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(input ?? {}),
      });
    } catch (err) {
      throw new ApiError(
        `Cannot reach the Profitmaker server at ${this.baseUrl} (${err instanceof Error ? err.message : String(err)}). Is it running?`,
        0,
      );
    }
    const text = await res.text();
    let body: any;
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      body = undefined;
    }
    if (!res.ok) {
      const error = body?.error && typeof body.error === 'object' ? (body.error as ErrorBody) : undefined;
      let message = error ? `${error.code}: ${error.message}` : `${name} → ${res.status}: ${typeof body?.error === 'string' ? body.error : text || res.statusText}`;
      if (opts.operator && (res.status === 403 || res.status === 503)) {
        message += this.modulesAdminToken
          ? ". PROFITMAKER_MODULES_ADMIN_TOKEN is set but the server rejected it: it must equal the server's MODULES_ADMIN_TOKEN."
          : ". Set PROFITMAKER_MODULES_ADMIN_TOKEN to the server's MODULES_ADMIN_TOKEN, or use a PROFITMAKER_TOKEN of an admin user.";
      }
      throw new ApiError(message, res.status, error);
    }
    return body as T;
  }
}
