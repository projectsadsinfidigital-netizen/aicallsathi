import type { Queryable } from '@voxlead/database';
import { decryptCredentials, type Keyring } from './crypto.js';

/** Decrypts a provider account's stored credentials (service context only). Returns {} when none are stored. */
export async function readCredentials(tx: Queryable, keyring: Keyring | undefined, orgId: string, accountId: string): Promise<Record<string, string>> {
  const { rows } = await tx.query<Record<string, any>>(
    `select ciphertext, iv, auth_tag, key_version from public.provider_credentials where provider_account_id = $1 and organization_id = $2`,
    [accountId, orgId],
  );
  if (!rows[0]) return {};
  if (!keyring) throw new Error('CREDENTIALS_KEY_NOT_CONFIGURED');
  return decryptCredentials({ ciphertext: rows[0].ciphertext, iv: rows[0].iv, authTag: rows[0].auth_tag, keyVersion: rows[0].key_version }, keyring, orgId, accountId);
}
