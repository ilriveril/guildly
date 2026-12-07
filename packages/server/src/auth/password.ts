import argon2 from 'argon2';

/**
 * Argon2id parameters — OWASP Password Storage Cheat Sheet baseline
 * (m=19 MiB, t=2, p=1). Raise memoryCost on beefier hosts.
 */
const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

export function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, ARGON2_OPTIONS);
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

let dummyHash: Promise<string> | undefined;

/**
 * Burn an equivalent amount of time when the user does not exist, so login
 * timing does not reveal which usernames are registered.
 */
export async function verifyDummyPassword(password: string): Promise<false> {
  dummyHash ??= hashPassword('guildly-timing-equalizer');
  await verifyPassword(await dummyHash, password);
  return false;
}

export function needsRehash(hash: string): boolean {
  return argon2.needsRehash(hash, ARGON2_OPTIONS);
}
