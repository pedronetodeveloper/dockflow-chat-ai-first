import {
  REST_LIMITS,
  RestConfigInputSchema,
  RestCursorTokenSchema,
  RestHeaderNameSchema,
  RestIsoUtcTimestampSchema,
  RestJsonPointerSchema,
  RestStoredConfigSchema,
  type RestConfig,
  type RestStoredConfig,
} from './restSchemas';
import {
  RestTransportBodySizeError,
  RestTransportError,
  RestTransportHttpError,
  RestTransportNetworkError,
  RestTransportTimeoutError,
  type RestTransport,
  type RestTransportResponse,
} from './restTransport';

export interface RestClientAuth {
  credential_type: 'api_key' | 'bearer_token';
  secret: string;
}

export interface RestClientOptions {
  updatedAt?: string;
  headers?: Record<string, string>;
  resolvedHeaders?: Record<string, string>;
  random?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
  now?: () => number;
}

export interface RestPageRequest extends RestClientOptions {
  config: RestConfig | RestStoredConfig;
  cursor: string | null;
  auth: RestClientAuth;
  transport: RestTransport;
}

export interface RestPageResult {
  records: Record<string, unknown>[];
  next_cursor: string | null;
  attempt_count: number;
}

export type RestClientErrorCode =
  | 'configuration'
  | 'invalid_json'
  | 'pagination_contract';

export class RestClientError extends Error {
  constructor(
    readonly code: RestClientErrorCode,
    message: string,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class RestClientConfigurationError extends RestClientError {
  constructor() {
    super('configuration', 'The REST client configuration is invalid.');
  }
}

export class RestClientJsonError extends RestClientError {
  constructor() {
    super('invalid_json', 'The REST response is not valid JSON.');
  }
}

export class RestPaginationContractError extends RestClientError {
  constructor() {
    super('pagination_contract', 'The REST pagination response is invalid.');
  }
}

export const RestClientPaginationError = RestPaginationContractError;

const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504]);
const RETRY_BASE_MS = 250;
const DEFAULT_REST_USER_AGENT = 'DocFlow-REST/1';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOwn(value: object, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

export function parseRestClientConfig(config: RestConfig | RestStoredConfig): RestConfig {
  try {
    if (
      isRecord(config) &&
      (hasOwn(config, 'credential_binding') || hasOwn(config, 'credential'))
    ) {
      const storedParse = RestStoredConfigSchema.safeParse(config);
      if (!storedParse.success) {
        throw new RestClientConfigurationError();
      }
      const connectionConfig = Object.fromEntries(
        Object.entries(storedParse.data).filter(
          ([key]) => key !== 'credential_binding' && key !== 'credential',
        ),
      );
      const inputParse = RestConfigInputSchema.safeParse(connectionConfig);
      if (!inputParse.success) {
        throw new RestClientConfigurationError();
      }
      return inputParse.data;
    }
    return RestConfigInputSchema.parse(config);
  } catch {
    throw new RestClientConfigurationError();
  }
}

function parseCursor(cursor: string | null): string | null {
  if (cursor === null) {
    return null;
  }
  const parsed = RestCursorTokenSchema.safeParse(cursor);
  if (!parsed.success) {
    throw new RestClientConfigurationError();
  }
  return parsed.data;
}

function parseUpdatedAt(updatedAt: string | null | undefined): string | undefined {
  if (updatedAt === undefined || updatedAt === null) {
    return undefined;
  }
  const parsed = RestIsoUtcTimestampSchema.safeParse(updatedAt);
  if (!parsed.success) {
    throw new RestClientConfigurationError();
  }
  return parsed.data;
}

function scalarFilterValue(value: string | number | boolean | null): string {
  return value === null ? 'null' : String(value);
}

export function buildRestPageUrl(
  config: RestConfig | RestStoredConfig,
  cursor: string | null,
  updatedAt?: string,
): URL {
  const parsedConfig = parseRestClientConfig(config);
  const parsedCursor = parseCursor(cursor);
  const parsedUpdatedAt = parseUpdatedAt(updatedAt);

  let url: URL;
  try {
    url = new URL(parsedConfig.collection_path, parsedConfig.base_origin);
  } catch {
    throw new RestClientConfigurationError();
  }
  if (
    url.origin !== parsedConfig.base_origin ||
    url.pathname !== parsedConfig.collection_path ||
    url.search !== '' ||
    url.hash !== ''
  ) {
    throw new RestClientConfigurationError();
  }

  for (const name of Object.keys(parsedConfig.filters).sort()) {
    const value = parsedConfig.filters[name];
    if (value === undefined) {
      throw new RestClientConfigurationError();
    }
    url.searchParams.append(name, scalarFilterValue(value));
  }
  url.searchParams.set(parsedConfig.page_size_param, String(parsedConfig.page_size));
  if (parsedCursor !== null) {
    url.searchParams.set(parsedConfig.cursor_param, parsedCursor);
  }
  if (parsedUpdatedAt !== undefined) {
    url.searchParams.set(parsedConfig.updated_at_param, parsedUpdatedAt);
  }
  return url;
}

function validateHeaderRecord(headers: Record<string, string>): Map<string, string> {
  if (headers === null || typeof headers !== 'object' || Array.isArray(headers)) {
    throw new RestClientConfigurationError();
  }

  const validated = new Map<string, string>();
  for (const [name, value] of Object.entries(headers)) {
    const parsedName = RestHeaderNameSchema.safeParse(name);
    if (
      !parsedName.success ||
      typeof value !== 'string' ||
      value.trim().length === 0 ||
      value.length > REST_LIMITS.maxSecretLength ||
      /[\u0000-\u001f\u007f]/.test(value) ||
      validated.has(parsedName.data.toLowerCase())
    ) {
      throw new RestClientConfigurationError();
    }
    validated.set(parsedName.data.toLowerCase(), value);
  }
  return validated;
}

function resolveCustomHeaders(
  config: RestConfig,
  options: RestClientOptions,
): Map<string, string> {
  if (options.headers !== undefined && options.resolvedHeaders !== undefined) {
    throw new RestClientConfigurationError();
  }

  const suppliedHeaders = validateHeaderRecord(
    options.headers ?? options.resolvedHeaders ?? {},
  );
  const configuredNames = new Map<string, string>();
  const resolved = new Map<string, string>();

  for (const header of config.custom_headers) {
    const normalizedName = header.name.toLowerCase();
    configuredNames.set(normalizedName, header.name);
    let value: string | undefined;
    for (const [suppliedName, suppliedValue] of suppliedHeaders) {
      if (suppliedName.toLowerCase() === normalizedName) {
        value = suppliedValue;
        break;
      }
    }

    if (header.kind === 'literal') {
      if (value !== undefined && value !== header.value) {
        throw new RestClientConfigurationError();
      }
      resolved.set(header.name, value ?? header.value);
    } else {
      if (value === undefined) {
        throw new RestClientConfigurationError();
      }
      resolved.set(header.name, value);
    }
  }

  for (const suppliedName of suppliedHeaders.keys()) {
    if (!configuredNames.has(suppliedName.toLowerCase())) {
      throw new RestClientConfigurationError();
    }
  }

  return resolved;
}

function parseRestClientAuth(auth: RestClientAuth): RestClientAuth {
  if (
    (auth.credential_type !== 'api_key' && auth.credential_type !== 'bearer_token') ||
    typeof auth.secret !== 'string' ||
    auth.secret.trim().length === 0 ||
    auth.secret.length > REST_LIMITS.maxSecretLength ||
    /[\u0000-\u001f\u007f]/.test(auth.secret)
  ) {
    throw new RestClientConfigurationError();
  }
  return auth;
}

function setServerHeader(
  headers: Map<string, string>,
  name: string,
  value: string,
): void {
  for (const existingName of headers.keys()) {
    if (existingName.toLowerCase() === name.toLowerCase()) {
      headers.delete(existingName);
    }
  }
  headers.set(name, value);
}

export function buildRestPageHeaders(
  config: RestConfig | RestStoredConfig,
  auth: RestClientAuth,
  options: RestClientOptions = {},
): Record<string, string> {
  const parsedConfig = parseRestClientConfig(config);
  const parsedAuth = parseRestClientAuth(auth);
  const headers = resolveCustomHeaders(parsedConfig, options);

  setServerHeader(headers, 'Accept', 'application/json');
  setServerHeader(headers, 'User-Agent', DEFAULT_REST_USER_AGENT);
  if (parsedAuth.credential_type === 'api_key') {
    setServerHeader(headers, 'X-API-Key', parsedAuth.secret);
  } else {
    setServerHeader(headers, 'Authorization', `Bearer ${parsedAuth.secret}`);
  }

  return Object.fromEntries(headers);
}

function decodeJsonPointer(pointer: string): string[] | null {
  const parsed = RestJsonPointerSchema.safeParse(pointer);
  if (!parsed.success) {
    return null;
  }
  return parsed.data.slice(1).split('/').map((segment) =>
    segment.replace(/~1/g, '/').replace(/~0/g, '~'),
  );
}

export function readRestJsonPointer(value: unknown, pointer: string): unknown {
  const segments = decodeJsonPointer(pointer);
  if (segments === null) {
    throw new RestClientConfigurationError();
  }

  let current = value;
  for (const segment of segments) {
    if (!isRecord(current) || !hasOwn(current, segment)) {
      return undefined;
    }
    current = current[segment];
  }
  return current;
}

function extractRestItemsFromParsedConfig(
  config: RestConfig,
  payload: unknown,
): Record<string, unknown>[] {
  if (!isRecord(payload)) {
    throw new RestPaginationContractError();
  }

  const items = readRestJsonPointer(payload, config.items_path);
  if (!Array.isArray(items) || items.some((item) => !isRecord(item))) {
    throw new RestPaginationContractError();
  }
  if (items.length > config.page_size) {
    throw new RestPaginationContractError();
  }
  return items;
}

function extractRestNextCursorFromParsedConfig(
  config: RestConfig,
  payload: unknown,
  currentCursor: string | null,
): string | null {
  const nextCursorValue = readRestJsonPointer(payload, config.next_cursor_path);
  if (nextCursorValue === undefined || nextCursorValue === null) {
    return null;
  }

  const parsed = RestCursorTokenSchema.safeParse(nextCursorValue);
  if (!parsed.success || parsed.data === currentCursor) {
    throw new RestPaginationContractError();
  }
  return parsed.data;
}

export function extractRestItems(
  config: RestConfig | RestStoredConfig,
  payload: unknown,
): Record<string, unknown>[] {
  return extractRestItemsFromParsedConfig(parseRestClientConfig(config), payload);
}

export function extractRestNextCursor(
  config: RestConfig | RestStoredConfig,
  payload: unknown,
  currentCursor: string | null = null,
): string | null {
  const parsedConfig = parseRestClientConfig(config);
  return extractRestNextCursorFromParsedConfig(
    parsedConfig,
    payload,
    parseCursor(currentCursor),
  );
}

export function parseRestPage(
  config: RestConfig | RestStoredConfig,
  response: RestTransportResponse,
  currentCursor: string | null = null,
  attemptCount: number = 1,
): RestPageResult {
  if (response.status < 200 || response.status >= 300) {
    throw new RestTransportHttpError(response.status);
  }
  if (response.body.byteLength > REST_LIMITS.responseBodyBytes) {
    throw new RestTransportBodySizeError();
  }

  let payload: unknown;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(response.body);
    payload = JSON.parse(text) as unknown;
  } catch {
    throw new RestClientJsonError();
  }

  const parsedConfig = parseRestClientConfig(config);
  const records = extractRestItemsFromParsedConfig(parsedConfig, payload);
  const nextCursor = extractRestNextCursorFromParsedConfig(
    parsedConfig,
    payload,
    parseCursor(currentCursor),
  );
  if (records.length === 0 && nextCursor !== null) {
    throw new RestPaginationContractError();
  }

  return { records, next_cursor: nextCursor, attempt_count: attemptCount };
}

function readResponseHeader(
  response: RestTransportResponse,
  name: string,
): string | undefined {
  for (const [headerName, value] of Object.entries(response.headers)) {
    if (headerName.toLowerCase() === name) {
      return value;
    }
  }
  return undefined;
}

export function parseRestRetryAfterMs(
  value: string | undefined,
  now: number = Date.now(),
): number | null {
  if (value === undefined || value.trim() === '' || value !== value.trim()) {
    return null;
  }
  if (/^\d+$/.test(value)) {
    const seconds = Number(value);
    if (!Number.isFinite(seconds)) {
      return null;
    }
    return Math.min(REST_LIMITS.retryAfterMaxMs, seconds * 1_000);
  }

  const retryAt = Date.parse(value);
  if (!Number.isFinite(retryAt) || !Number.isFinite(now)) {
    return null;
  }
  return Math.min(
    REST_LIMITS.retryAfterMaxMs,
    Math.max(0, retryAt - now),
  );
}

export function calculateRestRetryDelayMs(
  response: RestTransportResponse | undefined,
  retryNumber: number,
  random: () => number = Math.random,
  now: number = Date.now(),
): number {
  const exponentialCap = Math.min(
    REST_LIMITS.retryAfterMaxMs,
    RETRY_BASE_MS * 2 ** Math.max(0, retryNumber - 1),
  );
  let sample = random();
  if (!Number.isFinite(sample)) {
    sample = 0;
  }
  sample = Math.min(1, Math.max(0, sample));
  const fullJitterMs = Math.floor(exponentialCap * sample);
  const retryAfterMs = response
    ? parseRestRetryAfterMs(readResponseHeader(response, 'retry-after'), now)
    : null;
  return Math.min(
    REST_LIMITS.retryAfterMaxMs,
    Math.max(fullJitterMs, retryAfterMs ?? 0),
  );
}

function defaultSleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function sanitizeTransportError(error: unknown): RestTransportError {
  return error instanceof RestTransportError
    ? error
    : new RestTransportNetworkError();
}

function isRetryableTransportError(error: RestTransportError): boolean {
  return (
    error instanceof RestTransportNetworkError ||
    error instanceof RestTransportTimeoutError
  );
}

function isRestPageRequest(value: unknown): value is RestPageRequest {
  return (
    isRecord(value) &&
    hasOwn(value, 'config') &&
    hasOwn(value, 'cursor') &&
    hasOwn(value, 'auth') &&
    hasOwn(value, 'transport')
  );
}

export function requestRestPage(request: RestPageRequest): Promise<RestPageResult>;
export function requestRestPage(
  config: RestConfig | RestStoredConfig,
  cursor: string | null,
  auth: RestClientAuth,
  transport: RestTransport,
  options?: RestClientOptions,
): Promise<RestPageResult>;
export async function requestRestPage(
  configOrRequest: RestConfig | RestStoredConfig | RestPageRequest,
  cursor?: string | null,
  auth?: RestClientAuth,
  transport?: RestTransport,
  options: RestClientOptions = {},
): Promise<RestPageResult> {
  let request: RestPageRequest;
  if (isRestPageRequest(configOrRequest)) {
    request = configOrRequest;
  } else {
    if (cursor === undefined || auth === undefined || transport === undefined) {
      throw new RestClientConfigurationError();
    }
    request = {
      ...options,
      config: configOrRequest,
      cursor,
      auth,
      transport,
    };
  }

  const config = parseRestClientConfig(request.config);
  const parsedCursor = parseCursor(request.cursor);
  const updatedAt = parseUpdatedAt(request.updatedAt);
  const url = buildRestPageUrl(config, parsedCursor, updatedAt);
  const headers = buildRestPageHeaders(config, request.auth, request);
  const random = request.random ?? Math.random;
  const sleep = request.sleep ?? defaultSleep;
  const now = request.now ?? Date.now;

  for (let attempt = 0; attempt < config.max_attempts; attempt += 1) {
    let response: RestTransportResponse;
    try {
      response = await request.transport.request({
        origin: config.base_origin,
        url: url.toString(),
        method: 'GET',
        headers,
        timeoutMs: config.request_timeout_ms,
        maxBodyBytes: REST_LIMITS.responseBodyBytes,
      });
    } catch (error) {
      const transportError = sanitizeTransportError(error);
      if (
        attempt + 1 < config.max_attempts &&
        isRetryableTransportError(transportError)
      ) {
        await sleep(calculateRestRetryDelayMs(undefined, attempt + 1, random));
        continue;
      }
      throw transportError;
    }

    if (response.status >= 200 && response.status < 300) {
      return {
        ...parseRestPage(config, response, parsedCursor),
        attempt_count: attempt + 1,
      };
    }

    const retryableStatus = RETRYABLE_STATUSES.has(response.status);
    if (retryableStatus && attempt + 1 < config.max_attempts) {
      await sleep(
        calculateRestRetryDelayMs(response, attempt + 1, random, now()),
      );
      continue;
    }
    throw new RestTransportHttpError(response.status);
  }

  throw new RestTransportNetworkError();
}
