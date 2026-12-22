/**
 * Whether anyone may create an account with an email and a password on this
 * server (ALLOW_REGISTRATION, off by default): such an account is fully
 * privileged here, so on a server the internet can reach it stays off.
 */
export const registrationOpen = (env: Record<string, string | undefined> = process.env): boolean =>
  /^(1|true|yes|on)$/i.test((env.ALLOW_REGISTRATION ?? '').trim());
