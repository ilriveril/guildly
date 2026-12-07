import { hmac, randomToken, safeEqual } from './crypto';

/**
 * Invite codes are self-authenticating: "<random>.<hmac(random)>".
 * Forged/garbled codes are rejected before touching the database.
 */
export function createInviteCode(key: Buffer): string {
  const nonce = randomToken(12);
  return `${nonce}.${hmac(key, nonce).slice(0, 22)}`;
}

export function isInviteSignatureValid(key: Buffer, code: string): boolean {
  const [nonce, sig, extra] = code.split('.');
  if (!nonce || !sig || extra !== undefined) return false;
  return safeEqual(sig, hmac(key, nonce).slice(0, 22));
}
