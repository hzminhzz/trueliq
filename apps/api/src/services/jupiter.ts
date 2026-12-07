import { Cache, Context, Data, Duration, Effect, Exit, Layer, Redacted, Ref, Semaphore } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { AppConfig } from "../config.ts";

export class JupiterNoRoutesError extends Data.TaggedError("JupiterNoRoutesError")<{
  readonly inputMint: string;
  readonly outputMint: string;
  readonly amountRaw: string;
  readonly status?: number;
  readonly message: string;
}> {}

export class JupiterRateLimitError extends Data.TaggedError("JupiterRateLimitError")<{
  readonly endpoint: string;
  readonly status: number;
  readonly attempts: number;
  readonly message: string;
}> {}

export class JupiterRequestError extends Data.TaggedError("JupiterRequestError")<{
  readonly endpoint: string;
  readonly status?: number;
  readonly message: string;
  readonly cause?: unknown;
}> {}

export type JupiterError = JupiterNoRoutesError | JupiterRateLimitError | JupiterRequestError;

export interface JupiterRoutePlanLeg {
  readonly swapInfo?: {
    readonly ammKey?: string;
    readonly label?: string;
    readonly inputMint?: string;
    readonly outputMint?: string;
    readonly inAmount?: string;
    readonly outAmount?: string;
    readonly feeAmount?: string;
    readonly feeMint?: string;
  };
  readonly percent?: number;
  readonly [key: string]: unknown;
}

export interface JupiterQuoteResponse {
  readonly inputMint: string;
  readonly inAmount: string;
  readonly outputMint: string;
  readonly outAmount: string;
  readonly otherAmountThreshold?: string;
  readonly swapMode?: string;
  readonly slippageBps?: number;
  readonly priceImpactPct?: string;
  readonly routePlan?: ReadonlyArray<JupiterRoutePlanLeg>;
  readonly contextSlot?: number;
  readonly timeTaken?: number;
  readonly error?: string;
  readonly errorCode?: string;
  readonly [key: string]: unknown;
}

export interface JupiterQuoteParams {
  readonly inputMint: string;
  readonly outputMint: string;
  readonly amountRaw: bigint | string;
  readonly slippageBps?: number;
  readonly bypassCache?: boolean;
}

export interface JupiterBuildSwapParams {
  readonly quoteResponse: JupiterQuoteResponse;
  readonly userPublicKey: string;
}

export interface JupiterSwapResult {
  readonly swapTransaction: string;
  readonly lastValidBlockHeight: number;
}

export interface JupiterClientShape {
  readonly quote: (
    params: JupiterQuoteParams,
  ) => Effect.Effect<JupiterQuoteResponse, JupiterError>;
  readonly buildSwap: (
    params: JupiterBuildSwapParams,
  ) => Effect.Effect<JupiterSwapResult, JupiterRateLimitError | JupiterRequestError>;
}

interface RawSwapResponse {
  readonly swapTransaction?: unknown;
  readonly lastValidBlockHeight?: unknown;
}

const MAX_429_RETRIES = 3;
const QUOTE_CACHE_CAPACITY = 512;
const DEFAULT_SLIPPAGE_BPS = 100;

function isNoRoutesResponse(status: number, bodyText: string): boolean {
  const lower = bodyText.toLowerCase();
  return (
    status === 400 ||
    status === 404 ||
    lower.includes("no_routes") ||
    lower.includes("could not find any route") ||
    lower.includes("could_not_find_any_route") ||
    lower.includes("not tradable") ||
    lower.includes("token_not_tradable")
  );
}

function compute429BackoffMs(attempt: number, retryAfterHeader: string | undefined): number {
  const retryAfterSec = retryAfterHeader !== undefined ? Number(retryAfterHeader) : 0;
  const retryAfterMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0 ? retryAfterSec * 1000 : 0;
  const exponentialMs = Math.min(16_000, 1500 * 2 ** attempt);
  const jitterMs = Math.floor(Math.random() * 250);
  return Math.max(retryAfterMs, exponentialMs + jitterMs);
}

export class JupiterClient extends Context.Service<JupiterClient, JupiterClientShape>()(
  "@trueliq/api/JupiterClient",
) {
  static readonly layerFromHttpClient: Layer.Layer<
    JupiterClient,
    never,
    AppConfig | HttpClient.HttpClient
  > = Layer.effect(
    JupiterClient,
    Effect.gen(function* () {
      const cfg = yield* AppConfig;
      const httpClient = yield* HttpClient.HttpClient;
      const semaphore = yield* Semaphore.make(1);
      const nextAllowedAtRef = yield* Ref.make(0);

      const baseUrl = cfg.jupiterApiBaseUrl.replace(/\/+$/, "");
      const minSpacingMs = cfg.jupiterMinSpacingMs;
      const jupiterApiKey = cfg.jupiterApiKey;

      const withOptionalApiKey = (req: HttpClientRequest.HttpClientRequest) => {
        if (jupiterApiKey === undefined) {
          return req;
        }
        const key = Redacted.value(jupiterApiKey).trim();
        return key.length > 0 ? HttpClientRequest.setHeader(req, "x-api-key", key) : req;
      };

      const executePaced = (
        endpoint: string,
        buildRequest: () => HttpClientRequest.HttpClientRequest,
      ): Effect.Effect<
        { readonly status: number; readonly text: string },
        JupiterRateLimitError | JupiterRequestError
      > =>
        Effect.gen(function* () {
          for (let attempt = 0; attempt <= MAX_429_RETRIES; attempt++) {
            const response = yield* semaphore.withPermits(1)(
              Effect.gen(function* () {
                const now = Date.now();
                const waitMs = yield* Ref.modify(nextAllowedAtRef, (nextAllowedAt) => {
                  const delay = Math.max(0, nextAllowedAt - now);
                  const scheduledNext = Math.max(now, nextAllowedAt) + minSpacingMs;
                  return [delay, scheduledNext] as const;
                });
                if (waitMs > 0) {
                  yield* Effect.sleep(Duration.millis(waitMs));
                }

                const req = withOptionalApiKey(
                  HttpClientRequest.acceptJson(buildRequest()),
                );

                const res = yield* httpClient.execute(req).pipe(
                  Effect.mapError(
                    (cause) =>
                      new JupiterRequestError({
                        endpoint,
                        message: `Jupiter HTTP transport failure on ${endpoint}`,
                        cause,
                      }),
                  ),
                );

                const text = yield* res.text.pipe(
                  Effect.mapError(
                    (cause) =>
                      new JupiterRequestError({
                        endpoint,
                        status: res.status,
                        message: `Failed to read Jupiter response body on ${endpoint}`,
                        cause,
                      }),
                  ),
                );

                return {
                  status: res.status,
                  retryAfter: res.headers["retry-after"],
                  text,
                };
              }),
            );

            if (response.status === 429) {
              if (attempt >= MAX_429_RETRIES) {
                return yield* Effect.fail(
                  new JupiterRateLimitError({
                    endpoint,
                    status: 429,
                    attempts: attempt + 1,
                    message: `Jupiter rate-limited (HTTP 429) after ${attempt + 1} attempts on ${endpoint}`,
                  }),
                );
              }
              const backoffMs = compute429BackoffMs(attempt, response.retryAfter);
              yield* Ref.update(nextAllowedAtRef, (prev) => Math.max(prev, Date.now() + backoffMs));
              yield* Effect.sleep(Duration.millis(backoffMs));
              continue;
            }

            return { status: response.status, text: response.text };
          }

          return yield* Effect.fail(
            new JupiterRateLimitError({
              endpoint,
              status: 429,
              attempts: MAX_429_RETRIES + 1,
              message: `Jupiter exhausted 429 retries on ${endpoint}`,
            }),
          );
        });

      const fetchQuoteUncached = (
        inputMint: string,
        outputMint: string,
        amountRaw: string,
        slippageBps: number,
      ): Effect.Effect<JupiterQuoteResponse, JupiterError> =>
        Effect.gen(function* () {
          const qs = new URLSearchParams({
            inputMint,
            outputMint,
            amount: amountRaw,
            slippageBps: String(slippageBps),
          });
          const endpoint = `/swap/v1/quote?${qs.toString()}`;
          const url = `${baseUrl}${endpoint}`;

          const { status, text } = yield* executePaced(endpoint, () =>
            HttpClientRequest.get(url),
          );

          if (status < 200 || status >= 300) {
            const snippet = text.slice(0, 300);
            if (isNoRoutesResponse(status, snippet)) {
              return yield* Effect.fail(
                new JupiterNoRoutesError({
                  inputMint,
                  outputMint,
                  amountRaw,
                  status,
                  message: `Jupiter no routes (HTTP ${status}): ${snippet}`,
                }),
              );
            }
            return yield* Effect.fail(
              new JupiterRequestError({
                endpoint,
                status,
                message: `Jupiter quote failed (HTTP ${status}): ${snippet}`,
              }),
            );
          }

          const parsed = yield* Effect.try({
            try: () => JSON.parse(text) as JupiterQuoteResponse,
            catch: (cause) =>
              new JupiterRequestError({
                endpoint,
                status,
                message: `Invalid JSON in Jupiter quote response`,
                cause,
              }),
          });

          if (
            !parsed ||
            typeof parsed !== "object" ||
            typeof parsed.outAmount !== "string" ||
            parsed.outAmount.length === 0 ||
            typeof parsed.error === "string" ||
            parsed.errorCode === "COULD_NOT_FIND_ANY_ROUTE"
          ) {
            return yield* Effect.fail(
              new JupiterNoRoutesError({
                inputMint,
                outputMint,
                amountRaw,
                status,
                message: parsed?.error ?? parsed?.errorCode ?? "Jupiter returned quote without outAmount",
              }),
            );
          }

          return parsed;
        });

      const quoteCache = yield* Cache.makeWith(
        (key: string) => {
          const [inputMint, outputMint, amountRaw, slippageStr] = key.split("|");
          return fetchQuoteUncached(
            inputMint ?? "",
            outputMint ?? "",
            amountRaw ?? "0",
            Number(slippageStr ?? DEFAULT_SLIPPAGE_BPS),
          );
        },
        {
          capacity: QUOTE_CACHE_CAPACITY,
          timeToLive: (exit) => (Exit.isFailure(exit) ? Duration.zero : Duration.seconds(60)),
        },
      );

      const quote: JupiterClientShape["quote"] = (params) => {
        const amountStr =
          typeof params.amountRaw === "bigint" ? params.amountRaw.toString() : params.amountRaw;
        const slippageBps = params.slippageBps ?? DEFAULT_SLIPPAGE_BPS;
        if (params.bypassCache === true) {
          return fetchQuoteUncached(params.inputMint, params.outputMint, amountStr, slippageBps);
        }
        const cacheKey = `${params.inputMint}|${params.outputMint}|${amountStr}|${slippageBps}`;
        return Cache.get(quoteCache, cacheKey);
      };

      const buildSwap: JupiterClientShape["buildSwap"] = ({ quoteResponse, userPublicKey }) =>
        Effect.gen(function* () {
          const endpoint = "/swap/v1/swap";
          const url = `${baseUrl}${endpoint}`;
          const payload = {
            quoteResponse,
            userPublicKey,
            wrapAndUnwrapSol: true,
            dynamicComputeUnitLimit: true,
          };

          const { status, text } = yield* executePaced(endpoint, () =>
            HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post(url), payload),
          );

          if (status < 200 || status >= 300) {
            return yield* Effect.fail(
              new JupiterRequestError({
                endpoint,
                status,
                message: `Jupiter swap build failed (HTTP ${status}): ${text.slice(0, 300)}`,
              }),
            );
          }

          const parsed = yield* Effect.try({
            try: () => JSON.parse(text) as RawSwapResponse,
            catch: (cause) =>
              new JupiterRequestError({
                endpoint,
                status,
                message: "Invalid JSON in Jupiter swap build response",
                cause,
              }),
          });

          if (typeof parsed.swapTransaction !== "string" || parsed.swapTransaction.length === 0) {
            return yield* Effect.fail(
              new JupiterRequestError({
                endpoint,
                status,
                message: "Jupiter swap build response missing swapTransaction",
              }),
            );
          }

          const lastValidBlockHeight =
            typeof parsed.lastValidBlockHeight === "number" &&
            Number.isFinite(parsed.lastValidBlockHeight)
              ? parsed.lastValidBlockHeight
              : 0;

          return {
            swapTransaction: parsed.swapTransaction,
            lastValidBlockHeight,
          };
        });

      return JupiterClient.of({
        quote,
        buildSwap,
      });
    }),
  );

  static readonly layer: Layer.Layer<JupiterClient, never, AppConfig> =
    JupiterClient.layerFromHttpClient.pipe(Layer.provide(FetchHttpClient.layer));
}
