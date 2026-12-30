import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET as getHealth } from '@/app/api/health/route';
import { AuthConfigurationError, type RequestContext } from '@/lib/auth/context';
import {
  getMongoDb,
  isMemoryStubMode,
  MongoConfigurationError,
} from '@/lib/db/mongo';
import { acquireTurnLock, RedisConfigurationError } from '@/lib/session/redis';
import { searchTalents } from '@/lib/talents';

describe('mongo fail-closed persistence', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('reports memory stub mode accurately based on DOCFLOW_MEMORY_STUB', () => {
    vi.stubEnv('DOCFLOW_MEMORY_STUB', '1');
    expect(isMemoryStubMode()).toBe(true);

    vi.stubEnv('DOCFLOW_MEMORY_STUB', '');
    expect(isMemoryStubMode()).toBe(false);
  });

  it('throws MongoConfigurationError when DOCFLOW_MEMORY_STUB=1 in production', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('DOCFLOW_MEMORY_STUB', '1');

    expect(() => isMemoryStubMode()).toThrow(MongoConfigurationError);
  });

  it('fails closed when DOCFLOW_MEMORY_STUB is unset and MONGODB_URI is empty or unset', async () => {
    vi.stubEnv('DOCFLOW_MEMORY_STUB', '');
    vi.stubEnv('MONGODB_URI', '');

    await expect(getMongoDb()).rejects.toBeInstanceOf(MongoConfigurationError);

    vi.stubEnv('MONGODB_URI', '   ');
    await expect(getMongoDb()).rejects.toBeInstanceOf(MongoConfigurationError);
  });

  it('returns 200 memory_stub in stub mode and 503 degraded when MongoDB is unconfigured', async () => {
    vi.stubEnv('DOCFLOW_MEMORY_STUB', '1');
    const stubResponse = await getHealth();

    expect(stubResponse.status).toBe(200);
    await expect(stubResponse.json()).resolves.toEqual({
      status: 'ok',
      api: 'up',
      persistence: 'memory_stub',
    });

    vi.stubEnv('DOCFLOW_MEMORY_STUB', '');
    vi.stubEnv('MONGODB_URI', '');
    const degradedResponse = await getHealth();

    expect(degradedResponse.status).toBe(503);
    await expect(degradedResponse.json()).resolves.toEqual({
      status: 'degraded',
      api: 'up',
      persistence: 'down',
    });
  });

  it('rejects searchTalents with MongoConfigurationError instead of falling back to memory', async () => {
    vi.stubEnv('DOCFLOW_MEMORY_STUB', '');
    vi.stubEnv('MONGODB_URI', '');

    const ctx: RequestContext = {
      company_id: 'default',
      recruiter_id: 'MR.ROBOT',
      role: 'admin',
      auth_source: 'bearer_hmac',
    };
    await expect(searchTalents({}, ctx)).rejects.toBeInstanceOf(MongoConfigurationError);
  });

  it('fails closed with AuthConfigurationError when omitting ctx without stub or dev auth', async () => {
    vi.stubEnv('DOCFLOW_MEMORY_STUB', '');
    vi.stubEnv('DOCFLOW_ALLOW_DEV_AUTH', '');
    vi.stubEnv('MONGODB_URI', '');

    await expect(searchTalents({})).rejects.toBeInstanceOf(AuthConfigurationError);
  });

  it('fails closed in acquireTurnLock when DOCFLOW_MEMORY_STUB is unset and REDIS_URL is empty', async () => {
    vi.stubEnv('DOCFLOW_MEMORY_STUB', '');
    vi.stubEnv('REDIS_URL', '');

    await expect(acquireTurnLock('sess-test')).rejects.toBeInstanceOf(
      RedisConfigurationError,
    );
  });
});
