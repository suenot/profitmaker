import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  verifyPassword: vi.fn(),
  createSession: vi.fn(),
}));

vi.mock('../db', () => ({
  db: {
    select: () => ({ from: () => ({ where: () => ({ limit: async () => mocks.rows }) }) }),
  },
}));

vi.mock('../services/auth', () => ({
  hashPassword: vi.fn(),
  verifyPassword: (...args: unknown[]) => mocks.verifyPassword(...args),
  createSession: (...args: unknown[]) => mocks.createSession(...args),
  validateSession: vi.fn(),
  deleteSession: vi.fn(),
}));

vi.mock('../services/defaultDashboard', () => ({ createDefaultDashboard: vi.fn() }));

const { authRoutes } = await import('./auth');
const { resetLoginThrottle } = await import('../services/loginThrottle');

const USER = { id: 'u1', email: 'trader@example.com', name: 'T', passwordHash: 'hash' };

function login(email: string, password: string, ip = '198.51.100.1') {
  return authRoutes.handle(
    new Request('http://localhost/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-real-ip': ip },
      body: JSON.stringify({ email, password }),
    }),
  );
}

beforeEach(() => {
  resetLoginThrottle();
  mocks.rows = [USER];
  mocks.verifyPassword.mockReset();
  mocks.verifyPassword.mockImplementation(async (password: string) => password === 'right');
  mocks.createSession.mockReset();
  mocks.createSession.mockResolvedValue('session-token');
});

describe('POST /api/auth/login throttle', () => {
  it('locks an email after 10 failures and skips bcrypt while locked', async () => {
    for (let i = 0; i < 10; i++) expect((await login(USER.email, 'wrong')).status).toBe(401);
    mocks.verifyPassword.mockClear();

    const res = await login(USER.email, 'right');
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('900');
    expect(mocks.verifyPassword).not.toHaveBeenCalled();
  });

  it('locks an unknown email the same way, so a lock does not reveal an account', async () => {
    mocks.rows = [];
    for (let i = 0; i < 10; i++) expect((await login('nobody@example.com', 'x')).status).toBe(401);
    expect((await login('nobody@example.com', 'x')).status).toBe(429);
  });

  it('matches the email case-insensitively', async () => {
    for (let i = 0; i < 10; i++) await login('Trader@Example.com', 'wrong');
    expect((await login('trader@example.com', 'right')).status).toBe(429);
  });

  it('a successful login clears the email counter', async () => {
    for (let i = 0; i < 9; i++) await login(USER.email, 'wrong');
    expect((await login(USER.email, 'right')).status).toBe(200);
    for (let i = 0; i < 9; i++) expect((await login(USER.email, 'wrong')).status).toBe(401);
  });

  it('locks one IP after 30 failures across many emails, not other IPs', async () => {
    mocks.rows = [];
    for (let i = 0; i < 30; i++) await login(`user${i}@example.com`, 'x', '198.51.100.66');
    expect((await login('fresh@example.com', 'x', '198.51.100.66')).status).toBe(429);
    expect((await login('fresh@example.com', 'x', '198.51.100.67')).status).toBe(401);
  });
});
