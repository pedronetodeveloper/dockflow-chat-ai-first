import { asSchema } from 'ai';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as talentShortlistRoute from '@/app/api/talents/[talentId]/shortlist/route';
import * as talentsRoute from '@/app/api/talents/route';
import { createLocalTalentTools } from '@/lib/agent/tools/talentTools';
import { resolveAgentRuntime } from '@/lib/agent/runtime';
import { AGENT_TOOL_NAMES } from '@/lib/config';
import { ecosystemStore } from '@/lib/ecosystemStore';
import { talents as talentParityFixtures } from '@/lib/fixtures/talents';
import { connectDocflowMcp } from '@/lib/mcp/client';
import * as talentsModule from '@/lib/talents';
import { searchTalents, type Talent } from '@/lib/talents';

vi.mock('@/lib/mcp/client', () => ({
  connectDocflowMcp: vi.fn(() => {
    throw new Error('talent search must not connect to MCP');
  }),
  filterAgentTools: vi.fn(),
}));

const publicTalentFields = [
  'availability',
  'display_name',
  'domains',
  'location',
  'match_ats',
  'role',
  'seniority',
  'shortlisted',
  'skills',
  'summary',
  'talent_id',
].sort();
afterEach(() => {
  ecosystemStore.shortlistNotes.clear();
});

const listTalents = talentsRoute.GET;
const getTalent = (talentsModule as typeof talentsModule & {
  getTalent: (talentId: string) => Promise<Talent>;
}).getTalent;
const { shortlistTalent, unshortlistTalent } = talentsModule as typeof talentsModule & {
  shortlistTalent: (
    talentId: string,
    note?: string | null,
  ) => Promise<{ talent_id: string; shortlisted: true; note: string | null }>;
  unshortlistTalent: (
    talentId: string,
  ) => Promise<{ talent_id: string; shortlisted: false; note: null }>;
};
const talentProfileRouteModules = import.meta.glob<{
  GET: (
    request: NextRequest,
    context: { params: Promise<{ talentId: string }> },
  ) => Promise<Response>;
}>('../app/api/talents/[talentId]/route.ts');
const loadTalentProfileRoute =
  talentProfileRouteModules['../app/api/talents/[talentId]/route.ts'];
const tal055Profile: Talent = {
  talent_id: 'TAL_055',
  display_name: 'Bruno T.',
  role: 'ML / RAG Engineer',
  seniority: 'pleno',
  skills: ['Python', 'LangChain', 'OpenSearch', 'embeddings'],
  domains: ['RAG', 'busca semântica', 'evals'],
  summary: 'Experiência em RAG com OpenSearch, chunking e golden sets. Bom fit para talent search com grounding.',
  availability: '15 dias',
  location: 'Rio de Janeiro · remoto',
  shortlisted: false,
  match_ats: 90,
};

const talentIds = async (filters: Parameters<typeof searchTalents>[0]) => {
  const talents = await searchTalents(filters);
  return talents.map((talent) => talent.talent_id).sort();
};

it('returns the 14 talent fixtures field-for-field sorted by talent_id', async () => {
  const expected = [...talentParityFixtures].sort((left, right) =>
    left.talent_id.localeCompare(right.talent_id),
  );

  await expect(searchTalents({})).resolves.toEqual(expected);
});

describe('shortlistTalent', () => {
  afterEach(() => {
    const storedTalent = ecosystemStore.talents.find((talent) => talent.talent_id === 'TAL_055');
    storedTalent!.shortlisted = false;
    delete (storedTalent as typeof storedTalent & { note?: string | null }).note;
    delete (storedTalent as typeof storedTalent & { shortlist_note?: string | null }).shortlist_note;
  });

  it('shortlists a talent with an optional note and returns the exact public result', async () => {
    await expect(shortlistTalent('TAL_055')).resolves.toEqual({
      talent_id: 'TAL_055',
      shortlisted: true,
      note: null,
    });
    await expect(shortlistTalent('TAL_055', 'Preparar avaliação técnica')).resolves.toEqual({
      talent_id: 'TAL_055',
      shortlisted: true,
      note: 'Preparar avaliação técnica',
    });
    await expect(shortlistTalent('TAL_055', null)).resolves.toEqual({
      talent_id: 'TAL_055',
      shortlisted: true,
      note: null,
    });
    expect(ecosystemStore.shortlistNotes.has('TAL_055')).toBe(false);
    await expect(getTalent('TAL_055')).resolves.toMatchObject({ shortlisted: true });
  });

  it('accepts the maximum note length and removes the shortlist state and note', async () => {
    await expect(shortlistTalent('TAL_055', 'x'.repeat(500))).resolves.toEqual({
      talent_id: 'TAL_055',
      shortlisted: true,
      note: 'x'.repeat(500),
    });
    await expect(unshortlistTalent('TAL_055')).resolves.toEqual({
      talent_id: 'TAL_055',
      shortlisted: false,
      note: null,
    });
    await expect(getTalent('TAL_055')).resolves.toMatchObject({ shortlisted: false });
  });

  it('rejects an unknown talent with the service not-found error', async () => {
    await expect(shortlistTalent('TAL_999')).rejects.toThrow('talent TAL_999 not found');
    await expect(unshortlistTalent('TAL_999')).rejects.toThrow('talent TAL_999 not found');
  });
});

describe('getTalent', () => {
  afterEach(() => {
    const storedTalent = ecosystemStore.talents.find((talent) => talent.talent_id === 'TAL_055');
    Object.assign(storedTalent!, tal055Profile);
    delete (storedTalent as typeof storedTalent & { email?: string }).email;
    delete (storedTalent as typeof storedTalent & { cpf?: string }).cpf;
    delete (storedTalent as typeof storedTalent & { internal_notes?: string }).internal_notes;
  });

  it('returns the exact public legacy profile for TAL_055 with embedded PII masked', async () => {
    const storedTalent = ecosystemStore.talents.find((talent) => talent.talent_id === 'TAL_055');
    Object.assign(storedTalent!, {
      display_name: 'Bruno T. private@example.test',
      summary:
        'Experiência em RAG com OpenSearch, chunking e golden sets. Contato private@example.test, CPF 123.456.789-00, telefone +55 11 98888-7777.',
      email: 'private@example.test',
      cpf: '123.456.789-00',
      internal_notes: 'do not expose',
    });

    await expect(getTalent('TAL_055')).resolves.toEqual({
      ...tal055Profile,
      display_name: 'Bruno T. ***@***',
      summary:
        'Experiência em RAG com OpenSearch, chunking e golden sets. Contato ***@***, CPF ***.***.***-**, telefone ***-****.',
    });
  });

  it('rejects an unknown talent with the service not-found error', async () => {
    await expect(getTalent('TAL_999')).rejects.toThrow('talent TAL_999 not found');
  });

  it('rejects an invalid stored match_ats value', async () => {
    const storedTalent = ecosystemStore.talents.find((talent) => talent.talent_id === 'TAL_055');
    storedTalent!.match_ats = 101;

    await expect(getTalent('TAL_055')).rejects.toThrow();
    await expect(
      createLocalTalentTools().talent_get_profile.execute!(
        { talent_id: 'TAL_055' },
        { toolCallId: 'invalid-match-ats-test', messages: [] },
      ),
    ).rejects.toThrow();
  });
});

describe('createLocalTalentTools', () => {
  afterEach(() => {
    const storedTalent = ecosystemStore.talents.find((talent) => talent.talent_id === 'TAL_055');
    storedTalent!.shortlisted = false;
    delete (storedTalent as typeof storedTalent & { note?: string | null }).note;
    delete (storedTalent as typeof storedTalent & { shortlist_note?: string | null }).shortlist_note;
  });

  it('contains the local talent_search, talent_get_profile, and talent_shortlist AI SDK tools', () => {
    const tools = createLocalTalentTools();

    expect(tools).toHaveProperty('talent_search');
    expect(tools.talent_search.execute).toBeTypeOf('function');
    expect(tools).toHaveProperty('talent_get_profile');
    expect(tools.talent_get_profile.execute).toBeTypeOf('function');
    expect(tools).toHaveProperty('talent_shortlist');
    expect(tools.talent_shortlist.execute).toBeTypeOf('function');
  });

  it('validates talent_shortlist input and output exactly', async () => {
    const talentShortlistTool = createLocalTalentTools().talent_shortlist;
    const schema = asSchema(talentShortlistTool.inputSchema);

    expect(schema.validate).toBeDefined();
    await expect(schema.validate!({ talent_id: 'TAL_055' })).resolves.toMatchObject({
      success: true,
      value: { talent_id: 'TAL_055' },
    });
    await expect(
      schema.validate!({ talent_id: 'TAL_055', note: 'follow up', ignored: true }),
    ).resolves.toMatchObject({
      success: false,
    });
    await expect(schema.validate!({ talent_id: 'TAL_055', note: null })).resolves.toMatchObject({
      success: true,
      value: { talent_id: 'TAL_055', note: null },
    });
    await expect(
      schema.validate!({ talent_id: 'TAL_055', note: 'x'.repeat(500) }),
    ).resolves.toMatchObject({ success: true });
    await expect(
      schema.validate!({ talent_id: 'TAL_055', note: 'x'.repeat(501) }),
    ).resolves.toMatchObject({ success: false });
    await expect(schema.validate!({ talent_id: 55 })).resolves.toMatchObject({ success: false });

    await expect(
      talentShortlistTool.execute!(
        { talent_id: 'TAL_055', note: 'follow up' },
        { toolCallId: 'talent-shortlist-test', messages: [] },
      ),
    ).resolves.toEqual({
      talent_id: 'TAL_055',
      shortlisted: true,
      note: 'follow up',
    });
    await expect(
      talentShortlistTool.execute!(
        { talent_id: 'TAL_055', note: null },
        { toolCallId: 'talent-shortlist-null-test', messages: [] },
      ),
    ).resolves.toEqual({
      talent_id: 'TAL_055',
      shortlisted: true,
      note: null,
    });
    expect(ecosystemStore.shortlistNotes.has('TAL_055')).toBe(false);
    await expect(getTalent('TAL_055')).resolves.toMatchObject({ shortlisted: true });
  });

  it('masks talent_shortlist note PII without changing the service or stored note', async () => {
    const note =
      'Contato private@example.test, CPF 123.456.789-00, telefone +55 11 98888-7777.';

    await expect(shortlistTalent('TAL_055', note)).resolves.toEqual({
      talent_id: 'TAL_055',
      shortlisted: true,
      note,
    });

    const result = await createLocalTalentTools().talent_shortlist.execute!(
      { talent_id: 'TAL_055', note },
      { toolCallId: 'talent-shortlist-mask-test', messages: [] },
    );

    expect(result).toEqual({
      talent_id: 'TAL_055',
      shortlisted: true,
      note: 'Contato ***@***, CPF ***.***.***-**, telefone ***-****.',
    });
    expect(ecosystemStore.shortlistNotes.get('TAL_055')).toBe(note);
  });

  it('returns the public TAL_055 profile through talent_get_profile', async () => {
    const talentProfileTool = createLocalTalentTools().talent_get_profile;

    await expect(
      talentProfileTool.execute!(
        { talent_id: 'TAL_055' },
        { toolCallId: 'talent-profile-test', messages: [] },
      ),
    ).resolves.toEqual(tal055Profile);
  });

  it('validates profile inputs through the AI SDK tool schema', async () => {
    const talentProfileTool = createLocalTalentTools().talent_get_profile;
    const schema = asSchema(talentProfileTool.inputSchema);

    expect(schema.validate).toBeDefined();
    await expect(schema.validate!({ talent_id: 'TAL_055' })).resolves.toMatchObject({
      success: true,
      value: { talent_id: 'TAL_055' },
    });
    await expect(schema.validate!({})).resolves.toMatchObject({ success: false });
    await expect(schema.validate!({ talent_id: 55 })).resolves.toMatchObject({ success: false });
  });

  it('rejects an unknown talent through talent_get_profile with the not-found error', async () => {
    const talentProfileTool = createLocalTalentTools().talent_get_profile;

    await expect(
      talentProfileTool.execute!(
        { talent_id: 'TAL_999' },
        { toolCallId: 'unknown-talent-profile-test', messages: [] },
      ),
    ).rejects.toThrow('talent TAL_999 not found');
  });

  it('validates inputs through the AI SDK tool schema', async () => {
    const talentSearchTool = createLocalTalentTools().talent_search;
    const schema = asSchema(talentSearchTool.inputSchema);

    expect(schema.validate).toBeDefined();
    await expect(
      schema.validate!({
        query: ' Backend ',
        skills: [' AWS '],
        seniority: 'senior',
        domain: ' Platform ',
        location: ' São Paulo ',
      }),
    ).resolves.toMatchObject({
      success: true,
      value: {
        query: ' Backend ',
        skills: [' AWS '],
        seniority: 'senior',
        domain: ' Platform ',
        location: ' São Paulo ',
      },
    });
    await expect(schema.validate!({ skills: 'AWS' })).resolves.toMatchObject({ success: false });
    await expect(schema.validate!({ seniority: 'principal' })).resolves.toMatchObject({
      success: true,
      value: { seniority: 'principal' },
    });
    await expect(schema.validate!({ seniority: 15 })).resolves.toMatchObject({ success: false });
  });

  it('executes an unknown string seniority as an empty search result', async () => {
    const talentSearchTool = createLocalTalentTools().talent_search;

    await expect(
      talentSearchTool.execute!(
        { seniority: 'principal' },
        { toolCallId: 'unknown-seniority-test', messages: [] },
      ),
    ).resolves.toEqual([]);
  });

  it('executes query, skill, seniority, domain, and location filters with exactly four public output fields', async () => {
    const talentSearchTool = createLocalTalentTools().talent_search;
    expect(talentSearchTool.execute).toBeDefined();

    const result = await talentSearchTool.execute!(
      {
        query: 'Backend',
        skills: ['AWS'],
        seniority: 'senior',
        domain: 'cloud',
        location: 'São Paulo',
      },
      { toolCallId: 'talent-search-test', messages: [] },
    );

    expect(result).toEqual([
      {
        talent_id: 'TAL_042',
        display_name: 'Camila R.',
        score: 92,
        summary: 'Backend com foco em APIs de onboarding e pipelines de documentos. Experiência forte em Python e AWS serverless.',
      },
    ]);
    expect(Object.keys(result[0]!).sort()).toEqual([
      'display_name',
      'score',
      'summary',
      'talent_id',
    ]);
    expect(connectDocflowMcp).not.toHaveBeenCalled();
  });

  it('translates multiple skills into q and a single skill into the exact skill filter', async () => {
    const talentSearchTool = createLocalTalentTools().talent_search;

    const multiSkillResult = await talentSearchTool.execute!(
      { skills: ['AWS', 'FastAPI'] },
      { toolCallId: 'multi-skill-test', messages: [] },
    );
    expect(multiSkillResult).toEqual([
      {
        talent_id: 'TAL_042',
        display_name: 'Camila R.',
        score: 92,
        summary: 'Backend com foco em APIs de onboarding e pipelines de documentos. Experiência forte em Python e AWS serverless.',
      },
      {
        talent_id: 'TAL_071',
        display_name: 'Thiago M.',
        score: 94,
        summary: 'Staff backend focado em arquitetura de APIs críticas em Python e AWS. Liderou migrações para serviços orientados a eventos.',
      },
      {
        talent_id: 'TAL_104',
        display_name: 'Lucas G.',
        score: 85,
        summary: 'Pleno em Python com foco em microserviços FastAPI e deploy containerizado na AWS.',
      },
    ]);

    const singleSkillResult = await talentSearchTool.execute!(
      { skills: ['Terraform'] },
      { toolCallId: 'single-skill-test', messages: [] },
    );
    type PublicTalentProjection = {
      talent_id: string;
      display_name: string;
      score: number;
      summary: string;
    };

    expect(singleSkillResult.map((talent: PublicTalentProjection) => talent.talent_id)).toEqual(['TAL_007', 'TAL_112']);
    expect(
      await talentSearchTool.execute!(
        { skills: ['form'] },
        { toolCallId: 'partial-skill-test', messages: [] },
      ),
    ).toEqual([]);
  });
});

describe('local talent search', () => {
  beforeEach(() => {
    ecosystemStore.talents.forEach((talent) => {
      talent.shortlisted = talent.talent_id === 'TAL_042';
    });
  });

  afterEach(() => {
    ecosystemStore.talents.forEach((talent) => {
      talent.shortlisted = false;
      delete (talent as typeof talent & { email?: string; internal_notes?: string }).email;
      delete (talent as typeof talent & { email?: string; internal_notes?: string }).internal_notes;
    });
    vi.clearAllMocks();
  });

  it.each([
    ['q', { q: 'TypeScript' }, ['TAL_018', 'TAL_063', 'TAL_126']],
    ['seniority', { seniority: 'staff' as const }, ['TAL_071']],
    ['skill', { skill: 'Terraform' }, ['TAL_007', 'TAL_112']],
    ['location', { location: 'Campinas' }, ['TAL_084']],
    ['shortlisted', { shortlisted: true }, ['TAL_042']],
  ])('filters talents from ecosystemStore by %s', async (_name, filters, expected) => {
    await expect(talentIds(filters)).resolves.toEqual(expected);
  });

  it('returns all Python matches sorted by talent_id', async () => {
    await expect(talentIds({ q: 'Python' })).resolves.toEqual([
      'TAL_007',
      'TAL_031',
      'TAL_042',
      'TAL_055',
      'TAL_071',
      'TAL_084',
      'TAL_091',
      'TAL_104',
      'TAL_119',
      'TAL_133',
    ]);
  });

  it('returns all 14 source records sorted by talent_id', async () => {
    await expect(talentIds({})).resolves.toEqual([
      'TAL_007',
      'TAL_018',
      'TAL_031',
      'TAL_042',
      'TAL_055',
      'TAL_063',
      'TAL_071',
      'TAL_084',
      'TAL_091',
      'TAL_104',
      'TAL_112',
      'TAL_119',
      'TAL_126',
      'TAL_133',
    ]);
  });

  it('matches skills exactly rather than by partial text', async () => {
    await expect(talentIds({ skill: 'form' })).resolves.toEqual([]);
    await expect(talentIds({ skill: 'terraform' })).resolves.toEqual(['TAL_007', 'TAL_112']);
  });

  it.each(['workloads', 'Curitiba', 'Remoto'])('does not search q against summary, location, or availability: %s', async (q) => {
    await expect(searchTalents({ q })).resolves.toEqual([]);
  });

  it('masks PII injected into stored public talent fields', async () => {
    const storedTalent = ecosystemStore.talents.find((talent) => talent.talent_id === 'TAL_042');
    expect(storedTalent).toBeDefined();

    const originalDisplayName = storedTalent!.display_name;
    const originalSummary = storedTalent!.summary;
    Object.assign(storedTalent!, {
      display_name: 'Camila R. private@example.test 123.456.789-00 +55 11 98888-7777',
      summary:
        'Contato private@example.test, CPF 123.456.789-00, telefone +55 11 98888-7777.',
    });

    try {
      const result = await searchTalents({ q: 'TAL_042' });

      expect(result).toHaveLength(1);
      expect(result[0]?.display_name).toBe(
        'Camila R. ***@*** ***.***.***-** ***-****',
      );
      expect(result[0]?.summary).toBe(
        'Contato ***@***, CPF ***.***.***-**, telefone ***-****.',
      );
    } finally {
      Object.assign(storedTalent!, {
        display_name: originalDisplayName,
        summary: originalSummary,
      });
    }
  });

  it('masks PII in the talent_search tool output summary', async () => {
    const storedTalent = ecosystemStore.talents.find((talent) => talent.talent_id === 'TAL_042');
    expect(storedTalent).toBeDefined();

    const originalDisplayName = storedTalent!.display_name;
    const originalSummary = storedTalent!.summary;
    Object.assign(storedTalent!, {
      display_name: 'Camila R. private@example.test 123.456.789-00 +55 11 98888-7777',
      summary:
        'Contato private@example.test, CPF 123.456.789-00, telefone +55 11 98888-7777.',
    });

    try {
      const talentSearchTool = createLocalTalentTools().talent_search;
      const result = await talentSearchTool.execute!(
        { query: 'TAL_042' },
        { toolCallId: 'masked-summary-test', messages: [] },
      );

      expect(result).toHaveLength(1);
      expect(result[0]?.summary).toBe(
        'Contato ***@***, CPF ***.***.***-**, telefone ***-****.',
      );
    } finally {
      Object.assign(storedTalent!, {
        display_name: originalDisplayName,
        summary: originalSummary,
      });
    }
  });

  it('combines filters locally and returns only public talent fields', async () => {
    const storedTalent = ecosystemStore.talents.find((talent) => talent.talent_id === 'TAL_042');
    expect(storedTalent).toBeDefined();
    Object.assign(storedTalent!, {
      email: 'private@example.test',
      internal_notes: 'do not expose',
    });

    const result = await searchTalents({
      q: 'Backend',
      seniority: 'senior',
      skill: 'AWS',
      location: 'São Paulo',
      shortlisted: true,
    });

    expect(result).toHaveLength(1);
    expect(result[0]?.talent_id).toBe('TAL_042');
    expect(Object.keys(result[0]!).sort()).toEqual(publicTalentFields);
    expect(result[0]).not.toHaveProperty('email');
    expect(result[0]).not.toHaveProperty('internal_notes');
    expect(connectDocflowMcp).not.toHaveBeenCalled();
  });
});

describe('talents GET route', () => {
  beforeEach(() => {
    ecosystemStore.talents.forEach((talent) => {
      talent.shortlisted = talent.talent_id === 'TAL_042';
    });
  });

  afterEach(() => {
    ecosystemStore.talents.forEach((talent) => {
      talent.shortlisted = false;
      delete (talent as typeof talent & { email?: string }).email;
      delete (talent as typeof talent & { cpf?: string }).cpf;
      delete (talent as typeof talent & { internal_notes?: string }).internal_notes;
    });
    vi.clearAllMocks();
  });

  it('exports GET without a POST handler', () => {
    expect(talentsRoute.GET).toBe(listTalents);
    expect(talentsRoute).not.toHaveProperty('POST');
  });

  it.each(['y', 'Y', 't', 'T', 'yes', 'YeS', 'true', 'TrUe', '1', 'on', 'On'])(
    'accepts the legacy true shortlisted form %s',
    async (shortlisted) => {
      const response = await listTalents(
        new NextRequest(`http://localhost/api/talents?shortlisted=${shortlisted}`),
      );
      const talents = await response.json() as Array<{ talent_id: string }>;

      expect(response.status).toBe(200);
      expect(talents.map((talent) => talent.talent_id)).toEqual(['TAL_042']);
    },
  );

  it.each(['n', 'N', 'f', 'F', 'no', 'No', 'false', 'FaLsE', '0', 'off', 'OfF'])(
    'accepts the legacy false shortlisted form %s',
    async (shortlisted) => {
      const response = await listTalents(
        new NextRequest(`http://localhost/api/talents?shortlisted=${shortlisted}`),
      );
      const talents = await response.json() as Array<{ talent_id: string }>;

      expect(response.status).toBe(200);
      expect(talents).toHaveLength(13);
      expect(talents.map((talent) => talent.talent_id)).not.toContain('TAL_042');
    },
  );

  it('rejects invalid shortlisted values with 422', async () => {
    const response = await listTalents(
      new NextRequest('http://localhost/api/talents?shortlisted=sometimes'),
    );

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toEqual({
      detail: [
        {
          loc: ['query', 'shortlisted'],
          msg: 'Input should be a valid boolean',
          type: 'bool_parsing',
        },
      ],
    });
  });

  it('returns all 14 source records without private fields for q searches', async () => {
    const storedTalent = ecosystemStore.talents.find((talent) => talent.talent_id === 'TAL_042');
    Object.assign(storedTalent!, {
      email: 'private@example.test',
      cpf: '123.456.789-00',
      internal_notes: 'do not expose',
    });

    const allResponse = await listTalents(new NextRequest('http://localhost/api/talents'));
    const allTalents = await allResponse.json() as Array<Record<string, unknown>>;
    const queryResponse = await listTalents(new NextRequest('http://localhost/api/talents?q=Python'));
    const queryTalents = await queryResponse.json() as Array<Record<string, unknown>>;

    expect(allResponse.status).toBe(200);
    expect(allTalents).toHaveLength(14);
    expect(queryResponse.status).toBe(200);
    expect(queryTalents.length).toBeGreaterThan(0);
    expect(Object.keys(queryTalents[0]!).sort()).toEqual(publicTalentFields);
    queryTalents.forEach((talent) => {
      expect(talent).not.toHaveProperty('email');
      expect(talent).not.toHaveProperty('cpf');
      expect(talent).not.toHaveProperty('internal_notes');
    });
  });
});

describe('talent profile GET route', () => {
  it.skipIf(!loadTalentProfileRoute)(
    'returns the public profile and the legacy not-found response when the route is importable',
    async () => {
      const { GET } = await loadTalentProfileRoute!();
      const profileResponse = await GET(
        new NextRequest('http://localhost/api/talents/TAL_055'),
        { params: Promise.resolve({ talentId: 'TAL_055' }) },
      );
      const missingResponse = await GET(
        new NextRequest('http://localhost/api/talents/TAL_999'),
        { params: Promise.resolve({ talentId: 'TAL_999' }) },
      );

      expect(profileResponse.status).toBe(200);
      await expect(profileResponse.json()).resolves.toEqual(tal055Profile);
      expect(missingResponse.status).toBe(404);
      await expect(missingResponse.json()).resolves.toEqual({
        detail: 'talent TAL_999 not found',
      });
    },
  );
});

describe('talent shortlist route', () => {
  const context = (talentId: string) => ({ params: Promise.resolve({ talentId }) });

  afterEach(() => {
    const storedTalent = ecosystemStore.talents.find((talent) => talent.talent_id === 'TAL_055');
    storedTalent!.shortlisted = false;
    delete (storedTalent as typeof storedTalent & { note?: string | null }).note;
    delete (storedTalent as typeof storedTalent & { shortlist_note?: string | null }).shortlist_note;
  });

  it('accepts POST with an optional note and exposes the updated state through talent_get', async () => {
    const withoutNoteResponse = await talentShortlistRoute.POST(
      new NextRequest('http://localhost/api/talents/TAL_055/shortlist', {
        method: 'POST',
        body: '{}',
        headers: { 'content-type': 'application/json' },
      }),
      context('TAL_055'),
    );

    expect(withoutNoteResponse.status).toBe(200);
    await expect(withoutNoteResponse.json()).resolves.toEqual({
      talent_id: 'TAL_055',
      shortlisted: true,
      note: null,
    });

    const nullNoteResponse = await talentShortlistRoute.POST(
      new NextRequest('http://localhost/api/talents/TAL_055/shortlist', {
        method: 'POST',
        body: JSON.stringify({ note: null }),
        headers: { 'content-type': 'application/json' },
      }),
      context('TAL_055'),
    );
    const nullNoteResult = await nullNoteResponse.json();
    const nullNoteToolResult = await createLocalTalentTools().talent_shortlist.execute!(
      { talent_id: 'TAL_055', note: null },
      { toolCallId: 'shortlist-route-null-parity-test', messages: [] },
    );

    expect(nullNoteResponse.status).toBe(200);
    expect(nullNoteResult).toEqual({
      talent_id: 'TAL_055',
      shortlisted: true,
      note: null,
    });
    expect(nullNoteToolResult).toEqual(nullNoteResult);

    const note = 'x'.repeat(500);
    const withNoteResponse = await talentShortlistRoute.POST(
      new NextRequest('http://localhost/api/talents/TAL_055/shortlist', {
        method: 'POST',
        body: JSON.stringify({ note }),
        headers: { 'content-type': 'application/json' },
      }),
      context('TAL_055'),
    );

    expect(withNoteResponse.status).toBe(200);
    await expect(withNoteResponse.json()).resolves.toEqual({
      talent_id: 'TAL_055',
      shortlisted: true,
      note,
    });
    await expect(
      createLocalTalentTools().talent_get_profile.execute!(
        { talent_id: 'TAL_055' },
        { toolCallId: 'shortlisted-profile-test', messages: [] },
      ),
    ).resolves.toMatchObject({ shortlisted: true });
  });

  it('is idempotent for duplicate POSTs and ignores extra body fields', async () => {
    const request = () =>
      new NextRequest('http://localhost/api/talents/TAL_055/shortlist', {
        method: 'POST',
        body: JSON.stringify({ note: 'kept', ignored: true, shortlisted: false }),
        headers: { 'content-type': 'application/json' },
      });

    const firstResponse = await talentShortlistRoute.POST(request(), context('TAL_055'));
    const duplicateResponse = await talentShortlistRoute.POST(request(), context('TAL_055'));

    expect(firstResponse.status).toBe(200);
    await expect(firstResponse.json()).resolves.toEqual({
      talent_id: 'TAL_055',
      shortlisted: true,
      note: 'kept',
    });
    expect(duplicateResponse.status).toBe(200);
    await expect(duplicateResponse.json()).resolves.toEqual({
      talent_id: 'TAL_055',
      shortlisted: true,
      note: 'kept',
    });
  });

  it('returns the stable 422 detail for malformed JSON', async () => {
    const response = await talentShortlistRoute.POST(
      new NextRequest('http://localhost/api/talents/TAL_055/shortlist', {
        method: 'POST',
        body: '{',
        headers: { 'content-type': 'application/json' },
      }),
      context('TAL_055'),
    );

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toEqual({
      detail: [
        {
          type: 'json_invalid',
          loc: ['body', 0],
          msg: 'JSON decode error',
          input: {},
          ctx: { error: 'invalid JSON' },
        },
      ],
    });
  });

  it('returns 422 with a complete string error for a non-string note', async () => {
    const response = await talentShortlistRoute.POST(
      new NextRequest('http://localhost/api/talents/TAL_055/shortlist', {
        method: 'POST',
        body: JSON.stringify({ note: 42 }),
        headers: { 'content-type': 'application/json' },
      }),
      context('TAL_055'),
    );

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toEqual({
      detail: [
        {
          type: 'string_type',
          loc: ['body', 'note'],
          msg: 'Input should be a valid string',
        },
      ],
    });
  });

  it('returns 422 with a complete length error when the note exceeds 500 characters', async () => {
    const note = 'x'.repeat(501);
    const response = await talentShortlistRoute.POST(
      new NextRequest('http://localhost/api/talents/TAL_055/shortlist', {
        method: 'POST',
        body: JSON.stringify({ note }),
        headers: { 'content-type': 'application/json' },
      }),
      context('TAL_055'),
    );

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toEqual({
      detail: [
        {
          type: 'string_too_long',
          loc: ['body', 'note'],
          msg: 'String should have at most 500 characters',
          ctx: { max_length: 500 },
        },
      ],
    });
  });

  it('returns the legacy 404 detail for an unknown talent on POST and DELETE', async () => {
    const postResponse = await talentShortlistRoute.POST(
      new NextRequest('http://localhost/api/talents/TAL_999/shortlist', {
        method: 'POST',
        body: '{}',
        headers: { 'content-type': 'application/json' },
      }),
      context('TAL_999'),
    );
    const deleteResponse = await talentShortlistRoute.DELETE(
      new NextRequest('http://localhost/api/talents/TAL_999/shortlist', { method: 'DELETE' }),
      context('TAL_999'),
    );

    expect(postResponse.status).toBe(404);
    await expect(postResponse.json()).resolves.toEqual({ detail: 'talent TAL_999 not found' });
    expect(deleteResponse.status).toBe(404);
    await expect(deleteResponse.json()).resolves.toEqual({ detail: 'talent TAL_999 not found' });
  });

  it('DELETE clears shortlisted and returns a null note', async () => {
    await talentShortlistRoute.POST(
      new NextRequest('http://localhost/api/talents/TAL_055/shortlist', {
        method: 'POST',
        body: JSON.stringify({ note: 'follow up' }),
        headers: { 'content-type': 'application/json' },
      }),
      context('TAL_055'),
    );

    const response = await talentShortlistRoute.DELETE(
      new NextRequest('http://localhost/api/talents/TAL_055/shortlist', { method: 'DELETE' }),
      context('TAL_055'),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      talent_id: 'TAL_055',
      shortlisted: false,
      note: null,
    });
    expect(ecosystemStore.shortlistNotes.has('TAL_055')).toBe(false);
    await expect(getTalent('TAL_055')).resolves.toMatchObject({ shortlisted: false });
  });
});

describe('agent runtime', () => {
  const originalLlmStub = process.env.DOCFLOW_LLM_STUB;
  const originalExternalMcpUrl = process.env.DOCFLOW_EXTERNAL_MCP_URL;

  afterEach(() => {
    if (originalLlmStub === undefined) {
      delete process.env.DOCFLOW_LLM_STUB;
    } else {
      process.env.DOCFLOW_LLM_STUB = originalLlmStub;
    }
    if (originalExternalMcpUrl === undefined) {
      delete process.env.DOCFLOW_EXTERNAL_MCP_URL;
    } else {
      process.env.DOCFLOW_EXTERNAL_MCP_URL = originalExternalMcpUrl;
    }
    vi.clearAllMocks();
  });

  it('returns all local AGENT_TOOL_NAMES without calling connectDocflowMcp when no external MCP URL is configured', async () => {
    delete process.env.DOCFLOW_LLM_STUB;
    delete process.env.DOCFLOW_EXTERNAL_MCP_URL;

    const runtime = await resolveAgentRuntime();

    expect(connectDocflowMcp).not.toHaveBeenCalled();
    expect(Object.keys(runtime.tools).sort()).toEqual([...AGENT_TOOL_NAMES].sort());
    await expect(runtime.close()).resolves.toBeUndefined();
  });
});
