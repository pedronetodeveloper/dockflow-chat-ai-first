import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { envFlag } from '@/lib/config';

const ID_PATTERN = /^[a-zA-Z0-9_-]+$/;
const RECRUITER_ID_PATTERN = /^[a-zA-Z0-9_.-]+$/;
const PROXY_MAX_SKEW_SECONDS = 60;

export const RoleSchema = z.enum(['admin', 'recruiter', 'viewer']);
export type Role = z.infer<typeof RoleSchema>;

export const AuthSourceSchema = z.enum([
  'bearer_hmac',
  'trusted_proxy',
  'memory_stub',
  'dev_fallback',
]);
export type AuthSource = z.infer<typeof AuthSourceSchema>;

export const RequestContextSchema = z.object({
  company_id: z.string().min(1).max(128).regex(ID_PATTERN),
  recruiter_id: z.string().min(1).max(128).regex(RECRUITER_ID_PATTERN),
  role: RoleSchema,
  auth_source: AuthSourceSchema,
  request_id: z.string().min(1).optional(),
});
export type RequestContext = z.infer<typeof RequestContextSchema>;

const TokenPayloadSchema = z.object({
  company_id: z.string().min(1).max(128).regex(ID_PATTERN),
  recruiter_id: z.string().min(1).max(128).regex(RECRUITER_ID_PATTERN),
  role: RoleSchema,
  exp: z.number().int().finite(),
});
export type AuthTokenPayload = z.infer<typeof TokenPayloadSchema>;

export class AuthError extends Error {
  readonly statusCode: 401 | 403;
  readonly code: string;

  constructor(statusCode: 401 | 403, code: string, message: string) {
    super(message);
    this.name = 'AuthError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export class AuthConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthConfigurationError';
  }
}

function isProduction(): boolean {
  return process.env.NODE_ENV === 'production';
}

function assertProductionAuthFlags(): void {
  if (isProduction() && (envFlag('DOCFLOW_ALLOW_DEV_AUTH') || envFlag('DOCFLOW_MEMORY_STUB'))) {
    throw new AuthConfigurationError(
      'Insecure auth or memory stub flags are forbidden in production.',
    );
  }
}

function hmacSha256Base64Url(input: string, secret: string): string {
  return createHmac('sha256', secret).update(input, 'utf8').digest('base64url');
}

function safeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

function resolveAuthSecret(override?: string): string {
  const secret = (override ?? process.env.DOCFLOW_AUTH_SECRET ?? '').trim();
  if (!secret) {
    throw new AuthConfigurationError('DOCFLOW_AUTH_SECRET is required for Bearer auth.');
  }
  return secret;
}

function resolveProxySecret(override?: string): string {
  const secret = (override ?? process.env.DOCFLOW_PROXY_HMAC_SECRET ?? '').trim();
  if (!secret) {
    throw new AuthConfigurationError(
      'DOCFLOW_PROXY_HMAC_SECRET is required when DOCFLOW_TRUST_PROXY_HEADERS is enabled.',
    );
  }
  return secret;
}

function canonicalProxyString(parts: {
  company_id: string;
  recruiter_id: string;
  role: string;
  timestamp: string;
}): string {
  return `${parts.company_id}:${parts.recruiter_id}:${parts.role}:${parts.timestamp}`;
}

export function getDefaultCompanyId(): string {
  return process.env.DOCFLOW_DEFAULT_COMPANY_ID?.trim() || 'default';
}

export function getDefaultRecruiterId(): string {
  return process.env.DOCFLOW_DEFAULT_RECRUITER_ID?.trim() || 'MR.ROBOT';
}

export function signAuthToken(payload: AuthTokenPayload, secret?: string): string {
  const validated = TokenPayloadSchema.parse(payload);
  const resolvedSecret = resolveAuthSecret(secret);
  const payloadB64 = Buffer.from(JSON.stringify(validated), 'utf8').toString('base64url');
  const sigB64 = hmacSha256Base64Url(payloadB64, resolvedSecret);
  return `${payloadB64}.${sigB64}`;
}

export function verifyAuthToken(token: string, secret?: string): AuthTokenPayload {
  const resolvedSecret = resolveAuthSecret(secret);
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new AuthError(401, 'invalid_token', 'Token de autenticação malformado.');
  }

  const [payloadB64, sigB64] = parts;
  const expectedSig = hmacSha256Base64Url(payloadB64, resolvedSecret);
  if (!safeEqualStrings(sigB64, expectedSig)) {
    throw new AuthError(401, 'invalid_token', 'Assinatura de autenticação inválida.');
  }

  let rawPayload: unknown;
  try {
    const json = Buffer.from(payloadB64, 'base64url').toString('utf8');
    rawPayload = JSON.parse(json);
  } catch {
    throw new AuthError(401, 'invalid_token', 'Payload de autenticação inválido.');
  }

  const parsed = TokenPayloadSchema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new AuthError(401, 'invalid_token', 'Estrutura de token inválida.');
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (parsed.data.exp <= nowSeconds) {
    throw new AuthError(401, 'invalid_token', 'Token de autenticação expirado.');
  }

  return parsed.data;
}

export function signProxyHeaders(
  input: { company_id: string; recruiter_id: string; role: Role; timestamp?: number },
  secret?: string,
): Record<string, string> {
  const resolvedSecret = resolveProxySecret(secret);
  const ts = String(input.timestamp ?? Math.floor(Date.now() / 1000));
  const signature = hmacSha256Base64Url(
    canonicalProxyString({
      company_id: input.company_id,
      recruiter_id: input.recruiter_id,
      role: input.role,
      timestamp: ts,
    }),
    resolvedSecret,
  );
  return {
    'x-docflow-company-id': input.company_id,
    'x-docflow-recruiter-id': input.recruiter_id,
    'x-docflow-role': input.role,
    'x-docflow-proxy-timestamp': ts,
    'x-docflow-proxy-signature': signature,
  };
}

function verifyProxyHeaders(headers: Headers, requestId?: string): RequestContext {
  const secret = resolveProxySecret();
  const companyId = headers.get('x-docflow-company-id')?.trim() ?? '';
  const recruiterId = headers.get('x-docflow-recruiter-id')?.trim() ?? '';
  const roleRaw = headers.get('x-docflow-role')?.trim() ?? '';
  const timestamp = headers.get('x-docflow-proxy-timestamp')?.trim() ?? '';
  const signature = headers.get('x-docflow-proxy-signature')?.trim() ?? '';

  if (!companyId || !recruiterId || !roleRaw || !timestamp || !signature) {
    throw new AuthError(401, 'invalid_proxy_signature', 'Cabeçalhos de proxy incompletos.');
  }

  if (!/^\d+$/.test(timestamp)) {
    throw new AuthError(401, 'invalid_proxy_signature', 'Timestamp de proxy inválido.');
  }

  const tsSeconds = Number(timestamp);
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(tsSeconds) || Math.abs(nowSeconds - tsSeconds) > PROXY_MAX_SKEW_SECONDS) {
    throw new AuthError(401, 'invalid_proxy_signature', 'Timestamp de proxy fora da janela permitida.');
  }

  const expectedSig = hmacSha256Base64Url(
    canonicalProxyString({
      company_id: companyId,
      recruiter_id: recruiterId,
      role: roleRaw,
      timestamp,
    }),
    secret,
  );
  if (!safeEqualStrings(signature, expectedSig)) {
    throw new AuthError(401, 'invalid_proxy_signature', 'Assinatura de proxy inválida.');
  }

  const parsed = RequestContextSchema.safeParse({
    company_id: companyId,
    recruiter_id: recruiterId,
    role: roleRaw,
    auth_source: 'trusted_proxy',
    request_id: requestId,
  });
  if (!parsed.success) {
    throw new AuthError(401, 'invalid_proxy_signature', 'Contexto de proxy inválido.');
  }
  return parsed.data;
}

export async function requireRequestContext(request?: Request): Promise<RequestContext> {
  assertProductionAuthFlags();

  const requestId = request?.headers.get('x-request-id')?.trim() || undefined;
  const authHeader = request?.headers.get('authorization');

  if (authHeader !== null && authHeader !== undefined) {
    const trimmed = authHeader.trim();
    if (!trimmed.startsWith('Bearer ')) {
      throw new AuthError(401, 'invalid_token', 'Esquema de autenticação inválido.');
    }
    const token = trimmed.slice('Bearer '.length).trim();
    if (!token) {
      throw new AuthError(401, 'invalid_token', 'Token Bearer ausente.');
    }
    const payload = verifyAuthToken(token);
    return RequestContextSchema.parse({
      company_id: payload.company_id,
      recruiter_id: payload.recruiter_id,
      role: payload.role,
      auth_source: 'bearer_hmac',
      request_id: requestId,
    });
  }

  if (envFlag('DOCFLOW_TRUST_PROXY_HEADERS') && request?.headers.has('x-docflow-proxy-signature')) {
    return verifyProxyHeaders(request.headers, requestId);
  }

  if (!isProduction() && envFlag('DOCFLOW_MEMORY_STUB')) {
    return RequestContextSchema.parse({
      company_id: getDefaultCompanyId(),
      recruiter_id: getDefaultRecruiterId(),
      role: 'admin',
      auth_source: 'memory_stub',
      request_id: requestId,
    });
  }

  if (!isProduction() && envFlag('DOCFLOW_ALLOW_DEV_AUTH')) {
    return RequestContextSchema.parse({
      company_id: getDefaultCompanyId(),
      recruiter_id: getDefaultRecruiterId(),
      role: 'admin',
      auth_source: 'dev_fallback',
      request_id: requestId,
    });
  }

  throw new AuthError(401, 'unauthorized', 'Credenciais de autenticação ausentes.');
}

export function resolveImplicitContext(): RequestContext {
  assertProductionAuthFlags();

  if (!isProduction() && envFlag('DOCFLOW_MEMORY_STUB')) {
    return RequestContextSchema.parse({
      company_id: getDefaultCompanyId(),
      recruiter_id: getDefaultRecruiterId(),
      role: 'admin',
      auth_source: 'memory_stub',
    });
  }

  if (!isProduction() && envFlag('DOCFLOW_ALLOW_DEV_AUTH')) {
    return RequestContextSchema.parse({
      company_id: getDefaultCompanyId(),
      recruiter_id: getDefaultRecruiterId(),
      role: 'admin',
      auth_source: 'dev_fallback',
    });
  }

  throw new AuthConfigurationError(
    'Implicit request context is only permitted in non-production stub or dev fallback mode.',
  );
}

export function assertRole(ctx: RequestContext, allowed: ReadonlyArray<Role>): void {
  if (!allowed.includes(ctx.role)) {
    throw new AuthError(403, 'forbidden', 'Permissão insuficiente para esta operação.');
  }
}

export function authErrorResponse(error: AuthError | AuthConfigurationError): Response {
  if (error instanceof AuthError) {
    return Response.json(
      {
        error: {
          code: error.code,
          message: error.message,
        },
      },
      { status: error.statusCode },
    );
  }

  return Response.json(
    {
      error: {
        code: 'auth_configuration_error',
        message: 'Configuração de autenticação inválida no servidor.',
      },
    },
    { status: 500 },
  );
}
