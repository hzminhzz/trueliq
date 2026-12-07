# TrueLiq Rebalance Machine

TrueLiq plans and executes multi-asset Solana portfolio rebalances behind two
formal safety gates: a **Truth Gate** that rejects unsafe liquidity tiers,
excessive leg impact, and over-capped Tier-2 allocations before any wallet
signature is requested, and a **Simulate-Before-Sign** gate that binds
sequential single-flight leg execution to an unexpired, hash-matched Jupiter
simulation. All timestamps are whole session-relative seconds, weights and price impacts
are whole basis points (0 to 10000), and USD caps are whole cents.

## Domain

### Rebalance plan and session state

A rebalance session progresses from `Draft` through `TruthChecked`,
`Simulated`, and `Executing` into a terminal outcome (`Settled`,
`PartialSettled`, `Aborted`, or `Expired`). State stays flat and scalar so
every safety obligation proves directly in Dafny without unbounded collections.

```quint
type Phase =
  | Draft
  | TruthChecked
  | Simulated
  | Executing
  | Settled
  | PartialSettled
  | Aborted
  | Expired

type WorstTier =
  | Tier1Core
  | Tier2Capped
  | Cliff
  | Unroutable

type RebalancePlan = {
  targetWeightSumBps: int,
  totalLegs: int,
  worstTargetTier: WorstTier,
  maxLegImpactBps: int,
  maxTier2AllocCents: int,
  cliffAllocCents: int,
  planHash: int,
}

type RebalanceSession = {
  phase: Phase,
  targetWeightSumBps: int,
  totalLegs: int,
  worstTargetTier: WorstTier,
  maxLegImpactBps: int,
  maxTier2AllocCents: int,
  cliffAllocCents: int,
  planHash: int,
  simulatedPlanHash: int,
  quoteExpiresAt: int,
  inFlightLeg: int,
  completedLegs: int,
  clock: int,
}
```

### Policy caps and bounds

Target portfolios accept up to four sequential legs, at most 250 bps worst-leg
price impact, at most $25,000 (`2500000` cents) in Tier-2 capped assets, zero
Cliff/Unroutable exposure, and a positive 31-bit plan hash.

```quint
pure val maxAllowedImpactBps = 250
pure val maxTier2Cents = 2500000
pure val maxLegs = 4
pure val maxPlanHash = 2147483647
```

### Validated rebalance plan check

A `RebalancePlan` passes the Truth Gate only when target weights sum to 100%
(`10000` bps), leg count is within `1..maxLegs`, the worst target tier is
`Tier1Core` or `Tier2Capped`, worst-leg impact and Tier-2 cents stay within
policy caps, Cliff allocation is zero, and the plan hash is a positive 31-bit
integer.

```quint
pure def validRebalancePlan(p: RebalancePlan): bool =
  p.targetWeightSumBps == 10000 and
  p.totalLegs >= 1 and
  p.totalLegs <= maxLegs and
  (p.worstTargetTier == Tier1Core or p.worstTargetTier == Tier2Capped) and
  p.maxLegImpactBps >= 0 and
  p.maxLegImpactBps <= maxAllowedImpactBps and
  p.maxTier2AllocCents >= 0 and
  p.maxTier2AllocCents <= maxTier2Cents and
  p.cliffAllocCents == 0 and
  p.planHash >= 1 and
  p.planHash <= maxPlanHash
```

### Inductive safety invariants

Every reachable session preserves clean `Draft` fields, valid weights and caps
after `Draft`, zero Cliff or Unroutable exposure after `Draft`, hash-matched
simulation before execution, bounded single-flight leg counters, and a
non-negative clock with valid plan hash after `Draft`.

```quint
pure def alwaysDraftClean(s: RebalanceSession): bool =
  (s.phase == Draft implies s.planHash == 0) and
  (s.phase == Draft implies s.simulatedPlanHash == 0) and
  (s.phase == Draft implies s.quoteExpiresAt == 0) and
  (s.phase == Draft implies s.inFlightLeg == 0) and
  (s.phase == Draft implies s.completedLegs == 0)

pure def alwaysWeightsAndCapsValid(s: RebalanceSession): bool =
  (s.phase != Draft implies s.targetWeightSumBps == 10000) and
  (s.phase != Draft implies (s.totalLegs >= 1 and s.totalLegs <= maxLegs)) and
  (s.phase != Draft implies (s.maxLegImpactBps >= 0 and s.maxLegImpactBps <= maxAllowedImpactBps)) and
  (s.phase != Draft implies (s.maxTier2AllocCents >= 0 and s.maxTier2AllocCents <= maxTier2Cents))

pure def alwaysNoUnsafeAssetsAfterDraft(s: RebalanceSession): bool =
  (s.phase != Draft implies (s.worstTargetTier == Tier1Core or s.worstTargetTier == Tier2Capped)) and
  (s.phase != Draft implies s.cliffAllocCents == 0)

pure def alwaysExecutionRequiresValidSimulation(s: RebalanceSession): bool =
  ((s.phase == Simulated or s.phase == Executing or s.phase == Settled or s.phase == PartialSettled or s.phase == Expired) implies
    s.simulatedPlanHash == s.planHash) and
  (s.phase == TruthChecked implies (s.simulatedPlanHash == 0 and s.quoteExpiresAt == 0)) and
  ((s.phase == Simulated or s.phase == Executing) implies s.quoteExpiresAt > 0) and
  ((s.phase == Settled or s.phase == PartialSettled or s.phase == Aborted or s.phase == Expired) implies
    s.quoteExpiresAt == 0)

pure def alwaysSingleFlightBoundedLegs(s: RebalanceSession): bool =
  s.completedLegs >= 0 and
  s.completedLegs <= s.totalLegs and
  (s.phase == Executing implies s.inFlightLeg == s.completedLegs + 1) and
  (s.phase != Executing implies s.inFlightLeg == 0) and
  ((s.phase == TruthChecked or s.phase == Aborted or s.phase == Expired) implies s.completedLegs == 0) and
  ((s.phase == Simulated or s.phase == Executing) implies s.completedLegs < s.totalLegs) and
  (s.phase == Settled implies s.completedLegs == s.totalLegs) and
  (s.phase == PartialSettled implies (s.completedLegs >= 1 and s.completedLegs < s.totalLegs))

pure def alwaysClockAndPlanHashValid(s: RebalanceSession): bool =
  s.clock >= 0 and
  (s.phase != Draft implies (s.planHash >= 1 and s.planHash <= maxPlanHash))
```

### Monotonic clock and terminal immutability

Session time never moves backwards, and once a session enters any terminal
state (`Settled`, `PartialSettled`, `Aborted`, or `Expired`) no further
transition can modify it.

```quint
pure def stepClockMonotonic(before: RebalanceSession, after: RebalanceSession): bool =
  after.clock >= before.clock

pure def stepTerminalStatesFinal(before: RebalanceSession, after: RebalanceSession): bool =
  (before.phase == Settled or
   before.phase == PartialSettled or
   before.phase == Aborted or
   before.phase == Expired) implies (after == before)
```

## Story: Truth-Gate Plan Validation

> As a Solana portfolio owner, I want TrueLiq to verify target weights,
> worst-leg price impact, liquidity tiers, and Tier-2 dollar caps before my
> session leaves Draft so unsafe or unroutable assets can never reach wallet
> signing.

### A new session starts cleanly in Draft

```quint
pure val initial: RebalanceSession = {
  phase: Draft,
  targetWeightSumBps: 0,
  totalLegs: 0,
  worstTargetTier: Tier1Core,
  maxLegImpactBps: 0,
  maxTier2AllocCents: 0,
  cliffAllocCents: 0,
  planHash: 0,
  simulatedPlanHash: 0,
  quoteExpiresAt: 0,
  inFlightLeg: 0,
  completedLegs: 0,
  clock: 0,
}
```

### Submitting a plan advances Draft into TruthChecked only when validRebalancePlan holds

```quint
pure def canSubmitPlan(s: RebalanceSession, plan: RebalancePlan, now: int): bool =
  s.phase == Draft and
  validRebalancePlan(plan) and
  now >= s.clock

pure def submitPlan(s: RebalanceSession, plan: RebalancePlan, now: int): RebalanceSession = {
  ...s,
  phase: TruthChecked,
  targetWeightSumBps: plan.targetWeightSumBps,
  totalLegs: plan.totalLegs,
  worstTargetTier: plan.worstTargetTier,
  maxLegImpactBps: plan.maxLegImpactBps,
  maxTier2AllocCents: plan.maxTier2AllocCents,
  cliffAllocCents: plan.cliffAllocCents,
  planHash: plan.planHash,
  clock: now,
}
```

## Story: Simulate-Before-Sign and Quote Refresh

> As a trader executing a multi-leg rebalance, I want every swap leg to require
> a fresh, plan-hash-matched Jupiter simulation and allow quote refreshes
> between completed legs without losing progress.

### Recording a simulation binds a future quote expiry to the active plan hash

From `TruthChecked` or `Simulated` (where `alwaysSingleFlightBoundedLegs`
guarantees `inFlightLeg == 0`), recording a simulation with a hash matching
`s.planHash` and a strictly future `quoteExpiresAt` enters or refreshes
`Simulated` while preserving `completedLegs`.

```quint
pure def canRecordSimulation(
  s: RebalanceSession,
  simulatedHash: int,
  quoteExpiresAt: int,
  now: int,
): bool =
  (s.phase == TruthChecked or s.phase == Simulated) and
  simulatedHash == s.planHash and
  quoteExpiresAt > now and
  now >= s.clock

pure def recordSimulation(
  s: RebalanceSession,
  simulatedHash: int,
  quoteExpiresAt: int,
  now: int,
): RebalanceSession = {
  ...s,
  phase: Simulated,
  simulatedPlanHash: simulatedHash,
  quoteExpiresAt: quoteExpiresAt,
  clock: now,
}

pure def stepSimulationSetsFutureQuote(
  before: RebalanceSession,
  via: str,
  after: RebalanceSession,
): bool =
  via == "recordSimulation" implies after.quoteExpiresAt > after.clock
```

## Story: Sequential Single-Flight Leg Execution

> As a wallet owner signing sequential Jupiter swaps, I want TrueLiq to permit
> only one leg in flight at a time, in strict order, only while the simulation
> quote is unexpired, and settle cleanly after the final leg confirms.

### Starting a leg requires Simulated state, next sequential leg index, and unexpired quote

Because `alwaysSingleFlightBoundedLegs` and
`alwaysExecutionRequiresValidSimulation` hold inductively on `Simulated`,
checking `s.phase == Simulated` guarantees `inFlightLeg == 0`,
`simulatedPlanHash == planHash`, and `completedLegs < totalLegs`, so
`legIndex == s.completedLegs + 1` stays within `1..totalLegs`.

```quint
pure def canBeginLeg(s: RebalanceSession, legIndex: int, now: int): bool =
  s.phase == Simulated and
  legIndex == s.completedLegs + 1 and
  now < s.quoteExpiresAt and
  now >= s.clock

pure def beginLeg(s: RebalanceSession, legIndex: int, now: int): RebalanceSession = {
  ...s,
  phase: Executing,
  inFlightLeg: legIndex,
  clock: now,
}

pure def stepExecutingRequiresUnexpiredQuote(
  before: RebalanceSession,
  via: str,
  after: RebalanceSession,
): bool =
  via == "beginLeg" implies after.clock < after.quoteExpiresAt

pure def stepSingleFlightBeginLeg(
  before: RebalanceSession,
  via: str,
  after: RebalanceSession,
): bool =
  via == "beginLeg" implies before.inFlightLeg == 0
```

### Confirming an in-flight leg advances to Simulated or settles on the final leg

```quint
pure def canConfirmLeg(s: RebalanceSession, now: int): bool =
  s.phase == Executing and
  now >= s.clock

pure def confirmLeg(s: RebalanceSession, now: int): RebalanceSession =
  if (s.completedLegs + 1 == s.totalLegs) {
    ...s,
    phase: Settled,
    inFlightLeg: 0,
    completedLegs: s.completedLegs + 1,
    quoteExpiresAt: 0,
    clock: now,
  } else {
    ...s,
    phase: Simulated,
    inFlightLeg: 0,
    completedLegs: s.completedLegs + 1,
    clock: now,
  }
```

### Multi-leg execution and full settlement are reachable

```quint
pure def sometimesMultiLegInFlight(s: RebalanceSession): bool =
  s.phase == Executing and s.inFlightLeg == 2 and s.completedLegs == 1

pure def sometimesSettled(s: RebalanceSession): bool =
  s.phase == Settled and s.completedLegs == s.totalLegs and s.totalLegs >= 1
```

## Story: Safe Cancellation, Failure, and Quote Expiry

> As a trader whose wallet rejects a signature or whose quote expires mid-plan,
> I want TrueLiq to record PartialSettled whenever at least one leg already
> confirmed on-chain, and Aborted or Expired when zero legs executed.

### Failing or cancelling transitions to PartialSettled after progress or Aborted before leg 1

```quint
pure def canFailOrCancelLeg(s: RebalanceSession, now: int): bool =
  (s.phase == TruthChecked or s.phase == Simulated or s.phase == Executing) and
  now >= s.clock

pure def failOrCancelLeg(s: RebalanceSession, now: int): RebalanceSession = {
  ...s,
  phase: if (s.completedLegs > 0) PartialSettled else Aborted,
  inFlightLeg: 0,
  quoteExpiresAt: 0,
  clock: now,
}
```

### Quote expiry transitions to PartialSettled after progress or Expired before leg 1

```quint
pure def canExpireQuote(s: RebalanceSession, now: int): bool =
  (s.phase == Simulated or s.phase == Executing) and
  now >= s.quoteExpiresAt and
  now >= s.clock

pure def expireQuote(s: RebalanceSession, now: int): RebalanceSession = {
  ...s,
  phase: if (s.completedLegs > 0) PartialSettled else Expired,
  inFlightLeg: 0,
  quoteExpiresAt: 0,
  clock: now,
}

pure def stepExpiryRequiresElapsedQuote(
  before: RebalanceSession,
  via: str,
  after: RebalanceSession,
): bool =
  via == "expireQuote" implies after.clock >= before.quoteExpiresAt

pure def stepExpiryWithProgressIsPartialSettled(
  before: RebalanceSession,
  via: str,
  after: RebalanceSession,
): bool =
  ((via == "expireQuote" or via == "failOrCancelLeg") and before.completedLegs > 0) implies
    after.phase == PartialSettled
```

### PartialSettled, Aborted, and Expired terminal outcomes are reachable

```quint
pure def sometimesPartialSettled(s: RebalanceSession): bool =
  s.phase == PartialSettled and s.completedLegs > 0 and s.completedLegs < s.totalLegs

pure def sometimesAborted(s: RebalanceSession): bool =
  s.phase == Aborted and s.completedLegs == 0

pure def sometimesExpired(s: RebalanceSession): bool =
  s.phase == Expired and s.completedLegs == 0
```

## Domain: Simulation Bounds and Witnesses

### Simulator parameter domains and deterministic reachability witnesses

Simulation domains live only in `<param>Values` and deterministic
`eval_witness_*` paths; no artificial clock cap enters production guards.

```quint
pure val sampleTier1Plan: RebalancePlan = {
  targetWeightSumBps: 10000,
  totalLegs: 1,
  worstTargetTier: Tier1Core,
  maxLegImpactBps: 40,
  maxTier2AllocCents: 0,
  cliffAllocCents: 0,
  planHash: 101,
}

pure val sampleMultiLegPlan: RebalancePlan = {
  targetWeightSumBps: 10000,
  totalLegs: 2,
  worstTargetTier: Tier2Capped,
  maxLegImpactBps: 180,
  maxTier2AllocCents: 1500000,
  cliffAllocCents: 0,
  planHash: 202,
}

pure val invalidCliffPlan: RebalancePlan = {
  targetWeightSumBps: 10000,
  totalLegs: 2,
  worstTargetTier: Cliff,
  maxLegImpactBps: 400,
  maxTier2AllocCents: 3000000,
  cliffAllocCents: 50000,
  planHash: 303,
}

pure val planValues = Set(sampleTier1Plan, sampleMultiLegPlan, invalidCliffPlan)
pure val nowValues = Set(-1, 0, 10, 20, 30, 40)
pure val quoteExpiresAtValues = Set(0, 15, 25, 35, 50)
pure val simulatedHashValues = Set(0, 101, 202, 999)
pure val legIndexValues = Set(0, 1, 2, 3)

pure val eval_witness_sometimesSettled = (
  ("submitPlan", sampleTier1Plan, 10),
  ("recordSimulation", 101, 25, 10),
  ("beginLeg", 1, 10),
  ("confirmLeg", 20),
)

pure val eval_witness_sometimesMultiLegInFlight = (
  ("submitPlan", sampleMultiLegPlan, 10),
  ("recordSimulation", 202, 25, 10),
  ("beginLeg", 1, 10),
  ("confirmLeg", 20),
  ("recordSimulation", 202, 50, 20),
  ("beginLeg", 2, 30),
)

pure val eval_witness_sometimesPartialSettled = (
  ("submitPlan", sampleMultiLegPlan, 10),
  ("recordSimulation", 202, 25, 10),
  ("beginLeg", 1, 10),
  ("confirmLeg", 20),
  ("expireQuote", 30),
)

pure val eval_witness_sometimesAborted = (
  ("submitPlan", sampleTier1Plan, 10),
  ("failOrCancelLeg", 10),
)

pure val eval_witness_sometimesExpired = (
  ("submitPlan", sampleTier1Plan, 10),
  ("recordSimulation", 101, 25, 10),
  ("expireQuote", 30),
)
```
