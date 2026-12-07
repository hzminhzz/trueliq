import { isAddress } from "@solana/kit";
import { Context, Data, Effect, Layer, Ref } from "effect";
import rawSeedJson from "../../../../data/truth-registry-seed.json" with { type: "json" };
import {
  CoinGeckoClient,
  DEFAULT_RWA_MARKET_IDS,
  extractRwaPriceUsd,
  type CoinGeckoError,
  type CoinGeckoTokenInfo,
} from "./coingecko.ts";
import {
  JupiterClient,
  type JupiterError,
} from "./jupiter.ts";
import {
  SolanaInvalidAddressError,
  SolanaRpcClient,
  type MintAudit,
  type SolanaRpcError,
} from "./solana-rpc.ts";

export type TruthTier = "Tier1Core" | "Tier2Capped" | "Cliff" | "Unroutable";

export const TRUTH_REGISTRY_ATTRIBUTION = "Data by CoinGecko API" as const;
export const TRUTH_REGISTRY_DISCLAIMER =
  "TrueLiq Truth Tiers are computed independently from live Solana Token-2022 audits and two-way Jupiter routed liquidity probes — never third-party market ratings. Informational only; not investment advice." as const;

const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" as const;
const STALE_THRESHOLD_MS = 20 * 60 * 1000; // 20 minutes
const LADDER_BUY_RUNGS_USD = [1000, 10000, 25000, 100000] as const;
const LADDER_EXIT_RUNG_USD = 25000 as const;
const MAX_EFFECTIVE_IMPACT_BPS = 250 as const;
const SHORT_CIRCUIT_IMPACT_BPS = 2500 as const;
const INSPECT_PROBE_USD = 10_000 as const;
const INSPECT_PROBE_USDC_RAW = 10_000_000_000n; // $10,000 USDC (6 decimals)

const WHALE_PRESET_IDS = ["whale-1", "whale-2", "whale-3"] as const;
export type WhalePresetId = (typeof WHALE_PRESET_IDS)[number];

export class TruthRegistrySeedError extends Data.TaggedError("TruthRegistrySeedError")<{
  readonly seedPath: string;
  readonly message: string;
  readonly cause?: unknown;
}> {}

export interface SeedMeta {
  readonly generatedAt: string;
  readonly epoch: string;
  readonly slot: string;
}

export interface SpotPriceRecord {
  readonly symbol: string;
  readonly mint: string;
  readonly spotPriceUsd: number | null;
  readonly source: "onchain" | "coins_markets" | "rwas_markets" | "none";
  readonly onchainPriceUsd: number | null;
  readonly marketPriceUsd: number | null;
  readonly topPoolReserveUsd: number | null;
  readonly volume24hUsd: number | null;
}

export interface LadderRungResult {
  readonly side: "buy" | "exit";
  readonly targetUsd: number;
  readonly status: "OK" | "NO_ROUTES" | "SHORT_CIRCUITED" | "ERROR";
  readonly inAmountRaw?: string;
  readonly outAmountRaw?: string;
  readonly inUsd?: number;
  readonly outUsd?: number;
  readonly jupiterPriceImpactBps?: number;
  readonly transferFeeBps?: number;
  readonly executionShortfallVsSpotBps?: number;
  readonly effectiveImpactBps?: number;
  readonly passedCeiling?: boolean;
  readonly routeLabels?: ReadonlyArray<string>;
  readonly note?: string;
}

export interface TruthRegistryMintEntry {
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
  readonly audit: MintAudit;
  readonly spotPrice: SpotPriceRecord;
  readonly buyLadder: ReadonlyArray<LadderRungResult>;
  readonly exit25k: LadderRungResult;
}

export interface TruthRegistryResponse {
  readonly attribution: string;
  readonly disclaimer: string;
  readonly generatedAt: string;
  readonly epoch: string;
  readonly slot: string;
  readonly stale: boolean;
  readonly mints: ReadonlyArray<TruthRegistryMintEntry>;
}

export interface WhalePresetSummary {
  readonly id: WhalePresetId;
  readonly label: string;
  readonly address: string;
  readonly solBalance: number;
  readonly analyzedNavUsd: number;
  readonly pricedNonStableCount: number;
}

export type DailyPriceSeriesMap = Readonly<
  Record<string, ReadonlyArray<readonly [string, number]>>
>;

export interface InspectMintResult {
  readonly mint: string;
  readonly symbol: string;
  readonly name: string;
  readonly isCurated: boolean;
  readonly spoofRisk: boolean;
  readonly computedTier: TruthTier;
  readonly classificationReason: string;
  readonly audit: MintAudit;
  readonly spotPriceUsd: number | null;
  readonly tokenInfo: CoinGeckoTokenInfo | null;
  readonly probe10k: LadderRungResult;
}

export interface TruthRegistryServiceShape {
  readonly getSeedMeta: () => Effect.Effect<SeedMeta>;
  readonly getRegistry: () => Effect.Effect<TruthRegistryResponse>;
  readonly getWhalePresets: () => Effect.Effect<ReadonlyArray<WhalePresetSummary>>;
  readonly getSeedDailyPriceSeries: () => Effect.Effect<DailyPriceSeriesMap>;
  readonly inspectMint: (
    mint: string,
  ) => Effect.Effect<
    InspectMintResult,
    SolanaInvalidAddressError | SolanaRpcError | JupiterError | CoinGeckoError
  >;
}

interface RawSeedAudit {
  readonly mint: string;
  readonly tokenProgram: string;
  readonly tokenProgramLabel: "SPL" | "Token-2022" | "Unknown";
  readonly decimals: number;
  readonly supplyRaw: string;
  readonly isInitialized: boolean;
  readonly mintAuthority: string | null;
  readonly freezeAuthority: string | null;
  readonly extensionKinds: ReadonlyArray<string>;
  readonly transferFeeBps: number;
  readonly permanentDelegate: string | null;
  readonly pausable: boolean;
  readonly paused: boolean;
  readonly defaultAccountStateFrozen: boolean;
  readonly scaledUiAmount?: { readonly effectiveMultiplier?: number } | null;
  readonly scaledUiMultiplier?: number | null;
  readonly nonTransferable: boolean;
  readonly transferHookProgramId: string | null;
}

interface RawSeedMintEntry {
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
  readonly audit: RawSeedAudit;
  readonly spotPrice: SpotPriceRecord;
  readonly buyLadder: ReadonlyArray<LadderRungResult>;
  readonly exit25k: LadderRungResult;
}

interface RawSeedWhalePreset {
  readonly label: string;
  readonly address: string;
  readonly solBalance: number;
  readonly analyzedNavUsd: number;
  readonly pricedNonStableCount: number;
}

interface RawSeedFile {
  readonly generatedAt: string;
  readonly epoch: string;
  readonly slot: string;
  readonly mints: ReadonlyArray<RawSeedMintEntry>;
  readonly historicalAlignment?: {
    readonly dailyPriceSeries?: Record<string, ReadonlyArray<readonly [string, number]>>;
  };
  readonly whalePresets?: ReadonlyArray<RawSeedWhalePreset>;
}

interface RegistryState {
  readonly generatedAt: string;
  readonly epoch: string;
  readonly slot: string;
  readonly mints: ReadonlyArray<TruthRegistryMintEntry>;
}

function getBundledSeed(): RawSeedFile {
  return rawSeedJson as unknown as RawSeedFile;
}

function normalizeSeedAudit(raw: RawSeedAudit): MintAudit {
  const tokenProgramLabel: "SPL" | "Token-2022" =
    raw.tokenProgramLabel === "Token-2022" ? "Token-2022" : "SPL";
  const scaledUiMultiplier =
    typeof raw.scaledUiMultiplier === "number"
      ? raw.scaledUiMultiplier
      : typeof raw.scaledUiAmount?.effectiveMultiplier === "number"
        ? raw.scaledUiAmount.effectiveMultiplier
        : null;

  return {
    mint: raw.mint,
    tokenProgram: raw.tokenProgram,
    tokenProgramLabel,
    decimals: raw.decimals,
    supplyRaw: raw.supplyRaw,
    isInitialized: raw.isInitialized,
    mintAuthority: raw.mintAuthority,
    freezeAuthority: raw.freezeAuthority,
    extensionKinds: raw.extensionKinds,
    transferFeeBps: raw.transferFeeBps,
    permanentDelegate: raw.permanentDelegate,
    pausable: raw.pausable,
    paused: raw.paused,
    defaultAccountStateFrozen: raw.defaultAccountStateFrozen,
    scaledUiMultiplier,
    nonTransferable: raw.nonTransferable,
    transferHookProgramId: raw.transferHookProgramId,
  };
}

function asFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function classifyFullLadderTier(params: {
  readonly spoofRisk: boolean;
  readonly commodityCapUsd: number | null;
  readonly audit: MintAudit;
  readonly buyLadder: ReadonlyArray<LadderRungResult>;
  readonly exit25k: LadderRungResult;
}): { readonly tier: TruthTier; readonly reason: string } {
  const { spoofRisk, commodityCapUsd, audit, buyLadder, exit25k } = params;

  if (spoofRisk) {
    return { tier: "Unroutable", reason: "Spoof Risk flagged on unverified mint" };
  }
  if (audit.defaultAccountStateFrozen) {
    return { tier: "Unroutable", reason: "Token-2022 DefaultAccountState is Frozen" };
  }
  if (audit.nonTransferable) {
    return { tier: "Unroutable", reason: "Token-2022 NonTransferable extension active" };
  }

  const buy1k = buyLadder.find((r) => r.targetUsd === 1000);
  if (!buy1k || buy1k.status === "NO_ROUTES" || buy1k.status === "ERROR") {
    return { tier: "Unroutable", reason: "NO_ROUTES at $1,000 buy probe" };
  }

  const buy10k = buyLadder.find((r) => r.targetUsd === 10000);
  const buy25k = buyLadder.find((r) => r.targetUsd === 25000);
  const buy100k = buyLadder.find((r) => r.targetUsd === 100000);

  const passesRung = (r: LadderRungResult | undefined): boolean =>
    Boolean(r && r.status === "OK" && r.passedCeiling === true);

  if (!passesRung(buy10k)) {
    return {
      tier: "Cliff",
      reason: `Failed $10k buy (${buy10k?.status ?? "missing"}, impact=${buy10k?.effectiveImpactBps ?? "n/a"}bps)`,
    };
  }
  if (!passesRung(buy25k)) {
    return {
      tier: "Cliff",
      reason: `Failed $25k buy (${buy25k?.status ?? "missing"}, impact=${buy25k?.effectiveImpactBps ?? "n/a"}bps)`,
    };
  }
  if (!passesRung(exit25k)) {
    return {
      tier: "Cliff",
      reason: `Failed $25k exit (${exit25k.status}, impact=${exit25k.effectiveImpactBps ?? "n/a"}bps)`,
    };
  }

  if (commodityCapUsd !== null) {
    const capNote = passesRung(buy100k)
      ? `Passed through $100k buy + $25k exit; commodity cap $${commodityCapUsd}`
      : `Passed $25k two-way; failed $100k buy (${buy100k?.effectiveImpactBps ?? "n/a"}bps) + commodity cap $${commodityCapUsd}`;
    return { tier: "Tier2Capped", reason: capNote };
  }

  if (!passesRung(buy100k)) {
    return {
      tier: "Tier2Capped",
      reason: `Passed $25k two-way; failed $100k buy (${buy100k?.status ?? "missing"}, impact=${buy100k?.effectiveImpactBps ?? "n/a"}bps)`,
    };
  }

  return {
    tier: "Tier1Core",
    reason: `Passed $1k-$100k buy + $25k exit within <=${MAX_EFFECTIVE_IMPACT_BPS}bps ceiling`,
  };
}

function isStaleTimestamp(isoTimestamp: string): boolean {
  const ts = Date.parse(isoTimestamp);
  if (!Number.isFinite(ts)) {
    return true;
  }
  return Date.now() - ts > STALE_THRESHOLD_MS;
}

export interface TruthRegistryServiceOptions {
  readonly onBackgroundTask?: (promise: Promise<void>) => void;
}

export class TruthRegistryService extends Context.Service<
  TruthRegistryService,
  TruthRegistryServiceShape
>()("@trueliq/api/TruthRegistryService") {
  static makeLayer(
    options?: TruthRegistryServiceOptions,
  ): Layer.Layer<
    TruthRegistryService,
    TruthRegistrySeedError,
    SolanaRpcClient | CoinGeckoClient | JupiterClient
  > {
    return Layer.effect(
      TruthRegistryService,
      Effect.gen(function* () {
      const solanaRpc = yield* SolanaRpcClient;
      const coingecko = yield* CoinGeckoClient;
      const jupiter = yield* JupiterClient;

      const seedPath = "data/truth-registry-seed.json";
      const rawSeed = yield* Effect.try({
        try: () => getBundledSeed(),
        catch: (cause) =>
          new TruthRegistrySeedError({
            seedPath,
            message: `Failed to load bundled truth registry seed (${seedPath})`,
            cause,
          }),
      });

      const seedMints: ReadonlyArray<TruthRegistryMintEntry> = (rawSeed.mints ?? []).map((m) => ({
        ...m,
        audit: normalizeSeedAudit(m.audit),
      }));

      const seedMeta: SeedMeta = {
        generatedAt: rawSeed.generatedAt,
        epoch: rawSeed.epoch,
        slot: rawSeed.slot,
      };

      const whalePresets: ReadonlyArray<WhalePresetSummary> = (rawSeed.whalePresets ?? [])
        .slice(0, WHALE_PRESET_IDS.length)
        .map((preset, idx) => ({
          id: WHALE_PRESET_IDS[idx]!,
          label: preset.label,
          address: preset.address,
          solBalance: preset.solBalance,
          analyzedNavUsd: preset.analyzedNavUsd,
          pricedNonStableCount: preset.pricedNonStableCount,
        }));

      const dailyPriceSeries: DailyPriceSeriesMap =
        rawSeed.historicalAlignment?.dailyPriceSeries ?? {};

      const stateRef = yield* Ref.make<RegistryState>({
        generatedAt: rawSeed.generatedAt,
        epoch: rawSeed.epoch,
        slot: rawSeed.slot,
        mints: seedMints,
      });

      const refreshInFlightRef = yield* Ref.make(false);

      const refreshRegistryEffect: Effect.Effect<void> = Effect.gen(function* () {
        const current = yield* Ref.get(stateRef);
        const allMints = current.mints.map((m) => m.mint);

        const [epochSlot, audits, rwaMarkets, coinsMarkets, tokensMulti] = yield* Effect.all(
          [
            solanaRpc.getEpochAndSlot(),
            solanaRpc.auditMints(allMints),
            coingecko.getRwaMarkets(DEFAULT_RWA_MARKET_IDS),
            coingecko.getCoinsMarkets(["syrupusdc", "ondo-us-dollar-yield"]),
            coingecko.getTokensMulti(allMints),
          ],
          { concurrency: "unbounded" },
        );

        const rwaById = new Map(
          rwaMarkets.filter((r) => typeof r.id === "string").map((r) => [r.id!, r] as const),
        );
        const coinById = new Map(
          coinsMarkets.filter((c) => typeof c.id === "string").map((c) => [c.id!, c] as const),
        );
        const includedPoolReserves = new Map<string, number>();
        for (const inc of tokensMulti.included ?? []) {
          const reserve = asFiniteNumber(inc.attributes?.reserve_in_usd);
          if (inc.id && reserve !== null) {
            includedPoolReserves.set(inc.id, reserve);
          }
        }
        const onchainByMint = new Map<
          string,
          {
            readonly priceUsd: number | null;
            readonly topPoolReserveUsd: number | null;
            readonly volume24hUsd: number | null;
          }
        >();
        for (const item of tokensMulti.data ?? []) {
          const addr = item.attributes?.address;
          if (!addr) continue;
          const priceUsd = asFiniteNumber(item.attributes?.price_usd);
          const volume24hUsd = asFiniteNumber(item.attributes?.volume_usd?.h24);
          let topPoolReserveUsd = asFiniteNumber(item.attributes?.total_reserve_in_usd);
          for (const poolRef of item.relationships?.top_pools?.data ?? []) {
            const r = includedPoolReserves.get(poolRef.id);
            if (r !== undefined) {
              topPoolReserveUsd = Math.max(topPoolReserveUsd ?? 0, r);
            }
          }
          onchainByMint.set(addr, { priceUsd, topPoolReserveUsd, volume24hUsd });
        }

        const refreshedMints: TruthRegistryMintEntry[] = [];

        for (const existing of current.mints) {
          const audit = audits.get(existing.mint) ?? existing.audit;
          const onchain = onchainByMint.get(existing.mint);
          const onchainPrice = onchain?.priceUsd ?? null;
          const coinMarketPrice = existing.coinId
            ? asFiniteNumber(coinById.get(existing.coinId)?.current_price)
            : null;
          const rwaMarketPrice = existing.rwaId
            ? extractRwaPriceUsd(rwaById.get(existing.rwaId) ?? {})
            : null;
          const marketPrice = coinMarketPrice ?? rwaMarketPrice;

          let spotPriceUsd: number | null = existing.spotPrice.spotPriceUsd;
          let spotSource: SpotPriceRecord["source"] = existing.spotPrice.source;
          if (onchainPrice !== null && onchainPrice > 0) {
            spotPriceUsd = onchainPrice;
            spotSource = "onchain";
          } else if (coinMarketPrice !== null && coinMarketPrice > 0) {
            spotPriceUsd = coinMarketPrice;
            spotSource = "coins_markets";
          } else if (rwaMarketPrice !== null && rwaMarketPrice > 0) {
            spotPriceUsd = rwaMarketPrice;
            spotSource = "rwas_markets";
          }

          const spotPrice: SpotPriceRecord = {
            symbol: existing.symbol,
            mint: existing.mint,
            spotPriceUsd,
            source: spotSource,
            onchainPriceUsd: onchainPrice,
            marketPriceUsd: marketPrice,
            topPoolReserveUsd: onchain?.topPoolReserveUsd ?? existing.spotPrice.topPoolReserveUsd,
            volume24hUsd: onchain?.volume24hUsd ?? existing.spotPrice.volume24hUsd,
          };

          const shortCircuitReason = existing.spoofRisk
            ? "Spoof Risk"
            : audit.defaultAccountStateFrozen
              ? "DefaultAccountState Frozen"
              : audit.nonTransferable
                ? "NonTransferable"
                : null;

          const buyLadder: LadderRungResult[] = [];
          let exit25k: LadderRungResult = {
            side: "exit",
            targetUsd: LADDER_EXIT_RUNG_USD,
            status: "SHORT_CIRCUITED",
            note: "Skipped because $25k buy did not pass ceiling",
          };
          const effectiveMultiplier = audit.scaledUiMultiplier ?? 1;

          if (shortCircuitReason !== null) {
            for (const rungUsd of LADDER_BUY_RUNGS_USD) {
              buyLadder.push({
                side: "buy",
                targetUsd: rungUsd,
                status: "SHORT_CIRCUITED",
                note: shortCircuitReason,
              });
            }
            exit25k = {
              side: "exit",
              targetUsd: LADDER_EXIT_RUNG_USD,
              status: "SHORT_CIRCUITED",
              note: shortCircuitReason,
            };
          } else {
            // Probe $10k first so healthy Tier-1/Tier-2 mints stay <= 4 Jupiter calls (44 total
            // subrequests across 15 mints, safely below Cloudflare Workers' 50-subrequest limit).
            // Probe $1k only when $10k fails or exceeds the 250 bps ceiling.
            const probeBuyRung = (rungUsd: number) =>
              Effect.gen(function* () {
                const inAmountRaw = BigInt(rungUsd) * 1_000_000n;
                const quoteOutcome = yield* Effect.result(
                  jupiter.quote({
                    inputMint: USDC_MINT,
                    outputMint: existing.mint,
                    amountRaw: inAmountRaw,
                  }),
                );

                if (quoteOutcome._tag === "Failure") {
                  const err = quoteOutcome.failure;
                  const status: "NO_ROUTES" | "ERROR" =
                    err._tag === "JupiterNoRoutesError" ? "NO_ROUTES" : "ERROR";
                  return {
                    side: "buy" as const,
                    targetUsd: rungUsd,
                    status,
                    inAmountRaw: inAmountRaw.toString(),
                    inUsd: rungUsd,
                    note: err.message,
                  } satisfies LadderRungResult;
                }

                const q = quoteOutcome.success;
                const outUiTokens =
                  (Number(q.outAmount) / 10 ** audit.decimals) * effectiveMultiplier;
                const outUsd = spotPriceUsd !== null ? outUiTokens * spotPriceUsd : null;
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

                return {
                  side: "buy" as const,
                  targetUsd: rungUsd,
                  status: "OK" as const,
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
                } satisfies LadderRungResult;
              });

            const rung10k = yield* probeBuyRung(10000);
            const seed1k = existing.buyLadder.find((r) => r.targetUsd === 1000);

            if (rung10k.status === "OK" && rung10k.passedCeiling) {
              const rung1k: LadderRungResult =
                seed1k && seed1k.status === "OK"
                  ? {
                      ...seed1k,
                      effectiveImpactBps: Math.min(
                        seed1k.effectiveImpactBps ?? rung10k.effectiveImpactBps ?? 0,
                        rung10k.effectiveImpactBps ?? 0,
                      ),
                      passedCeiling: true,
                    }
                  : {
                      side: "buy",
                      targetUsd: 1000,
                      status: "OK",
                      inAmountRaw: (1000n * 1_000_000n).toString(),
                      inUsd: 1000,
                      jupiterPriceImpactBps: rung10k.jupiterPriceImpactBps,
                      transferFeeBps: audit.transferFeeBps,
                      executionShortfallVsSpotBps: rung10k.executionShortfallVsSpotBps,
                      effectiveImpactBps: rung10k.effectiveImpactBps,
                      passedCeiling: true,
                      routeLabels: rung10k.routeLabels,
                    };
              buyLadder.push(rung1k, rung10k);

              let stoppedBuy = false;
              let stopNote = "";
              for (const rungUsd of [25000, 100000] as const) {
                if (stoppedBuy) {
                  buyLadder.push({
                    side: "buy",
                    targetUsd: rungUsd,
                    status: "SHORT_CIRCUITED",
                    note: stopNote,
                  });
                  continue;
                }
                const rung = yield* probeBuyRung(rungUsd);
                buyLadder.push(rung);
                if (rung.status === "NO_ROUTES") {
                  stoppedBuy = true;
                  stopNote = `Short-circuited after NO_ROUTES at $${rungUsd}`;
                } else if (
                  rung.status === "OK" &&
                  (rung.effectiveImpactBps ?? 0) >= SHORT_CIRCUIT_IMPACT_BPS
                ) {
                  stoppedBuy = true;
                  stopNote = `Short-circuited after ${rung.effectiveImpactBps}bps >= ${SHORT_CIRCUIT_IMPACT_BPS}bps at $${rungUsd}`;
                }
              }
            } else {
              const rung1k = yield* probeBuyRung(1000);
              buyLadder.push(rung1k, rung10k);
              const stopNote =
                rung1k.status === "NO_ROUTES"
                  ? "Short-circuited after NO_ROUTES at $1000"
                  : rung10k.status === "NO_ROUTES"
                    ? "Short-circuited after NO_ROUTES at $10000"
                    : `Short-circuited after ${rung10k.effectiveImpactBps ?? rung1k.effectiveImpactBps ?? "high"}bps at $10000`;
              for (const rungUsd of [25000, 100000] as const) {
                buyLadder.push({
                  side: "buy",
                  targetUsd: rungUsd,
                  status: "SHORT_CIRCUITED",
                  note: stopNote,
                });
              }
            }

            buyLadder.sort((a, b) => a.targetUsd - b.targetUsd);

            const buy25k = buyLadder.find((r) => r.targetUsd === 25000);
            if (
              buy25k?.status === "OK" &&
              buy25k.passedCeiling &&
              spotPriceUsd !== null &&
              spotPriceUsd > 0
            ) {
              const rawRwaInNumber = Math.floor(
                (LADDER_EXIT_RUNG_USD / (spotPriceUsd * effectiveMultiplier)) *
                  10 ** audit.decimals,
              );
              const rawRwaIn = BigInt(Math.max(1, rawRwaInNumber));
              const actualInUsd =
                (Number(rawRwaIn) / 10 ** audit.decimals) * effectiveMultiplier * spotPriceUsd;

              const exitOutcome = yield* Effect.result(
                jupiter.quote({
                  inputMint: existing.mint,
                  outputMint: USDC_MINT,
                  amountRaw: rawRwaIn,
                }),
              );

              if (exitOutcome._tag === "Failure") {
                const err = exitOutcome.failure;
                exit25k = {
                  side: "exit",
                  targetUsd: LADDER_EXIT_RUNG_USD,
                  status: err._tag === "JupiterNoRoutesError" ? "NO_ROUTES" : "ERROR",
                  inAmountRaw: rawRwaIn.toString(),
                  inUsd: Number(actualInUsd.toFixed(2)),
                  note: err.message,
                };
              } else {
                const q = exitOutcome.success;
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
                  side: "exit",
                  targetUsd: LADDER_EXIT_RUNG_USD,
                  status: "OK",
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

          const { tier: computedTier, reason } = classifyFullLadderTier({
            spoofRisk: existing.spoofRisk,
            commodityCapUsd: existing.commodityCapUsd,
            audit,
            buyLadder,
            exit25k,
          });

          refreshedMints.push({
            ...existing,
            computedTier,
            tierMatchesExpected: computedTier === existing.expectedTier,
            classificationReason: reason,
            audit,
            spotPrice,
            buyLadder,
            exit25k,
          });
        }

        yield* Ref.set(stateRef, {
          generatedAt: new Date().toISOString(),
          epoch: epochSlot.epoch,
          slot: epochSlot.slot,
          mints: refreshedMints,
        });
      }).pipe(
        Effect.catch(() => Effect.void),
        Effect.ensuring(Ref.set(refreshInFlightRef, false)),
      );

      const getSeedMeta: TruthRegistryServiceShape["getSeedMeta"] = () =>
        Effect.succeed(seedMeta);

      const getRegistry: TruthRegistryServiceShape["getRegistry"] = () =>
        Effect.gen(function* () {
          const current = yield* Ref.get(stateRef);
          const stale = isStaleTimestamp(current.generatedAt);

          if (stale) {
            const shouldStart = yield* Ref.modify(refreshInFlightRef, (inFlight) =>
              inFlight ? ([false, true] as const) : ([true, true] as const),
            );
            if (shouldStart) {
              if (options?.onBackgroundTask) {
                options.onBackgroundTask(
                  Effect.runPromise(refreshRegistryEffect).catch(() => undefined),
                );
              } else {
                yield* Effect.forkDetach(refreshRegistryEffect);
              }
            }
          }

          return {
            attribution: TRUTH_REGISTRY_ATTRIBUTION,
            disclaimer: TRUTH_REGISTRY_DISCLAIMER,
            generatedAt: current.generatedAt,
            epoch: current.epoch,
            slot: current.slot,
            stale,
            mints: current.mints,
          };
        });

      const getWhalePresets: TruthRegistryServiceShape["getWhalePresets"] = () =>
        Effect.succeed(whalePresets);

      const getSeedDailyPriceSeries: TruthRegistryServiceShape["getSeedDailyPriceSeries"] = () =>
        Effect.succeed(dailyPriceSeries);

      const inspectMint: TruthRegistryServiceShape["inspectMint"] = (mint) =>
        Effect.gen(function* () {
          if (!isAddress(mint)) {
            return yield* Effect.fail(
              new SolanaInvalidAddressError({
                address: mint,
                message: "Invalid Solana mint address",
              }),
            );
          }

          const current = yield* Ref.get(stateRef);
          const curated = current.mints.find((m) => m.mint === mint);

          const [auditsMap, tokenInfo] = yield* Effect.all(
            [
              solanaRpc.auditMints([mint]),
              coingecko.getTokenInfo(mint).pipe(
                Effect.catch((err) => {
                  if (err._tag === "CoinGeckoRequestError" && err.status === 404) {
                    return Effect.succeed(null);
                  }
                  return Effect.succeed(null);
                }),
              ),
            ],
            { concurrency: "unbounded" },
          );

          const audit = auditsMap.get(mint)!;
          const spoofRisk = curated?.spoofRisk ?? false;
          const spotPriceUsd = curated?.spotPrice.spotPriceUsd ?? null;
          const symbol = curated?.symbol ?? tokenInfo?.symbol ?? mint.slice(0, 6);
          const name = curated?.name ?? tokenInfo?.name ?? symbol;

          let probe10k: LadderRungResult;
          let computedTier: TruthTier;
          let classificationReason: string;

          if (spoofRisk) {
            probe10k = {
              side: "buy",
              targetUsd: INSPECT_PROBE_USD,
              status: "SHORT_CIRCUITED",
              note: "Spoof Risk flagged on unverified mint",
            };
            computedTier = "Unroutable";
            classificationReason = "Spoof Risk flagged on unverified mint";
          } else if (audit.defaultAccountStateFrozen) {
            probe10k = {
              side: "buy",
              targetUsd: INSPECT_PROBE_USD,
              status: "SHORT_CIRCUITED",
              note: "Token-2022 DefaultAccountState is Frozen",
            };
            computedTier = "Unroutable";
            classificationReason = "Token-2022 DefaultAccountState is Frozen";
          } else if (audit.nonTransferable) {
            probe10k = {
              side: "buy",
              targetUsd: INSPECT_PROBE_USD,
              status: "SHORT_CIRCUITED",
              note: "Token-2022 NonTransferable extension active",
            };
            computedTier = "Unroutable";
            classificationReason = "Token-2022 NonTransferable extension active";
          } else {
            const quoteRes = yield* Effect.result(
              jupiter.quote({
                inputMint: USDC_MINT,
                outputMint: mint,
                amountRaw: INSPECT_PROBE_USDC_RAW,
              }),
            );

            if (quoteRes._tag === "Failure") {
              const err = quoteRes.failure;
              if (err._tag === "JupiterNoRoutesError") {
                probe10k = {
                  side: "buy",
                  targetUsd: INSPECT_PROBE_USD,
                  status: "NO_ROUTES",
                  inAmountRaw: INSPECT_PROBE_USDC_RAW.toString(),
                  inUsd: INSPECT_PROBE_USD,
                  note: err.message,
                };
                computedTier = "Unroutable";
                classificationReason = "NO_ROUTES at $10,000 buy probe";
              } else {
                return yield* Effect.fail(err);
              }
            } else {
              const q = quoteRes.success;
              const effectiveMultiplier = audit.scaledUiMultiplier ?? 1;
              const outUiTokens =
                (Number(q.outAmount) / 10 ** audit.decimals) * effectiveMultiplier;
              const outUsd = spotPriceUsd !== null ? outUiTokens * spotPriceUsd : null;
              const jupiterPriceImpactBps = Math.max(
                0,
                Math.round(Math.abs(Number(q.priceImpactPct ?? 0)) * 10_000),
              );
              const executionShortfallVsSpotBps =
                outUsd !== null
                  ? Math.max(0, Math.round((1 - outUsd / INSPECT_PROBE_USD) * 10_000))
                  : 0;
              const effectiveImpactBps = Math.max(
                jupiterPriceImpactBps + audit.transferFeeBps,
                executionShortfallVsSpotBps,
              );
              const passedCeiling = effectiveImpactBps <= MAX_EFFECTIVE_IMPACT_BPS;
              const routeLabels = (q.routePlan ?? [])
                .map((rp) => rp.swapInfo?.label)
                .filter((l): l is string => Boolean(l));

              probe10k = {
                side: "buy",
                targetUsd: INSPECT_PROBE_USD,
                status: "OK",
                inAmountRaw: INSPECT_PROBE_USDC_RAW.toString(),
                outAmountRaw: q.outAmount,
                inUsd: INSPECT_PROBE_USD,
                outUsd: outUsd !== null ? Number(outUsd.toFixed(2)) : undefined,
                jupiterPriceImpactBps,
                transferFeeBps: audit.transferFeeBps,
                executionShortfallVsSpotBps,
                effectiveImpactBps,
                passedCeiling,
                routeLabels,
              };

              if (!passedCeiling) {
                computedTier = "Cliff";
                classificationReason = `Failed $10k buy probe (effectiveImpact=${effectiveImpactBps}bps > ${MAX_EFFECTIVE_IMPACT_BPS}bps ceiling)`;
              } else if (curated !== undefined) {
                computedTier = curated.computedTier;
                classificationReason = curated.classificationReason;
              } else {
                computedTier = "Tier2Capped";
                classificationReason = `Passed single $10k buy probe (${effectiveImpactBps}bps <= ${MAX_EFFECTIVE_IMPACT_BPS}bps ceiling; capped pending full $100k + $25k exit ladder)`;
              }
            }
          }

          return {
            mint,
            symbol,
            name,
            isCurated: curated !== undefined,
            spoofRisk,
            computedTier,
            classificationReason,
            audit,
            spotPriceUsd,
            tokenInfo,
            probe10k,
          };
        });

      return TruthRegistryService.of({
        getSeedMeta,
        getRegistry,
        getWhalePresets,
        getSeedDailyPriceSeries,
        inspectMint,
      });
    }),
    );
  }

  static readonly layer: Layer.Layer<
    TruthRegistryService,
    TruthRegistrySeedError,
    SolanaRpcClient | CoinGeckoClient | JupiterClient
  > = TruthRegistryService.makeLayer();
}
