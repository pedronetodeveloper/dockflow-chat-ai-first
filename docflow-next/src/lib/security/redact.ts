import { maskText } from '@/lib/moderation/backends/regex';

export const REDACTED = '[REDACTED]';

const MAX_DEPTH_DEFAULT = 8;
const MAX_STRING_LENGTH = 4096;
const MAX_ARRAY_LENGTH = 200;

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const SECRET_KEY_NAMES = new Set([
  'password',
  'passwd',
  'secret',
  'token',
  'apikey',
  'authorization',
  'cookie',
  'setcookie',
  'credential',
  'credentials',
  'privatekey',
  'refreshtoken',
  'accesstoken',
  'webhooksecret',
  'bearer',
  'clientsecret',
  'hmac',
  'xapikey',
  'docflowcredentialskey',
  'docflowauthsecret',
  'docflowproxyhmacsecret',
  'envelope',
  'ciphertext',
  'authtag',
]);

const BEARER_RE = /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const URL_SECRET_PARAM_RE =
  /([?&](?:access_token|refresh_token|api_key|token|secret|password|signature)=)[^&\s#"']*/gi;
const DSN_CREDS_RE = /\b(mongodb(?:\+srv)?|rediss?):\/\/[^:\s/@]+:[^@\s/]+@/gi;
const OPENAI_STYLE_KEY_RE = /\bsk-[A-Za-z0-9_-]{16,}\b/g;
const AWS_KEY_RE = /\bAKIA[0-9A-Z]{16}\b/g;

export interface RedactStringOptions {
  redactPii?: boolean;
}

export interface RedactValueOptions extends RedactStringOptions {
  maxDepth?: number;
}

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[-_\s]/g, '');
}

function isSecretKey(key: string): boolean {
  return SECRET_KEY_NAMES.has(normalizeKey(key));
}

function truncateString(value: string): string {
  if (value.length <= MAX_STRING_LENGTH) {
    return value;
  }
  return `${value.slice(0, MAX_STRING_LENGTH)}...[Truncated]`;
}

export function redactString(value: string, options?: RedactStringOptions): string {
  const redactPii = options?.redactPii ?? true;
  let result = value
    .replace(BEARER_RE, `Bearer ${REDACTED}`)
    .replace(JWT_RE, REDACTED)
    .replace(URL_SECRET_PARAM_RE, `$1${REDACTED}`)
    .replace(DSN_CREDS_RE, `$1://${REDACTED}@`)
    .replace(OPENAI_STYLE_KEY_RE, REDACTED)
    .replace(AWS_KEY_RE, REDACTED);

  if (redactPii) {
    result = maskText(result);
  }

  return truncateString(result);
}

function redactRecursive(
  value: unknown,
  options: { redactPii: boolean; maxDepth: number },
  depth: number,
  seen: WeakSet<object>,
): unknown {
  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === 'string') {
    return redactString(value, { redactPii: options.redactPii });
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }

  if (typeof value === 'bigint') {
    return value.toString();
  }

  if (typeof value === 'symbol' || typeof value === 'function') {
    return `[${typeof value}]`;
  }

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString();
  }

  if (value instanceof Error) {
    // Strip arbitrary attached properties that may contain request headers or secrets.
    const serialized: { name: string; message: string; stack?: string } = {
      name: redactString(value.name, { redactPii: options.redactPii }),
      message: redactString(value.message, { redactPii: options.redactPii }),
    };
    if (typeof value.stack === 'string') {
      serialized.stack = redactString(value.stack, { redactPii: options.redactPii });
    }
    return serialized;
  }

  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(value)) {
    return `[Buffer:${value.length}]`;
  }

  if (typeof value !== 'object') {
    return String(value);
  }

  if (seen.has(value)) {
    return '[Circular]';
  }

  if (depth >= options.maxDepth) {
    return '[MaxDepth]';
  }

  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const length = Math.min(value.length, MAX_ARRAY_LENGTH);
      const output: unknown[] = [];
      for (let i = 0; i < length; i += 1) {
        output.push(redactRecursive(value[i], options, depth + 1, seen));
      }
      if (value.length > MAX_ARRAY_LENGTH) {
        output.push(`[Truncated:${value.length - MAX_ARRAY_LENGTH}]`);
      }
      return output;
    }

    const output: Record<string, unknown> = {};
    for (const [key, entryValue] of Object.entries(value)) {
      if (DANGEROUS_KEYS.has(key)) {
        continue;
      }
      if (isSecretKey(key)) {
        output[key] = REDACTED;
      } else {
        output[key] = redactRecursive(entryValue, options, depth + 1, seen);
      }
    }
    return output;
  } finally {
    seen.delete(value);
  }
}

export function redactValue(value: unknown, options?: RedactValueOptions): unknown {
  const resolved = {
    redactPii: options?.redactPii ?? true,
    maxDepth: options?.maxDepth ?? MAX_DEPTH_DEFAULT,
  };
  return redactRecursive(value, resolved, 0, new WeakSet<object>());
}

function writeStructuredLog(
  level: 'info' | 'warn' | 'error',
  event: string,
  fields?: Record<string, unknown>,
): void {
  const redactedFields = fields
    ? (redactValue(fields, { redactPii: true }) as Record<string, unknown>)
    : {};
  const payload: Record<string, unknown> = {
    level,
    ts: new Date().toISOString(),
    event: redactString(event, { redactPii: true }),
    ...redactedFields,
  };
  const line = `${JSON.stringify(payload)}\n`;
  if (level === 'error' || level === 'warn') {
    process.stderr.write(line);
  } else {
    process.stdout.write(line);
  }
}

export const safeLog = {
  info(event: string, fields?: Record<string, unknown>): void {
    writeStructuredLog('info', event, fields);
  },
  warn(event: string, fields?: Record<string, unknown>): void {
    writeStructuredLog('warn', event, fields);
  },
  error(event: string, fields?: Record<string, unknown>): void {
    writeStructuredLog('error', event, fields);
  },
};
