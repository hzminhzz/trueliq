---
status: accepted
---

# Live-Quote Executable Value and Two-Way RWA Truth Filter

TrueLiq computes wallet executable NAV and RWA tier eligibility from live Jupiter `swap/v1` exact-in quotes, a two-way liquidity ladder (`$1k`/`$10k`/`$25k`/`$100k` buy plus `$25k` exit), and an on-chain SPL/Token-2022 mint audit rather than CoinGecko pool-reserve heuristics or static allowlists. Spot prices and headline TVL systematically overstate realizable value on Solana RWAs and meme-heavy wallets; live execution quotes and mint-extension inspection expose hidden slippage cliffs, permissioned freezes, and non-1.0 UI multipliers before any swap is built.

Mainnet Crucible verification (epoch `1107`, slot `478491820`, `52` live Jupiter requests paced at `concurrency=1` / `1150ms` spacing with `0` HTTP `429`s) confirmed why every stage of the filter is required:

- **Tier-1 core depth:** 6/6 core RWAs (`syrupUSDC`, `USDY`, `TSLAx`, `SPYx`, `QQQx`, `NVDAx`) cleared `$1k`–`$100k` buy probes and `$25k` exit probes at `<= 250 bps` effective impact.
- **Slippage cliffs:** `NVDAon` (`7477 bps`) and `SGOVon` (`9779 bps`) failed at `$1k` buy; `PAXG` passed `$25k` two-way (`78 bps` buy / `156 bps` exit) then blew up to `7732 bps` at `$100k`, downgrading it to capped Tier-2 rather than unconstrained Tier-1.
- **On-chain Token-2022 extensions:** Securitize `NVDA` and Superstate `USTB` carry `DefaultAccountState=Frozen` (unroutable for permissionless retail execution), while `SPYx` (`1.007474`), `QQQx` (`1.003456`), and `NVDAx` (`1.002820`) carry non-`1.0` `ScaledUiAmountConfig` multipliers requiring multiplier-aware valuation.
- **365-day history fallback:** CoinGecko `/rwas/invesco-qqq-etf/market_chart` returned only `111d` of overlap, so falling back to `/coins/nasdaq-xstock/market_chart` restored full `365d` alignment across the core universe without dropping `QQQx`.

## Considered Options

- **CoinGecko spot + pool-reserve heuristics:** Rejected because concentrated-liquidity reserves and spot prints miss routing fragmentation (`PAXG` `$100k` cliff, `NVDAon`/`SGOVon` `$1k` cliffs) and ignore Token-2022 `DefaultAccountState=Frozen` and `ScaledUiAmountConfig`.
- **Static curated RWA allowlist:** Rejected because on-chain liquidity and issuer extensions drift; a static list would either misclassify capped venues (`PAXG`) as unlimited or silently route into frozen or illiquid mints.

## Consequences

- Quote-backed valuation and tier probing must serialize through the `concurrency=1` / `1150ms` Jupiter pacer and cache snapshots, trading instantaneous unthrottled bursts for deterministic `0`-`429` operation.
- All valuation and swap-sizing math must incorporate Token-2022 `ScaledUiAmountConfig` effective multipliers and transfer-fee metadata read directly from mint accounts.
- Risk/return analytics rely on explicit per-asset CoinGecko endpoint fallbacks when `/rwas/*` history is shorter than `365d`.
