import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { doctor, openLink, readEnvFile, renderPlist, setup } from './local';

let dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'pm-home-'));
  dirs.push(d);
  return join(d, 'home');
};
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});
const mode = (p: string) => statSync(p).mode & 0o777;

describe('local install', () => {
  it('creates the home with private modes and secrets, and keeps them on a second run', () => {
    const home = tmp();
    setup({ home, port: 8799 });
    expect(mode(home)).toBe(0o700);
    expect(mode(join(home, 'state'))).toBe(0o700);
    expect(mode(join(home, 'agent', 'sessions'))).toBe(0o700);
    expect(mode(join(home, 'state', 'env'))).toBe(0o600);
    const env = readEnvFile(join(home, 'state', 'env'));
    expect(env.PROFITMAKER_MODE).toBe('local');
    expect(env.PORT).toBe('8799');
    expect(env.API_TOKEN).toMatch(/^[0-9a-f]{48}$/);
    expect(env.PROFITMAKER_PAGE_TOKEN).toMatch(/^[0-9a-f]{64}$/);
    expect(env.PROFITMAKER_PAGE_TOKEN).not.toBe(env.API_TOKEN);
    const again = setup({ home, port: 1234 });
    expect(readEnvFile(join(home, 'state', 'env'))).toEqual(env);
    expect(again.every((s) => !s.done)).toBe(true);
    expect(JSON.parse(readFileSync(join(home, 'config', 'config.json'), 'utf8')).port).toBe(8799);
  });

  it('writes the owner\'s page link to a private file, never to the URL it prints', () => {
    const home = tmp();
    expect(openLink({ home })).toBeNull();
    setup({ home, port: 8798 });
    const env = readEnvFile(join(home, 'state', 'env'));
    const link = openLink({ home })!;
    expect(link.url).toBe('http://127.0.0.1:8798/');
    expect(link.url).not.toContain(env.PROFITMAKER_PAGE_TOKEN!);
    expect(mode(link.file)).toBe(0o600);
    expect(readFileSync(link.file, 'utf8')).toContain(`http://127.0.0.1:8798/#page_token=${env.PROFITMAKER_PAGE_TOKEN}`);
  });

  it('changes nothing on a dry run and never prints a secret', () => {
    const home = tmp();
    const steps = setup({ home, dryRun: true });
    expect(() => statSync(home)).toThrow();
    expect(steps.map((s) => s.what).join('\n')).toContain('values are not printed');
  });

  it('renders the launchd plist for the home', () => {
    expect(renderPlist('<string>__PMHOME__/app</string><string>__HOME__/.bun/bin</string>', '/x/pm')).toContain('/x/pm/app');
  });

  it('reports what is missing', async () => {
    const home = tmp();
    setup({ home, port: 8798 });
    const checks = await doctor({ home, launchd: async () => false });
    const byWhat = Object.fromEntries(checks.map((c) => [c.what.split(' ')[0], c.ok]));
    expect(checks.find((c) => c.what.includes('state/env'))?.ok).toBe(true);
    expect(checks.find((c) => c.what.includes('app/web'))?.ok).toBe(false);
    expect(checks.find((c) => c.what.includes('server on 127.0.0.1:8798'))?.ok).toBe(false);
    expect(byWhat).toBeTruthy();
  });
});
