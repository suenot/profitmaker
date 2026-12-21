#!/usr/bin/env bun
import { Command } from 'commander';
import pkg from '../package.json';
import { runStdio } from '@profitmaker/mcp';
import { registerRegistryCommands } from './registryCli';
import { scaffoldModule } from './scaffold';
import { SERVER_LABEL, doctor, down, openLink, setup, up } from './local';

const program = new Command();

program
  .name('profitmaker')
  .description('Drive a Profitmaker terminal from the shell. Uses PROFITMAKER_URL (default http://localhost:3001) and PROFITMAKER_TOKEN.')
  .version(pkg.version);

// One subcommand per registry command: `profitmaker <domain> <verb> --flags`.
registerRegistryCommands(program);

// The owner's local install (PROFITMAKER_MODE=local, deploy/local/install.sh).
program
  .command('setup')
  .description('Create PROFITMAKER_HOME (~/.profitmaker): config, state/env with generated secrets (600), data, logs, app and agent dirs (700). Safe to run again; secrets are never printed.')
  .option('--home <dir>', 'PROFITMAKER_HOME (default ~/.profitmaker)')
  .option('--port <port>', 'Port of the local server', (v) => Number(v))
  .option('--dry-run', 'Say what would be done, change nothing')
  .action((opts: { home?: string; port?: number; dryRun?: boolean }) => {
    for (const s of setup(opts)) process.stdout.write(`${s.done ? '+' : '='} ${s.what}\n`);
  });
program
  .command('doctor')
  .description('Check the local install: Bun, PROFITMAKER_HOME permissions, secrets, the pinned app, the running server and the launchd agent.')
  .option('--home <dir>', 'PROFITMAKER_HOME (default ~/.profitmaker)')
  .action(async (opts: { home?: string }) => {
    const checks = await doctor(opts);
    for (const c of checks) process.stdout.write(`${c.ok ? '✓' : '✗'} ${c.what}${c.ok || !c.hint ? '' : ` — ${c.hint}`}\n`);
    process.exitCode = checks.every((c) => c.ok) ? 0 : 1;
  });
program
  .command('up')
  .description('Install and start the launchd agent of the local server (macOS).')
  .option('--home <dir>', 'PROFITMAKER_HOME (default ~/.profitmaker)')
  .action(async (opts: { home?: string }) => {
    process.stdout.write(`started ${SERVER_LABEL} (${await up(opts)})\n`);
  });
program
  .command('open')
  .description('Open the local terminal in your browser as its owner: the page gets its page token, the only one that trades (from state/env; never printed).')
  .option('--home <dir>', 'PROFITMAKER_HOME (default ~/.profitmaker)')
  .action(async (opts: { home?: string }) => {
    const link = openLink(opts);
    if (!link) {
      console.error('No page token in state/env: run `profitmaker setup` first.');
      process.exitCode = 1;
      return;
    }
    const { execFile } = await import('node:child_process');
    const { rmSync } = await import('node:fs');
    // The link file holds the token: it goes on every way out, Ctrl-C included.
    const cleanup = () => rmSync(link.file, { force: true });
    const onSignal = () => {
      cleanup();
      process.exit(130);
    };
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
    const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
    const opened = await new Promise<Error | null>((resolve) => execFile(opener, [link.file], (err) => resolve(err)));
    if (opened && process.platform !== 'win32') {
      // explorer answers 1 even when it opened the file; elsewhere a failure is real.
      console.error(`Could not start the browser (${opener}: ${opened.message}). Open this file in it within 2 minutes: ${link.file}`);
      process.exitCode = 1;
      await new Promise((r) => setTimeout(r, 120_000));
    } else {
      console.log(`Opening ${link.url} in your browser.`);
      // The browser reads the file at once; it does not stay on disk.
      await new Promise((r) => setTimeout(r, 15_000));
    }
    cleanup();
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  });

program
  .command('down')
  .description('Stop and unload the launchd agent of the local server; data stays.')
  .action(async () => {
    await down();
    process.stdout.write(`stopped ${SERVER_LABEL}\n`);
  });

// Run the stdio MCP server (stable .mcp.json entrypoint).
program
  .command('mcp')
  .description('Run the Profitmaker MCP server over stdio (for AI agents; see docs/mcp.md).')
  .action(async () => {
    await runStdio();
  });

// `profitmaker module scaffold <name>` — copy the module template with renames.
const moduleCmd = program.command('module').description('Module authoring helpers');
moduleCmd
  .command('scaffold <name>')
  .description('Create a new module from templates/module-template (renames the id everywhere).')
  .option('--dir <dir>', 'Parent directory for the new module (default: the repo modules/ folder, a Bun workspace)')
  .action(async (name: string, opts: { dir?: string }) => {
    try {
      const dest = await scaffoldModule(name, opts.dir);
      const inWorkspace = /[\\/]modules[\\/][^\\/]+$/.test(dest);
      process.stdout.write(
        `Created module at ${dest}\n` +
          (inWorkspace
            ? `Next: bun install (at the repo root), then cd ${dest} && bun run build\n`
            : `Warning: outside the repo's modules/ folder the SDK dependency (workspace:*) will not resolve until @profitmaker/module-sdk is published to npm.\n`),
      );
    } catch (err) {
      process.stderr.write((err instanceof Error ? err.message : String(err)) + '\n');
      process.exitCode = 1;
    }
  });

program.parseAsync(process.argv);
