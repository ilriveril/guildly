import { authenticator } from 'otplib';
import QRCode from 'qrcode';
import { decrypt, encrypt } from './crypto';

// Allow ±1 step (30s) of clock drift.
authenticator.options = { window: 1 };

export function generateTotpSecret(): string {
  return authenticator.generateSecret();
}

export function encryptTotpSecret(key: Buffer, secret: string): string {
  return encrypt(key, secret);
}

export function verifyTotp(key: Buffer, encryptedSecret: string, code: string): boolean {
  try {
    const secret = decrypt(key, encryptedSecret);
    return authenticator.verify({ token: code, secret });
  } catch {
    return false;
  }
}

export async function buildTotpProvisioning(username: string, issuer: string, secret: string) {
  const otpauthUrl = authenticator.keyuri(username, issuer, secret);
  const qrDataUrl = await QRCode.toDataURL(otpauthUrl, { margin: 1, width: 220 });
  return { otpauthUrl, qrDataUrl, secret };
}
