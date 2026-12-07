import {
  BASE_ASSETS,
  BPS_TOTAL,
  COINGECKO_ATTRIBUTION,
  DEFAULT_SYMBOL_BY_MINT,
  DUST_THRESHOLD_USD,
  SEVERE_HAIRCUT_IMPACT_BPS,
  STABLECOIN_MINTS,
  TOP_QUOTED_NON_STABLES,
  sanitizeHttpsUrl,
} from "./presets.ts";

export type HoldingBucket = "Analyzed" | "UnquotedTail" | "Dust" | "Unpriced";

export type HoldingStatusTag =
  | "Quoted"
  | "PositiveSpread"
  | "SevereHaircut"
  | "Stranded"
  | "EstimatedFallback"
  | "Stable"
  | "UnquotedTail"
  | "Dust"
  | "Unpriced";

export type QuoteSource =
  | "jupiter_live"
  | "jupiter_no_route"
  | "token2022_restricted"
  | "pool_fallback"
  | "stable_par"
  | "not_quoted";

export interface RawTokenBalanceInput {
  readonly mint: string;
  readonly symbol?: string | null;
  readonly name?: string | null;
  readonly logoUrl?: string | null;
  readonly decimals: number;
  readonly balance?: number | string | null;
  readonly balanceRaw?: string | bigint | number | null;
  readonly priceUsd?: number | null;
  readonly coinId?: string | null;
  readonly poolLiquidityUsd?: number | null;
}

export interface SolBalanceInput {
  readonly lamports: string | bigint | number;
  readonly priceUsd: number | null;
  readonly logoUrl?: string | null;
}

export interface Token2022AuditInfo {
  readonly tokenProgram: string;
  readonly transferFeeBps: number;
  readonly maxTransferFeeRaw?: string | null;
  readonly defaultAccountStateFrozen: boolean;
  readonly nonTransferable: boolean;
  readonly permanentDelegate?: boolean;
  readonly scaledUiMultiplier: number | null;
}

export interface ExitQuoteInput {
  readonly status: "ok" | "no_route" | "error";
  readonly outAmountRaw?: string | bigint | null;
  readonly outAmountUsd?: number | null;
  readonly priceImpactBps?: number | null;
  readonly isEstimatedFallback?: boolean;
  readonly routeLabels?: ReadonlyArray<string>;
  readonly errorCode?: string | null;
}

export interface BuildPortfolioDiagnosisInput {
  readonly walletAddress: string;
  readonly solBalance: SolBalanceInput;
  readonly tokenBalances: ReadonlyArray<RawTokenBalanceInput>;
  readonly token2022Audits?: Readonly<Record<string, Token2022AuditInfo>>;
  readonly exitQuotes?: Readonly<Record<string, ExitQuoteInput>>;
  readonly asOf?: string;
}

export interface ValuedHolding {
  readonly mint: string;
  readonly symbol: string;
  readonly name: string;
  readonly logoUrl: string | null;
  readonly coinId: string | null;
  readonly decimals: number;
  readonly balanceRaw: bigint;
  readonly balanceUi: number;
  readonly scaledUiMultiplier: number | null;
  readonly priceUsd: number | null;
  readonly spotValueUsd: number | null;
  readonly executableValueUsd: number | null;
  readonly haircutUsd: number | null;
  readonly haircutBps: number | null;
  readonly priceImpactBps: number | null;
  readonly bucket: HoldingBucket;
  readonly statusTag: HoldingStatusTag;
  readonly quoteSource: QuoteSource;
  readonly isStablecoin: boolean;
  readonly token2022Audit: Token2022AuditInfo | null;
  readonly routeLabels: ReadonlyArray<string>;
}

export interface PortfolioDiagnosis {
  readonly walletAddress: string;
  readonly asOf: string | null;
  readonly attribution: typeof COINGECKO_ATTRIBUTION;
  readonly analyzedNavUsd: number;
  readonly executableNavUsd: number;
  readonly phantomHaircutUsd: number;
  readonly phantomHaircutBps: number;
  readonly unquotedTailSpotUsd: number;
  readonly dustSpotUsd: number;
  readonly unpricedCount: number;
  readonly strandedSpotUsd: number;
  readonly degradedQuotes: boolean;
  readonly holdings: ReadonlyArray<ValuedHolding>;
  readonly analyzedHoldings: ReadonlyArray<ValuedHolding>;
  readonly unquotedTailHoldings: ReadonlyArray<ValuedHolding>;
  readonly dustHoldings: ReadonlyArray<ValuedHolding>;
  readonly unpricedHoldings: ReadonlyArray<ValuedHolding>;
}

const USDC_DIVISOR = 1_000_000;

function parseBigIntSafe(value: string | bigint | number | null | undefined): bigint | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "bigint") {
    return value >= 0n ? value : 0n;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) {
      return 0n;
    }
    return BigInt(Math.floor(value));
  }
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  return BigInt(trimmed);
}

function parseFiniteNonNegative(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num) || num < 0) {
    return null;
  }
  return num;
}

function parsePositivePrice(priceUsd: number | null | undefined): number | null {
  if (priceUsd === null || priceUsd === undefined || !Number.isFinite(priceUsd) || priceUsd <= 0) {
    return null;
  }
  return priceUsd;
}

function sanitizeMultiplier(multiplier: number | null | undefined): number | null {
  if (
    multiplier === null ||
    multiplier === undefined ||
    !Number.isFinite(multiplier) ||
    multiplier <= 0
  ) {
    return null;
  }
  return multiplier;
}

interface NormalizedHoldingDraft {
  readonly mint: string;
  readonly symbol: string;
  readonly name: string;
  readonly logoUrl: string | null;
  readonly coinId: string | null;
  readonly decimals: number;
  readonly balanceRaw: bigint;
  readonly balanceUi: number;
  readonly scaledUiMultiplier: number | null;
  readonly priceUsd: number | null;
  readonly spotValueUsd: number | null;
  readonly isStablecoin: boolean;
  readonly poolLiquidityUsd: number | null;
  readonly token2022Audit: Token2022AuditInfo | null;
}

function normalizeDraft(
  input: RawTokenBalanceInput,
  audit: Token2022AuditInfo | null,
): NormalizedHoldingDraft | null {
  const mint = input.mint.trim();
  if (mint.length === 0) {
    return null;
  }
  const decimals = Number.isInteger(input.decimals) && input.decimals >= 0 ? input.decimals : 0;
  const scale = 10 ** decimals;
  const scaledUiMultiplier = sanitizeMultiplier(audit?.scaledUiMultiplier);
  const effectiveMultiplier = scaledUiMultiplier ?? 1;

  const parsedRaw = parseBigIntSafe(input.balanceRaw);
  const parsedBalance = parseFiniteNonNegative(input.balance);

  let balanceRaw: bigint;
  let balanceUi: number;

  if (parsedBalance !== null) {
    // CoinGecko /balances already returns UI amounts for known tokens (including scaled UI tokens).
    // Preserve true raw units for Jupiter whenever balanceRaw is provided.
    balanceUi = parsedBalance;
    if (parsedRaw !== null) {
      balanceRaw = parsedRaw;
    } else {
      const unscaledUi = effectiveMultiplier !== 1 ? balanceUi / effectiveMultiplier : balanceUi;
      balanceRaw = BigInt(Math.max(0, Math.round(unscaledUi * scale)));
    }
  } else if (parsedRaw !== null) {
    balanceRaw = parsedRaw;
    const unscaledUi = Number(balanceRaw) / scale;
    balanceUi = effectiveMultiplier !== 1 ? unscaledUi * effectiveMultiplier : unscaledUi;
  } else {
    return null;
  }

  if (balanceRaw <= 0n && balanceUi <= 0) {
    return null;
  }

  const priceUsd = parsePositivePrice(input.priceUsd);
  const spotValueUsd = priceUsd !== null ? balanceUi * priceUsd : null;

  const fallbackSymbol = DEFAULT_SYMBOL_BY_MINT[mint] ?? mint.slice(0, 6);
  const symbol = input.symbol && input.symbol.trim().length > 0 ? input.symbol.trim() : fallbackSymbol;
  const name = input.name && input.name.trim().length > 0 ? input.name.trim() : symbol;
  const poolLiquidityUsd =
    input.poolLiquidityUsd !== null &&
    input.poolLiquidityUsd !== undefined &&
    Number.isFinite(input.poolLiquidityUsd) &&
    input.poolLiquidityUsd > 0
      ? input.poolLiquidityUsd
      : null;

  return {
    mint,
    symbol,
    name,
    logoUrl: sanitizeHttpsUrl(input.logoUrl),
    coinId: input.coinId ?? null,
    decimals,
    balanceRaw,
    balanceUi,
    scaledUiMultiplier,
    priceUsd,
    spotValueUsd,
    isStablecoin: STABLECOIN_MINTS.has(mint),
    poolLiquidityUsd,
    token2022Audit: audit,
  };
}

function resolveQuoteUsd(quote: ExitQuoteInput): number | null {
  if (
    quote.outAmountUsd !== null &&
    quote.outAmountUsd !== undefined &&
    Number.isFinite(quote.outAmountUsd) &&
    quote.outAmountUsd >= 0
  ) {
    return quote.outAmountUsd;
  }
  const raw = parseBigIntSafe(quote.outAmountRaw);
  if (raw !== null) {
    return Number(raw) / USDC_DIVISOR;
  }
  return null;
}

function estimateFallbackProceedsUsd(
  spotValueUsd: number,
  poolLiquidityUsd: number | null,
  quote: ExitQuoteInput | undefined,
): number {
  if (quote !== undefined) {
    const quotedFallback = resolveQuoteUsd(quote);
    if (quotedFallback !== null) {
      return Math.max(0, quotedFallback);
    }
  }
  if (poolLiquidityUsd !== null && poolLiquidityUsd > 0) {
    // Conservative constant-product pool estimate when Jupiter is unavailable.
    return spotValueUsd * (poolLiquidityUsd / (poolLiquidityUsd + 2 * spotValueUsd));
  }
  return spotValueUsd;
}

function computeHaircutBps(spotValueUsd: number, haircutUsd: number): number {
  if (spotValueUsd <= 0 || haircutUsd <= 0) {
    return 0;
  }
  return Math.min(BPS_TOTAL, Math.max(0, Math.round((haircutUsd / spotValueUsd) * BPS_TOTAL)));
}

function sortBySpotDescThenMint(
  a: { readonly spotValueUsd: number | null; readonly mint: string },
  b: { readonly spotValueUsd: number | null; readonly mint: string },
): number {
  const diff = (b.spotValueUsd ?? -1) - (a.spotValueUsd ?? -1);
  if (diff !== 0) {
    return diff;
  }
  return a.mint.localeCompare(b.mint);
}

/**
 * Pure portfolio liquidity diagnosis applying TrueLiq's locked Q2 valuation rules.
 */
export function buildPortfolioDiagnosis(input: BuildPortfolioDiagnosisInput): PortfolioDiagnosis {
  const audits = input.token2022Audits ?? {};
  const exitQuotes = input.exitQuotes ?? {};

  const draftsByMint = new Map<string, NormalizedHoldingDraft>();

  const addOrMergeDraft = (draft: NormalizedHoldingDraft | null) => {
    if (draft === null) {
      return;
    }
    const existing = draftsByMint.get(draft.mint);
    if (existing === undefined) {
      draftsByMint.set(draft.mint, draft);
      return;
    }
    const mergedRaw = existing.balanceRaw + draft.balanceRaw;
    const mergedUi = existing.balanceUi + draft.balanceUi;
    const mergedPrice = existing.priceUsd ?? draft.priceUsd;
    draftsByMint.set(draft.mint, {
      ...existing,
      logoUrl: existing.logoUrl ?? draft.logoUrl,
      coinId: existing.coinId ?? draft.coinId,
      balanceRaw: mergedRaw,
      balanceUi: mergedUi,
      priceUsd: mergedPrice,
      spotValueUsd: mergedPrice !== null ? mergedUi * mergedPrice : null,
      poolLiquidityUsd: existing.poolLiquidityUsd ?? draft.poolLiquidityUsd,
      token2022Audit: existing.token2022Audit ?? draft.token2022Audit,
      scaledUiMultiplier: existing.scaledUiMultiplier ?? draft.scaledUiMultiplier,
    });
  };

  // Native SOL balance
  const solLamports = parseBigIntSafe(input.solBalance.lamports) ?? 0n;
  if (solLamports > 0n) {
    addOrMergeDraft(
      normalizeDraft(
        {
          mint: BASE_ASSETS.SOL.mint,
          symbol: BASE_ASSETS.SOL.symbol,
          name: BASE_ASSETS.SOL.name,
          logoUrl: input.solBalance.logoUrl,
          decimals: BASE_ASSETS.SOL.decimals,
          balanceRaw: solLamports,
          balance: Number(solLamports) / 10 ** BASE_ASSETS.SOL.decimals,
          priceUsd: input.solBalance.priceUsd,
          coinId: BASE_ASSETS.SOL.coinId,
        },
        audits[BASE_ASSETS.SOL.mint] ?? null,
      ),
    );
  }

  // SPL / Token-2022 balances
  for (const rawToken of input.tokenBalances) {
    addOrMergeDraft(normalizeDraft(rawToken, audits[rawToken.mint] ?? null));
  }

  const unpricedHoldings: ValuedHolding[] = [];
  const dustHoldings: ValuedHolding[] = [];
  const stableCandidates: NormalizedHoldingDraft[] = [];
  const nonStableCandidates: NormalizedHoldingDraft[] = [];

  for (const draft of draftsByMint.values()) {
    if (draft.priceUsd === null || draft.spotValueUsd === null) {
      unpricedHoldings.push({
        mint: draft.mint,
        symbol: draft.symbol,
        name: draft.name,
        logoUrl: draft.logoUrl,
        coinId: draft.coinId,
        decimals: draft.decimals,
        balanceRaw: draft.balanceRaw,
        balanceUi: draft.balanceUi,
        scaledUiMultiplier: draft.scaledUiMultiplier,
        priceUsd: null,
        spotValueUsd: null,
        executableValueUsd: null,
        haircutUsd: null,
        haircutBps: null,
        priceImpactBps: null,
        bucket: "Unpriced",
        statusTag: "Unpriced",
        quoteSource: "not_quoted",
        isStablecoin: draft.isStablecoin,
        token2022Audit: draft.token2022Audit,
        routeLabels: [],
      });
      continue;
    }

    if (draft.spotValueUsd < DUST_THRESHOLD_USD) {
      dustHoldings.push({
        mint: draft.mint,
        symbol: draft.symbol,
        name: draft.name,
        logoUrl: draft.logoUrl,
        coinId: draft.coinId,
        decimals: draft.decimals,
        balanceRaw: draft.balanceRaw,
        balanceUi: draft.balanceUi,
        scaledUiMultiplier: draft.scaledUiMultiplier,
        priceUsd: draft.priceUsd,
        spotValueUsd: draft.spotValueUsd,
        executableValueUsd: null,
        haircutUsd: null,
        haircutBps: null,
        priceImpactBps: null,
        bucket: "Dust",
        statusTag: "Dust",
        quoteSource: "not_quoted",
        isStablecoin: draft.isStablecoin,
        token2022Audit: draft.token2022Audit,
        routeLabels: [],
      });
      continue;
    }

    if (draft.isStablecoin) {
      stableCandidates.push(draft);
    } else {
      nonStableCandidates.push(draft);
    }
  }

  nonStableCandidates.sort(sortBySpotDescThenMint);
  const topNonStables = nonStableCandidates.slice(0, TOP_QUOTED_NON_STABLES);
  const tailNonStables = nonStableCandidates.slice(TOP_QUOTED_NON_STABLES);

  const analyzedHoldings: ValuedHolding[] = [];
  let degradedQuotes = false;

  // Evaluate stablecoins >= $10 at 1:1 par (unless Token-2022 restricted)
  for (const draft of stableCandidates) {
    const spotValueUsd = draft.spotValueUsd!;
    const restricted =
      draft.token2022Audit?.defaultAccountStateFrozen === true ||
      draft.token2022Audit?.nonTransferable === true;

    if (restricted) {
      analyzedHoldings.push({
        mint: draft.mint,
        symbol: draft.symbol,
        name: draft.name,
        logoUrl: draft.logoUrl,
        coinId: draft.coinId,
        decimals: draft.decimals,
        balanceRaw: draft.balanceRaw,
        balanceUi: draft.balanceUi,
        scaledUiMultiplier: draft.scaledUiMultiplier,
        priceUsd: draft.priceUsd,
        spotValueUsd,
        executableValueUsd: 0,
        haircutUsd: spotValueUsd,
        haircutBps: BPS_TOTAL,
        priceImpactBps: BPS_TOTAL,
        bucket: "Analyzed",
        statusTag: "Stranded",
        quoteSource: "token2022_restricted",
        isStablecoin: true,
        token2022Audit: draft.token2022Audit,
        routeLabels: [],
      });
      continue;
    }

    analyzedHoldings.push({
      mint: draft.mint,
      symbol: draft.symbol,
      name: draft.name,
      logoUrl: draft.logoUrl,
      coinId: draft.coinId,
      decimals: draft.decimals,
      balanceRaw: draft.balanceRaw,
      balanceUi: draft.balanceUi,
      scaledUiMultiplier: draft.scaledUiMultiplier,
      priceUsd: draft.priceUsd,
      spotValueUsd,
      executableValueUsd: spotValueUsd,
      haircutUsd: 0,
      haircutBps: 0,
      priceImpactBps: 0,
      bucket: "Analyzed",
      statusTag: "Stable",
      quoteSource: "stable_par",
      isStablecoin: true,
      token2022Audit: draft.token2022Audit,
      routeLabels: [],
    });
  }

  // Evaluate top 5 non-stable priced holdings >= $10
  for (const draft of topNonStables) {
    const spotValueUsd = draft.spotValueUsd!;
    const restricted =
      draft.token2022Audit?.defaultAccountStateFrozen === true ||
      draft.token2022Audit?.nonTransferable === true;

    if (restricted) {
      analyzedHoldings.push({
        mint: draft.mint,
        symbol: draft.symbol,
        name: draft.name,
        logoUrl: draft.logoUrl,
        coinId: draft.coinId,
        decimals: draft.decimals,
        balanceRaw: draft.balanceRaw,
        balanceUi: draft.balanceUi,
        scaledUiMultiplier: draft.scaledUiMultiplier,
        priceUsd: draft.priceUsd,
        spotValueUsd,
        executableValueUsd: 0,
        haircutUsd: spotValueUsd,
        haircutBps: BPS_TOTAL,
        priceImpactBps: BPS_TOTAL,
        bucket: "Analyzed",
        statusTag: "Stranded",
        quoteSource: "token2022_restricted",
        isStablecoin: false,
        token2022Audit: draft.token2022Audit,
        routeLabels: [],
      });
      continue;
    }

    const quote = exitQuotes[draft.mint];

    if (quote?.status === "no_route") {
      analyzedHoldings.push({
        mint: draft.mint,
        symbol: draft.symbol,
        name: draft.name,
        logoUrl: draft.logoUrl,
        coinId: draft.coinId,
        decimals: draft.decimals,
        balanceRaw: draft.balanceRaw,
        balanceUi: draft.balanceUi,
        scaledUiMultiplier: draft.scaledUiMultiplier,
        priceUsd: draft.priceUsd,
        spotValueUsd,
        executableValueUsd: 0,
        haircutUsd: spotValueUsd,
        haircutBps: BPS_TOTAL,
        priceImpactBps: BPS_TOTAL,
        bucket: "Analyzed",
        statusTag: "Stranded",
        quoteSource: "jupiter_no_route",
        isStablecoin: false,
        token2022Audit: draft.token2022Audit,
        routeLabels: quote.routeLabels ?? [],
      });
      continue;
    }

    if (quote === undefined || quote.status === "error" || quote.isEstimatedFallback === true) {
      degradedQuotes = true;
      const fallbackUsd = estimateFallbackProceedsUsd(spotValueUsd, draft.poolLiquidityUsd, quote);
      const haircutUsd = Math.max(0, spotValueUsd - fallbackUsd);
      const haircutBps = computeHaircutBps(spotValueUsd, haircutUsd);
      const priceImpactBps =
        quote?.priceImpactBps !== null &&
        quote?.priceImpactBps !== undefined &&
        Number.isFinite(quote.priceImpactBps)
          ? Math.max(0, Math.round(quote.priceImpactBps))
          : haircutBps;

      analyzedHoldings.push({
        mint: draft.mint,
        symbol: draft.symbol,
        name: draft.name,
        logoUrl: draft.logoUrl,
        coinId: draft.coinId,
        decimals: draft.decimals,
        balanceRaw: draft.balanceRaw,
        balanceUi: draft.balanceUi,
        scaledUiMultiplier: draft.scaledUiMultiplier,
        priceUsd: draft.priceUsd,
        spotValueUsd,
        executableValueUsd: fallbackUsd,
        haircutUsd,
        haircutBps,
        priceImpactBps,
        bucket: "Analyzed",
        statusTag: "EstimatedFallback",
        quoteSource: "pool_fallback",
        isStablecoin: false,
        token2022Audit: draft.token2022Audit,
        routeLabels: quote?.routeLabels ?? [],
      });
      continue;
    }

    // Live Jupiter quote succeeded
    const quotedUsd = resolveQuoteUsd(quote) ?? 0;
    const rawHaircutUsd = Math.max(0, spotValueUsd - quotedUsd);
    const derivedImpactBps = computeHaircutBps(spotValueUsd, rawHaircutUsd);
    const priceImpactBps =
      quote.priceImpactBps !== null &&
      quote.priceImpactBps !== undefined &&
      Number.isFinite(quote.priceImpactBps)
        ? Math.max(0, Math.round(quote.priceImpactBps))
        : derivedImpactBps;

    let statusTag: HoldingStatusTag;
    let haircutUsd: number;
    let haircutBps: number;

    if (priceImpactBps >= SEVERE_HAIRCUT_IMPACT_BPS) {
      // SevereHaircut retains real quoted outAmount USD; NEVER zeroed.
      statusTag = "SevereHaircut";
      haircutUsd = rawHaircutUsd;
      haircutBps = computeHaircutBps(spotValueUsd, haircutUsd);
    } else if (quotedUsd > spotValueUsd) {
      statusTag = "PositiveSpread";
      haircutUsd = 0;
      haircutBps = 0;
    } else {
      statusTag = "Quoted";
      haircutUsd = rawHaircutUsd;
      haircutBps = computeHaircutBps(spotValueUsd, haircutUsd);
    }

    analyzedHoldings.push({
      mint: draft.mint,
      symbol: draft.symbol,
      name: draft.name,
      logoUrl: draft.logoUrl,
      coinId: draft.coinId,
      decimals: draft.decimals,
      balanceRaw: draft.balanceRaw,
      balanceUi: draft.balanceUi,
      scaledUiMultiplier: draft.scaledUiMultiplier,
      priceUsd: draft.priceUsd,
      spotValueUsd,
      executableValueUsd: quotedUsd,
      haircutUsd,
      haircutBps,
      priceImpactBps,
      bucket: "Analyzed",
      statusTag,
      quoteSource: "jupiter_live",
      isStablecoin: false,
      token2022Audit: draft.token2022Audit,
      routeLabels: quote.routeLabels ?? [],
    });
  }

  // Non-stable priced holdings ranked #6+ (>= $10) -> UnquotedTail
  const unquotedTailHoldings: ValuedHolding[] = tailNonStables.map((draft) => ({
    mint: draft.mint,
    symbol: draft.symbol,
    name: draft.name,
    logoUrl: draft.logoUrl,
    coinId: draft.coinId,
    decimals: draft.decimals,
    balanceRaw: draft.balanceRaw,
    balanceUi: draft.balanceUi,
    scaledUiMultiplier: draft.scaledUiMultiplier,
    priceUsd: draft.priceUsd,
    spotValueUsd: draft.spotValueUsd,
    executableValueUsd: null,
    haircutUsd: null,
    haircutBps: null,
    priceImpactBps: null,
    bucket: "UnquotedTail",
    statusTag: "UnquotedTail",
    quoteSource: "not_quoted",
    isStablecoin: false,
    token2022Audit: draft.token2022Audit,
    routeLabels: [],
  }));

  analyzedHoldings.sort(sortBySpotDescThenMint);
  dustHoldings.sort(sortBySpotDescThenMint);
  unpricedHoldings.sort((a, b) => a.mint.localeCompare(b.mint));

  let analyzedNavUsd = 0;
  let executableNavUsd = 0;
  let strandedSpotUsd = 0;
  for (const h of analyzedHoldings) {
    const spot = h.spotValueUsd ?? 0;
    const exec = h.executableValueUsd ?? 0;
    analyzedNavUsd += spot;
    executableNavUsd += exec;
    if (h.statusTag === "Stranded") {
      strandedSpotUsd += spot;
    }
  }

  const unquotedTailSpotUsd = unquotedTailHoldings.reduce(
    (sum, h) => sum + (h.spotValueUsd ?? 0),
    0,
  );
  const dustSpotUsd = dustHoldings.reduce((sum, h) => sum + (h.spotValueUsd ?? 0), 0);

  const phantomHaircutUsd = Math.max(0, analyzedNavUsd - executableNavUsd);
  const phantomHaircutBps =
    analyzedNavUsd > 0
      ? Math.max(0, Math.round((phantomHaircutUsd / analyzedNavUsd) * BPS_TOTAL))
      : 0;

  return {
    walletAddress: input.walletAddress,
    asOf: input.asOf ?? null,
    attribution: COINGECKO_ATTRIBUTION,
    analyzedNavUsd,
    executableNavUsd,
    phantomHaircutUsd,
    phantomHaircutBps,
    unquotedTailSpotUsd,
    dustSpotUsd,
    unpricedCount: unpricedHoldings.length,
    strandedSpotUsd,
    degradedQuotes,
    holdings: [
      ...analyzedHoldings,
      ...unquotedTailHoldings,
      ...dustHoldings,
      ...unpricedHoldings,
    ],
    analyzedHoldings,
    unquotedTailHoldings,
    dustHoldings,
    unpricedHoldings,
  };
}
