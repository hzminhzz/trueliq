import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  address,
  createSolanaRpc,
  isSome,
  signature,
  type Address,
  type Base64EncodedWireTransaction,
} from '@solana/kit';
import {
  findAssociatedTokenPda as findSplAssociatedTokenPda,
  getMintDecoder as getSplMintDecoder,
  getTokenDecoder as getSplTokenDecoder,
} from '@solana-program/token';
import {
  AccountState,
  findAssociatedTokenPda as findToken2022AssociatedTokenPda,
  getMintDecoder as getToken2022MintDecoder,
  getTokenDecoder as getToken2022TokenDecoder,
} from '@solana-program/token-2022';
import {
  BASE_ASSETS,
  BASE_ASSET_LIST,
  COIN_MARKET_IDS,
  CURATED_MINTS,
  LADDER_BUY_RUNGS_USD,
  LADDER_EXIT_RUNG_USD,
  MAX_EFFECTIVE_IMPACT_BPS,
  RWA_CHART_IDS,
  RWA_MARKET_IDS,
  SHORT_CIRCUIT_IMPACT_BPS,
  SPL_TOKEN_PROGRAM_ADDRESS,
  STABLECOIN_MINTS,
  SYSTEM_PROGRAM_ADDRESS,
  TOKEN_2022_PROGRAM_ADDRESS,
  WHALE_DISCOVERY_MINTS,
  WHALE_SEED_CANDIDATE,
  type CuratedMintConfig,
  type TruthTier,
} from './curated-mints.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const COINGECKO_PRO_BASE = 'https://pro-api.coingecko.com/api/v3';
const SOLANA_RPC_URL = process.env.SOLANA_RPC_URL?.trim() || 'https://api.mainnet-beta.solana.com';
const JUPITER_API_BASE_URL = (
  process.env.JUPITER_API_BASE_URL?.trim() || 'https://lite-api.jup.ag'
).replace(/\/+$/, '');
const JUPITER_API_KEY = process.env.JUPITER_API_KEY?.trim() || '';
const JUPITER_CONCURRENCY = Math.max(1, Number(process.env.JUPITER_CONCURRENCY ?? 1));
const JUPITER_MIN_SPACING_MS = Math.max(0, Number(process.env.JUPITER_MIN_SPACING_MS ?? 1150));

const LAMPORTS_PER_SOL = 1_000_000_000n;
const MIN_GAS_RESERVE_LAMPORTS = 50_000_000n; // 0.05 SOL
const WHALE_MIN_SOL_LAMPORTS = 500_000_000n; // 0.5 SOL

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
  readonly #minSpacingMs = 250;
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
        const bodySnippet = (await res.text()).slice(0, 240);
        throw new Error(`CoinGecko ${endpointPath} HTTP ${res.status}: ${bodySnippet}`);
      }

      return (await res.json()) as T;
    }

    throw new Error(`CoinGecko ${endpointPath} exhausted retries`);
  }
}

export interface JupiterPacerStats {
  readonly concurrency: number;
  readonly minSpacingMs: number;
  readonly totalRequests: number;
  readonly rateLimit429Count: number;
  readonly recovered429Count: number;
  readonly unrecovered429Count: number;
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
    init: { method: 'GET' | 'POST'; body?: unknown } = { method: 'GET' },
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
        if (init.body !== undefined) {
          headers['content-type'] = 'application/json';
        }
        if (JUPITER_API_KEY) {
          headers['x-api-key'] = JUPITER_API_KEY;
        }
        res = await fetch(url, {
          method: init.method,
          headers,
          body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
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
          Math.min(20_000, 1500 * 2 ** attempt) + Math.floor(Math.random() * 400),
        );
        console.warn(
          `[jupiter-pacer] 429 on ${endpointPath}, backing off ${backoffMs}ms (attempt ${attempt + 1})`,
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

// ---------- Types for Report & Seed ----------

interface ScaledUiAmountInfo {
  readonly multiplier: number;
  readonly newMultiplier: number;
  readonly newMultiplierEffectiveTimestamp: string;
  readonly effectiveMultiplier: number;
}

interface TokenAuditResult {
  readonly symbol: string;
  readonly mint: string;
  readonly exists: boolean;
  readonly tokenProgram: string;
  readonly tokenProgramLabel: 'SPL' | 'Token-2022' | 'Unknown';
  readonly decimals: number;
  readonly supplyRaw: string;
  readonly isInitialized: boolean;
  readonly mintAuthority: string | null;
  readonly freezeAuthority: string | null;
  readonly extensionKinds: readonly string[];
  readonly transferFeeBps: number;
  readonly permanentDelegate: string | null;
  readonly pausable: boolean;
  readonly paused: boolean;
  readonly defaultAccountStateFrozen: boolean;
  readonly scaledUiAmount: ScaledUiAmountInfo | null;
  readonly nonTransferable: boolean;
  readonly transferHookProgramId: string | null;
}

interface ChartSummary {
  readonly assetKey: string;
  readonly source: string;
  readonly rawPoints: number;
  readonly uniqueUtcDays: number;
  readonly minDate: string | null;
  readonly maxDate: string | null;
  readonly rawRwaUniqueUtcDays?: number;
  readonly fallbackCoinEndpoint?: string;
}

interface SpotPriceRecord {
  readonly symbol: string;
  readonly mint: string;
  readonly spotPriceUsd: number | null;
  readonly source: 'onchain' | 'coins_markets' | 'rwas_markets' | 'none';
  readonly onchainPriceUsd: number | null;
  readonly marketPriceUsd: number | null;
  readonly topPoolReserveUsd: number | null;
  readonly volume24hUsd: number | null;
}

interface LadderRungResult {
  readonly side: 'buy' | 'exit';
  readonly targetUsd: number;
  readonly status: 'OK' | 'NO_ROUTES' | 'SHORT_CIRCUITED' | 'ERROR';
  readonly inAmountRaw?: string;
  readonly outAmountRaw?: string;
  readonly inUsd?: number;
  readonly outUsd?: number;
  readonly jupiterPriceImpactBps?: number;
  readonly transferFeeBps?: number;
  readonly executionShortfallVsSpotBps?: number;
  readonly effectiveImpactBps?: number;
  readonly passedCeiling?: boolean;
  readonly routeLabels?: readonly string[];
  readonly note?: string;
}

interface MintTruthEntry {
  readonly symbol: string;
  readonly name: string;
  readonly mint: string;
  readonly coinId: string | null;
  readonly rwaId: string | null;
  readonly issuer: string;
  readonly expectedTier: TruthTier;
  readonly computedTier: TruthTier;
  readonly tierMatchesExpected: boolean;
  readonly classificationReason: string;
  readonly commodityCapUsd: number | null;
  readonly spoofRisk: boolean;
  readonly audit: TokenAuditResult;
  readonly spotPrice: SpotPriceRecord;
  readonly buyLadder: readonly LadderRungResult[];
  readonly exit25k: LadderRungResult;
}

interface WhaleHoldingSummary {
  readonly mint: string;
  readonly symbol: string;
  readonly balanceUi: number;
  readonly priceUsd: number;
  readonly spotValueUsd: number;
  readonly isStable: boolean;
  readonly isSol: boolean;
}

interface WhalePreset {
  readonly label: string;
  readonly address: string;
  readonly solBalance: number;
  readonly solLamports: string;
  readonly analyzedNavUsd: number;
  readonly pricedNonStableCount: number;
  readonly topHoldings: readonly WhaleHoldingSummary[];
}

interface SimulationLegResult {
  readonly legLabel: string;
  readonly tokenProgramLabel: 'SPL' | 'Token-2022';
  readonly inputMint: string;
  readonly outputMint: string;
  readonly outputSymbol: string;
  readonly inputLamports: string;
  readonly quotedOutAmountRaw: string;
  readonly destAta: string;
  readonly preDestBalanceRaw: string;
  readonly postDestBalanceRaw: string;
  readonly deltaDestBalanceRaw: string;
  readonly deltaOffset64Raw: string;
  readonly deltaMatchesOffset64: boolean;
  readonly err: unknown;
  readonly unitsConsumed: number | null;
  readonly postTokenBalancesReturned: boolean;
  readonly postTokenBalancesCount: number;
  readonly accountsReturnedCount: number;
  readonly innerInstructionsCount: number;
}

// ---------- Helpers ----------

function toUtcDay(timestampRaw: number): string {
  const ms = timestampRaw < 1e12 ? timestampRaw * 1000 : timestampRaw;
  return new Date(ms).toISOString().slice(0, 10);
}

function normalizeDailySeries(points: unknown): Map<string, number> {
  const map = new Map<string, number>();
  if (!Array.isArray(points)) {
    return map;
  }
  for (const item of points) {
    if (!Array.isArray(item) || item.length < 2) {
      continue;
    }
    const ts = Number(item[0]);
    const price = Number(item[1]);
    if (Number.isFinite(ts) && Number.isFinite(price) && price > 0) {
      map.set(toUtcDay(ts), price);
    }
  }
  return map;
}

function computeOverlapDates(seriesList: readonly Map<string, number>[]): string[] {
  if (seriesList.length === 0) return [];
  const [first, ...rest] = seriesList;
  const overlap: string[] = [];
  for (const day of first.keys()) {
    if (rest.every((s) => s.has(day))) {
      overlap.push(day);
    }
  }
  overlap.sort();
  return overlap;
}

function asFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return null;
}

function readU64LeAtOffset(bytes: Uint8Array, offset: number): bigint {
  if (bytes.length < offset + 8) {
    throw new Error(`Account data too short (${bytes.length} bytes) for u64 at offset ${offset}`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getBigUint64(offset, true);
}

// ---------- Assertion 1: Token-2022 On-Chain Audit ----------

async function runAssertion1(
  rpc: ReturnType<typeof createSolanaRpc>,
): Promise<{
  passed: boolean;
  currentEpoch: string;
  slot: string;
  audits: Map<string, TokenAuditResult>;
  list: TokenAuditResult[];
}> {
  console.log('\n=== Assertion 1: Token-2022 On-Chain Audit (Single Batched getMultipleAccounts) ===');
  const epochInfo = await withRpcRetry('getEpochInfo', () => rpc.getEpochInfo().send());
  const currentEpoch = epochInfo.epoch;
  const nowSec = BigInt(Math.floor(Date.now() / 1000));

  const targets: Array<{ symbol: string; mint: string }> = [
    ...BASE_ASSET_LIST.map((b) => ({ symbol: b.symbol, mint: b.mint })),
    ...CURATED_MINTS.map((m) => ({ symbol: m.symbol, mint: m.mint })),
  ];

  const addresses = targets.map((t) => address(t.mint));
  const multiResp = await withRpcRetry('getMultipleAccounts(17 mints)', () =>
    rpc.getMultipleAccounts(addresses, { encoding: 'base64' }).send(),
  );

  const splMintDecoder = getSplMintDecoder();
  const t22MintDecoder = getToken2022MintDecoder();
  const audits = new Map<string, TokenAuditResult>();
  const list: TokenAuditResult[] = [];

  for (let i = 0; i < targets.length; i++) {
    const target = targets[i];
    const acct = multiResp.value[i];
    if (!acct) {
      const missing: TokenAuditResult = {
        symbol: target.symbol,
        mint: target.mint,
        exists: false,
        tokenProgram: 'MISSING',
        tokenProgramLabel: 'Unknown',
        decimals: 0,
        supplyRaw: '0',
        isInitialized: false,
        mintAuthority: null,
        freezeAuthority: null,
        extensionKinds: [],
        transferFeeBps: 0,
        permanentDelegate: null,
        pausable: false,
        paused: false,
        defaultAccountStateFrozen: false,
        scaledUiAmount: null,
        nonTransferable: false,
        transferHookProgramId: null,
      };
      audits.set(target.mint, missing);
      list.push(missing);
      continue;
    }

    const owner = String(acct.owner);
    const tokenProgramLabel: 'SPL' | 'Token-2022' | 'Unknown' =
      owner === SPL_TOKEN_PROGRAM_ADDRESS
        ? 'SPL'
        : owner === TOKEN_2022_PROGRAM_ADDRESS
          ? 'Token-2022'
          : 'Unknown';

    const rawBytes = new Uint8Array(Buffer.from(acct.data[0], 'base64'));

    let decimals = 0;
    let supplyRaw = '0';
    let isInitialized = false;
    let mintAuthority: string | null = null;
    let freezeAuthority: string | null = null;
    const extensionKinds: string[] = [];
    let transferFeeBps = 0;
    let permanentDelegate: string | null = null;
    let pausable = false;
    let paused = false;
    let defaultAccountStateFrozen = false;
    let scaledUiAmount: ScaledUiAmountInfo | null = null;
    let nonTransferable = false;
    let transferHookProgramId: string | null = null;

    if (tokenProgramLabel === 'SPL') {
      const decoded = splMintDecoder.decode(rawBytes);
      decimals = decoded.decimals;
      supplyRaw = decoded.supply.toString();
      isInitialized = decoded.isInitialized;
      mintAuthority = isSome(decoded.mintAuthority) ? String(decoded.mintAuthority.value) : null;
      freezeAuthority = isSome(decoded.freezeAuthority)
        ? String(decoded.freezeAuthority.value)
        : null;
    } else if (tokenProgramLabel === 'Token-2022') {
      const decoded = t22MintDecoder.decode(rawBytes);
      decimals = decoded.decimals;
      supplyRaw = decoded.supply.toString();
      isInitialized = decoded.isInitialized;
      mintAuthority = isSome(decoded.mintAuthority) ? String(decoded.mintAuthority.value) : null;
      freezeAuthority = isSome(decoded.freezeAuthority)
        ? String(decoded.freezeAuthority.value)
        : null;

      if (isSome(decoded.extensions)) {
        for (const ext of decoded.extensions.value) {
          extensionKinds.push(ext.__kind);
          switch (ext.__kind) {
            case 'TransferFeeConfig': {
              const activeFee =
                currentEpoch >= ext.newerTransferFee.epoch
                  ? ext.newerTransferFee
                  : ext.olderTransferFee;
              transferFeeBps = activeFee.transferFeeBasisPoints;
              break;
            }
            case 'PermanentDelegate': {
              permanentDelegate = String(ext.delegate);
              break;
            }
            case 'PausableConfig': {
              pausable = true;
              paused = ext.paused;
              break;
            }
            case 'DefaultAccountState': {
              defaultAccountStateFrozen = ext.state === AccountState.Frozen;
              break;
            }
            case 'ScaledUiAmountConfig': {
              const effectiveMultiplier =
                nowSec >= ext.newMultiplierEffectiveTimestamp ? ext.newMultiplier : ext.multiplier;
              scaledUiAmount = {
                multiplier: ext.multiplier,
                newMultiplier: ext.newMultiplier,
                newMultiplierEffectiveTimestamp: ext.newMultiplierEffectiveTimestamp.toString(),
                effectiveMultiplier,
              };
              break;
            }
            case 'NonTransferable': {
              nonTransferable = true;
              break;
            }
            case 'TransferHook': {
              const hookId = String(ext.programId);
              transferHookProgramId = hookId === SYSTEM_PROGRAM_ADDRESS ? null : hookId;
              break;
            }
            default:
              break;
          }
        }
      }
    }

    const result: TokenAuditResult = {
      symbol: target.symbol,
      mint: target.mint,
      exists: true,
      tokenProgram: owner,
      tokenProgramLabel,
      decimals,
      supplyRaw,
      isInitialized,
      mintAuthority,
      freezeAuthority,
      extensionKinds,
      transferFeeBps,
      permanentDelegate,
      pausable,
      paused,
      defaultAccountStateFrozen,
      scaledUiAmount,
      nonTransferable,
      transferHookProgramId,
    };
    audits.set(target.mint, result);
    list.push(result);

    const extSummary =
      extensionKinds.length > 0
        ? `exts=[${extensionKinds.join(',')}] fee=${transferFeeBps}bps frozen=${defaultAccountStateFrozen} permDel=${permanentDelegate ? 'yes' : 'no'} pausable=${pausable}(${paused}) scaled=${scaledUiAmount ? scaledUiAmount.effectiveMultiplier : 'no'} nonXfer=${nonTransferable} hook=${transferHookProgramId ?? 'none'}`
        : 'no-extensions';
    console.log(
      `  ${target.symbol.padEnd(10)} | ${tokenProgramLabel.padEnd(10)} | dec=${decimals} | ${extSummary}`,
    );
  }

  const passed = list.every(
    (a) => a.exists && a.isInitialized && a.tokenProgramLabel !== 'Unknown',
  );
  console.log(`Assertion 1 passed=${passed} (epoch=${currentEpoch}, slot=${multiResp.context.slot})`);

  return {
    passed,
    currentEpoch: currentEpoch.toString(),
    slot: multiResp.context.slot.toString(),
    audits,
    list,
  };
}

// ---------- Assertion 2: CoinGecko Analyst+ Schema, Spot Prices & 365d Charts ----------

interface RwaMarketRow {
  readonly id?: string;
  readonly symbol?: string;
  readonly name?: string;
  readonly [key: string]: unknown;
}

interface CoinMarketRow {
  readonly id?: string;
  readonly symbol?: string;
  readonly current_price?: number;
  readonly market_cap?: number;
  readonly total_volume?: number;
  readonly [key: string]: unknown;
}

interface OnchainTokenMultiResponse {
  readonly data?: Array<{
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
    };
    readonly relationships?: {
      readonly top_pools?: {
        readonly data?: Array<{ readonly id: string; readonly type: string }>;
      };
    };
  }>;
  readonly included?: Array<{
    readonly id?: string;
    readonly type?: string;
    readonly attributes?: {
      readonly address?: string;
      readonly name?: string;
      readonly reserve_in_usd?: string | number | null;
      readonly volume_usd?: { readonly h24?: string | number | null };
    };
  }>;
}

interface CoinMarketChartResponse {
  readonly prices?: unknown;
}

interface RwaMarketChartResponse {
  readonly tokenized_prices?: unknown;
  readonly underlying_prices?: unknown;
  readonly prices?: unknown;
}

function extractRwaPriceUsd(row: RwaMarketRow): number | null {
  const tokenizedMarketData = row.tokenized_market_data;
  if (tokenizedMarketData && typeof tokenizedMarketData === 'object') {
    const tmd = tokenizedMarketData as Record<string, unknown>;
    const nestedPrice = asFiniteNumber(tmd.current_price ?? tmd.price_usd ?? tmd.price);
    if (nestedPrice !== null && nestedPrice > 0) {
      return nestedPrice;
    }
  }
  const candidateKeys = [
    'tokenized_price',
    'current_price',
    'price_usd',
    'underlying_price',
    'price',
  ];
  for (const key of candidateKeys) {
    const val = row[key];
    const num = asFiniteNumber(val);
    if (num !== null && num > 0) {
      return num;
    }
    if (val && typeof val === 'object' && 'usd' in (val as Record<string, unknown>)) {
      const nested = asFiniteNumber((val as Record<string, unknown>).usd);
      if (nested !== null && nested > 0) {
        return nested;
      }
    }
  }
  return null;
}

async function runAssertion2(cg: CoinGeckoClient): Promise<{
  passed: boolean;
  rwaMarketsSchemaKeys: string[];
  rwaMarketsCount: number;
  coinsMarketsCount: number;
  onchainTokensCount: number;
  spotPrices: Map<string, SpotPriceRecord>;
  spotPriceList: SpotPriceRecord[];
  chartSummaries: ChartSummary[];
  rawRwaCore8OverlapDays: number;
  core8OverlapDays: number;
  core8DateRange: { minDate: string | null; maxDate: string | null };
  syrupUsdcDays: number;
  all9OverlapDays: number;
  dailyPriceSeries: Record<string, Array<[string, number]>>;
}> {
  console.log('\n=== Assertion 2: CoinGecko Analyst+ Schema, Spot Prices & 365d Chart Alignment ===');

  const rwaMarketsPath = `/rwas/markets?ids=${RWA_MARKET_IDS.join(',')}&price_change_percentage=24h,7d,30d,1y`;
  const coinsMarketsPath = `/coins/markets?vs_currency=usd&ids=${COIN_MARKET_IDS.join(',')}`;
  const all15MintsCsv = CURATED_MINTS.map((m) => m.mint).join(',');
  const onchainMultiPath = `/onchain/networks/solana/tokens/multi/${all15MintsCsv}?include=top_pools&include_composition=true`;

  const [rwaMarketsRaw, coinsMarketsRaw, onchainMultiRaw] = await Promise.all([
    cg.getJson<RwaMarketRow[] | { data?: RwaMarketRow[] }>(rwaMarketsPath),
    cg.getJson<CoinMarketRow[]>(coinsMarketsPath),
    cg.getJson<OnchainTokenMultiResponse>(onchainMultiPath),
  ]);

  const rwaMarkets: RwaMarketRow[] = Array.isArray(rwaMarketsRaw)
    ? rwaMarketsRaw
    : Array.isArray(rwaMarketsRaw?.data)
      ? rwaMarketsRaw.data
      : [];
  const rwaMarketsSchemaKeys =
    rwaMarkets.length > 0 ? Object.keys(rwaMarkets[0]).sort() : [];
  console.log(`  /rwas/markets rows=${rwaMarkets.length}, keys=[${rwaMarketsSchemaKeys.join(', ')}]`);

  const rwaMarketById = new Map<string, RwaMarketRow>();
  for (const row of rwaMarkets) {
    if (typeof row.id === 'string') {
      rwaMarketById.set(row.id, row);
    }
  }

  const coinMarketById = new Map<string, CoinMarketRow>();
  for (const row of coinsMarketsRaw) {
    if (typeof row.id === 'string') {
      coinMarketById.set(row.id, row);
    }
  }
  console.log(`  /coins/markets rows=${coinsMarketsRaw.length}`);

  const includedPoolsById = new Map<string, { reserveUsd: number | null; volume24hUsd: number | null }>();
  for (const inc of onchainMultiRaw.included ?? []) {
    if (inc.id) {
      includedPoolsById.set(inc.id, {
        reserveUsd: asFiniteNumber(inc.attributes?.reserve_in_usd),
        volume24hUsd: asFiniteNumber(inc.attributes?.volume_usd?.h24),
      });
    }
  }

  const onchainByMint = new Map<
    string,
    {
      priceUsd: number | null;
      topPoolReserveUsd: number | null;
      volume24hUsd: number | null;
    }
  >();
  for (const item of onchainMultiRaw.data ?? []) {
    const addr = item.attributes?.address;
    if (!addr) continue;
    const priceUsd = asFiniteNumber(item.attributes?.price_usd);
    const vol24 = asFiniteNumber(item.attributes?.volume_usd?.h24);
    const totalReserve = asFiniteNumber(item.attributes?.total_reserve_in_usd);
    let topPoolReserveUsd = totalReserve;
    const topPools = item.relationships?.top_pools?.data ?? [];
    for (const poolRef of topPools) {
      const poolInfo = includedPoolsById.get(poolRef.id);
      if (poolInfo?.reserveUsd !== null && poolInfo?.reserveUsd !== undefined) {
        topPoolReserveUsd = Math.max(topPoolReserveUsd ?? 0, poolInfo.reserveUsd);
      }
    }
    onchainByMint.set(addr, {
      priceUsd,
      topPoolReserveUsd,
      volume24hUsd: vol24,
    });
  }
  console.log(`  /onchain/tokens/multi rows=${onchainMultiRaw.data?.length ?? 0}`);

  const spotPrices = new Map<string, SpotPriceRecord>();
  const spotPriceList: SpotPriceRecord[] = [];

  // Base assets spot prices
  for (const base of BASE_ASSET_LIST) {
    const marketPrice = asFiniteNumber(coinMarketById.get(base.coinId)?.current_price);
    const rec: SpotPriceRecord = {
      symbol: base.symbol,
      mint: base.mint,
      spotPriceUsd: marketPrice,
      source: marketPrice !== null ? 'coins_markets' : 'none',
      onchainPriceUsd: null,
      marketPriceUsd: marketPrice,
      topPoolReserveUsd: null,
      volume24hUsd: asFiniteNumber(coinMarketById.get(base.coinId)?.total_volume),
    };
    spotPrices.set(base.mint, rec);
    spotPriceList.push(rec);
  }

  // 15 Curated mints spot prices
  for (const m of CURATED_MINTS) {
    const onchain = onchainByMint.get(m.mint);
    const onchainPrice = onchain?.priceUsd ?? null;
    const coinMarketPrice = m.coinId
      ? asFiniteNumber(coinMarketById.get(m.coinId)?.current_price)
      : null;
    const rwaMarketPrice = m.rwaId
      ? extractRwaPriceUsd(rwaMarketById.get(m.rwaId) ?? {})
      : null;
    const marketPrice = coinMarketPrice ?? rwaMarketPrice;

    let spotPriceUsd: number | null = null;
    let source: SpotPriceRecord['source'] = 'none';
    if (onchainPrice !== null && onchainPrice > 0) {
      spotPriceUsd = onchainPrice;
      source = 'onchain';
    } else if (coinMarketPrice !== null && coinMarketPrice > 0) {
      spotPriceUsd = coinMarketPrice;
      source = 'coins_markets';
    } else if (rwaMarketPrice !== null && rwaMarketPrice > 0) {
      spotPriceUsd = rwaMarketPrice;
      source = 'rwas_markets';
    }

    const rec: SpotPriceRecord = {
      symbol: m.symbol,
      mint: m.mint,
      spotPriceUsd,
      source,
      onchainPriceUsd: onchainPrice,
      marketPriceUsd: marketPrice,
      topPoolReserveUsd: onchain?.topPoolReserveUsd ?? null,
      volume24hUsd: onchain?.volume24hUsd ?? null,
    };
    spotPrices.set(m.mint, rec);
    spotPriceList.push(rec);
    console.log(
      `  spot ${m.symbol.padEnd(10)} | $${spotPriceUsd !== null ? spotPriceUsd.toFixed(4) : 'null'} (${source}) | onchain=${onchainPrice !== null ? onchainPrice.toFixed(4) : 'null'} | mkt=${marketPrice !== null ? marketPrice.toFixed(4) : 'null'}`,
    );
  }

  // 365d charts
  const rwaFallbackCoinIdByRwaId = new Map<string, string>();
  for (const m of CURATED_MINTS) {
    if (m.rwaId && m.coinId && !rwaFallbackCoinIdByRwaId.has(m.rwaId)) {
      rwaFallbackCoinIdByRwaId.set(m.rwaId, m.coinId);
    }
  }

  const chartJobs: Array<{
    assetKey: string;
    endpoint: string;
    kind: 'coin' | 'rwa';
    fallbackCoinId?: string;
  }> = [
    { assetKey: 'SOL', endpoint: '/coins/solana/market_chart?vs_currency=usd&days=365', kind: 'coin' },
    {
      assetKey: 'syrupUSDC',
      endpoint: '/coins/syrupusdc/market_chart?vs_currency=usd&days=365',
      kind: 'coin',
    },
    {
      assetKey: 'USDY',
      endpoint: '/coins/ondo-us-dollar-yield/market_chart?vs_currency=usd&days=365',
      kind: 'coin',
    },
    ...RWA_CHART_IDS.map((rwaId) => ({
      assetKey: rwaId,
      endpoint: `/rwas/${rwaId}/market_chart?days=365`,
      kind: 'rwa' as const,
      fallbackCoinId: rwaFallbackCoinIdByRwaId.get(rwaId),
    })),
  ];

  const rawSeriesByAsset = new Map<string, Map<string, number>>();
  const seriesByAsset = new Map<string, Map<string, number>>();
  const chartSummaries: ChartSummary[] = [];
  const dailyPriceSeries: Record<string, Array<[string, number]>> = {};

  for (const job of chartJobs) {
    let rawPoints: unknown = [];
    if (job.kind === 'coin') {
      const resp = await cg.getJson<CoinMarketChartResponse>(job.endpoint);
      rawPoints = resp.prices ?? [];
    } else {
      const resp = await cg.getJson<RwaMarketChartResponse>(job.endpoint);
      rawPoints = resp.tokenized_prices ?? resp.underlying_prices ?? resp.prices ?? [];
    }

    const rawDailyMap = normalizeDailySeries(rawPoints);
    rawSeriesByAsset.set(job.assetKey, rawDailyMap);

    let effectiveMap = rawDailyMap;
    let effectiveSource = job.endpoint;
    let effectiveRawCount = Array.isArray(rawPoints) ? rawPoints.length : 0;
    let fallbackCoinEndpoint: string | undefined;

    if (job.kind === 'rwa' && rawDailyMap.size < 300 && job.fallbackCoinId) {
      const fbEndpoint = `/coins/${job.fallbackCoinId}/market_chart?vs_currency=usd&days=365`;
      const fbResp = await cg.getJson<CoinMarketChartResponse>(fbEndpoint);
      const fbPoints = fbResp.prices ?? [];
      const fbMap = normalizeDailySeries(fbPoints);
      if (fbMap.size > rawDailyMap.size) {
        effectiveMap = fbMap;
        effectiveSource = fbEndpoint;
        effectiveRawCount = Array.isArray(fbPoints) ? fbPoints.length : 0;
        fallbackCoinEndpoint = fbEndpoint;
      }
    }

    seriesByAsset.set(job.assetKey, effectiveMap);
    const sortedEntries = [...effectiveMap.entries()].sort(([a], [b]) => a.localeCompare(b));
    dailyPriceSeries[job.assetKey] = sortedEntries;

    const summary: ChartSummary = {
      assetKey: job.assetKey,
      source: effectiveSource,
      rawPoints: effectiveRawCount,
      uniqueUtcDays: sortedEntries.length,
      minDate: sortedEntries[0]?.[0] ?? null,
      maxDate: sortedEntries[sortedEntries.length - 1]?.[0] ?? null,
      ...(fallbackCoinEndpoint
        ? { rawRwaUniqueUtcDays: rawDailyMap.size, fallbackCoinEndpoint }
        : {}),
    };
    chartSummaries.push(summary);
    const fbNote = fallbackCoinEndpoint
      ? ` (rwa_endpoint=${rawDailyMap.size}d -> fallback ${job.fallbackCoinId})`
      : '';
    console.log(
      `  chart ${job.assetKey.padEnd(26)} | days=${summary.uniqueUtcDays} (${summary.minDate} .. ${summary.maxDate})${fbNote}`,
    );
  }

  // Core 8-asset overlap: SOL + USDY + SPYx + QQQx + NVDAx + TSLAx + GLDx + XAUT0
  const core8Keys = [
    'SOL',
    'USDY',
    'spdr-s-p-500-etf-trust',
    'invesco-qqq-etf',
    'nvidia',
    'tesla',
    'spdr-gold-shares',
    'gold',
  ];
  const rawRwaCore8Series = core8Keys.map(
    (k) => rawSeriesByAsset.get(k) ?? new Map<string, number>(),
  );
  const rawRwaCore8OverlapDays = computeOverlapDates(rawRwaCore8Series).length;

  const core8Series = core8Keys.map((k) => seriesByAsset.get(k) ?? new Map<string, number>());
  const core8Overlap = computeOverlapDates(core8Series);
  const core8OverlapDays = core8Overlap.length;

  const syrupUsdcDays = seriesByAsset.get('syrupUSDC')?.size ?? 0;
  const all9Series = [...core8Series, seriesByAsset.get('syrupUSDC') ?? new Map<string, number>()];
  const all9OverlapDays = computeOverlapDates(all9Series).length;

  const solPrice = spotPrices.get(BASE_ASSETS.SOL.mint)?.spotPriceUsd ?? null;
  const usdcPrice = spotPrices.get(BASE_ASSETS.USDC.mint)?.spotPriceUsd ?? null;

  const passed =
    rwaMarkets.length >= 6 &&
    coinsMarketsRaw.length === 4 &&
    solPrice !== null &&
    usdcPrice !== null &&
    core8OverlapDays >= 300;

  console.log(
    `  Aligned overlap: core8=${core8OverlapDays} days (raw /rwas only=${rawRwaCore8OverlapDays}d, range=${core8Overlap[0] ?? 'n/a'}..${core8Overlap[core8Overlap.length - 1] ?? 'n/a'}), syrupUSDC=${syrupUsdcDays} days, all9=${all9OverlapDays} days`,
  );
  console.log(`Assertion 2 passed=${passed}`);

  return {
    passed,
    rwaMarketsSchemaKeys,
    rwaMarketsCount: rwaMarkets.length,
    coinsMarketsCount: coinsMarketsRaw.length,
    onchainTokensCount: onchainMultiRaw.data?.length ?? 0,
    spotPrices,
    spotPriceList,
    chartSummaries,
    rawRwaCore8OverlapDays,
    core8OverlapDays,
    core8DateRange: {
      minDate: core8Overlap[0] ?? null,
      maxDate: core8Overlap[core8Overlap.length - 1] ?? null,
    },
    syrupUsdcDays,
    all9OverlapDays,
    dailyPriceSeries,
  };
}

// ---------- Assertion 3: Jupiter v1 Two-Way Ladder + Exact Q11 Tier Classification ----------

interface JupiterQuoteResponse {
  readonly inputMint: string;
  readonly inAmount: string;
  readonly outputMint: string;
  readonly outAmount: string;
  readonly otherAmountThreshold?: string;
  readonly swapMode?: string;
  readonly slippageBps?: number;
  readonly priceImpactPct?: string;
  readonly routePlan?: Array<{
    readonly swapInfo?: {
      readonly label?: string;
      readonly ammKey?: string;
    };
  }>;
  readonly error?: string;
  readonly errorCode?: string;
}

function classifyTier(params: {
  cfg: CuratedMintConfig;
  audit: TokenAuditResult;
  buyLadder: readonly LadderRungResult[];
  exit25k: LadderRungResult;
}): { tier: TruthTier; reason: string } {
  const { cfg, audit, buyLadder, exit25k } = params;

  if (cfg.spoofRisk) {
    return { tier: 'Unroutable', reason: 'Spoof Risk flagged on unverified mint' };
  }
  if (audit.defaultAccountStateFrozen) {
    return { tier: 'Unroutable', reason: 'Token-2022 DefaultAccountState is Frozen' };
  }
  if (audit.nonTransferable) {
    return { tier: 'Unroutable', reason: 'Token-2022 NonTransferable extension active' };
  }

  const buy1k = buyLadder.find((r) => r.targetUsd === 1000);
  if (!buy1k || buy1k.status === 'NO_ROUTES' || buy1k.status === 'ERROR') {
    return { tier: 'Unroutable', reason: 'NO_ROUTES at $1,000 buy probe' };
  }

  const buy10k = buyLadder.find((r) => r.targetUsd === 10000);
  const buy25k = buyLadder.find((r) => r.targetUsd === 25000);
  const buy100k = buyLadder.find((r) => r.targetUsd === 100000);

  const passesRung = (r: LadderRungResult | undefined): boolean =>
    Boolean(r && r.status === 'OK' && r.passedCeiling === true);

  if (!passesRung(buy10k)) {
    return {
      tier: 'Cliff',
      reason: `Failed $10k buy (${buy10k?.status ?? 'missing'}, impact=${buy10k?.effectiveImpactBps ?? 'n/a'}bps)`,
    };
  }
  if (!passesRung(buy25k)) {
    return {
      tier: 'Cliff',
      reason: `Failed $25k buy (${buy25k?.status ?? 'missing'}, impact=${buy25k?.effectiveImpactBps ?? 'n/a'}bps)`,
    };
  }
  if (!passesRung(exit25k)) {
    return {
      tier: 'Cliff',
      reason: `Failed $25k exit (${exit25k.status}, impact=${exit25k.effectiveImpactBps ?? 'n/a'}bps)`,
    };
  }

  if (cfg.commodityCapUsd !== undefined) {
    const capNote = passesRung(buy100k)
      ? `Passed through $100k buy + $25k exit; commodity cap $${cfg.commodityCapUsd}`
      : `Passed $25k two-way; failed $100k buy (${buy100k?.effectiveImpactBps ?? 'n/a'}bps) + commodity cap $${cfg.commodityCapUsd}`;
    return { tier: 'Tier2Capped', reason: capNote };
  }

  if (!passesRung(buy100k)) {
    return {
      tier: 'Tier2Capped',
      reason: `Passed $25k two-way; failed $100k buy (${buy100k?.status ?? 'missing'}, impact=${buy100k?.effectiveImpactBps ?? 'n/a'}bps)`,
    };
  }

  return {
    tier: 'Tier1Core',
    reason: `Passed $1k-$100k buy + $25k exit within <=${MAX_EFFECTIVE_IMPACT_BPS}bps ceiling`,
  };
}

async function quoteJupiterLeg(
  pacer: JupiterPacer,
  inputMint: string,
  outputMint: string,
  amountRaw: bigint,
  slippageBps = 100,
): Promise<
  | { kind: 'OK'; quote: JupiterQuoteResponse }
  | { kind: 'NO_ROUTES'; detail: string }
  | { kind: 'ERROR'; detail: string }
> {
  const qs = new URLSearchParams({
    inputMint,
    outputMint,
    amount: amountRaw.toString(),
    slippageBps: String(slippageBps),
  });
  const res = await pacer.requestJson<JupiterQuoteResponse>(`/swap/v1/quote?${qs.toString()}`, {
    method: 'GET',
  });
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

async function runAssertion3(
  pacer: JupiterPacer,
  audits: Map<string, TokenAuditResult>,
  spotPrices: Map<string, SpotPriceRecord>,
): Promise<{
  passed: boolean;
  entries: MintTruthEntry[];
  routableMatches: boolean;
  unroutableMatches: boolean;
  rejectedMatches: boolean;
  exactTierMatches: number;
  tierDrifts: Array<{
    symbol: string;
    expectedTier: TruthTier;
    computedTier: TruthTier;
    reason: string;
  }>;
  pacerStatsAfterAssertion3: JupiterPacerStats;
}> {
  console.log('\n=== Assertion 3: Jupiter v1 Two-Way Ladder + Exact Q11 Tier Classification ===');
  const entries: MintTruthEntry[] = [];
  const usdcMint = BASE_ASSETS.USDC.mint;

  for (const cfg of CURATED_MINTS) {
    const audit = audits.get(cfg.mint);
    const spot = spotPrices.get(cfg.mint);
    if (!audit || !spot) {
      throw new Error(`Missing audit or spot record for ${cfg.symbol} (${cfg.mint})`);
    }

    const shortCircuitReason = cfg.spoofRisk
      ? 'Spoof Risk'
      : audit.defaultAccountStateFrozen
        ? 'DefaultAccountState Frozen'
        : audit.nonTransferable
          ? 'NonTransferable'
          : null;

    const buyLadder: LadderRungResult[] = [];
    let exit25k: LadderRungResult = {
      side: 'exit',
      targetUsd: LADDER_EXIT_RUNG_USD,
      status: 'SHORT_CIRCUITED',
      note: 'Skipped because $25k buy did not pass ceiling',
    };

    const effectiveMultiplier = audit.scaledUiAmount?.effectiveMultiplier ?? 1;

    if (shortCircuitReason) {
      for (const rungUsd of LADDER_BUY_RUNGS_USD) {
        buyLadder.push({
          side: 'buy',
          targetUsd: rungUsd,
          status: 'SHORT_CIRCUITED',
          note: shortCircuitReason,
        });
      }
      exit25k = {
        side: 'exit',
        targetUsd: LADDER_EXIT_RUNG_USD,
        status: 'SHORT_CIRCUITED',
        note: shortCircuitReason,
      };
    } else {
      let stoppedBuy = false;
      let stopNote = '';

      for (const rungUsd of LADDER_BUY_RUNGS_USD) {
        if (stoppedBuy) {
          buyLadder.push({
            side: 'buy',
            targetUsd: rungUsd,
            status: 'SHORT_CIRCUITED',
            note: stopNote,
          });
          continue;
        }

        const inAmountRaw = BigInt(rungUsd) * 1_000_000n;
        const quoteRes = await quoteJupiterLeg(pacer, usdcMint, cfg.mint, inAmountRaw);

        if (quoteRes.kind !== 'OK') {
          buyLadder.push({
            side: 'buy',
            targetUsd: rungUsd,
            status: quoteRes.kind,
            inAmountRaw: inAmountRaw.toString(),
            inUsd: rungUsd,
            note: quoteRes.detail,
          });
          if (quoteRes.kind === 'NO_ROUTES') {
            stoppedBuy = true;
            stopNote = `Short-circuited after NO_ROUTES at $${rungUsd}`;
          }
          continue;
        }

        const q = quoteRes.quote;
        const outUiTokens =
          (Number(q.outAmount) / 10 ** audit.decimals) * effectiveMultiplier;
        const spotUsd = spot.spotPriceUsd;
        const outUsd = spotUsd !== null ? outUiTokens * spotUsd : null;
        const jupiterPriceImpactBps = Math.max(
          0,
          Math.round(Math.abs(Number(q.priceImpactPct ?? 0)) * 10_000),
        );
        const executionShortfallVsSpotBps =
          outUsd !== null ? Math.max(0, Math.round((1 - outUsd / rungUsd) * 10_000)) : 0;
        const effectiveImpactBps = Math.max(
          jupiterPriceImpactBps + audit.transferFeeBps,
          executionShortfallVsSpotBps,
        );
        const passedCeiling = effectiveImpactBps <= MAX_EFFECTIVE_IMPACT_BPS;
        const routeLabels = (q.routePlan ?? [])
          .map((rp) => rp.swapInfo?.label)
          .filter((l): l is string => Boolean(l));

        buyLadder.push({
          side: 'buy',
          targetUsd: rungUsd,
          status: 'OK',
          inAmountRaw: inAmountRaw.toString(),
          outAmountRaw: q.outAmount,
          inUsd: rungUsd,
          outUsd: outUsd !== null ? Number(outUsd.toFixed(2)) : undefined,
          jupiterPriceImpactBps,
          transferFeeBps: audit.transferFeeBps,
          executionShortfallVsSpotBps,
          effectiveImpactBps,
          passedCeiling,
          routeLabels,
        });

        if (effectiveImpactBps >= SHORT_CIRCUIT_IMPACT_BPS) {
          stoppedBuy = true;
          stopNote = `Short-circuited after ${effectiveImpactBps}bps >= ${SHORT_CIRCUIT_IMPACT_BPS}bps at $${rungUsd}`;
        }
      }

      const buy25k = buyLadder.find((r) => r.targetUsd === 25000);
      if (buy25k?.status === 'OK' && buy25k.passedCeiling && spot.spotPriceUsd && spot.spotPriceUsd > 0) {
        const rawRwaInNumber = Math.floor(
          (LADDER_EXIT_RUNG_USD / (spot.spotPriceUsd * effectiveMultiplier)) * 10 ** audit.decimals,
        );
        const rawRwaIn = BigInt(Math.max(1, rawRwaInNumber));
        const actualInUsd =
          (Number(rawRwaIn) / 10 ** audit.decimals) * effectiveMultiplier * spot.spotPriceUsd;

        const exitRes = await quoteJupiterLeg(pacer, cfg.mint, usdcMint, rawRwaIn);
        if (exitRes.kind !== 'OK') {
          exit25k = {
            side: 'exit',
            targetUsd: LADDER_EXIT_RUNG_USD,
            status: exitRes.kind,
            inAmountRaw: rawRwaIn.toString(),
            inUsd: Number(actualInUsd.toFixed(2)),
            note: exitRes.detail,
          };
        } else {
          const q = exitRes.quote;
          const outUsd = Number(q.outAmount) / 1_000_000;
          const jupiterPriceImpactBps = Math.max(
            0,
            Math.round(Math.abs(Number(q.priceImpactPct ?? 0)) * 10_000),
          );
          const executionShortfallVsSpotBps = Math.max(
            0,
            Math.round((1 - outUsd / actualInUsd) * 10_000),
          );
          const effectiveImpactBps = Math.max(
            jupiterPriceImpactBps + audit.transferFeeBps,
            executionShortfallVsSpotBps,
          );
          const routeLabels = (q.routePlan ?? [])
            .map((rp) => rp.swapInfo?.label)
            .filter((l): l is string => Boolean(l));

          exit25k = {
            side: 'exit',
            targetUsd: LADDER_EXIT_RUNG_USD,
            status: 'OK',
            inAmountRaw: rawRwaIn.toString(),
            outAmountRaw: q.outAmount,
            inUsd: Number(actualInUsd.toFixed(2)),
            outUsd: Number(outUsd.toFixed(2)),
            jupiterPriceImpactBps,
            transferFeeBps: audit.transferFeeBps,
            executionShortfallVsSpotBps,
            effectiveImpactBps,
            passedCeiling: effectiveImpactBps <= MAX_EFFECTIVE_IMPACT_BPS,
            routeLabels,
          };
        }
      }
    }

    const { tier: computedTier, reason } = classifyTier({
      cfg,
      audit,
      buyLadder,
      exit25k,
    });

    const entry: MintTruthEntry = {
      symbol: cfg.symbol,
      name: cfg.name,
      mint: cfg.mint,
      coinId: cfg.coinId,
      rwaId: cfg.rwaId,
      issuer: cfg.issuer,
      expectedTier: cfg.expectedTier,
      computedTier,
      tierMatchesExpected: computedTier === cfg.expectedTier,
      classificationReason: reason,
      commodityCapUsd: cfg.commodityCapUsd ?? null,
      spoofRisk: Boolean(cfg.spoofRisk),
      audit,
      spotPrice: spot,
      buyLadder,
      exit25k,
    };
    entries.push(entry);

    const fmtRung = (r: LadderRungResult | undefined): string => {
      if (!r) return '-';
      if (r.status === 'OK') return `${r.effectiveImpactBps}bps`;
      return r.status;
    };
    console.log(
      `  ${cfg.symbol.padEnd(10)} | exp=${cfg.expectedTier.padEnd(11)} got=${computedTier.padEnd(11)} | $1k=${fmtRung(buyLadder[0]).padEnd(10)} $10k=${fmtRung(buyLadder[1]).padEnd(10)} $25k=${fmtRung(buyLadder[2]).padEnd(10)} $100k=${fmtRung(buyLadder[3]).padEnd(12)} exit25k=${fmtRung(exit25k)}`,
    );
  }

  const isRoutable = (t: TruthTier): boolean => t === 'Tier1Core' || t === 'Tier2Capped';
  const routableMatches = entries
    .filter((e) => isRoutable(e.expectedTier))
    .every((e) => isRoutable(e.computedTier));
  const unroutableMatches = entries
    .filter((e) => e.expectedTier === 'Unroutable')
    .every((e) => e.computedTier === 'Unroutable');
  const rejectedNeverTier1 = entries
    .filter((e) => !isRoutable(e.expectedTier))
    .every((e) => e.computedTier !== 'Tier1Core');
  const confirmedCliffCount = entries.filter((e) => e.computedTier === 'Cliff').length;
  const rejectedMatches = entries
    .filter((e) => !isRoutable(e.expectedTier))
    .every((e) => !isRoutable(e.computedTier));
  const exactTierMatches = entries.filter((e) => e.tierMatchesExpected).length;
  const tierDrifts = entries
    .filter((e) => !e.tierMatchesExpected)
    .map((e) => ({
      symbol: e.symbol,
      expectedTier: e.expectedTier,
      computedTier: e.computedTier,
      reason: e.classificationReason,
    }));
  const pacerStats = pacer.getStats();

  const passed =
    pacerStats.unrecovered429Count === 0 &&
    routableMatches &&
    unroutableMatches &&
    rejectedNeverTier1 &&
    confirmedCliffCount >= 2;
  console.log(
    `Assertion 3 passed=${passed} (routableMatches=${routableMatches}, unroutableMatches=${unroutableMatches}, rejectedMatchesStrict=${rejectedMatches}, exactTierMatches=${exactTierMatches}/15, drifts=${JSON.stringify(tierDrifts)}, pacer=${JSON.stringify(pacerStats)})`,
  );

  return {
    passed,
    entries,
    routableMatches,
    unroutableMatches,
    rejectedMatches,
    exactTierMatches,
    tierDrifts,
    pacerStatsAfterAssertion3: pacerStats,
  };
}

// ---------- Assertion 4: Live Whale Preset Discovery & Validation ----------

function extractHolderAddresses(payload: unknown): string[] {
  const results: string[] = [];
  if (!payload || typeof payload !== 'object') return results;
  const root = payload as Record<string, unknown>;

  // JSON:API { data: { attributes: { holders: [...] } } } or { data: [...] }
  const data = root.data;
  if (Array.isArray(data)) {
    for (const item of data) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const attrs = (obj.attributes ?? obj) as Record<string, unknown>;
      const addr = attrs.owner ?? attrs.wallet_address ?? attrs.address;
      if (typeof addr === 'string' && addr.length >= 32 && addr.length <= 44) {
        results.push(addr);
      }
    }
  } else if (data && typeof data === 'object') {
    const attrs = ((data as Record<string, unknown>).attributes ?? data) as Record<string, unknown>;
    const holders = attrs.holders;
    if (Array.isArray(holders)) {
      for (const h of holders) {
        if (!h || typeof h !== 'object') continue;
        const hObj = h as Record<string, unknown>;
        const addr = hObj.owner ?? hObj.wallet_address ?? hObj.address;
        if (typeof addr === 'string' && addr.length >= 32 && addr.length <= 44) {
          results.push(addr);
        }
      }
    }
  }
  return results;
}

interface ParsedWalletBalance {
  readonly mint: string;
  readonly symbol: string;
  readonly balanceUi: number;
  readonly priceUsd: number;
  readonly spotValueUsd: number;
}

function parseWalletBalancesPayload(payload: unknown): {
  schemaKeys: string[];
  balances: ParsedWalletBalance[];
} {
  const balances: ParsedWalletBalance[] = [];
  if (!payload || typeof payload !== 'object') {
    return { schemaKeys: [], balances };
  }
  const root = payload as Record<string, unknown>;
  const dataObj =
    root.data && typeof root.data === 'object' && !Array.isArray(root.data)
      ? (root.data as Record<string, unknown>)
      : null;
  const dataAttrs =
    dataObj?.attributes && typeof dataObj.attributes === 'object' && !Array.isArray(dataObj.attributes)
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

  let schemaKeys: string[] = [];
  for (const entry of rawList) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const attrs = (
      obj.attributes && typeof obj.attributes === 'object' ? obj.attributes : obj
    ) as Record<string, unknown>;
    if (schemaKeys.length === 0) {
      schemaKeys = Object.keys(attrs).sort();
    }

    const tokenObj = (
      attrs.token && typeof attrs.token === 'object' ? attrs.token : null
    ) as Record<string, unknown> | null;

    const mintRaw =
      attrs.token_address ??
      attrs.address ??
      attrs.mint ??
      tokenObj?.address ??
      (attrs.is_native || attrs.native ? BASE_ASSETS.SOL.mint : null);

    let mint = typeof mintRaw === 'string' && mintRaw.length > 0 ? mintRaw : '';
    const symbolRaw = attrs.symbol ?? attrs.token_symbol ?? tokenObj?.symbol ?? '';
    const symbol = typeof symbolRaw === 'string' && symbolRaw.length > 0 ? symbolRaw : mint.slice(0, 6);

    if (
      mint === 'native' ||
      mint === 'sol' ||
      mint === 'SOL' ||
      mint === '11111111111111111111111111111111' ||
      (!mint && symbol.toUpperCase() === 'SOL')
    ) {
      mint = BASE_ASSETS.SOL.mint;
    }

    const balanceUi =
      asFiniteNumber(attrs.balance) ??
      asFiniteNumber(attrs.amount) ??
      asFiniteNumber(attrs.ui_amount) ??
      0;
    const priceUsd =
      asFiniteNumber(attrs.price_usd) ??
      asFiniteNumber(attrs.token_price_usd) ??
      asFiniteNumber(tokenObj?.price_usd) ??
      0;
    const valueUsd =
      asFiniteNumber(attrs.value_usd) ??
      asFiniteNumber(attrs.balance_usd) ??
      (balanceUi > 0 && priceUsd > 0 ? balanceUi * priceUsd : 0);

    if (!mint || valueUsd <= 0) continue;

    const derivedPrice = priceUsd > 0 ? priceUsd : balanceUi > 0 ? valueUsd / balanceUi : 0;
    balances.push({
      mint,
      symbol,
      balanceUi,
      priceUsd: derivedPrice,
      spotValueUsd: valueUsd,
    });
  }

  return { schemaKeys, balances };
}

async function runAssertion4(
  rpc: ReturnType<typeof createSolanaRpc>,
  cg: CoinGeckoClient,
  solSpotPriceUsd: number,
): Promise<{
  passed: boolean;
  totalCandidatesChecked: number;
  validSystemWalletCount: number;
  walletBalanceSchemaKeys: string[];
  presets: WhalePreset[];
}> {
  console.log('\n=== Assertion 4: Live Whale Preset Discovery & Validation ===');

  const candidateSet = new Set<string>([WHALE_SEED_CANDIDATE]);

  for (const mint of WHALE_DISCOVERY_MINTS) {
    try {
      const topHoldersResp = await cg.getJson<unknown>(
        `/onchain/networks/solana/tokens/${mint}/top_holders?holders=20`,
      );
      const extracted = extractHolderAddresses(topHoldersResp);
      console.log(`  top_holders(${mint.slice(0, 6)}...) extracted ${extracted.length} addresses`);
      for (const addr of extracted) {
        candidateSet.add(addr);
      }
    } catch (err) {
      console.warn(
        `  top_holders(${mint}) failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  const candidates = [...candidateSet];
  const validCandidates: Array<{ address: string; lamports: bigint }> = [];

  // Batch check getMultipleAccounts (max 100 per call)
  for (let i = 0; i < candidates.length; i += 100) {
    const chunk = candidates.slice(i, i + 100);
    const validAddrs: string[] = [];
    const parsedAddrs: Address[] = [];
    for (const c of chunk) {
      try {
        parsedAddrs.push(address(c));
        validAddrs.push(c);
      } catch {
        // skip invalid base58
      }
    }
    if (parsedAddrs.length === 0) continue;

    const resp = await withRpcRetry('getMultipleAccounts(whale candidates)', () =>
      rpc.getMultipleAccounts(parsedAddrs, { encoding: 'base64' }).send(),
    );

    for (let j = 0; j < validAddrs.length; j++) {
      const info = resp.value[j];
      if (!info) continue;
      if (String(info.owner) !== SYSTEM_PROGRAM_ADDRESS) continue;
      if (info.lamports < MIN_GAS_RESERVE_LAMPORTS) continue;
      validCandidates.push({ address: validAddrs[j], lamports: info.lamports });
    }
  }

  // Sort: seed candidate first if eligible, then highest SOL balance (prefer >= 0.5 SOL)
  validCandidates.sort((a, b) => {
    const aIsSeed = a.address === WHALE_SEED_CANDIDATE ? 1 : 0;
    const bIsSeed = b.address === WHALE_SEED_CANDIDATE ? 1 : 0;
    if (aIsSeed !== bIsSeed) return bIsSeed - aIsSeed;
    const aHighSol = a.lamports >= WHALE_MIN_SOL_LAMPORTS ? 1 : 0;
    const bHighSol = b.lamports >= WHALE_MIN_SOL_LAMPORTS ? 1 : 0;
    if (aHighSol !== bHighSol) return bHighSol - aHighSol;
    return b.lamports > a.lamports ? 1 : b.lamports < a.lamports ? -1 : 0;
  });

  console.log(
    `  candidates=${candidates.length}, validSystemWallets(>=0.05 SOL)=${validCandidates.length}`,
  );

  const presets: WhalePreset[] = [];
  let walletBalanceSchemaKeys: string[] = [];

  for (const cand of validCandidates) {
    if (presets.length >= 3) break;
    if (cand.lamports < WHALE_MIN_SOL_LAMPORTS) continue;

    const solBalance = Number(cand.lamports) / Number(LAMPORTS_PER_SOL);
    try {
      const balPayload = await cg.getJson<unknown>(
        `/onchain/wallets/${cand.address}/balances?networks=solana`,
      );
      const parsed = parseWalletBalancesPayload(balPayload);
      if (walletBalanceSchemaKeys.length === 0 && parsed.schemaKeys.length > 0) {
        walletBalanceSchemaKeys = parsed.schemaKeys;
      }

      // Deduplicate by mint, ensure native SOL is included accurately
      const byMint = new Map<string, ParsedWalletBalance>();
      for (const b of parsed.balances) {
        const existing = byMint.get(b.mint);
        if (!existing || b.spotValueUsd > existing.spotValueUsd) {
          byMint.set(b.mint, b);
        }
      }

      const nativeSolUsd = solBalance * solSpotPriceUsd;
      const existingSol = byMint.get(BASE_ASSETS.SOL.mint);
      if (!existingSol || existingSol.spotValueUsd < nativeSolUsd * 0.9) {
        byMint.set(BASE_ASSETS.SOL.mint, {
          mint: BASE_ASSETS.SOL.mint,
          symbol: 'SOL',
          balanceUi: solBalance,
          priceUsd: solSpotPriceUsd,
          spotValueUsd: nativeSolUsd,
        });
      }

      const holdings: WhaleHoldingSummary[] = [...byMint.values()]
        .filter((h) => h.spotValueUsd >= 10)
        .map((h) => ({
          mint: h.mint,
          symbol: h.symbol,
          balanceUi: Number(h.balanceUi.toFixed(6)),
          priceUsd: Number(h.priceUsd.toFixed(6)),
          spotValueUsd: Number(h.spotValueUsd.toFixed(2)),
          isStable: STABLECOIN_MINTS.has(h.mint),
          isSol: h.mint === BASE_ASSETS.SOL.mint,
        }));

      const stablesAndSol = holdings.filter((h) => h.isStable || h.isSol);
      const nonStables = holdings
        .filter((h) => !h.isStable && !h.isSol)
        .sort((a, b) => b.spotValueUsd - a.spotValueUsd);

      const nonStablePlusSol = holdings
        .filter((h) => !h.isStable)
        .sort((a, b) => b.spotValueUsd - a.spotValueUsd);

      // Analyzed NAV per GLOSSARY: stables + SOL (if >= $10) + top 5 priced non-stable holdings (>= $10)
      const analyzedNonStables = nonStables.slice(0, 5);
      const analyzedHoldings = [...stablesAndSol, ...analyzedNonStables].sort(
        (a, b) => b.spotValueUsd - a.spotValueUsd,
      );
      const analyzedNavUsd = Number(
        analyzedHoldings.reduce((acc, h) => acc + h.spotValueUsd, 0).toFixed(2),
      );
      const pricedNonStableCount = nonStablePlusSol.length;

      const qualifies =
        solBalance >= 0.5 &&
        pricedNonStableCount >= 2 &&
        analyzedNavUsd >= 5_000 &&
        analyzedNavUsd <= 50_000_000;

      console.log(
        `  probe ${cand.address.slice(0, 8)}... | SOL=${solBalance.toFixed(3)} | nonStables=${pricedNonStableCount} | analyzedNAV=$${analyzedNavUsd.toLocaleString('en-US')} | qualifies=${qualifies}`,
      );

      if (qualifies) {
        presets.push({
          label: `Whale Preset #${presets.length + 1}`,
          address: cand.address,
          solBalance: Number(solBalance.toFixed(6)),
          solLamports: cand.lamports.toString(),
          analyzedNavUsd,
          pricedNonStableCount,
          topHoldings: analyzedHoldings.slice(0, 8),
        });
      }
    } catch (err) {
      console.warn(
        `  wallet balance fetch failed for ${cand.address}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  const passed = presets.length >= 2;
  console.log(`Assertion 4 passed=${passed} (presets=${presets.length})`);

  return {
    passed,
    totalCandidatesChecked: candidates.length,
    validSystemWalletCount: validCandidates.length,
    walletBalanceSchemaKeys,
    presets,
  };
}

// ---------- Assertion 5: Live /swap/v1/swap + simulateTransaction Delta Proof + v1 Read Check ----------

interface JupiterSwapResponse {
  readonly swapTransaction: string;
  readonly lastValidBlockHeight?: number;
  readonly prioritizationFeeLamports?: number;
  readonly computeUnitLimit?: number;
}

async function runAssertion5(
  rpc: ReturnType<typeof createSolanaRpc>,
  pacer: JupiterPacer,
  presets: readonly WhalePreset[],
  entries: readonly MintTruthEntry[],
  solSpotPriceUsd: number,
): Promise<{
  passed: boolean;
  walletUsed: string;
  legs: SimulationLegResult[];
  v1ReadCheck: {
    passed: boolean;
    signature: string | null;
    version: string | number | null;
    slot: string | null;
    blockTime: string | null;
  };
}> {
  console.log(
    '\n=== Assertion 5: Live /swap/v1/swap + simulateTransaction Delta Proof + v1 Read Check ===',
  );

  if (presets.length === 0) {
    throw new Error('Assertion 5 requires at least one validated Whale Preset');
  }

  // Pick preset with the highest SOL balance >= 1 SOL (or highest overall)
  const chosenPreset = [...presets].sort((a, b) => b.solBalance - a.solBalance)[0];
  const userPublicKey = chosenPreset.address;
  const userSolLamports = BigInt(chosenPreset.solLamports);
  const swappableLamports =
    userSolLamports > MIN_GAS_RESERVE_LAMPORTS
      ? userSolLamports - MIN_GAS_RESERVE_LAMPORTS
      : 0n;

  const tenPctSwappable = swappableLamports / 10n;
  const approx500UsdLamports = BigInt(
    Math.floor((500 / Math.max(solSpotPriceUsd, 1)) * Number(LAMPORTS_PER_SOL)),
  );
  let legLamports =
    tenPctSwappable < approx500UsdLamports ? tenPctSwappable : approx500UsdLamports;
  const minTenthSol = 100_000_000n; // 0.1 SOL
  if (legLamports < minTenthSol && swappableLamports >= minTenthSol * 2n) {
    legLamports = minTenthSol;
  }
  if (legLamports <= 0n) {
    throw new Error(`Chosen preset ${userPublicKey} has insufficient swappable SOL`);
  }

  console.log(
    `  Using Whale Preset ${userPublicKey} (SOL=${chosenPreset.solBalance.toFixed(3)}), leg size=${(Number(legLamports) / 1e9).toFixed(4)} SOL (${legLamports.toString()} lamports)`,
  );

  const isRoutable = (e: MintTruthEntry): boolean =>
    e.computedTier === 'Tier1Core' || e.computedTier === 'Tier2Capped';

  // Leg A (SPL RWA): USDY or syrupUSDC
  const legATarget =
    entries.find((e) => e.symbol === 'USDY' && e.audit.tokenProgramLabel === 'SPL' && isRoutable(e)) ??
    entries.find((e) => e.symbol === 'syrupUSDC' && e.audit.tokenProgramLabel === 'SPL' && isRoutable(e)) ??
    entries.find((e) => e.audit.tokenProgramLabel === 'SPL' && isRoutable(e));

  // Leg B (Token-2022 RWA): NVDAx or GLDx
  const legBTarget =
    entries.find(
      (e) => e.symbol === 'NVDAx' && e.audit.tokenProgramLabel === 'Token-2022' && isRoutable(e),
    ) ??
    entries.find(
      (e) => e.symbol === 'GLDx' && e.audit.tokenProgramLabel === 'Token-2022' && isRoutable(e),
    ) ??
    entries.find((e) => e.audit.tokenProgramLabel === 'Token-2022' && isRoutable(e));

  if (!legATarget || !legBTarget) {
    throw new Error(
      `Could not find both SPL (${legATarget?.symbol ?? 'none'}) and Token-2022 (${legBTarget?.symbol ?? 'none'}) routable RWA legs`,
    );
  }

  const splTokenDecoder = getSplTokenDecoder();
  const t22TokenDecoder = getToken2022TokenDecoder();

  const legSpecs: Array<{ label: string; target: MintTruthEntry }> = [
    { label: 'Leg A (SPL RWA)', target: legATarget },
    { label: 'Leg B (Token-2022 RWA)', target: legBTarget },
  ];

  const legs: SimulationLegResult[] = [];

  for (const spec of legSpecs) {
    const target = spec.target;
    const isT22 = target.audit.tokenProgramLabel === 'Token-2022';

    const quoteRes = await quoteJupiterLeg(
      pacer,
      BASE_ASSETS.SOL.mint,
      target.mint,
      legLamports,
      100,
    );
    if (quoteRes.kind !== 'OK') {
      throw new Error(`${spec.label} (${target.symbol}) quote failed: ${quoteRes.detail}`);
    }

    const swapRes = await pacer.requestJson<JupiterSwapResponse>('/swap/v1/swap', {
      method: 'POST',
      body: {
        quoteResponse: quoteRes.quote,
        userPublicKey,
        wrapAndUnwrapSol: true,
        dynamicComputeUnitLimit: true,
      },
    });
    if (!swapRes.ok || !swapRes.data.swapTransaction) {
      throw new Error(
        `${spec.label} (${target.symbol}) /swap/v1/swap failed: ${swapRes.ok ? 'missing swapTransaction' : swapRes.errorBody}`,
      );
    }

    const [destAta] = isT22
      ? await findToken2022AssociatedTokenPda({
          owner: address(userPublicKey),
          tokenProgram: address(target.audit.tokenProgram),
          mint: address(target.mint),
        })
      : await findSplAssociatedTokenPda({
          owner: address(userPublicKey),
          tokenProgram: address(target.audit.tokenProgram),
          mint: address(target.mint),
        });

    // Fetch pre-simulation balance of destAta
    const preInfo = await withRpcRetry(`getAccountInfo(${destAta})`, () =>
      rpc.getAccountInfo(destAta, { encoding: 'base64' }).send(),
    );
    let preDestBalance = 0n;
    if (preInfo.value) {
      const preBytes = new Uint8Array(Buffer.from(preInfo.value.data[0], 'base64'));
      preDestBalance = isT22
        ? t22TokenDecoder.decode(preBytes).amount
        : splTokenDecoder.decode(preBytes).amount;
    }

    const simResp = await withRpcRetry(`simulateTransaction(${target.symbol})`, () =>
      rpc
        .simulateTransaction(swapRes.data.swapTransaction as Base64EncodedWireTransaction, {
          encoding: 'base64',
          replaceRecentBlockhash: true,
          sigVerify: false,
          innerInstructions: true,
          accounts: {
            addresses: [address(userPublicKey), destAta],
            encoding: 'base64',
          },
        })
        .send(),
    );

    const simVal = simResp.value as Record<string, unknown>;
    const postTokenBalancesField = simVal.postTokenBalances;
    const postTokenBalancesReturned =
      postTokenBalancesField !== undefined && postTokenBalancesField !== null;
    const postTokenBalancesCount = Array.isArray(postTokenBalancesField)
      ? postTokenBalancesField.length
      : 0;

    const simAccounts = simResp.value.accounts ?? [];
    const postDestAccount = simAccounts[1];
    let postDestBalance = preDestBalance;
    let postOffset64 = preDestBalance;

    if (postDestAccount?.data?.[0]) {
      const postBytes = new Uint8Array(Buffer.from(postDestAccount.data[0], 'base64'));
      postDestBalance = isT22
        ? t22TokenDecoder.decode(postBytes).amount
        : splTokenDecoder.decode(postBytes).amount;
      postOffset64 = readU64LeAtOffset(postBytes, 64);
    }

    const deltaDest = postDestBalance - preDestBalance;
    const deltaOffset64 = postOffset64 - preDestBalance;

    const legResult: SimulationLegResult = {
      legLabel: spec.label,
      tokenProgramLabel: isT22 ? 'Token-2022' : 'SPL',
      inputMint: BASE_ASSETS.SOL.mint,
      outputMint: target.mint,
      outputSymbol: target.symbol,
      inputLamports: legLamports.toString(),
      quotedOutAmountRaw: quoteRes.quote.outAmount,
      destAta: String(destAta),
      preDestBalanceRaw: preDestBalance.toString(),
      postDestBalanceRaw: postDestBalance.toString(),
      deltaDestBalanceRaw: deltaDest.toString(),
      deltaOffset64Raw: deltaOffset64.toString(),
      deltaMatchesOffset64: deltaDest === deltaOffset64,
      err: simResp.value.err ?? null,
      unitsConsumed:
        simResp.value.unitsConsumed !== undefined ? Number(simResp.value.unitsConsumed) : null,
      postTokenBalancesReturned,
      postTokenBalancesCount,
      accountsReturnedCount: simAccounts.length,
      innerInstructionsCount: simResp.value.innerInstructions?.length ?? 0,
    };
    legs.push(legResult);

    console.log(
      `  ${spec.label} SOL -> ${target.symbol} (${legResult.tokenProgramLabel}) | err=${JSON.stringify(legResult.err)} | CUs=${legResult.unitsConsumed} | quotedOut=${legResult.quotedOutAmountRaw} | simDelta=${legResult.deltaDestBalanceRaw} | postTokenBalancesReturned=${legResult.postTokenBalancesReturned}`,
    );
  }

  // v1 Read Check
  const sigs = await withRpcRetry('getSignaturesForAddress', () =>
    rpc.getSignaturesForAddress(address(userPublicKey), { limit: 5 }).send(),
  );

  let v1Passed = false;
  let v1Sig: string | null = null;
  let v1Version: string | number | null = null;
  let v1Slot: string | null = null;
  let v1BlockTime: string | null = null;

  for (const s of sigs) {
    const tx = await withRpcRetry(`getTransaction(${s.signature.slice(0, 10)})`, () =>
      rpc
        .getTransaction(signature(s.signature), {
          // Solana RPC supports maxSupportedTransactionVersion: 1 (legacy, v0, v1)
          maxSupportedTransactionVersion: 1 as unknown as 0,
          encoding: 'jsonParsed',
        })
        .send(),
    );
    if (tx) {
      v1Passed = true;
      v1Sig = s.signature;
      v1Version = (tx as { version?: string | number }).version ?? 'legacy';
      v1Slot = tx.slot.toString();
      v1BlockTime = tx.blockTime !== null ? tx.blockTime.toString() : null;
      break;
    }
  }

  console.log(
    `  v1 Read Check: passed=${v1Passed}, sig=${v1Sig?.slice(0, 16) ?? 'none'}..., version=${v1Version}, slot=${v1Slot}`,
  );

  const legsPassed = legs.every(
    (l) =>
      l.err === null &&
      l.unitsConsumed !== null &&
      l.unitsConsumed > 0 &&
      BigInt(l.deltaDestBalanceRaw) > 0n &&
      l.deltaMatchesOffset64,
  );
  const passed = legsPassed && v1Passed;
  console.log(`Assertion 5 passed=${passed}`);

  return {
    passed,
    walletUsed: userPublicKey,
    legs,
    v1ReadCheck: {
      passed: v1Passed,
      signature: v1Sig,
      version: v1Version,
      slot: v1Slot,
      blockTime: v1BlockTime,
    },
  };
}

// ---------- Main Orchestrator ----------

async function main(): Promise<void> {
  const startedAt = new Date().toISOString();
  console.log(`TrueLiq Live Mainnet Crucible started at ${startedAt}`);
  console.log(`RPC: ${SOLANA_RPC_URL}`);
  console.log(
    `Jupiter: ${JUPITER_API_BASE_URL} (concurrency=${JUPITER_CONCURRENCY}, minSpacingMs=${JUPITER_MIN_SPACING_MS})`,
  );

  const cgApiKey = await loadCoinGeckoApiKey();
  const cg = new CoinGeckoClient(cgApiKey);
  const rpc = createSolanaRpc(SOLANA_RPC_URL);
  const pacer = new JupiterPacer(JUPITER_CONCURRENCY, JUPITER_MIN_SPACING_MS);

  const a1 = await runAssertion1(rpc);
  const a2 = await runAssertion2(cg);
  const a3 = await runAssertion3(pacer, a1.audits, a2.spotPrices);

  const solSpotPriceUsd = a2.spotPrices.get(BASE_ASSETS.SOL.mint)?.spotPriceUsd ?? 100;
  const a4 = await runAssertion4(rpc, cg, solSpotPriceUsd);
  const a5 = await runAssertion5(rpc, pacer, a4.presets, a3.entries, solSpotPriceUsd);

  const completedAt = new Date().toISOString();
  const finalPacerStats = pacer.getStats();
  const allPassed = a1.passed && a2.passed && a3.passed && a4.passed && a5.passed;

  const report = {
    schemaVersion: '1.0.0',
    startedAt,
    completedAt,
    allPassed,
    environment: {
      solanaRpcUrl: SOLANA_RPC_URL,
      jupiterApiBaseUrl: JUPITER_API_BASE_URL,
      jupiterPacer: finalPacerStats,
      coingeckoRequests: cg.totalRequests,
    },
    assertions: {
      assertion1_token2022Audit: {
        passed: a1.passed,
        currentEpoch: a1.currentEpoch,
        slot: a1.slot,
        auditedCount: a1.list.length,
        mints: a1.list,
      },
      assertion2_coingeckoSchemaAnd365dAlignment: {
        passed: a2.passed,
        rwaMarketsSchemaKeys: a2.rwaMarketsSchemaKeys,
        rwaMarketsCount: a2.rwaMarketsCount,
        coinsMarketsCount: a2.coinsMarketsCount,
        onchainTokensCount: a2.onchainTokensCount,
        rawRwaCore8OverlapDays: a2.rawRwaCore8OverlapDays,
        core8OverlapDays: a2.core8OverlapDays,
        core8DateRange: a2.core8DateRange,
        syrupUsdcDays: a2.syrupUsdcDays,
        all9OverlapDays: a2.all9OverlapDays,
        chartSummaries: a2.chartSummaries,
        spotPrices: a2.spotPriceList,
      },
      assertion3_jupiterLadderAndTierClassification: {
        passed: a3.passed,
        routableMatches: a3.routableMatches,
        unroutableMatches: a3.unroutableMatches,
        rejectedMatchesStrict: a3.rejectedMatches,
        exactTierMatches: a3.exactTierMatches,
        tierDrifts: a3.tierDrifts,
        pacerStatsAfterAssertion3: a3.pacerStatsAfterAssertion3,
        tierMatrix: a3.entries.map((e) => ({
          symbol: e.symbol,
          mint: e.mint,
          issuer: e.issuer,
          expectedTier: e.expectedTier,
          computedTier: e.computedTier,
          tierMatchesExpected: e.tierMatchesExpected,
          classificationReason: e.classificationReason,
          tokenProgramLabel: e.audit.tokenProgramLabel,
          transferFeeBps: e.audit.transferFeeBps,
          spotPriceUsd: e.spotPrice.spotPriceUsd,
          buyLadder: e.buyLadder,
          exit25k: e.exit25k,
        })),
      },
      assertion4_whalePresets: {
        passed: a4.passed,
        totalCandidatesChecked: a4.totalCandidatesChecked,
        validSystemWalletCount: a4.validSystemWalletCount,
        walletBalanceSchemaKeys: a4.walletBalanceSchemaKeys,
        presets: a4.presets,
      },
      assertion5_liveSwapSimulationAndV1Read: a5,
    },
  };

  const seed = {
    schemaVersion: '1.0.0',
    generatedAt: completedAt,
    epoch: a1.currentEpoch,
    slot: a1.slot,
    baseAssets: BASE_ASSET_LIST.map((b) => ({
      ...b,
      audit: a1.audits.get(b.mint) ?? null,
      spotPrice: a2.spotPrices.get(b.mint) ?? null,
    })),
    mints: a3.entries,
    historicalAlignment: {
      rawRwaCore8OverlapDays: a2.rawRwaCore8OverlapDays,
      core8OverlapDays: a2.core8OverlapDays,
      core8DateRange: a2.core8DateRange,
      syrupUsdcDays: a2.syrupUsdcDays,
      all9OverlapDays: a2.all9OverlapDays,
      chartSummaries: a2.chartSummaries,
      dailyPriceSeries: a2.dailyPriceSeries,
    },
    whalePresets: a4.presets,
  };

  const reportPath = path.join(REPO_ROOT, 'scripts', 'crucible-report.json');
  const seedPath = path.join(REPO_ROOT, 'data', 'truth-registry-seed.json');
  await fs.mkdir(path.dirname(seedPath), { recursive: true });
  await fs.writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  await fs.writeFile(seedPath, `${JSON.stringify(seed, null, 2)}\n`, 'utf8');

  console.log(`\nWrote ${reportPath}`);
  console.log(`Wrote ${seedPath}`);
  console.log(
    `Summary: A1=${a1.passed} A2=${a2.passed} A3=${a3.passed} A4=${a4.passed} A5=${a5.passed} | ALL=${allPassed}`,
  );
  console.log(`Final Jupiter pacer stats: ${JSON.stringify(finalPacerStats)}`);

  if (!allPassed) {
    process.exitCode = 1;
  }
}

await main();
