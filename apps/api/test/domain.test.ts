import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { buildValidatedPlan } from "@trueliq/rebalance-machine";
import {
  ALLOCATION_PRESETS,
  BASE_ASSETS,
  BPS_TOTAL,
  COINGECKO_ATTRIBUTION,
  CURATED_BY_SYMBOL,
  DUST_THRESHOLD_USD,
  MAX_LEGS,
  MIN_LEG_USD_CONNECTED,
  MIN_LEG_USD_WATCH,
  SOL_GAS_RESERVE,
  SOL_GAS_RESERVE_LAMPORTS,
  TIER2_MAX_CENTS,
  TIER2_MAX_USD,
  TOP_QUOTED_NON_STABLES,
  sanitizeHttpsUrl,
} from "../src/domain/presets.ts";
import { buildPortfolioDiagnosis } from "../src/domain/valuation.ts";
import {
  clampAndRedistributeWeights,
  runStressTest,
  type DailyPricePoint,
} from "../src/domain/quant.ts";
import {
  buildAuditBundle,
  formatAuditBundleMarkdown,
  matchDirectBipartiteLegs,
} from "../src/domain/planner.ts";

const mintOf = (symbol: string): string => {
  if (symbol === "SOL") return BASE_ASSETS.SOL.mint;
  if (symbol === "USDC") return BASE_ASSETS.USDC.mint;
  const found = CURATED_BY_SYMBOL.get(symbol);
  if (!found) {
    throw new Error(`Unknown test symbol ${symbol}`);
  }
  return found.mint;
};

describe("domain/presets", () => {
  it("locks canonical constants and ensures all allocation presets sum strictly to 10000 bps", () => {
    expect(SOL_GAS_RESERVE).toBe(0.05);
    expect(TIER2_MAX_CENTS).toBe(2_500_000);
    expect(MAX_LEGS).toBe(4);
    expect(MIN_LEG_USD_WATCH).toBe(25);
    expect(MIN_LEG_USD_CONNECTED).toBe(5);
    expect(DUST_THRESHOLD_USD).toBe(10);
    expect(TOP_QUOTED_NON_STABLES).toBe(5);

    expect(ALLOCATION_PRESETS.map((p) => p.id)).toEqual([
      "treasury-shield",
      "decorrelated-core",
      "equity-gold",
    ]);

    for (const preset of ALLOCATION_PRESETS) {
      const sum = preset.weights.reduce((acc, w) => acc + w.weightBps, 0);
      expect(sum).toBe(BPS_TOTAL);
      for (const entry of preset.weights) {
        expect(Number.isInteger(entry.weightBps)).toBe(true);
        expect(entry.weightBps).toBeGreaterThan(0);
        expect(entry.mint.length).toBeGreaterThan(20);
      }
    }
  });

  it("enforces W011 strict https:// URL sanitization", () => {
    expect(sanitizeHttpsUrl("https://assets.coingecko.com/coins/images/4128/solana.png")).toBe(
      "https://assets.coingecko.com/coins/images/4128/solana.png",
    );
    expect(sanitizeHttpsUrl("  https://example.com/icon.svg  ")).toBe(
      "https://example.com/icon.svg",
    );
    expect(sanitizeHttpsUrl("http://assets.coingecko.com/solana.png")).toBeNull();
    expect(sanitizeHttpsUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeHttpsUrl("data:image/svg+xml,<svg/>")).toBeNull();
    expect(sanitizeHttpsUrl("//assets.coingecko.com/solana.png")).toBeNull();
    expect(sanitizeHttpsUrl("https://user:pass@example.com/logo.png")).toBeNull();
    expect(sanitizeHttpsUrl("https://example.com/\nfoo")).toBeNull();
    expect(sanitizeHttpsUrl("")).toBeNull();
    expect(sanitizeHttpsUrl(null)).toBeNull();
    expect(sanitizeHttpsUrl(undefined)).toBeNull();
  });
});

describe("domain/quant — clampAndRedistributeWeights", () => {
  const adversarialNavs = [
    25_001,
    33_333.33,
    148_590.38,
    333_333.33,
    28_845_549.4,
    99_999_999.99,
    300_000_000,
  ];

  it("enforces sum === 10000, tier2AllocCents <= 2_500_000, and cliffAllocCents === 0 across adversarial NAVs", () => {
    for (const navUsd of adversarialNavs) {
      // Test with single Tier-2 + Cliff + Unroutable + Tier-1 sleeves
      const singleTier2 = clampAndRedistributeWeights({
        analyzedNavUsd: navUsd,
        requestedWeights: [
          { mint: mintOf("SOL"), weightBps: 2500 },
          { mint: mintOf("USDY"), weightBps: 2000 },
          { mint: mintOf("SPYx"), weightBps: 1500 },
          { mint: mintOf("GLDx"), weightBps: 2000 },
          { mint: mintOf("PAXG"), weightBps: 1000 }, // Cliff
          { mint: mintOf("USTBC"), weightBps: 1000 }, // Unroutable (Spoof Risk)
        ],
      });

      expect(singleTier2.totalWeightBps).toBe(BPS_TOTAL);
      expect(singleTier2.tier2AllocCents).toBeLessThanOrEqual(TIER2_MAX_CENTS);
      expect(singleTier2.cliffAllocCents).toBe(0);
      expect(singleTier2.tier2TotalBps).toBeLessThanOrEqual(singleTier2.maxTier2Bps);

      const gldx = singleTier2.targets.find((t) => t.symbol === "GLDx")!;
      expect(gldx.allocCents).toBeLessThanOrEqual(TIER2_MAX_CENTS);
      expect(singleTier2.targets.find((t) => t.symbol === "PAXG")!.clampedBps).toBe(0);
      expect(singleTier2.targets.find((t) => t.symbol === "USTBC")!.clampedBps).toBe(0);

      // Test with DUAL Tier-2 sleeves (GLDx + XAUT0) to stress multi-sleeve rounding
      const dualTier2 = clampAndRedistributeWeights({
        analyzedNavUsd: navUsd,
        requestedWeights: [
          { mint: mintOf("SOL"), weightBps: 2000 },
          { mint: mintOf("syrupUSDC"), weightBps: 2000 },
          { mint: mintOf("NVDAx"), weightBps: 1000 },
          { mint: mintOf("GLDx"), weightBps: 2501 },
          { mint: mintOf("XAUT0"), weightBps: 2499 },
        ],
      });

      expect(dualTier2.totalWeightBps).toBe(BPS_TOTAL);
      expect(dualTier2.tier2AllocCents).toBeLessThanOrEqual(TIER2_MAX_CENTS);
      expect(dualTier2.cliffAllocCents).toBe(0);
      expect(dualTier2.tier2TotalBps).toBeLessThanOrEqual(dualTier2.maxTier2Bps);

      const sumDirect = dualTier2.targets.reduce((acc, t) => acc + t.clampedBps, 0);
      expect(sumDirect).toBe(BPS_TOTAL);

      // Validate that clamped output passes @trueliq/rebalance-machine Truth Gate
      const validated = Effect.runSync(
        buildValidatedPlan({
          targets: dualTier2.targets.map((t) => ({
            mint: t.mint,
            targetWeightBps: t.clampedBps,
            tier: t.tier,
            allocCents: t.allocCents,
          })),
          legs: [
            {
              inputMint: mintOf("SOL"),
              outputMint: mintOf("syrupUSDC"),
              amountAtomic: "1000000000",
              impactBps: 12,
            },
          ],
        }),
      );
      expect(validated.targetWeightSumBps).toBe(BPS_TOTAL);
      expect(validated.maxTier2AllocCents).toBeLessThanOrEqual(TIER2_MAX_CENTS);
      expect(validated.cliffAllocCents).toBe(0);
    }
  });

  it("falls back to syrupUSDC when user requests zero Tier-1 sleeves", () => {
    const result = clampAndRedistributeWeights({
      analyzedNavUsd: 100_000,
      requestedWeights: [
        { mint: mintOf("GLDx"), weightBps: 6000 },
        { mint: mintOf("PAXG"), weightBps: 4000 },
      ],
    });

    expect(result.totalWeightBps).toBe(BPS_TOTAL);
    expect(result.tier2AllocCents).toBeLessThanOrEqual(TIER2_MAX_CENTS);
    expect(result.cliffAllocCents).toBe(0);

    const gldx = result.targets.find((t) => t.symbol === "GLDx")!;
    const syrup = result.targets.find((t) => t.symbol === "syrupUSDC")!;
    expect(gldx.clampedBps).toBe(2500);
    expect(syrup.clampedBps).toBe(7500);
    expect(result.clampNotes.length).toBeGreaterThanOrEqual(3);
  });

  it("assigns Hamilton +1 bps remainder ticks exclusively to Tier-1 sleeves, never to capped Tier-2 sleeves", () => {
    // Three equal Tier-1 sleeves splitting freed bps (3333.33... each -> +1 tick goes to Tier-1, never GLDx)
    const result = clampAndRedistributeWeights({
      analyzedNavUsd: 148_590.38,
      requestedWeights: [
        { mint: mintOf("SOL"), weightBps: 2000 },
        { mint: mintOf("USDY"), weightBps: 2000 },
        { mint: mintOf("SPYx"), weightBps: 2000 },
        { mint: mintOf("GLDx"), weightBps: 4000 },
      ],
    });

    const gldx = result.targets.find((t) => t.symbol === "GLDx")!;
    expect(gldx.clampedBps).toBe(result.maxTier2Bps);
    expect(gldx.allocCents).toBeLessThanOrEqual(TIER2_MAX_CENTS);
    expect(result.totalWeightBps).toBe(BPS_TOTAL);

    const tier1Bps = result.targets
      .filter((t) => t.tier === "Tier1Core")
      .map((t) => t.clampedBps);
    expect(tier1Bps.reduce((a, b) => a + b, 0)).toBe(BPS_TOTAL - gldx.clampedBps);
    expect(Math.max(...tier1Bps) - Math.min(...tier1Bps)).toBeLessThanOrEqual(1);
  });
});

describe("domain/quant — runStressTest", () => {
  function generateDateLabels(days: number, startIso = "2025-01-01"): string[] {
    const dates: string[] = [];
    const start = new Date(`${startIso}T00:00:00Z`).getTime();
    for (let i = 0; i < days; i++) {
      const d = new Date(start + i * 86_400_000);
      dates.push(d.toISOString().slice(0, 10));
    }
    return dates;
  }

  it("keeps 365-day aligned overlap despite a 7-day-old user memecoin and accurately computes coverage & crash days", () => {
    const dates = generateDateLabels(365);
    const crashIndices = new Set([20, 45, 78, 110, 142, 180, 215, 250, 295, 330]);

    const solSeries: DailyPricePoint[] = [];
    const usdySeries: DailyPricePoint[] = [];
    const spyxSeries: DailyPricePoint[] = [];
    const gldxSeries: DailyPricePoint[] = [];
    const memeSeries: DailyPricePoint[] = [];

    let solPrice = 150;
    let usdyPrice = 1.0;
    let spyxPrice = 500;
    let gldxPrice = 250;
    let memePrice = 0.05;

    for (let i = 0; i < dates.length; i++) {
      const date = dates[i]!;
      if (i > 0) {
        const isCrash = crashIndices.has(i);
        const solRet = isCrash ? -0.12 - (i % 5) * 0.01 : ((i % 7) - 3) * 0.012 + 0.001;
        const usdyRet = 0.00012;
        const spyxRet = isCrash ? -0.015 : ((i % 5) - 2) * 0.004 + 0.0004;
        const gldxRet = isCrash ? 0.008 : ((i % 6) - 3) * 0.003 + 0.0003;

        solPrice *= 1 + solRet;
        usdyPrice *= 1 + usdyRet;
        spyxPrice *= 1 + spyxRet;
        gldxPrice *= 1 + gldxRet;
      }

      solSeries.push([date, solPrice]);
      usdySeries.push([date, usdyPrice]);
      spyxSeries.push([date, spyxPrice]);
      gldxSeries.push([date, gldxPrice]);

      // Young memecoin only has the final 7 calendar days of history
      if (i >= dates.length - 7) {
        if (i > dates.length - 7) {
          memePrice *= 1 + (i % 2 === 0 ? 0.08 : -0.05);
        }
        memeSeries.push([date, memePrice]);
      }
    }

    const youngMemeMint = "MemeYoung1111111111111111111111111111111111";

    const diagnosis = buildPortfolioDiagnosis({
      walletAddress: "WalletStress111111111111111111111111111111",
      solBalance: { lamports: 800n * 1_000_000_000n, priceUsd: 100 }, // $80,000 (80%)
      tokenBalances: [
        {
          mint: youngMemeMint,
          symbol: "NEWMEME",
          decimals: 6,
          balance: 400_000,
          balanceRaw: "400000000000",
          priceUsd: 0.05, // $20,000 (20%)
        },
      ],
      exitQuotes: {
        [mintOf("SOL")]: { status: "ok", outAmountUsd: 79_900, priceImpactBps: 12 },
        [youngMemeMint]: { status: "ok", outAmountUsd: 18_000, priceImpactBps: 1000 },
      },
    });

    const clamped = clampAndRedistributeWeights({
      analyzedNavUsd: diagnosis.analyzedNavUsd,
      requestedWeights: [
        { mint: mintOf("SOL"), weightBps: 3500 },
        { mint: mintOf("USDY"), weightBps: 3000 },
        { mint: mintOf("SPYx"), weightBps: 2000 },
        { mint: mintOf("GLDx"), weightBps: 1500 },
      ],
    });

    const stress = runStressTest({
      holdings: diagnosis.holdings,
      analyzedNavUsd: diagnosis.analyzedNavUsd,
      clampedTargets: clamped.targets,
      dailyPriceSeries: {
        [mintOf("SOL")]: solSeries,
        [mintOf("USDY")]: usdySeries,
        [mintOf("SPYx")]: spyxSeries,
        [mintOf("GLDx")]: gldxSeries,
        [youngMemeMint]: memeSeries,
      },
    });

    // Calendar stays strictly 365 days (364 return days), NEVER collapses to 7 days
    expect(stress.calendarDays).toBe(365);
    expect(stress.returnDays).toBe(364);
    expect(stress.equityCurve.length).toBe(365);
    expect(stress.equityCurve[0]!.beforeIndex).toBe(100);
    expect(stress.equityCurve[0]!.afterIndex).toBe(100);
    expect(stress.equityCurve[0]!.solIndex).toBe(100);

    // 358 days at 80% coverage + 6 days at 100% coverage = 80.33%
    expect(stress.historicalCoveragePct).toBeCloseTo(80.33, 1);

    // Worst-10 SOL crash days match the 10 injected crash days and target cushions losses
    expect(stress.worst10SolCrashDays.length).toBe(10);
    expect(stress.after.worst10SolCrashAvgPct).toBeGreaterThan(stress.before.worst10SolCrashAvgPct);
    expect(stress.after.annualizedVolPct).toBeLessThan(stress.before.annualizedVolPct);
    expect(stress.after.maxDrawdownPct).toBeGreaterThan(stress.before.maxDrawdownPct);
    expect(stress.before.maxDrawdownPct).toBeLessThan(0);
    expect(stress.after.maxDrawdownPct).toBeLessThan(0);
  });
});

describe("domain/valuation — buildPortfolioDiagnosis", () => {
  it("enforces SevereHaircut, Stranded, Unpriced, Dust, UnquotedTail, PositiveSpread, Stable, and EstimatedFallback rules", () => {
    const severeMint = "SevereMint111111111111111111111111111111111";
    const noRouteMint = "NoRouteMint11111111111111111111111111111111";
    const frozenMint = "FrozenMint111111111111111111111111111111111";
    const spreadMint = "SpreadMint111111111111111111111111111111111";
    const tailMint = "TailMint11111111111111111111111111111111111";
    const dustMint = "DustMint11111111111111111111111111111111111";
    const unpricedMint = "UnpricedMint1111111111111111111111111111111";

    const diagnosis = buildPortfolioDiagnosis({
      walletAddress: "WalletVal111111111111111111111111111111111",
      solBalance: { lamports: 100n * 1_000_000_000n, priceUsd: 100 }, // $10,000 (#1 non-stable)
      tokenBalances: [
        // Stablecoin >= $10 -> Analyzed at 1:1 par
        {
          mint: mintOf("USDC"),
          symbol: "USDC",
          decimals: 6,
          balance: 5_000,
          balanceRaw: "5000000000",
          priceUsd: 1.0,
        },
        // #2 non-stable: SevereHaircut (>= 50% impact), MUST keep positive executableValueUsd
        {
          mint: severeMint,
          symbol: "THIN",
          decimals: 6,
          balance: null, // test null balance computation from balanceRaw
          balanceRaw: "2000000000", // 2,000 tokens
          priceUsd: 2.0, // $4,000 spot
        },
        // #3 non-stable: NO_ROUTES -> Stranded
        {
          mint: noRouteMint,
          symbol: "NOROUTE",
          decimals: 6,
          balance: 1_000,
          balanceRaw: "1000000000",
          priceUsd: 3.0, // $3,000 spot
        },
        // #4 non-stable: Token-2022 Frozen -> Stranded even if a quote existed
        {
          mint: frozenMint,
          symbol: "FROZEN",
          decimals: 6,
          balance: 2_000,
          balanceRaw: "2000000000",
          priceUsd: 1.0, // $2,000 spot
        },
        // #5 non-stable: PositiveSpread (executable > spot) -> haircut clamped to 0
        {
          mint: spreadMint,
          symbol: "ARB",
          decimals: 6,
          balance: 1_000,
          balanceRaw: "1000000000",
          priceUsd: 1.0, // $1,000 spot
        },
        // #6 non-stable (>= $10) -> UnquotedTail, excluded from BOTH numerator & denominator
        {
          mint: tailMint,
          symbol: "TAIL6",
          decimals: 6,
          balance: 500,
          balanceRaw: "500000000",
          priceUsd: 1.0, // $500 spot
        },
        // Dust (< $10) -> excluded from Analyzed NAV
        {
          mint: dustMint,
          symbol: "DUST",
          decimals: 6,
          balance: 9.5,
          balanceRaw: "9500000",
          priceUsd: 1.0, // $9.50 spot
        },
        // Unpriced -> excluded from Analyzed NAV, NEVER 100% haircut
        {
          mint: unpricedMint,
          symbol: "SPAM",
          decimals: 6,
          balance: 1_000_000,
          balanceRaw: "1000000000000",
          priceUsd: null,
        },
      ],
      token2022Audits: {
        [frozenMint]: {
          tokenProgram: "token-2022",
          transferFeeBps: 0,
          defaultAccountStateFrozen: true,
          nonTransferable: false,
          scaledUiMultiplier: null,
        },
      },
      exitQuotes: {
        [mintOf("SOL")]: { status: "ok", outAmountUsd: 9_950, priceImpactBps: 50 },
        [severeMint]: { status: "ok", outAmountUsd: 1_400, priceImpactBps: 6500 },
        [noRouteMint]: { status: "no_route", errorCode: "NO_ROUTES" },
        [frozenMint]: { status: "ok", outAmountUsd: 1_990, priceImpactBps: 50 },
        [spreadMint]: { status: "ok", outAmountUsd: 1_050, priceImpactBps: 0 },
      },
    });

    const byMint = new Map(diagnosis.holdings.map((h) => [h.mint, h]));

    // SevereHaircut keeps real positive executableValueUsd ($1,400), NEVER zeroed
    const severe = byMint.get(severeMint)!;
    expect(severe.bucket).toBe("Analyzed");
    expect(severe.statusTag).toBe("SevereHaircut");
    expect(severe.balanceUi).toBe(2_000);
    expect(severe.executableValueUsd).toBe(1_400);
    expect(severe.haircutUsd).toBe(2_600);
    expect(severe.haircutBps).toBe(6_500);

    // Stranded strictly on NO_ROUTES and Frozen
    const noRoute = byMint.get(noRouteMint)!;
    expect(noRoute.statusTag).toBe("Stranded");
    expect(noRoute.executableValueUsd).toBe(0);
    expect(noRoute.haircutBps).toBe(10_000);

    const frozen = byMint.get(frozenMint)!;
    expect(frozen.statusTag).toBe("Stranded");
    expect(frozen.executableValueUsd).toBe(0);
    expect(frozen.haircutBps).toBe(10_000);

    // PositiveSpread clamps holding haircut to 0 bps
    const spread = byMint.get(spreadMint)!;
    expect(spread.statusTag).toBe("PositiveSpread");
    expect(spread.executableValueUsd).toBe(1_050);
    expect(spread.haircutUsd).toBe(0);
    expect(spread.haircutBps).toBe(0);

    // Stable at 1:1 par
    const usdc = byMint.get(mintOf("USDC"))!;
    expect(usdc.bucket).toBe("Analyzed");
    expect(usdc.statusTag).toBe("Stable");
    expect(usdc.quoteSource).toBe("stable_par");
    expect(usdc.executableValueUsd).toBe(5_000);
    expect(usdc.haircutBps).toBe(0);

    // UnquotedTail, Dust, Unpriced excluded from Analyzed NAV
    expect(byMint.get(tailMint)!.bucket).toBe("UnquotedTail");
    expect(byMint.get(dustMint)!.bucket).toBe("Dust");
    expect(byMint.get(unpricedMint)!.bucket).toBe("Unpriced");

    // Analyzed NAV = 10000 (SOL) + 5000 (USDC) + 4000 (THIN) + 3000 (NOROUTE) + 2000 (FROZEN) + 1000 (ARB) = 25000
    expect(diagnosis.analyzedNavUsd).toBe(25_000);
    // Executable NAV = 9950 + 5000 + 1400 + 0 + 0 + 1050 = 17400
    expect(diagnosis.executableNavUsd).toBe(17_400);
    expect(diagnosis.phantomHaircutUsd).toBe(7_600);
    expect(diagnosis.phantomHaircutBps).toBe(Math.round((7_600 / 25_000) * 10_000));
    expect(diagnosis.unquotedTailSpotUsd).toBe(500);
    expect(diagnosis.dustSpotUsd).toBe(9.5);
    expect(diagnosis.unpricedCount).toBe(1);
    expect(diagnosis.degradedQuotes).toBe(false);
    expect(diagnosis.attribution).toBe(COINGECKO_ATTRIBUTION);
  });

  it("clamps portfolio Phantom Haircut to 0 on PositiveSpread and marks Jupiter 429 fallback as EstimatedFallback (never Stranded)", () => {
    const scaledMint = "ScaledMint111111111111111111111111111111111";
    const nonTransMint = "NonTransMint1111111111111111111111111111111";

    // Pure PositiveSpread portfolio
    const positiveOnly = buildPortfolioDiagnosis({
      walletAddress: "WalletPos111111111111111111111111111111111",
      solBalance: { lamports: 10n * 1_000_000_000n, priceUsd: 100 }, // $1,000
      tokenBalances: [],
      exitQuotes: {
        [mintOf("SOL")]: { status: "ok", outAmountUsd: 1_020, priceImpactBps: 0 },
      },
    });
    expect(positiveOnly.phantomHaircutUsd).toBe(0);
    expect(positiveOnly.phantomHaircutBps).toBe(0);
    expect(positiveOnly.analyzedHoldings[0]!.statusTag).toBe("PositiveSpread");

    // EstimatedFallback on Jupiter 429 + Token-2022 scaledUiMultiplier + nonTransferable
    const degraded = buildPortfolioDiagnosis({
      walletAddress: "WalletDeg111111111111111111111111111111111",
      solBalance: { lamports: 0n, priceUsd: 100 },
      tokenBalances: [
        {
          mint: scaledMint,
          symbol: "SCALED",
          decimals: 6,
          balance: null,
          balanceRaw: "1000000000", // 1,000 raw units
          priceUsd: 2.0,
          poolLiquidityUsd: 100_000,
        },
        {
          mint: nonTransMint,
          symbol: "SOULBOUND",
          decimals: 6,
          balance: 500,
          balanceRaw: "500000000",
          priceUsd: 1.0,
        },
      ],
      token2022Audits: {
        [scaledMint]: {
          tokenProgram: "token-2022",
          transferFeeBps: 0,
          defaultAccountStateFrozen: false,
          nonTransferable: false,
          scaledUiMultiplier: 1.1, // 1,000 raw * 1.1 = 1,100 UI -> $2,200 spot
        },
        [nonTransMint]: {
          tokenProgram: "token-2022",
          transferFeeBps: 0,
          defaultAccountStateFrozen: false,
          nonTransferable: true,
          scaledUiMultiplier: null,
        },
      },
      exitQuotes: {
        [scaledMint]: { status: "error", errorCode: "HTTP_429" },
      },
    });

    const scaled = degraded.holdings.find((h) => h.mint === scaledMint)!;
    expect(scaled.balanceRaw).toBe(1_000_000_000n); // true raw units preserved for Jupiter
    expect(scaled.balanceUi).toBeCloseTo(1_100, 6);
    expect(scaled.spotValueUsd).toBeCloseTo(2_200, 6);
    expect(scaled.scaledUiMultiplier).toBe(1.1);
    expect(scaled.statusTag).toBe("EstimatedFallback");
    expect(scaled.executableValueUsd).toBeGreaterThan(2_000);
    expect(degraded.degradedQuotes).toBe(true);

    const soulbound = degraded.holdings.find((h) => h.mint === nonTransMint)!;
    expect(soulbound.statusTag).toBe("Stranded");
    expect(soulbound.executableValueUsd).toBe(0);
    expect(soulbound.haircutBps).toBe(10_000);
  });
});

describe("domain/planner — matchDirectBipartiteLegs & Audit Bundle", () => {
  it("caps legs at 4, preserves >= 0.05 SOL across multi-leg splits, and scales inputAmountRaw from executableUsd", () => {
    const haircutTokenMint = "HaircutToken111111111111111111111111111111";
    const severeMemecoinMint = "SevereMeme11111111111111111111111111111111";

    // SOL = 100 SOL @ $100 ($10,000 executable), a 2%-haircut liquid token ($4,000 spot -> $3,920 executable),
    // and a 50%-haircut SevereHaircut memecoin ($4,000 spot -> $2,000 executable, excluded from auto-sell by 250 bps gate)
    const diagnosis = buildPortfolioDiagnosis({
      walletAddress: "WalletPlan11111111111111111111111111111111",
      solBalance: { lamports: 100n * 1_000_000_000n, priceUsd: 100 },
      tokenBalances: [
        {
          mint: haircutTokenMint,
          symbol: "SLIP",
          decimals: 6,
          balance: 4_000,
          balanceRaw: "4000000000",
          priceUsd: 1.0, // $4,000 spot
        },
        {
          mint: severeMemecoinMint,
          symbol: "MEME",
          decimals: 6,
          balance: 4_000,
          balanceRaw: "4000000000",
          priceUsd: 1.0, // $4,000 spot
        },
      ],
      exitQuotes: {
        [mintOf("SOL")]: { status: "ok", outAmountUsd: 10_000, priceImpactBps: 0 },
        [haircutTokenMint]: { status: "ok", outAmountUsd: 3_920, priceImpactBps: 200 },
        [severeMemecoinMint]: { status: "ok", outAmountUsd: 2_000, priceImpactBps: 5000 },
      },
    });

    // 5 destination targets (0% SOL target so SOL wants to drain everything above 0.05 SOL gas reserve)
    const clamped = clampAndRedistributeWeights({
      analyzedNavUsd: diagnosis.analyzedNavUsd, // $14,000
      requestedWeights: [
        { mint: mintOf("syrupUSDC"), weightBps: 2500 },
        { mint: mintOf("USDY"), weightBps: 2500 },
        { mint: mintOf("SPYx"), weightBps: 2000 },
        { mint: mintOf("NVDAx"), weightBps: 1500 },
        { mint: mintOf("QQQx"), weightBps: 1500 },
      ],
    });

    const plan = matchDirectBipartiteLegs({
      holdings: diagnosis.holdings,
      clampedTargets: clamped.targets,
      analyzedNavUsd: diagnosis.analyzedNavUsd,
      mode: "watch",
    });

    expect(plan.legs.length).toBeLessThanOrEqual(MAX_LEGS);
    expect(plan.legs.length).toBe(4);
    expect(plan.preservedSolReserveUi).toBeGreaterThanOrEqual(SOL_GAS_RESERVE);

    // Verify SOL swapped lamports never breach 0.05 SOL reserve
    const solTotalSwapped = plan.legs
      .filter((l) => l.inputMint === mintOf("SOL"))
      .reduce((sum, l) => sum + BigInt(l.inputAmountRaw), 0n);
    const solInitial = 100n * 1_000_000_000n;
    expect(solInitial - solTotalSwapped).toBeGreaterThanOrEqual(SOL_GAS_RESERVE_LAMPORTS);

    // Specifically verify inputAmountRaw scaling on the 2%-haircut token when matched directly
    const singleSourcePlan = matchDirectBipartiteLegs({
      holdings: [diagnosis.holdings.find((h) => h.mint === haircutTokenMint)!],
      clampedTargets: clampAndRedistributeWeights({
        analyzedNavUsd: 4_000,
        requestedWeights: [{ mint: mintOf("USDY"), weightBps: 10_000 }],
      }).targets,
      analyzedNavUsd: 4_000,
      mode: "watch",
    });

    expect(singleSourcePlan.legs.length).toBe(1);
    // legUsd = $3,920 (= 100% of executableValueUsd), so inputAmountRaw MUST be ALL 4,000,000,000 raw units
    // (NOT 3,920 / $1.00 spot = 3,920,000,000!)
    expect(singleSourcePlan.legs[0]!.inputAmountRaw).toBe("4000000000");

    // Verify SevereHaircut (> 250 bps exit impact) memecoins are held aside and excluded from auto-sell legs
    const severeOnlyPlan = matchDirectBipartiteLegs({
      holdings: [diagnosis.holdings.find((h) => h.mint === severeMemecoinMint)!],
      clampedTargets: clampAndRedistributeWeights({
        analyzedNavUsd: 4_000,
        requestedWeights: [{ mint: mintOf("USDY"), weightBps: 10_000 }],
      }).targets,
      analyzedNavUsd: 4_000,
      mode: "watch",
    });
    expect(severeOnlyPlan.legs.length).toBe(0);
  });

  it("enforces $25 Watch Mode vs $5 Connected Wallet floor, allows SOL/USDC destinations, and enforces $25k post-trade Tier-2 cap", () => {
    // 1. Floor test: $15 excess/deficit
    const smallDiagnosis = buildPortfolioDiagnosis({
      walletAddress: "WalletFloor1111111111111111111111111111111",
      solBalance: { lamports: 1n * 1_000_000_000n, priceUsd: 100 }, // $100 SOL
      tokenBalances: [
        {
          mint: mintOf("USDC"),
          symbol: "USDC",
          decimals: 6,
          balance: 100,
          balanceRaw: "100000000",
          priceUsd: 1.0, // $100 USDC
        },
      ],
      exitQuotes: {
        [mintOf("SOL")]: { status: "ok", outAmountUsd: 100, priceImpactBps: 0 },
      },
    });

    // Target: 57.5% SOL ($115), 42.5% USDC ($85) -> $15 excess USDC -> $15 deficit SOL
    const floorTargets = clampAndRedistributeWeights({
      analyzedNavUsd: 200,
      requestedWeights: [
        { mint: mintOf("SOL"), weightBps: 5750 },
        { mint: mintOf("USDC"), weightBps: 4250 },
      ],
    }).targets;

    const watchPlan = matchDirectBipartiteLegs({
      holdings: smallDiagnosis.holdings,
      clampedTargets: floorTargets,
      analyzedNavUsd: 200,
      mode: "watch",
    });
    expect(watchPlan.legs.length).toBe(0);

    const connectedPlan = matchDirectBipartiteLegs({
      holdings: smallDiagnosis.holdings,
      clampedTargets: floorTargets,
      analyzedNavUsd: 200,
      mode: "connected",
    });
    expect(connectedPlan.legs.length).toBe(1);
    expect(connectedPlan.legs[0]!.inputMint).toBe(mintOf("USDC"));
    expect(connectedPlan.legs[0]!.outputMint).toBe(mintOf("SOL"));
    expect(connectedPlan.legs[0]!.legUsd).toBe(15);

    // 2. Underweight USDC destination + existing Tier-2 ($22,000 GLDx already held -> max +$3,000 buy!)
    const tier2Diagnosis = buildPortfolioDiagnosis({
      walletAddress: "WalletTier21111111111111111111111111111111",
      solBalance: { lamports: 1_000n * 1_000_000_000n, priceUsd: 100 }, // $100,000 SOL
      tokenBalances: [
        {
          mint: mintOf("GLDx"),
          symbol: "GLDx",
          decimals: 6,
          balance: 88,
          balanceRaw: "88000000",
          priceUsd: 250, // $22,000 already held in Tier-2 GLDx
        },
      ],
      exitQuotes: {
        [mintOf("SOL")]: { status: "ok", outAmountUsd: 100_000, priceImpactBps: 0 },
        [mintOf("GLDx")]: { status: "ok", outAmountUsd: 22_000, priceImpactBps: 0 },
      },
    });

    // Even if someone passes an aggressive target wanting $30k GLDx, planner enforces $25k post-trade cap!
    const aggressiveTargets = [
      {
        mint: mintOf("SOL"),
        symbol: "SOL",
        tier: "Tier1Core" as const,
        requestedBps: 4000,
        clampedBps: 4000,
        allocCents: 4_880_000,
        targetUsd: 48_800,
        wasClamped: false,
      },
      {
        mint: mintOf("USDC"),
        symbol: "USDC",
        tier: "Tier1Core" as const,
        requestedBps: 3500,
        clampedBps: 3500,
        allocCents: 4_270_000,
        targetUsd: 42_700,
        wasClamped: false,
      },
      {
        mint: mintOf("GLDx"),
        symbol: "GLDx",
        tier: "Tier2Capped" as const,
        requestedBps: 2500,
        clampedBps: 2500,
        allocCents: 3_050_000,
        targetUsd: 30_500,
        wasClamped: false,
      },
    ];

    const tier2Plan = matchDirectBipartiteLegs({
      holdings: tier2Diagnosis.holdings,
      clampedTargets: aggressiveTargets,
      analyzedNavUsd: 122_000,
      mode: "watch",
    });

    const gldxLeg = tier2Plan.legs.find((l) => l.outputMint === mintOf("GLDx"))!;
    const usdcLeg = tier2Plan.legs.find((l) => l.outputMint === mintOf("USDC"))!;
    expect(usdcLeg).toBeDefined();
    expect(usdcLeg.legUsd).toBeCloseTo(42_700, 1);
    expect(gldxLeg).toBeDefined();
    expect(gldxLeg.legUsd).toBeLessThanOrEqual(3_000);
    expect(tier2Plan.projectedTier2Usd).toBeLessThanOrEqual(TIER2_MAX_USD);
    expect(tier2Plan.projectedPostPlanAllocation).not.toBe(tier2Plan.targetAllocation);
  });

  it("plans bounded <=$100k Tier-1 and <=$25k Tier-2 tranches for mega-whale wallets whose full-balance SOL exit exceeds 250 bps", () => {
    const solLamports = 357_122_169_826_376n; // ~357,122.17 SOL @ $61.21 = ~$21.86M spot
    const solPrice = 61.213484;
    const bonkMint = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";

    const diagnosis = buildPortfolioDiagnosis({
      walletAddress: "GBrURzmtWujJRTA3Bkvo7ZgWuZYLMMwPCwre7BejJXnK",
      solBalance: { lamports: solLamports, priceUsd: solPrice },
      tokenBalances: [
        {
          mint: bonkMint,
          symbol: "Bonk",
          decimals: 5,
          balance: 986_434_345_526.57,
          balanceRaw: "98643434552657010",
          priceUsd: 0.000002,
        },
      ],
      exitQuotes: {
        // Full-wallet $21.86M SOL dump moves the market (2,894 bps), while $100k tranches execute cleanly
        [mintOf("SOL")]: { status: "ok", outAmountUsd: 15_534_000, priceImpactBps: 2894 },
        [bonkMint]: { status: "ok", outAmountUsd: 1_200_000, priceImpactBps: 3800 },
      },
    });

    const clamped = clampAndRedistributeWeights({
      analyzedNavUsd: diagnosis.analyzedNavUsd,
      requestedWeights: [
        { mint: mintOf("SOL"), weightBps: 3500 },
        { mint: mintOf("USDY"), weightBps: 3000 },
        { mint: mintOf("SPYx"), weightBps: 2000 },
        { mint: mintOf("GLDx"), weightBps: 1500 },
      ],
    });

    const plan = matchDirectBipartiteLegs({
      holdings: diagnosis.holdings,
      clampedTargets: clamped.targets,
      analyzedNavUsd: diagnosis.analyzedNavUsd,
      mode: "watch",
    });

    // Must produce 3 diverse legs (SOL -> USDY, SOL -> SPYx, SOL -> GLDx) and NEVER return 0 legs
    expect(plan.legs.length).toBe(3);
    expect(plan.legs.every((l) => l.inputMint === mintOf("SOL"))).toBe(true);
    const byOut = new Map(plan.legs.map((l) => [l.outputSymbol, l] as const));
    expect(byOut.get("USDY")?.legUsd).toBe(100_000);
    expect(byOut.get("SPYx")?.legUsd).toBe(100_000);
    expect(byOut.get("GLDx")?.legUsd).toBeLessThanOrEqual(25_000);
    expect(byOut.get("GLDx")?.legUsd).toBeGreaterThan(20_000);

    // Input SOL for $100k tranche must be sized from spot price (~1,633.6 SOL), NOT inflated by 28.9% dump haircut (~2,299 SOL)
    const usdyLegSol = Number(byOut.get("USDY")!.inputAmountRaw) / 1e9;
    expect(usdyLegSol).toBeGreaterThan(1600);
    expect(usdyLegSol).toBeLessThan(1670);
    expect(plan.preservedSolReserveUi).toBeGreaterThanOrEqual(SOL_GAS_RESERVE);
  });

  it("never sells Stranded holdings or breaches 0.05 SOL reserve when SOL balance is below 0.05 SOL", () => {
    const strandedMint = "StrandedMint1111111111111111111111111111111";
    const diagnosis = buildPortfolioDiagnosis({
      walletAddress: "WalletGuard1111111111111111111111111111111",
      solBalance: { lamports: 40_000_000n, priceUsd: 200 }, // 0.04 SOL (< 0.05 reserve) = $8 (Dust)
      tokenBalances: [
        {
          mint: strandedMint,
          symbol: "LOCKED",
          decimals: 6,
          balance: 10_000,
          balanceRaw: "10000000000",
          priceUsd: 1.0,
        },
        {
          mint: mintOf("USDC"),
          symbol: "USDC",
          decimals: 6,
          balance: 1_000,
          balanceRaw: "1000000000",
          priceUsd: 1.0,
        },
      ],
      exitQuotes: {
        [strandedMint]: { status: "no_route", errorCode: "NO_ROUTES" },
      },
    });

    const targets = clampAndRedistributeWeights({
      analyzedNavUsd: diagnosis.analyzedNavUsd,
      requestedWeights: [{ mint: mintOf("USDY"), weightBps: 10_000 }],
    }).targets;

    const plan = matchDirectBipartiteLegs({
      holdings: diagnosis.holdings,
      clampedTargets: targets,
      analyzedNavUsd: diagnosis.analyzedNavUsd,
      mode: "connected",
    });

    expect(plan.legs.some((l) => l.inputMint === strandedMint)).toBe(false);
    expect(plan.legs.some((l) => l.inputMint === mintOf("SOL"))).toBe(false);
    expect(plan.legs.length).toBe(1);
    expect(plan.legs[0]!.inputMint).toBe(mintOf("USDC"));
    expect(plan.notes.some((n) => n.includes("Stranded"))).toBe(true);
  });

  it("builds verifiable Audit Bundle JSON and deterministic Markdown containing CoinGecko attribution", () => {
    const diagnosis = buildPortfolioDiagnosis({
      walletAddress: "86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY",
      solBalance: { lamports: 500n * 1_000_000_000n, priceUsd: 150 },
      tokenBalances: [
        {
          mint: mintOf("USDC"),
          symbol: "USDC",
          decimals: 6,
          balance: 25_000,
          balanceRaw: "25000000000",
          priceUsd: 1.0,
        },
      ],
      exitQuotes: {
        [mintOf("SOL")]: { status: "ok", outAmountUsd: 74_850, priceImpactBps: 20 },
      },
    });

    const bundle = buildAuditBundle({
      generatedAt: "2026-12-07T07:30:00Z",
      walletAddress: diagnosis.walletAddress,
      mode: "watch",
      diagnosis,
      stressTest: {
        calendarDays: 365,
        returnDays: 364,
        startDate: "2025-12-08",
        endDate: "2026-12-07",
        historicalCoveragePct: 92.5,
        before: {
          annualizedVolPct: 68.4,
          maxDrawdownPct: -48.2,
          totalReturnPct: 14.5,
          worst10SolCrashAvgPct: -11.3,
        },
        after: {
          annualizedVolPct: 26.1,
          maxDrawdownPct: -18.7,
          totalReturnPct: 19.2,
          worst10SolCrashAvgPct: -3.9,
        },
        sol: {
          annualizedVolPct: 78.2,
          maxDrawdownPct: -55.0,
          totalReturnPct: 12.0,
          worst10SolCrashAvgPct: -13.4,
        },
        worst10SolCrashDays: [],
        equityCurve: [],
      },
      planHash: 123456789,
      machineState: {
        phase: "Settled",
        planHash: 123456789,
        totalLegs: 1,
        settledLegs: 1,
        failedLegs: 0,
      },
      legs: [
        {
          legIndex: 0,
          inputMint: mintOf("SOL"),
          inputSymbol: "SOL",
          outputMint: mintOf("USDY"),
          outputSymbol: "USDY",
          outputTier: "Tier1Core",
          legUsd: 30_000,
          inputAmountRaw: "200000000000",
          effectiveImpactBps: 18,
          status: "settled",
        },
      ],
      simulation: {
        status: "passed",
        simulatedAt: "2026-12-07T07:29:55Z",
        legsSimulated: 1,
        totalComputeUnits: 210_000,
        estimatedFeeLamports: "15000",
      },
      verifiedSignatures: ["5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d"],
    });

    expect(bundle.schemaVersion).toBe("1.0.0");
    expect(bundle.attribution).toBe(COINGECKO_ATTRIBUTION);
    expect(bundle.valuationSummary.analyzedNavUsd).toBe(100_000);
    expect(bundle.valuationSummary.executableNavUsd).toBe(99_850);
    expect(bundle.valuationSummary.phantomHaircutUsd).toBe(150);
    expect(bundle.stressTestSummary?.historicalCoveragePct).toBe(92.5);
    expect(bundle.verifiedSignatures).toHaveLength(1);

    const md1 = formatAuditBundleMarkdown(bundle);
    const md2 = formatAuditBundleMarkdown(bundle);
    expect(md1).toBe(md2);
    expect(md1).toContain("Data by CoinGecko API");
    expect(md1).toContain("# TrueLiq Audit Bundle");
    expect(md1).toContain("Analyzed NAV");
    expect(md1).toContain("Phantom Haircut");
    expect(md1).toContain("Historical Coverage");
    expect(md1).toContain("Worst-10 SOL Crash Days Avg");
    expect(md1).toContain("5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d");
    expect(md1).toContain("USDY");
  });
});
