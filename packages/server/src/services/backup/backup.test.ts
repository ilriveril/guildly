import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { gunzipSync, gzipSync } from 'node:zlib';
import { packTarGz, unpackTarGz, sanitizeTarPath } from './tar';
import {
  deriveInstanceBackupKey,
  derivePassphraseKey,
  encryptVaultBuffer,
  decryptVaultBuffer,
  generateSalt,
} from './crypto';
import { rekeySecrets, unpackAndDecryptBackup, executeRestore } from './restore-engine';
import { decrypt, deriveKey, encrypt } from '../../auth/crypto';

describe('Backup Tar & Cryptography', () => {
  it('correctly packs and unpacks tar.gz entries', () => {
    const entries = [
      { name: 'manifest.json', data: Buffer.from(JSON.stringify({ test: 'manifest' }), 'utf8') },
      { name: 'uploads/hello.txt', data: Buffer.from('Hello sovereign homelab!', 'utf8') },
      { name: 'deep/nested/path/to/resource.dat', data: Buffer.from([1, 2, 3, 4, 5]) },
    ];

    const packed = packTarGz(entries);
    expect(packed).toBeInstanceOf(Buffer);
    expect(packed.length).toBeGreaterThan(0);

    const unpacked = unpackTarGz(packed);
    expect(unpacked.length).toBe(3);
    expect(unpacked[0]!.name).toBe('manifest.json');
    expect(unpacked[0]!.data.toString('utf8')).toBe(JSON.stringify({ test: 'manifest' }));
    expect(unpacked[1]!.name).toBe('uploads/hello.txt');
    expect(unpacked[1]!.data.toString('utf8')).toBe('Hello sovereign homelab!');
    expect(unpacked[2]!.name).toBe('deep/nested/path/to/resource.dat');
    expect(Array.from(unpacked[2]!.data)).toEqual([1, 2, 3, 4, 5]);
  });

  it('correctly encrypts and decrypts with instance secret key', () => {
    const secret = 'some-very-secure-guildly-secret-32-chars-long';
    const key = deriveInstanceBackupKey(secret);
    const plaintext = Buffer.from('Database snapshot content in JSON format', 'utf8');

    const encrypted = encryptVaultBuffer(key, plaintext);
    expect(encrypted.subarray(0, 4).toString('utf8')).toBe('GLY1');

    const decrypted = decryptVaultBuffer(key, encrypted);
    expect(decrypted.toString('utf8')).toBe(plaintext.toString('utf8'));
  });

  it('correctly derives Argon2id key and encrypts/decrypts with passphrase', async () => {
    const passphrase = 'MySecretHomelabPassword123!';
    const salt = generateSalt(16);
    const key = await derivePassphraseKey(passphrase, salt);
    const plaintext = Buffer.from('Secret data with TOTP keys', 'utf8');

    const encrypted = encryptVaultBuffer(key, plaintext);
    const decrypted = decryptVaultBuffer(key, encrypted);
    expect(decrypted.toString('utf8')).toBe('Secret data with TOTP keys');

    // Wrong passphrase should fail decryption
    const wrongKey = await derivePassphraseKey('WrongPassword!', salt);
    expect(() => decryptVaultBuffer(wrongKey, encrypted)).toThrow(/Failed to decrypt/);
  });
});

describe('Transparent Secret Re-Keying', () => {
  it('transparently re-encrypts TOTP secrets and bot API keys when target secret differs', () => {
    const serverA_Secret = 'server-a-super-secret-key-32-chars-long';
    const serverB_Secret = 'server-b-brand-new-disaster-recovery-key';

    const sourceTotpKey = deriveKey(serverA_Secret, 'totp-encryption');
    const sourceBotKey = deriveKey(serverA_Secret, 'bot-api-keys');

    const originalTotpPlain = 'JBSWY3DPEHPK3PXP';
    const originalBotApiPlain = 'sk-ant-api03-secret-ai-token-12345';

    const encryptedTotp = encrypt(sourceTotpKey, originalTotpPlain);
    const encryptedBotKey = encrypt(sourceBotKey, originalBotApiPlain);

    const mockDump: any = {
      users: [
        { id: 'user-1', username: 'alice', totpSecret: encryptedTotp },
        { id: 'user-2', username: 'bob', totpSecret: null },
      ],
      botConfigs: [
        { id: 'bot-1', name: 'Mogwai', apiKeyEncrypted: encryptedBotKey },
        { id: 'bot-2', name: 'BuiltinBot', apiKeyEncrypted: null },
      ],
    };

    const sourceSecretsMeta = {
      sourceTotpKeyHex: sourceTotpKey.toString('hex'),
      sourceBotKeyHex: sourceBotKey.toString('hex'),
    };

    // Execute re-keying for Server B
    const result = rekeySecrets(mockDump, sourceSecretsMeta, serverB_Secret);

    expect(result.totpCount).toBe(1);
    expect(result.botsCount).toBe(1);

    // Verify Server B can now decrypt them with Server B's keys
    const targetTotpKey = deriveKey(serverB_Secret, 'totp-encryption');
    const targetBotKey = deriveKey(serverB_Secret, 'bot-api-keys');

    const decryptedTotp = decrypt(targetTotpKey, mockDump.users[0].totpSecret);
    const decryptedBotKey = decrypt(targetBotKey, mockDump.botConfigs[0].apiKeyEncrypted);

    expect(decryptedTotp).toBe(originalTotpPlain);
    expect(decryptedBotKey).toBe(originalBotApiPlain);
  });
});

describe('Archive Unpacking & Validation', () => {
  it('correctly unpacks, decrypts, and verifies archive created with passphrase', async () => {
    const passphrase = 'DisasterRecoveryPassword!';
    const salt = generateSalt(16);
    const key = await derivePassphraseKey(passphrase, salt);

    const mockDump = {
      guilds: [{ id: 'guild-1', name: 'Sovereign Guild' }],
      users: [{ id: 'user-1', username: 'owner' }],
      roles: [],
      guildMembers: [],
      categories: [],
      channels: [],
      channelManagers: [],
      channelParticipants: [],
      messages: [],
      messageReactions: [],
      invites: [],
      botConfigs: [],
      webhooks: [],
      attachments: [],
      channelCanvases: [],
      auditLogs: [],
      guildBans: [],
      pushSubscriptions: [],
      soundboardSounds: [],
      playlists: [],
      playlistTracks: [],
    };

    const secretsMeta = {
      sourceTotpKeyHex: 'abcdef0123456789',
      sourceBotKeyHex: '9876543210fedcba',
    };

    const encryptedDb = encryptVaultBuffer(key, Buffer.from(JSON.stringify(mockDump), 'utf8'));
    const encryptedSecrets = encryptVaultBuffer(key, Buffer.from(JSON.stringify(secretsMeta), 'utf8'));

    const manifest = {
      version: 1,
      format: 'guildly.vault.v1',
      createdAt: new Date().toISOString(),
      guildId: 'guild-1',
      guildName: 'Sovereign Guild',
      encryptionMode: 'passphrase',
      encryptionSalt: salt.toString('base64url'),
      encryptionKdf: 'argon2id',
      includeAttachments: true,
      databaseRecordsCount: { guilds: 1, users: 1 },
      uploadsCount: 1,
      uploadsSizeBytes: 13,
    };

    const entries = [
      { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest), 'utf8') },
      { name: 'database.vault', data: encryptedDb },
      { name: 'secrets.vault', data: encryptedSecrets },
      { name: 'uploads/avatars/test.png', data: Buffer.from('fake image png') },
    ];

    const tarGzBuffer = packTarGz(entries);

    // Decrypt with correct passphrase
    const decrypted = await unpackAndDecryptBackup(tarGzBuffer, 'dummy-secret', passphrase);
    expect(decrypted.manifest.guildName).toBe('Sovereign Guild');
    expect(decrypted.dump.guilds[0]?.name).toBe('Sovereign Guild');
    expect(decrypted.sourceSecretsMeta.sourceTotpKeyHex).toBe('abcdef0123456789');
    expect(decrypted.uploadFiles.length).toBe(1);
    expect(decrypted.uploadFiles[0]!.relPath).toBe('avatars/test.png');
    expect(decrypted.uploadFiles[0]!.data.toString('utf8')).toBe('fake image png');

    // Attempting with wrong passphrase should fail
    await expect(unpackAndDecryptBackup(tarGzBuffer, 'dummy-secret', 'WrongPassword123')).rejects.toThrow(
      /recovery passphrase is incorrect/,
    );
  });

  describe('Zip Slip & Directory Traversal Defense', () => {
    it('sanitizeTarPath rejects path traversal sequences and malicious characters', () => {
      expect(() => sanitizeTarPath('../evil.txt')).toThrow(/Path traversal attempt/);
      expect(() => sanitizeTarPath('../../etc/passwd')).toThrow(/Path traversal attempt/);
      expect(() => sanitizeTarPath('uploads/../../etc/shadow')).toThrow(/Path traversal attempt/);
      expect(() => sanitizeTarPath('..')).toThrow(/Path traversal attempt/);
      expect(() => sanitizeTarPath('foo/../../../bar')).toThrow(/Path traversal attempt/);

      // Normal safe entries normalize cleanly
      expect(sanitizeTarPath('uploads/images/avatar.png')).toBe('uploads/images/avatar.png');
      expect(sanitizeTarPath('/manifest.json')).toBe('manifest.json');
      expect(sanitizeTarPath('uploads\\nested\\file.txt')).toBe('uploads/nested/file.txt');
    });

    it('unpackTarGz rejects archives containing path traversal entries', () => {
      // Craft archive with malicious entry
      const maliciousEntries = [
        { name: 'manifest.json', data: Buffer.from('{}') },
        { name: 'uploads/../../etc/passwd', data: Buffer.from('root:x:0:0::/root:/bin/bash') },
      ];
      const buffer = packTarGz(maliciousEntries);
      expect(() => unpackTarGz(buffer)).toThrow(/Path traversal attempt/);
    });

    it('executeRestore rejects upload files with traversal relative paths', async () => {
      const mockPrisma: any = new Proxy(
        {
          $transaction: async (cb: any) => cb(mockPrisma),
        },
        {
          get(target: any, prop: string) {
            if (prop in target) return target[prop];
            return {
              deleteMany: async () => ({ count: 0 }),
              create: async () => ({}),
              count: async () => 0,
            };
          },
        },
      );

      const maliciousDecrypted: any = {
        manifest: { version: 1, format: 'guildly.vault.v1' },
        dump: {
          guilds: [],
          users: [],
          roles: [],
          guildMembers: [],
          categories: [],
          channels: [],
          channelManagers: [],
          channelParticipants: [],
          messages: [],
          messageReactions: [],
          invites: [],
          botConfigs: [],
          webhooks: [],
          attachments: [],
          channelCanvases: [],
          auditLogs: [],
          guildBans: [],
          pushSubscriptions: [],
          soundboardSounds: [],
          playlists: [],
          playlistTracks: [],
        },
        sourceSecretsMeta: { sourceTotpKeyHex: '00', sourceBotKeyHex: '00' },
        uploadFiles: [
          {
            relPath: '../../evil.sh',
            data: Buffer.from('#!/bin/bash\necho pwned'),
          },
        ],
      };

      await expect(
        executeRestore(mockPrisma, 'secret', './tmp/test-uploads', maliciousDecrypted),
      ).rejects.toThrow(/Path traversal attempt/);
    });

    it('rejects tar entries with negative or non-octal size fields', () => {
      const valid = packTarGz([{ name: 'manifest.json', data: Buffer.from('{}', 'utf8') }]);
      const rawTar = gunzipSync(valid);
      // Corrupt size header (offset 124..136) with a negative decimal string
      rawTar.write('-0000000001\0', 124, 12, 'ascii');
      const tampered = gzipSync(rawTar);

      expect(() => unpackTarGz(tampered)).toThrow(/invalid octal/);
    });

    it('rejects archives when secrets.vault or uploads fail checksum verification', async () => {
      const secret = 'checksum-test-secret-key-at-least-32-chars';
      const encKey = deriveInstanceBackupKey(secret);
      const manifest = {
        version: 1,
        format: 'guildly.vault.v1',
        createdAt: new Date().toISOString(),
        guildId: 'g1',
        guildName: 'Test Guild',
        instanceVersion: '1.0.0',
        encryptionMode: 'instance_secret',
        includeAttachments: true,
        databaseRecordsCount: {},
        uploadsCount: 1,
        uploadsSizeBytes: 5,
        isPreRestoreRollback: false,
      };
      const dbVault = encryptVaultBuffer(encKey, Buffer.from(JSON.stringify({ guilds: [] }), 'utf8'));
      const secretsVault = encryptVaultBuffer(
        encKey,
        Buffer.from(JSON.stringify({ sourceTotpKeyHex: '00', sourceBotKeyHex: '00' }), 'utf8'),
      );
      const uploadBytes = Buffer.from('hello', 'utf8');

      // 1. Tampered secrets.vault checksum
      const badSecretsArchive = packTarGz([
        { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest), 'utf8') },
        {
          name: 'checksums.json',
          data: Buffer.from(
            JSON.stringify({
              'database.vault': createHash('sha256').update(dbVault).digest('hex'),
              'secrets.vault': '0'.repeat(64),
              'uploads/hello.txt': createHash('sha256').update(uploadBytes).digest('hex'),
            }),
            'utf8',
          ),
        },
        { name: 'database.vault', data: dbVault },
        { name: 'secrets.vault', data: secretsVault },
        { name: 'uploads/hello.txt', data: uploadBytes },
      ]);
      await expect(unpackAndDecryptBackup(badSecretsArchive, secret)).rejects.toThrow(
        /Checksum mismatch: secrets\.vault/,
      );

      // 2. Tampered upload checksum
      const badUploadArchive = packTarGz([
        { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest), 'utf8') },
        {
          name: 'checksums.json',
          data: Buffer.from(
            JSON.stringify({
              'database.vault': createHash('sha256').update(dbVault).digest('hex'),
              'secrets.vault': createHash('sha256').update(secretsVault).digest('hex'),
              'uploads/hello.txt': 'f'.repeat(64),
            }),
            'utf8',
          ),
        },
        { name: 'database.vault', data: dbVault },
        { name: 'secrets.vault', data: secretsVault },
        { name: 'uploads/hello.txt', data: uploadBytes },
      ]);
      await expect(unpackAndDecryptBackup(badUploadArchive, secret)).rejects.toThrow(
        /Checksum mismatch: upload/,
      );
    });

    it('executeRestore restores userNotificationSounds & preferences and stays backward-compatible when omitted', async () => {
      const createdSounds: any[] = [];
      const createdPrefs: any[] = [];
      const mockPrisma: any = new Proxy(
        {
          $transaction: async (cb: any) => cb(mockPrisma),
          userNotificationSound: {
            deleteMany: async () => ({ count: 0 }),
            create: async ({ data }: any) => {
              createdSounds.push(data);
              return data;
            },
          },
          userNotificationSoundPreference: {
            deleteMany: async () => ({ count: 0 }),
            create: async ({ data }: any) => {
              createdPrefs.push(data);
              return data;
            },
          },
        },
        {
          get(target: any, prop: string) {
            if (prop in target) return target[prop];
            return {
              deleteMany: async () => ({ count: 0 }),
              create: async () => ({}),
              count: async () => 0,
            };
          },
        },
      );

      const baseDump = {
        guilds: [],
        users: [],
        roles: [],
        guildMembers: [],
        categories: [],
        channels: [],
        channelManagers: [],
        channelParticipants: [],
        messages: [],
        messageReactions: [],
        invites: [],
        botConfigs: [],
        webhooks: [],
        attachments: [],
        channelCanvases: [],
        auditLogs: [],
        guildBans: [],
        pushSubscriptions: [],
        soundboardSounds: [],
        playlists: [],
        playlistTracks: [],
      };

      // 1. Legacy backup without notification sound tables restores cleanly
      const legacyResult = await executeRestore(mockPrisma, 'secret', './tmp/test-uploads-legacy', {
        manifest: { version: 1, format: 'guildly.vault.v1' } as any,
        dump: baseDump as any,
        sourceSecretsMeta: { sourceTotpKeyHex: '00', sourceBotKeyHex: '00' },
        uploadFiles: [],
      });
      expect(legacyResult.success).toBe(true);
      expect(createdSounds).toHaveLength(0);
      expect(createdPrefs).toHaveLength(0);

      // 2. Backup containing userNotificationSounds & preferences restores them
      const nowIso = new Date().toISOString();
      const withSoundsResult = await executeRestore(
        mockPrisma,
        'secret',
        './tmp/test-uploads-legacy',
        {
          manifest: { version: 1, format: 'guildly.vault.v1' } as any,
          dump: {
            ...baseDump,
            userNotificationSounds: [
              {
                id: '11111111-1111-4111-8111-111111111111',
                userId: 'user-1',
                name: 'Custom Bell',
                storageKey: 'notif_test.wav',
                mimeType: 'audio/wav',
                sizeBytes: 1024,
                durationSec: 1.2,
                createdAt: nowIso,
              },
            ],
            userNotificationSoundPreferences: [
              {
                id: '22222222-2222-4222-8222-222222222222',
                userId: 'user-1',
                event: 'mention',
                selection: 'custom:11111111-1111-4111-8111-111111111111',
                updatedAt: nowIso,
              },
            ],
          } as any,
          sourceSecretsMeta: { sourceTotpKeyHex: '00', sourceBotKeyHex: '00' },
          uploadFiles: [],
        },
      );
      expect(withSoundsResult.success).toBe(true);
      expect(createdSounds).toHaveLength(1);
      expect(createdSounds[0].storageKey).toBe('notif_test.wav');
      expect(createdPrefs).toHaveLength(1);
      expect(createdPrefs[0].event).toBe('mention');
    });
  });
});
