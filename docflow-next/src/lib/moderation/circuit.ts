export class ModerationTimeoutError extends Error {
  constructor(message = 'moderation timeout') {
    super(message);
    this.name = 'ModerationTimeoutError';
  }
}

export class CircuitBreaker {
  private readonly maxFailures: number;
  private readonly windowMs: number;
  private failures: number[] = [];
  private openedAt: number | null = null;

  constructor(maxFailures = 5, windowSeconds = 30) {
    this.maxFailures = Math.max(1, Math.floor(maxFailures));
    this.windowMs = Math.max(1000, windowSeconds * 1000);
  }

  isOpen(now = Date.now()): boolean {
    if (this.openedAt === null) return false;
    if (now - this.openedAt >= this.windowMs) {
      this.openedAt = null;
      this.failures = [];
      return false;
    }
    return true;
  }

  recordSuccess(): void {
    this.failures = [];
    this.openedAt = null;
  }

  recordFailure(now = Date.now()): void {
    this.failures = this.failures.filter((stamp) => now - stamp <= this.windowMs);
    this.failures.push(now);
    if (this.failures.length >= this.maxFailures) {
      this.openedAt = now;
    }
  }
}

export async function withTimeout<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new ModerationTimeoutError()), Math.max(1, timeoutMs));
  try {
    return await Promise.race([
      fn(controller.signal),
      new Promise<never>((_, reject) => {
        controller.signal.addEventListener(
          'abort',
          () => reject(new ModerationTimeoutError()),
          { once: true },
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
