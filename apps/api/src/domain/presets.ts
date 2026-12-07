export type TruthTier = "Tier1Core" | "Tier2Capped" | "Cliff" | "Unroutable";

export type RebalanceMode = "watch" | "connected";

export const SYSTEM_PROGRAM_ADDRESS = "11111111111111111111111111111111" as const;
export const SPL_TOKEN_PROGRAM_ADDRESS = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" as const;
export const TOKEN_2022_PROGRAM_ADDRESS = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" as const;

export const BPS_TOTAL = 10_000 as const;
export const SOL_GAS_RESERVE = 0.05 as const;
export const SOL_GAS_RESERVE_LAMPORTS = 50_000_000n;
export const TIER2_MAX_CENTS = 2_500_000 as const;
export const TIER2_MAX_USD = 25_000 as const;
export const TIER1_MAX_LEG_USD = 100_000 as const;
export const MAX_LEGS = 4 as const;
export const MIN_LEG_USD_WATCH = 25 as const;
export const MIN_LEG_USD_CONNECTED = 5 as const;
export const DUST_THRESHOLD_USD = 10 as const;
export const TOP_QUOTED_NON_STABLES = 5 as const;
export const SEVERE_HAIRCUT_IMPACT_BPS = 5_000 as const;
export const MAX_EFFECTIVE_IMPACT_BPS = 250 as const;
export const SHORT_CIRCUIT_IMPACT_BPS = 2_500 as const;

export const LADDER_BUY_RUNGS_USD = [1_000, 10_000, 25_000, 100_000] as const;
export const LADDER_EXIT_RUNG_USD = 25_000 as const;

export const COINGECKO_ATTRIBUTION = "Data by CoinGecko API" as const;
export const TRUELIQ_DISCLAIMER =
  "Informational liquidity valuation and rebalance simulation only; not investment, legal, or tax advice." as const;

export interface BaseAssetConfig {
  readonly symbol: "SOL" | "USDC";
  readonly name: string;
  readonly mint: string;
  readonly coinId: string;
  readonly decimals: number;
  readonly expectedTier: "Tier1Core";
}

export interface CuratedMintConfig {
  readonly symbol: string;
  readonly name: string;
  readonly mint: string;
  readonly coinId: string | null;
  readonly rwaId: string | null;
  readonly expectedTier: TruthTier;
  readonly issuer: string;
  readonly commodityCapUsd?: number;
  readonly spoofRisk?: boolean;
}

export const BASE_ASSETS = {
  SOL: {
    symbol: "SOL",
    name: "Solana",
    mint: "So11111111111111111111111111111111111111112",
    coinId: "solana",
    decimals: 9,
    expectedTier: "Tier1Core",
  },
  USDC: {
    symbol: "USDC",
    name: "USD Coin",
    mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    coinId: "usd-coin",
    decimals: 6,
    expectedTier: "Tier1Core",
  },
} as const satisfies Record<"SOL" | "USDC", BaseAssetConfig>;

export const BASE_ASSET_LIST: readonly BaseAssetConfig[] = [BASE_ASSETS.SOL, BASE_ASSETS.USDC];

export const CURATED_MINTS: readonly CuratedMintConfig[] = [
  {
    symbol: "syrupUSDC",
    name: "Syrup USDC",
    mint: "AvZZF1YaZDziPY2RCK4oJrRVrbN3mTD9NL24hPeaZeUj",
    coinId: "syrupusdc",
    rwaId: null,
    expectedTier: "Tier1Core",
    issuer: "Maple",
  },
  {
    symbol: "USDY",
    name: "Ondo US Dollar Yield",
    mint: "A1KLoBrKBde8Ty9qtNQUtq3C2ortoC3u7twggz7sEto6",
    coinId: "ondo-us-dollar-yield",
    rwaId: null,
    expectedTier: "Tier1Core",
    issuer: "Ondo",
  },
  {
    symbol: "TSLAx",
    name: "Tesla xStock",
    mint: "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB",
    coinId: "tesla-xstock",
    rwaId: "tesla",
    expectedTier: "Tier1Core",
    issuer: "xStocks",
  },
  {
    symbol: "SPYx",
    name: "SP500 xStock",
    mint: "XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W",
    coinId: "sp500-xstock",
    rwaId: "spdr-s-p-500-etf-trust",
    expectedTier: "Tier1Core",
    issuer: "xStocks",
  },
  {
    symbol: "QQQx",
    name: "Nasdaq xStock",
    mint: "Xs8S1uUs1zvS2p7iwtsG3b6fkhpvmwz4GYU3gWAmWHZ",
    coinId: "nasdaq-xstock",
    rwaId: "invesco-qqq-etf",
    expectedTier: "Tier1Core",
    issuer: "xStocks",
  },
  {
    symbol: "NVDAx",
    name: "NVIDIA xStock",
    mint: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh",
    coinId: "nvidia-xstock",
    rwaId: "nvidia",
    expectedTier: "Tier1Core",
    issuer: "xStocks",
  },
  {
    symbol: "GLDx",
    name: "Gold xStock",
    mint: "Xsv9hRk1z5ystj9MhnA7Lq4vjSsLwzL2nxrwmwtD3re",
    coinId: "gold-xstock",
    rwaId: "spdr-gold-shares",
    expectedTier: "Tier2Capped",
    issuer: "xStocks",
    commodityCapUsd: TIER2_MAX_USD,
  },
  {
    symbol: "XAUT0",
    name: "Tether Gold",
    mint: "AymATz4TCL9sWNEEV9Kvyz45CHVhDZ6kUgjTJPzLpU9P",
    coinId: "tether-gold-tokens",
    rwaId: "gold",
    expectedTier: "Tier2Capped",
    issuer: "Tether",
    commodityCapUsd: TIER2_MAX_USD,
  },
  {
    symbol: "PAXG",
    name: "PAX Gold",
    mint: "5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW",
    coinId: "pax-gold",
    rwaId: "gold",
    expectedTier: "Cliff",
    issuer: "Paxos",
  },
  {
    symbol: "NVDAon",
    name: "NVIDIA (Ondo Tokenized Stock)",
    mint: "gEGtLTPNQ7jcg25zTetkbmF7teoDLcrfTnQfmn2ondo",
    coinId: "nvidia-ondo-tokenized-stock",
    rwaId: "nvidia",
    expectedTier: "Cliff",
    issuer: "Ondo",
  },
  {
    symbol: "SGOVon",
    name: "iShares 0-3 Month Treasury Bond ETF (Ondo Tokenized)",
    mint: "HjrN6ChZK2QRL6hMXayjGPLFvxhgjwKEy135VRjondo",
    coinId: "ishares-0-3-month-treasury-bond-etf-ondo-tokenized-etf",
    rwaId: "ishares-0-3-month-treasury-bond-etf",
    expectedTier: "Cliff",
    issuer: "Ondo",
  },
  {
    symbol: "NVDA",
    name: "NVIDIA (Securitize)",
    mint: "6yqHep7MGiy3tTkQv54BkjiATGdVszWZCp36j1VPCsF3",
    coinId: "nvdia-securitize-tokenized-stock",
    rwaId: "nvidia",
    expectedTier: "Unroutable",
    issuer: "Securitize",
  },
  {
    symbol: "USTB",
    name: "Superstate Short Duration US Government Securities Fund",
    mint: "CCz3SGVziFeLYk2xfEstkiqJfYkjaSWb2GCABYsVcjo2",
    coinId: "superstate-short-duration-us-government-securities-fund-ustb",
    rwaId: null,
    expectedTier: "Unroutable",
    issuer: "Superstate",
  },
  {
    symbol: "OUSG",
    name: "Ondo Short-Term US Government Bond Fund",
    mint: "i7u4r16TcsJTgq1kAG8opmVZyVnAKBwLKu6ZPMwzxNc",
    coinId: "ousg",
    rwaId: null,
    expectedTier: "Unroutable",
    issuer: "Ondo",
  },
  {
    symbol: "USTBC",
    name: "USTBC (Unverified Spoof Risk)",
    mint: "FctjQE1QqqbQvshpEsEWK1DKVwrTMfmJjjZFwa3npump",
    coinId: null,
    rwaId: null,
    expectedTier: "Unroutable",
    issuer: "Unverified",
    spoofRisk: true,
  },
];

export const STABLECOIN_MINTS: ReadonlySet<string> = new Set<string>([
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo", // PYUSD
  "USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA", // USDS
  "USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB", // USD1
]);

export const CURATED_BY_MINT: ReadonlyMap<string, CuratedMintConfig> = new Map(
  CURATED_MINTS.map((item) => [item.mint, item]),
);

export const CURATED_BY_SYMBOL: ReadonlyMap<string, CuratedMintConfig> = new Map(
  CURATED_MINTS.map((item) => [item.symbol, item]),
);

const mustCuratedMint = (symbol: string): string => {
  const found = CURATED_BY_SYMBOL.get(symbol);
  if (found === undefined) {
    throw new Error(`Missing curated mint for symbol ${symbol}`);
  }
  return found.mint;
};

export const FALLBACK_TIER1_MINT = mustCuratedMint("syrupUSDC");

export interface PresetWeightEntry {
  readonly symbol: string;
  readonly mint: string;
  readonly weightBps: number;
}

export type AllocationPresetId = "treasury-shield" | "decorrelated-core" | "equity-gold";

export interface AllocationPreset {
  readonly id: AllocationPresetId;
  readonly name: string;
  readonly description: string;
  readonly weights: readonly PresetWeightEntry[];
}

export const ALLOCATION_PRESETS: readonly AllocationPreset[] = [
  {
    id: "treasury-shield",
    name: "Treasury Shield",
    description: "Short-duration yield and USD credit core alongside a 25% SOL sleeve.",
    weights: [
      { symbol: "SOL", mint: BASE_ASSETS.SOL.mint, weightBps: 2500 },
      { symbol: "syrupUSDC", mint: mustCuratedMint("syrupUSDC"), weightBps: 4000 },
      { symbol: "USDY", mint: mustCuratedMint("USDY"), weightBps: 3500 },
    ],
  },
  {
    id: "decorrelated-core",
    name: "Decorrelated Core",
    description: "Balanced SOL, Treasury yield, S&P 500 equity, and Tier-2 capped Gold sleeve.",
    weights: [
      { symbol: "SOL", mint: BASE_ASSETS.SOL.mint, weightBps: 3500 },
      { symbol: "USDY", mint: mustCuratedMint("USDY"), weightBps: 3000 },
      { symbol: "SPYx", mint: mustCuratedMint("SPYx"), weightBps: 2000 },
      { symbol: "GLDx", mint: mustCuratedMint("GLDx"), weightBps: 1500 },
    ],
  },
  {
    id: "equity-gold",
    name: "24/7 Equity + Gold",
    description: "Liquid tokenized equities and capped Gold paired with SOL and Maple credit.",
    weights: [
      { symbol: "SOL", mint: BASE_ASSETS.SOL.mint, weightBps: 3000 },
      { symbol: "NVDAx", mint: mustCuratedMint("NVDAx"), weightBps: 2500 },
      { symbol: "QQQx", mint: mustCuratedMint("QQQx"), weightBps: 2000 },
      { symbol: "GLDx", mint: mustCuratedMint("GLDx"), weightBps: 1500 },
      { symbol: "syrupUSDC", mint: mustCuratedMint("syrupUSDC"), weightBps: 1000 },
    ],
  },
];

export const ALLOCATION_PRESETS_BY_ID: ReadonlyMap<AllocationPresetId, AllocationPreset> = new Map(
  ALLOCATION_PRESETS.map((preset) => [preset.id, preset]),
);

export const DEFAULT_SYMBOL_BY_MINT: Readonly<Record<string, string>> = Object.fromEntries([
  [BASE_ASSETS.SOL.mint, BASE_ASSETS.SOL.symbol],
  [BASE_ASSETS.USDC.mint, BASE_ASSETS.USDC.symbol],
  ...CURATED_MINTS.map((item) => [item.mint, item.symbol] as const),
]);

export const DEFAULT_TIER_BY_MINT: Readonly<Record<string, TruthTier>> = Object.fromEntries([
  [BASE_ASSETS.SOL.mint, BASE_ASSETS.SOL.expectedTier],
  [BASE_ASSETS.USDC.mint, BASE_ASSETS.USDC.expectedTier],
  ...CURATED_MINTS.map((item) => [item.mint, item.expectedTier] as const),
]);

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

/**
 * Allows strictly https:// URLs without embedded credentials or control characters.
 * Returns null for all other inputs (W011 security guard).
 */
export function sanitizeHttpsUrl(url: string | null | undefined): string | null {
  if (typeof url !== "string") {
    return null;
  }
  const trimmed = url.trim();
  if (trimmed.length === 0 || CONTROL_CHAR_RE.test(trimmed)) {
    return null;
  }
  if (!trimmed.toLowerCase().startsWith("https://")) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol !== "https:" ||
      parsed.hostname.length === 0 ||
      parsed.username.length > 0 ||
      parsed.password.length > 0
    ) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function isStablecoinMint(mint: string): boolean {
  return STABLECOIN_MINTS.has(mint);
}
