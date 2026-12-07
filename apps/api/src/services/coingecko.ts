import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Cache, Context, Data, Duration, Effect, Exit, Layer, Redacted, Ref, Semaphore } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { AppConfig } from "../config.ts";

export const COINGECKO_PRO_BASE_URL = "https://pro-api.coingecko.com/api/v3";
export const SOL_NATIVE_MINT = "So11111111111111111111111111111111111111112";
export const WHALE_WALLET_TTL_MS = 5 * 60 * 1000;
export const DEFAULT_WALLET_TTL_MS = 30 * 1000;

export const DEFAULT_RWA_MARKET_IDS: ReadonlyArray<string> = [
  "tesla",
  "spdr-s-p-500-etf-trust",
  "invesco-qqq-etf",
  "nvidia",
  "spdr-gold-shares",
  "gold",
  "ishares-0-3-month-treasury-bond-etf",
];

export class CoinGeckoConfigError extends Data.TaggedError("CoinGeckoConfigError")<{
  readonly message: string;
}> {}

export class CoinGeckoRateLimitError extends Data.TaggedError("CoinGeckoRateLimitError")<{
  readonly endpoint: string;
  readonly status: number;
  readonly attempts: number;
  readonly message: string;
}> {}

export class CoinGeckoRequestError extends Data.TaggedError("CoinGeckoRequestError")<{
  readonly endpoint: string;
  readonly status?: number;
  readonly message: string;
  readonly cause?: unknown;
}> {}

export type CoinGeckoError =
  | CoinGeckoConfigError
  | CoinGeckoRateLimitError
  | CoinGeckoRequestError;

export interface CoinGeckoWalletBalance {
  readonly mint: string;
  readonly symbol: string;
  readonly name: string | null;
  readonly decimals: number | null;
  readonly balanceUi: number;
  readonly priceUsd: number | null;
  readonly valueUsd: number | null;
  readonly isNative: boolean;
}

export interface CoinGeckoWalletBalancesResult {
  readonly walletAddress: string;
  readonly balances: ReadonlyArray<CoinGeckoWalletBalance>;
}

export interface CoinGeckoRwaMarket {
  readonly id?: string;
  readonly symbol?: string;
  readonly name?: string;
  readonly [key: string]: unknown;
}

export interface CoinGeckoCoinMarket {
  readonly id?: string;
  readonly symbol?: string;
  readonly name?: string;
  readonly current_price?: number;
  readonly market_cap?: number;
  readonly total_volume?: number;
  readonly [key: string]: unknown;
}

export interface CoinGeckoOnchainTokenItem {
  readonly id?: string;
  readonly type?: string;
  readonly attributes?: {
    readonly address?: string;
    readonly symbol?: string;
    readonly name?: string;
    readonly decimals?: number;
    readonly price_usd?: string | number | null;
    readonly fdv_usd?: string | number | null;
    readonly market_cap_usd?: string | number | null;
    readonly total_reserve_in_usd?: string | number | null;
    readonly volume_usd?: { readonly h24?: string | number | null };
    readonly [key: string]: unknown;
  };
  readonly relationships?: {
    readonly top_pools?: {
      readonly data?: ReadonlyArray<{ readonly id: string; readonly type: string }>;
    };
    readonly [key: string]: unknown;
  };
}

export interface CoinGeckoOnchainIncludedPool {
  readonly id?: string;
  readonly type?: string;
  readonly attributes?: {
    readonly address?: string;
    readonly name?: string;
    readonly reserve_in_usd?: string | number | null;
    readonly volume_usd?: { readonly h24?: string | number | null };
    readonly [key: string]: unknown;
  };
}

export interface CoinGeckoTokensMultiResponse {
  readonly data?: ReadonlyArray<CoinGeckoOnchainTokenItem>;
  readonly included?: ReadonlyArray<CoinGeckoOnchainIncludedPool>;
}

export interface CoinGeckoTokenInfo {
  readonly mint: string;
  readonly name: string | null;
  readonly symbol: string | null;
  readonly decimals: number | null;
  readonly coingeckoCoinId: string | null;
  readonly imageUrl: string | null;
  readonly websites: ReadonlyArray<string>;
  readonly gtScore: number | null;
  readonly raw: unknown;
}

export interface CoinGeckoPriceChartResult {
  readonly id: string;
  readonly prices: ReadonlyArray<readonly [number, number]>;
  readonly dailySeries: ReadonlyArray<readonly [string, number]>;
}

export interface CoinGeckoClientShape {
  readonly getWalletBalances: (
    walletAddress: string,
    ttlOverrideMs?: number,
  ) => Effect.Effect<CoinGeckoWalletBalancesResult, CoinGeckoError>;
  readonly getRwaMarkets: (
    ids?: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<CoinGeckoRwaMarket>, CoinGeckoError>;
  readonly getCoinsMarkets: (
    ids: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<CoinGeckoCoinMarket>, CoinGeckoError>;
  readonly getTokensMulti: (
    mints: ReadonlyArray<string>,
  ) => Effect.Effect<CoinGeckoTokensMultiResponse, CoinGeckoError>;
  readonly getTokenInfo: (
    mint: string,
  ) => Effect.Effect<CoinGeckoTokenInfo, CoinGeckoError>;
  readonly getCoinChart365d: (
    coinId: string,
  ) => Effect.Effect<CoinGeckoPriceChartResult, CoinGeckoError>;
  readonly getRwaChart365d: (
    rwaId: string,
  ) => Effect.Effect<CoinGeckoPriceChartResult, CoinGeckoError>;
}

const MAX_RETRIES = 3;
const MIN_SPACING_MS = 200;

function asFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return null;
}

export function extractRwaPriceUsd(row: CoinGeckoRwaMarket): number | null {
  const tokenizedMarketData = row.tokenized_market_data;
  if (tokenizedMarketData && typeof tokenizedMarketData === "object") {
    const tmd = tokenizedMarketData as Record<string, unknown>;
    const nestedPrice = asFiniteNumber(tmd.current_price ?? tmd.price_usd ?? tmd.price);
    if (nestedPrice !== null && nestedPrice > 0) {
      return nestedPrice;
    }
  }
  const candidateKeys = [
    "tokenized_price",
    "current_price",
    "price_usd",
    "underlying_price",
    "price",
  ];
  for (const key of candidateKeys) {
    const val = row[key];
    const num = asFiniteNumber(val);
    if (num !== null && num > 0) {
      return num;
    }
    if (val && typeof val === "object" && "usd" in (val as Record<string, unknown>)) {
      const nested = asFiniteNumber((val as Record<string, unknown>).usd);
      if (nested !== null && nested > 0) {
        return nested;
      }
    }
  }
  return null;
}

function toUtcDay(timestampRaw: number): string {
  const ms = timestampRaw < 1e12 ? timestampRaw * 1000 : timestampRaw;
  return new Date(ms).toISOString().slice(0, 10);
}

export function normalizeDailyPriceSeries(
  points: unknown,
): {
  readonly rawPairs: ReadonlyArray<readonly [number, number]>;
  readonly dailySeries: ReadonlyArray<readonly [string, number]>;
} {
  const rawPairs: Array<readonly [number, number]> = [];
  const byDay = new Map<string, number>();

  if (Array.isArray(points)) {
    for (const item of points) {
      if (!Array.isArray(item) || item.length < 2) {
        continue;
      }
      const ts = Number(item[0]);
      const price = Number(item[1]);
      if (Number.isFinite(ts) && Number.isFinite(price) && price > 0) {
        rawPairs.push([ts, price] as const);
        byDay.set(toUtcDay(ts), price);
      }
    }
  }

  const dailySeries = [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, price]) => [day, price] as const);

  return { rawPairs, dailySeries };
}

function readDevCliConfigApiKey(): Redacted.Redacted<string> | undefined {
  try {
    if (typeof process === "undefined" || process.env?.NODE_ENV === "production") {
      return undefined;
    }
    const home = os.homedir();
    if (!home) {
      return undefined;
    }
    const configPath = path.join(home, ".config", "coingecko-cli", "config.yaml");
    const raw = fs.readFileSync(configPath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const match = /^\s*api_key\s*:\s*(.+?)\s*$/.exec(line);
      if (match?.[1]) {
        let value = match[1].trim();
        const commentIdx = value.indexOf(" #");
        if (commentIdx >= 0) {
          value = value.slice(0, commentIdx).trim();
        }
        if (
          (value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))
        ) {
          value = value.slice(1, -1).trim();
        }
        if (value.length > 0) {
          return Redacted.make(value);
        }
      }
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function resolveCoinGeckoApiKey(
  configuredKey: Redacted.Redacted<string> | undefined,
): Redacted.Redacted<string> | undefined {
  if (configuredKey !== undefined) {
    const trimmed = Redacted.value(configuredKey).trim();
    if (trimmed.length > 0) {
      return Redacted.make(trimmed);
    }
  }
  return readDevCliConfigApiKey();
}

function parseWalletBalances(
  walletAddress: string,
  payload: unknown,
): CoinGeckoWalletBalancesResult {
  const balances: CoinGeckoWalletBalance[] = [];
  if (!payload || typeof payload !== "object") {
    return { walletAddress, balances };
  }

  const root = payload as Record<string, unknown>;
  const dataObj =
    root.data && typeof root.data === "object" && !Array.isArray(root.data)
      ? (root.data as Record<string, unknown>)
      : null;
  const dataAttrs =
    dataObj?.attributes &&
    typeof dataObj.attributes === "object" &&
    !Array.isArray(dataObj.attributes)
      ? (dataObj.attributes as Record<string, unknown>)
      : null;

  const rawList: unknown[] = Array.isArray(dataAttrs?.balances)
    ? (dataAttrs.balances as unknown[])
    : Array.isArray(root.data)
      ? (root.data as unknown[])
      : Array.isArray(root.balances)
        ? (root.balances as unknown[])
        : Array.isArray(payload)
          ? payload
          : [];

  for (const entry of rawList) {
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Record<string, unknown>;
    const attrs = (
      obj.attributes && typeof obj.attributes === "object" ? obj.attributes : obj
    ) as Record<string, unknown>;
    const tokenObj = (
      attrs.token && typeof attrs.token === "object" ? attrs.token : null
    ) as Record<string, unknown> | null;

    const isNativeFlag = Boolean(attrs.is_native || attrs.native);
    const mintRaw =
      attrs.token_address ??
      attrs.address ??
      attrs.mint ??
      tokenObj?.address ??
      (isNativeFlag ? SOL_NATIVE_MINT : null);

    let mint = typeof mintRaw === "string" && mintRaw.length > 0 ? mintRaw : "";
    const symbolRaw = attrs.symbol ?? attrs.token_symbol ?? tokenObj?.symbol ?? "";
    const symbol =
      typeof symbolRaw === "string" && symbolRaw.length > 0 ? symbolRaw : mint.slice(0, 6);
    const nameRaw = attrs.name ?? attrs.token_name ?? tokenObj?.name ?? null;
    const name = typeof nameRaw === "string" && nameRaw.length > 0 ? nameRaw : null;
    const decimals = asFiniteNumber(attrs.decimals ?? tokenObj?.decimals);

    const isNative =
      isNativeFlag ||
      mint === "native" ||
      mint === "sol" ||
      mint === "SOL" ||
      mint === "11111111111111111111111111111111" ||
      mint === SOL_NATIVE_MINT ||
      (!mint && symbol.toUpperCase() === "SOL");

    if (isNative) {
      mint = SOL_NATIVE_MINT;
    }

    const balanceUi =
      asFiniteNumber(attrs.balance) ??
      asFiniteNumber(attrs.amount) ??
      asFiniteNumber(attrs.ui_amount) ??
      0;

    if (!mint || balanceUi <= 0) {
      continue;
    }

    const rawPriceUsd =
      asFiniteNumber(attrs.price_usd) ??
      asFiniteNumber(attrs.token_price_usd) ??
      asFiniteNumber(tokenObj?.price_usd);
    const rawValueUsd =
      asFiniteNumber(attrs.value_usd) ?? asFiniteNumber(attrs.balance_usd);

    const priceUsd =
      rawPriceUsd !== null && rawPriceUsd > 0
        ? rawPriceUsd
        : rawValueUsd !== null && rawValueUsd > 0 && balanceUi > 0
          ? rawValueUsd / balanceUi
          : null;

    const valueUsd =
      rawValueUsd !== null && rawValueUsd > 0
        ? rawValueUsd
        : priceUsd !== null && priceUsd > 0
          ? balanceUi * priceUsd
          : null;

    balances.push({
      mint,
      symbol: symbol || (isNative ? "SOL" : mint.slice(0, 6)),
      name,
      decimals: decimals !== null ? Math.trunc(decimals) : null,
      balanceUi,
      priceUsd,
      valueUsd,
      isNative,
    });
  }

  return { walletAddress, balances };
}

function parseTokenInfo(mint: string, payload: unknown): CoinGeckoTokenInfo {
  const root = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  const data =
    root.data && typeof root.data === "object" ? (root.data as Record<string, unknown>) : {};
  const attrs =
    data.attributes && typeof data.attributes === "object"
      ? (data.attributes as Record<string, unknown>)
      : {};

  const websitesRaw = attrs.websites;
  const websites = Array.isArray(websitesRaw)
    ? websitesRaw.filter((w): w is string => typeof w === "string" && w.length > 0)
    : [];

  return {
    mint,
    name: typeof attrs.name === "string" ? attrs.name : null,
    symbol: typeof attrs.symbol === "string" ? attrs.symbol : null,
    decimals: asFiniteNumber(attrs.decimals),
    coingeckoCoinId:
      typeof attrs.coingecko_coin_id === "string" ? attrs.coingecko_coin_id : null,
    imageUrl: typeof attrs.image_url === "string" ? attrs.image_url : null,
    websites,
    gtScore: asFiniteNumber(attrs.gt_score),
    raw: payload,
  };
}

export class CoinGeckoClient extends Context.Service<CoinGeckoClient, CoinGeckoClientShape>()(
  "@trueliq/api/CoinGeckoClient",
) {
  static readonly layerFromHttpClient: Layer.Layer<
    CoinGeckoClient,
    never,
    AppConfig | HttpClient.HttpClient
  > = Layer.effect(
    CoinGeckoClient,
    Effect.gen(function* () {
      const cfg = yield* AppConfig;
      const httpClient = yield* HttpClient.HttpClient;
      const resolvedKey = resolveCoinGeckoApiKey(cfg.coingeckoApiKey);
      const semaphore = yield* Semaphore.make(4);
      const nextAllowedAtRef = yield* Ref.make(0);

      const getJson = <T>(endpointPath: string): Effect.Effect<T, CoinGeckoError> =>
        Effect.gen(function* () {
          if (resolvedKey === undefined) {
            return yield* Effect.fail(
              new CoinGeckoConfigError({
                message: "CoinGecko Pro API key is not configured",
              }),
            );
          }

          const url = `${COINGECKO_PRO_BASE_URL}${endpointPath}`;
          const apiKeyValue = Redacted.value(resolvedKey);

          for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
            const response = yield* semaphore.withPermits(1)(
              Effect.gen(function* () {
                const now = Date.now();
                const waitMs = yield* Ref.modify(nextAllowedAtRef, (nextAllowedAt) => {
                  const delay = Math.max(0, nextAllowedAt - now);
                  const scheduled = Math.max(now, nextAllowedAt) + MIN_SPACING_MS;
                  return [delay, scheduled] as const;
                });
                if (waitMs > 0) {
                  yield* Effect.sleep(Duration.millis(waitMs));
                }

                const req = HttpClientRequest.get(url).pipe(
                  HttpClientRequest.acceptJson,
                  HttpClientRequest.setHeader("x-cg-pro-api-key", apiKeyValue),
                );

                const res = yield* httpClient.execute(req).pipe(
                  Effect.mapError(
                    (cause) =>
                      new CoinGeckoRequestError({
                        endpoint: endpointPath,
                        message: `CoinGecko HTTP transport failure on ${endpointPath}`,
                        cause,
                      }),
                  ),
                );

                const text = yield* res.text.pipe(
                  Effect.mapError(
                    (cause) =>
                      new CoinGeckoRequestError({
                        endpoint: endpointPath,
                        status: res.status,
                        message: `Failed to read CoinGecko response body on ${endpointPath}`,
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

            if (response.status === 429 || response.status >= 500) {
              if (attempt >= MAX_RETRIES) {
                if (response.status === 429) {
                  return yield* Effect.fail(
                    new CoinGeckoRateLimitError({
                      endpoint: endpointPath,
                      status: 429,
                      attempts: attempt + 1,
                      message: `CoinGecko rate-limited (HTTP 429) after ${attempt + 1} attempts`,
                    }),
                  );
                }
                return yield* Effect.fail(
                  new CoinGeckoRequestError({
                    endpoint: endpointPath,
                    status: response.status,
                    message: `CoinGecko upstream error (HTTP ${response.status}) on ${endpointPath}`,
                  }),
                );
              }
              const retryAfterSec =
                response.retryAfter !== undefined ? Number(response.retryAfter) : 0;
              const backoffMs = Math.max(
                Number.isFinite(retryAfterSec) && retryAfterSec > 0 ? retryAfterSec * 1000 : 0,
                Math.min(12_000, 1000 * 2 ** attempt) + Math.floor(Math.random() * 250),
              );
              yield* Effect.sleep(Duration.millis(backoffMs));
              continue;
            }

            if (response.status < 200 || response.status >= 300) {
              return yield* Effect.fail(
                new CoinGeckoRequestError({
                  endpoint: endpointPath,
                  status: response.status,
                  message: `CoinGecko HTTP ${response.status} on ${endpointPath}: ${response.text.slice(0, 240)}`,
                }),
              );
            }

            return yield* Effect.try({
              try: () => JSON.parse(response.text) as T,
              catch: (cause) =>
                new CoinGeckoRequestError({
                  endpoint: endpointPath,
                  status: response.status,
                  message: `Invalid JSON from CoinGecko on ${endpointPath}`,
                  cause,
                }),
            });
          }

          return yield* Effect.fail(
            new CoinGeckoRequestError({
              endpoint: endpointPath,
              message: `CoinGecko exhausted retries on ${endpointPath}`,
            }),
          );
        });

      const walletBalancesCache = yield* Cache.makeWith(
        (key: string) => {
          const [walletAddress] = key.split("|");
          const addr = walletAddress ?? "";
          const endpoint = `/onchain/wallets/${encodeURIComponent(addr)}/balances?networks=solana&per_page=100`;
          return getJson<unknown>(endpoint).pipe(
            Effect.map((payload) => parseWalletBalances(addr, payload)),
          );
        },
        {
          capacity: 256,
          timeToLive: (exit, key) => {
            if (Exit.isFailure(exit)) {
              return Duration.zero;
            }
            const ttlMs = Number(key.split("|")[1]);
            return Duration.millis(
              Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : DEFAULT_WALLET_TTL_MS,
            );
          },
        },
      );

      const rwaMarketsCache = yield* Cache.makeWith(
        (idsCsv: string) =>
          getJson<
            Array<CoinGeckoRwaMarket> | { readonly data?: Array<CoinGeckoRwaMarket> }
          >(
            `/rwas/markets?ids=${encodeURIComponent(idsCsv)}&price_change_percentage=24h,7d,30d,1y`,
          ).pipe(
            Effect.map((raw): ReadonlyArray<CoinGeckoRwaMarket> => {
              if (Array.isArray(raw)) {
                return raw;
              }
              return Array.isArray(raw?.data) ? raw.data : [];
            }),
          ),
        {
          capacity: 32,
          timeToLive: (exit) => (Exit.isFailure(exit) ? Duration.zero : Duration.minutes(10)),
        },
      );

      const coinsMarketsCache = yield* Cache.makeWith(
        (idsCsv: string) =>
          getJson<ReadonlyArray<CoinGeckoCoinMarket>>(
            `/coins/markets?vs_currency=usd&ids=${encodeURIComponent(idsCsv)}`,
          ).pipe(Effect.map((rows) => (Array.isArray(rows) ? rows : []))),
        {
          capacity: 64,
          timeToLive: (exit) => (Exit.isFailure(exit) ? Duration.zero : Duration.minutes(5)),
        },
      );

      const tokensMultiCache = yield* Cache.makeWith(
        (mintsCsv: string) =>
          getJson<CoinGeckoTokensMultiResponse>(
            `/onchain/networks/solana/tokens/multi/${mintsCsv}?include=top_pools&include_composition=true`,
          ),
        {
          capacity: 64,
          timeToLive: (exit) => (Exit.isFailure(exit) ? Duration.zero : Duration.minutes(5)),
        },
      );

      const tokenInfoCache = yield* Cache.makeWith(
        (mint: string) =>
          getJson<unknown>(`/onchain/networks/solana/tokens/${encodeURIComponent(mint)}/info`).pipe(
            Effect.map((payload) => parseTokenInfo(mint, payload)),
          ),
        {
          capacity: 256,
          timeToLive: (exit) => (Exit.isFailure(exit) ? Duration.zero : Duration.minutes(10)),
        },
      );

      const coinChartCache = yield* Cache.makeWith(
        (coinId: string) =>
          getJson<{ readonly prices?: unknown }>(
            `/coins/${encodeURIComponent(coinId)}/market_chart?vs_currency=usd&days=365`,
          ).pipe(
            Effect.map((resp) => {
              const { rawPairs, dailySeries } = normalizeDailyPriceSeries(resp.prices ?? []);
              return { id: coinId, prices: rawPairs, dailySeries };
            }),
          ),
        {
          capacity: 64,
          timeToLive: (exit) => (Exit.isFailure(exit) ? Duration.zero : Duration.minutes(60)),
        },
      );

      const rwaChartCache = yield* Cache.makeWith(
        (rwaId: string) =>
          getJson<{
            readonly tokenized_prices?: unknown;
            readonly underlying_prices?: unknown;
            readonly prices?: unknown;
          }>(`/rwas/${encodeURIComponent(rwaId)}/market_chart?days=365`).pipe(
            Effect.map((resp) => {
              const points = resp.tokenized_prices ?? resp.underlying_prices ?? resp.prices ?? [];
              const { rawPairs, dailySeries } = normalizeDailyPriceSeries(points);
              return { id: rwaId, prices: rawPairs, dailySeries };
            }),
          ),
        {
          capacity: 64,
          timeToLive: (exit) => (Exit.isFailure(exit) ? Duration.zero : Duration.minutes(60)),
        },
      );

      const getWalletBalances: CoinGeckoClientShape["getWalletBalances"] = (
        walletAddress,
        ttlOverrideMs,
      ) => {
        const effectiveTtlMs =
          ttlOverrideMs !== undefined && Number.isFinite(ttlOverrideMs) && ttlOverrideMs > 0
            ? Math.trunc(ttlOverrideMs)
            : DEFAULT_WALLET_TTL_MS;
        return Cache.get(walletBalancesCache, `${walletAddress}|${effectiveTtlMs}`);
      };

      const getRwaMarkets: CoinGeckoClientShape["getRwaMarkets"] = (ids) => {
        const list = ids && ids.length > 0 ? [...ids] : [...DEFAULT_RWA_MARKET_IDS];
        const key = [...new Set(list)].sort().join(",");
        return Cache.get(rwaMarketsCache, key);
      };

      const getCoinsMarkets: CoinGeckoClientShape["getCoinsMarkets"] = (ids) => {
        if (ids.length === 0) {
          return Effect.succeed([]);
        }
        const key = [...new Set(ids)].sort().join(",");
        return Cache.get(coinsMarketsCache, key);
      };

      const getTokensMulti: CoinGeckoClientShape["getTokensMulti"] = (mints) => {
        if (mints.length === 0) {
          return Effect.succeed({ data: [], included: [] });
        }
        const uniqueMints = [...new Set(mints)];
        if (uniqueMints.length <= 30) {
          return Cache.get(tokensMultiCache, uniqueMints.join(","));
        }
        return Effect.gen(function* () {
          const allData: CoinGeckoOnchainTokenItem[] = [];
          const allIncluded: CoinGeckoOnchainIncludedPool[] = [];
          for (let i = 0; i < uniqueMints.length; i += 30) {
            const chunk = uniqueMints.slice(i, i + 30);
            const res = yield* Cache.get(tokensMultiCache, chunk.join(","));
            if (res.data) allData.push(...res.data);
            if (res.included) allIncluded.push(...res.included);
          }
          return { data: allData, included: allIncluded };
        });
      };

      const getTokenInfo: CoinGeckoClientShape["getTokenInfo"] = (mint) =>
        Cache.get(tokenInfoCache, mint);

      const getCoinChart365d: CoinGeckoClientShape["getCoinChart365d"] = (coinId) =>
        Cache.get(coinChartCache, coinId);

      const getRwaChart365d: CoinGeckoClientShape["getRwaChart365d"] = (rwaId) =>
        Cache.get(rwaChartCache, rwaId);

      return CoinGeckoClient.of({
        getWalletBalances,
        getRwaMarkets,
        getCoinsMarkets,
        getTokensMulti,
        getTokenInfo,
        getCoinChart365d,
        getRwaChart365d,
      });
    }),
  );

  static readonly layer: Layer.Layer<CoinGeckoClient, never, AppConfig> =
    CoinGeckoClient.layerFromHttpClient.pipe(Layer.provide(FetchHttpClient.layer));
}
