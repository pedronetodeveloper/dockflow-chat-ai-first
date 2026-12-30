import { describe, expect, it, vi } from 'vitest';
import {
  PinnedHttpsRestTransport,
  RestTransportBlockedError,
  RestTransportConfigurationError,
  RestTransportSsrfError,
  isRestAddressPublic,
  parseRestAllowedOrigins,
  type RestResolveLookup,
  type RestTransportRequest,
} from '@/lib/integrations/restTransport';

const ALLOWED_ORIGIN = 'https://api.example.com';
const OTHER_ORIGIN = 'https://other.example.com';

function makeTransportRequest(origin: string): RestTransportRequest {
  return {
    origin,
    url: `${origin}/v1/talents`,
    method: 'GET',
    headers: { Accept: 'application/json' },
    timeoutMs: 1_000,
  };
}

function expectConfigurationError(action: () => unknown): void {
  let thrown: unknown;
  try {
    action();
  } catch (error) {
    thrown = error;
  }

  expect(thrown).toBeInstanceOf(RestTransportConfigurationError);
  expect((thrown as RestTransportConfigurationError).code).toBe('configuration');
}

describe('REST transport origin allowlist', () => {
  it('accepts exact canonical HTTPS origins, including an explicit non-default port', () => {
    const origins = [
      'https://api.example.com',
      'https://api.example.com:8443',
      'https://[2606:4700:4700::1111]',
    ];

    expect(parseRestAllowedOrigins(JSON.stringify(origins))).toEqual(origins);
  });

  it('rejects malformed JSON, empty lists, non-lists, and duplicate origins', () => {
    for (const raw of ['', '   ', '[', 'null', '{}', '[]']) {
      expectConfigurationError(() => parseRestAllowedOrigins(raw));
    }

    expectConfigurationError(() =>
      parseRestAllowedOrigins(
        JSON.stringify([ALLOWED_ORIGIN, 'https://api.example.com']),
      ),
    );
  });

  it('rejects origins that are not exact canonical HTTPS origins', () => {
    const invalidOrigins = [
      'http://api.example.com',
      'https://*.example.com',
      'https://api.example.com/',
      'https://api.example.com/v1/talents',
      'https://api.example.com?token=secret',
      'https://api.example.com#fragment',
      'https://user:secret@api.example.com',
      'https://%61pi.example.com',
      'https://api.example.com.',
      'https://m\u00fcnich.example.com',
      'https://API.example.com',
      'https://api.example.com:443',
    ];

    for (const origin of invalidOrigins) {
      expectConfigurationError(() =>
        parseRestAllowedOrigins(JSON.stringify([origin])),
      );
    }
  });
});

describe('REST transport public address policy', () => {
  it('accepts representative public IPv4 and IPv6 addresses', () => {
    expect(isRestAddressPublic('8.8.8.8')).toBe(true);
    expect(isRestAddressPublic('2606:4700:4700::1111')).toBe(true);
  });

  it('rejects blocked and special-use IPv4 ranges', () => {
    const privateOrReserved = [
      '0.1.2.3',
      '10.0.0.1',
      '100.64.0.1',
      '127.0.0.1',
      '169.254.1.1',
      '172.16.0.1',
      '192.0.0.1',
      '192.0.2.1',
      '192.88.99.1',
      '192.168.0.1',
      '198.18.0.1',
      '198.51.100.1',
      '203.0.113.1',
      '224.0.0.1',
      '240.0.0.1',
      '168.63.129.16',
      '100.100.100.200',
    ];

    for (const address of privateOrReserved) {
      expect(isRestAddressPublic(address), address).toBe(false);
    }
  });

  it('rejects decimal and alternate IPv4 literals', () => {
    for (const address of [
      '2130706433',
      '0x7f000001',
      '017700000001',
      '127.1',
    ]) {
      expect(isRestAddressPublic(address), address).toBe(false);
    }
  });

  it('rejects non-public, mapped, zoned, and malformed IPv6 addresses', () => {
    const invalidAddresses = [
      '::',
      '::1',
      'fc00::1',
      'fe80::1',
      'ff00::1',
      '::ffff:8.8.8.8',
      '::ffff:127.0.0.1',
      '2001:db8::1',
      'fe80::1%eth0',
      '2001:db8:::1',
      'not-an-ip-address',
    ];

    for (const address of invalidAddresses) {
      expect(isRestAddressPublic(address), address).toBe(false);
    }
  });
});

describe('PinnedHttpsRestTransport preflight order', () => {
  it('blocks an unapproved request before DNS, including an origin mismatch', async () => {
    const resolveLookup = vi.fn<RestResolveLookup>(async () => [
      { address: '8.8.8.8', family: 4 },
    ]);
    const transport = new PinnedHttpsRestTransport({
      allowedOrigins: [ALLOWED_ORIGIN],
      externalEgressApproved: false,
      resolveLookup,
    });

    await expect(transport.request(makeTransportRequest(ALLOWED_ORIGIN))).rejects.toBeInstanceOf(
      RestTransportBlockedError,
    );
    await expect(transport.request(makeTransportRequest(OTHER_ORIGIN))).rejects.toBeInstanceOf(
      RestTransportBlockedError,
    );
    expect(resolveLookup).not.toHaveBeenCalled();
  });

  it('rejects an exact allowlist mismatch before DNS once egress is approved', async () => {
    const resolveLookup = vi.fn<RestResolveLookup>(async () => [
      { address: '8.8.8.8', family: 4 },
    ]);
    const transport = new PinnedHttpsRestTransport({
      allowedOrigins: [ALLOWED_ORIGIN],
      externalEgressApproved: true,
      resolveLookup,
    });

    await expect(transport.request(makeTransportRequest(OTHER_ORIGIN))).rejects.toBeInstanceOf(
      RestTransportSsrfError,
    );
    expect(resolveLookup).not.toHaveBeenCalled();
  });
});
