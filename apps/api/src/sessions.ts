import crypto from "node:crypto";
import {
  RebalanceSessionStore,
  type RebalanceSession,
  type Rejected,
  type SwapDispatchReceipt,
  type ValidRebalancePlan,
} from "@trueliq/rebalance-machine";
import { Context, Data, Effect, Layer, Ref } from "effect";
import {
  buildAuditBundle,
  type AuditBundle,
  type AuditBundleLegRecord,
  type AuditBundleSimulationSummary,
  type AuditBundleTransitionRecord,
  type PortfolioDiagnosis,
  type RebalanceMode,
  type StressTestResult,
  type TruthTier,
} from "./domain/index.ts";
import type { JupiterQuoteResponse } from "./services/jupiter.ts";

export const DEFAULT_MAX_SESSIONS = 256;
export const DEFAULT_SESSION_TTL_MS = 30 * 60 * 1000; // 30 minutes
export const QUOTE_TTL_SECONDS = 60;

export class SessionNotFoundError extends Data.TaggedError("SessionNotFoundError")<{
  readonly sessionId: string;
  readonly message: string;
}> {}

export interface TargetAllocationWire {
  readonly symbol: string;
  readonly mint: string;
  readonly tier: TruthTier;
  readonly requestedBps: number;
  readonly clampedBps: number;
  readonly allocUsd: number;
  readonly allocCents: number;
}

export interface ProjectedAllocationWire {
  readonly symbol: string;
  readonly mint: string;
  readonly targetBps: number;
  readonly projectedBps: number;
  readonly driftBps: number;
  readonly targetUsd: number;
  readonly projectedUsd: number;
}

export interface StoredPlanLeg {
  readonly legIndex: number; // 1-based to match rebalance-machine and UI
  readonly inputMint: string;
  readonly inputSymbol: string;
  readonly outputMint: string;
  readonly outputSymbol: string;
  readonly amountUsd: number;
  readonly inputAmountUsd: number;
  readonly inputAmountRaw: string;
  readonly inputAmountUi: number;
  readonly outputAmountUi: number | null;
  readonly effectiveImpactBps: number;
  readonly priceImpactBps: number;
  readonly transferFeeBps: number;
  readonly outputTier: TruthTier;
  readonly tier: TruthTier;
  readonly outputTokenProgram: string;
  readonly tokenProgramLabel: string;
  readonly outputTokenProgramLabel: string;
  readonly scaledUiMultiplier: number | null;
  readonly outputScaledUiMultiplier: number | null;
  readonly note: string | null;
  readonly quoteResponse: JupiterQuoteResponse;
}

export interface SimulatedLegWire {
  readonly legIndex: number;
  readonly inputSymbol: string;
  readonly outputSymbol: string;
  readonly swapTransactionBase64: string;
  readonly lastValidBlockHeight: number | null;
  readonly destAta: string | null;
  readonly destTokenProgram: string | null;
  readonly err: unknown;
  readonly unitsConsumed: number | null;
  readonly postTokenBalancesReturned: boolean;
  readonly destAtaDeltaRaw: string | null;
  readonly logsPreview: ReadonlyArray<string>;
}

export interface StoredSimulationResult {
  readonly simulationPassed: boolean;
  readonly simulatedAt: string;
  readonly quoteExpiresAtIso: string;
  readonly quoteExpiresAtSec: number;
  readonly legs: ReadonlyArray<SimulatedLegWire>;
}

export interface VerifiedSignatureEntry {
  readonly legIndex: number;
  readonly signature: string;
  readonly confirmedAt: string;
  readonly slot?: number;
}

export interface SessionValuationSummary {
  readonly analyzedNavUsd: number;
  readonly executableNavUsd: number;
  readonly phantomHaircutUsd: number;
  readonly phantomHaircutBps: number;
  readonly unquotedTailSpotUsd: number;
  readonly dustSpotUsd: number;
  readonly unpricedCount: number;
  readonly strandedSpotUsd: number;
  readonly degradedQuotes: boolean;
}

export interface SessionStressTestSummary {
  readonly calendarDays: number;
  readonly startDate: string | null;
  readonly endDate: string | null;
  readonly historicalCoveragePct: number;
  readonly beforeAnnualizedVolPct: number;
  readonly afterAnnualizedVolPct: number;
  readonly beforeMaxDrawdownPct: number;
  readonly afterMaxDrawdownPct: number;
  readonly beforeWorst10SolCrashAvgPct: number;
  readonly afterWorst10SolCrashAvgPct: number;
}

export interface StoredRebalanceSession {
  readonly sessionId: string;
  readonly createdAtMs: number;
  readonly lastAccessedAtMs: number;
  readonly walletAddress: string;
  readonly mode: RebalanceMode;
  readonly minLegUsd: number;
  readonly planHash: number;
  readonly diagnosis: PortfolioDiagnosis;
  readonly valuationSummary: SessionValuationSummary;
  readonly stressTest: StressTestResult | null;
  readonly stressTestSummary: SessionStressTestSummary | null;
  readonly targetAllocation: ReadonlyArray<TargetAllocationWire>;
  readonly projectedPostPlanAllocation: ReadonlyArray<ProjectedAllocationWire>;
  readonly legs: ReadonlyArray<StoredPlanLeg>;
  readonly simulationResult: StoredSimulationResult | null;
  readonly verifiedSignatures: ReadonlyArray<VerifiedSignatureEntry>;
  readonly transitions: ReadonlyArray<AuditBundleTransitionRecord>;
  readonly lastReceipt: SwapDispatchReceipt | null;
}

export interface CreateSessionInput {
  readonly walletAddress: string;
  readonly mode: RebalanceMode;
  readonly minLegUsd: number;
  readonly validPlan: ValidRebalancePlan;
  readonly diagnosis: PortfolioDiagnosis;
  readonly stressTest: StressTestResult | null;
  readonly targetAllocation: ReadonlyArray<TargetAllocationWire>;
  readonly projectedPostPlanAllocation: ReadonlyArray<ProjectedAllocationWire>;
  readonly legs: ReadonlyArray<StoredPlanLeg>;
}

export interface UpdateSimulationInput {
  readonly simulationPassed: boolean;
  readonly simulatedAt: string;
  readonly legs: ReadonlyArray<SimulatedLegWire>;
  readonly updatedQuotesByLegIndex?: ReadonlyMap<number, JupiterQuoteResponse>;
}

export interface SessionWithState {
  readonly session: StoredRebalanceSession;
  readonly machineState: RebalanceSession;
}

export interface BeginLegOutcome extends SessionWithState {
  readonly receipt: SwapDispatchReceipt;
}

export interface SessionRegistryOptions {
  readonly maxSessions?: number;
  readonly ttlMs?: number;
}

export interface SessionRegistryShape {
  readonly createSession: (
    input: CreateSessionInput,
  ) => Effect.Effect<SessionWithState, Rejected>;
  readonly getExisting: (
    sessionId: string,
  ) => Effect.Effect<SessionWithState, SessionNotFoundError>;
  readonly updateSimulation: (
    sessionId: string,
    input: UpdateSimulationInput,
  ) => Effect.Effect<SessionWithState, SessionNotFoundError | Rejected>;
  readonly recordBeginLeg: (
    sessionId: string,
    legIndex: number,
  ) => Effect.Effect<BeginLegOutcome, SessionNotFoundError | Rejected>;
  readonly recordConfirmLeg: (
    sessionId: string,
    signature: string,
    slot: number | null,
  ) => Effect.Effect<SessionWithState, SessionNotFoundError | Rejected>;
  readonly recordFailOrCancel: (
    sessionId: string,
    reason?: string,
  ) => Effect.Effect<SessionWithState, SessionNotFoundError | Rejected>;
  readonly recordExpireQuote: (
    sessionId: string,
  ) => Effect.Effect<SessionWithState, SessionNotFoundError | Rejected>;
  readonly sessionRelativeNow: (
    session: StoredRebalanceSession,
    minClock?: number,
  ) => number;
}

function summarizeValuation(diagnosis: PortfolioDiagnosis): SessionValuationSummary {
  return {
    analyzedNavUsd: Math.round(diagnosis.analyzedNavUsd * 100) / 100,
    executableNavUsd: Math.round(diagnosis.executableNavUsd * 100) / 100,
    phantomHaircutUsd: Math.round(diagnosis.phantomHaircutUsd * 100) / 100,
    phantomHaircutBps: diagnosis.phantomHaircutBps,
    unquotedTailSpotUsd: Math.round(diagnosis.unquotedTailSpotUsd * 100) / 100,
    dustSpotUsd: Math.round(diagnosis.dustSpotUsd * 100) / 100,
    unpricedCount: diagnosis.unpricedCount,
    strandedSpotUsd: Math.round(diagnosis.strandedSpotUsd * 100) / 100,
    degradedQuotes: diagnosis.degradedQuotes,
  };
}

function summarizeStressTest(stressTest: StressTestResult | null): SessionStressTestSummary | null {
  if (stressTest === null) {
    return null;
  }
  return {
    calendarDays: stressTest.calendarDays,
    startDate: stressTest.startDate,
    endDate: stressTest.endDate,
    historicalCoveragePct: stressTest.historicalCoveragePct,
    beforeAnnualizedVolPct: stressTest.before.annualizedVolPct,
    afterAnnualizedVolPct: stressTest.after.annualizedVolPct,
    beforeMaxDrawdownPct: stressTest.before.maxDrawdownPct,
    afterMaxDrawdownPct: stressTest.after.maxDrawdownPct,
    beforeWorst10SolCrashAvgPct: stressTest.before.worst10SolCrashAvgPct,
    afterWorst10SolCrashAvgPct: stressTest.after.worst10SolCrashAvgPct,
  };
}

export function buildSessionAuditBundle(
  session: StoredRebalanceSession,
  machineState: RebalanceSession,
): AuditBundle {
  const sigByLegIndex = new Map<number, VerifiedSignatureEntry>();
  for (const sig of session.verifiedSignatures) {
    sigByLegIndex.set(sig.legIndex, sig);
  }

  const legRecords: AuditBundleLegRecord[] = session.legs.map((leg) => {
    const confirmed = sigByLegIndex.get(leg.legIndex);
    let status = "planned";
    if (confirmed !== undefined || leg.legIndex <= machineState.completedLegs) {
      status = "confirmed";
    } else if (machineState.phase === "Executing" && machineState.inFlightLeg === leg.legIndex) {
      status = "executing";
    } else if (machineState.phase === "Aborted") {
      status = "aborted";
    } else if (machineState.phase === "Expired") {
      status = "expired";
    } else if (machineState.phase === "PartialSettled") {
      status = "unexecuted";
    } else if (session.simulationResult?.simulationPassed) {
      status = "simulated";
    }

    return {
      legIndex: leg.legIndex - 1, // planner's formatAuditBundleMarkdown renders legIndex + 1
      inputMint: leg.inputMint,
      inputSymbol: leg.inputSymbol,
      outputMint: leg.outputMint,
      outputSymbol: leg.outputSymbol,
      outputTier: leg.outputTier,
      legUsd: leg.amountUsd,
      inputAmountRaw: leg.inputAmountRaw,
      expectedOutAmountRaw: leg.quoteResponse.outAmount,
      effectiveImpactBps: leg.effectiveImpactBps,
      signature: confirmed?.signature ?? null,
      status,
    };
  });

  let simulation: AuditBundleSimulationSummary;
  if (session.simulationResult === null) {
    simulation = {
      status: "not_run",
      simulatedAt: null,
      legsSimulated: 0,
      totalComputeUnits: null,
      warnings: [],
    };
  } else {
    const totalComputeUnits = session.simulationResult.legs.reduce(
      (sum, leg) => sum + (leg.unitsConsumed ?? 0),
      0,
    );
    const warnings = session.simulationResult.legs
      .filter((leg) => leg.err !== null)
      .map((leg) => `Leg ${leg.legIndex} (${leg.inputSymbol}->${leg.outputSymbol}) failed simulation`);
    simulation = {
      status: session.simulationResult.simulationPassed ? "passed" : "failed",
      simulatedAt: session.simulationResult.simulatedAt,
      legsSimulated: session.simulationResult.legs.length,
      totalComputeUnits,
      warnings,
    };
  }

  const failedLegs =
    machineState.phase === "Aborted" ||
    machineState.phase === "Expired" ||
    machineState.phase === "PartialSettled"
      ? Math.max(0, machineState.totalLegs - machineState.completedLegs)
      : 0;

  return buildAuditBundle({
    generatedAt: new Date().toISOString(),
    walletAddress: session.walletAddress,
    mode: session.mode,
    diagnosis: session.diagnosis,
    stressTest: session.stressTest,
    planHash: session.planHash,
    machineState: {
      phase: machineState.phase,
      planHash: machineState.planHash,
      totalLegs: machineState.totalLegs,
      settledLegs: machineState.completedLegs,
      failedLegs,
      transitions: session.transitions,
    },
    legs: legRecords,
    simulation,
    verifiedSignatures: session.verifiedSignatures.map((v) => v.signature),
  });
}

export class SessionRegistry extends Context.Service<SessionRegistry, SessionRegistryShape>()(
  "@trueliq/api/SessionRegistry",
) {
  static makeLayer(
    options?: SessionRegistryOptions,
  ): Layer.Layer<SessionRegistry, never, RebalanceSessionStore> {
    const maxSessions = Math.max(1, Math.trunc(options?.maxSessions ?? DEFAULT_MAX_SESSIONS));
    const ttlMs = Math.max(1_000, Math.trunc(options?.ttlMs ?? DEFAULT_SESSION_TTL_MS));

    return Layer.effect(
      SessionRegistry,
      Effect.gen(function* () {
        const store = yield* RebalanceSessionStore;
        const knownSessionsRef = yield* Ref.make(new Map<string, StoredRebalanceSession>());

        const isExpired = (session: StoredRebalanceSession, nowMs: number): boolean =>
          nowMs - session.lastAccessedAtMs > ttlMs;

        const pruneAndGet = (
          sessionId: string,
        ): Effect.Effect<StoredRebalanceSession, SessionNotFoundError> =>
          Effect.gen(function* () {
            const nowMs = Date.now();
            const found = yield* Ref.modify(knownSessionsRef, (prev) => {
              const next = new Map<string, StoredRebalanceSession>();
              for (const [id, entry] of prev) {
                if (!isExpired(entry, nowMs)) {
                  next.set(id, entry);
                }
              }
              const existing = next.get(sessionId);
              if (existing === undefined) {
                return [undefined, next] as const;
              }
              const touched: StoredRebalanceSession = {
                ...existing,
                lastAccessedAtMs: nowMs,
              };
              next.delete(sessionId);
              next.set(sessionId, touched);
              return [touched, next] as const;
            });

            if (found === undefined) {
              return yield* Effect.fail(
                new SessionNotFoundError({
                  sessionId,
                  message: `Rebalance session not found or expired: ${sessionId}`,
                }),
              );
            }
            return found;
          });

        const saveSession = (session: StoredRebalanceSession): Effect.Effect<void> =>
          Ref.update(knownSessionsRef, (prev) => {
            const nowMs = Date.now();
            const next = new Map<string, StoredRebalanceSession>();
            for (const [id, entry] of prev) {
              if (!isExpired(entry, nowMs) && id !== session.sessionId) {
                next.set(id, entry);
              }
            }
            next.set(session.sessionId, session);
            while (next.size > maxSessions) {
              const oldestKey = next.keys().next().value;
              if (oldestKey === undefined) break;
              next.delete(oldestKey);
            }
            return next;
          });

        const sessionRelativeNow: SessionRegistryShape["sessionRelativeNow"] = (
          session,
          minClock = 0,
        ) => {
          const elapsedSec = Math.max(0, Math.floor((Date.now() - session.createdAtMs) / 1000));
          return Math.max(minClock, elapsedSec);
        };

        const createSession: SessionRegistryShape["createSession"] = (input) =>
          Effect.gen(function* () {
            const sessionId = crypto.randomUUID();
            const createdAtMs = Date.now();
            const machineState = yield* store.send(sessionId, {
              type: "submitPlan",
              plan: input.validPlan,
              now: 0,
            });

            const session: StoredRebalanceSession = {
              sessionId,
              createdAtMs,
              lastAccessedAtMs: createdAtMs,
              walletAddress: input.walletAddress,
              mode: input.mode,
              minLegUsd: input.minLegUsd,
              planHash: input.validPlan.planHash,
              diagnosis: input.diagnosis,
              valuationSummary: summarizeValuation(input.diagnosis),
              stressTest: input.stressTest,
              stressTestSummary: summarizeStressTest(input.stressTest),
              targetAllocation: input.targetAllocation,
              projectedPostPlanAllocation: input.projectedPostPlanAllocation,
              legs: input.legs,
              simulationResult: null,
              verifiedSignatures: [],
              transitions: [
                {
                  eventType: "submitPlan",
                  fromPhase: "Draft",
                  toPhase: machineState.phase,
                  timestamp: new Date(createdAtMs).toISOString(),
                },
              ],
              lastReceipt: null,
            };

            yield* saveSession(session);
            return { session, machineState };
          });

        const getExisting: SessionRegistryShape["getExisting"] = (sessionId) =>
          Effect.gen(function* () {
            const session = yield* pruneAndGet(sessionId);
            const machineState = yield* store.get(sessionId);
            return { session, machineState };
          });

        const updateSimulation: SessionRegistryShape["updateSimulation"] = (sessionId, input) =>
          Effect.gen(function* () {
            const { session, machineState: beforeState } = yield* getExisting(sessionId);
            const nowSec = sessionRelativeNow(session, beforeState.clock);

            const updatedLegs =
              input.updatedQuotesByLegIndex && input.updatedQuotesByLegIndex.size > 0
                ? session.legs.map((leg) => {
                    const refreshedQuote = input.updatedQuotesByLegIndex?.get(leg.legIndex);
                    return refreshedQuote !== undefined
                      ? { ...leg, quoteResponse: refreshedQuote }
                      : leg;
                  })
                : session.legs;

            let nextState: RebalanceSession = beforeState;
            let quoteExpiresAtSec = beforeState.quoteExpiresAt;
            let quoteExpiresAtIso = input.simulatedAt;
            let transitions = session.transitions;

            if (input.simulationPassed) {
              quoteExpiresAtSec = nowSec + QUOTE_TTL_SECONDS;
              nextState = yield* store.send(sessionId, {
                type: "recordSimulation",
                simulatedHash: session.planHash,
                quoteExpiresAt: quoteExpiresAtSec,
                now: nowSec,
              });
              quoteExpiresAtIso = new Date(
                session.createdAtMs + quoteExpiresAtSec * 1000,
              ).toISOString();
              transitions = [
                ...transitions,
                {
                  eventType: "recordSimulation",
                  fromPhase: beforeState.phase,
                  toPhase: nextState.phase,
                  timestamp: input.simulatedAt,
                },
              ];
            }

            const updatedSession: StoredRebalanceSession = {
              ...session,
              lastAccessedAtMs: Date.now(),
              legs: updatedLegs,
              simulationResult: {
                simulationPassed: input.simulationPassed,
                simulatedAt: input.simulatedAt,
                quoteExpiresAtIso,
                quoteExpiresAtSec,
                legs: input.legs,
              },
              transitions,
            };

            yield* saveSession(updatedSession);
            return { session: updatedSession, machineState: nextState };
          });

        const recordBeginLeg: SessionRegistryShape["recordBeginLeg"] = (sessionId, legIndex) =>
          Effect.gen(function* () {
            const { session, machineState: beforeState } = yield* getExisting(sessionId);
            const nowSec = sessionRelativeNow(session, beforeState.clock);
            const { state: nextState, receipt } = yield* store.beginLegWithReceipt(
              sessionId,
              legIndex,
              nowSec,
            );

            const updatedSession: StoredRebalanceSession = {
              ...session,
              lastAccessedAtMs: Date.now(),
              lastReceipt: receipt,
              transitions: [
                ...session.transitions,
                {
                  eventType: `beginLeg(${legIndex})`,
                  fromPhase: beforeState.phase,
                  toPhase: nextState.phase,
                  timestamp: new Date().toISOString(),
                },
              ],
            };

            yield* saveSession(updatedSession);
            return { session: updatedSession, machineState: nextState, receipt };
          });

        const recordConfirmLeg: SessionRegistryShape["recordConfirmLeg"] = (
          sessionId,
          signature,
          slot,
        ) =>
          Effect.gen(function* () {
            const { session, machineState: beforeState } = yield* getExisting(sessionId);
            const nowSec = sessionRelativeNow(session, beforeState.clock);
            const inFlightLeg = beforeState.inFlightLeg;
            const nextState = yield* store.send(sessionId, {
              type: "confirmLeg",
              now: nowSec,
            });

            const confirmedAt = new Date().toISOString();
            const entry: VerifiedSignatureEntry = {
              legIndex: inFlightLeg,
              signature,
              confirmedAt,
              ...(slot !== null ? { slot } : {}),
            };

            const updatedSession: StoredRebalanceSession = {
              ...session,
              lastAccessedAtMs: Date.now(),
              verifiedSignatures: [...session.verifiedSignatures, entry],
              transitions: [
                ...session.transitions,
                {
                  eventType: `confirmLeg(${inFlightLeg})`,
                  fromPhase: beforeState.phase,
                  toPhase: nextState.phase,
                  timestamp: confirmedAt,
                },
              ],
            };

            yield* saveSession(updatedSession);
            return { session: updatedSession, machineState: nextState };
          });

        const recordFailOrCancel: SessionRegistryShape["recordFailOrCancel"] = (
          sessionId,
          reason,
        ) =>
          Effect.gen(function* () {
            const { session, machineState: beforeState } = yield* getExisting(sessionId);
            const nowSec = sessionRelativeNow(session, beforeState.clock);
            const nextState = yield* store.send(sessionId, {
              type: "failOrCancelLeg",
              now: nowSec,
            });

            const eventLabel = reason ? `failOrCancelLeg(${reason.slice(0, 64)})` : "failOrCancelLeg";
            const updatedSession: StoredRebalanceSession = {
              ...session,
              lastAccessedAtMs: Date.now(),
              transitions: [
                ...session.transitions,
                {
                  eventType: eventLabel,
                  fromPhase: beforeState.phase,
                  toPhase: nextState.phase,
                  timestamp: new Date().toISOString(),
                },
              ],
            };

            yield* saveSession(updatedSession);
            return { session: updatedSession, machineState: nextState };
          });

        const recordExpireQuote: SessionRegistryShape["recordExpireQuote"] = (sessionId) =>
          Effect.gen(function* () {
            const { session, machineState: beforeState } = yield* getExisting(sessionId);
            const nowSec = sessionRelativeNow(session, beforeState.clock);
            const nextState = yield* store.send(sessionId, {
              type: "expireQuote",
              now: nowSec,
            });

            const updatedSession: StoredRebalanceSession = {
              ...session,
              lastAccessedAtMs: Date.now(),
              transitions: [
                ...session.transitions,
                {
                  eventType: "expireQuote",
                  fromPhase: beforeState.phase,
                  toPhase: nextState.phase,
                  timestamp: new Date().toISOString(),
                },
              ],
            };

            yield* saveSession(updatedSession);
            return { session: updatedSession, machineState: nextState };
          });

        return SessionRegistry.of({
          createSession,
          getExisting,
          updateSimulation,
          recordBeginLeg,
          recordConfirmLeg,
          recordFailOrCancel,
          recordExpireQuote,
          sessionRelativeNow,
        });
      }),
    );
  }

  static readonly layer: Layer.Layer<SessionRegistry, never, RebalanceSessionStore> =
    SessionRegistry.makeLayer();
}
