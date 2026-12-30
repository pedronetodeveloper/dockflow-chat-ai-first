import { NextResponse } from 'next/server';
import { ZodError } from 'zod';
import {
  AuthConfigurationError,
  AuthError,
  authErrorResponse,
} from '@/lib/auth/context';
import {
  IntegrationConflictError,
  IntegrationNotFoundError,
  IntegrationValidationError,
} from '@/lib/integrations';
import { RestClientError } from '@/lib/integrations/restClient';
import { RestSyncExecutionError } from '@/lib/integrations/restExecutor';
import {
  RestOperationBlockedError,
  RestOperationConflictError,
  RestOperationRateLimitError,
} from '@/lib/integrations/restOperations';
import {
  RestTransportBlockedError,
  RestTransportError,
  RestTransportHttpError,
  RestTransportTimeoutError,
} from '@/lib/integrations/restTransport';
import { CredentialNotFoundError } from '@/lib/security/credentials';
import { safeLog } from '@/lib/security/redact';

export function restRouteError(event: string, error: unknown) {
  if (error instanceof RestSyncExecutionError) {
    return NextResponse.json(
      {
        error: 'A sincronização REST não foi concluída.',
        code: error.code,
        run_id: error.run_id,
      },
      { status: error.statusCode },
    );
  }
  if (error instanceof AuthError || error instanceof AuthConfigurationError) {
    return authErrorResponse(error);
  }
  if (
    error instanceof IntegrationNotFoundError ||
    error instanceof CredentialNotFoundError
  ) {
    return NextResponse.json(
      { error: 'Recurso não encontrado.', code: 'not_found' },
      { status: 404 },
    );
  }
  if (error instanceof RestOperationRateLimitError) {
    const retryAfterMs = error.retryAfterMs;
    const retryAfterSeconds =
      Number.isFinite(retryAfterMs) && retryAfterMs >= 0
        ? Math.ceil(retryAfterMs / 1000)
        : null;

    return NextResponse.json(
      { error: error.message, code: 'rate_limit' },
      {
        status: 429,
        headers:
          retryAfterSeconds === null
            ? undefined
            : { 'Retry-After': String(retryAfterSeconds) },
      },
    );
  }
  if (
    error instanceof IntegrationConflictError ||
    error instanceof RestOperationConflictError
  ) {
    return NextResponse.json(
      { error: error.message, code: 'conflict' },
      { status: 409 },
    );
  }
  if (
    error instanceof RestOperationBlockedError ||
    error instanceof RestTransportBlockedError
  ) {
    return NextResponse.json(
      { error: error.message, code: 'blocked' },
      { status: 422 },
    );
  }
  if (error instanceof RestTransportTimeoutError) {
    return NextResponse.json(
      { error: 'A fonte REST excedeu o tempo de resposta.', code: 'timeout' },
      { status: 504 },
    );
  }
  if (error instanceof RestClientError) {
    const isSourceResponseError =
      error.code === 'invalid_json' || error.code === 'pagination_contract';

    return NextResponse.json(
      {
        error: isSourceResponseError
          ? 'A resposta da fonte REST é inválida.'
          : 'A integração REST está configurada incorretamente.',
        code: isSourceResponseError ? error.code : 'configuration',
      },
      { status: isSourceResponseError ? 502 : 422 },
    );
  }
  if (error instanceof RestTransportHttpError) {
    const code =
      error.status === 429
        ? 'source_throttled'
        : error.status === 401 || error.status === 403
          ? 'source_authentication'
          : error.status >= 400 && error.status < 500
            ? 'source_request_rejected'
            : error.status >= 500
              ? 'source_unavailable'
              : 'source_http';

    return NextResponse.json(
      { error: 'A fonte REST rejeitou a solicitação.', code },
      { status: 502 },
    );
  }
  if (error instanceof RestTransportError) {
    const code =
      error.code === 'network'
        ? 'source_unavailable'
        : error.code === 'redirect'
          ? 'source_request_rejected'
          : `source_${error.code}`;

    return NextResponse.json(
      { error: 'Não foi possível consultar a fonte REST.', code },
      { status: 502 },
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
        issues: error.issues.map((issue) => ({
          path: issue.path,
          message: issue.message,
          code: issue.code,
        })),
      },
      { status: 422 },
    );
  }
  if (error instanceof SyntaxError) {
    return NextResponse.json(
      { error: 'JSON inválido.', code: 'invalid_json' },
      { status: 400 },
    );
  }

  safeLog.error(event, {
    error_name: error instanceof Error ? error.name : typeof error,
  });
  return NextResponse.json(
    { error: 'Erro interno do servidor.', code: 'internal_error' },
    { status: 500 },
  );
}
