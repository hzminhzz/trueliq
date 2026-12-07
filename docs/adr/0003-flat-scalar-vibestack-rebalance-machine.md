---
status: accepted
---

# Flat Scalar Vibestack Model for the Rebalance State Machine

We model `packages/rebalance-machine` in Vibestack `0.4.0` (`--mode typescript`) using flat scalar aggregates only—integer bps (`0..10_000`), USD cents, session-relative seconds (`clock >= 0`), and a positive 31-bit `planHash`—with zero `List` or `Map` structures in Quint state. Concrete leg arrays are validated and collapsed into scalar summaries inside the `ValidRebalancePlan` boundary constructor, quote refreshes between legs are permitted via `recordSimulation`, plan expiry with `completedLegs > 0` forces `PartialSettled` (never silently rolling back settled legs), `confirmLeg` requires prior server-side on-chain signature verification with zero `/v1/rpc-relay` endpoint, and transitions emit compile-time `Accepted`/`Receipt` proofs.

Keeping the formal model flat avoids state-space explosion and solver timeouts while still proving every safety invariant over multi-leg settlement. The verified build passed `80/80` Dafny obligations (`0` unproved), `12,000` Quint simulation traces, `405` replay traces, `1,000` conformance walks with `576` receipts, and `43/43` `vibestack mutate` kills.

## Considered Options

- **Full per-leg `List`/`Map` state inside Quint/Dafny:** Rejected because dynamic collections and per-leg quote structs bloat SMT/Dafny proof obligations and Quint state exploration without strengthening the core settlement invariants (monotonic leg progress, expiry handling, and hash-bound execution).
- **Hand-written TypeScript state machine without Vibestack proofs:** Rejected because partial-settlement transitions, inter-leg quote refreshes, and stale-plan rejection are easy to regress subtly during UI or API refactors.
- **Client-trusted confirmation or generic `/v1/rpc-relay`:** Rejected because trusting client-reported signatures breaks settlement integrity and a generic RPC relay expands abuse and key-leakage surface.

## Consequences

- Any new per-leg invariant (such as leg-count bounds, mint eligibility, or input sizing) must be enforced inside the `ValidRebalancePlan` boundary constructor and hashed into `planHash`, keeping the verified machine interface scalar-only.
- Between-leg quote drift is handled explicitly through `recordSimulation` rather than mutating plan identity, and expiry after any settled leg is strictly represented as `PartialSettled` so callers can never confuse partial execution with a clean abort.
- Confirmation latency includes a server-side Solana RPC signature check before `confirmLeg` advances state and issues a `Receipt`.
