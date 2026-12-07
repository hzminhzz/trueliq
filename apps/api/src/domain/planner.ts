import {
  BASE_ASSETS,
  BPS_TOTAL,
  COINGECKO_ATTRIBUTION,
  DEFAULT_SYMBOL_BY_MINT,
  DEFAULT_TIER_BY_MINT,
  isStablecoinMint,
  MAX_LEGS,
  MIN_LEG_USD_CONNECTED,
  MIN_LEG_USD_WATCH,
  SOL_GAS_RESERVE,
  SOL_GAS_RESERVE_LAMPORTS,
  TIER1_MAX_LEG_USD,
  TIER2_MAX_USD,
  TRUELIQ_DISCLAIMER,
  type RebalanceMode,
  type TruthTier,
} from "./presets.ts";
import type { ClampedTarget, StressTestResult } from "./quant.ts";
import type { PortfolioDiagnosis, ValuedHolding } from "./valuation.ts";

export interface MatchDirectBipartiteLegsInput {
  readonly holdings: ReadonlyArray<ValuedHolding>;
  readonly clampedTargets: ReadonlyArray<ClampedTarget>;
  readonly analyzedNavUsd: number;
  readonly mode: RebalanceMode;
  readonly spotPricesByMint?: Readonly<Record<string, number>>;
  readonly decimalsByMint?: Readonly<Record<string, number>>;
  readonly tierByMint?: Readonly<Record<string, TruthTier>>;
  readonly symbolByMint?: Readonly<Record<string, string>>;
}

export interface PlannedLeg {
  readonly legIndex: number;
  readonly inputMint: string;
  readonly inputSymbol: string;
  readonly inputDecimals: number;
  readonly outputMint: string;
  readonly outputSymbol: string;
  readonly outputDecimals: number;
  readonly outputTier: TruthTier;
  readonly legUsd: number;
  readonly inputAmountRaw: string;
  readonly inputAmountUi: number;
  readonly estimatedOutputUi: number | null;
}

export interface ProjectedAllocationEntry {
  readonly mint: string;
  readonly symbol: string;
  readonly tier: TruthTier;
  readonly targetWeightBps: number;
  readonly projectedWeightBps: number;
  readonly deltaFromTargetBps: number;
  readonly currentExecutableUsd: number;
  readonly projectedUsd: number;
}

export interface BipartitePlanResult {
  readonly mode: RebalanceMode;
  readonly minLegUsd: number;
  readonly legs: ReadonlyArray<PlannedLeg>;
  readonly totalPlannedUsd: number;
  readonly preservedSolReserveUi: number;
  readonly projectedTier2Usd: number;
  readonly targetAllocation: ReadonlyArray<ClampedTarget>;
  readonly projectedPostPlanAllocation: ReadonlyArray<ProjectedAllocationEntry>;
  readonly notes: ReadonlyArray<string>;
}

const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const RATIO_SCALE = 1_000_000_000;
const RATIO_SCALE_BIGINT = 1_000_000_000n;

function resolveSymbol(
  mint: string,
  explicit: string | undefined,
  symbolByMint?: Readonly<Record<string, string>>,
): string {
  if (explicit && explicit.trim().length > 0) {
    return explicit.trim();
  }
  if (symbolByMint && symbolByMint[mint]) {
    return symbolByMint[mint]!;
  }
  return DEFAULT_SYMBOL_BY_MINT[mint] ?? mint.slice(0, 6);
}

function resolveTier(
  mint: string,
  explicit: TruthTier | undefined,
  tierByMint?: Readonly<Record<string, TruthTier>>,
): TruthTier {
  if (tierByMint && Object.prototype.hasOwnProperty.call(tierByMint, mint)) {
    return tierByMint[mint]!;
  }
  if (explicit !== undefined) {
    return explicit;
  }
  return DEFAULT_TIER_BY_MINT[mint] ?? "Unroutable";
}

function resolveDecimals(
  mint: string,
  holdingDecimals: number | undefined,
  decimalsByMint?: Readonly<Record<string, number>>,
): number {
  if (decimalsByMint && Number.isInteger(decimalsByMint[mint])) {
    return decimalsByMint[mint]!;
  }
  if (holdingDecimals !== undefined && Number.isInteger(holdingDecimals)) {
    return holdingDecimals;
  }
  if (mint === BASE_ASSETS.SOL.mint) {
    return BASE_ASSETS.SOL.decimals;
  }
  if (mint === BASE_ASSETS.USDC.mint) {
    return BASE_ASSETS.USDC.decimals;
  }
  return 6;
}

function computeRawAmountFromExecutableRatio(
  balanceRaw: bigint,
  legUsd: number,
  executableUsd: number,
  remainingSwappableBalanceRaw: bigint,
): bigint {
  if (balanceRaw <= 0n || remainingSwappableBalanceRaw <= 0n || executableUsd <= 0 || legUsd <= 0) {
    return 0n;
  }
  const ratio = Math.min(1, Math.max(0, legUsd / executableUsd));
  let raw: bigint;
  if (balanceRaw <= MAX_SAFE_BIGINT) {
    raw = BigInt(Math.floor(Number(balanceRaw) * ratio));
  } else {
    const scaled = BigInt(Math.floor(ratio * RATIO_SCALE));
    raw = (balanceRaw * scaled) / RATIO_SCALE_BIGINT;
  }
  if (raw > remainingSwappableBalanceRaw) {
    raw = remainingSwappableBalanceRaw;
  }
  return raw;
}

function distributeProjectedBps(
  items: ReadonlyArray<{ readonly mint: string; readonly usd: number }>,
): Map<string, number> {
  const result = new Map<string, number>();
  const totalUsd = items.reduce((sum, item) => sum + Math.max(0, item.usd), 0);
  if (totalUsd <= 0) {
    for (const item of items) {
      result.set(item.mint, 0);
    }
    return result;
  }

  const quotas = items.map((item) => {
    const cleanUsd = Math.max(0, item.usd);
    const exact = (cleanUsd / totalUsd) * BPS_TOTAL;
    const floored = Math.floor(exact);
    return {
      mint: item.mint,
      usd: cleanUsd,
      floored,
      remainder: exact - floored,
    };
  });

  let assigned = 0;
  for (const q of quotas) {
    result.set(q.mint, q.floored);
    assigned += q.floored;
  }

  const ticks = BPS_TOTAL - assigned;
  if (ticks > 0) {
    const ranked = [...quotas].sort((a, b) => {
      if (b.remainder !== a.remainder) {
        return b.remainder - a.remainder;
      }
      if (b.usd !== a.usd) {
        return b.usd - a.usd;
      }
      return a.mint.localeCompare(b.mint);
    });
    for (let i = 0; i < ticks && i < ranked.length; i++) {
      const winner = ranked[i]!;
      result.set(winner.mint, (result.get(winner.mint) ?? 0) + 1);
    }
  }

  return result;
}

interface MutableSource {
  readonly mint: string;
  readonly symbol: string;
  readonly decimals: number;
  readonly tier: TruthTier;
  readonly balanceRaw: bigint;
  readonly balanceUi: number;
  readonly executableUsd: number;
  readonly swappableBalanceRaw: bigint;
  remainingSwappableBalanceRaw: bigint;
  remainingExcessUsd: number;
}

interface MutableDestination {
  readonly mint: string;
  readonly symbol: string;
  readonly decimals: number;
  readonly tier: TruthTier;
  remainingDeficitUsd: number;
}

/**
 * Greedy direct bipartite matcher pairing overweight Analyzed holdings with underweight
 * eligible targets (Tier1Core / Tier2Capped) into 1..4 atomic direct swap legs.
 */
export function matchDirectBipartiteLegs(
  input: MatchDirectBipartiteLegsInput,
): BipartitePlanResult {
  const minLegUsd = input.mode === "connected" ? MIN_LEG_USD_CONNECTED : MIN_LEG_USD_WATCH;
  const safeNavUsd =
    Number.isFinite(input.analyzedNavUsd) && input.analyzedNavUsd > 0 ? input.analyzedNavUsd : 0;

  const holdingByMint = new Map<string, ValuedHolding>();
  for (const h of input.holdings) {
    holdingByMint.set(h.mint, h);
  }

  const targetByMint = new Map<string, ClampedTarget>();
  for (const t of input.clampedTargets) {
    targetByMint.set(t.mint, t);
  }

  const targetUsdForMint = (mint: string): number => {
    const target = targetByMint.get(mint);
    if (target === undefined || target.clampedBps <= 0) {
      return 0;
    }
    if (Number.isFinite(target.targetUsd) && target.targetUsd >= 0 && safeNavUsd > 0) {
      return (target.clampedBps / BPS_TOTAL) * safeNavUsd;
    }
    return target.targetUsd;
  };

  // Track initial Tier-2 total across all holdings (conservative max of spot/executable)
  let projectedTier2Usd = 0;
  for (const h of input.holdings) {
    const tier = resolveTier(h.mint, targetByMint.get(h.mint)?.tier, input.tierByMint);
    if (tier === "Tier2Capped") {
      projectedTier2Usd += Math.max(h.spotValueUsd ?? 0, h.executableValueUsd ?? 0);
    }
  }

  // Build eligible overweight sources O:
  // - Always exclude Stranded holdings or zero executable value.
  // - Exclude illiquid long-tail holdings (> 250 bps / SevereHaircut), while keeping liquid Tier-1
  //   base/curated assets (SOL, stablecoins, Tier1Core RWAs) eligible even when a mega-whale's
  //   full-balance Diagnose dump quote exceeds 250 bps (since legs are capped to <= $100k tranches).
  const MAX_SOURCE_EXIT_IMPACT_BPS = 250;
  const sources: MutableSource[] = [];
  for (const h of input.holdings) {
    if (
      h.bucket !== "Analyzed" ||
      h.statusTag === "Stranded" ||
      h.executableValueUsd === null ||
      h.executableValueUsd <= 0
    ) {
      continue;
    }

    const sourceTier = resolveTier(h.mint, targetByMint.get(h.mint)?.tier, input.tierByMint);
    const isLiquidTier1Source =
      h.mint === BASE_ASSETS.SOL.mint || isStablecoinMint(h.mint) || sourceTier === "Tier1Core";
    const exceedsImpactCeiling =
      h.statusTag === "SevereHaircut" ||
      (h.priceImpactBps !== null && h.priceImpactBps > MAX_SOURCE_EXIT_IMPACT_BPS);

    if (!isLiquidTier1Source && exceedsImpactCeiling) {
      continue;
    }

    const hasFullDumpDistortion =
      isLiquidTier1Source &&
      exceedsImpactCeiling &&
      h.spotValueUsd !== null &&
      h.spotValueUsd > 0;
    const sourceBasisUsd = hasFullDumpDistortion ? h.spotValueUsd! : h.executableValueUsd;

    const isSol = h.mint === BASE_ASSETS.SOL.mint;
    let swappableBalanceRaw = h.balanceRaw;
    let swappableExecutableUsd = sourceBasisUsd;

    if (isSol) {
      const swappableUi = Math.max(0, h.balanceUi - SOL_GAS_RESERVE);
      swappableBalanceRaw =
        h.balanceRaw > SOL_GAS_RESERVE_LAMPORTS ? h.balanceRaw - SOL_GAS_RESERVE_LAMPORTS : 0n;
      swappableExecutableUsd =
        h.balanceUi > 0 ? swappableUi * (sourceBasisUsd / h.balanceUi) : 0;
    }

    const targetUsd = targetUsdForMint(h.mint);
    const excessUsd = swappableExecutableUsd - targetUsd;
    if (excessUsd >= minLegUsd && swappableBalanceRaw > 0n) {
      sources.push({
        mint: h.mint,
        symbol: resolveSymbol(h.mint, h.symbol, input.symbolByMint),
        decimals: resolveDecimals(h.mint, h.decimals, input.decimalsByMint),
        tier: sourceTier,
        balanceRaw: h.balanceRaw,
        balanceUi: h.balanceUi,
        executableUsd: sourceBasisUsd,
        swappableBalanceRaw,
        remainingSwappableBalanceRaw: swappableBalanceRaw,
        remainingExcessUsd: excessUsd,
      });
    }
  }

  // Build eligible underweight destinations U
  const destinations: MutableDestination[] = [];
  for (const target of input.clampedTargets) {
    const tier = resolveTier(target.mint, target.tier, input.tierByMint);
    if (tier !== "Tier1Core" && tier !== "Tier2Capped") {
      continue;
    }
    if (target.clampedBps <= 0) {
      continue;
    }

    const existing = holdingByMint.get(target.mint);
    const currentAssetUsd =
      tier === "Tier2Capped"
        ? Math.max(existing?.spotValueUsd ?? 0, existing?.executableValueUsd ?? 0)
        : (existing?.executableValueUsd ?? existing?.spotValueUsd ?? 0);

    const targetUsd = targetUsdForMint(target.mint);
    const rawDeficit = targetUsd - currentAssetUsd;
    const maxAdditionalUsd =
      tier === "Tier2Capped"
        ? Math.max(0, TIER2_MAX_USD - currentAssetUsd)
        : TIER1_MAX_LEG_USD;
    const deficitUsd = Math.min(rawDeficit, maxAdditionalUsd);

    if (deficitUsd >= minLegUsd) {
      destinations.push({
        mint: target.mint,
        symbol: resolveSymbol(target.mint, target.symbol, input.symbolByMint),
        decimals: resolveDecimals(target.mint, existing?.decimals, input.decimalsByMint),
        tier,
        remainingDeficitUsd: deficitUsd,
      });
    }
  }

  const legs: PlannedLeg[] = [];
  const swappedOutUsdByMint = new Map<string, number>();
  const swappedInUsdByMint = new Map<string, number>();
  const swappedOutRawByMint = new Map<string, bigint>();

  // Greedy bipartite loop capped strictly at MAX_LEGS (4)
  while (legs.length < MAX_LEGS) {
    const activeSources = sources
      .filter((s) => s.remainingExcessUsd >= minLegUsd && s.remainingSwappableBalanceRaw > 0n)
      .sort((a, b) => {
        if (b.remainingExcessUsd !== a.remainingExcessUsd) {
          return b.remainingExcessUsd - a.remainingExcessUsd;
        }
        return a.mint.localeCompare(b.mint);
      });

    const activeDestinations = destinations
      .filter((d) => d.remainingDeficitUsd >= minLegUsd)
      .sort((a, b) => {
        if (b.remainingDeficitUsd !== a.remainingDeficitUsd) {
          return b.remainingDeficitUsd - a.remainingDeficitUsd;
        }
        return a.mint.localeCompare(b.mint);
      });

    if (activeSources.length === 0 || activeDestinations.length === 0) {
      break;
    }

    let chosenPair: {
      readonly src: MutableSource;
      readonly dst: MutableDestination;
      readonly legUsd: number;
      readonly rawAmount: bigint;
    } | null = null;

    for (const src of activeSources) {
      for (const dst of activeDestinations) {
        if (src.mint === dst.mint) {
          continue;
        }
        let maxPairUsd = Math.min(src.remainingExcessUsd, dst.remainingDeficitUsd);
        if (dst.tier === "Tier2Capped" && src.tier !== "Tier2Capped") {
          const globalHeadroom = Math.max(0, TIER2_MAX_USD - projectedTier2Usd);
          maxPairUsd = Math.min(maxPairUsd, globalHeadroom);
        }
        if (maxPairUsd < minLegUsd) {
          continue;
        }
        const rawAmount = computeRawAmountFromExecutableRatio(
          src.balanceRaw,
          maxPairUsd,
          src.executableUsd,
          src.remainingSwappableBalanceRaw,
        );
        if (rawAmount <= 0n) {
          continue;
        }
        chosenPair = { src, dst, legUsd: maxPairUsd, rawAmount };
        break;
      }
      if (chosenPair !== null) {
        break;
      }
    }

    if (chosenPair === null) {
      break;
    }

    const { src, dst, legUsd, rawAmount } = chosenPair;
    const inputAmountUi = Number(rawAmount) / 10 ** src.decimals;
    const dstSpotPrice =
      input.spotPricesByMint?.[dst.mint] ?? holdingByMint.get(dst.mint)?.priceUsd ?? null;
    const estimatedOutputUi =
      dstSpotPrice !== null && Number.isFinite(dstSpotPrice) && dstSpotPrice > 0
        ? legUsd / dstSpotPrice
        : null;

    legs.push({
      legIndex: legs.length,
      inputMint: src.mint,
      inputSymbol: src.symbol,
      inputDecimals: src.decimals,
      outputMint: dst.mint,
      outputSymbol: dst.symbol,
      outputDecimals: dst.decimals,
      outputTier: dst.tier,
      legUsd: Math.round(legUsd * 100) / 100,
      inputAmountRaw: rawAmount.toString(),
      inputAmountUi,
      estimatedOutputUi,
    });

    src.remainingExcessUsd = Math.max(0, src.remainingExcessUsd - legUsd);
    src.remainingSwappableBalanceRaw -= rawAmount;
    dst.remainingDeficitUsd = Math.max(0, dst.remainingDeficitUsd - legUsd);

    if (src.tier === "Tier2Capped" && dst.tier !== "Tier2Capped") {
      projectedTier2Usd = Math.max(0, projectedTier2Usd - legUsd);
    } else if (dst.tier === "Tier2Capped" && src.tier !== "Tier2Capped") {
      projectedTier2Usd += legUsd;
    }

    swappedOutUsdByMint.set(src.mint, (swappedOutUsdByMint.get(src.mint) ?? 0) + legUsd);
    swappedInUsdByMint.set(dst.mint, (swappedInUsdByMint.get(dst.mint) ?? 0) + legUsd);
    swappedOutRawByMint.set(src.mint, (swappedOutRawByMint.get(src.mint) ?? 0n) + rawAmount);
  }

  // Compute preserved SOL reserve
  const solHolding = holdingByMint.get(BASE_ASSETS.SOL.mint);
  const solSwappedRaw = swappedOutRawByMint.get(BASE_ASSETS.SOL.mint) ?? 0n;
  const remainingSolRaw =
    solHolding !== undefined && solHolding.balanceRaw > solSwappedRaw
      ? solHolding.balanceRaw - solSwappedRaw
      : 0n;
  const preservedSolReserveUi = Number(remainingSolRaw) / 10 ** BASE_ASSETS.SOL.decimals;

  // Build projected post-plan allocation separately from Target Allocation
  const allMints = new Set<string>();
  for (const h of input.holdings) {
    if (h.bucket === "Analyzed") {
      allMints.add(h.mint);
    }
  }
  for (const t of input.clampedTargets) {
    if (t.clampedBps > 0) {
      allMints.add(t.mint);
    }
  }

  const projectedUsdEntries: Array<{
    readonly mint: string;
    readonly symbol: string;
    readonly tier: TruthTier;
    readonly targetWeightBps: number;
    readonly currentExecutableUsd: number;
    readonly projectedUsd: number;
  }> = [];

  for (const mint of allMints) {
    const h = holdingByMint.get(mint);
    const t = targetByMint.get(mint);
    const currentExecutableUsd = h?.bucket === "Analyzed" ? (h.executableValueUsd ?? 0) : 0;
    const outUsd = swappedOutUsdByMint.get(mint) ?? 0;
    const inUsd = swappedInUsdByMint.get(mint) ?? 0;
    const projectedUsd = Math.max(0, currentExecutableUsd - outUsd + inUsd);

    projectedUsdEntries.push({
      mint,
      symbol: resolveSymbol(mint, t?.symbol ?? h?.symbol, input.symbolByMint),
      tier: resolveTier(mint, t?.tier, input.tierByMint),
      targetWeightBps: t?.clampedBps ?? 0,
      currentExecutableUsd,
      projectedUsd,
    });
  }

  const projectedBpsMap = distributeProjectedBps(
    projectedUsdEntries.map((e) => ({ mint: e.mint, usd: e.projectedUsd })),
  );

  const projectedPostPlanAllocation: ProjectedAllocationEntry[] = projectedUsdEntries
    .map((e) => {
      const projectedWeightBps = projectedBpsMap.get(e.mint) ?? 0;
      return {
        mint: e.mint,
        symbol: e.symbol,
        tier: e.tier,
        targetWeightBps: e.targetWeightBps,
        projectedWeightBps,
        deltaFromTargetBps: projectedWeightBps - e.targetWeightBps,
        currentExecutableUsd: Math.round(e.currentExecutableUsd * 100) / 100,
        projectedUsd: Math.round(e.projectedUsd * 100) / 100,
      };
    })
    .sort((a, b) => {
      if (b.projectedWeightBps !== a.projectedWeightBps) {
        return b.projectedWeightBps - a.projectedWeightBps;
      }
      return a.mint.localeCompare(b.mint);
    });

  // Collect transparent explanatory notes
  const notes: string[] = [];
  if (solHolding !== undefined) {
    notes.push(
      `SOL Gas Reserve preserved: ${preservedSolReserveUi.toFixed(4)} SOL remaining unswapped (minimum ${SOL_GAS_RESERVE} SOL).`,
    );
  }
  const strandedCount = input.holdings.filter((h) => h.statusTag === "Stranded").length;
  if (strandedCount > 0) {
    notes.push(
      `${strandedCount} Stranded holding(s) excluded from sell legs and retained in wallet.`,
    );
  }
  const unpricedCount = input.holdings.filter((h) => h.bucket === "Unpriced").length;
  if (unpricedCount > 0) {
    notes.push(
      `${unpricedCount} Unpriced holding(s) excluded from Analyzed NAV and rebalance planning.`,
    );
  }
  const unquotedTailCount = input.holdings.filter((h) => h.bucket === "UnquotedTail").length;
  if (unquotedTailCount > 0) {
    notes.push(
      `${unquotedTailCount} Unquoted Tail holding(s) excluded from Analyzed NAV and rebalance legs.`,
    );
  }
  const dustCount = input.holdings.filter((h) => h.bucket === "Dust").length;
  if (dustCount > 0) {
    notes.push(`${dustCount} Dust holding(s) below $10 excluded from Analyzed NAV and legs.`);
  }

  const remainingExcessTotal = sources.reduce((sum, s) => sum + s.remainingExcessUsd, 0);
  const remainingDeficitTotal = destinations.reduce((sum, d) => sum + d.remainingDeficitUsd, 0);
  if (legs.length === MAX_LEGS && (remainingExcessTotal >= minLegUsd || remainingDeficitTotal >= minLegUsd)) {
    notes.push(
      `Bounded at ${MAX_LEGS} Rebalance Legs; residual delta remains unswapped to cap signing scope.`,
    );
  } else if (remainingExcessTotal > 0.01 && remainingExcessTotal < minLegUsd) {
    notes.push(
      `Sub-threshold residual ($${remainingExcessTotal.toFixed(2)}) left unswapped below $${minLegUsd} minimum leg floor.`,
    );
  }

  const totalPlannedUsd = Math.round(legs.reduce((sum, leg) => sum + leg.legUsd, 0) * 100) / 100;

  return {
    mode: input.mode,
    minLegUsd,
    legs,
    totalPlannedUsd,
    preservedSolReserveUi,
    projectedTier2Usd: Math.round(projectedTier2Usd * 100) / 100,
    targetAllocation: input.clampedTargets,
    projectedPostPlanAllocation,
    notes,
  };
}

export interface AuditBundleSimulationSummary {
  readonly status: "passed" | "failed" | "skipped" | "not_run";
  readonly simulatedAt?: string | null;
  readonly legsSimulated: number;
  readonly totalComputeUnits?: number | null;
  readonly estimatedFeeLamports?: string | null;
  readonly warnings?: ReadonlyArray<string>;
}

export interface AuditBundleLegRecord {
  readonly legIndex: number;
  readonly inputMint: string;
  readonly inputSymbol: string;
  readonly outputMint: string;
  readonly outputSymbol: string;
  readonly outputTier: TruthTier;
  readonly legUsd: number;
  readonly inputAmountRaw: string;
  readonly expectedOutAmountRaw?: string | null;
  readonly effectiveImpactBps?: number | null;
  readonly signature?: string | null;
  readonly status?: string;
}

export interface AuditBundleTransitionRecord {
  readonly eventType: string;
  readonly fromPhase: string;
  readonly toPhase: string;
  readonly timestamp?: string;
}

export interface AuditBundleMachineState {
  readonly phase: string;
  readonly planHash: number;
  readonly totalLegs: number;
  readonly settledLegs: number;
  readonly failedLegs: number;
  readonly transitions?: ReadonlyArray<AuditBundleTransitionRecord>;
}

export interface BuildAuditBundleInput {
  readonly generatedAt: string;
  readonly walletAddress: string;
  readonly mode: RebalanceMode;
  readonly diagnosis: PortfolioDiagnosis;
  readonly stressTest: StressTestResult | null;
  readonly planHash: number;
  readonly machineState: AuditBundleMachineState;
  readonly legs: ReadonlyArray<AuditBundleLegRecord>;
  readonly simulation: AuditBundleSimulationSummary;
  readonly verifiedSignatures?: ReadonlyArray<string>;
  readonly disclaimer?: string;
}

export interface AuditBundle {
  readonly schemaVersion: "1.0.0";
  readonly generatedAt: string;
  readonly attribution: typeof COINGECKO_ATTRIBUTION;
  readonly disclaimer: string;
  readonly walletAddress: string;
  readonly mode: RebalanceMode;
  readonly valuationSummary: {
    readonly analyzedNavUsd: number;
    readonly executableNavUsd: number;
    readonly phantomHaircutUsd: number;
    readonly phantomHaircutBps: number;
    readonly unquotedTailSpotUsd: number;
    readonly dustSpotUsd: number;
    readonly unpricedCount: number;
    readonly strandedSpotUsd: number;
    readonly degradedQuotes: boolean;
  };
  readonly stressTestSummary: {
    readonly calendarDays: number;
    readonly startDate: string | null;
    readonly endDate: string | null;
    readonly historicalCoveragePct: number;
    readonly beforeAnnualizedVolPct: number;
    readonly afterAnnualizedVolPct: number;
    readonly beforeMaxDrawdownPct: number;
    readonly afterMaxDrawdownPct: number;
    readonly beforeWorst10SolCrashAvgPct: number;
    readonly afterWorst10SolCrashAvgPct: number;
  } | null;
  readonly planHash: number;
  readonly machineState: AuditBundleMachineState;
  readonly legs: ReadonlyArray<AuditBundleLegRecord>;
  readonly simulation: AuditBundleSimulationSummary;
  readonly verifiedSignatures: ReadonlyArray<string>;
}

export function buildAuditBundle(input: BuildAuditBundleInput): AuditBundle {
  const { diagnosis, stressTest } = input;
  return {
    schemaVersion: "1.0.0",
    generatedAt: input.generatedAt,
    attribution: COINGECKO_ATTRIBUTION,
    disclaimer: input.disclaimer ?? TRUELIQ_DISCLAIMER,
    walletAddress: input.walletAddress,
    mode: input.mode,
    valuationSummary: {
      analyzedNavUsd: Math.round(diagnosis.analyzedNavUsd * 100) / 100,
      executableNavUsd: Math.round(diagnosis.executableNavUsd * 100) / 100,
      phantomHaircutUsd: Math.round(diagnosis.phantomHaircutUsd * 100) / 100,
      phantomHaircutBps: diagnosis.phantomHaircutBps,
      unquotedTailSpotUsd: Math.round(diagnosis.unquotedTailSpotUsd * 100) / 100,
      dustSpotUsd: Math.round(diagnosis.dustSpotUsd * 100) / 100,
      unpricedCount: diagnosis.unpricedCount,
      strandedSpotUsd: Math.round(diagnosis.strandedSpotUsd * 100) / 100,
      degradedQuotes: diagnosis.degradedQuotes,
    },
    stressTestSummary:
      stressTest === null
        ? null
        : {
            calendarDays: stressTest.calendarDays,
            startDate: stressTest.startDate,
            endDate: stressTest.endDate,
            historicalCoveragePct: stressTest.historicalCoveragePct,
            beforeAnnualizedVolPct: stressTest.before.annualizedVolPct,
            afterAnnualizedVolPct: stressTest.after.annualizedVolPct,
            beforeMaxDrawdownPct: stressTest.before.maxDrawdownPct,
            afterMaxDrawdownPct: stressTest.after.maxDrawdownPct,
            beforeWorst10SolCrashAvgPct: stressTest.before.worst10SolCrashAvgPct,
            afterWorst10SolCrashAvgPct: stressTest.after.worst10SolCrashAvgPct,
          },
    planHash: input.planHash,
    machineState: input.machineState,
    legs: input.legs,
    simulation: input.simulation,
    verifiedSignatures: input.verifiedSignatures ?? [],
  };
}

function escapeCell(value: string): string {
  return value.replaceAll("|", "\\|").replaceAll(/\r?\n/g, " ");
}

function fmtUsd(value: number): string {
  return `$${value.toFixed(2)}`;
}

function fmtPct(value: number): string {
  return `${value.toFixed(2)}%`;
}

export function formatAuditBundleMarkdown(bundle: AuditBundle): string {
  const lines: string[] = [];

  lines.push("# TrueLiq Audit Bundle");
  lines.push("");
  lines.push(`- **Schema Version:** ${bundle.schemaVersion}`);
  lines.push(`- **Generated At:** ${escapeCell(bundle.generatedAt)}`);
  lines.push(`- **Wallet:** \`${escapeCell(bundle.walletAddress)}\``);
  lines.push(`- **Mode:** ${bundle.mode === "watch" ? "Watch Mode" : "Connected Wallet"}`);
  lines.push(`- **Plan Hash:** ${bundle.planHash}`);
  lines.push(`- **Rebalance Session Phase:** ${escapeCell(bundle.machineState.phase)}`);
  lines.push("");

  lines.push("## Portfolio Valuation Summary");
  lines.push("");
  lines.push(`- **Analyzed NAV:** ${fmtUsd(bundle.valuationSummary.analyzedNavUsd)}`);
  lines.push(`- **Executable Value:** ${fmtUsd(bundle.valuationSummary.executableNavUsd)}`);
  lines.push(
    `- **Phantom Haircut:** ${fmtUsd(bundle.valuationSummary.phantomHaircutUsd)} (${bundle.valuationSummary.phantomHaircutBps} bps)`,
  );
  lines.push(`- **Stranded Spot Value:** ${fmtUsd(bundle.valuationSummary.strandedSpotUsd)}`);
  lines.push(`- **Unquoted Tail Spot Value:** ${fmtUsd(bundle.valuationSummary.unquotedTailSpotUsd)}`);
  lines.push(`- **Dust Spot Value:** ${fmtUsd(bundle.valuationSummary.dustSpotUsd)}`);
  lines.push(`- **Unpriced Holdings:** ${bundle.valuationSummary.unpricedCount}`);
  lines.push(`- **Degraded Quotes:** ${bundle.valuationSummary.degradedQuotes ? "Yes" : "No"}`);
  lines.push("");

  lines.push("## Stress Test Summary");
  lines.push("");
  if (bundle.stressTestSummary === null) {
    lines.push("No historical stress test summary included.");
  } else {
    const s = bundle.stressTestSummary;
    lines.push(
      `- **Aligned Window:** ${s.calendarDays} days (${s.startDate ?? "N/A"} to ${s.endDate ?? "N/A"})`,
    );
    lines.push(`- **Historical Coverage:** ${fmtPct(s.historicalCoveragePct)}`);
    lines.push(
      `- **Annualized Volatility:** Before ${fmtPct(s.beforeAnnualizedVolPct)} -> After ${fmtPct(s.afterAnnualizedVolPct)}`,
    );
    lines.push(
      `- **Max Drawdown:** Before ${fmtPct(s.beforeMaxDrawdownPct)} -> After ${fmtPct(s.afterMaxDrawdownPct)}`,
    );
    lines.push(
      `- **Worst-10 SOL Crash Days Avg:** Before ${fmtPct(s.beforeWorst10SolCrashAvgPct)} -> After ${fmtPct(s.afterWorst10SolCrashAvgPct)}`,
    );
  }
  lines.push("");

  lines.push("## Executable Plan & Rebalance Legs");
  lines.push("");
  if (bundle.legs.length === 0) {
    lines.push("No Rebalance Legs scheduled.");
  } else {
    lines.push("| Leg | From | To | Truth Tier | Leg USD | Input Raw | Effective Impact (bps) | Status |");
    lines.push("| --- | --- | --- | --- | --- | --- | --- | --- |");
    for (const leg of bundle.legs) {
      const impactText =
        leg.effectiveImpactBps !== null && leg.effectiveImpactBps !== undefined
          ? `${leg.effectiveImpactBps}`
          : "N/A";
      const statusText = leg.status ? escapeCell(leg.status) : "planned";
      lines.push(
        `| ${leg.legIndex + 1} | ${escapeCell(leg.inputSymbol)} | ${escapeCell(leg.outputSymbol)} | ${leg.outputTier} | ${fmtUsd(leg.legUsd)} | \`${escapeCell(leg.inputAmountRaw)}\` | ${impactText} | ${statusText} |`,
      );
    }
  }
  lines.push("");

  lines.push("## Pre-Sign Simulation");
  lines.push("");
  lines.push(`- **Status:** ${bundle.simulation.status}`);
  lines.push(`- **Legs Simulated:** ${bundle.simulation.legsSimulated}`);
  if (bundle.simulation.totalComputeUnits !== null && bundle.simulation.totalComputeUnits !== undefined) {
    lines.push(`- **Total Compute Units:** ${bundle.simulation.totalComputeUnits}`);
  }
  if (bundle.simulation.estimatedFeeLamports !== null && bundle.simulation.estimatedFeeLamports !== undefined) {
    lines.push(`- **Estimated Fee (lamports):** ${escapeCell(bundle.simulation.estimatedFeeLamports)}`);
  }
  if (bundle.simulation.warnings && bundle.simulation.warnings.length > 0) {
    for (const warning of bundle.simulation.warnings) {
      lines.push(`- **Warning:** ${escapeCell(warning)}`);
    }
  }
  lines.push("");

  lines.push("## Verified On-Chain Signatures");
  lines.push("");
  if (bundle.verifiedSignatures.length === 0) {
    lines.push("None (Watch Mode or pre-execution snapshot).");
  } else {
    for (const sig of bundle.verifiedSignatures) {
      lines.push(`- \`${escapeCell(sig)}\``);
    }
  }
  lines.push("");

  lines.push("---");
  lines.push(`Attribution: ${bundle.attribution}`);
  lines.push(`Disclaimer: ${bundle.disclaimer}`);
  lines.push("");

  return lines.join("\n");
}
