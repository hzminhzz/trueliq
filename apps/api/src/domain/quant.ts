import {
  BASE_ASSETS,
  BPS_TOTAL,
  DEFAULT_SYMBOL_BY_MINT,
  DEFAULT_TIER_BY_MINT,
  FALLBACK_TIER1_MINT,
  STABLECOIN_MINTS,
  TIER2_MAX_CENTS,
  type TruthTier,
} from "./presets.ts";
import type { ValuedHolding } from "./valuation.ts";

export interface RequestedWeight {
  readonly mint: string;
  readonly symbol?: string;
  readonly weightBps: number;
}

export type TierLookup =
  | Readonly<Record<string, TruthTier>>
  | ((mint: string) => TruthTier | undefined);

export interface ClampWeightsInput {
  readonly requestedWeights: ReadonlyArray<RequestedWeight>;
  readonly analyzedNavUsd: number;
  readonly tierLookup?: TierLookup;
  readonly symbolLookup?: Readonly<Record<string, string>>;
  readonly fallbackTier1Mint?: string;
}

export interface ClampedTarget {
  readonly mint: string;
  readonly symbol: string;
  readonly tier: TruthTier;
  readonly requestedBps: number;
  readonly clampedBps: number;
  readonly allocCents: number;
  readonly targetUsd: number;
  readonly wasClamped: boolean;
}

export interface ClampWeightsResult {
  readonly analyzedNavCents: number;
  readonly maxTier2Bps: number;
  readonly totalWeightBps: number;
  readonly tier2TotalBps: number;
  readonly tier2AllocCents: number;
  readonly cliffAllocCents: number;
  readonly targets: ReadonlyArray<ClampedTarget>;
  readonly clampNotes: ReadonlyArray<string>;
}

function resolveTier(mint: string, tierLookup?: TierLookup): TruthTier {
  if (typeof tierLookup === "function") {
    const found = tierLookup(mint);
    if (found !== undefined) {
      return found;
    }
  } else if (tierLookup !== undefined && Object.prototype.hasOwnProperty.call(tierLookup, mint)) {
    return tierLookup[mint]!;
  }
  return DEFAULT_TIER_BY_MINT[mint] ?? "Unroutable";
}

function resolveSymbol(
  mint: string,
  explicitSymbol: string | undefined,
  symbolLookup?: Readonly<Record<string, string>>,
): string {
  if (explicitSymbol && explicitSymbol.trim().length > 0) {
    return explicitSymbol.trim();
  }
  if (symbolLookup && symbolLookup[mint]) {
    return symbolLookup[mint]!;
  }
  return DEFAULT_SYMBOL_BY_MINT[mint] ?? mint.slice(0, 6);
}

function allocCentsForBps(bps: number, analyzedNavCents: number): number {
  if (bps <= 0 || analyzedNavCents <= 0) {
    return 0;
  }
  return Math.round((bps * analyzedNavCents) / BPS_TOTAL);
}

interface MutableSleeve {
  readonly mint: string;
  readonly symbol: string;
  readonly tier: TruthTier;
  requestedBps: number;
  clampedBps: number;
}

function allocateHamiltonIntegerBps(
  items: ReadonlyArray<{ readonly mint: string; readonly weight: number }>,
  totalBpsToDistribute: number,
): Map<string, number> {
  const result = new Map<string, number>();
  if (items.length === 0 || totalBpsToDistribute <= 0) {
    for (const item of items) {
      result.set(item.mint, 0);
    }
    return result;
  }

  const totalWeight = items.reduce((sum, item) => sum + item.weight, 0);
  const effectiveWeights = items.map((item) => ({
    mint: item.mint,
    weight: totalWeight > 0 ? item.weight : 1,
  }));
  const denom = effectiveWeights.reduce((sum, item) => sum + item.weight, 0);

  const quotas = effectiveWeights.map((item) => {
    const exact = (item.weight * totalBpsToDistribute) / denom;
    const floored = Math.floor(exact);
    return {
      mint: item.mint,
      weight: item.weight,
      floored,
      remainder: exact - floored,
    };
  });

  let assigned = 0;
  for (const q of quotas) {
    result.set(q.mint, q.floored);
    assigned += q.floored;
  }

  const remainingTicks = totalBpsToDistribute - assigned;
  if (remainingTicks > 0) {
    const ranked = [...quotas].sort((a, b) => {
      if (b.remainder !== a.remainder) {
        return b.remainder - a.remainder;
      }
      if (b.weight !== a.weight) {
        return b.weight - a.weight;
      }
      return a.mint.localeCompare(b.mint);
    });
    for (let i = 0; i < remainingTicks && i < ranked.length; i++) {
      const winner = ranked[i]!;
      result.set(winner.mint, (result.get(winner.mint) ?? 0) + 1);
    }
  }

  return result;
}

/**
 * Clamps Cliff/Unroutable sleeves to 0 bps, caps aggregate Tier-2 exposure strictly at <= $25,000
 * (2,500,000 cents), and redistributes freed basis points pro-rata into Tier-1 Core using Hamilton
 * largest-remainder integer ticks assigned exclusively to Tier-1 Core sleeves.
 */
export function clampAndRedistributeWeights(input: ClampWeightsInput): ClampWeightsResult {
  const safeNavUsd =
    Number.isFinite(input.analyzedNavUsd) && input.analyzedNavUsd > 0 ? input.analyzedNavUsd : 0;
  const analyzedNavCents = Math.max(1, Math.round(safeNavUsd * 100));
  const maxTier2Bps = Math.min(
    BPS_TOTAL,
    Math.floor((TIER2_MAX_CENTS * BPS_TOTAL) / analyzedNavCents),
  );
  const fallbackMint = input.fallbackTier1Mint ?? FALLBACK_TIER1_MINT;

  // Deduplicate requested sleeves by mint
  const sleevesByMint = new Map<string, MutableSleeve>();
  for (const req of input.requestedWeights) {
    const mint = req.mint.trim();
    if (mint.length === 0) {
      continue;
    }
    const cleanBps =
      Number.isFinite(req.weightBps) && req.weightBps > 0 ? Math.round(req.weightBps) : 0;
    const existing = sleevesByMint.get(mint);
    if (existing !== undefined) {
      existing.requestedBps += cleanBps;
      continue;
    }
    sleevesByMint.set(mint, {
      mint,
      symbol: resolveSymbol(mint, req.symbol, input.symbolLookup),
      tier: resolveTier(mint, input.tierLookup),
      requestedBps: cleanBps,
      clampedBps: 0,
    });
  }

  const sleeves = Array.from(sleevesByMint.values());
  const clampNotes: string[] = [];

  // 1. Clamp Cliff & Unroutable sleeves strictly to 0 bps
  for (const sleeve of sleeves) {
    if (sleeve.tier === "Cliff" || sleeve.tier === "Unroutable") {
      sleeve.clampedBps = 0;
      if (sleeve.requestedBps > 0) {
        clampNotes.push(
          `Clamped ${sleeve.symbol} (${sleeve.tier}) from ${sleeve.requestedBps} bps to 0 bps: barred by Truth Gate.`,
        );
      }
    }
  }

  // 2. Clamp aggregate Tier-2 exposure <= maxTier2Bps and sum(allocCents) <= 2,500,000
  const tier2Sleeves = sleeves.filter((s) => s.tier === "Tier2Capped");
  const requestedTier2Sum = tier2Sleeves.reduce((sum, s) => sum + s.requestedBps, 0);

  if (requestedTier2Sum > maxTier2Bps) {
    const allocatedTier2 = allocateHamiltonIntegerBps(
      tier2Sleeves.map((s) => ({ mint: s.mint, weight: s.requestedBps })),
      maxTier2Bps,
    );
    for (const s of tier2Sleeves) {
      s.clampedBps = allocatedTier2.get(s.mint) ?? 0;
    }
  } else {
    for (const s of tier2Sleeves) {
      s.clampedBps = Math.min(BPS_TOTAL, s.requestedBps);
    }
  }

  // Guarantee exact cent-level aggregate cap across all Tier-2 sleeves under Math.round
  const sumTier2Cents = () =>
    tier2Sleeves.reduce((sum, s) => sum + allocCentsForBps(s.clampedBps, analyzedNavCents), 0);

  while (sumTier2Cents() > TIER2_MAX_CENTS) {
    const largest = [...tier2Sleeves]
      .filter((s) => s.clampedBps > 0)
      .sort((a, b) => {
        if (b.clampedBps !== a.clampedBps) {
          return b.clampedBps - a.clampedBps;
        }
        return a.mint.localeCompare(b.mint);
      })[0];
    if (largest === undefined) {
      break;
    }
    largest.clampedBps -= 1;
  }

  for (const s of tier2Sleeves) {
    if (s.clampedBps < s.requestedBps) {
      clampNotes.push(
        `Clamped ${s.symbol} (Tier2Capped) from ${s.requestedBps} bps to ${s.clampedBps} bps to enforce $25,000 Tier-2 cap.`,
      );
    }
  }

  // 3. Redistribute remaining bps exclusively across Tier-1 Core sleeves via Hamilton rounding
  const tier2TotalBps = tier2Sleeves.reduce((sum, s) => sum + s.clampedBps, 0);
  const remainingForTier1Bps = BPS_TOTAL - tier2TotalBps;

  const tier1PositiveSleeves = sleeves.filter(
    (s) => s.tier === "Tier1Core" && s.requestedBps > 0,
  );

  if (remainingForTier1Bps > 0) {
    if (tier1PositiveSleeves.length > 0) {
      const allocatedTier1 = allocateHamiltonIntegerBps(
        tier1PositiveSleeves.map((s) => ({ mint: s.mint, weight: s.requestedBps })),
        remainingForTier1Bps,
      );
      for (const s of tier1PositiveSleeves) {
        s.clampedBps = allocatedTier1.get(s.mint) ?? 0;
      }
    } else {
      let fallbackSleeve = sleevesByMint.get(fallbackMint);
      if (fallbackSleeve === undefined) {
        fallbackSleeve = {
          mint: fallbackMint,
          symbol: resolveSymbol(fallbackMint, undefined, input.symbolLookup),
          tier: "Tier1Core",
          requestedBps: 0,
          clampedBps: remainingForTier1Bps,
        };
        sleeves.push(fallbackSleeve);
        sleevesByMint.set(fallbackMint, fallbackSleeve);
      } else {
        fallbackSleeve.clampedBps = remainingForTier1Bps;
      }
      clampNotes.push(
        `Redistributed ${remainingForTier1Bps} bps to fallback Tier1Core sleeve ${fallbackSleeve.symbol} because no eligible Tier-1 sleeves had positive requested weight.`,
      );
    }
  }

  const targets: ClampedTarget[] = sleeves.map((s) => {
    const allocCents = allocCentsForBps(s.clampedBps, analyzedNavCents);
    return {
      mint: s.mint,
      symbol: s.symbol,
      tier: s.tier,
      requestedBps: s.requestedBps,
      clampedBps: s.clampedBps,
      allocCents,
      targetUsd: allocCents / 100,
      wasClamped: s.clampedBps !== s.requestedBps,
    };
  });

  const totalWeightBps = targets.reduce((sum, t) => sum + t.clampedBps, 0);
  const tier2AllocCents = targets
    .filter((t) => t.tier === "Tier2Capped")
    .reduce((sum, t) => sum + t.allocCents, 0);
  const cliffAllocCents = targets
    .filter((t) => t.tier === "Cliff" || t.tier === "Unroutable")
    .reduce((sum, t) => sum + t.allocCents, 0);

  return {
    analyzedNavCents,
    maxTier2Bps,
    totalWeightBps,
    tier2TotalBps,
    tier2AllocCents,
    cliffAllocCents,
    targets,
    clampNotes,
  };
}

export type DailyPricePoint = readonly [string, number];
export type DailyPriceSeriesMap = Readonly<Record<string, ReadonlyArray<DailyPricePoint>>>;

export interface StressTestInput {
  readonly holdings: ReadonlyArray<ValuedHolding>;
  readonly analyzedNavUsd: number;
  readonly clampedTargets: ReadonlyArray<ClampedTarget>;
  readonly dailyPriceSeries: DailyPriceSeriesMap;
}

export interface StressTestPortfolioMetrics {
  readonly annualizedVolPct: number;
  readonly maxDrawdownPct: number;
  readonly totalReturnPct: number;
  readonly worst10SolCrashAvgPct: number;
}

export interface SolCrashDayPoint {
  readonly date: string;
  readonly solReturnPct: number;
  readonly beforeReturnPct: number;
  readonly afterReturnPct: number;
}

export interface EquityCurvePoint {
  readonly date: string;
  readonly beforeIndex: number;
  readonly afterIndex: number;
  readonly solIndex: number;
}

export interface StressTestResult {
  readonly calendarDays: number;
  readonly returnDays: number;
  readonly startDate: string | null;
  readonly endDate: string | null;
  readonly historicalCoveragePct: number;
  readonly before: StressTestPortfolioMetrics;
  readonly after: StressTestPortfolioMetrics;
  readonly sol: StressTestPortfolioMetrics;
  readonly worst10SolCrashDays: ReadonlyArray<SolCrashDayPoint>;
  readonly equityCurve: ReadonlyArray<EquityCurvePoint>;
}

const ANNUALIZATION_FACTOR = Math.sqrt(365);

function roundMetric(value: number, decimals: number = 4): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function buildPriceLookup(
  points: ReadonlyArray<DailyPricePoint> | undefined,
): Map<string, number> | null {
  if (points === undefined || points.length === 0) {
    return null;
  }
  const map = new Map<string, number>();
  for (const [date, price] of points) {
    if (typeof date === "string" && date.length > 0 && Number.isFinite(price) && price > 0) {
      map.set(date, price);
    }
  }
  return map.size > 0 ? map : null;
}

function resolveSeriesMap(
  mint: string,
  symbol: string | undefined,
  dailyPriceSeries: DailyPriceSeriesMap,
): Map<string, number> | null {
  const byMint = buildPriceLookup(dailyPriceSeries[mint]);
  if (byMint !== null) {
    return byMint;
  }
  if (symbol !== undefined) {
    const bySymbol = buildPriceLookup(dailyPriceSeries[symbol]);
    if (bySymbol !== null) {
      return bySymbol;
    }
  }
  const defaultSymbol = DEFAULT_SYMBOL_BY_MINT[mint];
  if (defaultSymbol !== undefined) {
    const byDefault = buildPriceLookup(dailyPriceSeries[defaultSymbol]);
    if (byDefault !== null) {
      return byDefault;
    }
  }
  return null;
}

function sampleStd(values: ReadonlyArray<number>): number {
  const n = values.length;
  if (n < 2) {
    return 0;
  }
  let mean = 0;
  for (const v of values) {
    mean += v;
  }
  mean /= n;

  let sumSq = 0;
  for (const v of values) {
    const diff = v - mean;
    sumSq += diff * diff;
  }
  return Math.sqrt(sumSq / (n - 1));
}

function computeMaxDrawdownPct(indices: ReadonlyArray<number>): number {
  if (indices.length === 0) {
    return 0;
  }
  let peak = indices[0]!;
  let worstDrawdown = 0;
  for (const idx of indices) {
    if (idx > peak) {
      peak = idx;
    }
    if (peak > 0) {
      const dd = ((idx - peak) / peak) * 100;
      if (dd < worstDrawdown) {
        worstDrawdown = dd;
      }
    }
  }
  return worstDrawdown;
}

function average(values: ReadonlyArray<number>): number {
  if (values.length === 0) {
    return 0;
  }
  let sum = 0;
  for (const v of values) {
    sum += v;
  }
  return sum / values.length;
}

/**
 * Historical stress test aligned strictly across SOL + active Target Allocation RWA sleeves.
 * Never allows a young user holding (e.g. a 7-day-old memecoin) to shrink the aligned calendar.
 */
export function runStressTest(input: StressTestInput): StressTestResult {
  const solSeries = resolveSeriesMap(
    BASE_ASSETS.SOL.mint,
    BASE_ASSETS.SOL.symbol,
    input.dailyPriceSeries,
  );

  const activeTargets = input.clampedTargets.filter((t) => t.clampedBps > 0);
  const targetSeriesByMint = new Map<string, Map<string, number> | "stable_flat">();
  const requiredSeriesForCalendar: Array<Map<string, number>> = [];

  if (solSeries !== null) {
    requiredSeriesForCalendar.push(solSeries);
  }

  for (const target of activeTargets) {
    const series = resolveSeriesMap(target.mint, target.symbol, input.dailyPriceSeries);
    if (series !== null) {
      targetSeriesByMint.set(target.mint, series);
      requiredSeriesForCalendar.push(series);
    } else if (STABLECOIN_MINTS.has(target.mint)) {
      targetSeriesByMint.set(target.mint, "stable_flat");
    }
  }

  // Intersect dates strictly across SOL + active target RWA sleeves
  let alignedDates: string[] = [];
  if (solSeries !== null && requiredSeriesForCalendar.length > 0) {
    const [first, ...rest] = requiredSeriesForCalendar;
    alignedDates = Array.from(first!.keys())
      .filter((date) => rest.every((m) => m.has(date)))
      .sort((a, b) => a.localeCompare(b));
  }

  if (alignedDates.length < 2 || solSeries === null) {
    const zeroMetrics: StressTestPortfolioMetrics = {
      annualizedVolPct: 0,
      maxDrawdownPct: 0,
      totalReturnPct: 0,
      worst10SolCrashAvgPct: 0,
    };
    return {
      calendarDays: alignedDates.length,
      returnDays: 0,
      startDate: alignedDates[0] ?? null,
      endDate: alignedDates[alignedDates.length - 1] ?? null,
      historicalCoveragePct: 0,
      before: zeroMetrics,
      after: zeroMetrics,
      sol: zeroMetrics,
      worst10SolCrashDays: [],
      equityCurve: alignedDates.map((date) => ({
        date,
        beforeIndex: 100,
        afterIndex: 100,
        solIndex: 100,
      })),
    };
  }

  // Prepare current Analyzed holdings and their historical series
  const analyzedHoldings = input.holdings.filter(
    (h) => h.bucket === "Analyzed" && h.spotValueUsd !== null && h.spotValueUsd > 0,
  );
  const denomNav =
    input.analyzedNavUsd > 0
      ? input.analyzedNavUsd
      : analyzedHoldings.reduce((sum, h) => sum + (h.spotValueUsd ?? 0), 0);

  const holdingSeriesEntries = analyzedHoldings.map((h) => {
    const weight = denomNav > 0 ? (h.spotValueUsd ?? 0) / denomNav : 0;
    const series = resolveSeriesMap(h.mint, h.symbol, input.dailyPriceSeries);
    const kind: "series" | "stable_flat" | "missing" =
      series !== null ? "series" : STABLECOIN_MINTS.has(h.mint) ? "stable_flat" : "missing";
    return {
      holding: h,
      weight,
      series,
      kind,
    };
  });

  const activeTargetWeightSum = activeTargets.reduce((sum, t) => sum + t.clampedBps, 0);

  const beforeReturns: number[] = [];
  const afterReturns: number[] = [];
  const solReturns: number[] = [];
  const coverageFractions: number[] = [];
  const dayRecords: Array<{
    readonly date: string;
    readonly solReturn: number;
    readonly beforeReturn: number;
    readonly afterReturn: number;
  }> = [];

  const beforeIndices: number[] = [100];
  const afterIndices: number[] = [100];
  const solIndices: number[] = [100];
  const equityCurve: EquityCurvePoint[] = [
    {
      date: alignedDates[0]!,
      beforeIndex: 100,
      afterIndex: 100,
      solIndex: 100,
    },
  ];

  for (let i = 1; i < alignedDates.length; i++) {
    const prevDate = alignedDates[i - 1]!;
    const currDate = alignedDates[i]!;

    const solPrev = solSeries.get(prevDate)!;
    const solCurr = solSeries.get(currDate)!;
    const solRet = (solCurr - solPrev) / solPrev;

    // After (clamped Target Allocation) return
    let afterWeightedRet = 0;
    let afterActiveWeight = 0;
    for (const target of activeTargets) {
      const targetWeight =
        activeTargetWeightSum > 0 ? target.clampedBps / activeTargetWeightSum : 0;
      const source = targetSeriesByMint.get(target.mint);
      if (source === "stable_flat") {
        afterActiveWeight += targetWeight;
      } else if (source !== undefined) {
        const prevPrice = source.get(prevDate);
        const currPrice = source.get(currDate);
        if (prevPrice !== undefined && currPrice !== undefined && prevPrice > 0) {
          afterWeightedRet += targetWeight * ((currPrice - prevPrice) / prevPrice);
          afterActiveWeight += targetWeight;
        }
      }
    }
    const afterRet = afterActiveWeight > 0 ? afterWeightedRet / afterActiveWeight : 0;

    // Before (current Analyzed holdings) return with daily renormalization for partial coverage
    let beforeWeightedRet = 0;
    let coveredWeight = 0;
    for (const entry of holdingSeriesEntries) {
      if (entry.weight <= 0) {
        continue;
      }
      if (entry.kind === "stable_flat") {
        coveredWeight += entry.weight;
      } else if (entry.kind === "series" && entry.series !== null) {
        const prevPrice = entry.series.get(prevDate);
        const currPrice = entry.series.get(currDate);
        if (prevPrice !== undefined && currPrice !== undefined && prevPrice > 0) {
          beforeWeightedRet += entry.weight * ((currPrice - prevPrice) / prevPrice);
          coveredWeight += entry.weight;
        }
      }
    }
    const beforeRet = coveredWeight > 0 ? beforeWeightedRet / coveredWeight : 0;

    solReturns.push(solRet);
    beforeReturns.push(beforeRet);
    afterReturns.push(afterRet);
    coverageFractions.push(Math.min(1, Math.max(0, coveredWeight)));

    const nextBeforeIndex = beforeIndices[beforeIndices.length - 1]! * (1 + beforeRet);
    const nextAfterIndex = afterIndices[afterIndices.length - 1]! * (1 + afterRet);
    const nextSolIndex = solIndices[solIndices.length - 1]! * (1 + solRet);

    beforeIndices.push(nextBeforeIndex);
    afterIndices.push(nextAfterIndex);
    solIndices.push(nextSolIndex);

    equityCurve.push({
      date: currDate,
      beforeIndex: roundMetric(nextBeforeIndex, 4),
      afterIndex: roundMetric(nextAfterIndex, 4),
      solIndex: roundMetric(nextSolIndex, 4),
    });

    dayRecords.push({
      date: currDate,
      solReturn: solRet,
      beforeReturn: beforeRet,
      afterReturn: afterRet,
    });
  }

  const worst10Records = [...dayRecords]
    .sort((a, b) => {
      if (a.solReturn !== b.solReturn) {
        return a.solReturn - b.solReturn;
      }
      return a.date.localeCompare(b.date);
    })
    .slice(0, Math.min(10, dayRecords.length));

  const worst10SolCrashDays: SolCrashDayPoint[] = worst10Records.map((d) => ({
    date: d.date,
    solReturnPct: roundMetric(d.solReturn * 100, 4),
    beforeReturnPct: roundMetric(d.beforeReturn * 100, 4),
    afterReturnPct: roundMetric(d.afterReturn * 100, 4),
  }));

  const historicalCoveragePct = roundMetric(average(coverageFractions) * 100, 2);

  const beforeFinal = beforeIndices[beforeIndices.length - 1]!;
  const afterFinal = afterIndices[afterIndices.length - 1]!;
  const solFinal = solIndices[solIndices.length - 1]!;

  return {
    calendarDays: alignedDates.length,
    returnDays: dayRecords.length,
    startDate: alignedDates[0]!,
    endDate: alignedDates[alignedDates.length - 1]!,
    historicalCoveragePct,
    before: {
      annualizedVolPct: roundMetric(sampleStd(beforeReturns) * ANNUALIZATION_FACTOR * 100, 4),
      maxDrawdownPct: roundMetric(computeMaxDrawdownPct(beforeIndices), 4),
      totalReturnPct: roundMetric(((beforeFinal / 100) - 1) * 100, 4),
      worst10SolCrashAvgPct: roundMetric(
        average(worst10Records.map((d) => d.beforeReturn * 100)),
        4,
      ),
    },
    after: {
      annualizedVolPct: roundMetric(sampleStd(afterReturns) * ANNUALIZATION_FACTOR * 100, 4),
      maxDrawdownPct: roundMetric(computeMaxDrawdownPct(afterIndices), 4),
      totalReturnPct: roundMetric(((afterFinal / 100) - 1) * 100, 4),
      worst10SolCrashAvgPct: roundMetric(
        average(worst10Records.map((d) => d.afterReturn * 100)),
        4,
      ),
    },
    sol: {
      annualizedVolPct: roundMetric(sampleStd(solReturns) * ANNUALIZATION_FACTOR * 100, 4),
      maxDrawdownPct: roundMetric(computeMaxDrawdownPct(solIndices), 4),
      totalReturnPct: roundMetric(((solFinal / 100) - 1) * 100, 4),
      worst10SolCrashAvgPct: roundMetric(
        average(worst10Records.map((d) => d.solReturn * 100)),
        4,
      ),
    },
    worst10SolCrashDays,
    equityCurve,
  };
}
