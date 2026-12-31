export interface RateLimitWindow {
  durationMs: number;
  maxAttempts: number;
}

const hourMs = 60 * 60 * 1000;

/**
 * A real poster rarely sends more than a couple of posts in an hour, while each accepted
 * post becomes public on GitHub and later costs an AI triage call. The hourly window stops
 * a burst that gets past Turnstile; the daily window stops a slow drip from one address.
 * Both are generous enough for a shared address (a family, an office NAT).
 */
export const rateLimitWindows: readonly RateLimitWindow[] = [
  { durationMs: hourMs, maxAttempts: 5 },
  { durationMs: 24 * hourMs, maxAttempts: 20 },
];

/** How far back attempts matter; older rows can be pruned. */
export function longestWindowMs(windows: readonly RateLimitWindow[]): number {
  return windows.reduce((longest, window) => Math.max(longest, window.durationMs), 0);
}

export type RateLimitDecision = { allowed: true } | { allowed: false; retryAfterSeconds: number };

/**
 * Pure decision over the earlier attempts from one address (epoch ms, any order).
 * Allowed when every window still has room for one more attempt.
 */
export function decideRateLimit(
  attempts: readonly number[],
  nowMs: number,
  windows: readonly RateLimitWindow[] = rateLimitWindows,
): RateLimitDecision {
  let retryAtMs = 0;
  for (const window of windows) {
    const inWindow = attempts
      .filter((at) => nowMs - window.durationMs < at && at <= nowMs)
      .sort((a, b) => a - b);
    if (inWindow.length < window.maxAttempts) continue;
    // Room opens once enough of the oldest attempts have aged out of the window.
    const unblocking = inWindow[inWindow.length - window.maxAttempts] ?? nowMs;
    retryAtMs = Math.max(retryAtMs, unblocking + window.durationMs);
  }
  if (retryAtMs === 0) return { allowed: true };
  return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((retryAtMs - nowMs) / 1000)) };
}
