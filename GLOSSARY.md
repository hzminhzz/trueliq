# TrueLiq

Portfolio liquidity valuation, real-world asset eligibility screening, and bounded rebalance execution on Solana. Distinguishes nominal spot balances from executable exit proceeds and enforces eligibility and simulation gates before wallet signing.

## Language

### Portfolio Valuation & Liquidity

**Spot Value**:
The nominal USD value of a holding or portfolio calculated by multiplying token balance by reported market spot price.
_Avoid_: Paper NAV, mark-to-market value, nominal balance

**Executable Value**:
The net USD proceeds realizable by selling a holding directly into USDC at live routed DEX liquidity, retaining quoted proceeds even under severe impact and reserving zero strictly for Stranded holdings.
_Avoid_: Liquidation value, realized value, pool-implied value

**Analyzed NAV**:
The aggregate Spot Value of a wallet's liquid-evaluated holdings, strictly excluding Dust, Unpriced, and Unquoted Tail positions from both numerator and denominator.
_Avoid_: Total NAV, portfolio value, net worth

**Phantom Haircut**:
The non-negative shortfall between Spot Value and Executable Value over Analyzed NAV, clamped to zero whenever executable proceeds exceed spot price.
_Avoid_: Slippage, liquidity discount, paper loss

**Positive Spread**:
A holding whose live executable exit proceeds exceed its reported Spot Value, contributing zero Phantom Haircut.
_Avoid_: Negative haircut, arb gain

**Severe Haircut**:
A routable holding whose live exit price impact is 50% or higher while still retaining a positive Executable Value.
_Avoid_: Stranded, illiquid, zeroed-out

**Stranded**:
A holding with no executable swap route or an on-chain token restriction (default-frozen or non-transferable) that prevents sale, valued at zero Executable Value and excluded from sell legs.
_Avoid_: Dead token, rugged token, illiquid

**Dust**:
A holding whose Spot Value is below $10, excluded from Analyzed NAV and rebalance legs.
_Avoid_: Small balance, micro-position, residual

**Unpriced**:
A holding with no verifiable market price, bucketed separately from Analyzed NAV and never counted as a 100% Phantom Haircut.
_Avoid_: Zero-value token, spam token, unknown token

**Unquoted Tail**:
Priced non-stable holdings ranked outside the top five positions by Spot Value, excluded from Analyzed NAV and live exit quoting.
_Avoid_: Long tail, remaining holdings, extra tokens

### RWA Truth Classification

**Truth Tier**:
A TrueLiq-computed eligibility classification for a tokenized real-world asset derived from two-way routed depth, token transfer fees, and token-program restrictions; never a third-party market-data field.
_Avoid_: Rating, quality score, CoinGecko tier

**Tier-1 Core**:
A tokenized real-world asset or base settlement asset (including SOL and USDC) that passes $100,000 buy and $25,000 exit probes within the 2.5% Effective Impact ceiling with no blocking token restrictions.
_Avoid_: Core asset, blue-chip RWA, unrestricted RWA

**Tier-2 Capped**:
A tokenized real-world asset that passes $10,000 and $25,000 buy plus $25,000 exit probes within the 2.5% Effective Impact ceiling, but fails $100,000 buy depth or carries a $25,000 post-trade exposure cap.
_Avoid_: Mid-tier RWA, limited RWA, gold sleeve

**Cliff**:
A tokenized real-world asset that routes at small size but fails $25,000 buy or exit liquidity beyond the 2.5% Effective Impact ceiling, barred from rebalance targets.
_Avoid_: Thin RWA, high-slippage RWA, warning asset

**Unroutable**:
A tokenized real-world asset with no $1,000 swap route, a blocking token restriction (default-frozen or non-transferable), or Spoof Risk, barred from rebalance targets.
_Avoid_: Unsupported asset, KYC token, blocked asset

**Spoof Risk**:
A token whose ticker or name mimics an institutional real-world asset while failing canonical mint and issuer verification.
_Avoid_: Fake token, scam token, look-alike

**Effective Impact**:
The conservative all-in execution drag of a trade, defined as the greater of quoted price impact plus token transfer fee and actual execution shortfall against spot price.
_Avoid_: Price impact, slippage, total fee

### Allocation, Stress Testing & Rebalancing

**Target Allocation**:
The desired portfolio weights across eligible sleeves summing strictly to 100% after Tier-2 cap clamping and pro-rata redistribution into Tier-1 Core.
_Avoid_: Target portfolio, ideal weights, rebalance weights

**Projected Post-Plan Allocation**:
The estimated portfolio weights after executing the bounded rebalance legs, explicitly accounting for the unswapped SOL Gas Reserve, Stranded or Unpriced holdings, and sub-threshold deltas.
_Avoid_: Final allocation, post-trade weights, target weights

**SOL Gas Reserve**:
The minimum 0.05 SOL balance always left unswapped to pay priority fees and fund up to four newly created token accounts.
_Avoid_: Fee buffer, rent reserve, gas cushion

**Historical Coverage**:
The share of a wallet's current analyzed weight represented by holdings with price history over the aligned 365-day stress-test calendar.
_Avoid_: Overlap ratio, data completeness, backtest coverage

**Worst-10 SOL Crash Days**:
The ten calendar days with the lowest SOL daily returns inside the aligned 365-day calendar, used to compare average crash-day returns of the current portfolio against the Target Allocation.
_Avoid_: Stress window, drawdown days, tail-risk sample

**Executable Plan**:
A bounded set of one to four direct swap legs pairing overweight analyzed holdings with underweight eligible targets above the minimum leg size ($25 in Watch Mode, $5 for connected wallets).
_Avoid_: Trade list, swap batch, rebalance order

**Rebalance Leg**:
A single direct swap from one overweight analyzed holding to one underweight eligible target asset, routed atomically without an intermediate cash hub.
_Avoid_: Hop, trade, swap step

**Rebalance Session**:
The single-flight execution lifecycle governing one Executable Plan from truth validation through pre-sign simulation, sequential leg signing with on-chain confirmation, and terminal settlement (`Settled`, `PartialSettled`, `Aborted`, or `Expired`).
_Avoid_: Rebalance job, swap flow, transaction batch

**Watch Mode**:
Read-only portfolio valuation and live pre-sign transaction simulation against a public Solana address or curated Whale Preset without wallet signing keys.
_Avoid_: Demo mode, paper mode, preview mode

**Audit Bundle**:
The exportable, verifiable JSON and Markdown record capturing valuation snapshots, Truth Tier classifications, stress-test inputs, simulation outputs, and Rebalance Session transitions.
_Avoid_: Risk dossier, export file, report
