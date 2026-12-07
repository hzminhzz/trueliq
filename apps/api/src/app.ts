import { isAddress, isSignature } from "@solana/kit";
import {
  buildValidatedPlan,
  RebalanceSessionStore,
  type RebalanceSession,
} from "@trueliq/rebalance-machine";
import { Config, Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import {
  HttpApi,
  HttpApiBuilder,
  HttpApiEndpoint,
  HttpApiGroup,
} from "effect/http-api";
import { AppConfig, parseCorsOrigins } from "./config.ts";
import {
  ALLOCATION_PRESETS,
  ALLOCATION_PRESETS_BY_ID,
  BASE_ASSETS,
  BPS_TOTAL,
  buildPortfolioDiagnosis,
  clampAndRedistributeWeights,
  COINGECKO_ATTRIBUTION,
  CURATED_BY_MINT,
  DUST_THRESHOLD_USD,
  isStablecoinMint,
  matchDirectBipartiteLegs,
  runStressTest,
  SOL_GAS_RESERVE,
  SPL_TOKEN_PROGRAM_ADDRESS,
  TOP_QUOTED_NON_STABLES,
  TRUELIQ_DISCLAIMER,
  type AllocationPresetId,
  type DailyPricePoint,
  type ExitQuoteInput,
  type HoldingBucket,
  type HoldingStatusTag,
  type PortfolioDiagnosis,
  type QuoteSource,
  type RawTokenBalanceInput,
  type RebalanceMode,
  type RequestedWeight,
  type Token2022AuditInfo,
  type TruthTier,
  type ValuedHolding,
} from "./domain/index.ts";
import {
  extractClientIp,
  RateLimiter,
  type RateLimitExceededError,
  type RateLimitTier,
} from "./rate-limit.ts";
import {
  CoinGeckoClient,
  SOL_NATIVE_MINT,
  WHALE_WALLET_TTL_MS,
  type CoinGeckoTokensMultiResponse,
} from "./services/coingecko.ts";
import { JupiterClient, type JupiterQuoteResponse } from "./services/jupiter.ts";
import {
  sanitizeRpcJsonValue,
  SolanaRpcClient,
  type MintAudit,
  type SolBalanceResult,
} from "./services/solana-rpc.ts";
import {
  TruthRegistryService,
  type TruthRegistryResponse as ServiceTruthRegistryResponse,
  type TruthRegistrySeedError,
} from "./services/truth-registry.ts";
import {
  buildSessionAuditBundle,
  SessionRegistry,
  type ProjectedAllocationWire,
  type SimulatedLegWire,
  type StoredPlanLeg,
  type TargetAllocationWire,
} from "./sessions.ts";

// ---------------------------------------------------------------------------
// HTTP Error Schemas (exact HTTP status codes 400, 404, 409, 429, 502)
// ---------------------------------------------------------------------------

export class BadRequestApiError extends Schema.TaggedError<BadRequestApiError>()(
  "BadRequestApiError",
  {
    error: Schema.String,
    message: Schema.String,
    reasons: Schema.optional(Schema.Array(Schema.String)),
  },
  { httpApiStatus: 400 },
) {}

export class NotFoundApiError extends Schema.TaggedError<NotFoundApiError>()(
  "NotFoundApiError",
  {
    error: Schema.String,
    message: Schema.String,
  },
  { httpApiStatus: 404 },
) {}

export class ConflictApiError extends Schema.TaggedError<ConflictApiError>()(
  "ConflictApiError",
  {
    error: Schema.String,
    message: Schema.String,
  },
  { httpApiStatus: 409 },
) {}

export class RateLimitApiError extends Schema.TaggedError<RateLimitApiError>()(
  "RateLimitApiError",
  {
    error: Schema.String,
    message: Schema.String,
    retryAfterSeconds: Schema.Number,
  },
  { httpApiStatus: 429 },
) {}

export class BadGatewayApiError extends Schema.TaggedError<BadGatewayApiError>()(
  "BadGatewayApiError",
  {
    error: Schema.String,
    message: Schema.String,
  },
  { httpApiStatus: 502 },
) {}

const CommonApiErrors = [
  BadRequestApiError,
  NotFoundApiError,
  ConflictApiError,
  RateLimitApiError,
  BadGatewayApiError,
] as const;

// ---------------------------------------------------------------------------
// Wire Contract Schemas (100% parity with apps/web/src/lib/types.ts)
// ---------------------------------------------------------------------------

const JsonRecordSchema = Schema.Record(Schema.String, Schema.Unknown);

const HealthResponseSchema = Schema.Struct({
  ok: Schema.Boolean,
  service: Schema.String,
  attribution: Schema.String,
  seedGeneratedAt: Schema.String,
  epoch: Schema.Number,
  slot: Schema.Number,
});

const WhalePresetSchema = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  address: Schema.String,
  solBalance: Schema.Number,
  analyzedNavUsd: Schema.Number,
  pricedNonStableCount: Schema.Number,
});

const AllocationWeightInputSchema = Schema.Struct({
  symbol: Schema.optional(Schema.String),
  mint: Schema.String,
  weightBps: Schema.Number,
});

const AllocationWeightWireSchema = Schema.Struct({
  symbol: Schema.String,
  mint: Schema.String,
  weightBps: Schema.Number,
});

const AllocationPresetSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.String,
  weights: Schema.Array(AllocationWeightWireSchema),
});

const PresetsResponseSchema = Schema.Struct({
  attribution: Schema.String,
  whalePresets: Schema.Array(WhalePresetSchema),
  allocationPresets: Schema.Array(AllocationPresetSchema),
});

const Token2022ExtensionsSchema = Schema.Struct({
  transferFeeBps: Schema.NullOr(Schema.Number),
  permanentDelegate: Schema.NullOr(Schema.Union([Schema.String, Schema.Boolean])),
  pausable: Schema.Boolean,
  paused: Schema.Boolean,
  defaultAccountStateFrozen: Schema.Boolean,
  scaledUiMultiplier: Schema.NullOr(Schema.Number),
  nonTransferable: Schema.Boolean,
  transferHookProgramId: Schema.NullOr(Schema.String),
});

const BuyLadderEntrySchema = Schema.Struct({
  usd: Schema.Number,
  status: Schema.String,
  effectiveImpactBps: Schema.NullOr(Schema.Number),
});

const ExitProbeResultSchema = Schema.Struct({
  status: Schema.String,
  effectiveImpactBps: Schema.NullOr(Schema.Number),
});

const TruthRegistryMintSchema = Schema.Struct({
  symbol: Schema.String,
  name: Schema.String,
  mint: Schema.String,
  issuer: Schema.String,
  computedTier: Schema.String,
  classificationReason: Schema.String,
  spotPriceUsd: Schema.NullOr(Schema.Number),
  commodityCapUsd: Schema.NullOr(Schema.Number),
  spoofRisk: Schema.Boolean,
  tokenProgramLabel: Schema.String,
  decimals: Schema.Number,
  extensions: Token2022ExtensionsSchema,
  buyLadder: Schema.Array(BuyLadderEntrySchema),
  exit25k: ExitProbeResultSchema,
});

const TruthRegistryResponseSchema = Schema.Struct({
  attribution: Schema.String,
  disclaimer: Schema.String,
  generatedAt: Schema.String,
  epoch: Schema.Number,
  slot: Schema.Number,
  stale: Schema.Boolean,
  mints: Schema.Array(TruthRegistryMintSchema),
});

const MintInspectResponseSchema = Schema.Struct({
  attribution: Schema.String,
  disclaimer: Schema.String,
  mint: Schema.String,
  symbol: Schema.NullOr(Schema.String),
  name: Schema.NullOr(Schema.String),
  issuer: Schema.NullOr(Schema.String),
  computedTier: Schema.String,
  classificationReason: Schema.String,
  spotPriceUsd: Schema.NullOr(Schema.Number),
  spoofRisk: Schema.Boolean,
  tokenProgramLabel: Schema.String,
  decimals: Schema.NullOr(Schema.Number),
  extensions: Token2022ExtensionsSchema,
  probe10k: Schema.Struct({
    usd: Schema.Number,
    status: Schema.String,
    effectiveImpactBps: Schema.NullOr(Schema.Number),
    priceImpactBps: Schema.NullOr(Schema.Number),
    quoteSource: Schema.NullOr(Schema.String),
  }),
  buyLadder: Schema.optional(Schema.Array(BuyLadderEntrySchema)),
  exit25k: Schema.optional(ExitProbeResultSchema),
  checkedAt: Schema.String,
});

const DiagnosedHoldingSchema = Schema.Struct({
  mint: Schema.String,
  symbol: Schema.String,
  name: Schema.String,
  logoUrl: Schema.NullOr(Schema.String),
  decimals: Schema.Number,
  balanceRaw: Schema.String,
  balanceUi: Schema.Number,
  scaledUiMultiplier: Schema.NullOr(Schema.Number),
  spotPriceUsd: Schema.NullOr(Schema.Number),
  spotValueUsd: Schema.Number,
  executableValueUsd: Schema.NullOr(Schema.Number),
  haircutUsd: Schema.NullOr(Schema.Number),
  haircutBps: Schema.NullOr(Schema.Number),
  priceImpactBps: Schema.NullOr(Schema.Number),
  bucket: Schema.String,
  statusTag: Schema.String,
  quoteSource: Schema.String,
  coinId: Schema.NullOr(Schema.String),
  isSol: Schema.Boolean,
  isStable: Schema.Boolean,
});

const DiagnoseRequestSchema = Schema.Struct({
  walletAddress: Schema.String,
});

const DiagnoseResponseSchema = Schema.Struct({
  attribution: Schema.String,
  disclaimer: Schema.String,
  walletAddress: Schema.String,
  asOf: Schema.String,
  degradedQuotes: Schema.Boolean,
  solBalance: Schema.Number,
  solReserveRequired: Schema.Number,
  hasSufficientSolReserve: Schema.Boolean,
  spotNavUsd: Schema.Number,
  analyzedNavUsd: Schema.Number,
  executableNavUsd: Schema.Number,
  phantomHaircutUsd: Schema.Number,
  phantomHaircutBps: Schema.Number,
  holdings: Schema.Array(DiagnosedHoldingSchema),
});

const StressTestHoldingInputSchema = Schema.Struct({
  mint: Schema.String,
  symbol: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  logoUrl: Schema.optional(Schema.NullOr(Schema.String)),
  decimals: Schema.optional(Schema.Number),
  balanceRaw: Schema.optional(Schema.String),
  balanceUi: Schema.optional(Schema.Number),
  scaledUiMultiplier: Schema.optional(Schema.NullOr(Schema.Number)),
  spotPriceUsd: Schema.optional(Schema.NullOr(Schema.Number)),
  spotValueUsd: Schema.NullOr(Schema.Number),
  executableValueUsd: Schema.optional(Schema.NullOr(Schema.Number)),
  haircutUsd: Schema.optional(Schema.NullOr(Schema.Number)),
  haircutBps: Schema.optional(Schema.NullOr(Schema.Number)),
  priceImpactBps: Schema.optional(Schema.NullOr(Schema.Number)),
  bucket: Schema.String,
  statusTag: Schema.optional(Schema.String),
  quoteSource: Schema.optional(Schema.String),
  coinId: Schema.optional(Schema.NullOr(Schema.String)),
  isSol: Schema.optional(Schema.Boolean),
  isStable: Schema.optional(Schema.Boolean),
});

const StressTestRequestSchema = Schema.Struct({
  holdings: Schema.Array(StressTestHoldingInputSchema),
  analyzedNavUsd: Schema.Number,
  presetId: Schema.optional(Schema.String),
  targetWeights: Schema.optional(Schema.Array(AllocationWeightInputSchema)),
});

const TargetAllocationItemSchema = Schema.Struct({
  symbol: Schema.String,
  mint: Schema.String,
  tier: Schema.String,
  requestedBps: Schema.Number,
  clampedBps: Schema.Number,
  allocUsd: Schema.Number,
  allocCents: Schema.Number,
});

const RiskSummaryMetricsSchema = Schema.Struct({
  annualizedVolPct: Schema.Number,
  maxDrawdownPct: Schema.Number,
  worst10SolCrashAvgPct: Schema.Number,
  totalReturnPct: Schema.Number,
});

const WorstCrashDaySchema = Schema.Struct({
  date: Schema.String,
  solReturnPct: Schema.Number,
  beforeReturnPct: Schema.Number,
  afterReturnPct: Schema.Number,
});

const EquityCurvePointSchema = Schema.Struct({
  date: Schema.String,
  beforeIndex: Schema.Number,
  afterIndex: Schema.Number,
  solIndex: Schema.Number,
});

const StressTestResponseSchema = Schema.Struct({
  attribution: Schema.String,
  disclaimer: Schema.String,
  alignedDays: Schema.Number,
  dateRange: Schema.Struct({
    start: Schema.String,
    end: Schema.String,
  }),
  historicalCoveragePct: Schema.Number,
  clamped: Schema.Boolean,
  clampNotes: Schema.Array(Schema.String),
  targetAllocation: Schema.Array(TargetAllocationItemSchema),
  before: RiskSummaryMetricsSchema,
  after: RiskSummaryMetricsSchema,
  worst10SolCrashDays: Schema.Array(WorstCrashDaySchema),
  equityCurve: Schema.Array(EquityCurvePointSchema),
});

const RebalanceMachineStateSchema = Schema.Struct({
  phase: Schema.Literals([
    "Draft",
    "TruthChecked",
    "Simulated",
    "Executing",
    "Settled",
    "PartialSettled",
    "Aborted",
    "Expired",
  ]),
  targetWeightSumBps: Schema.Number,
  totalLegs: Schema.Number,
  worstTargetTier: Schema.String,
  maxLegImpactBps: Schema.Number,
  maxTier2AllocCents: Schema.Number,
  cliffAllocCents: Schema.Number,
  planHash: Schema.Number,
  simulatedPlanHash: Schema.Number,
  quoteExpiresAt: Schema.Number,
  inFlightLeg: Schema.Number,
  completedLegs: Schema.Number,
  clock: Schema.Number,
});

const RebalancePlanLegSchema = Schema.Struct({
  legIndex: Schema.Number,
  inputMint: Schema.String,
  inputSymbol: Schema.String,
  outputMint: Schema.String,
  outputSymbol: Schema.String,
  amountUsd: Schema.Number,
  inputAmountUsd: Schema.Number,
  inputAmountRaw: Schema.String,
  inputAmountUi: Schema.Number,
  outputAmountUi: Schema.NullOr(Schema.Number),
  effectiveImpactBps: Schema.Number,
  priceImpactBps: Schema.Number,
  outputTier: Schema.String,
  tier: Schema.String,
  scaledUiMultiplier: Schema.NullOr(Schema.Number),
  outputScaledUiMultiplier: Schema.NullOr(Schema.Number),
  tokenProgramLabel: Schema.String,
  outputTokenProgramLabel: Schema.String,
  note: Schema.NullOr(Schema.String),
});

const ProjectedAllocationEntrySchema = Schema.Struct({
  symbol: Schema.String,
  mint: Schema.String,
  targetBps: Schema.Number,
  projectedBps: Schema.Number,
  driftBps: Schema.Number,
  targetUsd: Schema.Number,
  projectedUsd: Schema.Number,
});

const RebalancePlanRequestSchema = Schema.Struct({
  walletAddress: Schema.String,
  mode: Schema.Literals(["watch", "connected"]),
  presetId: Schema.optional(Schema.String),
  targetWeights: Schema.optional(Schema.Array(AllocationWeightInputSchema)),
});

const RebalancePlanResponseSchema = Schema.Struct({
  attribution: Schema.String,
  disclaimer: Schema.String,
  sessionId: Schema.String,
  mode: Schema.Literals(["watch", "connected"]),
  minLegUsd: Schema.Number,
  solGasReserveSol: Schema.Number,
  planHash: Schema.Number,
  machineState: RebalanceMachineStateSchema,
  targetAllocation: Schema.Array(TargetAllocationItemSchema),
  projectedPostPlanAllocation: Schema.Array(ProjectedAllocationEntrySchema),
  legs: Schema.Array(RebalancePlanLegSchema),
  auditBundle: JsonRecordSchema,
});

const RebalanceSimulateRequestSchema = Schema.Struct({
  sessionId: Schema.String,
  refreshQuotes: Schema.optional(Schema.Boolean),
});

const SimulatedLegSchema = Schema.Struct({
  legIndex: Schema.Number,
  inputSymbol: Schema.String,
  outputSymbol: Schema.String,
  swapTransactionBase64: Schema.String,
  lastValidBlockHeight: Schema.NullOr(Schema.Number),
  destAta: Schema.NullOr(Schema.String),
  destTokenProgram: Schema.NullOr(Schema.String),
  err: Schema.Unknown,
  unitsConsumed: Schema.NullOr(Schema.Number),
  postTokenBalancesReturned: Schema.Boolean,
  destAtaDeltaRaw: Schema.NullOr(Schema.String),
  logsPreview: Schema.Array(Schema.String),
});

const RebalanceSimulateResponseSchema = Schema.Struct({
  attribution: Schema.String,
  sessionId: Schema.String,
  machineState: RebalanceMachineStateSchema,
  simulationPassed: Schema.Boolean,
  quoteExpiresAt: Schema.String,
  simulatedAt: Schema.String,
  legs: Schema.Array(SimulatedLegSchema),
  auditBundle: JsonRecordSchema,
});

const RebalanceSessionEventPayloadSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("beginLeg"),
    legIndex: Schema.Number,
  }),
  Schema.Struct({
    type: Schema.Literal("confirmLeg"),
    signature: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("failOrCancelLeg"),
    reason: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("expireQuote"),
  }),
]);

const VerifiedSignatureEntrySchema = Schema.Struct({
  legIndex: Schema.Number,
  signature: Schema.String,
  confirmedAt: Schema.String,
  slot: Schema.optional(Schema.Number),
});

const RebalanceEventResponseSchema = Schema.Struct({
  attribution: Schema.String,
  sessionId: Schema.String,
  machineState: RebalanceMachineStateSchema,
  receipt: Schema.optional(JsonRecordSchema),
  verifiedSignatures: Schema.Array(VerifiedSignatureEntrySchema),
  auditBundle: JsonRecordSchema,
});

// ---------------------------------------------------------------------------
// HttpApi Contract (9 locked routes; ZERO /v1/rpc-relay)
// ---------------------------------------------------------------------------

export class SystemGroup extends HttpApiGroup.make("system").add(
  HttpApiEndpoint.get("health", "/health", {
    success: HealthResponseSchema,
    error: CommonApiErrors,
  }),
) {}

export class V1Group extends HttpApiGroup.make("v1")
  .add(
    HttpApiEndpoint.get("presets", "/v1/presets", {
      success: PresetsResponseSchema,
      error: CommonApiErrors,
    }),
  )
  .add(
    HttpApiEndpoint.get("truthRegistry", "/v1/truth-registry", {
      success: TruthRegistryResponseSchema,
      error: CommonApiErrors,
    }),
  )
  .add(
    HttpApiEndpoint.get("inspectMint", "/v1/truth-registry/inspect/:mint", {
      params: { mint: Schema.String },
      success: MintInspectResponseSchema,
      error: CommonApiErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("diagnose", "/v1/diagnose", {
      payload: DiagnoseRequestSchema,
      success: DiagnoseResponseSchema,
      error: CommonApiErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("stressTest", "/v1/stress-test", {
      payload: StressTestRequestSchema,
      success: StressTestResponseSchema,
      error: CommonApiErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("rebalancePlan", "/v1/rebalance/plan", {
      payload: RebalancePlanRequestSchema,
      success: RebalancePlanResponseSchema,
      error: CommonApiErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("rebalanceSimulate", "/v1/rebalance/simulate", {
      payload: RebalanceSimulateRequestSchema,
      success: RebalanceSimulateResponseSchema,
      error: CommonApiErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("rebalanceSessionEvent", "/v1/rebalance/session/:id/event", {
      params: { id: Schema.String },
      payload: RebalanceSessionEventPayloadSchema,
      success: RebalanceEventResponseSchema,
      error: CommonApiErrors,
    }),
  ) {}

export class TrueLiqApi extends HttpApi.make("trueliq").add(SystemGroup).add(V1Group) {}

// ---------------------------------------------------------------------------
// Internal Helpers
// ---------------------------------------------------------------------------

function round2(value: number): number {
  return Number.isFinite(value) ? Math.round(value * 100) / 100 : 0;
}

function asFinitePositive(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value;
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return null;
}

function toRateLimitApiError(err: RateLimitExceededError): RateLimitApiError {
  return new RateLimitApiError({
    error: "rate_limit_exceeded",
    message: err.message,
    retryAfterSeconds: err.retryAfterSeconds,
  });
}

function enforceRateLimit(
  tier: RateLimitTier,
  headers: Readonly<Record<string, string | undefined>>,
): Effect.Effect<void, RateLimitApiError, RateLimiter> {
  return Effect.gen(function* () {
    const limiter = yield* RateLimiter;
    const clientIp = extractClientIp(headers);
    yield* limiter.check(tier, clientIp).pipe(Effect.mapError(toRateLimitApiError));
  });
}

function toAuditInfo(audit: MintAudit): Token2022AuditInfo {
  return {
    tokenProgram: audit.tokenProgram,
    transferFeeBps: audit.transferFeeBps,
    defaultAccountStateFrozen: audit.defaultAccountStateFrozen,
    nonTransferable: audit.nonTransferable,
    permanentDelegate: audit.permanentDelegate !== null,
    scaledUiMultiplier: audit.scaledUiMultiplier,
  };
}

function toExtensionsWire(audit: MintAudit) {
  return {
    transferFeeBps: audit.transferFeeBps,
    permanentDelegate: audit.permanentDelegate,
    pausable: audit.pausable,
    paused: audit.paused,
    defaultAccountStateFrozen: audit.defaultAccountStateFrozen,
    scaledUiMultiplier: audit.scaledUiMultiplier,
    nonTransferable: audit.nonTransferable,
    transferHookProgramId: audit.transferHookProgramId,
  };
}

function extractPoolLiquidityByMint(
  tokensMulti: CoinGeckoTokensMultiResponse,
): Map<string, number> {
  const includedById = new Map<string, number>();
  for (const pool of tokensMulti.included ?? []) {
    const reserve = asFinitePositive(pool.attributes?.reserve_in_usd);
    if (pool.id && reserve !== null) {
      includedById.set(pool.id, reserve);
    }
  }

  const byMint = new Map<string, number>();
  for (const item of tokensMulti.data ?? []) {
    const addr = item.attributes?.address;
    if (!addr) continue;
    let best = asFinitePositive(item.attributes?.total_reserve_in_usd) ?? 0;
    for (const ref of item.relationships?.top_pools?.data ?? []) {
      const r = includedById.get(ref.id);
      if (r !== undefined && r > best) {
        best = r;
      }
    }
    if (best > 0) {
      byMint.set(addr, best);
    }
  }
  return byMint;
}

function resolveRequestedWeights(
  presetId: string | undefined,
  targetWeights: ReadonlyArray<{ readonly mint: string; readonly symbol?: string; readonly weightBps: number }> | undefined,
): Effect.Effect<ReadonlyArray<RequestedWeight>, BadRequestApiError> {
  if (targetWeights !== undefined && targetWeights.length > 0) {
    return Effect.succeed(
      targetWeights.map((w) => ({
        mint: w.mint,
        ...(w.symbol !== undefined ? { symbol: w.symbol } : {}),
        weightBps: w.weightBps,
      })),
    );
  }
  if (presetId !== undefined) {
    const preset = ALLOCATION_PRESETS_BY_ID.get(presetId as AllocationPresetId);
    if (preset === undefined) {
      return Effect.fail(
        new BadRequestApiError({
          error: "invalid_preset",
          message: `Unknown allocation preset: ${presetId}`,
        }),
      );
    }
    return Effect.succeed(
      preset.weights.map((w) => ({
        mint: w.mint,
        symbol: w.symbol,
        weightBps: w.weightBps,
      })),
    );
  }
  return Effect.fail(
    new BadRequestApiError({
      error: "missing_targets",
      message: "Either presetId or non-empty targetWeights is required",
    }),
  );
}

function buildRegistryLookups(registry: ServiceTruthRegistryResponse) {
  const tierByMint: Record<string, TruthTier> = {
    [BASE_ASSETS.SOL.mint]: "Tier1Core",
    [BASE_ASSETS.USDC.mint]: "Tier1Core",
  };
  const symbolByMint: Record<string, string> = {
    [BASE_ASSETS.SOL.mint]: BASE_ASSETS.SOL.symbol,
    [BASE_ASSETS.USDC.mint]: BASE_ASSETS.USDC.symbol,
  };
  const spotPricesByMint: Record<string, number> = {
    [BASE_ASSETS.USDC.mint]: 1,
  };
  const decimalsByMint: Record<string, number> = {
    [BASE_ASSETS.SOL.mint]: BASE_ASSETS.SOL.decimals,
    [BASE_ASSETS.USDC.mint]: BASE_ASSETS.USDC.decimals,
  };
  const auditByMint = new Map<string, MintAudit>();

  for (const m of registry.mints) {
    tierByMint[m.mint] = m.computedTier;
    symbolByMint[m.mint] = m.symbol;
    if (m.spotPrice.spotPriceUsd !== null && m.spotPrice.spotPriceUsd > 0) {
      spotPricesByMint[m.mint] = m.spotPrice.spotPriceUsd;
    }
    decimalsByMint[m.mint] = m.audit.decimals;
    auditByMint.set(m.mint, m.audit);
  }

  return {
    tierByMint,
    symbolByMint,
    spotPricesByMint,
    decimalsByMint,
    auditByMint,
  };
}

interface InternalDiagnosisResult {
  readonly diagnosis: PortfolioDiagnosis;
  readonly solBal: SolBalanceResult;
  readonly auditsMap: Map<string, MintAudit>;
  readonly registry: ServiceTruthRegistryResponse;
  readonly asOf: string;
}

function runWalletDiagnosis(
  walletAddress: string,
): Effect.Effect<
  InternalDiagnosisResult,
  BadRequestApiError | BadGatewayApiError,
  CoinGeckoClient | SolanaRpcClient | JupiterClient | TruthRegistryService
> {
  return Effect.gen(function* () {
    if (!isAddress(walletAddress)) {
      return yield* Effect.fail(
        new BadRequestApiError({
          error: "invalid_wallet_address",
          message: `Invalid Solana wallet address: ${walletAddress}`,
        }),
      );
    }

    const coingecko = yield* CoinGeckoClient;
    const solanaRpc = yield* SolanaRpcClient;
    const jupiter = yield* JupiterClient;
    const truthRegistry = yield* TruthRegistryService;

    const whalePresets = yield* truthRegistry.getWhalePresets();
    const isWhale = whalePresets.some((p) => p.address === walletAddress);
    const ttlOverrideMs = isWhale ? WHALE_WALLET_TTL_MS : undefined;

    const [walletBalances, solBal, registry, seedSeries] = yield* Effect.all(
      [
        coingecko.getWalletBalances(walletAddress, ttlOverrideMs).pipe(
          Effect.mapError(
            (err) =>
              new BadGatewayApiError({
                error: "coingecko_upstream_error",
                message: err.message,
              }),
          ),
        ),
        solanaRpc.getSolBalance(walletAddress).pipe(
          Effect.mapError((err) =>
            err._tag === "SolanaInvalidAddressError"
              ? new BadRequestApiError({
                  error: "invalid_wallet_address",
                  message: err.message,
                })
              : new BadGatewayApiError({
                  error: "solana_rpc_error",
                  message: err.message,
                }),
          ),
        ),
        truthRegistry.getRegistry(),
        truthRegistry.getSeedDailyPriceSeries(),
      ],
      { concurrency: "unbounded" },
    );

    const curatedRegistryByMint = new Map(registry.mints.map((m) => [m.mint, m] as const));

    // Resolve authoritative SOL spot price
    const nativeEntry = walletBalances.balances.find(
      (b) => b.isNative || b.mint === SOL_NATIVE_MINT,
    );
    let solPriceUsd: number | null =
      nativeEntry?.priceUsd !== null &&
      nativeEntry?.priceUsd !== undefined &&
      nativeEntry.priceUsd > 0
        ? nativeEntry.priceUsd
        : null;

    if (solPriceUsd === null) {
      const markets = yield* coingecko
        .getCoinsMarkets(["solana"])
        .pipe(Effect.catch(() => Effect.succeed([])));
      const marketSolPrice = asFinitePositive(markets[0]?.current_price);
      if (marketSolPrice !== null) {
        solPriceUsd = marketSolPrice;
      } else {
        const solSeedSeries = seedSeries["SOL"] ?? seedSeries[SOL_NATIVE_MINT];
        const lastPoint =
          solSeedSeries && solSeedSeries.length > 0
            ? solSeedSeries[solSeedSeries.length - 1]
            : undefined;
        solPriceUsd = lastPoint ? lastPoint[1] : null;
      }
    }

    // Separate SPL/Token-2022 balances (exclude native SOL since we get it directly from RPC)
    const nonNativeBalances = walletBalances.balances.filter(
      (b) => !b.isNative && b.mint !== SOL_NATIVE_MINT,
    );

    // Choose priced holdings >= $10 (plus curated mints) for on-chain SPL/Token-2022 mint audit
    const pricedNonNative = nonNativeBalances
      .map((b) => {
        const curatedReg = curatedRegistryByMint.get(b.mint);
        const priceUsd = b.priceUsd ?? curatedReg?.spotPrice.spotPriceUsd ?? null;
        const valueUsd =
          b.valueUsd ?? (priceUsd !== null && priceUsd > 0 ? b.balanceUi * priceUsd : null);
        return { balance: b, priceUsd, valueUsd, curatedReg };
      })
      .sort((a, b) => (b.valueUsd ?? -1) - (a.valueUsd ?? -1));

    const mintsToAudit = pricedNonNative
      .filter((item) => (item.valueUsd ?? 0) >= DUST_THRESHOLD_USD || item.curatedReg !== undefined)
      .slice(0, 15)
      .map((item) => item.balance.mint)
      .filter((mint) => isAddress(mint));

    const auditsMap = new Map<string, MintAudit>();
    // Seed with known curated audits first
    for (const m of registry.mints) {
      auditsMap.set(m.mint, m.audit);
    }

    if (mintsToAudit.length > 0) {
      const rpcAudits = yield* solanaRpc.auditMints(mintsToAudit).pipe(
        Effect.catch(() => Effect.succeed(new Map<string, MintAudit>())),
      );
      for (const [mint, audit] of rpcAudits) {
        auditsMap.set(mint, audit);
      }
    }

    // Rank non-stable priced holdings >= $10 to select top 5 for Jupiter exit quotes
    interface QuoteCandidate {
      readonly mint: string;
      readonly spotValueUsd: number;
      readonly amountRaw: bigint;
      readonly restricted: boolean;
    }

    const quoteCandidates: QuoteCandidate[] = [];
    if (solBal.lamports > 0n && solPriceUsd !== null && solPriceUsd > 0) {
      const solSpotUsd = solBal.sol * solPriceUsd;
      if (solSpotUsd >= DUST_THRESHOLD_USD) {
        quoteCandidates.push({
          mint: SOL_NATIVE_MINT,
          spotValueUsd: solSpotUsd,
          amountRaw: solBal.lamports,
          restricted: false,
        });
      }
    }

    for (const item of pricedNonNative) {
      const mint = item.balance.mint;
      if (isStablecoinMint(mint)) continue;
      if (item.valueUsd === null || item.valueUsd < DUST_THRESHOLD_USD) continue;
      const audit = auditsMap.get(mint);
      const decimals = audit?.decimals ?? item.balance.decimals ?? 6;
      const multiplier = audit?.scaledUiMultiplier ?? 1;
      const unscaledUi = multiplier !== 1 ? item.balance.balanceUi / multiplier : item.balance.balanceUi;
      const amountRaw = BigInt(Math.max(1, Math.round(unscaledUi * 10 ** decimals)));
      const restricted =
        audit?.defaultAccountStateFrozen === true || audit?.nonTransferable === true;
      quoteCandidates.push({
        mint,
        spotValueUsd: item.valueUsd,
        amountRaw,
        restricted,
      });
    }

    quoteCandidates.sort((a, b) => {
      const diff = b.spotValueUsd - a.spotValueUsd;
      return diff !== 0 ? diff : a.mint.localeCompare(b.mint);
    });
    const top5Candidates = quoteCandidates.slice(0, TOP_QUOTED_NON_STABLES);

    // Fetch pool reserve depth for non-SOL top 5 so CoinGecko pool fallback works when Jupiter degrades
    const poolLookupMints = top5Candidates
      .map((c) => c.mint)
      .filter((mint) => mint !== SOL_NATIVE_MINT);
    const poolReservesByMint = new Map<string, number>();
    for (const m of registry.mints) {
      if (m.spotPrice.topPoolReserveUsd !== null && m.spotPrice.topPoolReserveUsd > 0) {
        poolReservesByMint.set(m.mint, m.spotPrice.topPoolReserveUsd);
      }
    }
    if (poolLookupMints.length > 0) {
      const tokensMulti = yield* coingecko
        .getTokensMulti(poolLookupMints)
        .pipe(Effect.catch(() => Effect.succeed<CoinGeckoTokensMultiResponse>({ data: [], included: [] })));
      for (const [mint, reserve] of extractPoolLiquidityByMint(tokensMulti)) {
        poolReservesByMint.set(mint, reserve);
      }
    }

    // Run paced Jupiter exact-in sells to USDC on top 5 non-stable holdings >= $10
    const exitQuotes: Record<string, ExitQuoteInput> = {};
    for (const candidate of top5Candidates) {
      if (candidate.restricted) {
        continue;
      }
      const quoteOutcome = yield* Effect.result(
        jupiter.quote({
          inputMint: candidate.mint,
          outputMint: BASE_ASSETS.USDC.mint,
          amountRaw: candidate.amountRaw,
        }),
      );

      if (quoteOutcome._tag === "Success") {
        const q = quoteOutcome.success;
        const priceImpactBps = Math.max(
          0,
          Math.round(Math.abs(Number(q.priceImpactPct ?? 0)) * 10_000),
        );
        const routeLabels = (q.routePlan ?? [])
          .map((rp) => rp.swapInfo?.label)
          .filter((l): l is string => Boolean(l));
        exitQuotes[candidate.mint] = {
          status: "ok",
          outAmountRaw: q.outAmount,
          priceImpactBps,
          routeLabels,
        };
      } else if (quoteOutcome.failure._tag === "JupiterNoRoutesError") {
        exitQuotes[candidate.mint] = {
          status: "no_route",
          errorCode: "NO_ROUTES",
        };
      } else {
        // Jupiter 429 or transport error -> graceful CoinGecko pool-reserve fallback (NEVER 500)
        exitQuotes[candidate.mint] = {
          status: "error",
          isEstimatedFallback: true,
          errorCode: quoteOutcome.failure._tag,
        };
      }
    }

    const token2022Audits: Record<string, Token2022AuditInfo> = {};
    for (const [mint, audit] of auditsMap) {
      token2022Audits[mint] = toAuditInfo(audit);
    }

    const rawTokenBalances: RawTokenBalanceInput[] = pricedNonNative.map((item) => {
      const b = item.balance;
      const audit = auditsMap.get(b.mint);
      const curatedCfg = CURATED_BY_MINT.get(b.mint);
      return {
        mint: b.mint,
        symbol: b.symbol,
        name: b.name,
        decimals: audit?.decimals ?? b.decimals ?? 6,
        balance: b.balanceUi,
        priceUsd: item.priceUsd,
        coinId: curatedCfg?.coinId ?? item.curatedReg?.coinId ?? null,
        poolLiquidityUsd: poolReservesByMint.get(b.mint) ?? null,
      };
    });

    const asOf = new Date().toISOString();
    const diagnosis = buildPortfolioDiagnosis({
      walletAddress,
      solBalance: {
        lamports: solBal.lamports,
        priceUsd: solPriceUsd,
      },
      tokenBalances: rawTokenBalances,
      token2022Audits,
      exitQuotes,
      asOf,
    });

    return {
      diagnosis,
      solBal,
      auditsMap,
      registry,
      asOf,
    };
  });
}

function toWirePlanLeg(leg: StoredPlanLeg) {
  return {
    legIndex: leg.legIndex,
    inputMint: leg.inputMint,
    inputSymbol: leg.inputSymbol,
    outputMint: leg.outputMint,
    outputSymbol: leg.outputSymbol,
    amountUsd: leg.amountUsd,
    inputAmountUsd: leg.inputAmountUsd,
    inputAmountRaw: leg.inputAmountRaw,
    inputAmountUi: leg.inputAmountUi,
    outputAmountUi: leg.outputAmountUi,
    effectiveImpactBps: leg.effectiveImpactBps,
    priceImpactBps: leg.priceImpactBps,
    outputTier: leg.outputTier,
    tier: leg.tier,
    scaledUiMultiplier: leg.scaledUiMultiplier,
    outputScaledUiMultiplier: leg.outputScaledUiMultiplier,
    tokenProgramLabel: leg.tokenProgramLabel,
    outputTokenProgramLabel: leg.outputTokenProgramLabel,
    note: leg.note,
  };
}

function toWireMachineState(state: RebalanceSession) {
  return {
    phase: state.phase,
    targetWeightSumBps: state.targetWeightSumBps,
    totalLegs: state.totalLegs,
    worstTargetTier: state.worstTargetTier,
    maxLegImpactBps: state.maxLegImpactBps,
    maxTier2AllocCents: state.maxTier2AllocCents,
    cliffAllocCents: state.cliffAllocCents,
    planHash: state.planHash,
    simulatedPlanHash: state.simulatedPlanHash,
    quoteExpiresAt: state.quoteExpiresAt,
    inFlightLeg: state.inFlightLeg,
    completedLegs: state.completedLegs,
    clock: state.clock,
  };
}

// ---------------------------------------------------------------------------
// HttpApi Handlers
// ---------------------------------------------------------------------------

export const SystemGroupLive = HttpApiBuilder.group(TrueLiqApi, "system", (handlers) =>
  handlers.handle("health", ({ request }) =>
    Effect.gen(function* () {
      yield* enforceRateLimit("general", request.headers);
      const truthRegistry = yield* TruthRegistryService;
      const meta = yield* truthRegistry.getSeedMeta();
      return {
        ok: true,
        service: "trueliq-api",
        attribution: COINGECKO_ATTRIBUTION,
        seedGeneratedAt: meta.generatedAt,
        epoch: Number(meta.epoch),
        slot: Number(meta.slot),
      };
    }),
  ),
);

export const V1GroupLive = HttpApiBuilder.group(TrueLiqApi, "v1", (handlers) =>
  handlers
    // 2. GET /v1/presets
    .handle("presets", ({ request }) =>
      Effect.gen(function* () {
        yield* enforceRateLimit("general", request.headers);
        const truthRegistry = yield* TruthRegistryService;
        const whalePresets = yield* truthRegistry.getWhalePresets();
        return {
          attribution: COINGECKO_ATTRIBUTION,
          whalePresets: whalePresets.map((w) => ({
            id: w.id,
            label: w.label,
            address: w.address,
            solBalance: w.solBalance,
            analyzedNavUsd: w.analyzedNavUsd,
            pricedNonStableCount: w.pricedNonStableCount,
          })),
          allocationPresets: ALLOCATION_PRESETS.map((p) => ({
            id: p.id,
            name: p.name,
            description: p.description,
            weights: p.weights.map((w) => ({
              symbol: w.symbol,
              mint: w.mint,
              weightBps: w.weightBps,
            })),
          })),
        };
      }),
    )

    // 3. GET /v1/truth-registry
    .handle("truthRegistry", ({ request }) =>
      Effect.gen(function* () {
        yield* enforceRateLimit("general", request.headers);
        const truthRegistry = yield* TruthRegistryService;
        const reg = yield* truthRegistry.getRegistry();
        return {
          attribution: reg.attribution,
          disclaimer: reg.disclaimer,
          generatedAt: reg.generatedAt,
          epoch: Number(reg.epoch),
          slot: Number(reg.slot),
          stale: reg.stale,
          mints: reg.mints.map((m) => ({
            symbol: m.symbol,
            name: m.name,
            mint: m.mint,
            issuer: m.issuer,
            computedTier: m.computedTier,
            classificationReason: m.classificationReason,
            spotPriceUsd: m.spotPrice.spotPriceUsd,
            commodityCapUsd: m.commodityCapUsd,
            spoofRisk: m.spoofRisk,
            tokenProgramLabel: m.audit.tokenProgramLabel,
            decimals: m.audit.decimals,
            extensions: toExtensionsWire(m.audit),
            buyLadder: m.buyLadder.map((r) => ({
              usd: r.targetUsd,
              status: r.status,
              effectiveImpactBps: r.effectiveImpactBps ?? null,
            })),
            exit25k: {
              status: m.exit25k.status,
              effectiveImpactBps: m.exit25k.effectiveImpactBps ?? null,
            },
          })),
        };
      }),
    )

    // 4. GET /v1/truth-registry/inspect/:mint
    .handle("inspectMint", ({ params, request }) =>
      Effect.gen(function* () {
        yield* enforceRateLimit("expensive", request.headers);
        const mint = params.mint.trim();
        if (!isAddress(mint)) {
          return yield* Effect.fail(
            new BadRequestApiError({
              error: "invalid_mint_address",
              message: `Invalid Solana mint address: ${mint}`,
            }),
          );
        }

        const truthRegistry = yield* TruthRegistryService;
        const [inspected, reg] = yield* Effect.all([
          truthRegistry.inspectMint(mint).pipe(
            Effect.mapError((err) => {
              if (err._tag === "SolanaInvalidAddressError") {
                return new BadRequestApiError({
                  error: "invalid_mint_address",
                  message: err.message,
                });
              }
              return new BadGatewayApiError({
                error: "upstream_inspect_error",
                message: err.message,
              });
            }),
          ),
          truthRegistry.getRegistry(),
        ]);

        const curated = reg.mints.find((m) => m.mint === mint);

        return {
          attribution: COINGECKO_ATTRIBUTION,
          disclaimer: TRUELIQ_DISCLAIMER,
          mint: inspected.mint,
          symbol: inspected.symbol,
          name: inspected.name,
          issuer: curated?.issuer ?? null,
          computedTier: inspected.computedTier,
          classificationReason: inspected.classificationReason,
          spotPriceUsd: inspected.spotPriceUsd,
          spoofRisk: inspected.spoofRisk,
          tokenProgramLabel: inspected.audit.tokenProgramLabel,
          decimals: inspected.audit.decimals,
          extensions: toExtensionsWire(inspected.audit),
          probe10k: {
            usd: inspected.probe10k.targetUsd,
            status: inspected.probe10k.status,
            effectiveImpactBps: inspected.probe10k.effectiveImpactBps ?? null,
            priceImpactBps: inspected.probe10k.jupiterPriceImpactBps ?? null,
            quoteSource:
              inspected.probe10k.status === "OK"
                ? "jupiter_live"
                : inspected.probe10k.status.toLowerCase(),
          },
          ...(curated !== undefined
            ? {
                buyLadder: curated.buyLadder.map((r) => ({
                  usd: r.targetUsd,
                  status: r.status,
                  effectiveImpactBps: r.effectiveImpactBps ?? null,
                })),
                exit25k: {
                  status: curated.exit25k.status,
                  effectiveImpactBps: curated.exit25k.effectiveImpactBps ?? null,
                },
              }
            : {}),
          checkedAt: new Date().toISOString(),
        };
      }),
    )

    // 5. POST /v1/diagnose
    .handle("diagnose", ({ payload, request }) =>
      Effect.gen(function* () {
        yield* enforceRateLimit("expensive", request.headers);
        const walletAddress = payload.walletAddress.trim();
        const { diagnosis, solBal, asOf } = yield* runWalletDiagnosis(walletAddress);

        const spotNavUsd =
          diagnosis.analyzedNavUsd + diagnosis.unquotedTailSpotUsd + diagnosis.dustSpotUsd;

        return {
          attribution: COINGECKO_ATTRIBUTION,
          disclaimer: TRUELIQ_DISCLAIMER,
          walletAddress: diagnosis.walletAddress,
          asOf,
          degradedQuotes: diagnosis.degradedQuotes,
          solBalance: solBal.sol,
          solReserveRequired: SOL_GAS_RESERVE,
          hasSufficientSolReserve: solBal.sol >= SOL_GAS_RESERVE,
          spotNavUsd: round2(spotNavUsd),
          analyzedNavUsd: round2(diagnosis.analyzedNavUsd),
          executableNavUsd: round2(diagnosis.executableNavUsd),
          phantomHaircutUsd: round2(diagnosis.phantomHaircutUsd),
          phantomHaircutBps: diagnosis.phantomHaircutBps,
          holdings: diagnosis.holdings.map((h) => ({
            mint: h.mint,
            symbol: h.symbol,
            name: h.name,
            logoUrl: h.logoUrl,
            decimals: h.decimals,
            balanceRaw: h.balanceRaw.toString(),
            balanceUi: h.balanceUi,
            scaledUiMultiplier: h.scaledUiMultiplier,
            spotPriceUsd: h.priceUsd,
            spotValueUsd: round2(h.spotValueUsd ?? 0),
            executableValueUsd:
              h.executableValueUsd !== null ? round2(h.executableValueUsd) : null,
            haircutUsd: h.haircutUsd !== null ? round2(h.haircutUsd) : null,
            haircutBps: h.haircutBps,
            priceImpactBps: h.priceImpactBps,
            bucket: h.bucket,
            statusTag: h.statusTag,
            quoteSource: h.quoteSource,
            coinId: h.coinId,
            isSol: h.mint === BASE_ASSETS.SOL.mint,
            isStable: h.isStablecoin,
          })),
        };
      }),
    )

    // 6. POST /v1/stress-test
    .handle("stressTest", ({ payload, request }) =>
      Effect.gen(function* () {
        yield* enforceRateLimit("general", request.headers);
        const truthRegistry = yield* TruthRegistryService;
        const coingecko = yield* CoinGeckoClient;

        const requestedWeights = yield* resolveRequestedWeights(
          payload.presetId,
          payload.targetWeights,
        );

        const [registry, seedSeries] = yield* Effect.all([
          truthRegistry.getRegistry(),
          truthRegistry.getSeedDailyPriceSeries(),
        ]);

        const { tierByMint, symbolByMint } = buildRegistryLookups(registry);
        const clamped = clampAndRedistributeWeights({
          requestedWeights,
          analyzedNavUsd: payload.analyzedNavUsd,
          tierLookup: tierByMint,
          symbolLookup: symbolByMint,
        });

        // Build dailyPriceSeries starting from seed 365d series, then opportunistically
        // fetch any missing top-holding coin charts without ever failing the 365d alignment.
        const dailySeries: Record<string, ReadonlyArray<DailyPricePoint>> = { ...seedSeries };

        const missingChartHoldings = payload.holdings
          .filter(
            (h) =>
              h.bucket === "Analyzed" &&
              typeof h.coinId === "string" &&
              h.coinId.length > 0 &&
              !isStablecoinMint(h.mint) &&
              dailySeries[h.mint] === undefined &&
              (h.symbol === undefined || dailySeries[h.symbol] === undefined),
          )
          .sort((a, b) => (b.spotValueUsd ?? 0) - (a.spotValueUsd ?? 0))
          .slice(0, 5);

        if (missingChartHoldings.length > 0) {
          const fetchedCharts = yield* Effect.all(
            missingChartHoldings.map((h) =>
              coingecko.getCoinChart365d(h.coinId!).pipe(
                Effect.map((chart) => ({ mint: h.mint, series: chart.dailySeries })),
                Effect.catch(() => Effect.succeed(null)),
              ),
            ),
            { concurrency: 3 },
          );
          for (const item of fetchedCharts) {
            if (item !== null && item.series.length > 0) {
              dailySeries[item.mint] = item.series;
            }
          }
        }

        const valuedHoldings: ValuedHolding[] = payload.holdings.map((h) => ({
          mint: h.mint,
          symbol: h.symbol ?? symbolByMint[h.mint] ?? h.mint.slice(0, 6),
          name: h.name ?? h.symbol ?? h.mint.slice(0, 6),
          logoUrl: h.logoUrl ?? null,
          coinId: h.coinId ?? null,
          decimals: h.decimals ?? 6,
          balanceRaw:
            h.balanceRaw !== undefined && /^\d+$/.test(h.balanceRaw) ? BigInt(h.balanceRaw) : 0n,
          balanceUi: h.balanceUi ?? 0,
          scaledUiMultiplier: h.scaledUiMultiplier ?? null,
          priceUsd: h.spotPriceUsd ?? null,
          spotValueUsd: h.spotValueUsd,
          executableValueUsd: h.executableValueUsd ?? h.spotValueUsd,
          haircutUsd: h.haircutUsd ?? 0,
          haircutBps: h.haircutBps ?? 0,
          priceImpactBps: h.priceImpactBps ?? 0,
          bucket: (h.bucket as HoldingBucket) ?? "Analyzed",
          statusTag: (h.statusTag as HoldingStatusTag) ?? "Quoted",
          quoteSource: (h.quoteSource as QuoteSource) ?? "jupiter_live",
          isStablecoin: h.isStable ?? isStablecoinMint(h.mint),
          token2022Audit: null,
          routeLabels: [],
        }));

        const stress = runStressTest({
          holdings: valuedHoldings,
          analyzedNavUsd: payload.analyzedNavUsd,
          clampedTargets: clamped.targets,
          dailyPriceSeries: dailySeries,
        });

        return {
          attribution: COINGECKO_ATTRIBUTION,
          disclaimer: TRUELIQ_DISCLAIMER,
          alignedDays: stress.calendarDays,
          dateRange: {
            start: stress.startDate ?? "",
            end: stress.endDate ?? "",
          },
          historicalCoveragePct: stress.historicalCoveragePct,
          clamped: clamped.targets.some((t) => t.wasClamped) || clamped.clampNotes.length > 0,
          clampNotes: [...clamped.clampNotes],
          targetAllocation: clamped.targets.map((t) => ({
            symbol: t.symbol,
            mint: t.mint,
            tier: t.tier,
            requestedBps: t.requestedBps,
            clampedBps: t.clampedBps,
            allocUsd: t.targetUsd,
            allocCents: t.allocCents,
          })),
          before: {
            annualizedVolPct: stress.before.annualizedVolPct,
            maxDrawdownPct: stress.before.maxDrawdownPct,
            worst10SolCrashAvgPct: stress.before.worst10SolCrashAvgPct,
            totalReturnPct: stress.before.totalReturnPct,
          },
          after: {
            annualizedVolPct: stress.after.annualizedVolPct,
            maxDrawdownPct: stress.after.maxDrawdownPct,
            worst10SolCrashAvgPct: stress.after.worst10SolCrashAvgPct,
            totalReturnPct: stress.after.totalReturnPct,
          },
          worst10SolCrashDays: stress.worst10SolCrashDays.map((d) => ({ ...d })),
          equityCurve: stress.equityCurve.map((p) => ({ ...p })),
        };
      }),
    )

    // 7. POST /v1/rebalance/plan
    .handle("rebalancePlan", ({ payload, request }) =>
      Effect.gen(function* () {
        yield* enforceRateLimit("expensive", request.headers);
        const walletAddress = payload.walletAddress.trim();
        const mode: RebalanceMode = payload.mode;

        const requestedWeights = yield* resolveRequestedWeights(
          payload.presetId,
          payload.targetWeights,
        );

        const { diagnosis, auditsMap, registry } = yield* runWalletDiagnosis(walletAddress);
        const { tierByMint, symbolByMint, spotPricesByMint, decimalsByMint, auditByMint } =
          buildRegistryLookups(registry);

        // Merge SOL spot price from diagnosis into spotPricesByMint
        const solHolding = diagnosis.holdings.find((h) => h.mint === BASE_ASSETS.SOL.mint);
        if (solHolding?.priceUsd !== null && solHolding?.priceUsd !== undefined) {
          spotPricesByMint[BASE_ASSETS.SOL.mint] = solHolding.priceUsd;
        }
        for (const h of diagnosis.holdings) {
          if (h.priceUsd !== null && h.priceUsd > 0 && spotPricesByMint[h.mint] === undefined) {
            spotPricesByMint[h.mint] = h.priceUsd;
          }
          if (decimalsByMint[h.mint] === undefined) {
            decimalsByMint[h.mint] = h.decimals;
          }
        }

        const clamped = clampAndRedistributeWeights({
          requestedWeights,
          analyzedNavUsd: diagnosis.analyzedNavUsd,
          tierLookup: tierByMint,
          symbolLookup: symbolByMint,
        });

        const bipartite = matchDirectBipartiteLegs({
          holdings: diagnosis.holdings,
          clampedTargets: clamped.targets,
          analyzedNavUsd: diagnosis.analyzedNavUsd,
          mode,
          spotPricesByMint,
          decimalsByMint,
          tierByMint,
          symbolByMint,
        });

        const jupiter = yield* JupiterClient;
        const truthRegistry = yield* TruthRegistryService;
        const sessionRegistry = yield* SessionRegistry;

        const storedLegs: StoredPlanLeg[] = [];
        for (const leg of bipartite.legs) {
          const quoteRes = yield* jupiter
            .quote({
              inputMint: leg.inputMint,
              outputMint: leg.outputMint,
              amountRaw: leg.inputAmountRaw,
            })
            .pipe(
              Effect.mapError((err) =>
                err._tag === "JupiterNoRoutesError"
                  ? new BadRequestApiError({
                      error: "no_jupiter_route",
                      message: `No Jupiter route found for leg ${leg.inputSymbol} -> ${leg.outputSymbol}`,
                      reasons: [err.message],
                    })
                  : new BadGatewayApiError({
                      error: "jupiter_quote_error",
                      message: err.message,
                    }),
              ),
            );

          const inputAudit = auditsMap.get(leg.inputMint) ?? auditByMint.get(leg.inputMint);
          const outputAudit = auditsMap.get(leg.outputMint) ?? auditByMint.get(leg.outputMint);

          const transferFeeBps =
            (inputAudit?.transferFeeBps ?? 0) + (outputAudit?.transferFeeBps ?? 0);
          const jupiterPriceImpactBps = Math.max(
            0,
            Math.round(Math.abs(Number(quoteRes.priceImpactPct ?? 0)) * 10_000),
          );

          const outputDecimals = outputAudit?.decimals ?? leg.outputDecimals;
          const outputScaledUiMultiplier = outputAudit?.scaledUiMultiplier ?? null;
          const effectiveMultiplier = outputScaledUiMultiplier ?? 1;
          const outputAmountUi =
            (Number(quoteRes.outAmount) / 10 ** outputDecimals) * effectiveMultiplier;

          const outputSpotPriceUsd = spotPricesByMint[leg.outputMint] ?? null;
          const outUsd =
            outputSpotPriceUsd !== null && outputSpotPriceUsd > 0
              ? outputAmountUi * outputSpotPriceUsd
              : null;

          const executionShortfallVsSpotBps =
            outUsd !== null && leg.legUsd > 0
              ? Math.max(0, Math.round((1 - outUsd / leg.legUsd) * 10_000))
              : 0;

          const effectiveImpactBps = Math.max(
            jupiterPriceImpactBps + transferFeeBps,
            executionShortfallVsSpotBps,
          );

          const outputTokenProgram = outputAudit?.tokenProgram ?? SPL_TOKEN_PROGRAM_ADDRESS;
          const outputTokenProgramLabel = outputAudit?.tokenProgramLabel ?? "SPL";

          const noteParts: string[] = [];
          if (transferFeeBps > 0) {
            noteParts.push(`Token-2022 transfer fee ${transferFeeBps} bps included`);
          }
          if (outputScaledUiMultiplier !== null && outputScaledUiMultiplier !== 1) {
            noteParts.push(`ScaledUiAmount ${outputScaledUiMultiplier}x`);
          }

          storedLegs.push({
            legIndex: leg.legIndex + 1, // 1-based for rebalance-machine & UI
            inputMint: leg.inputMint,
            inputSymbol: leg.inputSymbol,
            outputMint: leg.outputMint,
            outputSymbol: leg.outputSymbol,
            amountUsd: leg.legUsd,
            inputAmountUsd: leg.legUsd,
            inputAmountRaw: leg.inputAmountRaw,
            inputAmountUi: leg.inputAmountUi,
            outputAmountUi: Number.isFinite(outputAmountUi) ? outputAmountUi : null,
            effectiveImpactBps,
            priceImpactBps: jupiterPriceImpactBps,
            transferFeeBps,
            outputTier: leg.outputTier,
            tier: leg.outputTier,
            outputTokenProgram,
            tokenProgramLabel: outputTokenProgramLabel,
            outputTokenProgramLabel,
            scaledUiMultiplier: outputScaledUiMultiplier,
            outputScaledUiMultiplier,
            note: noteParts.length > 0 ? noteParts.join("; ") : null,
            quoteResponse: quoteRes,
          });
        }

        const validPlan = yield* buildValidatedPlan({
          wallet: walletAddress,
          targets: clamped.targets.map((t) => ({
            mint: t.mint,
            targetWeightBps: t.clampedBps,
            tier: t.tier,
            allocCents: t.allocCents,
          })),
          legs: storedLegs.map((l) => ({
            inputMint: l.inputMint,
            outputMint: l.outputMint,
            amountAtomic: l.inputAmountRaw,
            impactBps: l.effectiveImpactBps,
          })),
        }).pipe(
          Effect.mapError(
            (err) =>
              new BadRequestApiError({
                error: "truth_gate_rejected",
                message: `Truth Gate rejected rebalance plan: ${err.reasons.join("; ")}`,
                reasons: [...err.reasons],
              }),
          ),
        );

        // Compute fast seed-based stress test summary for the AuditBundle (zero extra I/O)
        const seedSeries = yield* truthRegistry.getSeedDailyPriceSeries();
        const stressTest = runStressTest({
          holdings: diagnosis.holdings,
          analyzedNavUsd: diagnosis.analyzedNavUsd,
          clampedTargets: clamped.targets,
          dailyPriceSeries: seedSeries,
        });

        const targetAllocation: TargetAllocationWire[] = clamped.targets.map((t) => ({
          symbol: t.symbol,
          mint: t.mint,
          tier: t.tier,
          requestedBps: t.requestedBps,
          clampedBps: t.clampedBps,
          allocUsd: t.targetUsd,
          allocCents: t.allocCents,
        }));

        const projectedPostPlanAllocation: ProjectedAllocationWire[] =
          bipartite.projectedPostPlanAllocation.map((entry) => ({
            symbol: entry.symbol,
            mint: entry.mint,
            targetBps: entry.targetWeightBps,
            projectedBps: entry.projectedWeightBps,
            driftBps: entry.deltaFromTargetBps,
            targetUsd: round2((entry.targetWeightBps / BPS_TOTAL) * diagnosis.analyzedNavUsd),
            projectedUsd: entry.projectedUsd,
          }));

        const { session, machineState } = yield* sessionRegistry
          .createSession({
            walletAddress,
            mode,
            minLegUsd: bipartite.minLegUsd,
            validPlan,
            diagnosis,
            stressTest,
            targetAllocation,
            projectedPostPlanAllocation,
            legs: storedLegs,
          })
          .pipe(
            Effect.mapError(
              (err) =>
                new ConflictApiError({
                  error: "session_transition_rejected",
                  message: `Rebalance state machine rejected submitPlan in phase ${err.state.phase}`,
                }),
            ),
          );

        const auditBundle = buildSessionAuditBundle(session, machineState);

        return {
          attribution: COINGECKO_ATTRIBUTION,
          disclaimer: TRUELIQ_DISCLAIMER,
          sessionId: session.sessionId,
          mode: session.mode,
          minLegUsd: session.minLegUsd,
          solGasReserveSol: SOL_GAS_RESERVE,
          planHash: session.planHash,
          machineState: toWireMachineState(machineState),
          targetAllocation: [...session.targetAllocation],
          projectedPostPlanAllocation: [...session.projectedPostPlanAllocation],
          legs: session.legs.map(toWirePlanLeg),
          auditBundle: auditBundle as unknown as Record<string, unknown>,
        };
      }),
    )

    // 8. POST /v1/rebalance/simulate
    .handle("rebalanceSimulate", ({ payload, request }) =>
      Effect.gen(function* () {
        yield* enforceRateLimit("expensive", request.headers);
        const sessionRegistry = yield* SessionRegistry;
        const jupiter = yield* JupiterClient;
        const solanaRpc = yield* SolanaRpcClient;

        const { session, machineState } = yield* sessionRegistry
          .getExisting(payload.sessionId)
          .pipe(
            Effect.mapError(
              (err) =>
                new NotFoundApiError({
                  error: "session_not_found",
                  message: err.message,
                }),
            ),
          );

        if (machineState.phase !== "TruthChecked" && machineState.phase !== "Simulated") {
          return yield* Effect.fail(
            new ConflictApiError({
              error: "invalid_session_phase",
              message: `Cannot simulate session in phase ${machineState.phase}`,
            }),
          );
        }

        const refreshQuotes = payload.refreshQuotes === true;
        const uncompletedLegs = session.legs.filter(
          (leg) => leg.legIndex > machineState.completedLegs,
        );

        const updatedQuotesByLegIndex = new Map<number, JupiterQuoteResponse>();
        const simulatedLegs: SimulatedLegWire[] = [];

        for (const leg of uncompletedLegs) {
          let quoteResponse = leg.quoteResponse;
          if (refreshQuotes) {
            quoteResponse = yield* jupiter
              .quote({
                inputMint: leg.inputMint,
                outputMint: leg.outputMint,
                amountRaw: leg.inputAmountRaw,
                bypassCache: true,
              })
              .pipe(
                Effect.mapError((err) =>
                  err._tag === "JupiterNoRoutesError"
                    ? new BadRequestApiError({
                        error: "no_jupiter_route",
                        message: `No route found refreshing leg ${leg.legIndex}: ${err.message}`,
                      })
                    : new BadGatewayApiError({
                        error: "jupiter_quote_error",
                        message: err.message,
                      }),
                ),
              );
            updatedQuotesByLegIndex.set(leg.legIndex, quoteResponse);
          }

          const swap = yield* jupiter
            .buildSwap({
              quoteResponse,
              userPublicKey: session.walletAddress,
            })
            .pipe(
              Effect.mapError(
                (err) =>
                  new BadGatewayApiError({
                    error: "jupiter_swap_build_error",
                    message: err.message,
                  }),
              ),
            );

          const sim = yield* solanaRpc
            .simulateSwapTransaction({
              swapTransactionBase64: swap.swapTransaction,
              walletAddress: session.walletAddress,
              outputMint: leg.outputMint,
              outputTokenProgram: leg.outputTokenProgram,
            })
            .pipe(
              Effect.mapError((err) =>
                err._tag === "SolanaInvalidAddressError"
                  ? new BadRequestApiError({
                      error: "invalid_address",
                      message: err.message,
                    })
                  : new BadGatewayApiError({
                      error: "solana_simulation_error",
                      message: err.message,
                    }),
              ),
            );

          simulatedLegs.push({
            legIndex: leg.legIndex,
            inputSymbol: leg.inputSymbol,
            outputSymbol: leg.outputSymbol,
            swapTransactionBase64: swap.swapTransaction,
            lastValidBlockHeight: swap.lastValidBlockHeight,
            destAta: sim.destAta,
            destTokenProgram: sim.destTokenProgram,
            err: sanitizeRpcJsonValue(sim.err),
            unitsConsumed: sim.unitsConsumed,
            postTokenBalancesReturned: sim.postTokenBalancesReturned,
            destAtaDeltaRaw: sim.destAtaDeltaRaw.toString(),
            logsPreview: [...sim.logsPreview],
          });
        }

        const simulationPassed =
          simulatedLegs.length > 0 && simulatedLegs.every((leg) => leg.err === null);
        const simulatedAt = new Date().toISOString();

        const updated = yield* sessionRegistry
          .updateSimulation(payload.sessionId, {
            simulationPassed,
            simulatedAt,
            legs: simulatedLegs,
            updatedQuotesByLegIndex,
          })
          .pipe(
            Effect.mapError((err) =>
              err._tag === "SessionNotFoundError"
                ? new NotFoundApiError({
                    error: "session_not_found",
                    message: err.message,
                  })
                : new ConflictApiError({
                    error: "simulation_transition_rejected",
                    message: `Rebalance state machine rejected recordSimulation in phase ${err.state.phase}`,
                  }),
            ),
          );

        const quoteExpiresAtIso =
          updated.session.simulationResult?.quoteExpiresAtIso ?? simulatedAt;
        const auditBundle = buildSessionAuditBundle(updated.session, updated.machineState);

        return {
          attribution: COINGECKO_ATTRIBUTION,
          sessionId: updated.session.sessionId,
          machineState: toWireMachineState(updated.machineState),
          simulationPassed,
          quoteExpiresAt: quoteExpiresAtIso,
          simulatedAt,
          legs: simulatedLegs.map((l) => ({ ...l, logsPreview: [...l.logsPreview] })),
          auditBundle: auditBundle as unknown as Record<string, unknown>,
        };
      }),
    )

    // 9. POST /v1/rebalance/session/:id/event
    .handle("rebalanceSessionEvent", ({ params, payload, request }) =>
      Effect.gen(function* () {
        yield* enforceRateLimit("general", request.headers);
        const sessionId = params.id.trim();
        const sessionRegistry = yield* SessionRegistry;
        const solanaRpc = yield* SolanaRpcClient;

        // Strictly fail 404 on unknown/evicted sessionId (never auto-create Draft)
        yield* sessionRegistry.getExisting(sessionId).pipe(
          Effect.mapError(
            (err) =>
              new NotFoundApiError({
                error: "session_not_found",
                message: err.message,
              }),
          ),
        );

        switch (payload.type) {
          case "beginLeg": {
            const outcome = yield* sessionRegistry
              .recordBeginLeg(sessionId, payload.legIndex)
              .pipe(
                Effect.mapError((err) =>
                  err._tag === "SessionNotFoundError"
                    ? new NotFoundApiError({
                        error: "session_not_found",
                        message: err.message,
                      })
                    : new ConflictApiError({
                        error: "transition_rejected",
                        message: `beginLeg(${payload.legIndex}) rejected in phase ${err.state.phase}`,
                      }),
                ),
              );

            const auditBundle = buildSessionAuditBundle(outcome.session, outcome.machineState);
            return {
              attribution: COINGECKO_ATTRIBUTION,
              sessionId: outcome.session.sessionId,
              machineState: toWireMachineState(outcome.machineState),
              receipt: outcome.receipt as unknown as Record<string, unknown>,
              verifiedSignatures: [...outcome.session.verifiedSignatures],
              auditBundle: auditBundle as unknown as Record<string, unknown>,
            };
          }

          case "confirmLeg": {
            const sig = payload.signature.trim();
            if (sig.length === 0 || !isSignature(sig)) {
              return yield* Effect.fail(
                new BadRequestApiError({
                  error: "invalid_signature",
                  message: "Transaction signature must be a valid Base58 Solana signature",
                }),
              );
            }

            const verification = yield* solanaRpc.verifyConfirmedSignature(sig).pipe(
              Effect.mapError((err) =>
                err._tag === "SolanaSignatureVerificationError"
                  ? new BadRequestApiError({
                      error: "signature_not_confirmed",
                      message: err.message,
                    })
                  : new BadGatewayApiError({
                      error: "solana_rpc_error",
                      message: err.message,
                    }),
              ),
            );

            if (!verification.confirmed || verification.err !== null) {
              return yield* Effect.fail(
                new BadRequestApiError({
                  error: "signature_not_confirmed",
                  message: `Signature ${sig} is not confirmed without error on Solana mainnet`,
                }),
              );
            }

            const outcome = yield* sessionRegistry
              .recordConfirmLeg(sessionId, sig, verification.slot)
              .pipe(
                Effect.mapError((err) =>
                  err._tag === "SessionNotFoundError"
                    ? new NotFoundApiError({
                        error: "session_not_found",
                        message: err.message,
                      })
                    : new ConflictApiError({
                        error: "transition_rejected",
                        message: `confirmLeg rejected in phase ${err.state.phase}`,
                      }),
                ),
              );

            const auditBundle = buildSessionAuditBundle(outcome.session, outcome.machineState);
            return {
              attribution: COINGECKO_ATTRIBUTION,
              sessionId: outcome.session.sessionId,
              machineState: toWireMachineState(outcome.machineState),
              verifiedSignatures: [...outcome.session.verifiedSignatures],
              auditBundle: auditBundle as unknown as Record<string, unknown>,
            };
          }

          case "failOrCancelLeg": {
            const outcome = yield* sessionRegistry
              .recordFailOrCancel(sessionId, payload.reason)
              .pipe(
                Effect.mapError((err) =>
                  err._tag === "SessionNotFoundError"
                    ? new NotFoundApiError({
                        error: "session_not_found",
                        message: err.message,
                      })
                    : new ConflictApiError({
                        error: "transition_rejected",
                        message: `failOrCancelLeg rejected in phase ${err.state.phase}`,
                      }),
                ),
              );

            const auditBundle = buildSessionAuditBundle(outcome.session, outcome.machineState);
            return {
              attribution: COINGECKO_ATTRIBUTION,
              sessionId: outcome.session.sessionId,
              machineState: toWireMachineState(outcome.machineState),
              verifiedSignatures: [...outcome.session.verifiedSignatures],
              auditBundle: auditBundle as unknown as Record<string, unknown>,
            };
          }

          case "expireQuote": {
            const outcome = yield* sessionRegistry.recordExpireQuote(sessionId).pipe(
              Effect.mapError((err) =>
                err._tag === "SessionNotFoundError"
                  ? new NotFoundApiError({
                      error: "session_not_found",
                      message: err.message,
                    })
                  : new ConflictApiError({
                      error: "transition_rejected",
                      message: `expireQuote rejected in phase ${err.state.phase}`,
                    }),
              ),
            );

            const auditBundle = buildSessionAuditBundle(outcome.session, outcome.machineState);
            return {
              attribution: COINGECKO_ATTRIBUTION,
              sessionId: outcome.session.sessionId,
              machineState: toWireMachineState(outcome.machineState),
              verifiedSignatures: [...outcome.session.verifiedSignatures],
              auditBundle: auditBundle as unknown as Record<string, unknown>,
            };
          }
        }
      }),
    ),
);

export const TrueLiqHandlersLive = Layer.mergeAll(SystemGroupLive, V1GroupLive);

export const TrueLiqApiLive = HttpApiBuilder.layer(TrueLiqApi).pipe(
  Layer.provide(TrueLiqHandlersLive),
);

// ---------------------------------------------------------------------------
// Security Headers Middleware & App Layer Composition
// ---------------------------------------------------------------------------

export const SecurityHeadersMiddleware = HttpRouter.middleware(
  (httpEffect) =>
    Effect.map(
      httpEffect,
      HttpServerResponse.setHeaders({
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Referrer-Policy": "strict-origin-when-cross-origin",
        "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
        "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
        "Cache-Control": "no-store",
      }),
    ),
  { global: true },
);

export interface AppLayerOverrides {
  readonly appConfig?: Layer.Layer<AppConfig, Config.ConfigError>;
  readonly coingecko?: Layer.Layer<CoinGeckoClient>;
  readonly jupiter?: Layer.Layer<JupiterClient>;
  readonly solanaRpc?: Layer.Layer<SolanaRpcClient>;
  readonly truthRegistry?: Layer.Layer<TruthRegistryService, TruthRegistrySeedError>;
  readonly rateLimiter?: Layer.Layer<RateLimiter>;
  readonly sessionStore?: Layer.Layer<RebalanceSessionStore>;
  readonly sessionRegistry?: Layer.Layer<SessionRegistry>;
  readonly onBackgroundTask?: (promise: Promise<void>) => void;
}

export const makeAppLayer = (
  corsOrigin: string | ReadonlyArray<string>,
  overrides?: AppLayerOverrides,
) => {
  const allowedOrigins =
    typeof corsOrigin === "string" ? [...parseCorsOrigins(corsOrigin)] : [...corsOrigin];
  const configLayer = overrides?.appConfig ?? AppConfig.layer;

  const coingeckoLayer =
    overrides?.coingecko ?? CoinGeckoClient.layer.pipe(Layer.provide(configLayer));
  const jupiterLayer =
    overrides?.jupiter ?? JupiterClient.layer.pipe(Layer.provide(configLayer));
  const solanaRpcLayer =
    overrides?.solanaRpc ?? SolanaRpcClient.layer.pipe(Layer.provide(configLayer));

  const upstreamLayer = Layer.mergeAll(coingeckoLayer, jupiterLayer, solanaRpcLayer);

  const truthRegistryLayer =
    overrides?.truthRegistry ??
    TruthRegistryService.makeLayer({
      onBackgroundTask: overrides?.onBackgroundTask,
    }).pipe(Layer.provide(upstreamLayer));

  const sessionStoreLayer = overrides?.sessionStore ?? RebalanceSessionStore.layer;
  const sessionRegistryLayer =
    overrides?.sessionRegistry ??
    SessionRegistry.layer.pipe(Layer.provide(sessionStoreLayer));

  const rateLimiterLayer = overrides?.rateLimiter ?? RateLimiter.layer;

  const servicesLayer = Layer.mergeAll(
    upstreamLayer,
    truthRegistryLayer,
    sessionRegistryLayer,
    rateLimiterLayer,
  );

  const apiWithServices = TrueLiqApiLive.pipe(
    HttpRouter.provideRequest(servicesLayer),
    Layer.provide(servicesLayer),
  );

  return Layer.mergeAll(
    apiWithServices,
    SecurityHeadersMiddleware,
    HttpRouter.cors({
      allowedOrigins,
      allowedMethods: ["GET", "POST", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization"],
    }),
  );
};
