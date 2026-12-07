import { Effect, Exit } from "effect";
import { describe, expect, it } from "vitest";
import {
  buildValidatedPlan,
  computePlanHash,
  maxAllowedImpactBps,
  maxTier2Cents,
  RebalanceSessionStore,
  validRebalancePlan,
  type BuildPlanInput,
  type RebalancePlan,
} from "../src/index.ts";

const WALLET = "H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SOL = "So11111111111111111111111111111111111111112";
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const CLIFF_MINT = "CliffToken111111111111111111111111111111111";

function makeValidMultiLegInput(): BuildPlanInput {
  return {
    wallet: WALLET,
    targets: [
      { mint: USDC, targetWeightBps: 6000, tier: "Tier1Core", allocCents: 600000 },
      { mint: SOL, targetWeightBps: 2500, tier: "Tier1Core", allocCents: 250000 },
      { mint: JUP, targetWeightBps: 1500, tier: "Tier2Capped", allocCents: 150000 },
    ],
    legs: [
      { inputMint: USDC, outputMint: SOL, amountAtomic: "2500000000", impactBps: 35 },
      { inputMint: USDC, outputMint: JUP, amountAtomic: "1500000000", impactBps: 140 },
    ],
  };
}

// spec/index.md, "Story: Truth-Gate Plan Validation"
describe("Story: Truth-Gate Plan Validation", () => {
  it("validates compliant plans into ValidRebalancePlan, computes deterministic 31-bit hashes, and blocks Cliff, Unroutable, impact, and Tier-2 cap violations", async () => {
    const program = Effect.gen(function* () {
      const store = yield* RebalanceSessionStore;
      const initialSession = yield* store.get("truth-session");
      expect(initialSession.phase).toBe("Draft");
      expect(initialSession.planHash).toBe(0);

      const validInput = makeValidMultiLegInput();
      const planA = yield* buildValidatedPlan(validInput);
      const planB = yield* buildValidatedPlan(validInput);
      expect(planA.planHash).toBe(planB.planHash);
      expect(planA.planHash).toBeGreaterThanOrEqual(1);
      expect(planA.planHash).toBeLessThanOrEqual(2147483647);
      expect(validRebalancePlan(planA)).toBe(true);
      expect(computePlanHash("trueliq-seed")).toBe(computePlanHash("trueliq-seed"));

      const cliffFail = yield* Effect.exit(
        buildValidatedPlan({
          wallet: WALLET,
          targets: [
            { mint: USDC, targetWeightBps: 9000, tier: "Tier1Core", allocCents: 900000 },
            { mint: CLIFF_MINT, targetWeightBps: 1000, tier: "Cliff", allocCents: 100000 },
          ],
          legs: [{ inputMint: USDC, outputMint: CLIFF_MINT, amountAtomic: "1000000000", impactBps: 80 }],
        }),
      );
      expect(Exit.isFailure(cliffFail)).toBe(true);

      const tier2CapFail = yield* Effect.exit(
        buildValidatedPlan({
          wallet: WALLET,
          targets: [
            { mint: USDC, targetWeightBps: 5000, tier: "Tier1Core", allocCents: 3000000 },
            { mint: JUP, targetWeightBps: 5000, tier: "Tier2Capped", allocCents: maxTier2Cents + 1 },
          ],
          legs: [{ inputMint: USDC, outputMint: JUP, amountAtomic: "25000010000", impactBps: 120 }],
        }),
      );
      expect(Exit.isFailure(tier2CapFail)).toBe(true);

      const impactFail = yield* Effect.exit(
        buildValidatedPlan({
          wallet: WALLET,
          targets: [{ mint: SOL, targetWeightBps: 10000, tier: "Tier1Core", allocCents: 500000 }],
          legs: [{ inputMint: USDC, outputMint: SOL, amountAtomic: "5000000000", impactBps: maxAllowedImpactBps + 1 }],
        }),
      );
      expect(Exit.isFailure(impactFail)).toBe(true);

      const rawCliffPlan: RebalancePlan = {
        targetWeightSumBps: 10000,
        totalLegs: 1,
        worstTargetTier: "Cliff",
        maxLegImpactBps: 50,
        maxTier2AllocCents: 0,
        cliffAllocCents: 10000,
        planHash: 777,
      };
      const rejectedSubmit = yield* Effect.exit(
        store.send("truth-session", { type: "submitPlan", plan: rawCliffPlan, now: 100 }),
      );
      expect(Exit.isFailure(rejectedSubmit)).toBe(true);

      const checked = yield* store.send("truth-session", {
        type: "submitPlan",
        plan: planA,
        now: 100,
      });
      expect(checked.phase).toBe("TruthChecked");
      expect(checked.planHash).toBe(planA.planHash);
      expect(checked.totalLegs).toBe(2);
    }).pipe(Effect.provide(RebalanceSessionStore.layer));

    await Effect.runPromise(program);
  });
});

// spec/index.md, "Story: Simulate-Before-Sign and Quote Refresh"
describe("Story: Simulate-Before-Sign and Quote Refresh", () => {
  it("blocks execution before simulation, blocks mismatched plan hashes, and permits multi-leg quote refreshes without losing progress", async () => {
    const program = Effect.gen(function* () {
      const store = yield* RebalanceSessionStore;
      const plan = yield* buildValidatedPlan(makeValidMultiLegInput());

      yield* store.send("sim-session", { type: "submitPlan", plan, now: 100 });

      const directBegin = yield* Effect.exit(store.beginLegWithReceipt("sim-session", 1, 105));
      expect(Exit.isFailure(directBegin)).toBe(true);

      const badHashSim = yield* Effect.exit(
        store.send("sim-session", {
          type: "recordSimulation",
          simulatedHash: plan.planHash === 1 ? 2 : plan.planHash - 1,
          quoteExpiresAt: 160,
          now: 105,
        }),
      );
      expect(Exit.isFailure(badHashSim)).toBe(true);

      const staleQuoteSim = yield* Effect.exit(
        store.send("sim-session", {
          type: "recordSimulation",
          simulatedHash: plan.planHash,
          quoteExpiresAt: 105,
          now: 105,
        }),
      );
      expect(Exit.isFailure(staleQuoteSim)).toBe(true);

      const sim1 = yield* store.send("sim-session", {
        type: "recordSimulation",
        simulatedHash: plan.planHash,
        quoteExpiresAt: 160,
        now: 110,
      });
      expect(sim1.phase).toBe("Simulated");
      expect(sim1.simulatedPlanHash).toBe(plan.planHash);

      yield* store.beginLegWithReceipt("sim-session", 1, 120);
      const afterLeg1 = yield* store.send("sim-session", { type: "confirmLeg", now: 130 });
      expect(afterLeg1.phase).toBe("Simulated");
      expect(afterLeg1.completedLegs).toBe(1);

      const refreshed = yield* store.send("sim-session", {
        type: "recordSimulation",
        simulatedHash: plan.planHash,
        quoteExpiresAt: 220,
        now: 140,
      });
      expect(refreshed.phase).toBe("Simulated");
      expect(refreshed.completedLegs).toBe(1);
      expect(refreshed.quoteExpiresAt).toBe(220);
    }).pipe(Effect.provide(RebalanceSessionStore.layer));

    await Effect.runPromise(program);
  });
});

// spec/index.md, "Story: Sequential Single-Flight Leg Execution"
describe("Story: Sequential Single-Flight Leg Execution", () => {
  it("enforces strict leg order, single-flight lock, Vibestack swap_dispatch receipts, and terminal Settled immutability", async () => {
    const program = Effect.gen(function* () {
      const store = yield* RebalanceSessionStore;
      const plan = yield* buildValidatedPlan(makeValidMultiLegInput());

      yield* store.send("exec-session", { type: "submitPlan", plan, now: 100 });
      yield* store.send("exec-session", {
        type: "recordSimulation",
        simulatedHash: plan.planHash,
        quoteExpiresAt: 200,
        now: 105,
      });

      const outOfOrder = yield* Effect.exit(store.beginLegWithReceipt("exec-session", 2, 110));
      expect(Exit.isFailure(outOfOrder)).toBe(true);

      const leg1 = yield* store.beginLegWithReceipt("exec-session", 1, 110);
      expect(leg1.state.phase).toBe("Executing");
      expect(leg1.state.inFlightLeg).toBe(1);
      expect(leg1.receipt.spec).toBe("index");
      expect(leg1.receipt.effect).toBe("swap_dispatch");
      expect(leg1.receipt.step).toBe("beginLeg");

      const doubleFlight = yield* Effect.exit(store.beginLegWithReceipt("exec-session", 1, 112));
      expect(Exit.isFailure(doubleFlight)).toBe(true);

      const mid = yield* store.send("exec-session", { type: "confirmLeg", now: 120 });
      expect(mid.phase).toBe("Simulated");
      expect(mid.completedLegs).toBe(1);
      expect(mid.inFlightLeg).toBe(0);

      const expiredBegin = yield* Effect.exit(store.beginLegWithReceipt("exec-session", 2, 200));
      expect(Exit.isFailure(expiredBegin)).toBe(true);

      const leg2 = yield* store.beginLegWithReceipt("exec-session", 2, 150);
      expect(leg2.state.phase).toBe("Executing");
      expect(leg2.state.inFlightLeg).toBe(2);
      expect(leg2.receipt.step).toBe("beginLeg");

      const settled = yield* store.send("exec-session", { type: "confirmLeg", now: 160 });
      expect(settled.phase).toBe("Settled");
      expect(settled.completedLegs).toBe(2);
      expect(settled.quoteExpiresAt).toBe(0);

      const postSettled = yield* Effect.exit(
        store.send("exec-session", { type: "failOrCancelLeg", now: 170 }),
      );
      expect(Exit.isFailure(postSettled)).toBe(true);
    }).pipe(Effect.provide(RebalanceSessionStore.layer));

    await Effect.runPromise(program);
  });
});

// spec/index.md, "Story: Safe Cancellation, Failure, and Quote Expiry"
describe("Story: Safe Cancellation, Failure, and Quote Expiry", () => {
  it("settles as Aborted or Expired before leg 1, PartialSettled after leg 1 on expiry or cancel, and locks all terminal phases", async () => {
    const program = Effect.gen(function* () {
      const store = yield* RebalanceSessionStore;
      const plan = yield* buildValidatedPlan(makeValidMultiLegInput());

      // Aborted before leg 1
      yield* store.send("abort-session", { type: "submitPlan", plan, now: 100 });
      const aborted = yield* store.send("abort-session", { type: "failOrCancelLeg", now: 105 });
      expect(aborted.phase).toBe("Aborted");
      expect(aborted.completedLegs).toBe(0);
      const afterAbort = yield* Effect.exit(
        store.send("abort-session", {
          type: "recordSimulation",
          simulatedHash: plan.planHash,
          quoteExpiresAt: 200,
          now: 110,
        }),
      );
      expect(Exit.isFailure(afterAbort)).toBe(true);

      // Expired before leg 1
      yield* store.send("expire-session", { type: "submitPlan", plan, now: 100 });
      yield* store.send("expire-session", {
        type: "recordSimulation",
        simulatedHash: plan.planHash,
        quoteExpiresAt: 150,
        now: 105,
      });
      const prematureExpiry = yield* Effect.exit(
        store.send("expire-session", { type: "expireQuote", now: 149 }),
      );
      expect(Exit.isFailure(prematureExpiry)).toBe(true);

      const expired = yield* store.send("expire-session", { type: "expireQuote", now: 150 });
      expect(expired.phase).toBe("Expired");
      expect(expired.completedLegs).toBe(0);

      // PartialSettled on expiry after leg 1
      yield* store.send("partial-expire", { type: "submitPlan", plan, now: 100 });
      yield* store.send("partial-expire", {
        type: "recordSimulation",
        simulatedHash: plan.planHash,
        quoteExpiresAt: 150,
        now: 105,
      });
      yield* store.beginLegWithReceipt("partial-expire", 1, 110);
      yield* store.send("partial-expire", { type: "confirmLeg", now: 120 });
      const partialExpired = yield* store.send("partial-expire", { type: "expireQuote", now: 150 });
      expect(partialExpired.phase).toBe("PartialSettled");
      expect(partialExpired.completedLegs).toBe(1);

      // PartialSettled on cancel after leg 1
      yield* store.send("partial-cancel", { type: "submitPlan", plan, now: 100 });
      yield* store.send("partial-cancel", {
        type: "recordSimulation",
        simulatedHash: plan.planHash,
        quoteExpiresAt: 200,
        now: 105,
      });
      yield* store.beginLegWithReceipt("partial-cancel", 1, 110);
      yield* store.send("partial-cancel", { type: "confirmLeg", now: 120 });
      yield* store.beginLegWithReceipt("partial-cancel", 2, 130);
      const partialCancelled = yield* store.send("partial-cancel", {
        type: "failOrCancelLeg",
        now: 135,
      });
      expect(partialCancelled.phase).toBe("PartialSettled");
      expect(partialCancelled.completedLegs).toBe(1);
      expect(partialCancelled.inFlightLeg).toBe(0);

      const afterPartial = yield* Effect.exit(
        store.send("partial-cancel", { type: "confirmLeg", now: 140 }),
      );
      expect(Exit.isFailure(afterPartial)).toBe(true);
    }).pipe(Effect.provide(RebalanceSessionStore.layer));

    await Effect.runPromise(program);
  });
});
