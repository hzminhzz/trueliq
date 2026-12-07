import { Context, Data, Effect, Layer, Ref } from "effect";
import {
  fileReceipt,
  type Accepted,
  type Proven,
  type Receipt,
} from "../gen/_machine.ts";
import {
  apply,
  decodeEvent,
  decodeState,
  enabled,
  initial,
  inv,
  Machine,
  machineOver,
  maxAllowedImpactBps,
  maxLegs,
  maxPlanHash,
  maxTier2Cents,
  NotAnEvent,
  NotAState,
  Rejected,
  Schemas,
  step,
  validRebalancePlan,
  type Event,
  type Phase,
  type RebalancePlan,
  type RebalanceSession,
  type ValidRebalancePlan,
  type WorstTier,
} from "../gen/index.effect.ts";

export {
  apply,
  decodeEvent,
  decodeState,
  enabled,
  fileReceipt,
  initial,
  inv,
  maxAllowedImpactBps,
  maxLegs,
  maxPlanHash,
  maxTier2Cents,
  NotAnEvent,
  NotAState,
  Rejected,
  Schemas,
  step,
  validRebalancePlan,
  type Accepted,
  type Event,
  type Phase,
  type Proven,
  type RebalancePlan,
  type RebalanceSession,
  type Receipt,
  type ValidRebalancePlan,
  type WorstTier,
};

export interface PlanLegInput {
  readonly inputMint: string;
  readonly outputMint: string;
  readonly amountAtomic: string;
  readonly impactBps: number;
}

export interface TargetAllocationInput {
  readonly mint: string;
  readonly targetWeightBps: number;
  readonly tier: WorstTier;
  readonly allocCents: number;
}

export interface PlanHashInput {
  readonly wallet?: string;
  readonly targetWeightSumBps: number;
  readonly legs: ReadonlyArray<PlanLegInput>;
  readonly worstTargetTier: WorstTier;
  readonly maxLegImpactBps: number;
  readonly maxTier2AllocCents: number;
  readonly cliffAllocCents: number;
}

export interface BuildPlanInput {
  readonly wallet?: string;
  readonly targets: ReadonlyArray<TargetAllocationInput>;
  readonly legs: ReadonlyArray<PlanLegInput>;
}

export class PlanValidationError extends Data.TaggedError("PlanValidationError")<{
  readonly reasons: ReadonlyArray<string>;
  readonly candidate: RebalancePlan;
}> {}

export type BeginLegEvent = Extract<Event, { readonly type: "beginLeg" }>;
export type SwapDispatchReceipt = Receipt<"index", "swap_dispatch", "beginLeg">;

export interface BeginLegWithReceiptResult {
  readonly state: Proven<RebalanceSession, "index", BeginLegEvent>;
  readonly receipt: SwapDispatchReceipt;
}

const TIER_SEVERITY: Record<WorstTier, number> = {
  Tier1Core: 0,
  Tier2Capped: 1,
  Cliff: 2,
  Unroutable: 3,
};

function canonicalSerialize(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalSerialize(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((k) => record[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalSerialize(record[k])}`).join(",")}}`;
}

export function computePlanHash(input: PlanHashInput | string): number {
  const payload = typeof input === "string" ? input : canonicalSerialize(input);
  let hash = 0x811c9dc5;
  for (let i = 0; i < payload.length; i++) {
    hash ^= payload.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const positive31 = (hash >>> 0) & maxPlanHash;
  return positive31 === 0 ? 1 : positive31;
}

export function buildValidatedPlan(
  input: BuildPlanInput,
): Effect.Effect<ValidRebalancePlan, PlanValidationError> {
  return Effect.suspend(() => {
    const reasons: string[] = [];

    let targetWeightSumBps = 0;
    let worstTargetTier: WorstTier = "Tier1Core";
    let hasActiveTarget = false;
    let maxTier2AllocCents = 0;
    let cliffAllocCents = 0;

    for (const target of input.targets) {
      if (!Number.isSafeInteger(target.targetWeightBps) || target.targetWeightBps < 0) {
        reasons.push(`target ${target.mint} weight bps must be a non-negative integer`);
      } else {
        targetWeightSumBps += target.targetWeightBps;
      }

      if (!Number.isSafeInteger(target.allocCents) || target.allocCents < 0) {
        reasons.push(`target ${target.mint} allocation cents must be a non-negative integer`);
      }

      if (target.targetWeightBps > 0 || target.allocCents > 0) {
        hasActiveTarget = true;
        if (TIER_SEVERITY[target.tier] > TIER_SEVERITY[worstTargetTier]) {
          worstTargetTier = target.tier;
        }
        if (target.tier === "Tier2Capped") {
          maxTier2AllocCents += target.allocCents;
        } else if (target.tier === "Cliff" || target.tier === "Unroutable") {
          cliffAllocCents += target.allocCents;
        }
      }
    }

    if (!hasActiveTarget) {
      worstTargetTier = "Unroutable";
      reasons.push("at least one active target allocation is required");
    }

    let maxLegImpactBps = 0;
    for (const leg of input.legs) {
      if (!Number.isSafeInteger(leg.impactBps) || leg.impactBps < 0) {
        reasons.push(`leg ${leg.inputMint}->${leg.outputMint} impactBps must be a non-negative integer`);
      } else if (leg.impactBps > maxLegImpactBps) {
        maxLegImpactBps = leg.impactBps;
      }
    }

    const totalLegs = input.legs.length;
    const planHash = computePlanHash({
      wallet: input.wallet,
      targetWeightSumBps,
      legs: input.legs,
      worstTargetTier,
      maxLegImpactBps,
      maxTier2AllocCents,
      cliffAllocCents,
    });

    const candidate: RebalancePlan = {
      targetWeightSumBps,
      totalLegs,
      worstTargetTier,
      maxLegImpactBps,
      maxTier2AllocCents,
      cliffAllocCents,
      planHash,
    };

    if (candidate.targetWeightSumBps !== 10000) {
      reasons.push(`target weights must sum to 10000 bps (got ${candidate.targetWeightSumBps})`);
    }
    if (candidate.totalLegs < 1 || candidate.totalLegs > maxLegs) {
      reasons.push(`total legs must be in 1..${maxLegs} (got ${candidate.totalLegs})`);
    }
    if (candidate.worstTargetTier !== "Tier1Core" && candidate.worstTargetTier !== "Tier2Capped") {
      reasons.push(`unsafe target tier blocked by Truth Gate: ${candidate.worstTargetTier}`);
    }
    if (candidate.maxLegImpactBps < 0 || candidate.maxLegImpactBps > maxAllowedImpactBps) {
      reasons.push(`max leg impact ${candidate.maxLegImpactBps} bps exceeds cap ${maxAllowedImpactBps} bps`);
    }
    if (candidate.maxTier2AllocCents < 0 || candidate.maxTier2AllocCents > maxTier2Cents) {
      reasons.push(`Tier-2 allocation ${candidate.maxTier2AllocCents} cents exceeds cap ${maxTier2Cents} cents`);
    }
    if (candidate.cliffAllocCents !== 0) {
      reasons.push(`Cliff/Unroutable allocation must be 0 cents (got ${candidate.cliffAllocCents})`);
    }

    if (reasons.length > 0 || !validRebalancePlan(candidate)) {
      return Effect.fail(new PlanValidationError({ reasons, candidate }));
    }

    return Effect.succeed(candidate);
  });
}

const DEFAULT_MAX_SESSIONS = 1024;

interface SessionEntry {
  readonly machine: Machine.Shape;
  readonly receipts: Ref.Ref<ReadonlyArray<SwapDispatchReceipt>>;
}

export interface RebalanceSessionStoreShape {
  readonly get: (sessionId: string) => Effect.Effect<RebalanceSession>;
  readonly send: <E extends Event>(
    sessionId: string,
    event: E,
  ) => Effect.Effect<Proven<RebalanceSession, "index", E>, Rejected>;
  readonly receive: (
    sessionId: string,
    raw: unknown,
  ) => Effect.Effect<Proven<RebalanceSession, "index", Event>, NotAnEvent | Rejected>;
  readonly beginLegWithReceipt: (
    sessionId: string,
    legIndex: number,
    now: number,
  ) => Effect.Effect<BeginLegWithReceiptResult, Rejected>;
  readonly lastReceipts: (
    sessionId: string,
  ) => Effect.Effect<ReadonlyArray<SwapDispatchReceipt>>;
}

export class RebalanceSessionStore extends Context.Service<
  RebalanceSessionStore,
  RebalanceSessionStoreShape
>()("@trueliq/rebalance-machine/RebalanceSessionStore") {
  static makeLayer(maxSessions: number = DEFAULT_MAX_SESSIONS): Layer.Layer<RebalanceSessionStore> {
    return Layer.effect(
      RebalanceSessionStore,
      Effect.gen(function* () {
        const cap = Math.max(1, maxSessions);
        const sessions = yield* Ref.make(new Map<string, SessionEntry>());

        const getOrCreate = (sessionId: string) =>
          Effect.gen(function* () {
            const current = yield* Ref.get(sessions);
            const existing = current.get(sessionId);
            if (existing !== undefined) {
              return existing;
            }

            const stateRef = yield* Ref.make<RebalanceSession>(initial);
            const receiptsRef = yield* Ref.make<ReadonlyArray<SwapDispatchReceipt>>([]);
            const createdMachine = yield* machineOver(
              () => Ref.get(stateRef),
              (next) => Ref.set(stateRef, next),
            );
            const entry: SessionEntry = {
              machine: createdMachine,
              receipts: receiptsRef,
            };

            yield* Ref.update(sessions, (prev) => {
              const next = new Map(prev);
              next.set(sessionId, entry);
              while (next.size > cap) {
                const oldest = next.keys().next().value;
                if (oldest === undefined) break;
                next.delete(oldest);
              }
              return next;
            });

            return entry;
          });

        const sendImpl = <E extends Event>(
          sessionId: string,
          event: E,
        ): Effect.Effect<Proven<RebalanceSession, "index", E>, Rejected> =>
          Effect.gen(function* () {
            const entry = yield* getOrCreate(sessionId);
            yield* Ref.set(entry.receipts, []);
            return yield* entry.machine.send(event);
          });

        const beginLegWithReceiptImpl = (
          sessionId: string,
          legIndex: number,
          now: number,
        ): Effect.Effect<BeginLegWithReceiptResult, Rejected> =>
          Effect.gen(function* () {
            const entry = yield* getOrCreate(sessionId);
            yield* Ref.set(entry.receipts, []);
            const event: BeginLegEvent = { type: "beginLeg", legIndex, now };
            const state = yield* entry.machine.send(event);
            const receipt = fileReceipt("index", "swap_dispatch", state);
            yield* Ref.set(entry.receipts, [receipt]);
            return { state, receipt };
          });

        return RebalanceSessionStore.of({
          get: (sessionId) =>
            Effect.flatMap(getOrCreate(sessionId), (entry) => entry.machine.get()),

          send: sendImpl,

          receive: (sessionId, raw) =>
            Effect.gen(function* () {
              const entry = yield* getOrCreate(sessionId);
              yield* Ref.set(entry.receipts, []);
              const event = yield* decodeEvent(raw);
              if (event.type === "beginLeg") {
                const { state } = yield* beginLegWithReceiptImpl(
                  sessionId,
                  event.legIndex,
                  event.now,
                );
                return state;
              }
              return yield* sendImpl(sessionId, event);
            }),

          beginLegWithReceipt: beginLegWithReceiptImpl,

          lastReceipts: (sessionId) =>
            Effect.flatMap(getOrCreate(sessionId), (entry) => Ref.get(entry.receipts)),
        });
      }),
    );
  }

  static readonly layer: Layer.Layer<RebalanceSessionStore> =
    RebalanceSessionStore.makeLayer(DEFAULT_MAX_SESSIONS);
}
