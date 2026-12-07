import { Context, Data, Effect, Layer, Ref } from "effect";

export type RateLimitTier = "general" | "expensive";

export const DEFAULT_GENERAL_MAX = 60;
export const DEFAULT_EXPENSIVE_MAX = 12;
export const DEFAULT_WINDOW_MS = 60_000;
const MAX_TRACKED_KEYS = 4_096;

export interface RateLimiterOptions {
  readonly generalMax?: number;
  readonly expensiveMax?: number;
  readonly windowMs?: number;
}

export class RateLimitExceededError extends Data.TaggedError("RateLimitExceededError")<{
  readonly tier: RateLimitTier;
  readonly clientIp: string;
  readonly limit: number;
  readonly windowMs: number;
  readonly retryAfterSeconds: number;
  readonly message: string;
}> {}

export interface RateLimiterShape {
  readonly check: (
    tier: RateLimitTier,
    clientIp: string,
  ) => Effect.Effect<void, RateLimitExceededError>;
}

/**
 * Extracts a bounded client IP token from x-forwarded-for (first entry) or falls back to "local".
 */
export function extractClientIp(
  headers: Readonly<Record<string, string | undefined>>,
): string {
  const xff = headers["x-forwarded-for"] ?? headers["X-Forwarded-For"];
  if (typeof xff === "string" && xff.trim().length > 0) {
    const first = xff.split(",")[0]?.trim() ?? "";
    if (first.length > 0) {
      return first.slice(0, 64);
    }
  }
  const realIp = headers["x-real-ip"] ?? headers["X-Real-Ip"];
  if (typeof realIp === "string" && realIp.trim().length > 0) {
    return realIp.trim().slice(0, 64);
  }
  return "local";
}

export class RateLimiter extends Context.Service<RateLimiter, RateLimiterShape>()(
  "@trueliq/api/RateLimiter",
) {
  static makeLayer(options?: RateLimiterOptions): Layer.Layer<RateLimiter> {
    const generalMax = Math.max(1, Math.trunc(options?.generalMax ?? DEFAULT_GENERAL_MAX));
    const expensiveMax = Math.max(1, Math.trunc(options?.expensiveMax ?? DEFAULT_EXPENSIVE_MAX));
    const windowMs = Math.max(100, Math.trunc(options?.windowMs ?? DEFAULT_WINDOW_MS));

    return Layer.effect(
      RateLimiter,
      Effect.gen(function* () {
        const bucketsRef = yield* Ref.make(new Map<string, number[]>());

        const check: RateLimiterShape["check"] = (tier, rawClientIp) =>
          Effect.gen(function* () {
            const clientIp = rawClientIp.trim().length > 0 ? rawClientIp.trim().slice(0, 64) : "local";
            const limit = tier === "expensive" ? expensiveMax : generalMax;
            const key = `${tier}:${clientIp}`;
            const now = Date.now();
            const cutoff = now - windowMs;

            type CheckOutcome =
              | { readonly allowed: true }
              | { readonly allowed: false; readonly retryAfterSeconds: number };

            const outcome = yield* Ref.modify(
              bucketsRef,
              (prev): readonly [CheckOutcome, Map<string, number[]>] => {
              const next = new Map(prev);

              if (next.size >= MAX_TRACKED_KEYS) {
                for (const [k, stamps] of next) {
                  const kept = stamps.filter((ts) => ts > cutoff);
                  if (kept.length === 0) {
                    next.delete(k);
                  } else {
                    next.set(k, kept);
                  }
                }
                while (next.size >= MAX_TRACKED_KEYS) {
                  const oldestKey = next.keys().next().value;
                  if (oldestKey === undefined) break;
                  next.delete(oldestKey);
                }
              }

              const existing = next.get(key) ?? [];
              const active = existing.filter((ts) => ts > cutoff);

              if (active.length >= limit) {
                const oldestInWindow = active[0] ?? now;
                const retryAfterMs = Math.max(1_000, oldestInWindow + windowMs - now);
                const retryAfterSeconds = Math.max(1, Math.ceil(retryAfterMs / 1_000));
                next.set(key, active);
                return [
                  { allowed: false as const, retryAfterSeconds },
                  next,
                ] as const;
              }

              active.push(now);
              next.delete(key);
              next.set(key, active);
              return [{ allowed: true as const }, next] as const;
            });

            if (!outcome.allowed) {
              return yield* Effect.fail(
                new RateLimitExceededError({
                  tier,
                  clientIp,
                  limit,
                  windowMs,
                  retryAfterSeconds: outcome.retryAfterSeconds,
                  message: `Rate limit exceeded for ${tier} tier (${limit} requests per ${Math.round(windowMs / 1000)}s). Retry after ${outcome.retryAfterSeconds}s.`,
                }),
              );
            }
          });

        return RateLimiter.of({ check });
      }),
    );
  }

  static readonly layer: Layer.Layer<RateLimiter> = RateLimiter.makeLayer();
}
