import { NextRequest, NextResponse } from 'next/server';
import { ZodError } from 'zod';
import {
  AuthConfigurationError,
  AuthError,
  authErrorResponse,
  requireRequestContext,
} from '@/lib/auth/context';
import {
  IMPORT_LIMITS,
  ImportBatchClientSchema,
  ImportBatchUploadResultClientSchema,
  ImportError,
} from '@/lib/imports/schemas';
import { createImportBatch, listImportBatches } from '@/lib/imports/service';
import {
  IntegrationConflictError,
  IntegrationNotFoundError,
  IntegrationValidationError,
} from '@/lib/integrations';
import { safeLog } from '@/lib/security/redact';

export const runtime = 'nodejs';

const MAX_MULTIPART_BYTES = IMPORT_LIMITS.maxBytes + 64 * 1024;

function parseBoundedInt(
  raw: string | null,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw === null || raw.trim() === '') {
    return fallback;
  }
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, parsed));
}

function handleRouteError(event: string, error: unknown) {
  if (error instanceof AuthError || error instanceof AuthConfigurationError) {
    return authErrorResponse(error);
  }
  if (error instanceof ImportError) {
    return NextResponse.json(
      { error: error.message, code: error.code },
      { status: error.statusCode },
    );
  }
  if (error instanceof IntegrationNotFoundError) {
    return NextResponse.json(
      { error: error.message, code: 'not_found' },
      { status: 404 },
    );
  }
  if (error instanceof IntegrationConflictError) {
    return NextResponse.json(
      { error: error.message, code: 'conflict' },
      { status: 409 },
    );
  }
  if (error instanceof IntegrationValidationError) {
    return NextResponse.json(
      { error: error.message, code: 'validation_error' },
      { status: 422 },
    );
  }
  if (error instanceof ZodError) {
    return NextResponse.json(
      {
        error: 'Payload inválido.',
        code: 'validation_error',
        issues: error.issues.map((i) => ({
          path: i.path,
          message: i.message,
          code: i.code,
        })),
      },
      { status: 422 },
    );
  }
  safeLog.error(event, { error });
  return NextResponse.json(
    { error: 'Erro interno do servidor.', code: 'internal_error' },
    { status: 500 },
  );
}

function privateNoStore<T extends Response>(response: T): T {
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ integrationId: string }> },
) {
  return privateNoStore(await getImplementation(request, context));
}

async function getImplementation(
  request: NextRequest,
  context: { params: Promise<{ integrationId: string }> },
) {
  try {
    const ctx = await requireRequestContext(request);
    const { integrationId } = await context.params;
    const limit = parseBoundedInt(request.nextUrl.searchParams.get('limit'), 50, 1, 200);
    const batches = await listImportBatches(ctx, integrationId, limit);
    return NextResponse.json(ImportBatchClientSchema.array().parse(batches));
  } catch (error) {
    return handleRouteError('import_batches_list_failed', error);
  }
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ integrationId: string }> },
) {
  return privateNoStore(await postImplementation(request, context));
}

async function postImplementation(
  request: NextRequest,
  context: { params: Promise<{ integrationId: string }> },
) {
  try {
    const ctx = await requireRequestContext(request);
    const { integrationId } = await context.params;

    const rawContentLength = request.headers.get('content-length')?.trim();
    if (rawContentLength && /^\d+$/.test(rawContentLength)) {
      const contentLength = Number.parseInt(rawContentLength, 10);
      if (Number.isSafeInteger(contentLength) && contentLength > MAX_MULTIPART_BYTES) {
        return NextResponse.json(
          {
            error: `O arquivo excede o limite máximo de ${IMPORT_LIMITS.maxBytes} bytes.`,
            code: 'payload_too_large',
          },
          { status: 413 },
        );
      }
    }

    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      return NextResponse.json(
        { error: 'Formulário multipart inválido.', code: 'invalid_multipart' },
        { status: 400 },
      );
    }

    const file = formData.get('file');
    if (!(file instanceof File)) {
      return NextResponse.json(
        { error: 'Arquivo CSV obrigatório no campo "file".', code: 'missing_file' },
        { status: 400 },
      );
    }

    if (file.size > IMPORT_LIMITS.maxBytes) {
      return NextResponse.json(
        {
          error: `O arquivo excede o limite máximo de ${IMPORT_LIMITS.maxBytes} bytes.`,
          code: 'payload_too_large',
        },
        { status: 413 },
      );
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.byteLength > IMPORT_LIMITS.maxBytes) {
      return NextResponse.json(
        {
          error: `O arquivo excede o limite máximo de ${IMPORT_LIMITS.maxBytes} bytes.`,
          code: 'payload_too_large',
        },
        { status: 413 },
      );
    }

    const result = await createImportBatch(ctx, integrationId, bytes, {
      filename: file.name,
      contentType: file.type,
    });
    return NextResponse.json(ImportBatchUploadResultClientSchema.parse(result), {
      status: 201,
    });
  } catch (error) {
    return handleRouteError('import_batch_upload_failed', error);
  }
}
