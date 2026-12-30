import { createHash } from 'node:crypto';
import { MongoServerError, ObjectId } from 'mongodb';
import { extractText } from 'unpdf';
import { assertRole, resolveImplicitContext, type RequestContext } from '@/lib/auth/context';
import { getGridFSBucket, getMongoDb, isMemoryStubMode } from '@/lib/db/mongo';
import { withTransaction } from '@/lib/db/transactions';
import { getJob } from '@/lib/jobs';
import { maskText } from '@/lib/moderation';
import { extractPdfText, splitChunks } from '@/lib/moderation/pdfText';
import { createOpenSearchRagAdapter, GoogleEmbeddingProvider } from '@/lib/agent/rag';
import { recordAuditEvent } from '@/lib/security/audit';
import { TalentCreateSchema, type TalentCreateInput, upsertTalentIfAbsent } from '@/lib/talents';

const MAX_PDF_BYTES = 10 * 1024 * 1024;
const MAX_PAGES = 20;
const MIN_TOTAL_CHARS = 80;
const MIN_PAGE_CHARS = 40;
const DEFAULT_SEARCH_LIMIT = 5;
const MAX_SEARCH_LIMIT = 10;
const PDF_MIME_TYPES = new Set(['application/pdf', 'application/x-pdf']);
const ACCEPTED_GENERIC_MIME_TYPE = 'application/octet-stream';
const MEMORY_BUCKET = 'docflow-cvs-lab';
const GRIDFS_BUCKET_NAME = 'documents_pdf';
const MONGO_BUCKET = `gridfs:${GRIDFS_BUCKET_NAME}`;

const SKILL_HINTS = [
  'Python',
  'FastAPI',
  'AWS',
  'React',
  'TypeScript',
  'Node',
  'Docker',
  'Redis',
  'OpenSearch',
  'LangGraph',
  'LangChain',
  'Gemini',
] as const;

const SENIORITY_MAP: ReadonlyArray<readonly [string, TalentCreateInput['seniority']]> = [
  ['staff', 'staff'],
  ['sênior', 'senior'],
  ['senior', 'senior'],
  ['pleno', 'pleno'],
  ['júnior', 'junior'],
  ['junior', 'junior'],
];

export class DocumentError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'DocumentError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

type DocumentStatus = 'indexed' | 'deleted';

export interface DocumentPublic {
  document_id: string;
  status: DocumentStatus;
  pages: number;
  chunks: number;
  sha256: string;
  talent_id: string | null;
  job_id: string | null;
  s3_bucket: string | null;
  s3_key: string | null;
  version_id: string | null;
}

export interface DocumentIngestResult {
  document_id: string;
  status: 'indexed';
  pages: number;
  chunks: number;
  sha256: string;
  talent_id: null;
  job_id: string | null;
  idempotent: boolean;
}

export interface DocumentChunk {
  chunk_id: string;
  document_id: string;
  talent_id: string;
  job_id: string | null;
  page: number;
  chunk_index: number;
  text: string;
}

export interface DocumentSearchChunk {
  chunk_id: string;
  page: number;
  chunk_index: number;
  text: string;
  score: number;
}

export interface DocumentSearchResult {
  document_id: string;
  query: string;
  chunks: DocumentSearchChunk[];
}

export interface DocumentAccess {
  document_id: string;
  actor: string;
  action: string;
  ts: string;
}

export interface IngestDocumentOptions {
  contentType?: string | null;
  filename?: string | null;
  jobId?: string | null;
  sessionId?: string | null;
}

export interface RegisterTalentFromDocumentInput {
  document_id: string;
  job_id?: string | null;
  confirm?: boolean;
  proposed?: Record<string, unknown> | null;
}

export interface RegisterTalentFromDocumentResult {
  talent_id: string | null;
  job_id: string | null;
  status: 'proposed' | 'registered';
  proposed: Record<string, unknown>;
  document_id: string;
  pdf_saved: true;
  storage: 'memory' | 'gridfs';
  contact_preview?: Record<string, string | null>;
  highlights?: string[];
}

function registeredTalentResult(
  talentId: string,
  jobId: string,
  documentId: string,
  proposed: Record<string, unknown>,
  proposedCreate: TalentCreateInput,
  storage: 'memory' | 'gridfs',
): RegisterTalentFromDocumentResult {
  return {
    talent_id: talentId,
    job_id: jobId,
    status: 'registered',
    proposed,
    document_id: documentId,
    pdf_saved: true,
    storage,
    contact_preview: {
      display_name: proposedCreate.display_name,
      role: proposedCreate.role,
      location: proposedCreate.location || null,
    },
    highlights: (proposedCreate.skills ?? []).slice(0, 8),
  };
}

interface DocumentRecord extends DocumentPublic {
  company_id?: string;
  provisional_talent_id: string;
  session_id: string | null;
  gridfs_file_id?: ObjectId | string | null;
}

interface StoredDocumentChunk extends DocumentChunk {
  company_id?: string;
}

interface StoredDocumentAccess extends DocumentAccess {
  company_id?: string;
  recruiter_id?: string;
}

interface ExtractedPage {
  page: number;
  text: string;
}

const records = new Map<string, DocumentRecord>();
const recordsByHash = new Map<string, string>();
const documentBytes = new Map<string, Buffer>();
const documentChunks = new Map<string, DocumentChunk[]>();
const inFlightIngests = new Map<string, Promise<DocumentIngestResult>>();
const documentAccess: StoredDocumentAccess[] = [];

function stubKey(companyId: string, id: string): string {
  return `${companyId}:${id}`;
}

function isDuplicateKeyError(error: unknown): boolean {
  return error instanceof MongoServerError
    ? error.code === 11000
    : typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (error as { code?: unknown }).code === 11000;
}

function isGridFsFileNotFound(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const hasCode =
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string';

  return error.message.includes('FileNotFound') || (hasCode && error.code === 'ENOENT');
}

function toObjectId(value: ObjectId | string | null | undefined): ObjectId | null {
  if (!value) {
    return null;
  }
  if (value instanceof ObjectId) {
    return value;
  }
  return ObjectId.isValid(value) ? new ObjectId(value) : null;
}

async function uploadPdfToGridFs(
  documentId: string,
  sha256: string,
  bytes: Buffer,
  companyId: string,
): Promise<{ fileId: ObjectId; created: boolean }> {
  const db = await getMongoDb();
  const bucket = await getGridFSBucket(GRIDFS_BUCKET_NAME);
  try {
    const uploadStream = bucket.openUploadStream(`${companyId}/${documentId}.pdf`, {
      metadata: {
        company_id: companyId,
        document_id: documentId,
        sha256,
        contentType: 'application/pdf',
      },
    });
    await new Promise<void>((resolve, reject) => {
      uploadStream.once('finish', () => resolve());
      uploadStream.once('error', reject);
      uploadStream.end(bytes);
    });
    return { fileId: uploadStream.id as ObjectId, created: true };
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      const existing = await db
        .collection<{ _id: ObjectId }>(`${GRIDFS_BUCKET_NAME}.files`)
        .findOne(
          { 'metadata.company_id': companyId, 'metadata.document_id': documentId },
          { projection: { _id: 1 } },
        );
      if (existing) {
        return { fileId: existing._id, created: false };
      }
    }
    throw error;
  }
}

async function deleteGridFsFileQuietly(fileId: ObjectId): Promise<void> {
  try {
    const bucket = await getGridFSBucket(GRIDFS_BUCKET_NAME);
    await bucket.delete(fileId);
  } catch {
    // Best-effort cleanup after failed insert.
  }
}

async function readPdfFromGridFs(fileId: ObjectId, documentId: string): Promise<Buffer> {
  const bucket = await getGridFSBucket(GRIDFS_BUCKET_NAME);
  const stream = bucket.openDownloadStream(fileId);
  const chunks: Buffer[] = [];
  try {
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
  } catch (error) {
    if (isGridFsFileNotFound(error)) {
      throw gone(documentId);
    }
    throw error;
  }
  return Buffer.concat(chunks);
}

function documentIdFor(sha256: string): string {
  return `DOC_${sha256.slice(0, 8)}`;
}

function provisionalTalentIdFor(sha256: string): string {
  return `TAL_DOC_${sha256.slice(0, 8)}`;
}

function normalizeText(value: string): string {
  return value.normalize('NFC').replaceAll('\0', '').replace(/\s+/g, ' ').trim();
}

function payloadTooLarge(): DocumentError {
  return new DocumentError(413, 'payload_too_large', 'O PDF passa de 10 MiB.');
}

function unsupportedMedia(): DocumentError {
  return new DocumentError(415, 'unsupported_media_type', 'Envie um arquivo PDF.');
}

function notPdf(): DocumentError {
  return new DocumentError(415, 'not_pdf', 'O arquivo não parece um PDF.');
}

function pdfTooManyPages(): DocumentError {
  return new DocumentError(422, 'pdf_too_many_pages', 'O PDF tem mais de 20 páginas.');
}

function pdfNoTextLayer(): DocumentError {
  return new DocumentError(
    422,
    'pdf_no_text_layer',
    'Não consegui ler texto neste PDF. Envie um arquivo com texto selecionável — PDF só imagem fica para depois.',
  );
}

function notFound(documentId: string): DocumentError {
  return new DocumentError(404, 'not_found', `Documento ${documentId} não encontrado.`);
}

function gone(documentId: string): DocumentError {
  return new DocumentError(410, 'gone', `O arquivo de ${documentId} não está mais disponível.`);
}

function validateUpload(data: Uint8Array, options: IngestDocumentOptions): void {
  if (data.byteLength > MAX_PDF_BYTES) {
    throw payloadTooLarge();
  }

  const filename = options.filename?.trim().toLowerCase() ?? '';
  const contentType = (options.contentType ?? '').split(';', 1)[0].trim().toLowerCase();
  const hasPdfMime = PDF_MIME_TYPES.has(contentType);
  const hasPdfName = filename.endsWith('.pdf');

  if (
    (contentType && !hasPdfMime && contentType !== ACCEPTED_GENERIC_MIME_TYPE) ||
    (filename && !hasPdfName && !hasPdfMime) ||
    (!contentType && filename && !hasPdfName)
  ) {
    throw unsupportedMedia();
  }

  if (data.byteLength < 4 || Buffer.from(data.subarray(0, 4)).toString('ascii') !== '%PDF') {
    throw notPdf();
  }
}

export async function extractDocumentPages(data: Buffer | Uint8Array): Promise<ExtractedPage[]> {
  let pages: ExtractedPage[] = [];
  let totalPages = 0;

  try {
    const extracted = await extractText(new Uint8Array(data), { mergePages: false });
    totalPages = extracted.totalPages;
    pages = extracted.text.map((text, index) => ({
      page: index + 1,
      text: normalizeText(text),
    }));
  } catch {
    try {
      pages = [{ page: 1, text: normalizeText(await extractPdfText(data)) }];
      totalPages = 1;
    } catch {
      pages = [];
      totalPages = 0;
    }
  }

  if (!pages.some((page) => page.text)) {
    try {
      pages = [{ page: 1, text: normalizeText(await extractPdfText(data)) }];
      totalPages = 1;
    } catch {
      throw pdfNoTextLayer();
    }
  }

  if (totalPages > MAX_PAGES) {
    throw pdfTooManyPages();
  }

  const fullText = pages.map((page) => page.text).filter(Boolean).join('\n\n');
  const longestPage = pages.reduce((longest, page) => Math.max(longest, page.text.length), 0);
  if (fullText.length < MIN_TOTAL_CHARS || longestPage < MIN_PAGE_CHARS) {
    throw pdfNoTextLayer();
  }

  return pages;
}

function publicRecord(record: DocumentRecord): DocumentPublic {
  return {
    document_id: record.document_id,
    status: record.status,
    pages: record.pages,
    chunks: record.chunks,
    sha256: record.sha256,
    talent_id: record.provisional_talent_id === record.talent_id ? null : record.talent_id,
    job_id: record.job_id,
    s3_bucket: record.s3_bucket,
    s3_key: record.s3_key,
    version_id: record.version_id,
  };
}

function ingestResult(record: DocumentRecord, idempotent: boolean): DocumentIngestResult {
  return {
    document_id: record.document_id,
    status: 'indexed',
    pages: record.pages,
    chunks: record.chunks,
    sha256: record.sha256,
    talent_id: null,
    job_id: record.job_id,
    idempotent,
  };
}

async function getRecord(documentId: string, ctx?: RequestContext): Promise<DocumentRecord> {
  const resolvedCtx = ctx ?? resolveImplicitContext();

  if (isMemoryStubMode()) {
    const record = records.get(stubKey(resolvedCtx.company_id, documentId));
    if (!record || (record.company_id && record.company_id !== resolvedCtx.company_id)) {
      throw notFound(documentId);
    }
    return record;
  }

  const db = await getMongoDb();
  const record = await db
    .collection<DocumentRecord>('documents')
    .findOne(
      { company_id: resolvedCtx.company_id, document_id: documentId },
      { projection: { _id: 0 } },
    );
  if (!record) {
    throw notFound(documentId);
  }
  return record;
}

async function getActiveRecord(
  documentId: string,
  ctx?: RequestContext,
): Promise<DocumentRecord> {
  const record = await getRecord(documentId, ctx);
  if (record.status === 'deleted') {
    throw gone(documentId);
  }
  return record;
}

function lexicalScore(query: string, text: string): number {
  const tokens = query.toLowerCase().split(/\s+/).filter((token) => token.length > 1);
  if (tokens.length === 0) {
    return 0;
  }

  const haystack = text.toLowerCase();
  const hits = tokens.reduce((count, token) => count + (haystack.includes(token) ? 1 : 0), 0);
  return hits / tokens.length;
}

function maskProposedValue(value: unknown): unknown {
  if (typeof value === 'string') {
    return maskText(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => maskProposedValue(item));
  }
  if (typeof value === 'object' && value !== null) {
    const masked: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      masked[key] = maskProposedValue(entry);
    }
    return masked;
  }
  return value;
}

function deriveProposedTalentFromText(text: string): TalentCreateInput {
  const lowered = text.toLowerCase();
  const skills = SKILL_HINTS.filter((skill) => lowered.includes(skill.toLowerCase()));
  let seniority: TalentCreateInput['seniority'] = 'pleno';
  for (const [needle, value] of SENIORITY_MAP) {
    if (lowered.includes(needle)) {
      seniority = value;
      break;
    }
  }

  let role =
    lowered.includes('python') || lowered.includes('fastapi')
      ? 'Backend Engineer'
      : 'Software Engineer';
  if (lowered.includes('react') && !lowered.includes('python')) {
    role = 'Frontend Engineer';
  }
  if (lowered.includes('pleno') && lowered.includes('ia')) {
    role = 'Engenheiro de IA';
  }

  const domains: string[] = [];
  if (lowered.includes('onboarding')) {
    domains.push('onboarding');
  }
  if (lowered.includes('kyc')) {
    domains.push('kyc');
  }

  const summary = text.replace(/\s+/g, ' ').trim().slice(0, 1600) || 'Perfil extraído do CV.';

  return {
    display_name: 'Candidato C.',
    role,
    seniority,
    skills: skills.length > 0 ? [...skills] : ['Python'],
    domains,
    summary,
    availability: 'a combinar',
    location: 'remoto',
    shortlisted: false,
    match_ats: 50,
  };
}

async function processDocumentIngest(
  bytes: Buffer,
  sha256: string,
  options: IngestDocumentOptions,
  ctx: RequestContext,
): Promise<DocumentIngestResult> {
  const companyId = ctx.company_id;
  const pages = await extractDocumentPages(bytes);
  const documentId = documentIdFor(sha256);
  const provisionalTalentId = provisionalTalentIdFor(sha256);
  const jobId = options.jobId?.trim() || null;
  const chunks: DocumentChunk[] = [];

  for (const page of pages) {
    const maskedPage = maskText(page.text);
    for (const text of splitChunks(maskedPage, 800, 150)) {
      const chunkIndex = chunks.length;
      chunks.push({
        chunk_id: `${documentId}:${page.page}:${chunkIndex}`,
        document_id: documentId,
        talent_id: provisionalTalentId,
        job_id: jobId,
        page: page.page,
        chunk_index: chunkIndex,
        text,
      });
    }
  }

  const s3Key = `cvs/staging/${provisionalTalentId}/${jobId ?? '_none'}/${documentId}.pdf`;
  const record: DocumentRecord = {
    company_id: companyId,
    document_id: documentId,
    status: 'indexed',
    pages: pages.length,
    chunks: chunks.length,
    sha256,
    talent_id: provisionalTalentId,
    job_id: jobId,
    s3_bucket: isMemoryStubMode() ? MEMORY_BUCKET : MONGO_BUCKET,
    s3_key: s3Key,
    version_id: sha256.slice(0, 12),
    provisional_talent_id: provisionalTalentId,
    session_id: options.sessionId ?? null,
  };

  if (process.env.OPENSEARCH_RAG_ENABLED?.trim() === '1') {
    const { indexMaskedChunksInRag } = await import('@/lib/agent/rag');
    await indexMaskedChunksInRag({
      companyId,
      documentId,
      talentId: provisionalTalentId,
      chunks,
    }).catch(() => undefined);
  }

  if (isMemoryStubMode()) {
    const docKey = stubKey(companyId, documentId);
    const hashKey = stubKey(companyId, sha256);
    records.set(docKey, record);
    recordsByHash.set(hashKey, docKey);
    documentBytes.set(docKey, bytes);
    documentChunks.set(docKey, chunks);
    return ingestResult(record, false);
  }

  const db = await getMongoDb();
  const { fileId, created } = await uploadPdfToGridFs(documentId, sha256, bytes, companyId);
  const mongoRecord: DocumentRecord = {
    ...record,
    company_id: companyId,
    gridfs_file_id: fileId,
  };

  const documentsCollection = db.collection<DocumentRecord>('documents');
  const chunksCollection = db.collection<StoredDocumentChunk>('document_chunks');
  let chunkWriteAttempted = false;
  try {
    if (chunks.length > 0) {
      chunkWriteAttempted = true;
      await chunksCollection.insertMany(
        chunks.map((chunk) => ({ ...chunk, company_id: companyId })),
        { ordered: true },
      );
    }

    await documentsCollection.insertOne({ ...mongoRecord });
    return ingestResult(mongoRecord, false);
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      const existing = await documentsCollection.findOne(
        { company_id: companyId, sha256 },
        { projection: { _id: 0 } },
      );
      if (existing?.status === 'indexed') {
        if (created && String(existing.gridfs_file_id ?? '') !== String(fileId)) {
          await deleteGridFsFileQuietly(fileId);
        }
        return ingestResult(existing, true);
      }
      if (existing?.status === 'deleted') {
        if (created) {
          await deleteGridFsFileQuietly(fileId);
        }
        throw gone(existing.document_id);
      }
    }

    let committed = false;
    try {
      committed = Boolean(
        await documentsCollection.findOne(
          { company_id: companyId, document_id: documentId },
          { projection: { _id: 1 } },
        ),
      );
    } catch {
      // Best-effort check before cleanup.
    }

    if (chunkWriteAttempted && !committed) {
      try {
        await chunksCollection.deleteMany({ company_id: companyId, document_id: documentId });
      } catch {
        // Best-effort cleanup after failed insert.
      }
    }

    if (created && !committed) {
      await deleteGridFsFileQuietly(fileId);
    }
    throw error;
  }
}

export async function ingestDocument(
  data: Buffer | Uint8Array,
  options: IngestDocumentOptions,
  ctx?: RequestContext,
): Promise<DocumentIngestResult> {
  const resolvedCtx = ctx ?? resolveImplicitContext();
  assertRole(resolvedCtx, ['admin', 'recruiter']);
  const companyId = resolvedCtx.company_id;

  validateUpload(data, options);
  const bytes = Buffer.from(data);
  const sha256 = createHash('sha256').update(bytes).digest('hex');

  if (isMemoryStubMode()) {
    const existingKey = recordsByHash.get(stubKey(companyId, sha256));
    const existing = existingKey ? records.get(existingKey) : undefined;
    if (existing?.status === 'deleted') {
      throw gone(existing.document_id);
    }
    if (existing?.status === 'indexed') {
      return ingestResult(existing, true);
    }
  } else {
    const db = await getMongoDb();
    const existing = await db
      .collection<DocumentRecord>('documents')
      .findOne({ company_id: companyId, sha256 }, { projection: { _id: 0 } });
    if (existing?.status === 'deleted') {
      throw gone(existing.document_id);
    }
    if (existing?.status === 'indexed') {
      return ingestResult(existing, true);
    }
  }

  const flightKey = stubKey(companyId, sha256);
  const inFlight = inFlightIngests.get(flightKey);
  if (inFlight) {
    const result = await inFlight;
    return { ...result, idempotent: true };
  }

  const process = processDocumentIngest(bytes, sha256, options, resolvedCtx);
  inFlightIngests.set(flightKey, process);

  try {
    return await process;
  } finally {
    if (inFlightIngests.get(flightKey) === process) {
      inFlightIngests.delete(flightKey);
    }
  }
}

export async function getDocument(
  documentId: string,
  ctx?: RequestContext,
): Promise<DocumentRecord> {
  return { ...(await getRecord(documentId, ctx)) };
}

export async function getDocumentPublic(
  documentId: string,
  ctx?: RequestContext,
): Promise<DocumentPublic> {
  return publicRecord(await getActiveRecord(documentId, ctx));
}

export async function getDocumentChunks(
  documentId: string,
  ctx?: RequestContext,
): Promise<DocumentChunk[]> {
  const resolvedCtx = ctx ?? resolveImplicitContext();
  await getActiveRecord(documentId, resolvedCtx);

  if (isMemoryStubMode()) {
    return (documentChunks.get(stubKey(resolvedCtx.company_id, documentId)) ?? []).map(
      (chunk) => ({ ...chunk }),
    );
  }

  const db = await getMongoDb();
  const rows = await db
    .collection<StoredDocumentChunk>('document_chunks')
    .find(
      { company_id: resolvedCtx.company_id, document_id: documentId },
      { projection: { _id: 0, company_id: 0 } },
    )
    .sort({ page: 1, chunk_index: 1 })
    .toArray();
  return rows.map((chunk) => ({ ...chunk }));
}

export async function searchDocument(
  documentId: string,
  query: string,
  limit = DEFAULT_SEARCH_LIMIT,
  ctx?: RequestContext,
): Promise<DocumentSearchResult> {
  const resolvedCtx = ctx ?? resolveImplicitContext();
  await getActiveRecord(documentId, resolvedCtx);
  const cleanedQuery = query.trim();
  if (!cleanedQuery) {
    throw new DocumentError(400, 'bad_request', 'Query q é obrigatória.');
  }

  const safeLimit = Number.isFinite(limit)
    ? Math.max(1, Math.min(Math.trunc(limit), MAX_SEARCH_LIMIT))
    : DEFAULT_SEARCH_LIMIT;
  const rawChunks = isMemoryStubMode()
    ? (documentChunks.get(stubKey(resolvedCtx.company_id, documentId)) ?? [])
    : await (await getMongoDb())
        .collection<StoredDocumentChunk>('document_chunks')
        .find(
          { company_id: resolvedCtx.company_id, document_id: documentId },
          { projection: { _id: 0, company_id: 0 } },
        )
        .sort({ page: 1, chunk_index: 1 })
        .toArray();
  const chunks = rawChunks.map((chunk) => ({
    chunk,
    score: lexicalScore(cleanedQuery, chunk.text),
  }));
  const hasPositiveScore = chunks.some(({ score }) => score > 0);
  const ranked = hasPositiveScore
    ? chunks.sort((left, right) =>
        right.score - left.score ||
        left.chunk.page - right.chunk.page ||
        left.chunk.chunk_index - right.chunk.chunk_index,
      )
    : chunks.sort(
        (left, right) =>
          left.chunk.page - right.chunk.page || left.chunk.chunk_index - right.chunk.chunk_index,
      );

  return {
    document_id: documentId,
    query: cleanedQuery,
    chunks: ranked.slice(0, safeLimit).map(({ chunk, score }) => ({
      chunk_id: chunk.chunk_id,
      page: chunk.page,
      chunk_index: chunk.chunk_index,
      text: chunk.text,
      score,
    })),
  };
}

export async function recordDocumentAccess(
  documentId: string,
  actor?: string,
  action = 'get_file',
  ctx?: RequestContext,
): Promise<DocumentAccess> {
  const resolvedCtx = ctx ?? resolveImplicitContext();
  const resolvedActor = actor ?? resolvedCtx.recruiter_id;
  const access: DocumentAccess = {
    document_id: documentId,
    actor: resolvedActor,
    action,
    ts: new Date().toISOString(),
  };

  if (isMemoryStubMode()) {
    documentAccess.push({
      ...access,
      company_id: resolvedCtx.company_id,
      recruiter_id: resolvedCtx.recruiter_id,
    });
    return { ...access };
  }

  const db = await getMongoDb();
  await db.collection<StoredDocumentAccess>('document_access').insertOne({
    ...access,
    company_id: resolvedCtx.company_id,
    recruiter_id: resolvedCtx.recruiter_id,
  });
  return { ...access };
}

export async function getDocumentAccess(
  documentId?: string,
  ctx?: RequestContext,
): Promise<DocumentAccess[]> {
  const resolvedCtx = ctx ?? resolveImplicitContext();

  if (isMemoryStubMode()) {
    return documentAccess
      .filter(
        (access) =>
          access.company_id === resolvedCtx.company_id &&
          (documentId === undefined || access.document_id === documentId),
      )
      .map((access) => ({
        document_id: access.document_id,
        actor: access.actor,
        action: access.action,
        ts: access.ts,
      }));
  }

  const db = await getMongoDb();
  const query: Record<string, unknown> = { company_id: resolvedCtx.company_id };
  if (documentId !== undefined) {
    query.document_id = documentId;
  }
  const rows = await db
    .collection<StoredDocumentAccess>('document_access')
    .find(query, { projection: { _id: 0, company_id: 0, recruiter_id: 0 } })
    .sort({ ts: -1 })
    .toArray();
  return rows.map((access) => ({ ...access }));
}

export async function getDocumentBytes(
  documentId: string,
  ctx?: RequestContext,
): Promise<Buffer> {
  const resolvedCtx = ctx ?? resolveImplicitContext();
  const record = await getActiveRecord(documentId, resolvedCtx);

  if (isMemoryStubMode()) {
    const bytes = documentBytes.get(stubKey(resolvedCtx.company_id, documentId));
    if (!bytes) {
      throw gone(documentId);
    }
    const copy = Buffer.from(bytes);
    await recordDocumentAccess(documentId, resolvedCtx.recruiter_id, 'get_file', resolvedCtx);
    return copy;
  }

  const fileId = toObjectId(record.gridfs_file_id);
  if (!fileId) {
    throw gone(documentId);
  }
  const db = await getMongoDb();
  const fileMeta = await db
    .collection<{ _id: ObjectId }>(`${GRIDFS_BUCKET_NAME}.files`)
    .findOne(
      {
        _id: fileId,
        'metadata.company_id': resolvedCtx.company_id,
        'metadata.document_id': documentId,
      },
      { projection: { _id: 1 } },
    );
  if (!fileMeta) {
    throw gone(documentId);
  }
  const bytes = await readPdfFromGridFs(fileId, documentId);
  await recordDocumentAccess(documentId, resolvedCtx.recruiter_id, 'get_file', resolvedCtx);
  return bytes;
}

export async function registerTalentFromDocument(
  input: RegisterTalentFromDocumentInput,
  ctx?: RequestContext,
): Promise<RegisterTalentFromDocumentResult> {
  const resolvedCtx = ctx ?? resolveImplicitContext();
  if (input.confirm) {
    assertRole(resolvedCtx, ['admin', 'recruiter']);
  }

  const companyId = resolvedCtx.company_id;
  const record = await getDocument(input.document_id, resolvedCtx);
  if (record.status === 'deleted') {
    throw gone(record.document_id);
  }

  const chunks = await getDocumentChunks(record.document_id, resolvedCtx);
  const maskedText = chunks.map((chunk) => chunk.text).join('\n\n');
  const rawProposed =
    input.proposed != null
      ? TalentCreateSchema.parse(input.proposed)
      : TalentCreateSchema.parse(deriveProposedTalentFromText(maskedText));
  const proposedCreate = TalentCreateSchema.parse({
    ...rawProposed,
    display_name: maskText(rawProposed.display_name),
    role: maskText(rawProposed.role),
    skills: rawProposed.skills.map(maskText),
    domains: rawProposed.domains.map(maskText),
    summary: maskText(rawProposed.summary),
    availability: maskText(rawProposed.availability),
    location: maskText(rawProposed.location),
  });
  const proposed = maskProposedValue(proposedCreate) as Record<string, unknown>;
  const storage: 'memory' | 'gridfs' = isMemoryStubMode() ? 'memory' : 'gridfs';
  const requestedJobId = input.job_id?.trim() || null;

  if (!input.confirm) {
    return {
      talent_id: null,
      job_id: requestedJobId ?? record.job_id ?? null,
      status: 'proposed',
      proposed,
      document_id: record.document_id,
      pdf_saved: true,
      storage,
    };
  }

  if (!requestedJobId) {
    throw new DocumentError(
      422,
      'job_required',
      'Escolha a vaga antes de registrar o talento.',
    );
  }

  await getJob(requestedJobId, resolvedCtx);

  if (record.talent_id !== record.provisional_talent_id) {
    if (!record.talent_id) {
      throw notFound(record.document_id);
    }
    return registeredTalentResult(
      record.talent_id,
      record.job_id ?? requestedJobId,
      record.document_id,
      proposed,
      proposedCreate,
      storage,
    );
  }

  const deterministicTalentId = `TAL_${String(
    Number.parseInt(record.sha256.slice(0, 8), 16),
  ).padStart(3, '0')}`;

  let registeredTalentId: string;

  if (isMemoryStubMode()) {
    const docKey = stubKey(companyId, record.document_id);
    const current = records.get(docKey);
    if (!current) {
      throw notFound(record.document_id);
    }
    if (current.status === 'deleted') {
      throw gone(record.document_id);
    }
    if (current.talent_id !== record.provisional_talent_id) {
      if (!current.talent_id) {
        throw notFound(record.document_id);
      }
      return registeredTalentResult(
        current.talent_id,
        current.job_id ?? requestedJobId,
        current.document_id,
        proposed,
        proposedCreate,
        storage,
      );
    }

    const previousTalentId = current.talent_id;
    const previousJobId = current.job_id;
    records.set(docKey, {
      ...current,
      talent_id: deterministicTalentId,
      job_id: requestedJobId,
    });

    let talent;
    try {
      talent = await upsertTalentIfAbsent(
        {
          ...proposedCreate,
          talent_id: deterministicTalentId,
          shortlisted: false,
        },
        resolvedCtx,
      );
    } catch (error) {
      const latest = records.get(docKey);
      if (latest && latest.talent_id === deterministicTalentId) {
        records.set(docKey, {
          ...latest,
          talent_id: previousTalentId,
          job_id: previousJobId,
        });
      }
      throw error;
    }

    registeredTalentId = talent.talent_id;
    const currentChunks = documentChunks.get(docKey) ?? [];
    documentChunks.set(
      docKey,
      currentChunks.map((chunk) => ({
        ...chunk,
        talent_id: registeredTalentId,
        job_id: requestedJobId,
      })),
    );

    await recordAuditEvent(
      {
        ctx: resolvedCtx,
        action: 'talent.registered_from_document',
        entity_type: 'document',
        entity_id: record.document_id,
        outcome: 'success',
        source: 'api',
        metadata: { talent_id: registeredTalentId, job_id: requestedJobId },
      },
      { critical: true },
    );
  } else {
    const db = await getMongoDb();
    const txResult = await withTransaction(async (session) => {
      const updateResult = await db.collection<DocumentRecord>('documents').updateOne(
        {
          company_id: companyId,
          document_id: record.document_id,
          status: 'indexed',
          talent_id: record.provisional_talent_id,
        },
        {
          $set: {
            talent_id: deterministicTalentId,
            job_id: requestedJobId,
          },
        },
        { session },
      );

      if (updateResult.matchedCount === 0) {
        const latest = await db
          .collection<DocumentRecord>('documents')
          .findOne(
            { company_id: companyId, document_id: record.document_id },
            { projection: { _id: 0 }, session },
          );
        if (!latest) {
          throw notFound(record.document_id);
        }
        if (latest.status === 'deleted') {
          throw gone(record.document_id);
        }
        return {
          alreadyRegistered: true as const,
          talent_id: latest.talent_id,
          job_id: latest.job_id ?? requestedJobId,
        };
      }

      const talent = await upsertTalentIfAbsent(
        {
          ...proposedCreate,
          talent_id: deterministicTalentId,
          shortlisted: false,
        },
        resolvedCtx,
        { session },
      );

      await db.collection<StoredDocumentChunk>('document_chunks').updateMany(
        { company_id: companyId, document_id: record.document_id },
        {
          $set: {
            talent_id: talent.talent_id,
            job_id: requestedJobId,
          },
        },
        { session },
      );

      await recordAuditEvent(
        {
          ctx: resolvedCtx,
          action: 'talent.registered_from_document',
          entity_type: 'document',
          entity_id: record.document_id,
          outcome: 'success',
          source: 'api',
          metadata: { talent_id: talent.talent_id, job_id: requestedJobId },
        },
        { session, critical: true },
      );

      return {
        alreadyRegistered: false as const,
        talent_id: talent.talent_id,
        job_id: requestedJobId,
      };
    });

    if (txResult.alreadyRegistered) {
      if (!txResult.talent_id) {
        throw notFound(record.document_id);
      }
      return registeredTalentResult(
        txResult.talent_id,
        txResult.job_id,
        record.document_id,
        proposed,
        proposedCreate,
        storage,
      );
    }

    registeredTalentId = txResult.talent_id;
  }

  return registeredTalentResult(
    registeredTalentId,
    requestedJobId,
    record.document_id,
    proposed,
    proposedCreate,
    storage,
  );
}

export async function deleteDocument(documentId: string, ctx?: RequestContext): Promise<void> {
  const resolvedCtx = ctx ?? resolveImplicitContext();
  assertRole(resolvedCtx, ['admin', 'recruiter']);
  const companyId = resolvedCtx.company_id;
  const record = await getActiveRecord(documentId, resolvedCtx);

  if (isMemoryStubMode()) {
    const docKey = stubKey(companyId, documentId);
    records.set(docKey, { ...record, status: 'deleted' });
    documentBytes.delete(docKey);
    documentChunks.delete(docKey);
    await recordAuditEvent(
      {
        ctx: resolvedCtx,
        action: 'document.deleted',
        entity_type: 'document',
        entity_id: documentId,
        outcome: 'success',
        source: 'api',
      },
      { critical: true },
    );
    return;
  }

  const db = await getMongoDb();
  await withTransaction(async (session) => {
    await db
      .collection<DocumentRecord>('documents')
      .updateOne(
        { company_id: companyId, document_id: documentId },
        { $set: { status: 'deleted' } },
        { session },
      );
    await db
      .collection<StoredDocumentChunk>('document_chunks')
      .deleteMany({ company_id: companyId, document_id: documentId }, { session });
    await recordAuditEvent(
      {
        ctx: resolvedCtx,
        action: 'document.deleted',
        entity_type: 'document',
        entity_id: documentId,
        outcome: 'success',
        source: 'api',
      },
      { session, critical: true },
    );
  });

  const fileId = toObjectId(record.gridfs_file_id);
  if (fileId) {
    const fileMeta = await db
      .collection<{ _id: ObjectId }>(`${GRIDFS_BUCKET_NAME}.files`)
      .findOne(
        {
          _id: fileId,
          'metadata.company_id': companyId,
          'metadata.document_id': documentId,
        },
        { projection: { _id: 1 } },
      );
    if (fileMeta) {
      try {
        const bucket = await getGridFSBucket(GRIDFS_BUCKET_NAME);
        await bucket.delete(fileId);
      } catch (error) {
        if (!isGridFsFileNotFound(error)) {
          throw error;
        }
      }
    }
  }
}

export function clearDocumentStore(): void {
  records.clear();
  recordsByHash.clear();
  documentBytes.clear();
  documentChunks.clear();
  inFlightIngests.clear();
  documentAccess.length = 0;
}
