import { BlockList, isIP } from 'node:net';
import { lookup as dnsLookup } from 'node:dns/promises';
import {
  request as httpsRequest,
  type RequestOptions as HttpsRequestOptions,
} from 'node:https';
import { REST_LIMITS, RestHttpsOriginSchema } from './restSchemas';

export type RestTransportKind = 'pinned_https';

export interface RestTransportRequest {
  origin: string;
  url: string;
  method: 'GET';
  headers: Record<string, string>;
  timeoutMs: number;
  maxBodyBytes?: number;
}

export interface RestTransportResponse {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

export interface RestTransport {
  request(input: RestTransportRequest): Promise<RestTransportResponse>;
}

export type RestTransportErrorCode =
  | 'blocked'
  | 'ssrf'
  | 'timeout'
  | 'redirect'
  | 'http'
  | 'body_size'
  | 'content_type'
  | 'content_encoding'
  | 'network'
  | 'configuration';

export class RestTransportError extends Error {
  constructor(
    readonly code: RestTransportErrorCode,
    message: string,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class RestTransportBlockedError extends RestTransportError {
  constructor() {
    super('blocked', 'External REST egress is blocked.');
  }
}

export class RestTransportSsrfError extends RestTransportError {
  constructor() {
    super('ssrf', 'The REST destination is not permitted.');
  }
}

export class RestTransportTimeoutError extends RestTransportError {
  constructor() {
    super('timeout', 'The REST request timed out.');
  }
}

export class RestTransportRedirectError extends RestTransportError {
  constructor() {
    super('redirect', 'REST redirects are not permitted.');
  }
}

export class RestTransportHttpError extends RestTransportError {
  constructor(readonly status: number) {
    super('http', `The REST request failed with HTTP status ${status}.`);
  }
}

export class RestTransportBodySizeError extends RestTransportError {
  constructor() {
    super('body_size', 'The REST response body exceeds the permitted size.');
  }
}

export class RestTransportContentTypeError extends RestTransportError {
  constructor() {
    super('content_type', 'The REST response content type is not supported.');
  }
}

export class RestTransportContentEncodingError extends RestTransportError {
  constructor() {
    super('content_encoding', 'Encoded REST responses are not permitted.');
  }
}

export class RestTransportNetworkError extends RestTransportError {
  constructor() {
    super('network', 'The REST network request failed.');
  }
}

export class RestTransportConfigurationError extends RestTransportError {
  constructor() {
    super('configuration', 'The REST transport configuration is invalid.');
  }
}

export const RestBlockedError = RestTransportBlockedError;
export const RestSsrfError = RestTransportSsrfError;
export const RestTimeoutError = RestTransportTimeoutError;
export const RestRedirectError = RestTransportRedirectError;
export const RestHttpError = RestTransportHttpError;
export const RestBodySizeError = RestTransportBodySizeError;
export const RestContentTypeError = RestTransportContentTypeError;
export const RestContentEncodingError = RestTransportContentEncodingError;
export const RestNetworkError = RestTransportNetworkError;
export const RestConfigurationError = RestTransportConfigurationError;

export interface RestLookupAddress {
  address: string;
  family: number;
}

export type RestResolveLookup = (
  hostname: string,
  options: { all: true; verbatim: true },
) => Promise<readonly RestLookupAddress[]>;

export type RestHttpsRequest = typeof httpsRequest;

export interface PinnedHttpsRestTransportOptions {
  allowedOrigins?: string[];
  externalEgressApproved?: boolean;
  resolveLookup?: RestResolveLookup;
  lookup?: RestResolveLookup;
  requestFn?: RestHttpsRequest;
  requestHttps?: RestHttpsRequest;
}

const FORBIDDEN_TRANSPORT_HEADERS = new Set([
  'connection',
  'content-length',
  'cookie',
  'expect',
  'forwarded',
  'host',
  'proxy',
  'proxy-authorization',
  'set-cookie',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'x-real-ip',
]);
const HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const RESPONSE_HEADERS_TO_OMIT = new Set(['location', 'set-cookie']);

const REST_ADDRESS_BLOCKLIST = new BlockList();

function blockIpv4(network: string, prefix: number): void {
  REST_ADDRESS_BLOCKLIST.addSubnet(network, prefix, 'ipv4');
}

function blockIpv6(network: string, prefix: number): void {
  REST_ADDRESS_BLOCKLIST.addSubnet(network, prefix, 'ipv6');
}

for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.31.196.0', 24],
  ['192.52.193.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['192.175.48.0', 24],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blockIpv4(network, prefix);
}

REST_ADDRESS_BLOCKLIST.addAddress('168.63.129.16', 'ipv4');
REST_ADDRESS_BLOCKLIST.addAddress('100.100.100.200', 'ipv4');

for (const [network, prefix] of [
  ['::', 96],
  ['::ffff:0:0', 96],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001::', 32],
  ['2001:2::', 48],
  ['2001:10::', 28],
  ['2001:20::', 28],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3ffe::', 16],
  ['3fff::', 20],
  ['5f00::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const) {
  blockIpv6(network, prefix);
}

function parseRestOriginList(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new RestTransportConfigurationError();
  }

  const origins: string[] = [];
  const seen = new Set<string>();
  for (const candidate of value) {
    const parsed = RestHttpsOriginSchema.safeParse(candidate);
    if (!parsed.success || seen.has(parsed.data)) {
      throw new RestTransportConfigurationError();
    }
    seen.add(parsed.data);
    origins.push(parsed.data);
  }
  return origins;
}

export function parseRestAllowedOrigins(envValue?: string): string[] {
  const raw = envValue ?? process.env.DOCFLOW_REST_ALLOWED_ORIGINS;
  if (raw === undefined || raw.trim() === '') {
    throw new RestTransportConfigurationError();
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new RestTransportConfigurationError();
  }
  return parseRestOriginList(parsed);
}

export function isRestAddressPublic(address: string): boolean {
  if (typeof address !== 'string' || address.length === 0 || address.includes('%')) {
    return false;
  }

  const family = isIP(address);
  if (family === 4) {
    const octets = address.split('.').map((part) => Number(part));
    if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
      return false;
    }

    if (
      octets[0] === 0 ||
      octets[0] === 10 ||
      (octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127) ||
      octets[0] === 127 ||
      (octets[0] === 169 && octets[1] === 254) ||
      (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
      (octets[0] === 192 && octets[1] === 168) ||
      (octets[0] === 192 && (octets[1] === 0 || octets[1] === 31 && octets[2] === 196 || octets[1] === 52 && octets[2] === 193 || octets[1] === 88 && octets[2] === 99 || octets[1] === 175 && octets[2] === 48)) ||
      (octets[0] === 198 && (octets[1] === 18 || octets[1] === 19 || octets[1] === 51 && octets[2] === 100)) ||
      (octets[0] === 168 && octets[1] === 63 && octets[2] === 129 && octets[3] === 16) ||
      (octets[0] === 100 && octets[1] === 100 && octets[2] === 100 && octets[3] === 200) ||
      (octets[0] === 192 && octets[1] === 0 && octets[2] === 2) ||
      (octets[0] === 203 && octets[1] === 0 && octets[2] === 113) ||
      octets[0] >= 224
    ) {
      return false;
    }

    return true;
  }

  if (family === 6) {
    try {
      return !REST_ADDRESS_BLOCKLIST.check(address, 'ipv6');
    } catch {
      return false;
    }
  }

  return false;
}

function isForbiddenTransportHeader(name: string): boolean {
  const normalized = name.toLowerCase();
  return (
    FORBIDDEN_TRANSPORT_HEADERS.has(normalized) ||
    normalized.startsWith('proxy-') ||
    normalized === 'x-forwarded' ||
    normalized.startsWith('x-forwarded-')
  );
}

function validateTransportHeaders(headers: Record<string, string>): Record<string, string> {
  if (headers === null || typeof headers !== 'object' || Array.isArray(headers)) {
    throw new RestTransportConfigurationError();
  }

  const validated: Record<string, string> = {};
  const seen = new Set<string>();
  for (const [name, value] of Object.entries(headers)) {
    const normalized = name.toLowerCase();
    if (
      !HEADER_NAME_PATTERN.test(name) ||
      isForbiddenTransportHeader(name) ||
      seen.has(normalized) ||
      typeof value !== 'string' ||
      value.length === 0 ||
      value.length > REST_LIMITS.maxSecretLength + 32 ||
      /[\u0000-\u001f\u007f]/.test(value)
    ) {
      throw new RestTransportConfigurationError();
    }
    seen.add(normalized);
    validated[name] = value;
  }
  return validated;
}

function validateTimeoutMs(timeoutMs: number): number {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > REST_LIMITS.requestTimeoutMs) {
    throw new RestTransportConfigurationError();
  }
  return timeoutMs;
}

function validateBodyCap(maxBodyBytes: number | undefined): number {
  const resolved = maxBodyBytes ?? REST_LIMITS.responseBodyBytes;
  if (
    !Number.isInteger(resolved) ||
    resolved < 1 ||
    resolved > REST_LIMITS.responseBodyBytes
  ) {
    throw new RestTransportConfigurationError();
  }
  return resolved;
}

function validateRestRequest(input: RestTransportRequest): {
  url: URL;
  timeoutMs: number;
  maxBodyBytes: number;
  headers: Record<string, string>;
} {
  if (input.method !== 'GET') {
    throw new RestTransportConfigurationError();
  }

  const origin = RestHttpsOriginSchema.safeParse(input.origin);
  if (!origin.success) {
    throw new RestTransportConfigurationError();
  }

  if (
    typeof input.url !== 'string' ||
    input.url.length === 0 ||
    input.url !== input.url.trim() ||
    /[\u0000-\u0020\u007f\\]/.test(input.url) ||
    !input.url.startsWith(`${input.origin}/`)
  ) {
    throw new RestTransportSsrfError();
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(input.url);
  } catch {
    throw new RestTransportSsrfError();
  }

  if (
    parsedUrl.protocol !== 'https:' ||
    parsedUrl.origin !== input.origin ||
    parsedUrl.username !== '' ||
    parsedUrl.password !== '' ||
    parsedUrl.hash !== '' ||
    parsedUrl.pathname.startsWith('//')
  ) {
    throw new RestTransportSsrfError();
  }

  return {
    url: parsedUrl,
    timeoutMs: validateTimeoutMs(input.timeoutMs),
    maxBodyBytes: validateBodyCap(input.maxBodyBytes),
    headers: validateTransportHeaders(input.headers),
  };
}

function isJsonContentType(value: string): boolean {
  const mediaType = value.split(';', 1)[0]?.trim().toLowerCase();
  return (
    mediaType === 'application/json' ||
    (mediaType?.includes('/') === true && mediaType.endsWith('+json'))
  );
}

function readIncomingHeader(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | string[] | undefined {
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === name) {
      return headers[key];
    }
  }
  return undefined;
}

function normalizeResponseHeaders(
  headers: Record<string, string | string[] | undefined>,
): Record<string, string> {
  const normalized: Record<string, string> = {};
  for (const name of Object.keys(headers)) {
    const lowerName = name.toLowerCase();
    if (RESPONSE_HEADERS_TO_OMIT.has(lowerName)) {
      continue;
    }
    const value = headers[name];
    if (Array.isArray(value)) {
      normalized[lowerName] = value.join(', ');
    } else if (value !== undefined) {
      normalized[lowerName] = value;
    }
  }
  return normalized;
}

function validateResponseHeaders(
  headers: Record<string, string | string[] | undefined>,
  maxBodyBytes: number,
): Record<string, string> {
  const contentEncoding = readIncomingHeader(headers, 'content-encoding');
  if (contentEncoding !== undefined) {
    throw new RestTransportContentEncodingError();
  }

  const contentType = readIncomingHeader(headers, 'content-type');
  if (typeof contentType !== 'string' || !isJsonContentType(contentType)) {
    throw new RestTransportContentTypeError();
  }

  const contentLength = readIncomingHeader(headers, 'content-length');
  if (contentLength !== undefined) {
    if (
      typeof contentLength !== 'string' ||
      !/^\d+$/.test(contentLength) ||
      !Number.isSafeInteger(Number(contentLength))
    ) {
      throw new RestTransportNetworkError();
    }
    if (Number(contentLength) > maxBodyBytes) {
      throw new RestTransportBodySizeError();
    }
  }

  return normalizeResponseHeaders(headers);
}

const defaultResolveLookup: RestResolveLookup = async (hostname, options) =>
  dnsLookup(hostname, options);

function pinnedRequestLookup(
  hostname: string,
  selected: RestLookupAddress,
): NonNullable<HttpsRequestOptions['lookup']> {
  return (_requestedHostname, options, callback) => {
    if (_requestedHostname.toLowerCase() !== hostname.toLowerCase()) {
      callback(new RestTransportSsrfError(), '', 0);
      return;
    }

    if (options.all === true) {
      callback(null, [{ address: selected.address, family: selected.family }]);
      return;
    }
    callback(null, selected.address, selected.family);
  };
}

export class PinnedHttpsRestTransport implements RestTransport {
  readonly kind: RestTransportKind = 'pinned_https';
  private readonly allowedOrigins: ReadonlySet<string>;
  private readonly externalEgressApproved: boolean;
  private readonly resolveLookup: RestResolveLookup;
  private readonly requestHttps: RestHttpsRequest;

  constructor(options: PinnedHttpsRestTransportOptions = {}) {
    this.allowedOrigins = new Set(
      options.allowedOrigins === undefined
        ? parseRestAllowedOrigins()
        : parseRestOriginList(options.allowedOrigins),
    );
    this.externalEgressApproved = options.externalEgressApproved === true;
    this.resolveLookup =
      options.resolveLookup ?? options.lookup ?? defaultResolveLookup;
    this.requestHttps = options.requestFn ?? options.requestHttps ?? httpsRequest;
  }

  async request(input: RestTransportRequest): Promise<RestTransportResponse> {
    if (!this.externalEgressApproved) {
      throw new RestTransportBlockedError();
    }

    const validated = validateRestRequest(input);
    if (!this.allowedOrigins.has(input.origin)) {
      throw new RestTransportSsrfError();
    }

    const controller = new AbortController();
    let timedOut = false;
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timeoutHandle = setTimeout(() => {
        timedOut = true;
        controller.abort();
        reject(new RestTransportTimeoutError());
      }, validated.timeoutMs);
    });

    try {
      return await Promise.race([
        this.performPinnedRequest(validated.url, validated, controller.signal),
        deadline,
      ]);
    } catch (error) {
      if (timedOut || (controller.signal.aborted && !(error instanceof RestTransportError))) {
        throw new RestTransportTimeoutError();
      }
      if (error instanceof RestTransportError) {
        throw error;
      }
      throw new RestTransportNetworkError();
    } finally {
      if (timeoutHandle !== undefined) {
        clearTimeout(timeoutHandle);
      }
    }
  }

  private async performPinnedRequest(
    url: URL,
    request: {
      timeoutMs: number;
      maxBodyBytes: number;
      headers: Record<string, string>;
    },
    signal: AbortSignal,
  ): Promise<RestTransportResponse> {
    let addresses: readonly RestLookupAddress[];
    try {
      addresses = await this.resolveLookup(url.hostname, {
        all: true,
        verbatim: true,
      });
    } catch {
      if (signal.aborted) {
        throw new RestTransportTimeoutError();
      }
      throw new RestTransportNetworkError();
    }

    if (signal.aborted) {
      throw new RestTransportTimeoutError();
    }
    if (!Array.isArray(addresses) || addresses.length === 0) {
      throw new RestTransportNetworkError();
    }

    for (const address of addresses) {
      const detectedFamily = isIP(address.address);
      if (
        detectedFamily === 0 ||
        address.family !== detectedFamily ||
        !isRestAddressPublic(address.address)
      ) {
        throw new RestTransportSsrfError();
      }
    }

    const selectedAddress = addresses[0];
    if (selectedAddress === undefined) {
      throw new RestTransportNetworkError();
    }

    return new Promise<RestTransportResponse>((resolve, reject) => {
      let settled = false;
      const rejectOnce = (error: RestTransportError): void => {
        if (!settled) {
          settled = true;
          reject(error);
        }
      };
      const resolveOnce = (response: RestTransportResponse): void => {
        if (!settled) {
          settled = true;
          resolve(response);
        }
      };

      const requestOptions: HttpsRequestOptions = {
        method: 'GET',
        agent: false,
        headers: request.headers,
        hostname: url.hostname,
        port: url.port === '' ? 443 : Number(url.port),
        path: `${url.pathname}${url.search}`,
        protocol: 'https:',
        servername: url.hostname,
        rejectUnauthorized: true,
        lookup: pinnedRequestLookup(url.hostname, selectedAddress),
        signal,
      };

      let outgoing;
      try {
        outgoing = this.requestHttps(url, requestOptions, (response) => {
          const status = response.statusCode;
          if (status === undefined || status < 100 || status > 599) {
            response.destroy();
            rejectOnce(new RestTransportHttpError(status ?? 0));
            return;
          }
          if (status >= 300 && status < 400) {
            response.destroy();
            rejectOnce(new RestTransportRedirectError());
            return;
          }

          let responseHeaders: Record<string, string>;
          try {
            responseHeaders = validateResponseHeaders(
              response.headers,
              request.maxBodyBytes,
            );
          } catch (error) {
            response.destroy();
            if (error instanceof RestTransportError) {
              rejectOnce(error);
            } else {
              rejectOnce(new RestTransportNetworkError());
            }
            return;
          }

          const chunks: Buffer[] = [];
          let bodyLength = 0;
          response.on('data', (chunk: Buffer | string) => {
            if (settled) {
              return;
            }
            const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            bodyLength += buffer.length;
            if (bodyLength > request.maxBodyBytes) {
              response.destroy();
              rejectOnce(new RestTransportBodySizeError());
              return;
            }
            chunks.push(buffer);
          });
          response.once('aborted', () => {
            if (signal.aborted) {
              rejectOnce(new RestTransportTimeoutError());
            } else {
              rejectOnce(new RestTransportNetworkError());
            }
          });
          response.once('error', () => {
            rejectOnce(new RestTransportNetworkError());
          });
          response.once('end', () => {
            if (!settled) {
              resolveOnce({
                status,
                headers: responseHeaders,
                body: Buffer.concat(chunks, bodyLength),
              });
            }
          });
        });
      } catch {
        rejectOnce(new RestTransportNetworkError());
        return;
      }

      outgoing.once('error', () => {
        if (signal.aborted) {
          rejectOnce(new RestTransportTimeoutError());
        } else {
          rejectOnce(new RestTransportNetworkError());
        }
      });
      outgoing.end();
    });
  }
}
