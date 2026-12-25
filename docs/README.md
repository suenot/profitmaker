# Profitmaker documentation

Profitmaker is a source-available crypto trading terminal built to be taken
apart: widgets on a free canvas, 100+ exchanges through CCXT, your own code as
modules, and AI agents driving it through MCP. Version 4, which these pages
describe, is built with SolidJS 2, Bun and Elysia.

These files are also published at
[profitmaker.cc/docs](https://www.profitmaker.cc/docs/).

## Getting started

| Page | What it covers |
|---|---|
| [Introduction](introduction.md) | What it is, hosted vs self-hosted, how the pieces fit |
| [Hosted quickstart](hosted-quickstart.md) | Sign in at terminal.marketmaker.cc and connect an exchange |
| [Self-host from source](getting-started.md) | Bun, a database, the server and the web client on your machine |
| [Run with Docker](docker.md) | One compose file, plus a reverse proxy for a domain |

## Concepts

| Page | What it covers |
|---|---|
| [Architecture](architecture.md) | Workspaces, data flow, tech stack |
| [Widgets](widgets.md) | Widget types, groups, building new widgets |
| [Data providers](data-providers.md) | CCXT on the server, provider registry, demo mode |
| [State management](state-management.md) | Documents in the browser, live sync with the server |
| [Storage](storage.md) | PostgreSQL or SQLite, and how the schema changes |
| [Conditional orders](conditional-orders.md) | Stop orders the server keeps and places |
| [Remote control](remote-control.md) | How agents and scripts drive the open terminal |

## Guides

| Page | What it covers |
|---|---|
| [Build your first dashboard](guide-first-dashboard.md) | A scalping desk with one instrument group |
| [Drive the terminal with an AI agent](guide-ai-agent.md) | `.mcp.json`, layouts from plain words, live updates |
| [Write your first module](guide-first-module.md) | Scaffold, a backend route, a widget, dev loading |
| [Theming](theming.md) | Theme presets, CSS variables, adding a theme |

## Reference

| Page | What it covers |
|---|---|
| [MCP tools](mcp.md) | Every tool with its parameters |
| [CLI](cli.md) | The `profitmaker` command |
| [Modules and SDK](modules.md) | Manifest, backend context, widget API, publishing |
| [API v2](api-v2.md) | Market and account queries, the stream, commands |
| [Server API](server-api.md) | Sign-in, health, runtime and module routes |
| [Configuration](configuration.md) | Every environment variable |

## More

| Page | What it covers |
|---|---|
| [Key sources](key-sources.md) | Where exchange keys are kept, and how to set that up on your server |
| [Cloudflare Workers](cloudflare.md) | Why the server does not run on Workers, with measurements |
| [Server load](server-load.md) | Memory and CPU of the Bun server and the coming Rust server under the same load |
| [Security](security.md) | Threat model, auth paths, credential tiers |
| [Known issues](known-issues.md) | What does not work yet |
| [FAQ](faq.md) | Short answers |
| [Roadmap](roadmap.md) | What comes next |

Contributing: see [CONTRIBUTING.md](../CONTRIBUTING.md). For agents,
[llms.txt](llms.txt) lists these pages in one file.
