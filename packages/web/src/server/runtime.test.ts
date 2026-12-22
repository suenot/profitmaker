import { beforeEach, describe, expect, it } from 'vitest';
import { CONTRACT_MAJOR } from '@profitmaker/types/contract/version';
import { clearPageModesForTests, pageMode, rememberMode } from './pageMode';
import { needsSignIn, reloadReason } from './runtime';

beforeEach(clearPageModesForTests);

describe('runtime', () => {
  it('asks for a sign-in unless the server says it has none (a local install)', () => {
    expect(needsSignIn({ features: { sso: true } })).toBe(true);
    expect(needsSignIn({ features: { sso: false } })).toBe(false);
    // Unknown yet: as the hosted terminal, so nothing of an account shows early.
    expect(needsSignIn(null)).toBe(true);
  });

  it('asks for a reload when the server speaks another contract major', () => {
    expect(reloadReason({ contract: { version: '1.0.0', major: CONTRACT_MAJOR }, demo: false }, 'https://a.test')).toBeNull();
    expect(reloadReason({ contract: { version: '9.0.0', major: CONTRACT_MAJOR + 1 }, demo: false }, 'https://a.test')).toMatch(/was updated/);
  });

  it('asks for a reload when the server restarted in the other mode (#201)', () => {
    const contract = { version: '1.0.0', major: CONTRACT_MAJOR };
    rememberMode('https://a.test/', 'demo');
    // The first mode stays: a later read must not turn a paper page into a real one.
    rememberMode('https://a.test', 'live');
    expect(pageMode('https://a.test')).toBe('demo');
    expect(reloadReason({ contract, demo: true }, 'https://a.test')).toBeNull();
    expect(reloadReason({ contract, demo: false }, 'https://a.test')).toMatch(/orders are real now/);
    // Another server has a mode of its own.
    rememberMode('https://b.test', 'live');
    expect(reloadReason({ contract, demo: false }, 'https://b.test')).toBeNull();
    expect(reloadReason({ contract, demo: true }, 'https://b.test')).toMatch(/demo mode/);
  });
});
