import Redis from 'ioredis';
import type { ToolConfirmationChallenge } from '@/lib/agent/confirmationContract';
import { isMemoryStubMode } from '@/lib/db/mongo';
import {
  decryptSecret,
  encryptSecret,
  type EncryptedEnvelope,
} from '@/lib/security/credentials';

const DEFAULT_TTL_SECONDS = Number(process.env.CHAT_SESSION_TTL_SECONDS ?? 1800);

export class RedisConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RedisConfigurationError';
  }
}

export type ToolConfirmationScope = {
  sessionId: string;
  companyId: string;
  recruiterId: string;
};

export type ToolConfirmationIntent = {
  version: 1;
  sessionId: string;
  companyId: string;
  recruiterId: string;
  tool: ToolConfirmationChallenge['tool'];
  toolCallId: string;
  jobId: string | null;
  documentId: string | null;
  inputHash: string;
  input: Record<string, unknown>;
};

export type ToolConfirmationResult = {
  id: string;
  tool: string;
  tool_call_id: string;
  job_id: string;
  expires_at: string;
};

export type ToolConfirmationConsumeResult =
  | { status: 'consumed'; intent: ToolConfirmationIntent }
  | { status: 'not_found' }
  | { status: 'gone'; reason: 'expired' | 'revoked' | 'consumed' };

type StoredToolConfirmationIntent = Omit<ToolConfirmationIntent, 'input'> & {
  inputEnvelope: EncryptedEnvelope;
};

type StoredToolConfirmation = {
  version: 1;
  intent: StoredToolConfirmationIntent;
  expiresAt: number;
  cancellationToken: string;
};

type TerminalToolConfirmation = StoredToolConfirmation & {
  state: 'pending' | 'expired' | 'revoked' | 'consumed';
};

export type ToolConfirmationTurnContext = {
  lockToken: string | null;
  cancellationGeneration: string;
};

// In-process fallback for tests / local dev without Redis
const memoryLocks = new Map<string, { token: string; expiresAt: number }>();
const memorySessions = new Map<string, { data: string; expiresAt: number }>();
const memorySessionDocuments = new Map<
  string,
  { documentId: string; expiresAt: number }
>();
const memoryToolConfirmations = new Map<string, TerminalToolConfirmation>();
const memoryConfirmationIndex = new Map<string, Set<string>>();
const memoryCancellationGenerations = new Map<string, number>();
const memoryCancellationBlocked = new Map<string, number>();
const activeTurns = new Map<
  string,
  { controller: AbortController; lockToken: string }
>();
const MAX_MEMORY_CONFIRMATIONS = 1000;
const MAX_MEMORY_SESSION_ENTRIES = 1000;

let redisClient: Redis | null = null;

function trimMemoryMap<K, V>(entries: Map<K, V>): void {
  while (entries.size > MAX_MEMORY_SESSION_ENTRIES) {
    const oldest = entries.keys().next().value as K | undefined;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
}

function pruneMemorySessionState(): void {
  const now = Date.now();
  for (const [key, entry] of memoryLocks) {
    if (entry.expiresAt <= now) memoryLocks.delete(key);
  }
  for (const [key, entry] of memorySessions) {
    if (entry.expiresAt <= now) memorySessions.delete(key);
  }
  for (const [key, entry] of memorySessionDocuments) {
    if (entry.expiresAt <= now) memorySessionDocuments.delete(key);
  }
  for (const [sessionId, expiresAt] of memoryCancellationBlocked) {
    if (expiresAt <= now) memoryCancellationBlocked.delete(sessionId);
  }
  trimMemoryMap(memoryLocks);
  trimMemoryMap(memorySessions);
  trimMemoryMap(memorySessionDocuments);
  trimMemoryMap(memoryCancellationGenerations);
  trimMemoryMap(memoryCancellationBlocked);
}

export function getRedisClient(): Redis | null {
  if (isMemoryStubMode()) {
    return null;
  }
  const url = process.env.REDIS_URL?.trim();
  if (!url) {
    throw new RedisConfigurationError(
      'REDIS_URL is required when DOCFLOW_MEMORY_STUB is not enabled.',
    );
  }
  if (!redisClient) {
    redisClient = new Redis(url, { lazyConnect: true, maxRetriesPerRequest: 1 });
  }
  return redisClient;
}

export function registerActiveTurn(
  sessionId: string,
  controller: AbortController,
  lockToken: string,
): boolean {
  const active = activeTurns.get(sessionId);
  if (active) {
    return active.controller === controller && active.lockToken === lockToken;
  }
  activeTurns.set(sessionId, { controller, lockToken });
  return true;
}

export function getActiveTurnLockToken(sessionId: string): string | null {
  return activeTurns.get(sessionId)?.lockToken ?? null;
}

export function clearActiveTurn(sessionId: string, controller: AbortController): boolean {
  const active = activeTurns.get(sessionId);
  if (!active || active.controller !== controller) return false;
  activeTurns.delete(sessionId);
  return true;
}

export function abortActiveTurn(sessionId: string, lockToken: string): boolean {
  const active = activeTurns.get(sessionId);
  if (!active || active.lockToken !== lockToken) return false;
  active.controller.abort(new Error('turn_cancelled'));
  activeTurns.delete(sessionId);
  return true;
}

export async function acquireTurnLock(
  sessionId: string,
  ttlSeconds = 60,
): Promise<string | null> {
  const token = crypto.randomUUID();
  const key = `docflow:lock:${sessionId}`;
  const client = getRedisClient();

  if (!client) {
    pruneMemorySessionState();
    const existing = memoryLocks.get(key);
    if (existing && existing.expiresAt > Date.now()) {
      return null;
    }
    memoryCancellationBlocked.delete(sessionId);
    memoryLocks.set(key, { token, expiresAt: Date.now() + ttlSeconds * 1000 });
    return token;
  }

  const res = await client.set(key, token, 'EX', ttlSeconds, 'NX');
  return res === 'OK' ? token : null;
}

export async function releaseTurnLock(sessionId: string, token: string): Promise<void> {
  const key = `docflow:lock:${sessionId}`;
  const client = getRedisClient();

  if (!client) {
    const existing = memoryLocks.get(key);
    if (existing?.token === token) memoryLocks.delete(key);
    return;
  }

  await client.eval(
    `if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0`,
    1,
    key,
    token,
  );
}

export async function touchShortSession(
  sessionId: string,
  payload: Record<string, unknown>,
  ttlSeconds = DEFAULT_TTL_SECONDS,
): Promise<void> {
  const key = `docflow:session:${sessionId}`;
  const serialized = JSON.stringify(payload);
  const client = getRedisClient();

  if (!client) {
    pruneMemorySessionState();
    memorySessions.set(key, { data: serialized, expiresAt: Date.now() + ttlSeconds * 1000 });
    return;
  }

  await client.set(key, serialized, 'EX', ttlSeconds);
}

export async function refreshShortSession(
  sessionId: string,
  ttlSeconds = DEFAULT_TTL_SECONDS,
): Promise<boolean> {
  const key = `docflow:session:${sessionId}`;
  const client = getRedisClient();

  if (!client) {
    const entry = memorySessions.get(key);
    if (!entry || entry.expiresAt <= Date.now()) {
      memorySessions.delete(key);
      return false;
    }
    entry.expiresAt = Date.now() + ttlSeconds * 1000;
    return true;
  }

  const updated = await client.expire(key, ttlSeconds);
  return updated === 1;
}

export async function setSessionDocumentId(
  sessionId: string,
  documentId: string,
  ttlSeconds = DEFAULT_TTL_SECONDS,
): Promise<void> {
  const key = `docflow:session-document:${sessionId}`;
  const client = getRedisClient();

  if (!client) {
    pruneMemorySessionState();
    memorySessionDocuments.set(key, {
      documentId,
      expiresAt: Date.now() + ttlSeconds * 1000,
    });
    return;
  }

  await client.set(key, documentId, 'EX', ttlSeconds);
}

export async function getSessionDocumentId(sessionId: string): Promise<string | null> {
  const key = `docflow:session-document:${sessionId}`;
  const client = getRedisClient();

  if (!client) {
    const entry = memorySessionDocuments.get(key);
    if (!entry || entry.expiresAt <= Date.now()) {
      memorySessionDocuments.delete(key);
      return null;
    }
    return entry.documentId;
  }

  return client.get(key);
}

export async function clearSessionDocumentId(sessionId: string): Promise<void> {
  const key = `docflow:session-document:${sessionId}`;
  const client = getRedisClient();

  if (!client) {
    memorySessionDocuments.delete(key);
    return;
  }

  await client.del(key);
}

function confirmationKey(id: string): string {
  return `docflow:tool-confirmation:${id}`;
}

function confirmationStateKey(id: string): string {
  return `docflow:tool-confirmation-state:${id}`;
}

function confirmationIndexKey(sessionId: string): string {
  return `docflow:tool-confirmations:${sessionId}`;
}

function confirmationCancellationKey(sessionId: string): string {
  return `docflow:turn-cancellation:${sessionId}`;
}

function confirmationAad(id: string, intent: ToolConfirmationIntent) {
  return {
    company_id: intent.companyId,
    integration_id: intent.sessionId,
    credential_id: id,
    credential_type: 'api_key' as const,
  };
}

// Uses the DOCFLOW_CREDENTIALS_* key ring and binds ciphertext to tenant, session, and confirmation.
export function protectConfirmationInput(
  id: string,
  intent: ToolConfirmationIntent,
): EncryptedEnvelope {
  return encryptSecret(JSON.stringify(intent.input), confirmationAad(id, intent));
}

function toStoredConfirmationIntent(
  id: string,
  intent: ToolConfirmationIntent,
): StoredToolConfirmationIntent {
  const { input, ...metadata } = intent;
  return {
    ...metadata,
    inputEnvelope: protectConfirmationInput(id, intent),
  };
}

function toToolConfirmationIntent(
  id: string,
  intent: StoredToolConfirmationIntent,
): ToolConfirmationIntent {
  const { inputEnvelope, ...metadata } = intent;
  return {
    ...metadata,
    input: JSON.parse(
      decryptSecret(inputEnvelope, {
        company_id: intent.companyId,
        integration_id: intent.sessionId,
        credential_id: id,
        credential_type: 'api_key',
      }),
    ) as Record<string, unknown>,
  };
}

function matchesConfirmationScope(
  confirmation: StoredToolConfirmation,
  scope: ToolConfirmationScope,
): boolean {
  return (
    confirmation.intent.sessionId === scope.sessionId &&
    confirmation.intent.companyId === scope.companyId &&
    confirmation.intent.recruiterId === scope.recruiterId
  );
}

function pruneMemoryConfirmations(): void {
  const terminalCutoff = Date.now() - 1_500_000;
  for (const [key, confirmation] of memoryToolConfirmations) {
    if (
      confirmation.expiresAt <= terminalCutoff ||
      (confirmation.state === 'pending' && confirmation.expiresAt <= Date.now())
    ) {
      memoryToolConfirmations.delete(key);
    }
  }
  while (memoryToolConfirmations.size > MAX_MEMORY_CONFIRMATIONS) {
    const oldest = memoryToolConfirmations.keys().next().value as string | undefined;
    if (!oldest) break;
    memoryToolConfirmations.delete(oldest);
  }
  for (const [key, ids] of memoryConfirmationIndex) {
    for (const id of ids) {
      if (!memoryToolConfirmations.has(confirmationKey(id))) ids.delete(id);
    }
    if (ids.size === 0) memoryConfirmationIndex.delete(key);
  }
}

export class ToolConfirmationCancelledError extends Error {
  constructor() {
    super('Confirmation creation blocked after session cancellation.');
    this.name = 'ToolConfirmationCancelledError';
  }
}

export async function captureToolConfirmationTurnContext(
  sessionId: string,
  expectedLockToken?: string,
): Promise<ToolConfirmationTurnContext | null> {
  const client = getRedisClient();
  if (!client) {
    const key = `docflow:lock:${sessionId}`;
    const existing = memoryLocks.get(key);
    const lockToken =
      existing && existing.expiresAt > Date.now() ? existing.token : null;
    if (expectedLockToken !== undefined && lockToken !== expectedLockToken) return null;
    return {
      lockToken,
      cancellationGeneration: String(memoryCancellationGenerations.get(sessionId) ?? 0),
    };
  }

  const result = (await client.eval(
    `local turnToken = redis.call('GET', KEYS[1])
if ARGV[1] ~= '__any__' and turnToken ~= ARGV[1] then return {0} end
return {1, turnToken or '', redis.call('GET', KEYS[2]) or '0'}`,
    2,
    `docflow:lock:${sessionId}`,
    confirmationCancellationKey(sessionId),
    expectedLockToken ?? '__any__',
  )) as [number, string?, string?];
  return result[0] === 1
    ? {
        lockToken: result[1] || null,
        cancellationGeneration: result[2] ?? '0',
      }
    : null;
}

export async function createToolConfirmation(
  intent: ToolConfirmationIntent,
  ttl = 300,
  expectedTurnContext?: ToolConfirmationTurnContext | null,
): Promise<ToolConfirmationResult> {
  const id = crypto.randomUUID();
  const key = confirmationKey(id);
  const stateKey = confirmationStateKey(id);
  const indexKey = confirmationIndexKey(intent.sessionId);
  const expiresAt = Date.now() + ttl * 1000;
  const cancellationKey = confirmationCancellationKey(intent.sessionId);
  const lockKey = `docflow:lock:${intent.sessionId}`;
  const confirmation: TerminalToolConfirmation = {
    version: 1,
    intent: toStoredConfirmationIntent(id, intent),
    expiresAt,
    cancellationToken: '',
    state: 'pending',
  };
  const serialized = JSON.stringify(confirmation);
  const client = getRedisClient();

  if (!client) {
    pruneMemorySessionState();
    const currentGeneration = String(memoryCancellationGenerations.get(intent.sessionId) ?? 0);
    const currentLock = memoryLocks.get(lockKey);
    const lockIsValid = currentLock && currentLock.expiresAt > Date.now();
    if (
      expectedTurnContext !== undefined &&
      (expectedTurnContext === null ||
        expectedTurnContext.cancellationGeneration !== currentGeneration ||
        (expectedTurnContext.lockToken !== null &&
          (!lockIsValid || currentLock.token !== expectedTurnContext.lockToken)))
    ) {
      throw new ToolConfirmationCancelledError();
    }
    if ((memoryCancellationBlocked.get(intent.sessionId) ?? 0) > Date.now()) {
      throw new ToolConfirmationCancelledError();
    }
    memoryCancellationBlocked.delete(intent.sessionId);
    pruneMemoryConfirmations();
    confirmation.cancellationToken = currentGeneration;
    memoryToolConfirmations.set(key, confirmation);
    const index = memoryConfirmationIndex.get(indexKey) ?? new Set<string>();
    index.add(id);
    memoryConfirmationIndex.set(indexKey, index);
  } else {
    const terminalTtl = Math.max(ttl * 4, ttl + 300);
    const created = await client.eval(
      `local turnToken = redis.call('GET', KEYS[4])
local expectedTurnToken = ARGV[6]
if expectedTurnToken ~= '__optional__' and (not turnToken or turnToken ~= expectedTurnToken) then return 0 end
if expectedTurnToken == '__optional__' and not turnToken then return 0 end
local generation = redis.call('GET', KEYS[5]) or '0'
if ARGV[5] ~= '__optional__' and ARGV[5] ~= generation then return 0 end
local confirmation = cjson.decode(ARGV[1])
confirmation['cancellationToken'] = generation
redis.call('SET', KEYS[1], cjson.encode(confirmation), 'EX', ARGV[2])
redis.call('SET', KEYS[2], cjson.encode(confirmation), 'EX', ARGV[3])
redis.call('SADD', KEYS[3], ARGV[4])
redis.call('EXPIRE', KEYS[3], ARGV[3])
return 1`,
      5,
      key,
      stateKey,
      indexKey,
      lockKey,
      cancellationKey,
      serialized,
      ttl,
      terminalTtl,
      id,
      expectedTurnContext === undefined
        ? '__optional__'
        : expectedTurnContext === null
          ? '__missing__'
          : expectedTurnContext.cancellationGeneration,
      expectedTurnContext?.lockToken ?? '__optional__',
    );
    if (created !== 1) throw new ToolConfirmationCancelledError();
  }

  return {
    id,
    tool: intent.tool,
    tool_call_id: intent.toolCallId,
    job_id: intent.jobId ?? 'sem-vaga',
    expires_at: new Date(expiresAt).toISOString(),
  };
}

export async function getPendingToolConfirmationIntent(
  id: string,
  scope: ToolConfirmationScope,
): Promise<ToolConfirmationIntent | null> {
  const key = confirmationKey(id);
  const stateKey = confirmationStateKey(id);
  const client = getRedisClient();

  if (!client) {
    const confirmation = memoryToolConfirmations.get(key);
    if (
      !confirmation ||
      !matchesConfirmationScope(confirmation, scope) ||
      confirmation.state !== 'pending' ||
      confirmation.expiresAt <= Date.now()
    ) {
      return null;
    }
    return toToolConfirmationIntent(id, confirmation.intent);
  }

  const value = await client.get(key);
  if (!value) return null;
  const confirmation = JSON.parse(value) as TerminalToolConfirmation;
  if (!matchesConfirmationScope(confirmation, scope) || confirmation.state !== 'pending') {
    return null;
  }
  return toToolConfirmationIntent(id, confirmation.intent);
}

export async function inspectToolConfirmation(
  id: string,
  scope: ToolConfirmationScope,
): Promise<'pending' | 'expired' | 'revoked' | 'consumed' | 'not_found'> {
  const key = confirmationKey(id);
  const stateKey = confirmationStateKey(id);
  const client = getRedisClient();

  if (!client) {
    const confirmation = memoryToolConfirmations.get(key);
    if (!confirmation || !matchesConfirmationScope(confirmation, scope)) return 'not_found';
    if (confirmation.state !== 'pending') return confirmation.state;
    if (confirmation.expiresAt <= Date.now()) {
      confirmation.state = 'expired';
      return 'expired';
    }
    return 'pending';
  }

  const result = await client.eval(
    `local value = redis.call('GET', KEYS[1])
local stateValue = redis.call('GET', KEYS[2])
local confirmationValue = value or stateValue
if not confirmationValue then return '' end
local confirmation = cjson.decode(confirmationValue)
local intent = confirmation['intent']
if intent['sessionId'] ~= ARGV[1]
  or intent['companyId'] ~= ARGV[2]
  or intent['recruiterId'] ~= ARGV[3] then
  return ''
end
if not value and confirmation['state'] == 'pending' then return 'expired' end
return confirmation['state']`,
    2,
    key,
    stateKey,
    scope.sessionId,
    scope.companyId,
    scope.recruiterId,
  );

  const status = result as string;
  return status === 'revoked' || status === 'pending' || status === 'consumed' || status === 'expired'
    ? status
    : 'not_found';
}

export async function consumeToolConfirmation(
  id: string,
  scope: ToolConfirmationScope,
): Promise<ToolConfirmationConsumeResult> {
  const key = confirmationKey(id);
  const stateKey = confirmationStateKey(id);
  const indexKey = confirmationIndexKey(scope.sessionId);
  const client = getRedisClient();

  if (!client) {
    const confirmation = memoryToolConfirmations.get(key);
    if (!confirmation || !matchesConfirmationScope(confirmation, scope)) {
      return { status: 'not_found' };
    }
    if (confirmation.state !== 'pending') {
      return { status: 'gone', reason: confirmation.state };
    }
    if (confirmation.expiresAt <= Date.now()) {
      confirmation.state = 'expired';
      return { status: 'gone', reason: 'expired' };
    }

    if (
      confirmation.cancellationToken !==
      String(memoryCancellationGenerations.get(scope.sessionId) ?? 0)
    ) {
      confirmation.state = 'revoked';
      memoryConfirmationIndex.get(indexKey)?.delete(id);
      return { status: 'gone', reason: 'revoked' };
    }

    confirmation.state = 'consumed';
    memoryConfirmationIndex.get(indexKey)?.delete(id);
    return { status: 'consumed', intent: toToolConfirmationIntent(id, confirmation.intent) };
  }

  const result = await client.eval(
    `local value = redis.call('GET', KEYS[1])
local stateValue = redis.call('GET', KEYS[2])
local confirmationValue = value or stateValue
if not confirmationValue then return {0} end
local confirmation = cjson.decode(confirmationValue)
local intent = confirmation['intent']
if intent['sessionId'] ~= ARGV[1]
  or intent['companyId'] ~= ARGV[2]
  or intent['recruiterId'] ~= ARGV[3] then
  return {0}
end
if not value or confirmation['state'] ~= 'pending' then
  local reason = confirmation['state']
  if reason == 'pending' then reason = 'expired' end
  return {1, reason}
end
local generation = redis.call('GET', KEYS[4]) or '0'
if confirmation['cancellationToken'] ~= generation then
  confirmation['state'] = 'revoked'
  redis.call('SET', KEYS[2], cjson.encode(confirmation), 'KEEPTTL')
  redis.call('DEL', KEYS[1])
  redis.call('SREM', KEYS[3], ARGV[4])
  return {1, 'revoked'}
end
confirmation['state'] = 'consumed'
local serialized = cjson.encode(confirmation)
redis.call('SET', KEYS[2], serialized, 'KEEPTTL')
redis.call('DEL', KEYS[1])
redis.call('SREM', KEYS[3], ARGV[4])
return {2, cjson.encode(confirmation)}`,
    4,
    key,
    stateKey,
    indexKey,
    confirmationCancellationKey(scope.sessionId),
    scope.sessionId,
    scope.companyId,
    scope.recruiterId,
    id,
  ) as [number, string?];

  if (result[0] === 0) return { status: 'not_found' };
  if (result[0] === 1) {
    const reason = result[1] as 'expired' | 'revoked' | 'consumed';
    return { status: 'gone', reason };
  }
  const confirmation = JSON.parse(result[1] ?? '{}') as TerminalToolConfirmation;
  return {
    status: 'consumed',
    intent: toToolConfirmationIntent(id, confirmation.intent),
  };
}

export async function revokeToolConfirmation(
  id: string,
  scope: ToolConfirmationScope,
): Promise<boolean> {
  const key = confirmationKey(id);
  const stateKey = confirmationStateKey(id);
  const indexKey = confirmationIndexKey(scope.sessionId);
  const client = getRedisClient();

  if (!client) {
    const confirmation = memoryToolConfirmations.get(key);
    if (!confirmation || !matchesConfirmationScope(confirmation, scope)) {
      return false;
    }
    if (confirmation.state !== 'pending') return false;
    confirmation.state = 'revoked';
    memoryConfirmationIndex.get(indexKey)?.delete(id);
    return true;
  }

  const revoked = await client.eval(
    `local value = redis.call('GET', KEYS[1])
if not value then return 0 end
local confirmation = cjson.decode(value)
local intent = confirmation['intent']
if intent['sessionId'] ~= ARGV[1]
  or intent['companyId'] ~= ARGV[2]
  or intent['recruiterId'] ~= ARGV[3]
  or confirmation['state'] ~= 'pending' then
  return 0
end
confirmation['state'] = 'revoked'
redis.call('SET', KEYS[2], cjson.encode(confirmation), 'KEEPTTL')
redis.call('DEL', KEYS[1])
redis.call('SREM', KEYS[3], ARGV[4])
return 1`,
    3,
    key,
    stateKey,
    indexKey,
    scope.sessionId,
    scope.companyId,
    scope.recruiterId,
    id,
  );

  return revoked === 1;
}

export async function revokePendingToolConfirmations(
  scope: ToolConfirmationScope,
  expectedLockToken: string,
): Promise<number> {
  const indexKey = confirmationIndexKey(scope.sessionId);
  const lockKey = `docflow:lock:${scope.sessionId}`;
  const cancellationKey = confirmationCancellationKey(scope.sessionId);
  const client = getRedisClient();

  if (!client) {
    const lock = memoryLocks.get(lockKey);
    if (!lock || lock.expiresAt <= Date.now() || lock.token !== expectedLockToken) {
      return -1;
    }
    memoryCancellationGenerations.set(
      scope.sessionId,
      (memoryCancellationGenerations.get(scope.sessionId) ?? 0) + 1,
    );
    memoryCancellationBlocked.set(scope.sessionId, Date.now() + DEFAULT_TTL_SECONDS * 1000);
    memoryLocks.delete(lockKey);
    let revoked = 0;
    const ids = [...(memoryConfirmationIndex.get(indexKey) ?? [])];
    for (const id of ids) {
      const confirmation = memoryToolConfirmations.get(confirmationKey(id));
      if (
        confirmation &&
        matchesConfirmationScope(confirmation, scope) &&
        confirmation.state === 'pending'
      ) {
        confirmation.state = 'revoked';
        revoked += 1;
      }
    }
    memoryConfirmationIndex.delete(indexKey);
    pruneMemoryConfirmations();
    return revoked;
  }

  const revoked = await client.eval(
    `if redis.call('GET', KEYS[2]) ~= ARGV[4] then return -1 end
redis.call('INCR', KEYS[3])
redis.call('DEL', KEYS[2])
local ids = redis.call('SMEMBERS', KEYS[1])
local count = 0
for _, id in ipairs(ids) do
  local confirmationKey = ARGV[5] .. id
  local stateKey = ARGV[6] .. id
  local value = redis.call('GET', confirmationKey)
  if value then
    local confirmation = cjson.decode(value)
    local intent = confirmation['intent']
    if intent['sessionId'] == ARGV[1]
      and intent['companyId'] == ARGV[2]
      and intent['recruiterId'] == ARGV[3]
      and confirmation['state'] == 'pending' then
      confirmation['state'] = 'revoked'
      redis.call('SET', stateKey, cjson.encode(confirmation), 'KEEPTTL')
      redis.call('DEL', confirmationKey)
      count = count + 1
    end
  end
end
redis.call('DEL', KEYS[1])
return count`,
    3,
    indexKey,
    lockKey,
    cancellationKey,
    scope.sessionId,
    scope.companyId,
    scope.recruiterId,
    expectedLockToken,
    'docflow:tool-confirmation:',
    'docflow:tool-confirmation-state:',
  );

  return Number(revoked);
}

export function resetMemorySessionStore(): void {
  memoryLocks.clear();
  memorySessions.clear();
  memorySessionDocuments.clear();
  memoryToolConfirmations.clear();
  memoryConfirmationIndex.clear();
  memoryCancellationGenerations.clear();
  memoryCancellationBlocked.clear();
  activeTurns.clear();
}
