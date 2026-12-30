import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getDefaultCompanyId, type RequestContext } from '@/lib/auth/context';
import { withTransaction } from '@/lib/db/transactions';
import { ecosystemStore } from '@/lib/ecosystemStore';
import {
  createIntegration,
  resetStubIntegrationOwners,
} from '@/lib/integrations';
import { REST_LOCAL_READINESS } from '@/lib/integrations/restSchemas';
import {
  listAuditLogs,
  recordAuditEvent,
  resetMemoryAuditLogs,
} from '@/lib/security/audit';
import {
  listCredentials,
  resetMemoryCredentials,
  storeCredential,
} from '@/lib/security/credentials';
import {
  getTalent,
  registerStubTalentCompany,
  resetStubTalentCompanies,
} from '@/lib/talents';

type StoredTalent = (typeof ecosystemStore.talents)[number];
type StoredIntegration = (typeof ecosystemStore.integrations)[number];
type RestStoreSnapshot = ReturnType<typeof captureRestStore>;
type RestArrayReferences = ReturnType<typeof captureRestArrayReferences>;

const originalAdminContext: RequestContext = {
  company_id: getDefaultCompanyId(),
  recruiter_id: 'transaction_admin',
  role: 'admin',
  auth_source: 'memory_stub',
  request_id: 'req-rest-transaction-original',
};

const companyBAdminContext: RequestContext = {
  company_id: 'company_b',
  recruiter_id: 'transaction_admin_b',
  role: 'admin',
  auth_source: 'memory_stub',
  request_id: 'req-rest-transaction-company-b',
};

function captureRestStore() {
  return structuredClone({
    talents: ecosystemStore.talents,
    integrations: ecosystemStore.integrations,
    syncRuns: ecosystemStore.syncRuns,
    syncItems: ecosystemStore.syncItems,
    fieldMappings: ecosystemStore.fieldMappings,
    externalIdentities: ecosystemStore.externalIdentities,
  });
}

function captureRestArrayReferences() {
  return {
    talents: ecosystemStore.talents,
    integrations: ecosystemStore.integrations,
    syncRuns: ecosystemStore.syncRuns,
    syncItems: ecosystemStore.syncItems,
    fieldMappings: ecosystemStore.fieldMappings,
    externalIdentities: ecosystemStore.externalIdentities,
  };
}

function restoreRestStore(snapshot: RestStoreSnapshot): void {
  ecosystemStore.talents.splice(0, ecosystemStore.talents.length, ...snapshot.talents);
  ecosystemStore.integrations.splice(
    0,
    ecosystemStore.integrations.length,
    ...snapshot.integrations,
  );
  ecosystemStore.syncRuns.splice(0, ecosystemStore.syncRuns.length, ...snapshot.syncRuns);
  ecosystemStore.syncItems.splice(0, ecosystemStore.syncItems.length, ...snapshot.syncItems);
  ecosystemStore.fieldMappings.splice(
    0,
    ecosystemStore.fieldMappings.length,
    ...snapshot.fieldMappings,
  );
  ecosystemStore.externalIdentities.splice(
    0,
    ecosystemStore.externalIdentities.length,
    ...snapshot.externalIdentities,
  );
}

function expectRestStoreToEqual(snapshot: RestStoreSnapshot): void {
  expect(ecosystemStore.talents).toEqual(snapshot.talents);
  expect(ecosystemStore.integrations).toEqual(snapshot.integrations);
  expect(ecosystemStore.syncRuns).toEqual(snapshot.syncRuns);
  expect(ecosystemStore.syncItems).toEqual(snapshot.syncItems);
  expect(ecosystemStore.fieldMappings).toEqual(snapshot.fieldMappings);
  expect(ecosystemStore.externalIdentities).toEqual(snapshot.externalIdentities);
}

function expectRestArrayIdentities(references: RestArrayReferences): void {
  expect(ecosystemStore.talents).toBe(references.talents);
  expect(ecosystemStore.integrations).toBe(references.integrations);
  expect(ecosystemStore.syncRuns).toBe(references.syncRuns);
  expect(ecosystemStore.syncItems).toBe(references.syncItems);
  expect(ecosystemStore.fieldMappings).toBe(references.fieldMappings);
  expect(ecosystemStore.externalIdentities).toBe(references.externalIdentities);
}

function makeTemporaryTalent(id: string): StoredTalent {
  return {
    talent_id: id,
    display_name: 'Temporary Transaction Talent',
    role: 'Software Engineer',
    seniority: 'junior',
    skills: ['TypeScript'],
    domains: ['Recruiting'],
    summary: 'Temporary transaction fixture.',
    availability: 'Immediate',
    location: 'Remote',
    shortlisted: false,
    match_ats: 0,
  };
}

function makeTemporaryIntegration(id: string): StoredIntegration {
  return {
    integration_id: id,
    display_name: 'Temporary REST Integration',
    source_type: 'rest',
    status: 'connected',
    last_sync_at: '2026-12-01T10:00:00Z',
    next_sync_at: null,
    imported: 3,
    created: 1,
    updated: 1,
    ignored: 1,
    errors: 0,
    rest_config: null,
    rest_checkpoint_v1: {
      watermark: {
        updated_at: '2026-12-01T10:00:00Z',
        external_id: 'external-before-transaction',
      },
      continuation_token: 'cursor-before-transaction',
      window_floor: '2026-12-01T00:00:00Z',
      last_committed_page: 1,
      config_hash: 'a'.repeat(64),
      mapping_hash: 'b'.repeat(64),
      last_committed_at: '2026-12-01T10:00:00Z',
    },
    rest_active_operation: {
      operation_id: 'operation-before-transaction',
      operation_kind: 'sync',
      lease_epoch: 1,
      acquired_at: '2026-12-01T10:00:00Z',
      expires_at: '2026-12-01T10:00:45Z',
    },
    rest_rate_window: {
      window_started_at: '2026-12-01T10:00:00Z',
      request_count: 1,
      updated_at: '2026-12-01T10:00:01Z',
    },
    rest_readiness: structuredClone(REST_LOCAL_READINESS),
  };
}

function addTemporaryRestEntries(label: string): void {
  ecosystemStore.talents.push(makeTemporaryTalent(`TAL_TRANSACTION_${label}`));
  ecosystemStore.integrations.push(makeTemporaryIntegration(`INT_TRANSACTION_${label}`));
  ecosystemStore.syncRuns.push({
    sync_run_id: `RUN_TRANSACTION_${label}`,
    details: { phase: 'started' },
  });
  ecosystemStore.syncItems.push({
    item_id: `ITEM_TRANSACTION_${label}`,
    details: { phase: 'queued' },
  });
  ecosystemStore.fieldMappings.push({
    mapping_id: `MAPPING_TRANSACTION_${label}`,
    mapping: { source: 'display_name', target: 'display_name' },
  });
  ecosystemStore.externalIdentities.push({
    identity_id: `IDENTITY_TRANSACTION_${label}`,
    identity: { source_state: 'active' },
  });
}

function expectTemporaryRestEntries(label: string): void {
  expect(ecosystemStore.talents.some((item) => item.talent_id === `TAL_TRANSACTION_${label}`)).toBe(
    true,
  );
  expect(
    ecosystemStore.integrations.some(
      (item) => item.integration_id === `INT_TRANSACTION_${label}`,
    ),
  ).toBe(true);
  expect(ecosystemStore.syncRuns).toContainEqual(
    expect.objectContaining({ sync_run_id: `RUN_TRANSACTION_${label}` }),
  );
  expect(ecosystemStore.syncItems).toContainEqual(
    expect.objectContaining({ item_id: `ITEM_TRANSACTION_${label}` }),
  );
  expect(ecosystemStore.fieldMappings).toContainEqual(
    expect.objectContaining({ mapping_id: `MAPPING_TRANSACTION_${label}` }),
  );
  expect(ecosystemStore.externalIdentities).toContainEqual(
    expect.objectContaining({ identity_id: `IDENTITY_TRANSACTION_${label}` }),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

describe('REST memory store transactions', () => {
  let baselineSnapshot: RestStoreSnapshot;
  let baselineArrayReferences: RestArrayReferences;

  beforeEach(() => {
    resetMemoryAuditLogs();
    resetMemoryCredentials();
    resetStubTalentCompanies();
    resetStubIntegrationOwners();
    baselineSnapshot = captureRestStore();
    baselineArrayReferences = captureRestArrayReferences();
  });

  afterEach(() => {
    restoreRestStore(baselineSnapshot);
    resetMemoryAuditLogs();
    resetMemoryCredentials();
    resetStubTalentCompanies();
    resetStubIntegrationOwners();
  });

  it('gives each REST integration an isolated readiness object', async () => {
    const firstPublic = await createIntegration(originalAdminContext, {
      display_name: 'Temporary REST Integration A',
      source_type: 'rest',
    });
    const secondPublic = await createIntegration(originalAdminContext, {
      display_name: 'Temporary REST Integration B',
      source_type: 'rest',
    });

    const firstReadiness = ecosystemStore.integrations.find(
      (item) => item.integration_id === firstPublic.integration_id,
    )?.rest_readiness;
    const secondReadiness = ecosystemStore.integrations.find(
      (item) => item.integration_id === secondPublic.integration_id,
    )?.rest_readiness;
    if (!firstReadiness || !secondReadiness) {
      throw new Error('Expected both temporary REST integrations to have readiness state.');
    }

    expect(firstReadiness).not.toBe(secondReadiness);
    expect(firstReadiness).not.toBe(REST_LOCAL_READINESS);
    expect(secondReadiness).not.toBe(REST_LOCAL_READINESS);

    (firstReadiness as { production_blocked: boolean }).production_blocked = false;
    expect(secondReadiness.production_blocked).toBe(true);
    expect(REST_LOCAL_READINESS.production_blocked).toBe(true);
  });

  it('restores every tracked array deeply while preserving array identities', async () => {
    const talentRootReference = ecosystemStore.talents[0];
    if (!talentRootReference) {
      throw new Error('Expected the fixture talent to exist.');
    }
    const talentRootContent = structuredClone(talentRootReference);
    const sentinel = new Error('rollback sentinel');

    await expect(
      withTransaction(async () => {
        talentRootReference.display_name = 'Mutated during transaction';
        talentRootReference.skills.push('RollbackProbe');
        talentRootReference.domains.push('RollbackProbe');

        const existingRecords = [
          ecosystemStore.syncRuns[0],
          ecosystemStore.syncItems[0],
          ecosystemStore.fieldMappings[0],
          ecosystemStore.externalIdentities[0],
        ];
        for (const record of existingRecords) {
          if (record) {
            record.rollback_probe = { nested: { mutated: true } };
          }
        }

        addTemporaryRestEntries('ROLLBACK');
        throw sentinel;
      }),
    ).rejects.toBe(sentinel);

    expectRestStoreToEqual(baselineSnapshot);
    expectRestArrayIdentities(baselineArrayReferences);
    expect(ecosystemStore.talents[0]).toBe(talentRootReference);
    expect(talentRootReference).toEqual(talentRootContent);
  });

  it('rolls back audit, talent ownership, and credential participants together', async () => {
    const fixtureTalent = ecosystemStore.talents[0];
    if (!fixtureTalent) {
      throw new Error('Expected the fixture talent to exist.');
    }

    const talentId = fixtureTalent.talent_id;
    const integrationId = 'INT_TRANSACTION_ATOMIC_ROLLBACK';
    const auditAction = 'rest.transaction.atomic_rollback';
    const auditFilter = { action: auditAction };
    const sentinel = new Error('multi-participant rollback sentinel');

    await expect(listAuditLogs(originalAdminContext, auditFilter)).resolves.toEqual([]);
    await expect(listCredentials(originalAdminContext, integrationId)).resolves.toEqual([]);

    await expect(
      withTransaction(async () => {
        await recordAuditEvent({
          ctx: originalAdminContext,
          action: auditAction,
          entity_type: 'integration',
          entity_id: integrationId,
          outcome: 'success',
          source: 'api',
        });
        registerStubTalentCompany(talentId, 'company_b');
        await storeCredential(originalAdminContext, {
          integration_id: integrationId,
          credential_type: 'api_key',
          secret: 'transaction-only-value',
        });
        throw sentinel;
      }),
    ).rejects.toBe(sentinel);

    await expect(listAuditLogs(originalAdminContext, auditFilter)).resolves.toEqual([]);
    await expect(listCredentials(originalAdminContext, integrationId)).resolves.toEqual([]);
    await expect(getTalent(talentId, companyBAdminContext)).rejects.toMatchObject({
      name: 'TalentNotFoundError',
      talentId,
    });
    await expect(getTalent(talentId, originalAdminContext)).resolves.toMatchObject({ talent_id: talentId });
  });

  it('preserves successful changes and returns the callback value', async () => {
    const returnedValue = { transaction: 'committed' };

    const result = await withTransaction(async () => {
      addTemporaryRestEntries('COMMIT');
      return returnedValue;
    });

    expect(result).toBe(returnedValue);
    expectTemporaryRestEntries('COMMIT');
    expectRestArrayIdentities(baselineArrayReferences);
  });

  it('serializes concurrent transactions before the next commit captures state', async () => {
    const talentRootReference = ecosystemStore.talents[0];
    if (!talentRootReference) {
      throw new Error('Expected the fixture talent to exist.');
    }
    const talentRootContent = structuredClone(talentRootReference);
    const sentinel = new Error('serialized rollback sentinel');

    let resolveFirstEntered!: () => void;
    const firstEntered = new Promise<void>((resolve) => {
      resolveFirstEntered = resolve;
    });
    let resolveFirstRelease!: () => void;
    const firstRelease = new Promise<void>((resolve) => {
      resolveFirstRelease = resolve;
    });
    let resolveSecondEntered!: () => void;
    const secondEntered = new Promise<void>((resolve) => {
      resolveSecondEntered = resolve;
    });

    let secondCallbackExecuted = false;
    const firstTransaction = withTransaction(async () => {
      talentRootReference.display_name = 'Mutated by the blocked transaction';
      talentRootReference.skills.push('SerializedRollbackProbe');
      addTemporaryRestEntries('SERIALIZED_ROLLBACK');
      resolveFirstEntered();
      await firstRelease;
      throw sentinel;
    });
    void firstTransaction.catch(() => undefined);
    let secondTransaction: Promise<void> | undefined;

    try {
      await firstEntered;
      secondTransaction = withTransaction(async () => {
        secondCallbackExecuted = true;
        resolveSecondEntered();
        addTemporaryRestEntries('SERIALIZED_COMMIT');
      });

      await Promise.resolve();
      await Promise.resolve();
      expect(secondCallbackExecuted).toBe(false);

      resolveFirstRelease();
      await expect(firstTransaction).rejects.toBe(sentinel);
      await secondEntered;
      await secondTransaction;
      expect(secondCallbackExecuted).toBe(true);
    } finally {
      resolveFirstRelease();
      await Promise.allSettled(
        secondTransaction ? [firstTransaction, secondTransaction] : [firstTransaction],
      );
    }

    expect(ecosystemStore.talents[0]).toBe(talentRootReference);
    expect(talentRootReference).toEqual(talentRootContent);
    expect(
      ecosystemStore.talents.some(
        (talent) => talent.talent_id === 'TAL_TRANSACTION_SERIALIZED_ROLLBACK',
      ),
    ).toBe(false);
    expectTemporaryRestEntries('SERIALIZED_COMMIT');
    expectRestArrayIdentities(baselineArrayReferences);
  });

  it('supports reentrant callbacks while an outer rollback remains authoritative', async () => {
    const sentinel = new Error('outer nested transaction sentinel');
    let nestedCallbackExecuted = false;

    await expect(
      withTransaction(async () => {
        addTemporaryRestEntries('NESTED_OUTER');
        const nestedResult = await withTransaction(async () => {
          nestedCallbackExecuted = true;
          addTemporaryRestEntries('NESTED_INNER');
          return 'nested committed callback';
        });

        expect(nestedResult).toBe('nested committed callback');
        throw sentinel;
      }),
    ).rejects.toBe(sentinel);

    expect(nestedCallbackExecuted).toBe(true);
    expectRestStoreToEqual(baselineSnapshot);
    expectRestArrayIdentities(baselineArrayReferences);
  });

  it('rolls back nested REST checkpoint changes and retains the baseline integration', async () => {
    const integrationId = 'INT_TRANSACTION_NESTED_ROLLBACK';
    ecosystemStore.integrations.push(makeTemporaryIntegration(integrationId));
    const beforeTransaction = captureRestStore();
    const referencesBeforeTransaction = captureRestArrayReferences();
    const checkpointBefore = structuredClone(
      ecosystemStore.integrations.find((item) => item.integration_id === integrationId)
        ?.rest_checkpoint_v1,
    );
    const sentinel = new Error('nested rollback sentinel');

    await expect(
      withTransaction(async () => {
        const integrationIndex = ecosystemStore.integrations.findIndex(
          (item) => item.integration_id === integrationId,
        );
        const integration = ecosystemStore.integrations[integrationIndex];
        if (!integration?.rest_checkpoint_v1) {
          throw new Error('Expected the temporary checkpoint to exist.');
        }

        const watermark = integration.rest_checkpoint_v1.watermark;
        if (!isRecord(watermark)) {
          throw new Error('Expected the temporary checkpoint watermark to exist.');
        }

        watermark.external_id = 'external-mutated-during-transaction';
        integration.rest_checkpoint_v1.last_committed_page = 9;
        ecosystemStore.integrations.splice(integrationIndex, 1);
        throw sentinel;
      }),
    ).rejects.toBe(sentinel);

    expectRestStoreToEqual(beforeTransaction);
    expectRestArrayIdentities(referencesBeforeTransaction);
    const retainedIntegration = ecosystemStore.integrations.find(
      (item) => item.integration_id === integrationId,
    );
    expect(retainedIntegration?.rest_checkpoint_v1).toEqual(checkpointBefore);
  });
});
