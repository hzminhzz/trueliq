export type TruthTier = 'Tier1Core' | 'Tier2Capped' | 'Cliff' | 'Unroutable';

export const SYSTEM_PROGRAM_ADDRESS = '11111111111111111111111111111111' as const;
export const SPL_TOKEN_PROGRAM_ADDRESS = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' as const;
export const TOKEN_2022_PROGRAM_ADDRESS = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb' as const;

export interface BaseAssetConfig {
  readonly symbol: 'SOL' | 'USDC';
  readonly name: string;
  readonly mint: string;
  readonly coinId: string;
  readonly decimals: number;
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
    symbol: 'SOL',
    name: 'Solana',
    mint: 'So11111111111111111111111111111111111111112',
    coinId: 'solana',
    decimals: 9,
  },
  USDC: {
    symbol: 'USDC',
    name: 'USD Coin',
    mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    coinId: 'usd-coin',
    decimals: 6,
  },
} as const satisfies Record<'SOL' | 'USDC', BaseAssetConfig>;

export const BASE_ASSET_LIST: readonly BaseAssetConfig[] = [BASE_ASSETS.SOL, BASE_ASSETS.USDC];

export const CURATED_MINTS: readonly CuratedMintConfig[] = [
  {
    symbol: 'syrupUSDC',
    name: 'Syrup USDC',
    mint: 'AvZZF1YaZDziPY2RCK4oJrRVrbN3mTD9NL24hPeaZeUj',
    coinId: 'syrupusdc',
    rwaId: null,
    expectedTier: 'Tier1Core',
    issuer: 'Maple',
  },
  {
    symbol: 'USDY',
    name: 'Ondo US Dollar Yield',
    mint: 'A1KLoBrKBde8Ty9qtNQUtq3C2ortoC3u7twggz7sEto6',
    coinId: 'ondo-us-dollar-yield',
    rwaId: null,
    expectedTier: 'Tier1Core',
    issuer: 'Ondo',
  },
  {
    symbol: 'TSLAx',
    name: 'Tesla xStock',
    mint: 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB',
    coinId: 'tesla-xstock',
    rwaId: 'tesla',
    expectedTier: 'Tier1Core',
    issuer: 'xStocks',
  },
  {
    symbol: 'SPYx',
    name: 'SP500 xStock',
    mint: 'XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W',
    coinId: 'sp500-xstock',
    rwaId: 'spdr-s-p-500-etf-trust',
    expectedTier: 'Tier1Core',
    issuer: 'xStocks',
  },
  {
    symbol: 'QQQx',
    name: 'Nasdaq xStock',
    mint: 'Xs8S1uUs1zvS2p7iwtsG3b6fkhpvmwz4GYU3gWAmWHZ',
    coinId: 'nasdaq-xstock',
    rwaId: 'invesco-qqq-etf',
    expectedTier: 'Tier1Core',
    issuer: 'xStocks',
  },
  {
    symbol: 'NVDAx',
    name: 'NVIDIA xStock',
    mint: 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh',
    coinId: 'nvidia-xstock',
    rwaId: 'nvidia',
    expectedTier: 'Tier1Core',
    issuer: 'xStocks',
  },
  {
    symbol: 'GLDx',
    name: 'Gold xStock',
    mint: 'Xsv9hRk1z5ystj9MhnA7Lq4vjSsLwzL2nxrwmwtD3re',
    coinId: 'gold-xstock',
    rwaId: 'spdr-gold-shares',
    expectedTier: 'Tier2Capped',
    issuer: 'xStocks',
    commodityCapUsd: 25000,
  },
  {
    symbol: 'XAUT0',
    name: 'Tether Gold',
    mint: 'AymATz4TCL9sWNEEV9Kvyz45CHVhDZ6kUgjTJPzLpU9P',
    coinId: 'tether-gold-tokens',
    rwaId: 'gold',
    expectedTier: 'Tier2Capped',
    issuer: 'Tether',
    commodityCapUsd: 25000,
  },
  {
    symbol: 'PAXG',
    name: 'PAX Gold',
    mint: '5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW',
    coinId: 'pax-gold',
    rwaId: 'gold',
    expectedTier: 'Cliff',
    issuer: 'Paxos',
  },
  {
    symbol: 'NVDAon',
    name: 'NVIDIA (Ondo Tokenized Stock)',
    mint: 'gEGtLTPNQ7jcg25zTetkbmF7teoDLcrfTnQfmn2ondo',
    coinId: 'nvidia-ondo-tokenized-stock',
    rwaId: 'nvidia',
    expectedTier: 'Cliff',
    issuer: 'Ondo',
  },
  {
    symbol: 'SGOVon',
    name: 'iShares 0-3 Month Treasury Bond ETF (Ondo Tokenized)',
    mint: 'HjrN6ChZK2QRL6hMXayjGPLFvxhgjwKEy135VRjondo',
    coinId: 'ishares-0-3-month-treasury-bond-etf-ondo-tokenized-etf',
    rwaId: 'ishares-0-3-month-treasury-bond-etf',
    expectedTier: 'Cliff',
    issuer: 'Ondo',
  },
  {
    symbol: 'NVDA',
    name: 'NVIDIA (Securitize)',
    mint: '6yqHep7MGiy3tTkQv54BkjiATGdVszWZCp36j1VPCsF3',
    coinId: 'nvdia-securitize-tokenized-stock',
    rwaId: 'nvidia',
    expectedTier: 'Unroutable',
    issuer: 'Securitize',
  },
  {
    symbol: 'USTB',
    name: 'Superstate Short Duration US Government Securities Fund',
    mint: 'CCz3SGVziFeLYk2xfEstkiqJfYkjaSWb2GCABYsVcjo2',
    coinId: 'superstate-short-duration-us-government-securities-fund-ustb',
    rwaId: null,
    expectedTier: 'Unroutable',
    issuer: 'Superstate',
  },
  {
    symbol: 'OUSG',
    name: 'Ondo Short-Term US Government Bond Fund',
    mint: 'i7u4r16TcsJTgq1kAG8opmVZyVnAKBwLKu6ZPMwzxNc',
    coinId: 'ousg',
    rwaId: null,
    expectedTier: 'Unroutable',
    issuer: 'Ondo',
  },
  {
    symbol: 'USTBC',
    name: 'USTBC (Unverified Spoof Risk)',
    mint: 'FctjQE1QqqbQvshpEsEWK1DKVwrTMfmJjjZFwa3npump',
    coinId: null,
    rwaId: null,
    expectedTier: 'Unroutable',
    issuer: 'Unverified',
    spoofRisk: true,
  },
];

export const RWA_MARKET_IDS = [
  'tesla',
  'spdr-s-p-500-etf-trust',
  'invesco-qqq-etf',
  'nvidia',
  'spdr-gold-shares',
  'gold',
  'ishares-0-3-month-treasury-bond-etf',
] as const;

export const RWA_CHART_IDS = [
  'tesla',
  'spdr-s-p-500-etf-trust',
  'invesco-qqq-etf',
  'nvidia',
  'spdr-gold-shares',
  'gold',
] as const;

export const COIN_MARKET_IDS = [
  'syrupusdc',
  'ondo-us-dollar-yield',
  'solana',
  'usd-coin',
] as const;

export const LADDER_BUY_RUNGS_USD = [1000, 10000, 25000, 100000] as const;
export const LADDER_EXIT_RUNG_USD = 25000 as const;
export const MAX_EFFECTIVE_IMPACT_BPS = 250 as const;
export const SHORT_CIRCUIT_IMPACT_BPS = 2500 as const;

export const WHALE_SEED_CANDIDATE = '86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY' as const;
export const WHALE_DISCOVERY_MINTS = [
  'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', // JUP
  'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', // BONK
] as const;

export const STABLECOIN_MINTS = new Set<string>([
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
  '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo', // PYUSD
  'USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA', // USDS
  'USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB', // USD1
]);
