import {
  PinnedHttpsRestTransport,
  parseRestAllowedOrigins,
  RestTransportConfigurationError,
  type RestTransport,
} from './restTransport';

interface RestTransportRegistryGlobal {
  __docflowRestTransportForTests?: RestTransport;
}

const globalForRestTransport = globalThis as typeof globalThis &
  RestTransportRegistryGlobal;

export function setRestTransportForTests(transport: RestTransport): void {
  if (process.env.NODE_ENV === 'production') {
    throw new RestTransportConfigurationError();
  }
  if (
    !transport ||
    typeof transport.request !== 'function' ||
    transport instanceof PinnedHttpsRestTransport
  ) {
    throw new RestTransportConfigurationError();
  }
  globalForRestTransport.__docflowRestTransportForTests = transport;
}

export function resetRestTransportForTests(): void {
  delete globalForRestTransport.__docflowRestTransportForTests;
}

export function getRestTransport(): RestTransport {
  const override = globalForRestTransport.__docflowRestTransportForTests;
  if (override !== undefined && process.env.NODE_ENV !== 'production') {
    return override;
  }

  const allowedOriginsValue = process.env.DOCFLOW_REST_ALLOWED_ORIGINS?.trim();
  return new PinnedHttpsRestTransport({
    allowedOrigins:
      allowedOriginsValue !== undefined && allowedOriginsValue !== ''
        ? parseRestAllowedOrigins(allowedOriginsValue)
        : ['https://blocked.invalid'],
    externalEgressApproved: false,
  });
}
