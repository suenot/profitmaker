import { describe, expect, it } from 'vitest';
import { CONTRACT_MAJOR } from '@profitmaker/types/contract/version';
import { needsReload, needsSignIn } from './runtime';

describe('runtime', () => {
  it('asks for a sign-in unless the server says it has none (a local install)', () => {
    expect(needsSignIn({ features: { sso: true } })).toBe(true);
    expect(needsSignIn({ features: { sso: false } })).toBe(false);
    // Unknown yet: as the hosted terminal, so nothing of an account shows early.
    expect(needsSignIn(null)).toBe(true);
  });

  it('asks for a reload when the server speaks another contract major', () => {
    expect(needsReload({ contract: { version: '1.0.0', major: CONTRACT_MAJOR } })).toBe(false);
    expect(needsReload({ contract: { version: '9.0.0', major: CONTRACT_MAJOR + 1 } })).toBe(true);
  });
});
