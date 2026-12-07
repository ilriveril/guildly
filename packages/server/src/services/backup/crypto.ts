import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import argon2 from 'argon2';

const VAULT_MAGIC = Buffer.from('GLY1', 'utf8'); // 4-byte magic identifier
const IV_LENGTH = 12; // AES-GCM standard IV
const TAG_LENGTH = 16; // AES-GCM authentication tag length

/**
 * Derives a 32-byte key from a user recovery passphrase using Argon2id.
 */
export async function derivePassphraseKey(passphrase: string, salt: Buffer): Promise<Buffer> {
  const rawKey = await argon2.hash(passphrase, {
    type: argon2.argon2id,
    memoryCost: 19_456,
    timeCost: 2,
    parallelism: 1,
    hashLength: 32,
    salt,
    raw: true,
  });
  return Buffer.from(rawKey);
}

/**
 * Derives a 32-byte key from the instance GUILDLY_SECRET using HKDF-SHA256.
 */
export function deriveInstanceBackupKey(secret: string): Buffer {
  return Buffer.from(hkdfSync('sha256', secret, 'guildly.backup.v1', 'instance-seal', 32));
}

/**
 * Generates a cryptographically random 16-byte salt for Argon2id key derivation.
 */
export function generateSalt(bytes = 16): Buffer {
  return randomBytes(bytes);
}

/**
 * Encrypts a binary payload with AES-256-GCM.
 * Packed envelope format:
 * [4-byte MAGIC ('GLY1')] [12-byte IV] [16-byte AuthTag] [Ciphertext...]
 */
export function encryptVaultBuffer(key: Buffer, plaintext: Buffer): Buffer {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();

  return Buffer.concat([VAULT_MAGIC, iv, tag, ciphertext]);
}

/**
 * Decrypts a binary payload encrypted with AES-256-GCM.
 */
export function decryptVaultBuffer(key: Buffer, encryptedPayload: Buffer): Buffer {
  if (encryptedPayload.length < VAULT_MAGIC.length + IV_LENGTH + TAG_LENGTH) {
    throw new Error('Malformed backup vault payload: buffer is too short.');
  }

  const magic = encryptedPayload.subarray(0, VAULT_MAGIC.length);
  if (!magic.equals(VAULT_MAGIC)) {
    throw new Error('Invalid backup archive envelope: unrecognized magic header.');
  }

  let offset = VAULT_MAGIC.length;
  const iv = encryptedPayload.subarray(offset, offset + IV_LENGTH);
  offset += IV_LENGTH;
  const tag = encryptedPayload.subarray(offset, offset + TAG_LENGTH);
  offset += TAG_LENGTH;
  const ciphertext = encryptedPayload.subarray(offset);

  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new Error('Failed to decrypt backup vault payload. Passphrase or instance secret may be incorrect.');
  }
}
