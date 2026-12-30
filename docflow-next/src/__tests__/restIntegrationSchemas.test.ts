import { describe, expect, it } from 'vitest';
import {
  REST_ACCEPTED_LIMITS,
  REST_CONTRACT_VERSION,
  REST_D7_POLICY_VERSION,
  REST_PURPOSE,
  REST_REVIEW_DAYS,
  RestCheckpointPublicV1Schema,
  RestCollectionPathSchema,
  RestConfigInputSchema,
  RestConfigPublicSchema,
  RestConfirmationBodySchema,
  RestD7TextSchema,
  RestExternalIdentityFieldsSchema,
  RestHttpsOriginSchema,
  RestJsonPointerSchema,
  RestPageEvidenceSchema,
  RestPublicRunFieldsSchema,
  RestRunFieldsSchema,
  RestSyncItemLegacyPublicSchema,
  RestSyncItemPublicResultSchema,
  RestSyncItemPublicSchema,
} from '@/lib/integrations/restSchemas';

const VALID_SHA256 = 'a'.repeat(64);
const STARTED_AT = '2026-12-01T10:00:00Z';
const FINISHED_AT = '2026-12-01T10:00:01Z';

function makeConfigInput() {
  return {
    base_origin: 'https://talents.example.com',
    collection_path: '/v1/talents',
    updated_at_path: '/attributes/updated_at',
    deletion_path: '/attributes/deleted_at',
    d7: {
      purpose: REST_PURPOSE,
      consent_reference: 'Consent record RC-2026-42',
      external_system_name: 'Talent Source Example',
      external_system_tenant_id: 'tenant-docflow-42',
      responsible_admin_id: 'admin-42',
      retention_review_days: REST_REVIEW_DAYS,
      policy_version: REST_D7_POLICY_VERSION,
    },
  };
}

function makePublicConfig() {
  return {
    ...RestConfigInputSchema.parse(makeConfigInput()),
    readiness: {
      implementation_mode: 'local_fake_transport_only',
      local_implementation_approved: true,
      local_approval_date: '2026-12-25',
      dpo_accepted: false,
      external_egress_approved: false,
      production_blocked: true,
    },
    credential: null,
    rest_checkpoint_v1: null,
  };
}

function makePageEvidence(overrides: Record<string, unknown> = {}) {
  return {
    page_number: 1,
    status: 'completed',
    attempt_count: 1,
    started_at: STARTED_AT,
    finished_at: FINISHED_AT,
    elapsed_ms: 1_000,
    cursor_before_fingerprint: null,
    cursor_after_fingerprint: VALID_SHA256,
    received: 0,
    created: 0,
    updated: 0,
    ignored: 0,
    duplicates: 0,
    deleted: 0,
    reactivated: 0,
    errors: 0,
    error_class: null,
    terminal_reason: null,
    ...overrides,
  };
}

function makeRunFields(overrides: Record<string, unknown> = {}) {
  return {
    run_kind: 'sync',
    status: 'completed',
    cursor_before: null,
    cursor_after: null,
    completed_pages: 1,
    attempt_count: 1,
    received: 0,
    created: 0,
    updated: 0,
    ignored: 0,
    duplicates: 0,
    deleted: 0,
    reactivated: 0,
    errors: 0,
    error_class: null,
    terminal_reason: null,
    pages: [makePageEvidence()],
    ...overrides,
  };
}

function makePublicRunFields(overrides: Record<string, unknown> = {}) {
  return {
    run_kind: 'sync',
    status: 'completed',
    cursor_before_fingerprint: null,
    cursor_after_fingerprint: null,
    completed_pages: 1,
    attempt_count: 1,
    received: 0,
    created: 0,
    updated: 0,
    ignored: 0,
    duplicates: 0,
    deleted: 0,
    reactivated: 0,
    errors: 0,
    error_class: null,
    terminal_reason: null,
    pages: [makePageEvidence()],
    ...overrides,
  };
}

describe('REST integration schemas', () => {
  it('accepts a valid config and applies the documented defaults', () => {
    const parsed = RestConfigInputSchema.parse(makeConfigInput());

    expect(parsed).toMatchObject({
      contract_version: REST_CONTRACT_VERSION,
      method: 'GET',
      items_path: '/data',
      next_cursor_path: '/meta/next_cursor',
      filters: {},
      cursor_param: 'cursor',
      page_size_param: 'limit',
      updated_at_param: 'updated_at',
      page_size: REST_ACCEPTED_LIMITS.defaultPageSize,
      request_timeout_ms: REST_ACCEPTED_LIMITS.requestTimeoutMs,
      max_attempts: REST_ACCEPTED_LIMITS.maxAttempts,
    });

    const overrideParse = RestConfigInputSchema.safeParse({
      ...makeConfigInput(),
      items_path: '/items',
      next_cursor_path: '/pagination/next',
      filters: { state: 'active' },
      cursor_param: 'next_page',
      page_size_param: 'per_page',
      updated_at_param: 'since',
      page_size: 25,
      request_timeout_ms: 3_000,
      max_attempts: 2,
    });
    expect(overrideParse.success).toBe(true);
  });

  it('applies D7 text limits after trimming and preserves placeholder rejection', () => {
    expect(RestD7TextSchema.safeParse('x'.repeat(240)).success).toBe(true);
    expect(RestD7TextSchema.safeParse('x'.repeat(241)).success).toBe(false);
    for (const placeholder of ['', '   ', 'n/a', ' provider ']) {
      expect(RestD7TextSchema.safeParse(placeholder).success, placeholder).toBe(false);
    }

    const config = makeConfigInput();
    expect(
      RestConfigInputSchema.safeParse({
        ...config,
        d7: {
          ...config.d7,
          consent_reference: 'c'.repeat(512),
          external_system_name: 'p'.repeat(160),
          external_system_tenant_id: 't'.repeat(160),
        },
      }).success,
    ).toBe(true);
    expect(
      RestConfigInputSchema.safeParse({
        ...config,
        d7: { ...config.d7, consent_reference: 'c'.repeat(513) },
      }).success,
    ).toBe(false);
    expect(
      RestConfigInputSchema.safeParse({
        ...config,
        d7: { ...config.d7, external_system_name: 'p'.repeat(161) },
      }).success,
    ).toBe(false);
    expect(
      RestConfigInputSchema.safeParse({
        ...config,
        d7: { ...config.d7, external_system_tenant_id: 't'.repeat(161) },
      }).success,
    ).toBe(false);
  });

  it('rejects unsafe origins, collection paths, and JSON pointers', () => {
    for (const origin of [
      'http://talents.example.com',
      'https://user:secret@talents.example.com',
      'https://talents.example.com/',
      'https://talents.example.com/v1',
      'https://talents.example.com?token=secret',
      'https://talents.example.com#fragment',
      'https://*.example.com',
    ]) {
      expect(RestHttpsOriginSchema.safeParse(origin).success, origin).toBe(false);
    }

    for (const path of [
      '//attacker.example/path',
      'https://attacker.example/path',
      '/v1/talents?cursor=secret',
      '/v1/talents#fragment',
      '/v1\\talents',
      '/v1/../admin',
    ]) {
      expect(RestCollectionPathSchema.safeParse(path).success, path).toBe(false);
    }

    expect(RestJsonPointerSchema.safeParse('/meta/next_cursor').success).toBe(true);
    for (const pointer of [
      'data',
      '/data/0',
      '/data/*',
      '/data/[id]',
      '/data/~2escape',
      '/data//name',
      '/data/__proto__/token',
    ]) {
      expect(RestJsonPointerSchema.safeParse(pointer).success, pointer).toBe(false);
    }
  });

  it('rejects extra secrets and raw cursors in public contracts', () => {
    expect(RestConfigPublicSchema.safeParse(makePublicConfig()).success).toBe(true);
    expect(
      RestConfigPublicSchema.safeParse({
        ...makePublicConfig(),
        access_token: 'must-not-leak',
      }).success,
    ).toBe(false);

    expect(
      RestConfigPublicSchema.safeParse({
        ...makePublicConfig(),
        credential: {
          credential_id: 'credential-1',
          credential_type: 'api_key',
          has_secret: true,
          key_version: 'v1',
          rotated_at: null,
          revoked_at: null,
          secret: 'must-not-leak',
        },
      }).success,
    ).toBe(false);

    const publicCheckpoint = {
      watermark: {
        updated_at: STARTED_AT,
        external_id_fingerprint: VALID_SHA256,
      },
      continuation_token_fingerprint: VALID_SHA256,
      window_floor: null,
      last_committed_page: 0,
      config_hash: VALID_SHA256,
      mapping_hash: VALID_SHA256,
      last_committed_at: null,
    };
    expect(RestCheckpointPublicV1Schema.safeParse(publicCheckpoint).success).toBe(true);
    expect(
      RestCheckpointPublicV1Schema.safeParse({
        ...publicCheckpoint,
        continuation_token: 'raw-cursor-value',
      }).success,
    ).toBe(false);
    expect(
      RestCheckpointPublicV1Schema.safeParse({
        ...publicCheckpoint,
        watermark: {
          updated_at: STARTED_AT,
          external_id_fingerprint: VALID_SHA256,
          external_id: 'raw-external-id',
        },
      }).success,
    ).toBe(false);
    expect(
      RestCheckpointPublicV1Schema.safeParse({
        ...publicCheckpoint,
        watermark: {
          updated_at: STARTED_AT,
          external_id: 'raw-external-id',
        },
      }).success,
    ).toBe(false);

    expect(RestPublicRunFieldsSchema.safeParse(makePublicRunFields()).success).toBe(true);
    expect(
      RestPublicRunFieldsSchema.safeParse({
        ...makePublicRunFields(),
        cursor_before: 'raw-cursor-before',
        cursor_after: 'raw-cursor-after',
      }).success,
    ).toBe(false);
  });

  it('exposes only strict public REST sync item fields', () => {
    const publicItem = {
      item_id: 'item-1',
      run_id: 'run-1',
      integration_id: 'integration-1',
      talent_id: 'talent-1',
      page_number: 1,
      safe_record_id: 'A'.repeat(43),
      attempt: 1,
      status: 'created',
      content_hash: VALID_SHA256,
      error_code: null,
      error_message: null,
      recorded_at: STARTED_AT,
    };
    const legacyPublicItem = {
      ...publicItem,
      page_number: null,
      safe_record_id: null,
      attempt: null,
    };

    expect(RestSyncItemPublicSchema.safeParse(publicItem).success).toBe(true);
    expect(RestSyncItemLegacyPublicSchema.safeParse(legacyPublicItem).success).toBe(true);
    expect(RestSyncItemPublicResultSchema.safeParse(publicItem).success).toBe(true);
    expect(RestSyncItemPublicResultSchema.safeParse(legacyPublicItem).success).toBe(true);

    for (const [item, schema] of [
      [publicItem, RestSyncItemPublicSchema],
      [legacyPublicItem, RestSyncItemLegacyPublicSchema],
    ] as const) {
      for (const extra of [
        { external_id: 'raw-external-id' },
        { source_record_id: 'raw-source-record-id' },
        { cursor: 'raw-cursor' },
        { cursor_before: 'raw-cursor-before' },
        { cursor_after: 'raw-cursor-after' },
        { raw_sample: { external_id: 'raw-external-id' } },
      ]) {
        expect(schema.safeParse({ ...item, ...extra }).success, JSON.stringify(extra)).toBe(false);
      }
    }

    for (const field of ['page_number', 'attempt', 'safe_record_id'] as const) {
      const missingFullField: Partial<typeof publicItem> = { ...publicItem };
      delete missingFullField[field];
      expect(RestSyncItemPublicSchema.safeParse(missingFullField).success, field).toBe(false);
      expect(
        RestSyncItemPublicSchema.safeParse({ ...publicItem, [field]: null }).success,
        field,
      ).toBe(false);

      const missingLegacyField: Partial<typeof legacyPublicItem> = { ...legacyPublicItem };
      delete missingLegacyField[field];
      expect(RestSyncItemPublicResultSchema.safeParse(missingLegacyField).success, field).toBe(false);
      expect(
        RestSyncItemPublicResultSchema.safeParse({
          ...legacyPublicItem,
          [field]: publicItem[field],
        }).success,
        field,
      ).toBe(false);
    }

    for (const field of [
      'item_id',
      'run_id',
      'integration_id',
      'talent_id',
      'status',
      'content_hash',
      'error_code',
      'error_message',
      'recorded_at',
    ] as const) {
      const missingField: Partial<typeof legacyPublicItem> = { ...legacyPublicItem };
      delete missingField[field];
      expect(RestSyncItemLegacyPublicSchema.safeParse(missingField).success, field).toBe(false);
    }

    for (const invalid of [
      { page_number: 0 },
      { page_number: REST_ACCEPTED_LIMITS.maxPagesPerOperation + 1 },
      { attempt: 0 },
      { attempt: REST_ACCEPTED_LIMITS.maxAttempts + 1 },
      { safe_record_id: 'A'.repeat(42) },
      { safe_record_id: `${'A'.repeat(42)}=` },
    ]) {
      expect(RestSyncItemPublicSchema.safeParse({ ...publicItem, ...invalid }).success).toBe(false);
    }
  });

  it('accepts only a strict affirmative confirmation with a valid preview hash', () => {
    const validConfirmation = {
      confirmed: true,
      preview_hash: VALID_SHA256,
    };

    expect(RestConfirmationBodySchema.safeParse(validConfirmation).success).toBe(true);

    for (const confirmation of [
      { confirmed: false, preview_hash: VALID_SHA256 },
      { preview_hash: VALID_SHA256 },
      { confirmed: true, preview_hash: 'A'.repeat(64) },
      { confirmed: true, preview_hash: 'a'.repeat(63) },
      { ...validConfirmation, bypass: true },
    ]) {
      expect(RestConfirmationBodySchema.safeParse(confirmation).success).toBe(false);
    }
  });

  it('enforces external identity inactivity and retention-review rules', () => {
    const activeIdentity = {
      source_state: 'active',
      source_updated_at: STARTED_AT,
      inactive_at: null,
      inactive_reason: null,
      reactivated_at: null,
      retention_review_due_at: null,
      policy_version: REST_D7_POLICY_VERSION,
    };
    expect(RestExternalIdentityFieldsSchema.safeParse(activeIdentity).success).toBe(true);

    expect(
      RestExternalIdentityFieldsSchema.safeParse({
        ...activeIdentity,
        inactive_at: STARTED_AT,
        inactive_reason: 'source_deleted',
        retention_review_due_at: '2027-12-01T10:00:00Z',
      }).success,
    ).toBe(false);

    const inactiveIdentity = {
      ...activeIdentity,
      source_state: 'inactive',
      inactive_at: '2026-01-01T00:00:00Z',
      inactive_reason: 'consent_withdrawn',
      retention_review_due_at: '2027-01-01T00:00:00Z',
    };
    expect(RestExternalIdentityFieldsSchema.safeParse(inactiveIdentity).success).toBe(true);
    expect(
      RestExternalIdentityFieldsSchema.safeParse({
        ...inactiveIdentity,
        inactive_at: null,
        inactive_reason: null,
        retention_review_due_at: null,
      }).success,
    ).toBe(false);
    expect(
      RestExternalIdentityFieldsSchema.safeParse({
        ...inactiveIdentity,
        reactivated_at: STARTED_AT,
      }).success,
    ).toBe(false);
    expect(
      RestExternalIdentityFieldsSchema.safeParse({
        ...inactiveIdentity,
        retention_review_due_at: '2027-01-02T00:00:00Z',
      }).success,
    ).toBe(false);
  });

  it('rejects invalid page and run status combinations', () => {
    expect(RestPageEvidenceSchema.safeParse(makePageEvidence()).success).toBe(true);
    expect(
      RestPageEvidenceSchema.safeParse(
        makePageEvidence({ status: 'completed', error_class: 'transport' }),
      ).success,
    ).toBe(false);
    expect(
      RestPageEvidenceSchema.safeParse(
        makePageEvidence({ status: 'completed', terminal_reason: 'request_failed' }),
      ).success,
    ).toBe(false);
    expect(
      RestPageEvidenceSchema.safeParse(
        makePageEvidence({ status: 'completed', finished_at: null }),
      ).success,
    ).toBe(false);
    expect(
      RestPageEvidenceSchema.safeParse(
        makePageEvidence({ status: 'failed', error_class: null, finished_at: null }),
      ).success,
    ).toBe(false);
    expect(
      RestPageEvidenceSchema.safeParse(
        makePageEvidence({
          status: 'failed',
          error_class: 'transport',
          terminal_reason: null,
        }),
      ).success,
    ).toBe(false);
    expect(
      RestPageEvidenceSchema.safeParse(
        makePageEvidence({ status: 'timeout', error_class: 'transport', finished_at: null }),
      ).success,
    ).toBe(false);

    expect(RestRunFieldsSchema.safeParse(makeRunFields()).success).toBe(true);
    expect(
      RestRunFieldsSchema.safeParse(
        makeRunFields({
          status: 'completed',
          error_class: 'transport',
          terminal_reason: 'request_failed',
        }),
      ).success,
    ).toBe(false);
    expect(
      RestRunFieldsSchema.safeParse(
        makeRunFields({ status: 'failed', error_class: 'transport', terminal_reason: null }),
      ).success,
    ).toBe(false);
  });

  it('enforces truthful page classifications and timing', () => {
    expect(
      RestPageEvidenceSchema.safeParse(
        makePageEvidence({ received: 1, created: 1, elapsed_ms: 0 }),
      ).success,
    ).toBe(true);
    expect(
      RestPageEvidenceSchema.safeParse(makePageEvidence({ received: 2, created: 1 })).success,
    ).toBe(false);
    expect(
      RestPageEvidenceSchema.safeParse(
        makePageEvidence({ started_at: FINISHED_AT, finished_at: STARTED_AT }),
      ).success,
    ).toBe(false);
    expect(
      RestPageEvidenceSchema.safeParse(
        makePageEvidence({ elapsed_ms: REST_ACCEPTED_LIMITS.operationDeadlineMs + 1 }),
      ).success,
    ).toBe(false);

    const failedPage = makePageEvidence({
      status: 'failed',
      received: 10,
      error_class: 'transport',
      terminal_reason: 'request_failed',
    });
    expect(RestPageEvidenceSchema.safeParse(failedPage).success).toBe(true);
    expect(RestPageEvidenceSchema.safeParse({ ...failedPage, errors: 1 }).success).toBe(false);
  });

  it('reconciles run counters and terminal page evidence', () => {
    expect(
      RestRunFieldsSchema.safeParse(
        makeRunFields({ completed_pages: 0, attempt_count: 0, pages: [] }),
      ).success,
    ).toBe(false);
    expect(
      RestRunFieldsSchema.safeParse(
        makeRunFields({
          completed_pages: 0,
          pages: [
            makePageEvidence({
              status: 'failed',
              error_class: 'transport',
              terminal_reason: 'request_failed',
            }),
          ],
        }),
      ).success,
    ).toBe(false);
    expect(
      RestRunFieldsSchema.safeParse(
        makeRunFields({
          status: 'failed',
          error_class: 'transport',
          terminal_reason: 'request_failed',
        }),
      ).success,
    ).toBe(false);
    expect(
      RestRunFieldsSchema.safeParse(
        makeRunFields({
          status: 'failed',
          error_class: 'operation_cap',
          terminal_reason: 'operation_cap',
        }),
      ).success,
    ).toBe(true);
    expect(
      RestRunFieldsSchema.safeParse(
        makeRunFields({
          status: 'failed',
          error_class: 'transport',
          terminal_reason: 'transport',
        }),
      ).success,
    ).toBe(false);

    const terminalPage = makePageEvidence({
      status: 'failed',
      received: 10,
      error_class: 'transport',
      terminal_reason: 'request_failed',
    });
    expect(
      RestRunFieldsSchema.safeParse(
        makeRunFields({
          status: 'failed',
          completed_pages: 0,
          received: 10,
          pages: [terminalPage],
          error_class: 'transport',
          terminal_reason: 'request_failed',
        }),
      ).success,
    ).toBe(true);
    expect(
      RestRunFieldsSchema.safeParse(
        makeRunFields({
          status: 'failed',
          completed_pages: 0,
          attempt_count: 0,
          pages: [],
          error_class: 'configuration',
          terminal_reason: 'pre_page_failure',
        }),
      ).success,
    ).toBe(true);

    expect(RestRunFieldsSchema.safeParse(makeRunFields({ received: 1 })).success).toBe(false);
    expect(RestRunFieldsSchema.safeParse(makeRunFields({ attempt_count: 2 })).success).toBe(false);
    expect(RestRunFieldsSchema.safeParse(makeRunFields({ completed_pages: 0 })).success).toBe(false);
    expect(
      RestRunFieldsSchema.safeParse(
        makeRunFields({
          completed_pages: 2,
          attempt_count: 2,
          pages: [makePageEvidence(), makePageEvidence({ page_number: 3 })],
        }),
      ).success,
    ).toBe(false);

    expect(
      RestRunFieldsSchema.safeParse(
        makeRunFields({ status: 'running', completed_pages: 0, attempt_count: 0, pages: [] }),
      ).success,
    ).toBe(true);
    expect(
      RestRunFieldsSchema.safeParse(
        makeRunFields({
          status: 'running',
          error_class: 'transport',
          terminal_reason: 'request_failed',
        }),
      ).success,
    ).toBe(false);

    expect(
      RestPublicRunFieldsSchema.safeParse(
        makePublicRunFields({ completed_pages: 0, attempt_count: 0, pages: [] }),
      ).success,
    ).toBe(false);
  });
});
