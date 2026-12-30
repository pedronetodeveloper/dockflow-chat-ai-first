import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import type { ClientSession } from 'mongodb';
import { z } from 'zod';
import { assertRole, type RequestContext } from '@/lib/auth/context';
import {
  RestCredentialBindingSchema,
  type RestCredentialBinding,
} from '@/lib/integrations/restSchemas';
import {
  captureMemoryValue,
  registerMemoryTransactionParticipant,
} from '@/lib/db/memoryTransactions';
import { getMongoDb, isMemoryStubMode } from '@/lib/db/mongo';

export class CredentialsConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CredentialsConfigurationError';
  }
}

export class CredentialDecryptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CredentialDecryptionError';
  }
}

export class CredentialNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CredentialNotFoundError';
  }
}

export const CredentialTypeSchema = z.enum([
  'api_key',
  'bearer_token',
  'oauth2',
  'webhook_secret',
]);
export type CredentialType = z.infer<typeof CredentialTypeSchema>;

export const EncryptedEnvelopeSchema = z.object({
  algorithm: z.literal('aes-256-gcm'),
  key_version: z.string().min(1),
  iv: z.string().min(1),
  auth_tag: z.string().min(1),
  ciphertext: z.string().min(1),
});
export type EncryptedEnvelope = z.infer<typeof EncryptedEnvelopeSchema>;

export const CredentialPublicSchema = z.object({
  credential_id: z.string().min(1),
  integration_id: z.string().min(1),
  company_id: z.string().min(1),
  credential_type: CredentialTypeSchema,
  scopes: z.array(z.string()),
  has_secret: z.boolean(),
  key_version: z.string().min(1),
  rotated_at: z.string().nullable(),
  revoked_at: z.string().nullable(),
  created_at: z.string().min(1),
  updated_at: z.string().min(1),
});
export type CredentialPublic = z.infer<typeof CredentialPublicSchema>;

export interface CredentialAadParts {
  company_id: string;
  integration_id: string;
  credential_id: string;
  credential_type: CredentialType;
}

export interface StoreCredentialInput {
  integration_id: string;
  credential_type: CredentialType;
  secret: string;
  scopes?: string[];
  credential_id?: string;
}

interface StoredCredentialDoc extends CredentialPublic {
  envelope: EncryptedEnvelope;
}

interface KeyRing {
  activeVersion: string;
  keys: Map<string, Buffer>;
}

interface CredentialsGlobalCache {
  __docflowStubCredentialsKey?: Buffer;
}

const globalForCredentials = globalThis as typeof globalThis & CredentialsGlobalCache;
const memoryCredentials = new Map<string, StoredCredentialDoc>();

registerMemoryTransactionParticipant('memoryCredentials', () =>
  captureMemoryValue(memoryCredentials),
);

function memoryKey(companyId: string, credentialId: string): string {
  return `${companyId}::${credentialId}`;
}

function decodeKey32(base64Key: string, label: string): Buffer {
  const trimmed = base64Key.trim();
  if (!trimmed) {
    throw new CredentialsConfigurationError(`Empty encryption key for ${label}.`);
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed) || trimmed.length % 4 !== 0) {
    throw new CredentialsConfigurationError(
      `Encryption key ${label} must be valid standard base64.`,
    );
  }
  const buf = Buffer.from(trimmed, 'base64');
  if (buf.length !== 32) {
    throw new CredentialsConfigurationError(
      `Encryption key ${label} must decode to exactly 32 bytes.`,
    );
  }
  if (buf.every((byte) => byte === 0)) {
    throw new CredentialsConfigurationError(
      `Encryption key ${label} must not be all zeros.`,
    );
  }
  return buf;
}

function loadKeyRing(): KeyRing {
  const keysJson = process.env.DOCFLOW_CREDENTIALS_KEYS?.trim();
  const singleKey = process.env.DOCFLOW_CREDENTIALS_KEY?.trim();

  if (keysJson) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(keysJson);
    } catch {
      throw new CredentialsConfigurationError('DOCFLOW_CREDENTIALS_KEYS must be valid JSON.');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new CredentialsConfigurationError(
        'DOCFLOW_CREDENTIALS_KEYS must be a JSON object mapping versions to base64 keys.',
      );
    }

    const keys = new Map<string, Buffer>();
    for (const [version, rawValue] of Object.entries(parsed)) {
      if (!version.trim() || typeof rawValue !== 'string') {
        throw new CredentialsConfigurationError(
          `Invalid entry in DOCFLOW_CREDENTIALS_KEYS for version "${version}".`,
        );
      }
      keys.set(version, decodeKey32(rawValue, `DOCFLOW_CREDENTIALS_KEYS.${version}`));
    }

    if (keys.size === 0) {
      throw new CredentialsConfigurationError('DOCFLOW_CREDENTIALS_KEYS must not be empty.');
    }

    const requestedActive = process.env.DOCFLOW_CREDENTIALS_ACTIVE_KEY_VERSION?.trim();
    if (requestedActive) {
      if (!keys.has(requestedActive)) {
        throw new CredentialsConfigurationError(
          `Active key version "${requestedActive}" is missing from DOCFLOW_CREDENTIALS_KEYS.`,
        );
      }
      return { activeVersion: requestedActive, keys };
    }

    const defaultVersion = keys.has('v1') ? 'v1' : keys.keys().next().value!;
    return { activeVersion: defaultVersion, keys };
  }

  if (singleKey) {
    const version = process.env.DOCFLOW_CREDENTIALS_ACTIVE_KEY_VERSION?.trim() || 'v1';
    const keys = new Map<string, Buffer>([[version, decodeKey32(singleKey, 'DOCFLOW_CREDENTIALS_KEY')]]);
    return { activeVersion: version, keys };
  }

  if (process.env.NODE_ENV !== 'production') {
    const authSecret = process.env.DOCFLOW_AUTH_SECRET?.trim();
    if (authSecret) {
      const derived = createHash('sha256').update(authSecret, 'utf8').digest();
      return {
        activeVersion: 'dev-v1',
        keys: new Map([['dev-v1', derived]]),
      };
    }
  }

  if (process.env.NODE_ENV !== 'production' && isMemoryStubMode()) {
    if (!globalForCredentials.__docflowStubCredentialsKey) {
      globalForCredentials.__docflowStubCredentialsKey = randomBytes(32);
    }
    return {
      activeVersion: 'stub-v1',
      keys: new Map([['stub-v1', globalForCredentials.__docflowStubCredentialsKey]]),
    };
  }

  throw new CredentialsConfigurationError(
    'DOCFLOW_CREDENTIALS_KEYS or DOCFLOW_CREDENTIALS_KEY is required.',
  );
}

function buildAad(parts: CredentialAadParts, keyVersion: string): Buffer {
  return Buffer.from(
    `${parts.company_id}:${parts.integration_id}:${parts.credential_id}:${parts.credential_type}:${keyVersion}`,
    'utf8',
  );
}

function toPublic(doc: StoredCredentialDoc): CredentialPublic {
  return CredentialPublicSchema.parse({
    credential_id: doc.credential_id,
    integration_id: doc.integration_id,
    company_id: doc.company_id,
    credential_type: doc.credential_type,
    scopes: doc.scopes,
    has_secret: doc.has_secret,
    key_version: doc.key_version,
    rotated_at: doc.rotated_at,
    revoked_at: doc.revoked_at,
    created_at: doc.created_at,
    updated_at: doc.updated_at,
  });
}

export function encryptSecret(plaintext: string, aadParts: CredentialAadParts): EncryptedEnvelope {
  if (!plaintext) {
    throw new CredentialsConfigurationError('Credential secret must not be empty.');
  }
  const ring = loadKeyRing();
  const key = ring.keys.get(ring.activeVersion)!;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(buildAad(aadParts, ring.activeVersion));
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    algorithm: 'aes-256-gcm',
    key_version: ring.activeVersion,
    iv: iv.toString('base64'),
    auth_tag: authTag.toString('base64'),
    ciphertext: encrypted.toString('base64'),
  };
}

export function decryptSecret(envelope: EncryptedEnvelope, aadParts: CredentialAadParts): string {
  const parsed = EncryptedEnvelopeSchema.safeParse(envelope);
  if (!parsed.success) {
    throw new CredentialDecryptionError('Envelope de credencial inválido.');
  }

  let ring: KeyRing;
  try {
    ring = loadKeyRing();
  } catch {
    throw new CredentialDecryptionError('Chave de criptografia indisponível.');
  }

  const key = ring.keys.get(parsed.data.key_version);
  if (!key) {
    throw new CredentialDecryptionError('Versão de chave não encontrada.');
  }

  const iv = Buffer.from(parsed.data.iv, 'base64');
  const authTag = Buffer.from(parsed.data.auth_tag, 'base64');
  const ciphertext = Buffer.from(parsed.data.ciphertext, 'base64');

  if (iv.length !== 12 || authTag.length !== 16) {
    throw new CredentialDecryptionError('Metadados criptográficos inválidos.');
  }

  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(buildAad(aadParts, parsed.data.key_version));
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  } catch {
    throw new CredentialDecryptionError('Falha na verificação de integridade da credencial.');
  }
}

export async function storeCredential(
  ctx: RequestContext,
  input: StoreCredentialInput,
  options?: { session?: ClientSession },
): Promise<CredentialPublic> {
  assertRole(ctx, ['admin']);

  const credentialType = CredentialTypeSchema.parse(input.credential_type);
  const credentialId = input.credential_id?.trim() || `cred_${randomUUID()}`;
  const now = new Date().toISOString();
  const envelope = encryptSecret(input.secret, {
    company_id: ctx.company_id,
    integration_id: input.integration_id,
    credential_id: credentialId,
    credential_type: credentialType,
  });

  const doc: StoredCredentialDoc = {
    credential_id: credentialId,
    integration_id: input.integration_id,
    company_id: ctx.company_id,
    credential_type: credentialType,
    scopes: [...(input.scopes ?? [])],
    has_secret: true,
    key_version: envelope.key_version,
    rotated_at: null,
    revoked_at: null,
    created_at: now,
    updated_at: now,
    envelope,
  };

  if (isMemoryStubMode()) {
    memoryCredentials.set(memoryKey(ctx.company_id, credentialId), doc);
    return toPublic(doc);
  }

  const db = await getMongoDb();
  await db
    .collection<StoredCredentialDoc>('integration_credentials')
    .insertOne(doc, { session: options?.session });

  return toPublic(doc);
}

export async function rotateCredential(
  ctx: RequestContext,
  integrationId: string,
  credentialId: string,
  newSecret: string,
  options?: { session?: ClientSession },
): Promise<CredentialPublic> {
  assertRole(ctx, ['admin']);

  const now = new Date().toISOString();

  if (isMemoryStubMode()) {
    const key = memoryKey(ctx.company_id, credentialId);
    const existing = memoryCredentials.get(key);
    if (!existing || existing.integration_id !== integrationId) {
      throw new CredentialNotFoundError('Credencial não encontrada.');
    }
    if (existing.revoked_at) {
      throw new CredentialNotFoundError('Credencial revogada não pode ser rotacionada.');
    }
    const envelope = encryptSecret(newSecret, {
      company_id: ctx.company_id,
      integration_id: integrationId,
      credential_id: credentialId,
      credential_type: existing.credential_type,
    });
    const updated: StoredCredentialDoc = {
      ...existing,
      envelope,
      key_version: envelope.key_version,
      has_secret: true,
      rotated_at: now,
      updated_at: now,
    };
    memoryCredentials.set(key, updated);
    return toPublic(updated);
  }

  const db = await getMongoDb();
  const collection = db.collection<StoredCredentialDoc>('integration_credentials');
  const existing = await collection.findOne(
    {
      company_id: ctx.company_id,
      integration_id: integrationId,
      credential_id: credentialId,
    },
    { session: options?.session },
  );

  if (!existing) {
    throw new CredentialNotFoundError('Credencial não encontrada.');
  }
  if (existing.revoked_at) {
    throw new CredentialNotFoundError('Credencial revogada não pode ser rotacionada.');
  }

  const envelope = encryptSecret(newSecret, {
    company_id: ctx.company_id,
    integration_id: integrationId,
    credential_id: credentialId,
    credential_type: existing.credential_type,
  });

  const updated = await collection.findOneAndUpdate(
    {
      company_id: ctx.company_id,
      integration_id: integrationId,
      credential_id: credentialId,
      revoked_at: null,
    },
    {
      $set: {
        envelope,
        key_version: envelope.key_version,
        has_secret: true,
        rotated_at: now,
        updated_at: now,
      },
    },
    {
      returnDocument: 'after',
      projection: { _id: 0, envelope: 0 },
      session: options?.session,
    },
  );

  if (!updated) {
    throw new CredentialNotFoundError('Credencial não encontrada ou revogada.');
  }

  return CredentialPublicSchema.parse(updated);
}

export async function revokeCredential(
  ctx: RequestContext,
  integrationId: string,
  credentialId: string,
  options?: { session?: ClientSession },
): Promise<CredentialPublic> {
  assertRole(ctx, ['admin']);

  const now = new Date().toISOString();

  if (isMemoryStubMode()) {
    const key = memoryKey(ctx.company_id, credentialId);
    const existing = memoryCredentials.get(key);
    if (!existing || existing.integration_id !== integrationId) {
      throw new CredentialNotFoundError('Credencial não encontrada.');
    }
    const updated: StoredCredentialDoc = {
      ...existing,
      revoked_at: existing.revoked_at ?? now,
      has_secret: false,
      updated_at: now,
    };
    memoryCredentials.set(key, updated);
    return toPublic(updated);
  }

  const db = await getMongoDb();
  const collection = db.collection<StoredCredentialDoc>('integration_credentials');
  const updated = await collection.findOneAndUpdate(
    {
      company_id: ctx.company_id,
      integration_id: integrationId,
      credential_id: credentialId,
      revoked_at: null,
    },
    {
      $set: {
        revoked_at: now,
        has_secret: false,
        updated_at: now,
      },
    },
    {
      returnDocument: 'after',
      projection: { _id: 0, envelope: 0 },
      session: options?.session,
    },
  );

  if (!updated) {
    const existing = await collection.findOne(
      {
        company_id: ctx.company_id,
        integration_id: integrationId,
        credential_id: credentialId,
      },
      {
        projection: { _id: 0, envelope: 0 },
        session: options?.session,
      },
    );
    if (!existing) {
      throw new CredentialNotFoundError('Credencial não encontrada.');
    }
    return CredentialPublicSchema.parse(existing);
  }

  return CredentialPublicSchema.parse(updated);
}

export async function listCredentials(
  ctx: RequestContext,
  integrationId: string,
): Promise<CredentialPublic[]> {
  assertRole(ctx, ['admin']);

  if (isMemoryStubMode()) {
    return Array.from(memoryCredentials.values())
      .filter((doc) => doc.company_id === ctx.company_id && doc.integration_id === integrationId)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map(toPublic);
  }

  const db = await getMongoDb();
  const docs = await db
    .collection<StoredCredentialDoc>('integration_credentials')
    .find(
      {
        company_id: ctx.company_id,
        integration_id: integrationId,
      },
      {
        projection: { _id: 0, envelope: 0 },
      },
    )
    .sort({ created_at: -1 })
    .toArray();

  return docs.map((doc) => CredentialPublicSchema.parse(doc));
}

/** Resolves a strictly validated, operation-bound REST credential for internal server use. */
export async function decryptRestCredentialForOperation(
  bindingInput: unknown,
): Promise<{
  credential_type: 'api_key' | 'bearer_token';
  secret: string;
  scopes: string[];
}> {
  const binding: RestCredentialBinding = RestCredentialBindingSchema.parse(bindingInput);
  let doc: StoredCredentialDoc | null = null;

  if (isMemoryStubMode()) {
    const found = memoryCredentials.get(memoryKey(binding.company_id, binding.credential_id));
    doc =
      found &&
      found.integration_id === binding.integration_id &&
      found.credential_type === binding.credential_type
        ? found
        : null;
  } else {
    const db = await getMongoDb();
    doc = await db.collection<StoredCredentialDoc>('integration_credentials').findOne(
      {
        company_id: binding.company_id,
        integration_id: binding.integration_id,
        credential_id: binding.credential_id,
        credential_type: binding.credential_type,
      },
      { projection: { _id: 0 } },
    );
  }

  if (!doc || doc.revoked_at || !doc.has_secret || !doc.envelope) {
    throw new CredentialNotFoundError('Credencial não encontrada ou indisponível.');
  }

  const secret = decryptSecret(doc.envelope, {
    company_id: binding.company_id,
    integration_id: binding.integration_id,
    credential_id: binding.credential_id,
    credential_type: binding.credential_type,
  });

  return {
    credential_type: binding.credential_type,
    secret,
    scopes: [...doc.scopes],
  };
}

export async function decryptCredentialForServer(
  ctx: RequestContext,
  integrationId: string,
  credentialId: string,
): Promise<{ credential_type: CredentialType; secret: string; scopes: string[] }> {
  assertRole(ctx, ['admin']);

  let doc: StoredCredentialDoc | null = null;
  if (isMemoryStubMode()) {
    const found = memoryCredentials.get(memoryKey(ctx.company_id, credentialId));
    doc = found && found.integration_id === integrationId ? found : null;
  } else {
    const db = await getMongoDb();
    doc = await db.collection<StoredCredentialDoc>('integration_credentials').findOne(
      {
        company_id: ctx.company_id,
        integration_id: integrationId,
        credential_id: credentialId,
      },
      { projection: { _id: 0 } },
    );
  }

  if (!doc) {
    throw new CredentialNotFoundError('Credencial não encontrada.');
  }
  if (doc.revoked_at) {
    throw new CredentialNotFoundError('Credencial revogada.');
  }

  const secret = decryptSecret(doc.envelope, {
    company_id: doc.company_id,
    integration_id: doc.integration_id,
    credential_id: doc.credential_id,
    credential_type: doc.credential_type,
  });

  return {
    credential_type: doc.credential_type,
    secret,
    scopes: [...doc.scopes],
  };
}

export function resetMemoryCredentials(): void {
  memoryCredentials.clear();
  globalForCredentials.__docflowStubCredentialsKey = undefined;
}
