# Run Profitmaker on your Mac

The local terminal runs on your own computer: the server and the web client
listen on 127.0.0.1 only, start with macOS (launchd), and keep your data on
your disk in `~/.profitmaker`. No cloud account is needed.

## Install

You need macOS, git and [Bun](https://bun.sh) 1.3 or newer.

```bash
git clone https://github.com/suenot/profitmaker.git
cd profitmaker
bash deploy/local/install.sh
open http://127.0.0.1:8770
```

The page connects by itself: the server hands it the API token at `GET /local-config`, and only to a same-origin page of this server on loopback. That token reads and writes the terminal but does not trade. To trade, open the terminal with `bun ~/.profitmaker/app/packages/cli/src/bin.ts open` (the installer prints the command for a custom home): it gives the page its own page token (`PROFITMAKER_PAGE_TOKEN` from `state/env`) in the URL fragment, never through an endpoint. Then add exchange accounts in the page (the key button in the header): their keys go to this computer's keychain. See docs/security.md, "Key Sources and Local Mode". An MCP client connects to `http://127.0.0.1:<port>/mcp` with the API token (docs/guide-ai-agent.md).

To update after a release: `git pull`, then run `bash deploy/local/install.sh` again. Options:
- `--dry-run` shows the steps without changing anything.
- `--no-launchd` installs without starting the service; start it with `run-server.sh`.
- `--port N` picks the port (default 8770).
- `PROFITMAKER_HOME=/path` picks another home.

## How it runs

- **Server and page:** http://127.0.0.1:8770, one origin, launchd agent `com.suenot.profitmaker-server`.
- **Mode:** `PROFITMAKER_MODE=local`. The server refuses any request whose Host is not its own loopback name, which protects against DNS rebinding. It stores data in SQLite (`data/profitmaker.sqlite`).
- **Home** (`~/.profitmaker`, mode 700):
  - `state/env` holds the generated secrets (600);
  - `config/`, `data/` and `logs/server.log`;
  - `app/` is a pinned copy of the committed checkout (`git archive HEAD`) with its dependencies and the built web client, so editing the checkout never changes the running service;
  - `agent/` belongs to the agent host: its copy in `agent/app`, and `agent/work` and `agent/sessions` for the agent's files.
- **Commands** (`bun ~/.profitmaker/app/packages/cli/src/bin.ts …`, or `profitmaker …` when the CLI is installed):
  - `setup` creates the home and secrets and is safe to run again;
  - `doctor` checks the install;
  - `up` and `down` start and stop the launchd agent. `down` keeps your data.

## Your own AI agent next to it

[profitmaker-agent](https://github.com/suenot/profitmaker-agent) runs your Claude Code or Codex beside the terminal, on http://127.0.0.1:8772. Install the terminal first, then:

```bash
git clone https://github.com/suenot/profitmaker-agent.git
cd profitmaker-agent
bash deploy/local/install.sh
```

Or install both at once from [terminal-workspace](https://github.com/suenot/terminal-workspace).

While the agent host runs, the page has a robot button in the header. It, or Ctrl+`, opens the agent in a column at the right edge ([guide](../../docs/guide-ai-agent.md)). Reload the page after the first start of the host. The page needs its page token for this, so open it with `profitmaker open`.

## Try it without keys

`PROFITMAKER_DEMO=1` in the server's environment runs the local terminal on an invented market. Accounts you add then trade on paper, and their keys stay in the server's memory: the keychain is not opened, and a restart forgets them.

## Linux

On Linux the installer skips launchd: start `deploy/local/run-server.sh` with your own service manager.
