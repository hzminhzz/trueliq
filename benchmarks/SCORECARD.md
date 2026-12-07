# TrueLiq Solana Mainnet Scorecard

> Live Solana Mainnet benchmark generated `2026-12-07T07:26:23.421Z` (Epoch `1107`, Slot `478501569`).
> Data by CoinGecko API. Quotes via Jupiter Swap v1 (`concurrency=1`, `spacing=1150ms`, `unrecovered429=0`).

## 1. Top-10 `good_gt_score` Solana Pools — `$25,000` Phantom Liquidity Haircut

Source query: `GET /onchain/pools/megafilter?networks=solana&checks=good_gt_score&reserve_in_usd_min=50000&h24_volume_usd_min=50000&sort=h24_volume_usd_desc&include=base_token&page=1` (unique non-stable, non-SOL Solana base tokens with `reserve_in_usd >= $50k` and `h24_volume_usd >= $50k`), batch-audited via a single `@solana/kit` `getMultipleAccounts` call (`decimals` + Token-2022 `ScaledUiAmountConfig`) and quoted for an exact-in `$25,000` sell into `USDC`.

### Summary Statistics (`N = 10` Pools, `$25,000` Sell Each)

| Metric | USD | Basis Points | Share of `$25k` |
| --- | ---: | ---: | ---: |
| **Median Phantom Haircut** | $71.92 | 29 bps | 0.29% |
| **Mean Phantom Haircut** | $3,862.86 | 1,545 bps | 15.45% |
| **Max Phantom Haircut** (Bitcoiner) | $25,000.00 | 10,000 bps | 100.00% |
| **Min Phantom Haircut** | $0.00 | 0 bps | 0.00% |
| **Aggregate Across 10 Pools** ($250,000.00 spot -> $211,422.33 exec) | $38,628.65 | 1,545 bps | 15.45% |

Status breakdown: **8** `Liquid` · **1** `PositiveSpread` · **0** `SevereHaircut` (`>= 50%`) · **1** `Stranded` (`NO_ROUTES`).

### Per-Pool `$25,000` Exit Results

| # | Token | Pool (DEX) | Program | Pool Reserve | 24h Vol | Spot Price | Spot Value | Executable USDC | Phantom Haircut | Haircut bps | Status |
| ---: | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 1 | **cbBTC** | cbBTC / USDC (`orca`) | SPL | $2.88M | $20.89M | $47,977.52 | $25,000.00 | $25,050.98 | $0.00 | 0 bps | `PositiveSpread` |
| 2 | **WETH** | WETH / SOL (`orca`) | SPL | $3.48M | $20.32M | $1,490.07 | $25,000.00 | $24,997.25 | $2.75 | 1 bps | `Liquid` |
| 3 | **Bitcoiner** | Bitcoiner / SOL (`pumpswap`) | SPL | $186.9k | $19.79M | $1.1617e-4 | $25,000.00 | $0.00 | $25,000.00 | 10,000 bps | `Stranded` |
| 4 | **WBTC** | WBTC / SOL (`orca`) | SPL | $1.31M | $11.57M | $48,124.52 | $25,000.00 | $24,997.06 | $2.94 | 1 bps | `Liquid` |
| 5 | **ACR** | ACR / SOL (`pumpswap`) | SPL | $140.3k | $10.04M | $9.4232e-5 | $25,000.00 | $18,234.71 | $6,765.29 | 2,706 bps | `Liquid` |
| 6 | **AVA** | AVA / SOL (`raydium`) | SPL | $1.03M | $9.98M | $0.008894 | $25,000.00 | $23,792.82 | $1,207.18 | 483 bps | `Liquid` |
| 7 | **Dog** | Dog / SOL (`pumpswap`) | SPL | $182.6k | $5.75M | $1.0232e-4 | $25,000.00 | $19,501.84 | $5,498.16 | 2,199 bps | `Liquid` |
| 8 | **RAY** | RAY / SOL 0.05% (`raydium-clmm`) | SPL | $1.20M | $4.93M | $1.2409 | $25,000.00 | $24,889.37 | $110.63 | 44 bps | `Liquid` |
| 9 | **HYPE** | HYPE / SOL (`meteora`) | SPL | $512.7k | $4.28M | $62.6260 | $25,000.00 | $24,966.78 | $33.22 | 13 bps | `Liquid` |
| 10 | **ANT** | ANT / USDC (`raydium-clmm`) | Token-2022 | $3.15M | $3.52M | $123.29 | $25,000.00 | $24,991.52 | $8.48 | 3 bps | `Liquid` |

## 2. 15-Mint Solana RWA Truth Matrix

Verified from `data/truth-registry-seed.json` (generated `2026-12-07T06:52:39.212Z`, Epoch `1107`, Slot `478491820`): **6** `Tier1Core` · **3** `Tier2Capped` · **2** `Cliff` · **4** `Unroutable`.

| Symbol | Issuer | Tier | Program | Spot Price | Buy `$1k` | Buy `$10k` | Buy `$25k` | Buy `$100k` | Exit `$25k` | Token-2022 / Risk Flags |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| **syrupUSDC** | Maple | `Tier1Core` | SPL | $1.1958 | 8 bps | 8 bps | 8 bps | 8 bps | 3 bps | None |
| **USDY** | Ondo | `Tier1Core` | SPL | $1.1500 | 48 bps | 48 bps | 49 bps | 52 bps | 1 bps | None |
| **TSLAx** | xStocks | `Tier1Core` | Token-2022 | $410.67 | 0 bps | 0 bps | 0 bps | 33 bps | 57 bps | PermDelegate, Pausable, ScaledUI(1x) |
| **SPYx** | xStocks | `Tier1Core` | Token-2022 | $732.83 | 5 bps | 10 bps | 19 bps | 63 bps | 119 bps | PermDelegate, Pausable, ScaledUI(1.0075x) |
| **QQQx** | xStocks | `Tier1Core` | Token-2022 | $654.84 | 0 bps | 0 bps | 0 bps | 64 bps | 100 bps | PermDelegate, Pausable, ScaledUI(1.0035x) |
| **NVDAx** | xStocks | `Tier1Core` | Token-2022 | $137.57 | 3 bps | 7 bps | 20 bps | 120 bps | 76 bps | PermDelegate, Pausable, ScaledUI(1.0028x) |
| **GLDx** | xStocks | `Tier2Capped` | Token-2022 | $347.85 | 11 bps | 31 bps | 67 bps | 242 bps | 143 bps | PermDelegate, Pausable, ScaledUI(1x) |
| **XAUT0** | Tether | `Tier2Capped` | SPL | $3,745.53 | 10 bps | 38 bps | 92 bps | 299 bps | 135 bps | None |
| **PAXG** | Paxos | `Tier2Capped` | Token-2022 | $3,748.75 | 9 bps | 35 bps | 78 bps | 7732 bps | 156 bps | TransferFee(0bps), PermDelegate |
| **NVDAon** | Ondo | `Cliff` | Token-2022 | $125.86 | 7477 bps | SHORT_CIRC | SHORT_CIRC | SHORT_CIRC | SHORT_CIRC | Pausable, ScaledUI(1.0028x) |
| **SGOVon** | Ondo | `Cliff` | Token-2022 | $100.74 | 9779 bps | SHORT_CIRC | SHORT_CIRC | SHORT_CIRC | SHORT_CIRC | Pausable, ScaledUI(1.0279x) |
| **NVDA** | Securitize | `Unroutable` | Token-2022 | $136.65 | SHORT_CIRC | SHORT_CIRC | SHORT_CIRC | SHORT_CIRC | SHORT_CIRC | PermDelegate, Pausable, DefaultFrozen, ScaledUI(1x) |
| **USTB** | Superstate | `Unroutable` | Token-2022 | — | SHORT_CIRC | SHORT_CIRC | SHORT_CIRC | SHORT_CIRC | SHORT_CIRC | PermDelegate, DefaultFrozen, ScaledUI(1x) |
| **OUSG** | Ondo | `Unroutable` | SPL | — | NO_ROUTES | SHORT_CIRC | SHORT_CIRC | SHORT_CIRC | SHORT_CIRC | None |
| **USTBC** | Unverified | `Unroutable` | Token-2022 | — | SHORT_CIRC | SHORT_CIRC | SHORT_CIRC | SHORT_CIRC | SHORT_CIRC | SpoofRisk |

---

*Data by CoinGecko API. Reproducible via `pnpm benchmark` on Solana Mainnet.*
