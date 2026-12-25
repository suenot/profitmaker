import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  process.env.ALLOW_REGISTRATION = 'true';
  return {
    rows: [] as Array<Record<string, unknown>>,
    verifyPassword: vi.fn(),
    createSession: vi.fn(),
    register: vi.fn(),
  };
});

vi.mock('../db', async () => {
  const { UniqueViolation } = await import('../db/repositories');
  return {
    UniqueViolation,
    repos: {
      users: { findByEmail: async () => mocks.rows[0] ?? null },
      register: (...args: unknown[]) => mocks.register(...args),
    },
  };
});

vi.mock('../services/auth', () => ({
  hashPassword: vi.fn(async () => 'hash'),
  verifyPassword: (...args: unknown[]) => mocks.verifyPassword(...args),
  createSession: (...args: unknown[]) => mocks.createSession(...args),
  validateSession: vi.fn(),
  deleteSession: vi.fn(),
  generateToken: () => 'session-token',
  hashSessionToken: (token: string) => `hashed:${token}`,
  sessionExpiry: () => new Date('2027-01-18T00:00:00Z'),
}));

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

  it('counts attempts sent at the same time', async () => {
    const all = await Promise.all(Array.from({ length: 25 }, () => login(USER.email, 'wrong')));
    expect(all.filter((res) => res.status === 401)).toHaveLength(10);
    expect(mocks.verifyPassword).toHaveBeenCalledTimes(10);
  });

  it('counts no successful login against the IP', async () => {
    for (let i = 0; i < 35; i++) expect((await login(USER.email, 'right')).status).toBe(200);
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

describe('POST /api/auth/register provisioning (#92)', () => {
  const NEW_USER = { id: 'u2', email: 'new@example.com', name: null };

  function register(email = 'New@Example.com') {
    return authRoutes.handle(
      new Request('http://localhost/api/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password: 'secret-1' }),
      }),
    );
  }

  beforeEach(() => {
    mocks.rows = [];
    mocks.register.mockReset();
    mocks.register.mockResolvedValue(NEW_USER);
  });

  it('creates the user, session and workspace in one repository call (one transaction)', async () => {
    const res = await register();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ user: NEW_USER, token: 'session-token' });
    expect(mocks.register).toHaveBeenCalledTimes(1);
    const [user, session, workspace] = mocks.register.mock.calls[0]!;
    expect(user).toEqual({ email: 'new@example.com', passwordHash: 'hash', name: null });
    expect(session).toEqual({ token: 'hashed:session-token', expiresAt: new Date('2027-01-18T00:00:00Z') });
    expect(workspace.dashboard.title).toBe('Main Dashboard');
  });

  it('fails the request when provisioning fails, so the transaction rolls back', async () => {
    mocks.register.mockRejectedValue(new Error('insert widgets failed'));
    const res = await register();
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json().catch(() => ({})))).not.toContain('session-token');
  });

  it('answers 409 when a concurrent registration wins the unique index', async () => {
    const { UniqueViolation } = await import('../db/repositories');
    mocks.register.mockRejectedValue(new UniqueViolation());
    const res = await register();
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'Email already registered' });
  });
});
