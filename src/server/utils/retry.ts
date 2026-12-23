/**
 * WeatherGPT — Retry with exponential backoff.
 *
 * Wraps any async operation and retries on failure with exponentially
 * increasing delays. Only retries errors flagged as retryable (or all
 * errors when no retryable predicate is given).
 *
 * Usage:
 *   const data = await withRetry(() => fetch(url), {
 *     retries: 3,
 *     baseDelayMs: 500,
 *     maxDelayMs: 8000,
 *     backoffMultiplier: 2,
 *     retryable: (err) => err.status >= 500 || err.name === 'AbortError',
 *   });
 */

export interface RetryOptions {
  /** Max number of retry attempts (total calls = retries + 1). */
  retries: number;
  /** Initial delay in ms. */
  baseDelayMs: number;
  /** Cap on delay in ms. */
  maxDelayMs: number;
  /** Multiplier applied to delay after each retry. */
  backoffMultiplier: number;
  /** Return true to retry this error; false to rethrow immediately. */
  retryable?: (err: Error) => boolean;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class RetryExhaustedError extends Error {
  constructor(public readonly lastErr: Error, public readonly attempts: number) {
    super(`Retry exhausted after ${attempts} attempts: ${lastErr.message}`);
    this.name = 'RetryExhaustedError';
  }
}

export async function withRetry<T>(fn: () => Promise<T>, opts: RetryOptions): Promise<T> {
  let lastErr: Error | null = null;
  let delay = opts.baseDelayMs;
  let attempts = 0;

  for (let attempt = 0; attempt <= opts.retries; attempt++) {
    attempts += 1;
    try {
      return await fn();
    } catch (err) {
      lastErr = err as Error;
      if (attempt === opts.retries) break;
      if (opts.retryable && !opts.retryable(lastErr)) throw lastErr;
      await sleep(delay);
      delay = Math.min(delay * opts.backoffMultiplier, opts.maxDelayMs);
    }
  }

  throw new RetryExhaustedError(lastErr!, attempts);
}

/** Convenience: retry only network/5xx errors, never schema/auth errors. */
export function defaultRetryable(err: Error): boolean {
  const msg = err.message.toLowerCase();
  return (
    err.name === 'AbortError' ||
    msg.includes('timeout') ||
    msg.includes('econnreset') ||
    msg.includes('econnrefused') ||
    msg.includes('enotfound') ||
    msg.includes('502') ||
    msg.includes('503') ||
    msg.includes('504') ||
    msg.includes('429')
  );
}
