import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { address, createSolanaRpc, isSome } from '@solana/kit';
import { getMintDecoder as getSplMintDecoder } from '@solana-program/token';
import { getMintDecoder as getToken2022MintDecoder } from '@solana-program/token-2022';
import {
  BASE_ASSETS,
  SPL_TOKEN_PROGRAM_ADDRESS,
  STABLECOIN_MINTS,
  SYSTEM_PROGRAM_ADDRESS,
  TOKEN_2022_PROGRAM_ADDRESS,
  type TruthTier,
} from './curated-mints.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const SEED_PATH = path.join(REPO_ROOT, 'data', 'truth-registry-seed.json');
const BENCHMARKS_DIR = path.join(REPO_ROOT, 'benchmarks');
const SCORECARD_JSON_PATH = path.join(BENCHMARKS_DIR, 'scorecard.json');
const SCORECARD_MD_PATH = path.join(BENCHMARKS_DIR, 'SCORECARD.md');

const COINGECKO_PRO_BASE = 'https://pro-api.coingecko.com/api/v3';
const SOLANA_RPC_URL = process.env.SOLANA_RPC_URL?.trim() || 'https://api.mainnet-beta.solana.com';
const JUPITER_API_BASE_URL = (
  process.env.JUPITER_API_BASE_URL?.trim() || 'https://lite-api.jup.ag'
).replace(/\/+$/, '');
const JUPITER_API_KEY = process.env.JUPITER_API_KEY?.trim() || '';
const JUPITER_CONCURRENCY = 1;
const JUPITER_MIN_SPACING_MS = Math.max(1150, Number(process.env.JUPITER_MIN_SPACING_MS ?? 1150));

const TARGET_POOL_COUNT = 10;
const BENCHMARK_TRADE_USD = 25_000;
const MIN_RESERVE_USD = 50_000;
const MIN_H24_VOLUME_USD = 50_000;
const MAX_MEGAFILTER_PAGES = 4;

const EXCLUDED_STABLE_OR_SOL_MINTS = new Set<string>([
  BASE_ASSETS.SOL.mint,
  ...STABLECOIN_MINTS,
  '2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH', // USDG
  'HzwqbKZw8HxMN6bF2yFZNrht3c2iXXdiDocSqfX7f56S', // EURC
  'DEkqHyPN7GMRJ5cArtQFAWefqbZb33Hyf6s5iCwjEonT', // USDe
  '9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D', // sUSDe
  '9zNQRsGLjNKwCUU5Gq5LR8beUCPzQMVMqKAi3SSZh54u', // FDUSD
  'EjmyN6qEC1Tf1JxiG1ae7UTJhUxSwk1TCWNWqxWV4J6o', // DAI
  '7kbnvuGBxxj8AG9qp8Scn56muWGaRaFqxg1FsRp3PaFT', // UXD
  'CASHx9KJUStyftLFWGvEVf59SGeG9sh5FfcnZMVPCASH', // CASH
]);

const EXCLUDED_STABLE_OR_SOL_SYMBOLS = new Set<string>([
  'SOL',
  'WSOL',
  'USDC',
  'USDT',
  'PYUSD',
  'USDS',
  'USD1',
  'USDG',
  'USDE',
  'SUSDE',
  'EURC',
  'FDUSD',
  'DAI',
  'UXD',
  'CASH',
]);

// ---------- Types ----------

type PoolStatusTag = 'Stranded' | 'SevereHaircut' | 'PositiveSpread' | 'Liquid';

interface MegafilterPoolItem {
  readonly id: string;
  readonly attributes?: {
    readonly address?: string;
    readonly name?: string;
    readonly base_token_price_usd?: string | null;
    readonly reserve_in_usd?: string | null;
    readonly volume_usd?: {
      readonly h24?: string | null;
    };
  };
  readonly relationships?: {
    readonly base_token?: {
      readonly data?: {
        readonly id?: string;
      };
    };
    readonly dex?: {
      readonly data?: {
        readonly id?: string;
      };
    };
  };
}

interface MegafilterIncludedToken {
  readonly id: string;
  readonly type: string;
  readonly attributes?: {
    readonly address?: string;
    readonly name?: string;
    readonly symbol?: string;
    readonly decimals?: number | null;
    readonly coingecko_coin_id?: string | null;
  };
}

interface MegafilterResponse {
  readonly data?: readonly MegafilterPoolItem[];
  readonly included?: readonly MegafilterIncludedToken[];
}

interface CandidatePool {
  readonly rank: number;
  readonly poolAddress: string;
  readonly poolName: string;
  readonly dex: string;
  readonly baseTokenMint: string;
  readonly symbol: string;
  readonly name: string;
  readonly coingeckoCoinId: string | null;
  readonly spotPriceUsd: number;
  readonly poolReserveUsd: number;
  readonly h24VolumeUsd: number;
  readonly reportedDecimals: number | null;
}

interface OnChainMintAudit {
  readonly mint: string;
  readonly exists: boolean;
  readonly tokenProgram: string;
  readonly tokenProgramLabel: 'SPL' | 'Token-2022' | 'Unknown';
  readonly decimals: number;
  readonly transferFeeBps: number;
  readonly scaledUiAmountMultiplier: number;
  readonly hasScaledUiAmount: boolean;
  readonly extensionKinds: readonly string[];
}

interface JupiterQuoteResponse {
  readonly inputMint?: string;
  readonly inAmount?: string;
  readonly outputMint?: string;
  readonly outAmount?: string;
  readonly priceImpactPct?: string | number;
  readonly routePlan?: ReadonlyArray<{
    readonly swapInfo?: {
      readonly label?: string;
    };
  }>;
  readonly error?: string;
  readonly errorCode?: string;
}

interface JupiterPacerStats {
  readonly concurrency: number;
  readonly minSpacingMs: number;
  readonly totalRequests: number;
  readonly rateLimit429Count: number;
  readonly recovered429Count: number;
  readonly unrecovered429Count: number;
}

interface PoolBenchmarkResult {
  readonly rank: number;
  readonly symbol: string;
  readonly name: string;
  readonly baseTokenMint: string;
  readonly poolAddress: string;
  readonly poolName: string;
  readonly dex: string;
  readonly spotPriceUsd: number;
  readonly poolReserveUsd: number;
  readonly h24VolumeUsd: number;
  readonly tokenProgramLabel: 'SPL' | 'Token-2022' | 'Unknown';
  readonly decimals: number;
  readonly scaledUiAmountMultiplier: number;
  readonly transferFeeBps: number;
  readonly inAmountRaw: string;
  readonly outAmountRaw: string | null;
  readonly quoteStatus: 'OK' | 'NO_ROUTES';
  readonly spotValueUsd: number;
  readonly executableValueUsd: number;
  readonly phantomHaircutUsd: number;
  readonly phantomHaircutBps: number;
  readonly jupiterPriceImpactBps: number | null;
  readonly statusTag: PoolStatusTag;
  readonly routeLabels: readonly string[];
  readonly note: string | null;
}

interface PhantomHaircutSummary {
  readonly poolCount: number;
  readonly tradeSizeUsd: number;
  readonly totalSpotValueUsd: number;
  readonly totalExecutableValueUsd: number;
  readonly totalPhantomHaircutUsd: number;
  readonly aggregateHaircutBps: number;
  readonly medianHaircutUsd: number;
  readonly medianHaircutBps: number;
  readonly meanHaircutUsd: number;
  readonly meanHaircutBps: number;
  readonly maxHaircutUsd: number;
  readonly maxHaircutBps: number;
  readonly maxHaircutSymbol: string | null;
  readonly minHaircutUsd: number;
  readonly minHaircutBps: number;
  readonly statusCounts: Record<PoolStatusTag, number>;
}

interface SeedRung {
  readonly side: 'buy' | 'exit';
  readonly targetUsd: number;
  readonly status: 'OK' | 'NO_ROUTES' | 'SHORT_CIRCUITED' | 'ERROR';
  readonly effectiveImpactBps?: number;
  readonly note?: string;
}

interface SeedMintAudit {
  readonly tokenProgramLabel: 'SPL' | 'Token-2022' | 'Unknown';
  readonly decimals: number;
  readonly extensionKinds: readonly string[];
  readonly transferFeeBps: number;
  readonly permanentDelegate: string | null;
  readonly pausable: boolean;
  readonly paused: boolean;
  readonly defaultAccountStateFrozen: boolean;
  readonly scaledUiAmount: {
    readonly effectiveMultiplier: number;
  } | null;
  readonly nonTransferable: boolean;
  readonly transferHookProgramId: string | null;
}

interface SeedMintEntry {
  readonly symbol: string;
  readonly name: string;
  readonly mint: string;
  readonly issuer: string;
  readonly expectedTier: TruthTier;
  readonly computedTier: TruthTier;
  readonly tierMatchesExpected: boolean;
  readonly classificationReason: string;
  readonly commodityCapUsd: number | null;
  readonly spoofRisk: boolean;
  readonly audit: SeedMintAudit;
  readonly spotPrice: {
    readonly spotPriceUsd: number | null;
  };
  readonly buyLadder: readonly SeedRung[];
  readonly exit25k: SeedRung;
}

interface TruthRegistrySeed {
  readonly schemaVersion: string;
  readonly generatedAt: string;
  readonly epoch: string;
  readonly slot: string;
  readonly mints: readonly SeedMintEntry[];
}

interface RwaRungSummary {
  readonly status: 'OK' | 'NO_ROUTES' | 'SHORT_CIRCUITED' | 'ERROR' | 'MISSING';
  readonly effectiveImpactBps: number | null;
  readonly label: string;
}

interface RwaTruthSummaryRow {
  readonly symbol: string;
  readonly name: string;
  readonly mint: string;
  readonly issuer: string;
  readonly computedTier: TruthTier;
  readonly expectedTier: TruthTier;
  readonly tierMatchesExpected: boolean;
  readonly spotPriceUsd: number | null;
  readonly tokenProgramLabel: 'SPL' | 'Token-2022' | 'Unknown';
  readonly decimals: number;
  readonly buy1k: RwaRungSummary;
  readonly buy10k: RwaRungSummary;
  readonly buy25k: RwaRungSummary;
  readonly buy100k: RwaRungSummary;
  readonly exit25k: RwaRungSummary;
  readonly token2022Flags: {
    readonly transferFeeBps: number;
    readonly permanentDelegate: boolean;
    readonly pausable: boolean;
    readonly paused: boolean;
    readonly defaultAccountStateFrozen: boolean;
    readonly scaledUiAmountMultiplier: number | null;
    readonly nonTransferable: boolean;
    readonly transferHook: boolean;
    readonly spoofRisk: boolean;
    readonly summary: readonly string[];
  };
  readonly classificationReason: string;
}

interface RwaTruthMatrixSummary {
  readonly sourceFile: string;
  readonly seedSchemaVersion: string;
  readonly seedGeneratedAt: string;
  readonly seedEpoch: string;
  readonly seedSlot: string;
  readonly totalMints: number;
  readonly tierCounts: Record<TruthTier, number>;
  readonly mints: readonly RwaTruthSummaryRow[];
}

interface ScorecardOutput {
  readonly schemaVersion: string;
  readonly generatedAt: string;
  readonly attribution: string;
  readonly network: 'solana-mainnet';
  readonly epoch: string;
  readonly slot: string;
  readonly rpcBatchCalls: {
    readonly getEpochInfo: number;
    readonly getMultipleAccounts: number;
  };
  readonly pacerStats: JupiterPacerStats;
  readonly coingeckoRequests: number;
  readonly phantomLiquidityBenchmark: {
    readonly filterQuery: string;
    readonly tradeSizeUsd: number;
    readonly outputMint: string;
    readonly summary: PhantomHaircutSummary;
    readonly pools: readonly PoolBenchmarkResult[];
  };
  readonly rwaTruthMatrix: RwaTruthMatrixSummary;
}

// ---------- Helpers ----------

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function round2(value: number): number {
  return Number(value.toFixed(2));
}

function parsePositiveNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return null;
}

function uiAmountToRawBigInt(uiAmount: number, decimals: number): bigint {
  if (!Number.isFinite(uiAmount) || uiAmount <= 0) {
    return 1n;
  }
  const [mantissa, expStr] = uiAmount.toExponential(12).split('e');
  const exp = Number(expStr);
  const parts = mantissa.split('.');
  const digits = parts.join('');
  const fracDigits = parts[1]?.length ?? 0;
  const totalShift = exp - fracDigits + decimals;

  if (totalShift >= 0) {
    const raw = BigInt(digits) * 10n ** BigInt(totalShift);
    return raw > 0n ? raw : 1n;
  }
  const divisor = 10n ** BigInt(-totalShift);
  const raw = (BigInt(digits) + divisor / 2n) / divisor;
  return raw > 0n ? raw : 1n;
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid];
  }
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((acc, v) => acc + v, 0) / values.length;
}

async function loadCoinGeckoApiKey(): Promise<string> {
  const envKey = process.env.COINGECKO_API_KEY?.trim();
  if (envKey) {
    return envKey;
  }

  const configPath = path.join(os.homedir(), '.config', 'coingecko-cli', 'config.yaml');
  let raw: string;
  try {
    raw = await fs.readFile(configPath, 'utf8');
  } catch {
    throw new Error(
      'COINGECKO_API_KEY not found in environment and ~/.config/coingecko-cli/config.yaml could not be read.',
    );
  }

  for (const line of raw.split(/\r?\n/)) {
    const match = /^\s*api_key\s*:\s*(.+?)\s*$/.exec(line);
    if (match?.[1]) {
      let value = match[1].trim();
      const commentIdx = value.indexOf(' #');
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
        return value;
      }
    }
  }

  throw new Error('api_key entry not found in ~/.config/coingecko-cli/config.yaml.');
}

async function withRpcRetry<T>(label: string, fn: () => Promise<T>, maxAttempts = 5): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isRetryable =
        msg.includes('429') ||
        msg.includes('Too Many Requests') ||
        msg.includes('502') ||
        msg.includes('503') ||
        msg.includes('504') ||
        msg.includes('fetch failed') ||
        msg.includes('ECONNRESET');
      if (!isRetryable || attempt === maxAttempts - 1) {
        throw err;
      }
      const backoffMs = Math.min(12_000, 1000 * 2 ** attempt) + Math.floor(Math.random() * 350);
      console.warn(`[rpc-retry] ${label} attempt ${attempt + 1} failed, backing off ${backoffMs}ms`);
      await sleep(backoffMs);
    }
  }
  throw lastError;
}

class CoinGeckoClient {
  readonly #apiKey: string;
  #lastRequestAt = 0;
  readonly #minSpacingMs = 300;
  public totalRequests = 0;

  constructor(apiKey: string) {
    this.#apiKey = apiKey;
  }

  async getJson<T>(endpointPath: string): Promise<T> {
    const url = `${COINGECKO_PRO_BASE}${endpointPath}`;
    const maxAttempts = 5;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const waitMs = Math.max(0, this.#lastRequestAt + this.#minSpacingMs - Date.now());
      if (waitMs > 0) {
        await sleep(waitMs);
      }
      this.#lastRequestAt = Date.now();
      this.totalRequests += 1;

      const res = await fetch(url, {
        method: 'GET',
        headers: {
          accept: 'application/json',
          'x-cg-pro-api-key': this.#apiKey,
        },
      });

      if (res.status === 429 || res.status >= 500) {
        if (attempt === maxAttempts - 1) {
          throw new Error(`CoinGecko ${endpointPath} failed with HTTP ${res.status}`);
        }
        const retryAfterSec = Number(res.headers.get('retry-after') ?? 0);
        const backoffMs = Math.max(
          retryAfterSec > 0 ? retryAfterSec * 1000 : 0,
          Math.min(15_000, 1000 * 2 ** attempt) + Math.floor(Math.random() * 250),
        );
        console.warn(
          `[coingecko] HTTP ${res.status} on ${endpointPath}, backing off ${backoffMs}ms (attempt ${attempt + 1})`,
        );
        await sleep(backoffMs);
        continue;
      }

      if (!res.ok) {
        throw new Error(`CoinGecko ${endpointPath} failed with HTTP ${res.status}`);
      }

      return (await res.json()) as T;
    }

    throw new Error(`CoinGecko ${endpointPath} exhausted retries`);
  }
}

class JupiterPacer {
  readonly #concurrency: number;
  readonly #minSpacingMs: number;
  #active = 0;
  #queue: Array<() => void> = [];
  #nextAllowedAt = 0;

  #totalRequests = 0;
  #rateLimit429Count = 0;
  #recovered429Count = 0;
  #unrecovered429Count = 0;

  constructor(concurrency: number, minSpacingMs: number) {
    this.#concurrency = concurrency;
    this.#minSpacingMs = minSpacingMs;
  }

  getStats(): JupiterPacerStats {
    return {
      concurrency: this.#concurrency,
      minSpacingMs: this.#minSpacingMs,
      totalRequests: this.#totalRequests,
      rateLimit429Count: this.#rateLimit429Count,
      recovered429Count: this.#recovered429Count,
      unrecovered429Count: this.#unrecovered429Count,
    };
  }

  async #acquire(): Promise<void> {
    if (this.#active < this.#concurrency) {
      this.#active += 1;
      return;
    }
    await new Promise<void>((resolve) => {
      this.#queue.push(resolve);
    });
    this.#active += 1;
  }

  #release(): void {
    this.#active -= 1;
    const next = this.#queue.shift();
    if (next) {
      next();
    }
  }

  async #paceSlot(): Promise<void> {
    const now = Date.now();
    const waitMs = Math.max(0, this.#nextAllowedAt - now);
    this.#nextAllowedAt = Math.max(now, this.#nextAllowedAt) + this.#minSpacingMs;
    if (waitMs > 0) {
      await sleep(waitMs);
    }
  }

  async requestJson<T>(
    endpointPath: string,
  ): Promise<{ ok: true; status: number; data: T } | { ok: false; status: number; errorBody: string }> {
    const url = `${JUPITER_API_BASE_URL}${endpointPath}`;
    const maxAttempts = 6;
    let saw429ForCall = false;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      await this.#acquire();
      let res: Response;
      try {
        await this.#paceSlot();
        this.#totalRequests += 1;
        const headers: Record<string, string> = {
          accept: 'application/json',
        };
        if (JUPITER_API_KEY) {
          headers['x-api-key'] = JUPITER_API_KEY;
        }
        res = await fetch(url, {
          method: 'GET',
          headers,
        });
      } finally {
        this.#release();
      }

      if (res.status === 429) {
        this.#rateLimit429Count += 1;
        saw429ForCall = true;
        if (attempt === maxAttempts - 1) {
          this.#unrecovered429Count += 1;
          return { ok: false, status: 429, errorBody: 'Unrecovered HTTP 429 from Jupiter' };
        }
        const retryAfterSec = Number(res.headers.get('retry-after') ?? 0);
        const backoffMs = Math.max(
          retryAfterSec > 0 ? retryAfterSec * 1000 : 0,
          Math.min(24_000, 1500 * 2 ** attempt) + Math.floor(Math.random() * 400),
        );
        console.warn(
          `[jupiter-pacer] 429 on quote, backing off ${backoffMs}ms (attempt ${attempt + 1})`,
        );
        await sleep(backoffMs);
        continue;
      }

      if (res.status >= 500) {
        if (attempt === maxAttempts - 1) {
          return { ok: false, status: res.status, errorBody: (await res.text()).slice(0, 300) };
        }
        const backoffMs = Math.min(10_000, 1000 * 2 ** attempt) + Math.floor(Math.random() * 300);
        await sleep(backoffMs);
        continue;
      }

      if (saw429ForCall) {
        this.#recovered429Count += 1;
      }

      if (!res.ok) {
        const errorBody = (await res.text()).slice(0, 400);
        return { ok: false, status: res.status, errorBody };
      }

      const data = (await res.json()) as T;
      return { ok: true, status: res.status, data };
    }

    this.#unrecovered429Count += 1;
    return { ok: false, status: 429, errorBody: 'Exhausted Jupiter retries' };
  }
}

// ---------- Part 1: CoinGecko Megafilter + Batch On-Chain Audit + Jupiter $25k Sell Benchmark ----------

async function fetchTopGoodGtScorePools(cg: CoinGeckoClient): Promise<{
  filterQuery: string;
  candidates: CandidatePool[];
}> {
  const baseQuery =
    `/onchain/pools/megafilter?networks=solana&checks=good_gt_score` +
    `&reserve_in_usd_min=${MIN_RESERVE_USD}&h24_volume_usd_min=${MIN_H24_VOLUME_USD}` +
    `&sort=h24_volume_usd_desc&include=base_token`;

  const seenMints = new Set<string>();
  const candidates: CandidatePool[] = [];

  for (let page = 1; page <= MAX_MEGAFILTER_PAGES && candidates.length < TARGET_POOL_COUNT; page++) {
    const endpoint = `${baseQuery}&page=${page}`;
    console.log(`[coingecko] Fetching megafilter page ${page}...`);
    const resp = await cg.getJson<MegafilterResponse>(endpoint);

    const includedById = new Map<string, MegafilterIncludedToken['attributes']>();
    for (const item of resp.included ?? []) {
      if (item.type === 'token' && item.attributes) {
        includedById.set(item.id, item.attributes);
      }
    }

    const pools = resp.data ?? [];
    if (pools.length === 0) {
      break;
    }

    for (const pool of pools) {
      if (candidates.length >= TARGET_POOL_COUNT) {
        break;
      }

      const baseTokenId = pool.relationships?.base_token?.data?.id;
      const baseToken = baseTokenId ? includedById.get(baseTokenId) : undefined;
      const mint = baseToken?.address?.trim() ?? '';
      if (!mint) {
        continue;
      }

      const symbol = (baseToken?.symbol ?? '').trim() || mint.slice(0, 6);
      const upperSymbol = symbol.toUpperCase();
      if (
        EXCLUDED_STABLE_OR_SOL_MINTS.has(mint) ||
        EXCLUDED_STABLE_OR_SOL_SYMBOLS.has(upperSymbol) ||
        seenMints.has(mint)
      ) {
        continue;
      }

      const spotPriceUsd = parsePositiveNumber(pool.attributes?.base_token_price_usd);
      const poolReserveUsd = parsePositiveNumber(pool.attributes?.reserve_in_usd);
      const h24VolumeUsd = parsePositiveNumber(pool.attributes?.volume_usd?.h24);

      if (
        spotPriceUsd === null ||
        poolReserveUsd === null ||
        poolReserveUsd < MIN_RESERVE_USD ||
        h24VolumeUsd === null
      ) {
        continue;
      }

      seenMints.add(mint);
      candidates.push({
        rank: candidates.length + 1,
        poolAddress: pool.attributes?.address?.trim() || pool.id.replace(/^solana_/, ''),
        poolName: pool.attributes?.name?.trim() || `${symbol} pool`,
        dex: pool.relationships?.dex?.data?.id?.trim() || 'unknown',
        baseTokenMint: mint,
        symbol,
        name: baseToken?.name?.trim() || symbol,
        coingeckoCoinId: baseToken?.coingecko_coin_id ?? null,
        spotPriceUsd,
        poolReserveUsd,
        h24VolumeUsd,
        reportedDecimals:
          typeof baseToken?.decimals === 'number' && Number.isInteger(baseToken.decimals)
            ? baseToken.decimals
            : null,
      });
    }
  }

  if (candidates.length !== TARGET_POOL_COUNT) {
    throw new Error(
      `Expected ${TARGET_POOL_COUNT} unique non-stable, non-SOL Solana pools, got ${candidates.length}.`,
    );
  }

  return { filterQuery: `${baseQuery}&page=1`, candidates };
}

async function batchAuditCandidateMints(
  rpc: ReturnType<typeof createSolanaRpc>,
  candidates: readonly CandidatePool[],
): Promise<{
  epoch: string;
  slot: string;
  audits: Map<string, OnChainMintAudit>;
}> {
  console.log(`[rpc] Fetching epoch info + single getMultipleAccounts batch for ${candidates.length} mints...`);
  const epochInfo = await withRpcRetry('getEpochInfo', () => rpc.getEpochInfo().send());
  const currentEpoch = epochInfo.epoch;
  const nowSec = BigInt(Math.floor(Date.now() / 1000));

  const mintAddresses = candidates.map((c) => address(c.baseTokenMint));
  const multiResp = await withRpcRetry('getMultipleAccounts(top10)', () =>
    rpc.getMultipleAccounts(mintAddresses, { encoding: 'base64' }).send(),
  );

  const splMintDecoder = getSplMintDecoder();
  const t22MintDecoder = getToken2022MintDecoder();
  const audits = new Map<string, OnChainMintAudit>();

  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    const acct = multiResp.value[i];
    if (!acct) {
      throw new Error(`Mint account not found on-chain: ${candidate.symbol} (${candidate.baseTokenMint})`);
    }

    const owner = String(acct.owner);
    const tokenProgramLabel: 'SPL' | 'Token-2022' | 'Unknown' =
      owner === SPL_TOKEN_PROGRAM_ADDRESS
        ? 'SPL'
        : owner === TOKEN_2022_PROGRAM_ADDRESS
          ? 'Token-2022'
          : 'Unknown';

    const rawBytes = new Uint8Array(Buffer.from(acct.data[0], 'base64'));

    let decimals = candidate.reportedDecimals ?? 0;
    let transferFeeBps = 0;
    let scaledUiAmountMultiplier = 1;
    let hasScaledUiAmount = false;
    const extensionKinds: string[] = [];

    if (tokenProgramLabel === 'SPL') {
      const decoded = splMintDecoder.decode(rawBytes);
      decimals = decoded.decimals;
    } else if (tokenProgramLabel === 'Token-2022') {
      const decoded = t22MintDecoder.decode(rawBytes);
      decimals = decoded.decimals;

      if (isSome(decoded.extensions)) {
        for (const ext of decoded.extensions.value) {
          extensionKinds.push(ext.__kind);
          if (ext.__kind === 'TransferFeeConfig') {
            const activeFee =
              currentEpoch >= ext.newerTransferFee.epoch
                ? ext.newerTransferFee
                : ext.olderTransferFee;
            transferFeeBps = activeFee.transferFeeBasisPoints;
          } else if (ext.__kind === 'ScaledUiAmountConfig') {
            hasScaledUiAmount = true;
            scaledUiAmountMultiplier =
              nowSec >= ext.newMultiplierEffectiveTimestamp ? ext.newMultiplier : ext.multiplier;
          }
        }
      }
    }

    audits.set(candidate.baseTokenMint, {
      mint: candidate.baseTokenMint,
      exists: true,
      tokenProgram: owner,
      tokenProgramLabel,
      decimals,
      transferFeeBps,
      scaledUiAmountMultiplier,
      hasScaledUiAmount,
      extensionKinds,
    });
  }

  return {
    epoch: epochInfo.epoch.toString(),
    slot: epochInfo.absoluteSlot.toString(),
    audits,
  };
}

async function quoteExactInSellToUsdc(
  pacer: JupiterPacer,
  inputMint: string,
  amountRaw: bigint,
): Promise<
  | { kind: 'OK'; quote: JupiterQuoteResponse }
  | { kind: 'NO_ROUTES'; detail: string }
  | { kind: 'ERROR'; detail: string }
> {
  const qs = new URLSearchParams({
    inputMint,
    outputMint: BASE_ASSETS.USDC.mint,
    amount: amountRaw.toString(),
    slippageBps: '100',
  });
  const res = await pacer.requestJson<JupiterQuoteResponse>(`/swap/v1/quote?${qs.toString()}`);

  if (!res.ok) {
    const lower = res.errorBody.toLowerCase();
    if (
      res.status === 400 ||
      res.status === 404 ||
      lower.includes('no_routes') ||
      lower.includes('could not find any route') ||
      lower.includes('not tradable') ||
      lower.includes('route')
    ) {
      return { kind: 'NO_ROUTES', detail: `HTTP ${res.status}: ${res.errorBody}` };
    }
    return { kind: 'ERROR', detail: `HTTP ${res.status}: ${res.errorBody}` };
  }

  if (!res.data.outAmount || res.data.error || res.data.errorCode === 'COULD_NOT_FIND_ANY_ROUTE') {
    return {
      kind: 'NO_ROUTES',
      detail: res.data.error ?? res.data.errorCode ?? 'Missing outAmount',
    };
  }

  return { kind: 'OK', quote: res.data };
}

function classifyPoolStatus(
  quoteStatus: 'OK' | 'NO_ROUTES',
  executableValueUsd: number,
  phantomHaircutBps: number,
): PoolStatusTag {
  if (quoteStatus === 'NO_ROUTES' || executableValueUsd <= 0) {
    return 'Stranded';
  }
  if (phantomHaircutBps >= 5000) {
    return 'SevereHaircut';
  }
  if (executableValueUsd > BENCHMARK_TRADE_USD) {
    return 'PositiveSpread';
  }
  return 'Liquid';
}

async function benchmarkTopPools(
  pacer: JupiterPacer,
  candidates: readonly CandidatePool[],
  audits: Map<string, OnChainMintAudit>,
): Promise<PoolBenchmarkResult[]> {
  console.log(
    `[jupiter] Benchmarking $${BENCHMARK_TRADE_USD.toLocaleString('en-US')} exact-in sells to USDC (${candidates.length} pools, concurrency=${JUPITER_CONCURRENCY}, spacing=${JUPITER_MIN_SPACING_MS}ms)...`,
  );

  const results: PoolBenchmarkResult[] = [];

  for (const c of candidates) {
    const audit = audits.get(c.baseTokenMint);
    if (!audit) {
      throw new Error(`Missing on-chain audit for ${c.symbol} (${c.baseTokenMint})`);
    }

    const effectiveMultiplier =
      Number.isFinite(audit.scaledUiAmountMultiplier) && audit.scaledUiAmountMultiplier > 0
        ? audit.scaledUiAmountMultiplier
        : 1;
    const uiTokensForTrade = BENCHMARK_TRADE_USD / (c.spotPriceUsd * effectiveMultiplier);
    const inAmountRaw = uiAmountToRawBigInt(uiTokensForTrade, audit.decimals);

    const quoteRes = await quoteExactInSellToUsdc(pacer, c.baseTokenMint, inAmountRaw);
    if (quoteRes.kind === 'ERROR') {
      throw new Error(`Jupiter quote error for ${c.symbol} (${c.baseTokenMint}): ${quoteRes.detail}`);
    }

    if (quoteRes.kind === 'NO_ROUTES') {
      const executableValueUsd = 0;
      const phantomHaircutUsd = BENCHMARK_TRADE_USD;
      const phantomHaircutBps = 10_000;
      const statusTag = classifyPoolStatus('NO_ROUTES', executableValueUsd, phantomHaircutBps);

      results.push({
        rank: c.rank,
        symbol: c.symbol,
        name: c.name,
        baseTokenMint: c.baseTokenMint,
        poolAddress: c.poolAddress,
        poolName: c.poolName,
        dex: c.dex,
        spotPriceUsd: c.spotPriceUsd,
        poolReserveUsd: round2(c.poolReserveUsd),
        h24VolumeUsd: round2(c.h24VolumeUsd),
        tokenProgramLabel: audit.tokenProgramLabel,
        decimals: audit.decimals,
        scaledUiAmountMultiplier: effectiveMultiplier,
        transferFeeBps: audit.transferFeeBps,
        inAmountRaw: inAmountRaw.toString(),
        outAmountRaw: null,
        quoteStatus: 'NO_ROUTES',
        spotValueUsd: BENCHMARK_TRADE_USD,
        executableValueUsd,
        phantomHaircutUsd,
        phantomHaircutBps,
        jupiterPriceImpactBps: null,
        statusTag,
        routeLabels: [],
        note: quoteRes.detail,
      });

      console.log(
        `  #${String(c.rank).padStart(2, '0')} ${c.symbol.padEnd(12)} | NO_ROUTES -> Stranded | haircut=$25,000.00 (10000 bps)`,
      );
      continue;
    }

    const q = quoteRes.quote;
    const executableValueUsd = Number(q.outAmount) / 1_000_000;
    const phantomHaircutUsd = Math.max(0, BENCHMARK_TRADE_USD - executableValueUsd);
    const phantomHaircutBps = Math.max(0, Math.round((phantomHaircutUsd / BENCHMARK_TRADE_USD) * 10_000));
    const statusTag = classifyPoolStatus('OK', executableValueUsd, phantomHaircutBps);
    const jupiterPriceImpactBps =
      q.priceImpactPct !== undefined && Number.isFinite(Number(q.priceImpactPct))
        ? Math.max(0, Math.round(Math.abs(Number(q.priceImpactPct)) * 10_000))
        : null;
    const routeLabels = (q.routePlan ?? [])
      .map((rp) => rp.swapInfo?.label)
      .filter((label): label is string => Boolean(label));

    results.push({
      rank: c.rank,
      symbol: c.symbol,
      name: c.name,
      baseTokenMint: c.baseTokenMint,
      poolAddress: c.poolAddress,
      poolName: c.poolName,
      dex: c.dex,
      spotPriceUsd: c.spotPriceUsd,
      poolReserveUsd: round2(c.poolReserveUsd),
      h24VolumeUsd: round2(c.h24VolumeUsd),
      tokenProgramLabel: audit.tokenProgramLabel,
      decimals: audit.decimals,
      scaledUiAmountMultiplier: effectiveMultiplier,
      transferFeeBps: audit.transferFeeBps,
      inAmountRaw: inAmountRaw.toString(),
      outAmountRaw: q.outAmount ?? null,
      quoteStatus: 'OK',
      spotValueUsd: BENCHMARK_TRADE_USD,
      executableValueUsd: round2(executableValueUsd),
      phantomHaircutUsd: round2(phantomHaircutUsd),
      phantomHaircutBps,
      jupiterPriceImpactBps,
      statusTag,
      routeLabels,
      note: null,
    });

    console.log(
      `  #${String(c.rank).padStart(2, '0')} ${c.symbol.padEnd(12)} | exec=$${round2(executableValueUsd).toLocaleString('en-US', { minimumFractionDigits: 2 })} | haircut=$${round2(phantomHaircutUsd).toLocaleString('en-US', { minimumFractionDigits: 2 })} (${phantomHaircutBps} bps) | ${statusTag}`,
    );
  }

  return results;
}

function summarizePhantomHaircuts(pools: readonly PoolBenchmarkResult[]): PhantomHaircutSummary {
  const haircutUsdValues = pools.map((p) => p.phantomHaircutUsd);
  const haircutBpsValues = pools.map((p) => p.phantomHaircutBps);

  const totalSpotValueUsd = round2(pools.reduce((acc, p) => acc + p.spotValueUsd, 0));
  const totalExecutableValueUsd = round2(pools.reduce((acc, p) => acc + p.executableValueUsd, 0));
  const totalPhantomHaircutUsd = round2(pools.reduce((acc, p) => acc + p.phantomHaircutUsd, 0));
  const aggregateHaircutBps =
    totalSpotValueUsd > 0 ? Math.round((totalPhantomHaircutUsd / totalSpotValueUsd) * 10_000) : 0;

  let maxPool: PoolBenchmarkResult | null = null;
  for (const p of pools) {
    if (!maxPool || p.phantomHaircutUsd > maxPool.phantomHaircutUsd) {
      maxPool = p;
    }
  }

  const statusCounts: Record<PoolStatusTag, number> = {
    Liquid: 0,
    PositiveSpread: 0,
    SevereHaircut: 0,
    Stranded: 0,
  };
  for (const p of pools) {
    statusCounts[p.statusTag] += 1;
  }

  return {
    poolCount: pools.length,
    tradeSizeUsd: BENCHMARK_TRADE_USD,
    totalSpotValueUsd,
    totalExecutableValueUsd,
    totalPhantomHaircutUsd,
    aggregateHaircutBps,
    medianHaircutUsd: round2(median(haircutUsdValues)),
    medianHaircutBps: Math.round(median(haircutBpsValues)),
    meanHaircutUsd: round2(mean(haircutUsdValues)),
    meanHaircutBps: Math.round(mean(haircutBpsValues)),
    maxHaircutUsd: maxPool ? round2(maxPool.phantomHaircutUsd) : 0,
    maxHaircutBps: maxPool ? maxPool.phantomHaircutBps : 0,
    maxHaircutSymbol: maxPool ? maxPool.symbol : null,
    minHaircutUsd: haircutUsdValues.length > 0 ? round2(Math.min(...haircutUsdValues)) : 0,
    minHaircutBps: haircutBpsValues.length > 0 ? Math.min(...haircutBpsValues) : 0,
    statusCounts,
  };
}

// ---------- Part 2: 15-Mint Solana RWA Truth Matrix Scorecard ----------

function formatRungSummary(rung: SeedRung | undefined): RwaRungSummary {
  if (!rung) {
    return { status: 'MISSING', effectiveImpactBps: null, label: '—' };
  }
  if (rung.status === 'OK' && typeof rung.effectiveImpactBps === 'number') {
    return {
      status: 'OK',
      effectiveImpactBps: rung.effectiveImpactBps,
      label: `${rung.effectiveImpactBps} bps`,
    };
  }
  if (rung.status === 'NO_ROUTES') {
    return { status: 'NO_ROUTES', effectiveImpactBps: null, label: 'NO_ROUTES' };
  }
  if (rung.status === 'SHORT_CIRCUITED') {
    return { status: 'SHORT_CIRCUITED', effectiveImpactBps: null, label: 'SHORT_CIRC' };
  }
  return { status: rung.status, effectiveImpactBps: null, label: rung.status };
}

function summarizeToken2022Flags(mint: SeedMintEntry): RwaTruthSummaryRow['token2022Flags'] {
  const a = mint.audit;
  const flags: string[] = [];

  if (a.tokenProgramLabel === 'Token-2022') {
    if (a.transferFeeBps > 0) {
      flags.push(`TransferFee(${a.transferFeeBps}bps)`);
    } else if (a.extensionKinds.includes('TransferFeeConfig')) {
      flags.push('TransferFee(0bps)');
    }
    if (a.permanentDelegate) {
      flags.push('PermDelegate');
    }
    if (a.pausable) {
      flags.push(a.paused ? 'Paused' : 'Pausable');
    }
    if (a.defaultAccountStateFrozen) {
      flags.push('DefaultFrozen');
    }
    if (a.scaledUiAmount) {
      const mult = a.scaledUiAmount.effectiveMultiplier;
      const multLabel = Number.isInteger(mult) ? `${mult}x` : `${mult.toFixed(4)}x`;
      flags.push(`ScaledUI(${multLabel})`);
    }
    if (a.nonTransferable) {
      flags.push('NonTransferable');
    }
    if (a.transferHookProgramId && a.transferHookProgramId !== SYSTEM_PROGRAM_ADDRESS) {
      flags.push('TransferHook');
    }
  }

  if (mint.spoofRisk) {
    flags.push('SpoofRisk');
  }

  return {
    transferFeeBps: a.transferFeeBps,
    permanentDelegate: Boolean(a.permanentDelegate),
    pausable: a.pausable,
    paused: a.paused,
    defaultAccountStateFrozen: a.defaultAccountStateFrozen,
    scaledUiAmountMultiplier: a.scaledUiAmount?.effectiveMultiplier ?? null,
    nonTransferable: a.nonTransferable,
    transferHook: Boolean(
      a.transferHookProgramId && a.transferHookProgramId !== SYSTEM_PROGRAM_ADDRESS,
    ),
    spoofRisk: mint.spoofRisk,
    summary: flags,
  };
}

async function loadRwaTruthMatrix(): Promise<RwaTruthMatrixSummary> {
  const raw = await fs.readFile(SEED_PATH, 'utf8');
  const seed = JSON.parse(raw) as TruthRegistrySeed;

  const tierCounts: Record<TruthTier, number> = {
    Tier1Core: 0,
    Tier2Capped: 0,
    Cliff: 0,
    Unroutable: 0,
  };

  const mints: RwaTruthSummaryRow[] = seed.mints.map((m) => {
    tierCounts[m.computedTier] += 1;
    const byTarget = new Map<number, SeedRung>();
    for (const rung of m.buyLadder) {
      byTarget.set(rung.targetUsd, rung);
    }

    return {
      symbol: m.symbol,
      name: m.name,
      mint: m.mint,
      issuer: m.issuer,
      computedTier: m.computedTier,
      expectedTier: m.expectedTier,
      tierMatchesExpected: m.tierMatchesExpected,
      spotPriceUsd: m.spotPrice.spotPriceUsd,
      tokenProgramLabel: m.audit.tokenProgramLabel,
      decimals: m.audit.decimals,
      buy1k: formatRungSummary(byTarget.get(1000)),
      buy10k: formatRungSummary(byTarget.get(10000)),
      buy25k: formatRungSummary(byTarget.get(25000)),
      buy100k: formatRungSummary(byTarget.get(100000)),
      exit25k: formatRungSummary(m.exit25k),
      token2022Flags: summarizeToken2022Flags(m),
      classificationReason: m.classificationReason,
    };
  });

  return {
    sourceFile: 'data/truth-registry-seed.json',
    seedSchemaVersion: seed.schemaVersion,
    seedGeneratedAt: seed.generatedAt,
    seedEpoch: seed.epoch,
    seedSlot: seed.slot,
    totalMints: mints.length,
    tierCounts,
    mints,
  };
}

// ---------- Markdown Formatting ----------

function fmtUsd(value: number): string {
  return `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtCompactUsd(value: number): string {
  if (value >= 1_000_000) {
    return `$${(value / 1_000_000).toFixed(2)}M`;
  }
  if (value >= 1_000) {
    return `$${(value / 1_000).toFixed(1)}k`;
  }
  return fmtUsd(value);
}

function fmtPriceUsd(value: number | null): string {
  if (value === null) return '—';
  if (value >= 100) return `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (value >= 1) return `$${value.toFixed(4)}`;
  if (value >= 0.001) return `$${value.toFixed(6)}`;
  return `$${value.toExponential(4)}`;
}

function fmtPctFromBps(bps: number): string {
  return `${(bps / 100).toFixed(2)}%`;
}

function escapeMd(text: string): string {
  return text.replace(/\|/g, '\\|');
}

function renderScorecardMarkdown(scorecard: ScorecardOutput): string {
  const s = scorecard.phantomLiquidityBenchmark.summary;
  const rwa = scorecard.rwaTruthMatrix;

  const lines: string[] = [
    '# TrueLiq Solana Mainnet Scorecard',
    '',
    `> Live Solana Mainnet benchmark generated \`${scorecard.generatedAt}\` (Epoch \`${scorecard.epoch}\`, Slot \`${scorecard.slot}\`).`,
    `> ${scorecard.attribution}. Quotes via Jupiter Swap v1 (\`concurrency=${scorecard.pacerStats.concurrency}\`, \`spacing=${scorecard.pacerStats.minSpacingMs}ms\`, \`unrecovered429=${scorecard.pacerStats.unrecovered429Count}\`).`,
    '',
    '## 1. Top-10 `good_gt_score` Solana Pools — `$25,000` Phantom Liquidity Haircut',
    '',
    `Source query: \`GET ${scorecard.phantomLiquidityBenchmark.filterQuery}\` (unique non-stable, non-SOL Solana base tokens with \`reserve_in_usd >= $50k\` and \`h24_volume_usd >= $50k\`), batch-audited via a single \`@solana/kit\` \`getMultipleAccounts\` call (\`decimals\` + Token-2022 \`ScaledUiAmountConfig\`) and quoted for an exact-in \`$25,000\` sell into \`USDC\`.`,
    '',
    '### Summary Statistics (`N = 10` Pools, `$25,000` Sell Each)',
    '',
    '| Metric | USD | Basis Points | Share of `$25k` |',
    '| --- | ---: | ---: | ---: |',
    `| **Median Phantom Haircut** | ${fmtUsd(s.medianHaircutUsd)} | ${s.medianHaircutBps.toLocaleString('en-US')} bps | ${fmtPctFromBps(s.medianHaircutBps)} |`,
    `| **Mean Phantom Haircut** | ${fmtUsd(s.meanHaircutUsd)} | ${s.meanHaircutBps.toLocaleString('en-US')} bps | ${fmtPctFromBps(s.meanHaircutBps)} |`,
    `| **Max Phantom Haircut** (${s.maxHaircutSymbol ?? '—'}) | ${fmtUsd(s.maxHaircutUsd)} | ${s.maxHaircutBps.toLocaleString('en-US')} bps | ${fmtPctFromBps(s.maxHaircutBps)} |`,
    `| **Min Phantom Haircut** | ${fmtUsd(s.minHaircutUsd)} | ${s.minHaircutBps.toLocaleString('en-US')} bps | ${fmtPctFromBps(s.minHaircutBps)} |`,
    `| **Aggregate Across 10 Pools** (${fmtUsd(s.totalSpotValueUsd)} spot -> ${fmtUsd(s.totalExecutableValueUsd)} exec) | ${fmtUsd(s.totalPhantomHaircutUsd)} | ${s.aggregateHaircutBps.toLocaleString('en-US')} bps | ${fmtPctFromBps(s.aggregateHaircutBps)} |`,
    '',
    `Status breakdown: **${s.statusCounts.Liquid}** \`Liquid\` · **${s.statusCounts.PositiveSpread}** \`PositiveSpread\` · **${s.statusCounts.SevereHaircut}** \`SevereHaircut\` (\`>= 50%\`) · **${s.statusCounts.Stranded}** \`Stranded\` (\`NO_ROUTES\`).`,
    '',
    '### Per-Pool `$25,000` Exit Results',
    '',
    '| # | Token | Pool (DEX) | Program | Pool Reserve | 24h Vol | Spot Price | Spot Value | Executable USDC | Phantom Haircut | Haircut bps | Status |',
    '| ---: | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |',
  ];

  for (const p of scorecard.phantomLiquidityBenchmark.pools) {
    const programCell =
      p.scaledUiAmountMultiplier !== 1
        ? `${p.tokenProgramLabel} (${p.scaledUiAmountMultiplier}x)`
        : p.tokenProgramLabel;
    lines.push(
      `| ${p.rank} | **${escapeMd(p.symbol)}** | ${escapeMd(p.poolName)} (\`${escapeMd(p.dex)}\`) | ${programCell} | ${fmtCompactUsd(p.poolReserveUsd)} | ${fmtCompactUsd(p.h24VolumeUsd)} | ${fmtPriceUsd(p.spotPriceUsd)} | ${fmtUsd(p.spotValueUsd)} | ${fmtUsd(p.executableValueUsd)} | ${fmtUsd(p.phantomHaircutUsd)} | ${p.phantomHaircutBps.toLocaleString('en-US')} bps | \`${p.statusTag}\` |`,
    );
  }

  lines.push(
    '',
    '## 2. 15-Mint Solana RWA Truth Matrix',
    '',
    `Verified from \`${rwa.sourceFile}\` (generated \`${rwa.seedGeneratedAt}\`, Epoch \`${rwa.seedEpoch}\`, Slot \`${rwa.seedSlot}\`): **${rwa.tierCounts.Tier1Core}** \`Tier1Core\` · **${rwa.tierCounts.Tier2Capped}** \`Tier2Capped\` · **${rwa.tierCounts.Cliff}** \`Cliff\` · **${rwa.tierCounts.Unroutable}** \`Unroutable\`.`,
    '',
    '| Symbol | Issuer | Tier | Program | Spot Price | Buy `$1k` | Buy `$10k` | Buy `$25k` | Buy `$100k` | Exit `$25k` | Token-2022 / Risk Flags |',
    '| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |',
  );

  for (const m of rwa.mints) {
    const flagsCell =
      m.token2022Flags.summary.length > 0 ? m.token2022Flags.summary.join(', ') : 'None';
    lines.push(
      `| **${escapeMd(m.symbol)}** | ${escapeMd(m.issuer)} | \`${m.computedTier}\` | ${m.tokenProgramLabel} | ${fmtPriceUsd(m.spotPriceUsd)} | ${m.buy1k.label} | ${m.buy10k.label} | ${m.buy25k.label} | ${m.buy100k.label} | ${m.exit25k.label} | ${escapeMd(flagsCell)} |`,
    );
  }

  lines.push(
    '',
    '---',
    '',
    '*Data by CoinGecko API. Reproducible via `pnpm benchmark` on Solana Mainnet.*',
    '',
  );

  return lines.join('\n');
}

// ---------- Main ----------

async function main(): Promise<void> {
  const apiKey = await loadCoinGeckoApiKey();
  const cg = new CoinGeckoClient(apiKey);
  const rpc = createSolanaRpc(SOLANA_RPC_URL);
  const pacer = new JupiterPacer(JUPITER_CONCURRENCY, JUPITER_MIN_SPACING_MS);

  const { filterQuery, candidates } = await fetchTopGoodGtScorePools(cg);
  const { epoch, slot, audits } = await batchAuditCandidateMints(rpc, candidates);
  const pools = await benchmarkTopPools(pacer, candidates, audits);
  const summary = summarizePhantomHaircuts(pools);
  const rwaTruthMatrix = await loadRwaTruthMatrix();

  const pacerStats = pacer.getStats();
  if (pacerStats.unrecovered429Count > 0) {
    throw new Error(`Encountered ${pacerStats.unrecovered429Count} unrecovered HTTP 429s from Jupiter.`);
  }

  const scorecard: ScorecardOutput = {
    schemaVersion: '1.0.0',
    generatedAt: new Date().toISOString(),
    attribution: 'Data by CoinGecko API',
    network: 'solana-mainnet',
    epoch,
    slot,
    rpcBatchCalls: {
      getEpochInfo: 1,
      getMultipleAccounts: 1,
    },
    pacerStats,
    coingeckoRequests: cg.totalRequests,
    phantomLiquidityBenchmark: {
      filterQuery,
      tradeSizeUsd: BENCHMARK_TRADE_USD,
      outputMint: BASE_ASSETS.USDC.mint,
      summary,
      pools,
    },
    rwaTruthMatrix,
  };

  await fs.mkdir(BENCHMARKS_DIR, { recursive: true });
  await fs.writeFile(SCORECARD_JSON_PATH, `${JSON.stringify(scorecard, null, 2)}\n`, 'utf8');
  await fs.writeFile(SCORECARD_MD_PATH, renderScorecardMarkdown(scorecard), 'utf8');

  console.log('\n=== Benchmark Summary ===');
  console.log(`Epoch / Slot: ${epoch} / ${slot}`);
  console.log(`Pools benchmarked: ${summary.poolCount}`);
  console.log(
    `Median $25k Phantom Haircut: ${fmtUsd(summary.medianHaircutUsd)} (${summary.medianHaircutBps} bps)`,
  );
  console.log(
    `Mean   $25k Phantom Haircut: ${fmtUsd(summary.meanHaircutUsd)} (${summary.meanHaircutBps} bps)`,
  );
  console.log(
    `Max    $25k Phantom Haircut: ${fmtUsd(summary.maxHaircutUsd)} (${summary.maxHaircutBps} bps, ${summary.maxHaircutSymbol})`,
  );
  console.log(
    `Status counts: Liquid=${summary.statusCounts.Liquid}, PositiveSpread=${summary.statusCounts.PositiveSpread}, SevereHaircut=${summary.statusCounts.SevereHaircut}, Stranded=${summary.statusCounts.Stranded}`,
  );
  console.log(
    `RWA Truth Matrix: ${rwaTruthMatrix.totalMints} mints (Tier1Core=${rwaTruthMatrix.tierCounts.Tier1Core}, Tier2Capped=${rwaTruthMatrix.tierCounts.Tier2Capped}, Cliff=${rwaTruthMatrix.tierCounts.Cliff}, Unroutable=${rwaTruthMatrix.tierCounts.Unroutable})`,
  );
  console.log(
    `Jupiter pacer: requests=${pacerStats.totalRequests}, 429s=${pacerStats.rateLimit429Count}, recovered=${pacerStats.recovered429Count}, unrecovered=${pacerStats.unrecovered429Count}`,
  );
  console.log(`Wrote: ${path.relative(REPO_ROOT, SCORECARD_JSON_PATH)}`);
  console.log(`Wrote: ${path.relative(REPO_ROOT, SCORECARD_MD_PATH)}`);
}

main().catch((err) => {
  console.error('[benchmark] Fatal error:', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
