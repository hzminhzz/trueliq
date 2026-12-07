# TrueLiq

> **Data by CoinGecko API** · Built for the **Long Tail: Trading & Financial Markets with CoinGecko Data** Solana Hackathon Track.

Spot prices lie. On Solana, thin pools, fragmented routes, and Token-2022 transfer restrictions routinely turn headline balances into **Phantom Liquidity** — nominal spot NAV that disappears the moment a wallet tries to exit.

**TrueLiq** exposes real **Phantom Liquidity Haircuts** on Solana wallets, screens 15 institutional Solana Real-World Assets (RWAs) through a live two-way **Truth Filter** and on-chain **Token-2022 audit**, stress-tests current vs. target allocations across **365-day Worst-10 SOL Crash Days**, and executes bounded `<= 4`-leg direct rebalances behind a **Dafny-verified Vibestack state machine** (`80/80` obligations proved, `43/43` mutation kills).

---

## 1. What TrueLiq Does

1. **Wallet X-Ray & Phantom Haircut Valuation**
   - Distinguishes **Spot Value** from **Executable Value** (live Jupiter Swap v1 exact-in sell proceeds into `USDC`) over **Analyzed NAV** — strictly excluding **Dust** (`< $10`), **Unpriced**, and **Unquoted Tail** positions so unpriced spam never inflates haircut percentages.
   - Surfaces **Positive Spread**, **Severe Haircut** (`>= 50%` impact with positive exit proceeds), and **Stranded** (`NO_ROUTES` or on-chain transfer restriction) holdings explicitly.
2. **15-Mint Solana RWA Truth Filter + Token-2022 Audit**
   - Probes every candidate RWA across a live two-way liquidity ladder (`$1k`, `$10k`, `$25k`, `$100k` buy + `$25k` exit) at a `<= 2.5%` (`250 bps`) **Effective Impact** ceiling and audits every mint account on-chain via `@solana/kit` for `ScaledUiAmountConfig`, `DefaultAccountState=Frozen`, `TransferFeeConfig`, `PermanentDelegate`, `Pausable`, and `TransferHook`.
   - Classifies assets into four TrueLiq-computed **Truth Tiers**: `Tier1Core`, `Tier2Capped` (`$25k` exposure cap), `Cliff`, and `Unroutable` (including `SpoofRisk` look-alikes).
3. **365-Day Worst-10 SOL Crash-Day Stress Test**
   - Aligns 365 days of historical prices across analyzed holdings and target RWAs (with automatic `/rwas/{id}/market_chart` -> `/coins/{id}/market_chart` fallback to preserve full 365-day overlap on assets like `QQQx`) and compares average portfolio drawdown against the **Target Allocation** on the ten worst SOL daily return days.
4. **Bounded `<= 4`-Leg Direct Rebalance Behind a Verified State Machine**
   - Pairs overweight analyzed holdings directly with underweight eligible RWAs (`OverweightAsset_i -> TargetRWA_j`, max `4` legs, `>= 0.05 SOL` **SOL Gas Reserve**, `$25` minimum leg in Watch Mode / `$5` connected) so every leg simulates independently against live chain state before signing Leg 1.
   - Governs every **Rebalance Session** through `packages/rebalance-machine` — a flat-scalar Vibestack `0.4.0` state machine verified with `80/80` Dafny proof obligations and `43/43` mutation kills.

---

## 2. Live Mainnet Benchmark Scorecard (`pnpm benchmark`)

> Measured live on Solana Mainnet at `2026-12-07T07:26:23.421Z` (Epoch `1107`, Slot `478501569`).
> Data by CoinGecko API. Quotes via Jupiter Swap v1 (`concurrency=1`, `spacing=1150ms`, `unrecovered429=0`).
> Full artifact: [`benchmarks/SCORECARD.md`](./benchmarks/SCORECARD.md).

### Top-10 `good_gt_score` Solana Pools — `$25,000` Phantom Liquidity Haircut

Source query: `GET /onchain/pools/megafilter?networks=solana&checks=good_gt_score&reserve_in_usd_min=50000&h24_volume_usd_min=50000&sort=h24_volume_usd_desc&include=base_token&page=1` (top 10 unique non-stable, non-SOL Solana base tokens), batch-audited in one `@solana/kit` `getMultipleAccounts` call and quoted for an exact-in `$25,000` sell into `USDC`.

Even among pools passing CoinGecko's `good_gt_score` screen with `>= $50k` reserve and `>= $50k` 24h volume, exiting `$25,000` incurs a **`15.45%` mean Phantom Haircut (`$3,862.86`)**: `Bitcoiner` is `100% Stranded` (`NO_ROUTES`), `ACR` loses `27.06%`, and `Dog` loses `21.99%`.

#### Summary Statistics (`N = 10` Pools, `$25,000` Sell Each)

| Metric | USD | Basis Points | Share of `$25k` |
| --- | ---: | ---: | ---: |
| **Median Phantom Haircut** | $71.92 | 29 bps | 0.29% |
| **Mean Phantom Haircut** | $3,862.86 | 1,545 bps | 15.45% |
| **Max Phantom Haircut** (Bitcoiner) | $25,000.00 | 10,000 bps | 100.00% |
| **Min Phantom Haircut** | $0.00 | 0 bps | 0.00% |
| **Aggregate Across 10 Pools** ($250,000.00 spot -> $211,422.33 exec) | $38,628.65 | 1,545 bps | 15.45% |

Status breakdown: **8** `Liquid` · **1** `PositiveSpread` · **0** `SevereHaircut` (`>= 50%`) · **1** `Stranded` (`NO_ROUTES`).

#### Per-Pool `$25,000` Exit Results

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

### 15-Mint Solana RWA Truth Matrix

Verified from `data/truth-registry-seed.json` via `pnpm crucible` (`2026-12-07T06:52:39.212Z`, Epoch `1107`, Slot `478491820`, `52` Jupiter requests with `0` HTTP `429`s, `24` CoinGecko requests, `allPassed: true`): **6** `Tier1Core` · **3** `Tier2Capped` · **2** `Cliff` · **4** `Unroutable`.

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

### Reproducing Live Mainnet Results

```bash
# 1. Run all 5 Mainnet Crucible assertions (Token-2022 audit, 15-mint RWA Truth Matrix,
#    365d history overlap, whale presets, SPL + Token-2022 live swap simulation + v1 tx read)
pnpm crucible

# 2. Regenerate benchmarks/SCORECARD.md from live CoinGecko megafilter + Jupiter quotes
pnpm benchmark
```

---

## 3. Architecture & Formal Verification

```mermaid
flowchart LR
  subgraph Client["apps/web (Next.js 16.5 · Cloudflare Pages Static Assets)"]
    UI["4-Stage Pipeline + RWA Truth Matrix"]
    Wallet["@wallet-ui/react 4.4.1 + @solana/kit 8.4"]
    UI --> Wallet
  end

  subgraph BFF["apps/api (Cloudflare Worker + TrueLiqCoordinatorDO · Effect 4.1.1)"]
    Routes["HttpApi Routes + Security Headers + CORS"]
    Engine["Valuation · Truth Filter · Stress Test · Bipartite Planner"]
    Pacer["Jupiter Pacer (concurrency=1, 1150ms)"]
    Sessions["TrueLiqCoordinatorDO Effect Ref Sessions"]
    Routes --> Engine
    Engine --> Pacer
    Routes --> Sessions
  end

  subgraph Formal["packages/rebalance-machine (Vibestack 0.4.0)"]
    Boundary["ValidRebalancePlan Boundary Constructor"]
    FSM["Flat-Scalar Dafny-Verified State Machine (80/80 Proved)"]
    Boundary --> FSM
  end

  subgraph Upstreams["External & On-Chain Dependencies"]
    CG["CoinGecko Analyst+ API (x-cg-pro-api-key)"]
    Jup["Jupiter Swap v1 (lite-api.jup.ag)"]
    RPC["Solana Mainnet RPC (@solana/kit)"]
  end

  UI -- "HTTPS JSON (no API keys in browser)" --> Routes
  Wallet -- "Wallet Standard signAndSendTransaction" --> RPC
  Sessions <--> Boundary
  Engine --> CG
  Pacer --> Jup
  Engine --> RPC
```

### Formal Verification (`packages/rebalance-machine`)

The multi-leg rebalance lifecycle is specified in Quint/Dafny via Vibestack `0.4.0` (`--mode typescript`) using flat scalar state (integer bps `0..10_000`, USD cents, session-relative `clock >= 0`, positive 31-bit `planHash`):

| Verification Gate | Measured Result | Command |
| --- | --- | --- |
| Dafny Proof Obligations | **80 / 80 proved** (`0` unproved) | `pnpm check:machine` |
| Quint Simulation Traces | **12,000** traces | `pnpm check:machine` |
| Replay Traces | **405** traces | `pnpm check:machine` |
| Conformance Walks & Receipts | **1,000** walks / **576** receipts | `pnpm check:machine` |
| Mutation Testing (`vibestack mutate`) | **43 / 43 killed** (`100%`) | `pnpm mutate:machine` |

Key verified invariants:
- `ValidRebalancePlan` validates concrete legs and mint eligibility at the boundary and binds them to `planHash`.
- Inter-leg quote refreshes pass through `recordSimulation` without mutating plan identity.
- Plan expiry with `completedLegs > 0` strictly transitions to `PartialSettled` (never silently rolling back settled legs).
- `confirmLeg` requires server-side Solana RPC signature confirmation before emitting a compile-time `Receipt` (no `/v1/rpc-relay` endpoint).

### Domain Language & Architecture Decision Records

- Domain vocabulary & metric definitions: [`GLOSSARY.md`](./GLOSSARY.md)
- [ADR-0001: Live-Quote Executable Value and Two-Way RWA Truth Filter](./docs/adr/0001-live-quote-executable-value-and-two-way-truth-filter.md)
- [ADR-0002: Direct Bipartite Rebalance Legs Over a USDC Hub](./docs/adr/0002-direct-bipartite-rebalance-legs-over-usdc-hub.md)
- [ADR-0003: Flat Scalar Vibestack Model for the Rebalance State Machine](./docs/adr/0003-flat-scalar-vibestack-rebalance-machine.md)

---

## 4. How CoinGecko API is Used

All CoinGecko requests execute **server-side only** inside `apps/api` and CLI verification scripts using the `x-cg-pro-api-key` header. No API key is ever bundled into `apps/web` or exposed via `NEXT_PUBLIC_*`.

| CoinGecko Endpoint | Role in TrueLiq |
| --- | --- |
| `GET /onchain/wallets/{address}/balances` | Discovers Solana wallet holdings, token metadata, and baseline spot balances for Watch Mode and connected wallets. |
| `GET /onchain/pools/megafilter` | Sources `good_gt_score` Solana pools (`reserve >= $50k`, `24h vol >= $50k`) for the live `$25k` Phantom Liquidity Haircut benchmark. |
| `GET /rwas/markets` | Retrieves institutional RWA market metadata, issuer context, and spot pricing across the 15-mint Solana RWA universe. |
| `GET /rwas/{id}/market_chart` | Pulls primary 365-day historical price series for Solana RWAs used in Worst-10 SOL Crash-Day stress tests. |
| `GET /coins/markets` | Retrieves SOL, stablecoin, and major SPL token spot market data and market-cap context. |
| `GET /coins/{id}/market_chart` | Supplies 365-day historical price series for SOL/SPL holdings and acts as an explicit fallback when `/rwas/{id}/market_chart` returns `< 365d` overlap (restoring full `365d` coverage for `QQQx` via `/coins/nasdaq-xstock/market_chart`). |
| `GET /onchain/networks/solana/tokens/multi/{addresses}` | Batch-fetches Solana token spot prices and on-chain market snapshots for multi-holding wallets and RWA mint sets. |
| `GET /onchain/networks/solana/tokens/{address}/info` | Inspects canonical Solana token metadata and social/issuer verification signals to flag `SpoofRisk` look-alikes (e.g., `USTBC`). |

> **Important Analytics Disclaimer:** **Truth Tiers** (`Tier1Core`, `Tier2Capped`, `Cliff`, `Unroutable`), **Phantom Haircut**, **Executable Value**, **Effective Impact**, and **Worst-10 SOL Crash-Day Stress Metrics** are **TrueLiq-computed analytics** derived from live Jupiter Swap v1 quotes, on-chain Solana mint audits, and aligned price series — they are **not** CoinGecko API fields, scores, or endorsements.
>
> **Data by CoinGecko API.**

---

## 5. How Solana is Used

TrueLiq uses the modern modular Solana stack — **`@solana/kit@^8.4.0`**, **`@solana-program/token`**, and **`@solana-program/token-2022`** — with **zero `@solana/web3.js`** anywhere in the workspace.

- **On-Chain Token-2022 Extension Audit:** A single batched `getMultipleAccounts` RPC call decodes mint decimals, authorities, and Token-2022 TLV extensions:
  - `ScaledUiAmountConfig`: detects non-`1.0` UI multipliers (`SPYx` `1.0075x`, `QQQx` `1.0035x`, `NVDAx` `1.0028x`, `SGOVon` `1.0279x`) for multiplier-accurate valuation and swap sizing.
  - `DefaultAccountState=Frozen`: blocks permissioned mints (`NVDA`, `USTB`) from retail swap targets before quoting.
  - `TransferFeeConfig`, `PermanentDelegate`, `Pausable`, and `TransferHook`: surfaced as risk badges and incorporated into **Effective Impact** (`PAXG` `TransferFee`, `PermDelegate`, xStocks `Pausable`).
- **Pre-Sign Mainnet `simulateTransaction` Gate:** Every rebalance leg is built via Jupiter Swap v1 and simulated against Solana Mainnet (`encoding: 'base64'`, `replaceRecentBlockhash: true`, `sigVerify: false`) before wallet signing. TrueLiq asserts `err === null`, logs compute units, and verifies raw SPL/Token-2022 `destAta` offset-64 balance deltas (Crucible-verified on Mainnet: `SOL -> USDY` SPL `140,758 CU` and `SOL -> NVDAx` Token-2022 `199,407 CU`).
- **Wallet Standard Execution:** `@wallet-ui/react@4.4.1` handles non-custodial wallet connection and Wallet Standard `signAndSendTransaction` for connected wallets, while **Watch Mode** runs full valuation and live RPC pre-sign simulation with zero private keys.
- **Versioned Transaction Confirmation:** Server-side settlement verification reads finalized/confirmed transactions with `maxSupportedTransactionVersion: 1` before advancing `confirmLeg` in the Dafny-verified state machine.

---

## 6. Setup Steps & Environment Variables

### Prerequisites

- **Node.js `26+`** (uses native TypeScript execution for `apps/api` and CLI scripts)
- **`pnpm`** (`11+`)
- A **CoinGecko Analyst / Pro API key** (server-side only)

### 1. Configure Environment Variables

Copy `.env.example` to `.env` and fill in your server-side credentials. **Never commit `.env` or put API keys in `NEXT_PUBLIC_*` variables.**

```bash
cp .env.example .env
```

| Variable | Scope | Default | Description |
| --- | --- | --- | --- |
| `COINGECKO_API_KEY` | Server / CLI only | *(required)* | CoinGecko Analyst/Pro key sent as `x-cg-pro-api-key`. |
| `SOLANA_RPC_URL` | Server / CLI only | `https://api.mainnet-beta.solana.com` | Solana Mainnet RPC endpoint (dedicated RPC recommended). |
| `JUPITER_API_BASE_URL` | Server / CLI only | `https://lite-api.jup.ag` | Jupiter Swap v1 base URL. |
| `JUPITER_API_KEY` | Server / CLI only | *(optional)* | Optional Jupiter Pro API key. |
| `JUPITER_MIN_SPACING_MS` | Server / CLI only | `1150` | Minimum spacing in ms between serialized Jupiter quote calls. |
| `PORT` | Server only | `8787` | HTTP listen port for `apps/api`. |
| `HOST` | Server only (local Node) | `127.0.0.1` | Bind interface for local Node `apps/api`. |
| `CORS_ORIGIN` | Server only | `http://localhost:3000` | Explicit browser origin allowed by CORS (wildcard `*` rejected). |
| `NEXT_PUBLIC_API_URL` | Browser-visible | `http://localhost:8787` | Public base URL of `apps/api` (no secrets). |

### 2. Install, Verify & Run

```bash
# Install workspace dependencies
pnpm install

# Verify Dafny/Quint rebalance state machine (80/80 obligations, 12,000 traces)
pnpm check:machine

# Run Vibestack mutation suite (43/43 kills)
pnpm mutate:machine

# Run live Solana Mainnet Crucible verification (5 assertions)
pnpm crucible

# Run live Mainnet Phantom Haircut + 15-Mint RWA Scorecard benchmark
pnpm benchmark

# Start the Effect 4.1.1 API BFF (http://localhost:8787)
pnpm --filter @trueliq/api dev

# In a second terminal, start the Next.js 16.5 web app (http://localhost:3000)
pnpm --filter @trueliq/web dev
```

### 3. Production Deployment (Cloudflare Workers + Durable Object + Pages Static Assets)

- **Live Web App:** `https://trueliq.minhvh-coding.workers.dev` (Cloudflare Pages on Workers Static Assets via [`apps/web/wrangler.jsonc`](./apps/web/wrangler.jsonc) + [`apps/web/public/_headers`](./apps/web/public/_headers))
- **Live API Worker:** `https://trueliq-api.minhvh-coding.workers.dev` (Cloudflare Workers + single global Durable Object `TrueLiqCoordinatorDO` via [`apps/api/wrangler.jsonc`](./apps/api/wrangler.jsonc))

`apps/api` deploys via **Cloudflare Wrangler** behind `TrueLiqCoordinatorDO` ([`apps/api/src/coordinator-do.ts`](./apps/api/src/coordinator-do.ts)), preserving strict single-writer consistency for `RebalanceSessionStore`, `SessionRegistry`, per-IP rate limiting, and the serialized `Semaphore(1)` Jupiter pacer without external databases. `apps/web` exports statically (`output: 'export'`) with edge-enforced CSP and security headers in `public/_headers`.

```bash
# Local Cloudflare workerd preview (copy apps/api/.dev.vars.example -> apps/api/.dev.vars)
pnpm --filter @trueliq/api dev:cf

# Typecheck Cloudflare Worker target & verify Wrangler bundle dry-run
pnpm typecheck:worker
pnpm deploy:api:dry-run

# Set production secrets (never stored in wrangler.jsonc or git)
pnpm --filter @trueliq/api exec wrangler secret put COINGECKO_API_KEY
pnpm --filter @trueliq/api exec wrangler secret put SOLANA_RPC_URL

# Deploy API Worker + Durable Object to Cloudflare
pnpm --filter @trueliq/api deploy:cf

# Build static Next.js export and deploy Web to Cloudflare Pages (Workers Static Assets)
NEXT_PUBLIC_API_URL=https://trueliq-api.minhvh-coding.workers.dev pnpm --filter @trueliq/web build
(cd apps/web && ../api/node_modules/.bin/wrangler deploy --config wrangler.jsonc)
```

---

## 7. Screenshots / Demo Flow

TrueLiq walks judges and portfolio managers through a deterministic 4-stage pipeline plus the standalone RWA Truth Matrix (captured live from `https://trueliq.minhvh-coding.workers.dev`):

1. **Stage 1 — Wallet X-Ray & Phantom Haircut (`Watch Mode` or Connected Wallet)**
   - Paste any Solana address or pick a live Mainnet Whale Preset to compare **Spot Value** vs. **Executable Value**, inspect **Phantom Haircut** bps, and separate **Dust**, **Unpriced**, and **Unquoted Tail** buckets.

   ![Stage 1 — Wallet X-Ray & Phantom Haircut](./docs/screenshots/01-wallet-xray-phantom-haircut.png)

2. **Stage 2 — 15-Mint Solana RWA Truth Matrix**
   - Inspect live two-way `$1k`/`$10k`/`$25k`/`$100k` buy and `$25k` exit bps across all 15 Solana RWAs alongside on-chain Token-2022 extension flags (`ScaledUiAmountConfig`, `DefaultAccountState=Frozen`, `TransferFeeConfig`, `SpoofRisk`).

   ![Stage 2 — 15-Mint Solana RWA Truth Matrix](./docs/screenshots/02-rwa-truth-matrix.png)

3. **Stage 3 — Target Allocation & 365-Day Worst-10 SOL Crash-Day Stress Test**
   - Adjust sleeve weights with automatic `Tier2Capped` (`$25k`) clamping and compare historical drawdown on the **Worst-10 SOL Crash Days** against current holdings with explicit **Historical Coverage** reporting.

   ![Stage 3 — Target Allocation & 365-Day Stress Test](./docs/screenshots/03-allocation-stress-test.png)

4. **Stage 4 — Bounded `<= 4`-Leg Direct Rebalance, Pre-Sign Simulation & Verified Settlement**
   - Review **Target Allocation** vs. **Projected Post-Plan Allocation**, inspect Mainnet `simulateTransaction` `destAta` deltas and compute units per leg, sign sequentially via `@wallet-ui/react`, and export the verifiable **Audit Bundle** (JSON/Markdown).

   ![Stage 4 — Live Mainnet Simulation & Audit Bundle Export](./docs/screenshots/04-rebalance-simulation-settlement.png)

---

*Data by CoinGecko API.*
