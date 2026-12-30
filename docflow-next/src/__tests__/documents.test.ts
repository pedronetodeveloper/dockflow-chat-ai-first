import { asSchema, type ToolSet } from 'ai';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as executeConfirmationPost } from '@/app/api/chat/[sessionId]/confirmation/[confirmationId]/route';
import { GET as getDocumentFile } from '@/app/api/chat/documents/[documentId]/file/route';
import * as agentRuntime from '@/lib/agent/runtime';
import { POST as postDocument } from '@/app/api/documents/route';
import {
  DELETE as deleteCanonicalDocument,
  GET as getCanonicalDocument,
} from '@/app/api/documents/[documentId]/route';
import { GET as getCanonicalDocumentFile } from '@/app/api/documents/[documentId]/file/route';
import { wrapToolsWithGuards } from '@/lib/agent/guardrails';
import { createLocalDocumentTools } from '@/lib/agent/tools/documentTools';
import { createLocalTalentTools } from '@/lib/agent/tools/talentTools';
import { resolveAgentRuntime } from '@/lib/agent/runtime';
import { AGENT_TOOL_NAMES } from '@/lib/config';
import { ecosystemStore } from '@/lib/ecosystemStore';
import { connectDocflowMcp, filterExternalAgentTools } from '@/lib/mcp/client';
import { clearSessionDocumentId, setSessionDocumentId } from '@/lib/session/redis';
import * as documentsModule from '@/lib/documents';
import {
  clearDocumentStore,
  deleteDocument,
  DocumentError,
  getDocumentBytes,
  getDocumentChunks,
  ingestDocument,
  searchDocument,
} from '@/lib/documents';

vi.mock('@/lib/mcp/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/mcp/client')>();
  return {
    ...actual,
    connectDocflowMcp: vi.fn(),
  };
});

function createTextPdf(text: string): Buffer {
  const escapedText = text.replace(/([\\()])/g, '\\$1');
  const stream = `BT /F1 12 Tf 72 720 Td (${escapedText}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`,
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });

  const xrefOffset = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  offsets.forEach((offset) => {
    pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  });
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n`;
  pdf += `startxref\n${xrefOffset}\n%%EOF`;

  return Buffer.from(pdf, 'latin1');
}

const syntheticPdf = createTextPdf(
  'Curriculo Python FastAPI AWS. Contato MR.ROBOT@example.com e CPF 123.456.789-00. Experiencia em APIs, cloud, onboarding e pipelines de documentos.',
);

const ingest = () => ingestDocument(syntheticPdf, {
  contentType: 'application/pdf',
  filename: 'curriculo.pdf',
  jobId: 'JOB_101',
  sessionId: 'session-documents',
});

const proposedTalent = {
  talent_id: null,
  display_name: 'MR.ROBOT Silva',
  role: 'Backend Engineer',
  seniority: 'senior',
  skills: ['Python', 'FastAPI', 'AWS'],
  domains: ['onboarding'],
  summary: 'Backend Python FastAPI senior onboarding.',
  availability: 'imediata',
  location: 'remoto',
  shortlisted: false,
  match_ats: 50,
} as const;

type RegisterTalentResult = {
  talent_id: string | null;
  job_id: string | null;
  status: 'proposed' | 'registered';
  proposed: Record<string, unknown>;
  contact_preview: Record<string, string | null>;
  highlights: string[];
  document_id: string;
  pdf_saved: boolean;
  storage: string;
  s3_key?: string;
};

const futureDocuments = documentsModule as typeof documentsModule & {
  registerTalentFromDocument: (input: {
    document_id: string;
    job_id?: string | null;
    confirm: boolean;
    proposed?: Record<string, unknown>;
  }) => Promise<RegisterTalentResult>;
};
const fromDocumentRouteModules = import.meta.glob<{
  POST: (request: NextRequest) => Promise<Response>;
}>('../app/api/talents/from-document/route.ts');
const loadFromDocumentRoute =
  fromDocumentRouteModules['../app/api/talents/from-document/route.ts'];
const fixtureTalentIds = new Set(ecosystemStore.talents.map((talent) => talent.talent_id));

describe('local document store', () => {
  beforeEach(() => {
    clearDocumentStore();
  });

  afterEach(() => {
    clearDocumentStore();
    vi.restoreAllMocks();
  });

  it('ingests a PDF and exposes only the public metadata fields', async () => {
    const document = await ingest();

    expect(Object.keys(document).sort()).toEqual([
      'chunks',
      'document_id',
      'idempotent',
      'job_id',
      'pages',
      'sha256',
      'status',
      'talent_id',
    ]);
    expect(document).toMatchObject({
      document_id: expect.stringMatching(/^DOC_/),
      status: 'indexed',
      pages: 1,
      chunks: expect.any(Number),
      sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      talent_id: null,
      job_id: 'JOB_101',
      idempotent: false,
    });
    expect(document.chunks).toBeGreaterThan(0);
  });

  it('returns the same document without re-indexing identical bytes', async () => {
    const first = await ingest();
    const second = await ingest();

    expect(second).toEqual({ ...first, idempotent: true });
  });

  it('stores masked chunks and returns exact searchable chunk fields', async () => {
    const document = await ingest();
    const chunks = await getDocumentChunks(document.document_id);

    expect(chunks.length).toBeGreaterThan(0);
    expect(Object.keys(chunks[0]!).sort()).toEqual([
      'chunk_id',
      'chunk_index',
      'document_id',
      'job_id',
      'page',
      'talent_id',
      'text',
    ]);
    const indexedText = chunks.map((chunk) => chunk.text).join(' ');
    expect(indexedText).toContain('Python FastAPI AWS');
    expect(indexedText).not.toContain('MR.ROBOT@example.com');
    expect(indexedText).not.toContain('123.456.789-00');
    expect(indexedText).toContain('***@***');
    expect(indexedText).toContain('***.***.***-**');

    const result = await searchDocument(document.document_id, 'Python FastAPI', 5);
    expect(result).toMatchObject({
      document_id: document.document_id,
      query: 'Python FastAPI',
      chunks: expect.any(Array),
    });
    expect(result.chunks.length).toBeGreaterThan(0);
    expect(Object.keys(result.chunks[0]!).sort()).toEqual([
      'chunk_id',
      'chunk_index',
      'page',
      'score',
      'text',
    ]);
    expect(result.chunks[0]!.text).not.toContain('example.com');
  });

  it('returns the original PDF bytes', async () => {
    const document = await ingest();

    const bytes = await getDocumentBytes(document.document_id);

    expect(bytes).toEqual(syntheticPdf);
    expect(bytes.subarray(0, 4).toString('ascii')).toBe('%PDF');
  });

  it('throws a 404 DocumentError for an unknown document', async () => {
    await expect(getDocumentBytes('DOC_missing')).rejects.toMatchObject({
      name: 'DocumentError',
      statusCode: 404,
      code: 'not_found',
    });

    try {
      await getDocumentBytes('DOC_missing');
    } catch (error) {
      expect(error).toBeInstanceOf(DocumentError);
    }
  });

  it('throws a 410 DocumentError after deletion', async () => {
    const document = await ingest();
    await deleteDocument(document.document_id);

    await expect(getDocumentBytes(document.document_id)).rejects.toMatchObject({
      name: 'DocumentError',
      statusCode: 410,
      code: 'gone',
    });
  });

  it('rejects re-ingest of a deleted PDF with 410 gone', async () => {
    const document = await ingest();
    await deleteDocument(document.document_id);

    await expect(ingest()).rejects.toMatchObject({
      name: 'DocumentError',
      statusCode: 410,
      code: 'gone',
    });
  });

  it('clearDocumentStore resets ids, bytes, chunks, and deleted state', async () => {
    const document = await ingest();
    await deleteDocument(document.document_id);

    clearDocumentStore();

    await expect(getDocumentBytes(document.document_id)).rejects.toMatchObject({
      statusCode: 404,
      code: 'not_found',
    });
    await expect(ingest()).resolves.toMatchObject({
      document_id: document.document_id,
      idempotent: false,
    });
  });
});

describe('registerTalentFromDocument', () => {
  beforeEach(() => {
    clearDocumentStore();
  });

  afterEach(() => {
    clearDocumentStore();
    for (let index = ecosystemStore.talents.length - 1; index >= 0; index -= 1) {
      if (!fixtureTalentIds.has(ecosystemStore.talents[index]!.talent_id)) {
        ecosystemStore.talents.splice(index, 1);
      }
    }
  });

  it('proposes exact talent fields without mutating the talent pool', async () => {
    const document = await ingest();
    const talentIdsBefore = ecosystemStore.talents.map((talent) => talent.talent_id);

    const result = await futureDocuments.registerTalentFromDocument({
      document_id: document.document_id,
      job_id: 'JOB_101',
      confirm: false,
      proposed: { ...proposedTalent, skills: [...proposedTalent.skills], domains: [...proposedTalent.domains] },
    });

    expect(result).toMatchObject({
      talent_id: null,
      job_id: 'JOB_101',
      status: 'proposed',
      document_id: document.document_id,
      pdf_saved: true,
    });
    expect(result.proposed).toEqual(proposedTalent);
    expect(Object.keys(result.proposed).sort()).toEqual(Object.keys(proposedTalent).sort());
    expect(ecosystemStore.talents.map((talent) => talent.talent_id)).toEqual(talentIdsBefore);
  });

  it('requires a job for confirmation with the 422 job_required contract', async () => {
    const document = await ingest();

    await expect(futureDocuments.registerTalentFromDocument({
      document_id: document.document_id,
      confirm: true,
      proposed: { ...proposedTalent },
    })).rejects.toMatchObject({
      statusCode: 422,
      code: 'job_required',
    });
    expect(ecosystemStore.talents.map((talent) => talent.talent_id)).toEqual(
      [...fixtureTalentIds],
    );
  });

  it('registers once and returns the same talent id for repeated confirmations', async () => {
    clearDocumentStore();
    const document = await ingest();
    const first = await futureDocuments.registerTalentFromDocument({
      document_id: document.document_id,
      job_id: 'JOB_101',
      confirm: true,
      proposed: { ...proposedTalent },
    });
    const second = await futureDocuments.registerTalentFromDocument({
      document_id: document.document_id,
      job_id: 'JOB_101',
      confirm: true,
      proposed: { ...proposedTalent },
    });

    expect(first).toMatchObject({
      talent_id: expect.stringMatching(/^TAL_/),
      job_id: 'JOB_101',
      status: 'registered',
      document_id: document.document_id,
      proposed: proposedTalent,
    });
    expect(second.talent_id).toBe(first.talent_id);
    expect(ecosystemStore.talents.filter((talent) => talent.talent_id === first.talent_id)).toHaveLength(1);
    expect(ecosystemStore.talents).toHaveLength(fixtureTalentIds.size + 1);
  });
});

describe('talents from-document route', () => {
  beforeEach(() => {
    clearDocumentStore();
  });

  afterEach(() => {
    clearDocumentStore();
  });

  it.skipIf(!loadFromDocumentRoute)(
    'returns the same proposal as the local service when the route exists',
    async () => {
      const document = await ingest();
      const { POST } = await loadFromDocumentRoute!();
      const response = await POST(new NextRequest('http://localhost/api/talents/from-document', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          document_id: document.document_id,
          job_id: 'JOB_101',
          confirm: false,
          proposed: proposedTalent,
        }),
      }));
      const routeResult = await response.json();
      const serviceResult = await futureDocuments.registerTalentFromDocument({
        document_id: document.document_id,
        job_id: 'JOB_101',
        confirm: false,
        proposed: { ...proposedTalent },
      });

      expect(response.status).toBe(200);
      expect(routeResult).toEqual(serviceResult);
    },
  );
});

describe('local talent_register_from_document tool', () => {
  beforeEach(() => {
    clearDocumentStore();
  });

  afterEach(() => {
    clearDocumentStore();
    for (let index = ecosystemStore.talents.length - 1; index >= 0; index -= 1) {
      if (!fixtureTalentIds.has(ecosystemStore.talents[index]!.talent_id)) {
        ecosystemStore.talents.splice(index, 1);
      }
    }
  });

  it('masks PII in the proposed tool output', async () => {
    const document = await ingest();
    const registrationTool = createLocalTalentTools().talent_register_from_document!;
    const result = await registrationTool.execute!(
      {
        document_id: document.document_id,
        job_id: 'JOB_101',
        confirm: false,
        proposed: {
          ...proposedTalent,
          display_name: 'MR.ROBOT private@example.test',
          summary: 'Contato private@example.test, CPF 123.456.789-00, telefone +55 11 98888-7777.',
        },
      },
      { toolCallId: 'talent-register-mask-test', messages: [] },
    ) as RegisterTalentResult;
    const serialized = JSON.stringify(result);

    expect(result.status).toBe('proposed');
    expect(serialized).not.toContain('private@example.test');
    expect(serialized).not.toContain('123.456.789-00');
    expect(serialized).not.toContain('+55 11 98888-7777');
    expect(serialized).toContain('***@***');
    expect(serialized).toContain('***.***.***-**');
    expect(serialized).toContain('***-****');
  });

  it('stores an exact scoped intent and exposes only a PII-safe challenge', async () => {
    const document = await ingest();
    const sessionId = 'sess-document-registration';
    await setSessionDocumentId(sessionId, document.document_id);
    const localTools = createLocalTalentTools({ sessionId });
    const execute = wrapToolsWithGuards(localTools, {
      sessionId,
      seenTalentIds: new Set(),
    }).talent_register_from_document!.execute!;
    const args = {
      document_id: document.document_id,
      job_id: 'JOB_101',
      confirm: true,
      proposed: {
        ...proposedTalent,
        display_name: 'MR.ROBOT private@example.test',
        summary: 'CPF 123.456.789-00',
      },
    };

    const proposed = await wrapToolsWithGuards(localTools, {
      sessionId,
      seenTalentIds: new Set(),
    }).talent_register_from_document!.execute!(
      { ...args, confirm: false },
      { toolCallId: 'talent-proposal', messages: [] },
    ) as RegisterTalentResult;
    expect(proposed.status).toBe('proposed');
    expect(ecosystemStore.talents).toHaveLength(fixtureTalentIds.size);

    const pending = await execute(args, {
      toolCallId: 'talent-register-exact',
      messages: [],
    }) as {
      confirmation_required: boolean;
      confirmation_id: string;
      tool_call_id: string;
      tool: string;
    };
    expect(pending).toMatchObject({
      confirmation_required: true,
      confirmation_id: expect.any(String),
      tool_call_id: 'talent-register-exact',
      tool: 'talent_register_from_document',
    });
    const serializedChallenge = JSON.stringify(pending);
    expect(serializedChallenge).not.toContain('proposed');
    expect(serializedChallenge).not.toContain('private@example.test');
    expect(serializedChallenge).not.toContain('123.456.789-00');
    expect(ecosystemStore.talents).toHaveLength(fixtureTalentIds.size);

    vi.spyOn(agentRuntime, 'resolveAgentRuntime').mockResolvedValue({
      model: {} as never,
      tools: localTools,
      close: vi.fn(async () => undefined),
    });
    const context = {
      params: Promise.resolve({
        sessionId,
        confirmationId: pending.confirmation_id,
      }),
    };
    const confirmed = await executeConfirmationPost(
      new Request(`http://localhost/api/chat/${sessionId}/confirmation/${pending.confirmation_id}`, {
        method: 'POST',
      }),
      context,
    );
    expect(confirmed.status).toBe(200);
    const result = (await confirmed.json()) as { result: RegisterTalentResult };
    expect(result.result).toMatchObject({
      talent_id: expect.stringMatching(/^TAL_/),
      status: 'registered',
      job_id: 'JOB_101',
      proposed: expect.objectContaining({ role: proposedTalent.role }),
    });
    expect(ecosystemStore.talents).toHaveLength(fixtureTalentIds.size + 1);

    const replay = await executeConfirmationPost(
      new Request(`http://localhost/api/chat/${sessionId}/confirmation/${pending.confirmation_id}`, {
        method: 'POST',
      }),
      context,
    );
    expect(replay.status).toBe(410);
    expect(ecosystemStore.talents).toHaveLength(fixtureTalentIds.size + 1);
  });

  it('rejects an altered stored intent hash after consuming it', async () => {
    const document = await ingest();
    const sessionId = 'sess-document-payload-hash';
    const localTools = createLocalTalentTools({ sessionId });
    await setSessionDocumentId(sessionId, document.document_id);
    const pending = await wrapToolsWithGuards(localTools, {
      sessionId,
      seenTalentIds: new Set(),
    }).talent_register_from_document!.execute!(
      {
        document_id: document.document_id,
        job_id: 'JOB_101',
        confirm: true,
        proposed: { ...proposedTalent },
      },
      { toolCallId: 'talent-register-hash', messages: [] },
    ) as { confirmation_id: string };

    vi.spyOn(agentRuntime, 'resolveAgentRuntime').mockResolvedValue({
      model: {} as never,
      tools: localTools,
      close: vi.fn(async () => undefined),
    });
    const response = await executeConfirmationPost(
      new Request(`http://localhost/api/chat/${sessionId}/confirmation/${pending.confirmation_id}`, {
        method: 'POST',
        body: JSON.stringify({ document_id: 'DOC_attacker' }),
      }),
      { params: Promise.resolve({ sessionId, confirmationId: pending.confirmation_id }) },
    );

    expect(response.status).toBe(400);
    expect(ecosystemStore.talents).toHaveLength(fixtureTalentIds.size);
  });

  it('rejects a document_id that does not match getSessionDocumentId when sessionId is set', async () => {
    const document = await ingest();
    const sessionId = 'sess-talent-doc-ownership';
    await setSessionDocumentId(sessionId, document.document_id);

    try {
      const registrationTool = createLocalTalentTools({ sessionId }).talent_register_from_document!;
      await expect(
        registrationTool.execute!(
          {
            document_id: 'DOC_foreign_session',
            job_id: 'JOB_101',
            confirm: false,
            proposed: { ...proposedTalent },
          },
          { toolCallId: 'talent-register-session-mismatch', messages: [] },
        ),
      ).rejects.toMatchObject({
        name: 'DocumentError',
        statusCode: 403,
        code: 'forbidden',
      });
    } finally {
      await clearSessionDocumentId(sessionId);
    }
  });
});

describe('local document_search tool', () => {
  beforeEach(() => {
    clearDocumentStore();
  });

  afterEach(() => {
    clearDocumentStore();
  });

  it('exposes the established input contract and searches masked local chunks', async () => {
    const document = await ingest();
    const documentSearch = createLocalDocumentTools().document_search!;
    const schema = asSchema(documentSearch.inputSchema);

    await expect(schema.validate!({
      document_id: document.document_id,
      query: 'FastAPI',
      limit: 3,
    })).resolves.toMatchObject({
      success: true,
      value: {
        document_id: document.document_id,
        query: 'FastAPI',
        limit: 3,
      },
    });
    await expect(schema.validate!({
      document_id: document.document_id,
      query: 'FastAPI',
      limit: 0,
    })).resolves.toMatchObject({ success: false });
    await expect(schema.validate!({
      document_id: document.document_id,
      query: '',
    })).resolves.toMatchObject({ success: false });

    const result = await documentSearch.execute!(
      {
        document_id: document.document_id,
        query: 'FastAPI',
        limit: 3,
      },
      { toolCallId: 'document-search-test', messages: [] },
    );

    expect(result).toMatchObject({
      document_id: document.document_id,
      query: 'FastAPI',
      chunks: expect.arrayContaining([
        expect.objectContaining({
          text: expect.stringContaining('FastAPI'),
        }),
      ]),
    });
  });
});

describe('agent runtime document_search override', () => {
  const originalLlmStub = process.env.DOCFLOW_LLM_STUB;
  const originalExternalMcpUrl = process.env.DOCFLOW_EXTERNAL_MCP_URL;

  beforeEach(() => {
    process.env.DOCFLOW_LLM_STUB = '0';
    delete process.env.DOCFLOW_EXTERNAL_MCP_URL;
  });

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

  it('returns all local AGENT_TOOL_NAMES without calling connectDocflowMcp when DOCFLOW_EXTERNAL_MCP_URL is unset', async () => {
    const runtime = await resolveAgentRuntime();

    expect(connectDocflowMcp).not.toHaveBeenCalled();
    expect(Object.keys(runtime.tools).sort()).toEqual([...AGENT_TOOL_NAMES].sort());
    await expect(runtime.close()).resolves.toBeUndefined();
  });

  it('connects to DOCFLOW_EXTERNAL_MCP_URL, preserves external tools, forwards close, and prevents overriding local AGENT_TOOL_NAMES', async () => {
    const externalUrl = 'https://mcp.example.test/mcp';
    process.env.DOCFLOW_EXTERNAL_MCP_URL = externalUrl;
    const externalTool = { execute: vi.fn() } as never;
    const remoteTools: ToolSet = {
      ...Object.fromEntries(
        AGENT_TOOL_NAMES.map((name) => [name, { execute: vi.fn() } as never]),
      ),
      external_custom_tool: externalTool,
    };
    const close = vi.fn().mockResolvedValue(undefined);
    vi.mocked(connectDocflowMcp).mockResolvedValueOnce({
      client: {} as Awaited<ReturnType<typeof connectDocflowMcp>>['client'],
      tools: remoteTools,
      close,
    });

    const runtime = await resolveAgentRuntime();

    expect(connectDocflowMcp).toHaveBeenCalledOnce();
    expect(connectDocflowMcp).toHaveBeenCalledWith(externalUrl);
    expect(runtime.tools.external_custom_tool).toBe(externalTool);
    for (const name of AGENT_TOOL_NAMES) {
      expect(runtime.tools[name]).toBeDefined();
      expect(runtime.tools[name]).not.toBe(remoteTools[name]);
    }
    expect(Object.keys(runtime.tools).sort()).toEqual(
      [...AGENT_TOOL_NAMES, 'external_custom_tool'].sort(),
    );
    await expect(runtime.close()).resolves.toBeUndefined();
    expect(close).toHaveBeenCalledOnce();
  });

  it('filterExternalAgentTools preserves non-DocFlow external tools and excludes AGENT_TOOL_NAMES', () => {
    const externalTool = { execute: vi.fn() } as never;
    const allTools: ToolSet = {
      ...Object.fromEntries(
        AGENT_TOOL_NAMES.map((name) => [name, { execute: vi.fn() } as never]),
      ),
      external_crm_lookup: externalTool,
    };

    const filtered = filterExternalAgentTools(allTools);

    expect(Object.keys(filtered)).toEqual(['external_crm_lookup']);
    expect(filtered.external_crm_lookup).toBe(externalTool);
  });
});

describe('canonical documents routes', () => {
  beforeEach(() => {
    clearDocumentStore();
  });

  afterEach(() => {
    clearDocumentStore();
    vi.restoreAllMocks();
  });

  it('supports POST, GET metadata, GET file, and DELETE lifecycle', async () => {
    const pdfBytes = new Uint8Array(syntheticPdf.byteLength);
    pdfBytes.set(syntheticPdf);
    const formData = new FormData();
    formData.append(
      'file',
      new File([pdfBytes], 'curriculo.pdf', { type: 'application/pdf' }),
    );
    formData.append('job_id', 'JOB_101');
    formData.append('session_id', 'sess-canonical-docs');

    const postResponse = await postDocument(
      new Request('http://localhost/api/documents', {
        method: 'POST',
        body: formData,
      }),
    );
    expect(postResponse.status).toBe(200);
    const created = (await postResponse.json()) as {
      document_id: string;
      status: string;
      job_id: string | null;
      talent_id: string | null;
    };
    expect(created).toMatchObject({
      document_id: expect.stringMatching(/^DOC_/),
      status: 'indexed',
      job_id: 'JOB_101',
      talent_id: null,
    });

    const getResponse = await getCanonicalDocument(
      new Request(`http://localhost/api/documents/${created.document_id}`),
      { params: Promise.resolve({ documentId: created.document_id }) },
    );
    expect(getResponse.status).toBe(200);
    await expect(getResponse.json()).resolves.toMatchObject({
      document_id: created.document_id,
      status: 'indexed',
      job_id: 'JOB_101',
    });

    const fileResponse = await getCanonicalDocumentFile(
      new Request(`http://localhost/api/documents/${created.document_id}/file`),
      { params: Promise.resolve({ documentId: created.document_id }) },
    );
    expect(fileResponse.status).toBe(200);
    expect(fileResponse.headers.get('content-type')).toBe('application/pdf');
    expect(Buffer.from(await fileResponse.arrayBuffer())).toEqual(syntheticPdf);

    const deleteResponse = await deleteCanonicalDocument(
      new Request(`http://localhost/api/documents/${created.document_id}`, {
        method: 'DELETE',
      }),
      { params: Promise.resolve({ documentId: created.document_id }) },
    );
    expect(deleteResponse.status).toBe(200);
    await expect(deleteResponse.json()).resolves.toEqual({
      document_id: created.document_id,
      status: 'deleted',
    });

    const afterDeleteResponse = await getCanonicalDocument(
      new Request(`http://localhost/api/documents/${created.document_id}`),
      { params: Promise.resolve({ documentId: created.document_id }) },
    );
    expect(afterDeleteResponse.status).toBe(410);
  });
});

describe('document file GET route', () => {
  beforeEach(() => {
    clearDocumentStore();
  });

  afterEach(() => {
    clearDocumentStore();
    vi.restoreAllMocks();
  });

  it('serves locally stored PDF bytes without an upstream fetch', async () => {
    const document = await ingest();
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(
      new Error('document file route must not fetch upstream'),
    );

    const response = await getDocumentFile(
      new Request(`http://localhost/api/chat/documents/${document.document_id}/file`),
      { params: Promise.resolve({ documentId: document.document_id }) },
    );

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(Buffer.from(await response.arrayBuffer())).toEqual(syntheticPdf);
  });
});
