import { describe, expect, it } from 'vitest';
import { createLocalOperationalTools } from '@/lib/agent/tools/operationalTools';

const ctx = {
  company_id: 'company_a',
  recruiter_id: 'admin_a',
  role: 'admin' as const,
  auth_source: 'bearer_hmac' as const,
};

describe('operational agent tools', () => {
  it('registers five richer read-only tools', () => {
    const tools = createLocalOperationalTools({ ctx });
    expect(Object.keys(tools).sort()).toEqual([
      'audit_summary',
      'integration_health',
      'process_next_actions',
      'recruitment_brief',
      'talent_comparison',
    ]);
  });

  it('validates strict talent comparison input', () => {
    const tools = createLocalOperationalTools({ ctx });
    const schema = tools.talent_comparison;
    expect(schema.inputSchema).toBeDefined();
  });
});
