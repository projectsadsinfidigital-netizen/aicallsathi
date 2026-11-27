/**
 * Provider credential encryption: AES-256-GCM with a server-side key
 * (CREDENTIALS_ENCRYPTION_KEY, 32 random bytes, base64). The key never touches
 * the database. Additional authenticated data binds each ciphertext to its
 * organization and provider account, so a row copied elsewhere cannot decrypt.
 * Key rotation: set the new key as CURRENT and the old one as PREVIOUS; old
 * ciphertexts still decrypt and are re-encrypted on the next save.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

export interface EncryptionKey {
  version: number;
  key: Buffer;
}

export interface Keyring {
  current: EncryptionKey;
  previous?: EncryptionKey;
}

export interface EncryptedBlob {
  ciphertext: string;
  iv: string;
  authTag: string;
  keyVersion: number;
}

/** Parses a base64 key. Its version is a stable fingerprint of the key, so rotation order never matters. */
export function parseKey(base64: string): EncryptionKey {
  const key = Buffer.from(base64, 'base64');
  if (key.length !== 32) throw new Error('Credential encryption keys must be 32 bytes, base64-encoded.');
  return { version: parseInt(createHash('sha256').update(key).digest('hex').slice(0, 7), 16), key };
}

const aadFor = (orgId: string, accountId: string) => Buffer.from(`voxlead:provider-credentials:${orgId}:${accountId}`);

export function encryptCredentials(values: Record<string, string>, keyring: Keyring, orgId: string, accountId: string): EncryptedBlob {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyring.current.key, iv);
  cipher.setAAD(aadFor(orgId, accountId));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(values), 'utf8'), cipher.final()]);
  return { ciphertext: ciphertext.toString('base64'), iv: iv.toString('base64'), authTag: cipher.getAuthTag().toString('base64'), keyVersion: keyring.current.version };
}

export function decryptCredentials(blob: EncryptedBlob, keyring: Keyring, orgId: string, accountId: string): Record<string, string> {
  const key = [keyring.current, keyring.previous].find((k) => k?.version === blob.keyVersion);
  if (!key) throw new Error(`No credential key for version ${blob.keyVersion}.`);
  const decipher = createDecipheriv('aes-256-gcm', key.key, Buffer.from(blob.iv, 'base64'));
  decipher.setAAD(aadFor(orgId, accountId));
  decipher.setAuthTag(Buffer.from(blob.authTag, 'base64'));
  const plain = Buffer.concat([decipher.update(Buffer.from(blob.ciphertext, 'base64')), decipher.final()]);
  return JSON.parse(plain.toString('utf8')) as Record<string, string>;
}

/** "••••9f2a" — enough to recognise a credential, never enough to use it. */
export function maskSecret(value: string): string {
  const v = value.trim();
  return v.length <= 8 ? '••••' : `••••${v.slice(-4)}`;
}
