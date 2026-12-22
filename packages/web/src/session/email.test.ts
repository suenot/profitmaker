import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSignal, flush } from 'solid-js';
import { EMAIL_SESSION_KEY, createEmailSession } from './email';

const ADA = { id: 'u1', email: 'ada@example.com', name: null };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

type Answer = (url: string, init: RequestInit) => Response | Promise<Response>;
let answer: Answer;
const fetched = vi.fn(async (url: string, init: RequestInit = {}) => answer(String(url), init));
const auth = (call: number) => new Headers(fetched.mock.calls[call]![1]!.headers).get('authorization');

beforeEach(() => {
  localStorage.clear();
  fetched.mockClear();
  answer = (url) => (url.endsWith('/login') ? json({ user: ADA, token: 'tok-1' }) : json({}));
  vi.stubGlobal('fetch', fetched);
});
afterEach(() => vi.unstubAllGlobals());

const make = (base = 'https://desk.example') => {
  const [url, setUrl] = createSignal(base);
  return { session: createEmailSession({ storage: localStorage, baseUrl: url }), setUrl };
};

describe('email session', () => {
  it('signs in, survives a reload and never keeps the password', async () => {
    const { session } = make();
    expect(session.state()).toBe('none');
    await session.signIn(' ada@example.com ', 'correct horse');
    flush();
    expect(JSON.parse(String(fetched.mock.calls[0]![1]!.body))).toEqual({ email: 'ada@example.com', password: 'correct horse' });
    expect(session.state()).toBe('in');
    expect(session.token()).toBe('tok-1');
    expect(session.user()).toEqual(ADA);
    expect(session.holderOf('tok-1')).toBe('u1');
    expect(localStorage.getItem(EMAIL_SESSION_KEY)).not.toContain('correct horse');
    expect(make().session.token()).toBe('tok-1');
  });

  it('belongs to the server that gave it', async () => {
    const { session, setUrl } = make();
    await session.signIn('ada@example.com', 'pw');
    setUrl('https://other.example');
    flush();
    expect(session.token()).toBeUndefined();
    expect(session.state()).toBe('none');
    setUrl('https://desk.example/');
    flush();
    expect(session.token()).toBe('tok-1');
  });

  it('says what a refusal means', async () => {
    const { session } = make();
    const refused = async (status: number, error: string) => {
      answer = () => json({ error }, status);
      return session.signIn('ada@example.com', 'pw').then(
        () => 'signed in',
        (e: Error) => e.message,
      );
    };
    expect(await refused(401, 'Invalid email or password')).toBe('Wrong email or password.');
    expect(await refused(403, 'closed')).toBe('This server takes no new accounts. Ask whoever runs it for one.');
    expect(await refused(409, 'Email already registered')).toBe('This email already has an account here. Sign in instead.');
    expect(await refused(429, 'slow down')).toBe('Too many failed attempts. Wait a few minutes and try again.');
    expect(session.state()).toBe('none');
  });

  it('ends when the server refuses it, and keeps the email for the form', async () => {
    const { session } = make();
    await session.signIn('ada@example.com', 'pw');
    answer = () => json({ error: 'Invalid or expired session' }, 401);
    await session.check();
    flush();
    expect(auth(1)).toBe('Bearer tok-1');
    expect(session.state()).toBe('ended');
    expect(session.token()).toBeUndefined();
    expect(session.lastEmail()).toBe('ada@example.com');
  });

  it('stays when the server does not answer', async () => {
    const { session } = make();
    await session.signIn('ada@example.com', 'pw');
    answer = () => Promise.reject(new TypeError('Failed to fetch'));
    await session.check();
    expect(session.state()).toBe('in');
  });

  it('signs out here at once and on the server', async () => {
    const { session } = make();
    await session.signIn('ada@example.com', 'pw');
    answer = () => Promise.reject(new TypeError('Failed to fetch'));
    await session.signOut();
    flush();
    expect(fetched.mock.calls[1]![0]).toBe('https://desk.example/api/auth/logout');
    expect(auth(1)).toBe('Bearer tok-1');
    expect(session.state()).toBe('none');
    expect(localStorage.getItem(EMAIL_SESSION_KEY)).toBeNull();
  });
});
