---
status: accepted
---

# Direct Bipartite Rebalance Legs Over a USDC Hub

TrueLiq generates at most `4` direct `OverweightAsset_i -> TargetRWA_j` swap legs via deterministic greedy bipartite matching—reserving `>= 0.05 SOL` unswapped, scaling raw input amounts from each holding's `executableUsd` ratio, enforcing a `$25` minimum leg in Watch Mode (`$5` connected wallet), and reporting Target Allocation separately from Projected Post-Plan Allocation—instead of routing through a two-phase USDC hub (sell all overweight assets to USDC, then buy target RWAs from USDC). Direct legs keep every transaction self-contained against current on-chain balances, so Solana RPC can simulate every leg independently before the user signs Leg 1 and a SOL-heavy wallet can enter `4` RWAs in `4` signatures rather than `5+`.

Mainnet Crucible `simulateTransaction` verification on wallet `GBrURzmtWujJRTA3Bkvo7ZgWuZYLMMwPCwre7BejJXnK` proved both SPL and Token-2022 direct legs end-to-end: `SOL -> USDY` (SPL, `140,758 CU`) and `SOL -> NVDAx` (Token-2022, `199,407 CU`) both returned `err=null`, `postTokenBalancesReturned=true`, and verified `accounts[1]` `destAta` raw balance deltas matching SPL/Token-2022 offset-64 layout, alongside `getTransaction` reads verified with `maxSupportedTransactionVersion: 1`.

## Considered Options

- **USDC-Hub topology (Sell-to-USDC, then Buy-from-USDC):** Rejected because pre-signing simulation of Buy-from-USDC legs fails against live chain state whenever the wallet does not already hold the post-Leg-1 USDC balance, and any slippage on a sell leg can trigger `InsufficientFunds` on a dependent buy leg mid-plan. It also adds an extra signature and fee hop on SOL-heavy portfolios.
- **Unbounded leg count without minimum thresholds:** Rejected because fragmenting a rebalance across dust legs multiplies signing friction, ATA rent/compute overhead, and mid-session quote drift.

## Consequences

- Because the `<= 4` leg cap, `>= 0.05 SOL` gas reserve, and `$25`/`$5` minimum leg floor can leave residual weights unmoved, the UI and plan schema must strictly separate Target Allocation from Projected Post-Plan Allocation.
- Each direct leg relies on Jupiter multi-hop routing internally (which may still traverse USDC pools atomically inside one transaction) without exposing intermediate USDC custody between user signatures.
- Raw input sizing from `executableUsd` ratios avoids over-committing balances whose spot USD value exceeds their live executable value.
