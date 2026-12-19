import { describe, it, expect } from 'vitest';
import { Elysia } from 'elysia';
import { apiCors, browserOrigins, devOrigins } from './cors';

/** #91: the REST API answers CORS only for ALLOWED_ORIGINS, like Socket.IO. */

describe('browserOrigins', () => {
  it('falls back to local dev origins when ALLOWED_ORIGINS is unset or blank', () => {
    expect(browserOrigins(undefined, 3001)).toEqual({ origins: devOrigins(3001), fromEnv: false });
    expect(browserOrigins(' , ', 3001)).toEqual({ origins: devOrigins(3001), fromEnv: false });
  });

  it('parses a comma-separated list and trims entries', () => {
    expect(browserOrigins(' https://a.example , https://b.example,', 3001)).toEqual({
      origins: ['https://a.example', 'https://b.example'],
      fromEnv: true,
    });
  });
});

describe('apiCors', () => {
  const app = new Elysia().use(apiCors(['https://terminal.example'])).get('/x', () => 'ok');
  const call = (headers: Record<string, string>, method = 'GET') =>
    app.handle(new Request('http://localhost/x', { method, headers }));

  it('echoes an allowed origin', async () => {
    const res = await call({ Origin: 'https://terminal.example' });
    expect(res.headers.get('access-control-allow-origin')).toBe('https://terminal.example');
    expect(res.headers.get('access-control-allow-credentials')).toBeNull();
  });

  it('gives a foreign origin no allow-origin header', async () => {
    for (const origin of ['https://evil.example', 'http://terminal.example', 'https://terminal.example.evil.example']) {
      const res = await call({ Origin: origin });
      expect(res.headers.get('access-control-allow-origin')).toBeNull();
    }
  });

  it('refuses a foreign preflight', async () => {
    const res = await call(
      { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'DELETE' },
      'OPTIONS',
    );
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('serves requests without an Origin (CLI, MCP, server-to-server)', async () => {
    const res = await call({});
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('ok');
  });

  it('lets the terminal send X-Profitmaker-Expect-Mode cross-origin (#201)', async () => {
    const res = await call(
      {
        Origin: 'https://terminal.example',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type, authorization, x-profitmaker-expect-mode',
      },
      'OPTIONS',
    );
    expect(res.headers.get('access-control-allow-origin')).toBe('https://terminal.example');
    expect(res.headers.get('access-control-allow-headers')?.toLowerCase()).toContain('x-profitmaker-expect-mode');
  });
});
