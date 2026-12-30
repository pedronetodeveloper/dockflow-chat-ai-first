import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestContext } from '@/lib/auth/context';
import {
  CredentialDecryptionError,
  CredentialNotFoundError,
  CredentialsConfigurationError,
  decryptCredentialForServer,
  decryptSecret,
  encryptSecret,
  listCredentials,
  resetMemoryCredentials,
  revokeCredential,
  rotateCredential,
  storeCredential,
  type CredentialAadParts,
} from '@/lib/security/credentials';

const KEY_V1 = Buffer.alloc(32, 0x11).toString('base64');
const KEY_V2 = Buffer.alloc(32, 0x22).toString('base64');

const adminA: RequestContext = {
  company_id: 'company_a',
  recruiter_id: 'admin_a',
  role: 'admin',
  auth_source: 'bearer_hmac',
};

const recruiterA: RequestContext = {
  company_id: 'company_a',
  recruiter_id: 'rec_a',
  role: 'recruiter',
  auth_source: 'bearer_hmac',
};

const adminB: RequestContext = {
  company_id: 'company_b',
  recruiter_id: 'admin_b',
  role: 'admin',
  auth_source: 'bearer_hmac',
};

const baseAad: CredentialAadParts = {
  company_id: 'company_a',
  integration_id: 'INT_001',
  credential_id: 'cred_001',
  credential_type: 'api_key',
};

describe('credentials vault cryptography', () => {
  beforeEach(() => {
    vi.stubEnv('DOCFLOW_MEMORY_STUB', '1');
    vi.stubEnv('DOCFLOW_CREDENTIALS_KEY', KEY_V1);
    vi.stubEnv('DOCFLOW_CREDENTIALS_KEYS', '');
    vi.stubEnv('DOCFLOW_CREDENTIALS_ACTIVE_KEY_VERSION', '');
    resetMemoryCredentials();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    resetMemoryCredentials();
  });

  it('rejects missing, empty, invalid base64, wrong-length, or all-zero keys outside stub mode and in production', () => {
    const invalidValues = [
      '',
      '   ',
      'not-base64!!!',
      Buffer.alloc(16, 1).toString('base64'),
      Buffer.alloc(64, 1).toString('base64'),
      Buffer.alloc(32, 0).toString('base64'),
    ];

    vi.stubEnv('DOCFLOW_MEMORY_STUB', '');
    vi.stubEnv('DOCFLOW_CREDENTIALS_KEYS', '');
    for (const badKey of invalidValues) {
      vi.stubEnv('DOCFLOW_CREDENTIALS_KEY', badKey);
      expect(() => encryptSecret('top-secret', baseAad)).toThrow(
        CredentialsConfigurationError,
      );
    }

    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('DOCFLOW_CREDENTIALS_KEY', '');
    expect(() => encryptSecret('top-secret', baseAad)).toThrow(
      CredentialsConfigurationError,
    );
  });

  it('produces distinct ciphertexts and unique 12-byte IVs for the same secret', () => {
    const first = encryptSecret('same-secret-value', baseAad);
    const second = encryptSecret('same-secret-value', baseAad);

    expect(first.algorithm).toBe('aes-256-gcm');
    expect(first.ciphertext).not.toBe(second.ciphertext);
    expect(first.iv).not.toBe(second.iv);
    expect(Buffer.from(first.iv, 'base64')).toHaveLength(12);
    expect(Buffer.from(second.iv, 'base64')).toHaveLength(12);
  });

  it('round-trips with matching AAD and rejects tampering on envelope or any AAD component', () => {
    const envelope = encryptSecret('sk-live-secret-12345', baseAad);
    expect(decryptSecret(envelope, baseAad)).toBe('sk-live-secret-12345');

    const flipByte = (b64: string): string => {
      const buf = Buffer.from(b64, 'base64');
      buf[0] = (buf[0]! ^ 0xff) & 0xff;
      return buf.toString('base64');
    };

    expect(() =>
      decryptSecret({ ...envelope, ciphertext: flipByte(envelope.ciphertext) }, baseAad),
    ).toThrow(CredentialDecryptionError);

    expect(() =>
      decryptSecret({ ...envelope, iv: flipByte(envelope.iv) }, baseAad),
    ).toThrow(CredentialDecryptionError);

    expect(() =>
      decryptSecret({ ...envelope, auth_tag: flipByte(envelope.auth_tag) }, baseAad),
    ).toThrow(CredentialDecryptionError);

    expect(() =>
      decryptSecret({ ...envelope, key_version: 'v99' }, baseAad),
    ).toThrow(CredentialDecryptionError);

    expect(() =>
      decryptSecret(envelope, { ...baseAad, company_id: 'company_b' }),
    ).toThrow(CredentialDecryptionError);

    expect(() =>
      decryptSecret(envelope, { ...baseAad, integration_id: 'INT_OTHER' }),
    ).toThrow(CredentialDecryptionError);

    expect(() =>
      decryptSecret(envelope, { ...baseAad, credential_id: 'cred_other' }),
    ).toThrow(CredentialDecryptionError);

    expect(() =>
      decryptSecret(envelope, { ...baseAad, credential_type: 'bearer_token' }),
    ).toThrow(CredentialDecryptionError);
  });

  it('supports key rotation map decrypting v1 envelopes while encrypting new secrets with active v2', () => {
    vi.stubEnv('DOCFLOW_CREDENTIALS_KEY', '');
    vi.stubEnv('DOCFLOW_CREDENTIALS_KEYS', JSON.stringify({ v1: KEY_V1 }));
    vi.stubEnv('DOCFLOW_CREDENTIALS_ACTIVE_KEY_VERSION', 'v1');

    const oldEnvelope = encryptSecret('legacy-secret-v1', baseAad);
    expect(oldEnvelope.key_version).toBe('v1');

    vi.stubEnv('DOCFLOW_CREDENTIALS_KEYS', JSON.stringify({ v1: KEY_V1, v2: KEY_V2 }));
    vi.stubEnv('DOCFLOW_CREDENTIALS_ACTIVE_KEY_VERSION', 'v2');

    expect(decryptSecret(oldEnvelope, baseAad)).toBe('legacy-secret-v1');

    const newEnvelope = encryptSecret('fresh-secret-v2', baseAad);
    expect(newEnvelope.key_version).toBe('v2');
    expect(decryptSecret(newEnvelope, baseAad)).toBe('fresh-secret-v2');
  });

  it('masks public metadata, enforces admin role, refuses revoked credentials, and isolates tenants', async () => {
    const rawSecret = 'super-secret-oauth-token';
    const created = await storeCredential(adminA, {
      integration_id: 'INT_001',
      credential_type: 'oauth2',
      secret: rawSecret,
      scopes: ['talents:read'],
    });

    const assertMasked = (obj: Record<string, unknown>) => {
      expect(obj).not.toHaveProperty('ciphertext');
      expect(obj).not.toHaveProperty('iv');
      expect(obj).not.toHaveProperty('auth_tag');
      expect(obj).not.toHaveProperty('envelope');
      expect(obj).not.toHaveProperty('secret');
      expect(JSON.stringify(obj)).not.toContain(rawSecret);
    };

    assertMasked(created as unknown as Record<string, unknown>);
    expect(created.has_secret).toBe(true);
    expect(created.key_version).toBe('v1');
    expect(created.rotated_at).toBeNull();
    expect(created.revoked_at).toBeNull();

    const listed = await listCredentials(adminA, 'INT_001');
    expect(listed).toHaveLength(1);
    assertMasked(listed[0] as unknown as Record<string, unknown>);

    await expect(
      storeCredential(recruiterA, {
        integration_id: 'INT_001',
        credential_type: 'api_key',
        secret: 'blocked',
      }),
    ).rejects.toMatchObject({ statusCode: 403 });
    await expect(listCredentials(recruiterA, 'INT_001')).rejects.toMatchObject({
      statusCode: 403,
    });

    const rotated = await rotateCredential(
      adminA,
      'INT_001',
      created.credential_id,
      'rotated-secret-value',
    );
    assertMasked(rotated as unknown as Record<string, unknown>);
    expect(rotated.rotated_at).not.toBeNull();

    const decrypted = await decryptCredentialForServer(
      adminA,
      'INT_001',
      created.credential_id,
    );
    expect(decrypted.secret).toBe('rotated-secret-value');

    await expect(
      decryptCredentialForServer(adminB, 'INT_001', created.credential_id),
    ).rejects.toBeInstanceOf(CredentialNotFoundError);
    await expect(
      rotateCredential(adminB, 'INT_001', created.credential_id, 'hijack'),
    ).rejects.toBeInstanceOf(CredentialNotFoundError);
    await expect(
      revokeCredential(adminB, 'INT_001', created.credential_id),
    ).rejects.toBeInstanceOf(CredentialNotFoundError);

    const revoked = await revokeCredential(adminA, 'INT_001', created.credential_id);
    assertMasked(revoked as unknown as Record<string, unknown>);
    expect(revoked.has_secret).toBe(false);
    expect(revoked.revoked_at).not.toBeNull();

    await expect(
      decryptCredentialForServer(adminA, 'INT_001', created.credential_id),
    ).rejects.toBeInstanceOf(CredentialNotFoundError);
  });
});
