import { For, Show, createEffect, createMemo, createSignal } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { COMMAND_NAMES, COMMANDS, CONTRACT_VERSION, isToolCommand, toolNameOf, withToolNames, type CommandName } from '@profitmaker/types/contract';
import { request } from '../../server/http';
import { Check, Copy } from 'lucide';
import { Segmented } from '../../ui/controls';
import { Icon } from '../../ui/Icon';
import type { WidgetEnv } from '../env';

const REPO = 'https://github.com/suenot/profitmaker/blob/master/docs';
const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'mcp', label: 'Agents · MCP' },
  { id: 'cli', label: 'CLI' },
  { id: 'rest', label: 'REST' },
  { id: 'modules', label: 'Modules' },
] as const;
type Tab = (typeof TABS)[number]['id'];

/** One command as GET /api/v2/commands lists it. */
export interface CatalogCommand {
  name: string;
  description: string;
  access: string;
  target: string;
  /** Takes or removes a secret of the user: no tool offers it. A server older than contract 1.17 does not say. */
  page_only?: boolean;
}
/** The catalog this client was built with: shown when the server's cannot be read. */
export const BUNDLED_CATALOG: CatalogCommand[] = COMMAND_NAMES.map((name) => ({ name, description: COMMANDS[name].description, access: COMMANDS[name].access, target: COMMANDS[name].target, page_only: !isToolCommand(name) && COMMANDS[name].access !== 'trade' }));

/** The catalog by domain: MCP tool name or "terminal only" for trade and secret commands, and the description. */
export function commandReference(filter = '', catalog: readonly CatalogCommand[] = BUNDLED_CATALOG) {
  const q = filter.trim().toLowerCase();
  const byDomain = new Map<string, { name: string; tool: string | null; description: string }[]>();
  for (const c of catalog) {
    const name = c.name;
    const tool = c.access === 'trade' || c.page_only ? null : toolNameOf(name as CommandName);
    const description = withToolNames(c.description);
    if (q && !`${name} ${tool ?? ''} ${description}`.toLowerCase().includes(q)) continue;
    const domain = c.target === 'ui' ? 'live page' : name.split('.')[0]!;
    const list = byDomain.get(domain) ?? [];
    list.push({ name, tool, description });
    byDomain.set(domain, list);
  }
  return [...byDomain].map(([domain, commands]) => ({ domain, commands }));
}

function CodeBlock(props: { children: string }) {
  const [copied, setCopied] = createSignal(false);
  return (
    <div class="group relative mb-3">
      <pre class="overflow-x-auto rounded-md border border-terminal-border/60 bg-terminal-widget p-2 font-mono text-[11px] leading-relaxed">{props.children}</pre>
      <button
        type="button"
        aria-label="Copy"
        class="absolute right-1.5 top-1.5 rounded p-1 text-terminal-muted opacity-0 hover:bg-terminal-accent/40 group-hover:opacity-100"
        onClick={() => {
          void navigator.clipboard?.writeText(props.children).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          });
        }}
      >
        <Icon icon={copied() ? Check : Copy} size={12} />
      </button>
    </div>
  );
}
const H = (p: { children: JSX.Element }) => <h3 class="mb-1.5 mt-3 text-sm font-medium">{p.children}</h3>;
const P = (p: { children: JSX.Element }) => <p class="mb-2 leading-relaxed text-terminal-muted">{p.children}</p>;
const C = (p: { children: JSX.Element }) => <code class="rounded bg-terminal-accent/40 px-1 font-mono text-[11px] text-terminal-text">{p.children}</code>;
const Doc = (p: { file: string }) => (
  <a class="text-terminal-text underline decoration-terminal-border underline-offset-2 hover:decoration-terminal-text" href={`${REPO}/${p.file}`} target="_blank" rel="noreferrer">
    {p.file}
  </a>
);

/**
 * API & Agents: how to drive this terminal from code. One command catalog
 * (`@profitmaker/types/contract`) runs on the server behind
 * POST /api/v2/commands/:name and is exposed as REST, the CLI and MCP tools;
 * the snippets use the address of this page's server.
 */
export default function DocsBody(props: WidgetEnv) {
  const [tab, setTab] = createSignal<Tab>('overview');
  const base = () => props.system.connection.serverUrl();
  // The server's own catalog: a newer minor version may carry commands this build does not know.
  const [catalog, setCatalog] = createSignal<{ commands: CatalogCommand[]; version: string; server: boolean }>({ commands: BUNDLED_CATALOG, version: CONTRACT_VERSION, server: false });
  createEffect(
    () => base(),
    () => {
      let live = true;
      void request<{ contract_version: string; commands: CatalogCommand[] }>(props.system.target, 'GET', '/api/v2/commands').then(
        (r) => live && Array.isArray(r.commands) && setCatalog({ commands: r.commands, version: r.contract_version, server: true }),
        () => undefined,
      );
      return () => {
        live = false;
      };
    },
  );
  return (
    <div class="flex h-full min-h-0 flex-col gap-2 text-xs text-terminal-text" data-pm-docs="">
      <Segmented label="API & Agents" value={tab()} options={TABS} onChange={setTab} />
      <div class="min-h-0 flex-1 overflow-auto pr-1">
        <Show when={tab() === 'overview'}>
          <Overview base={base()} signedIn={!!props.system.target.token()} count={catalog().commands.length} />
        </Show>
        <Show when={tab() === 'mcp'}>
          <Mcp base={base()} catalog={catalog()} />
        </Show>
        <Show when={tab() === 'cli'}>
          <Cli base={base()} />
        </Show>
        <Show when={tab() === 'rest'}>
          <Rest base={base()} />
        </Show>
        <Show when={tab() === 'modules'}>
          <Modules />
        </Show>
      </div>
    </div>
  );
}

function Overview(props: { base: string; signedIn: boolean; count: number }) {
  return (
    <div>
      <P>
        Everything this terminal does by hand can be done from code. One catalog of {props.count} commands runs on the server and is reachable three ways: REST for any language, the <C>profitmaker</C> CLI for people and scripts, and MCP tools for agents. A change made
        through any of them shows in every open page at once.
      </P>
      <H>This terminal's server</H>
      <div data-pm-volatile="env">
        <CodeBlock>{props.base}</CodeBlock>
      </div>
      <P>
        Every <C>/api/*</C> call needs <C>Authorization: Bearer &lt;token&gt;</C>: the server's <C>API_TOKEN</C> (its bootstrap user, good for an agent) or a user's SSO token. Account commands need an SSO token; trade commands run only in the terminal, where the user confirms them.{' '}
        {props.signedIn ? <span class="text-terminal-positive">This page carries a token.</span> : <span>This page carries no token: sign in, or use the server's API_TOKEN.</span>}
      </P>
      <H>Reference</H>
      <P>
        <Doc file="mcp.md" />, <Doc file="cli.md" />, <Doc file="api-v2.md" />, <Doc file="remote-control.md" />, <Doc file="modules.md" />.
      </P>
    </div>
  );
}

function Mcp(props: { base: string; catalog: { commands: CatalogCommand[]; version: string; server: boolean } }) {
  const [filter, setFilter] = createSignal('');
  const reference = createMemo(() => commandReference(filter(), props.catalog.commands));
  const config = () => `{
  "mcpServers": {
    "profitmaker": {
      "command": "profitmaker",
      "args": ["mcp"],
      "env": {
        "PROFITMAKER_URL": "${props.base}",
        "PROFITMAKER_TOKEN": "your-api-token"
      }
    }
  }
}`;
  const scenario = `# "make a scalping dashboard for BTC/USDT on bybit"
1. widgets_list_types                         -> chart, orderbook, trades
2. dashboards_create { title: "Scalping BTC" }   -> id
3. groups_create { name: "Scalp", trading_pair: "BTC/USDT", exchange: "bybit", market: "spot" }
4. widgets_add x3 (chart, orderbook, trades) with dashboard_id and group_id
5. dashboards_set_active { dashboard_id }      -> the open page switches
6. market_ticker { exchange: "bybit", symbol: "BTC/USDT" }
# later: groups_set_context moves all three to another pair`;
  return (
    <div>
      <P>
        Add the server to the agent's <C>.mcp.json</C> (Claude Code, Codex or any MCP client). In the repo, <C>bun packages/mcp/src/bin.ts</C> works the same as the installed <C>profitmaker mcp</C>.
      </P>
      <CodeBlock>{config()}</CodeBlock>
      <P>
        Errors carry the server code (<C>BAD_REQUEST</C>, <C>NO_UI_CLIENT</C> when a <C>ui_*</C> tool finds no open page). Page tools need this terminal open on the same server and user. Trade commands are not tools: an agent proposes an order, the user places it.
      </P>
      <H>Worked scenario</H>
      <CodeBlock>{scenario}</CodeBlock>
      <H>Commands</H>
      <p class="mb-2 text-terminal-muted" data-pm-docs-source="">
        {props.catalog.server ? `${props.catalog.commands.length} commands of this server, contract ${props.catalog.version}.` : `The server's catalog could not be read: the ${props.catalog.commands.length} commands this page was built with, contract ${props.catalog.version}.`}
      </p>
      <input aria-label="Filter commands" class="mb-2 h-7 w-full rounded border border-terminal-border bg-terminal-widget px-2" placeholder="Filter commands..." value={filter()} onInput={(e) => setFilter(e.currentTarget.value)} />
      <For each={reference()} fallback={<p class="text-terminal-muted">No command matches.</p>}>
        {(d) => (
          <div class="mb-3" data-pm-docs-domain={d.domain}>
            <div class="mb-1 font-medium">{d.domain}</div>
            <For each={d.commands}>
              {(c) => (
                <div class="mb-1 leading-snug">
                  <C>{c.tool ?? c.name}</C> <Show when={!c.tool}><span class="text-amber-500">terminal only</span> </Show>
                  <span class="text-terminal-muted">{c.description}</span>
                </div>
              )}
            </For>
          </div>
        )}
      </For>
    </div>
  );
}

function Cli(props: { base: string }) {
  const setup = () => `export PROFITMAKER_URL=${props.base}
export PROFITMAKER_TOKEN=your-api-token   # API_TOKEN, or an SSO token`;
  const examples = `profitmaker --help                       # domains
profitmaker dashboards create --help     # flags of one command
DASH=$(profitmaker dashboards create --title "Scalping BTC" | jq -r .id)
GROUP=$(profitmaker groups create --name Scalp --trading-pair BTC/USDT \\
          --exchange bybit --market spot | jq -r .id)
profitmaker widgets add --dashboard-id "$DASH" --type chart --group-id "$GROUP" \\
  --position '{"x":20,"y":80,"width":700,"height":420}'
profitmaker market ticker --exchange bybit --symbol BTC/USDT
profitmaker dashboards set-active --dashboard-id "$DASH"   # needs the open page`;
  return (
    <div>
      <P>
        <C>profitmaker &lt;domain&gt; &lt;verb&gt;</C> is the same catalog behind a shell command: <C>dashboards.setActive</C> is <C>profitmaker dashboards set-active</C>. Flags come from each command's schema (<C>--kebab-case</C> for <C>snake_case</C> fields); results print as JSON, errors go to stderr
        with a non-zero exit.
      </P>
      <H>Setup</H>
      <CodeBlock>{setup()}</CodeBlock>
      <H>Examples</H>
      <CodeBlock>{examples}</CodeBlock>
    </div>
  );
}

function Rest(props: { base: string }) {
  const run = () => `# Any command: POST its input to /api/v2/commands/<name>
curl -X POST ${props.base}/api/v2/commands/dashboards.create \\
  -H "Authorization: Bearer $API_TOKEN" -H "Content-Type: application/json" \\
  -d '{"title":"Scalping BTC"}'

# The catalog with the JSON Schema of every input and output
curl ${props.base}/api/v2/commands -H "Authorization: Bearer $API_TOKEN"`;
  const reads = () => `# Market and account reads also have GET routes
curl "${props.base}/api/v2/market/ticker?exchange=binance&symbol=BTC/USDT" -H "Authorization: Bearer $API_TOKEN"
curl "${props.base}/api/v2/account/balances?account_id=<id>&exchange=binance" -H "Authorization: Bearer $SSO_TOKEN"`;
  return (
    <div>
      <P>
        Every command of the catalog is <C>POST /api/v2/commands/:name</C> with its input as JSON; the answer is its output, or <C>{'{ error: { code, message, retryable } }'}</C>. Live data (order books, trades, candles, account events) comes over the stream at <C>/api/v2/stream</C>. Times are integer
        microseconds (<C>*_us</C>).
      </P>
      <CodeBlock>{run()}</CodeBlock>
      <CodeBlock>{reads()}</CodeBlock>
      <P>
        <C>GET /health</C> and <C>GET /api/runtime</C> need no token: the server's version, contract and mode.
      </P>
    </div>
  );
}

function Modules() {
  const install = `modules_search  { query: "arbitrage" }
modules_install { name: "profitmaker-module-xyz" }   # operator; runs its code on the server
modules_install { url: "https://…/my-module-1.0.0.tgz" }   # the same, from the link of an archive
modules_enable  { id: "xyz" }`;
  const build = `profitmaker module scaffold my-module --dir ./my-module
cd my-module && bun install && bun run build
bun pm pack   # makes the .tgz archive`;
  return (
    <div>
      <P>
        Modules add widgets and server services (data providers among them). Install one from the Module Store (the add menu), the CLI or an agent: by name from the terminal's own list or from npm, or by the https link of its archive. On a shared server only an operator installs and enables them.
      </P>
      <H>Find and install</H>
      <CodeBlock>{install}</CodeBlock>
      <H>Build one</H>
      <CodeBlock>{build}</CodeBlock>
      <P>
        Put the archive online, for example on a GitHub Release, and share its link. Or publish it to npm with the <C>profitmaker-module</C> keyword, so that the search finds it. See <Doc file="modules.md" />.
      </P>
    </div>
  );
}
