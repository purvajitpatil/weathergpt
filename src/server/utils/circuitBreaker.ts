/**
 * WeatherGPT — Circuit Breaker.
 *
 * Protects external data providers from cascading failures. States:
 *   closed   → calls pass through; failures count toward threshold
 *   open     → calls fail fast without touching the network
 *   half-open → a limited trial call; success closes, failure re-opens
 *
 * Usage:
 *   const cb = new CircuitBreaker({ failureThreshold: 5, resetTimeoutMs: 60_000, successThreshold: 2 });
 *   const obs = await cb.execute(() => provider.getCurrent(loc));
 */

export type CircuitState = 'closed' | 'open' | 'half-open';

export interface CircuitBreakerOptions {
  /** Consecutive failures that flip the breaker to open. */
  failureThreshold: number;
  /** ms before an open breaker tries half-open again. */
  resetTimeoutMs: number;
  /** Consecutive successes in half-open needed to close. */
  successThreshold: number;
}

export class CircuitOpenError extends Error {
  constructor(public readonly provider: string, public readonly retryAfterMs: number) {
    super(`Circuit breaker OPEN for provider "${provider}" — retry after ${retryAfterMs}ms`);
    this.name = 'CircuitOpenError';
  }
}

export class CircuitBreaker {
  private state: CircuitState = 'closed';
  private failures = 0;
  private successes = 0;
  private lastFailureTime = 0;

  constructor(
    private readonly provider: string,
    private readonly opts: CircuitBreakerOptions
  ) {}

  /** Execute fn with circuit-breaker protection. */
  async execute<T>(fn: () => Promise<T>): Promise<T> {
    if (this.state === 'open') {
      const remaining = this.opts.resetTimeoutMs - (Date.now() - this.lastFailureTime);
      if (remaining <= 0) {
        this.state = 'half-open';
        this.successes = 0;
      } else {
        throw new CircuitOpenError(this.provider, remaining);
      }
    }

    try {
      const result = await fn();
      this.onSuccess();
      return result;
    } catch (err) {
      this.onFailure();
      throw err;
    }
  }

  private onSuccess() {
    this.failures = 0;
    if (this.state === 'half-open') {
      this.successes += 1;
      if (this.successes >= this.opts.successThreshold) {
        this.state = 'closed';
      }
    }
  }

  private onFailure() {
    this.failures += 1;
    this.lastFailureTime = Date.now();
    if (this.state === 'half-open' || this.failures >= this.opts.failureThreshold) {
      this.state = 'open';
    }
  }

  getState(): CircuitState {
    return this.state;
  }

  getFailureCount(): number {
    return this.failures;
  }

  /** Force the breaker open (e.g. after a provider health check fails). */
  forceOpen() {
    this.state = 'open';
    this.lastFailureTime = Date.now();
  }

  /** Force the breaker closed (e.g. after a successful health check). */
  forceClosed() {
    this.state = 'closed';
    this.failures = 0;
    this.successes = 0;
  }
}
