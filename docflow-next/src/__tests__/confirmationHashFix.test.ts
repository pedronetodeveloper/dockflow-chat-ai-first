import { describe, expect, it } from 'vitest';
import { canonicalizeToolInput, computePayloadHash } from '@/lib/agent/guardrails';

describe('confirmation executable payload', () => {
  it('uses confirm:true in the stored hash', () => {
    const proposalArgs = {
      document_id: 'DOC_A',
      job_id: 'JOB_095',
      confirm: false,
      proposed: { role: 'Engenheiro de IA' },
    };
    const executableArgs = { ...proposalArgs, confirm: true };

    expect(computePayloadHash('talent_register_from_document', proposalArgs)).not.toBe(
      computePayloadHash('talent_register_from_document', executableArgs),
    );
    expect(computePayloadHash(
      'talent_register_from_document',
      canonicalizeToolInput(executableArgs),
    )).toBeDefined();
  });
});
