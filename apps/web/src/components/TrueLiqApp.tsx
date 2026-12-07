'use client';

import { useWalletUi, type UiWalletAccount } from '@wallet-ui/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchPresets,
  fetchTruthRegistry,
  formatBps,
  formatPct,
  postDiagnose,
  postRebalancePlan,
  postRebalanceSessionEvent,
  postRebalanceSimulate,
  postStressTest,
} from '@/lib/api';
import {
  DEFAULT_WHALE_PRESET_ADDRESS,
  type AllocationPreset,
  type AllocationWeightInput,
  type DiagnoseResponse,
  type RebalanceEventResponse,
  type RebalancePlanResponse,
  type RebalanceSimulateResponse,
  type StressTestResponse,
  type TruthRegistryResponse,
  type VerifiedSignatureEntry,
  type WhalePreset,
} from '@/lib/types';
import { signAndSendBase64Transaction } from '@/lib/wallet-sign';
import { Masthead, type ActiveTab } from './Masthead';
import { StageDiagnose } from './StageDiagnose';
import { StageExecuteExport } from './StageExecuteExport';
import { StageTargetStress } from './StageTargetStress';
import { StageVerifySimulate } from './StageVerifySimulate';
import { TruthMatrixView } from './TruthMatrixView';

const FALLBACK_WHALE_PRESETS: WhalePreset[] = [
  {
    id: 'whale-1',
    label: 'Whale Preset #1',
    address: DEFAULT_WHALE_PRESET_ADDRESS,
    solBalance: 0,
    analyzedNavUsd: 0,
    pricedNonStableCount: 0,
  },
];

function normalizeVerifiedSignatures(
  raw: Array<string | VerifiedSignatureEntry> | undefined,
): VerifiedSignatureEntry[] {
  if (!raw || raw.length === 0) {
    return [];
  }
  return raw.map((entry, idx) =>
    typeof entry === 'string'
      ? { legIndex: idx + 1, signature: entry }
      : { legIndex: entry.legIndex ?? idx + 1, ...entry },
  );
}

export function TrueLiqApp() {
  const { account } = useWalletUi();
  const connectedAddress = account?.address ?? null;

  const [activeTab, setActiveTab] = useState<ActiveTab>('pipeline');
  const [activeAddress, setActiveAddress] = useState<string>(DEFAULT_WHALE_PRESET_ADDRESS);
  const [mode, setMode] = useState<'watch' | 'connected'>('watch');

  const [whalePresets, setWhalePresets] = useState<WhalePreset[]>(FALLBACK_WHALE_PRESETS);
  const [allocationPresets, setAllocationPresets] = useState<AllocationPreset[]>([]);
  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(null);
  const [customWeights, setCustomWeights] = useState<AllocationWeightInput[]>([]);

  const [registry, setRegistry] = useState<TruthRegistryResponse | null>(null);
  const [registryLoading, setRegistryLoading] = useState<boolean>(true);
  const [registryError, setRegistryError] = useState<string | null>(null);

  const [diagnose, setDiagnose] = useState<DiagnoseResponse | null>(null);
  const [diagnoseLoading, setDiagnoseLoading] = useState<boolean>(true);
  const [diagnoseError, setDiagnoseError] = useState<string | null>(null);

  const [stressTest, setStressTest] = useState<StressTestResponse | null>(null);
  const [stressLoading, setStressLoading] = useState<boolean>(false);
  const [stressError, setStressError] = useState<string | null>(null);

  const [plan, setPlan] = useState<RebalancePlanResponse | null>(null);
  const [planLoading, setPlanLoading] = useState<boolean>(false);
  const [planError, setPlanError] = useState<string | null>(null);

  const [simulation, setSimulation] = useState<RebalanceSimulateResponse | null>(null);
  const [simLoading, setSimLoading] = useState<boolean>(false);
  const [simError, setSimError] = useState<string | null>(null);

  const [lastEvent, setLastEvent] = useState<RebalanceEventResponse | null>(null);
  const [verifiedSignatures, setVerifiedSignatures] = useState<VerifiedSignatureEntry[]>([]);
  const [signingBusy, setSigningBusy] = useState<boolean>(false);
  const [execError, setExecError] = useState<string | null>(null);
  const [execStatus, setExecStatus] = useState<string | null>(null);

  const diagnoseReqIdRef = useRef(0);
  const stressReqIdRef = useRef(0);

  // Keep mode synchronized with wallet connection state.
  useEffect(() => {
    if (connectedAddress && connectedAddress === activeAddress) {
      setMode('connected');
    } else if (mode === 'connected' && connectedAddress !== activeAddress) {
      setMode('watch');
    }
  }, [connectedAddress, activeAddress, mode]);

  const clearExecutionState = useCallback(() => {
    setPlan(null);
    setPlanError(null);
    setSimulation(null);
    setSimError(null);
    setLastEvent(null);
    setVerifiedSignatures([]);
    setExecError(null);
    setExecStatus(null);
  }, []);

  const loadTruthRegistry = useCallback(async () => {
    setRegistryLoading(true);
    setRegistryError(null);
    try {
      const data = await fetchTruthRegistry();
      setRegistry(data);
    } catch (err) {
      setRegistryError(err instanceof Error ? err.message : 'Unable to load Truth Registry.');
    } finally {
      setRegistryLoading(false);
    }
  }, []);

  const runStressTestInternal = useCallback(
    async (
      diag: DiagnoseResponse,
      presetId: string | null,
      weights: AllocationWeightInput[],
    ) => {
      const reqId = ++stressReqIdRef.current;
      setStressLoading(true);
      setStressError(null);
      try {
        const result = await postStressTest({
          holdings: diag.holdings,
          analyzedNavUsd: diag.analyzedNavUsd,
          ...(presetId ? { presetId } : { targetWeights: weights }),
        });
        if (reqId !== stressReqIdRef.current) {
          return;
        }
        setStressTest(result);
      } catch (err) {
        if (reqId !== stressReqIdRef.current) {
          return;
        }
        setStressError(err instanceof Error ? err.message : 'Stress test request failed.');
      } finally {
        if (reqId === stressReqIdRef.current) {
          setStressLoading(false);
        }
      }
    },
    [],
  );

  const runDiagnoseForWallet = useCallback(
    async (
      walletAddress: string,
      presetIdHint: string | null,
      weightsHint: AllocationWeightInput[],
    ) => {
      const reqId = ++diagnoseReqIdRef.current;
      setDiagnoseLoading(true);
      setDiagnoseError(null);
      try {
        const diag = await postDiagnose(walletAddress);
        if (reqId !== diagnoseReqIdRef.current) {
          return;
        }
        setDiagnose(diag);
        if (presetIdHint || weightsHint.length > 0) {
          void runStressTestInternal(diag, presetIdHint, weightsHint);
        }
      } catch (err) {
        if (reqId !== diagnoseReqIdRef.current) {
          return;
        }
        setDiagnoseError(err instanceof Error ? err.message : 'Diagnosis request failed.');
      } finally {
        if (reqId === diagnoseReqIdRef.current) {
          setDiagnoseLoading(false);
        }
      }
    },
    [runStressTestInternal],
  );

  // Initial workspace bootstrap: presets + truth registry + Whale Preset #1 live diagnosis & stress test.
  useEffect(() => {
    let cancelled = false;

    async function bootstrap() {
      void loadTruthRegistry();

      const presetsPromise = fetchPresets().catch(() => null);
      const diagnosePromise = postDiagnose(DEFAULT_WHALE_PRESET_ADDRESS)
        .then((data) => ({ ok: true as const, data }))
        .catch((err) => ({
          ok: false as const,
          error: err instanceof Error ? err.message : 'Diagnosis failed.',
        }));

      const [presetsData, diagResult] = await Promise.all([
        presetsPromise,
        diagnosePromise,
      ]);

      if (cancelled) {
        return;
      }

      let initialPresetId: string | null = null;
      let initialWeights: AllocationWeightInput[] = [];

      if (presetsData) {
        if (presetsData.whalePresets.length > 0) {
          setWhalePresets(presetsData.whalePresets);
        }
        if (presetsData.allocationPresets.length > 0) {
          setAllocationPresets(presetsData.allocationPresets);
          const first = presetsData.allocationPresets[0];
          initialPresetId = first.id;
          initialWeights = first.weights.map((w) => ({ ...w }));
          setSelectedPresetId(first.id);
          setCustomWeights(initialWeights);
        }
      }

      if (diagResult.ok) {
        setDiagnose(diagResult.data);
        setDiagnoseError(null);
        setDiagnoseLoading(false);
        if (initialPresetId || initialWeights.length > 0) {
          void runStressTestInternal(diagResult.data, initialPresetId, initialWeights);
        }
      } else {
        setDiagnoseError(diagResult.error);
        setDiagnoseLoading(false);
      }
    }

    void bootstrap();

    return () => {
      cancelled = true;
    };
  }, [loadTruthRegistry, runStressTestInternal]);

  function handleSelectAddress(nextAddress: string, nextMode: 'watch' | 'connected') {
    setActiveAddress(nextAddress);
    setMode(nextMode);
    setActiveTab('pipeline');
    clearExecutionState();
    setStressTest(null);
    void runDiagnoseForWallet(nextAddress, selectedPresetId, customWeights);
  }

  function handleRefreshDiagnose() {
    clearExecutionState();
    void runDiagnoseForWallet(activeAddress, selectedPresetId, customWeights);
  }

  function handleSelectPreset(preset: AllocationPreset) {
    const nextWeights = preset.weights.map((w) => ({ ...w }));
    setSelectedPresetId(preset.id);
    setCustomWeights(nextWeights);
    clearExecutionState();
    if (diagnose) {
      void runStressTestInternal(diagnose, preset.id, nextWeights);
    }
  }

  function handleUpdateWeightBps(mint: string, weightBps: number) {
    const clean = Math.max(0, Math.min(10000, Math.round(weightBps)));
    setSelectedPresetId(null);
    setCustomWeights((prev) =>
      prev.map((w) => (w.mint === mint ? { ...w, weightBps: clean } : w)),
    );
    clearExecutionState();
  }

  function handleNormalizeWeights() {
    setSelectedPresetId(null);
    setCustomWeights((prev) => {
      if (prev.length === 0) return prev;
      const sum = prev.reduce((acc, w) => acc + w.weightBps, 0);
      if (sum <= 0) {
        const even = Math.floor(10000 / prev.length);
        const rem = 10000 - even * prev.length;
        return prev.map((w, idx) => ({
          ...w,
          weightBps: even + (idx === 0 ? rem : 0),
        }));
      }
      const scaled = prev.map((w) => ({
        ...w,
        weightBps: Math.round((w.weightBps * 10000) / sum),
      }));
      const scaledSum = scaled.reduce((acc, w) => acc + w.weightBps, 0);
      const diff = 10000 - scaledSum;
      if (diff !== 0) {
        let maxIdx = 0;
        for (let i = 1; i < scaled.length; i += 1) {
          if (scaled[i].weightBps > scaled[maxIdx].weightBps) {
            maxIdx = i;
          }
        }
        scaled[maxIdx] = {
          ...scaled[maxIdx],
          weightBps: Math.max(0, scaled[maxIdx].weightBps + diff),
        };
      }
      return scaled;
    });
    clearExecutionState();
  }

  function handleRunStressTest() {
    if (!diagnose) {
      return;
    }
    clearExecutionState();
    void runStressTestInternal(diagnose, selectedPresetId, customWeights);
  }

  async function handleBuildPlan() {
    if (!diagnose) {
      return;
    }
    setPlanLoading(true);
    setPlanError(null);
    setSimulation(null);
    setSimError(null);
    setLastEvent(null);
    setVerifiedSignatures([]);
    setExecError(null);
    setExecStatus(null);
    try {
      const effectiveMode: 'watch' | 'connected' =
        connectedAddress && connectedAddress === activeAddress ? 'connected' : 'watch';
      const result = await postRebalancePlan({
        walletAddress: activeAddress,
        mode: effectiveMode,
        ...(selectedPresetId
          ? { presetId: selectedPresetId }
          : { targetWeights: customWeights }),
      });
      setPlan(result);
    } catch (err) {
      setPlanError(err instanceof Error ? err.message : 'Unable to build rebalance plan.');
    } finally {
      setPlanLoading(false);
    }
  }

  async function handleRunSimulation(refreshQuotes?: boolean) {
    if (!plan) {
      return;
    }
    setSimLoading(true);
    setSimError(null);
    setExecError(null);
    try {
      const result = await postRebalanceSimulate(plan.sessionId, refreshQuotes);
      setSimulation(result);
      setLastEvent(null);
      if (refreshQuotes) {
        setExecStatus('Fresh mainnet quotes simulated and bound to active session.');
      }
    } catch (err) {
      setSimError(err instanceof Error ? err.message : 'Live mainnet simulation failed.');
    } finally {
      setSimLoading(false);
    }
  }

  async function handleExecuteLeg(
    walletAccount: UiWalletAccount,
    legIndex: number,
    swapTransactionBase64: string,
  ) {
    if (!plan || signingBusy) {
      return;
    }
    setSigningBusy(true);
    setExecError(null);
    setExecStatus(`Initiating leg ${legIndex} in rebalance-machine...`);
    let began = false;

    try {
      const beginRes = await postRebalanceSessionEvent(plan.sessionId, {
        type: 'beginLeg',
        legIndex,
      });
      began = true;
      setLastEvent(beginRes);
      setVerifiedSignatures(normalizeVerifiedSignatures(beginRes.verifiedSignatures));

      setExecStatus(`Awaiting wallet approval for leg ${legIndex}...`);
      const { signature } = await signAndSendBase64Transaction(
        walletAccount,
        swapTransactionBase64,
      );

      setExecStatus(`Verifying transaction ${signature.slice(0, 10)}... on Solana mainnet...`);
      const confirmRes = await postRebalanceSessionEvent(plan.sessionId, {
        type: 'confirmLeg',
        signature,
      });
      setLastEvent(confirmRes);
      setVerifiedSignatures(normalizeVerifiedSignatures(confirmRes.verifiedSignatures));
      setExecStatus(
        confirmRes.machineState.phase === 'Settled'
          ? `All ${confirmRes.machineState.totalLegs} legs confirmed and settled on mainnet.`
          : `Leg ${legIndex} confirmed on mainnet (${confirmRes.machineState.completedLegs}/${confirmRes.machineState.totalLegs}).`,
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Transaction signing or confirmation failed.';
      setExecError(message);
      setExecStatus(null);
      if (began) {
        try {
          const failRes = await postRebalanceSessionEvent(plan.sessionId, {
            type: 'failOrCancelLeg',
            reason: message.slice(0, 180),
          });
          setLastEvent(failRes);
          setVerifiedSignatures(normalizeVerifiedSignatures(failRes.verifiedSignatures));
        } catch {
          // Keep original execution error visible to user.
        }
      }
    } finally {
      setSigningBusy(false);
    }
  }

  async function handleCancelSession() {
    if (!plan || signingBusy) {
      return;
    }
    setSigningBusy(true);
    setExecError(null);
    try {
      const res = await postRebalanceSessionEvent(plan.sessionId, {
        type: 'failOrCancelLeg',
        reason: 'User cancelled execution',
      });
      setLastEvent(res);
      setVerifiedSignatures(normalizeVerifiedSignatures(res.verifiedSignatures));
      setExecStatus(`Session transitioned to ${res.machineState.phase}.`);
    } catch (err) {
      setExecError(err instanceof Error ? err.message : 'Unable to cancel session.');
    } finally {
      setSigningBusy(false);
    }
  }

  async function handleExpireQuote() {
    if (!plan || signingBusy) {
      return;
    }
    setSigningBusy(true);
    setExecError(null);
    try {
      const res = await postRebalanceSessionEvent(plan.sessionId, {
        type: 'expireQuote',
      });
      setLastEvent(res);
      setVerifiedSignatures(normalizeVerifiedSignatures(res.verifiedSignatures));
      setExecStatus(`Quote expiry recorded (${res.machineState.phase}).`);
    } catch (err) {
      setExecError(err instanceof Error ? err.message : 'Unable to record quote expiry.');
    } finally {
      setSigningBusy(false);
    }
  }

  function scrollToStage(stageId: string) {
    const el = document.getElementById(stageId);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  const totalBps = customWeights.reduce((acc, w) => acc + w.weightBps, 0);
  const weightsValid = customWeights.length > 0 && totalBps === 10_000;
  const activePhase =
    lastEvent?.machineState.phase ??
    simulation?.machineState.phase ??
    plan?.machineState.phase ??
    'Draft';

  return (
    <div className="app-shell">
      <Masthead
        activeTab={activeTab}
        onTabChange={setActiveTab}
        whalePresets={whalePresets}
        activeAddress={activeAddress}
        isConnectedMode={mode === 'connected'}
        isLoadingDiagnose={diagnoseLoading}
        onSelectAddress={handleSelectAddress}
      />

      <main className="workspace">
        {activeTab === 'pipeline' ? (
          <>
            <nav className="stage-nav" aria-label="Rebalance pipeline stages">
              <button
                type="button"
                className="stage-nav-item"
                onClick={() => scrollToStage('stage-diagnose')}
              >
                <span className="stage-nav-title">1. Diagnose</span>
                <span className="stage-nav-meta">
                  {diagnose
                    ? `Haircut -${formatBps(diagnose.phantomHaircutBps)}`
                    : diagnoseLoading
                      ? 'Scanning wallet...'
                      : 'Ready'}
                </span>
              </button>

              <button
                type="button"
                className="stage-nav-item"
                onClick={() => scrollToStage('stage-stress')}
              >
                <span className="stage-nav-title">2. Target &amp; Stress</span>
                <span className="stage-nav-meta">
                  {stressTest
                    ? `Vol ${formatPct(stressTest.before.annualizedVolPct, 1)} -> ${formatPct(stressTest.after.annualizedVolPct, 1)}`
                    : stressLoading
                      ? 'Replaying 365d...'
                      : 'Pending'}
                </span>
              </button>

              <button
                type="button"
                className="stage-nav-item"
                onClick={() => scrollToStage('stage-verify')}
              >
                <span className="stage-nav-title">3. Verify &amp; Simulate</span>
                <span className="stage-nav-meta">
                  {simulation
                    ? simulation.simulationPassed
                      ? `${simulation.legs.length} leg(s) err === null`
                      : 'Simulation error'
                    : plan
                      ? `${plan.legs.length} leg(s) planned`
                      : 'Not planned'}
                </span>
              </button>

              <button
                type="button"
                className="stage-nav-item"
                onClick={() => scrollToStage('stage-execute')}
              >
                <span className="stage-nav-title">4. Execute &amp; Export</span>
                <span className="stage-nav-meta">
                  Phase: {activePhase} ({mode === 'connected' ? 'Connected' : 'Watch'})
                </span>
              </button>
            </nav>

            <StageDiagnose
              diagnose={diagnose}
              loading={diagnoseLoading}
              error={diagnoseError}
              activeAddress={activeAddress}
              mode={mode}
              onRefresh={handleRefreshDiagnose}
            />

            <StageTargetStress
              allocationPresets={allocationPresets}
              selectedPresetId={selectedPresetId}
              customWeights={customWeights}
              analyzedNavUsd={diagnose?.analyzedNavUsd ?? 0}
              truthMints={registry?.mints ?? []}
              stressTest={stressTest}
              loading={stressLoading}
              error={stressError}
              onSelectPreset={handleSelectPreset}
              onUpdateWeightBps={handleUpdateWeightBps}
              onNormalizeWeights={handleNormalizeWeights}
              onRunStressTest={handleRunStressTest}
            />

            <StageVerifySimulate
              plan={plan}
              simulation={simulation}
              planLoading={planLoading}
              simLoading={simLoading}
              planError={planError}
              simError={simError}
              weightsValid={weightsValid}
              hasDiagnose={Boolean(diagnose)}
              onBuildPlan={handleBuildPlan}
              onRunSimulation={handleRunSimulation}
            />

            <StageExecuteExport
              activeAddress={activeAddress}
              mode={mode}
              diagnose={diagnose}
              stressTest={stressTest}
              plan={plan}
              simulation={simulation}
              lastEvent={lastEvent}
              verifiedSignatures={verifiedSignatures}
              signingBusy={signingBusy}
              simBusy={simLoading}
              execError={execError}
              execStatus={execStatus}
              onExecuteLeg={handleExecuteLeg}
              onRefreshQuotes={() => void handleRunSimulation(true)}
              onCancelSession={() => void handleCancelSession()}
              onExpireQuote={() => void handleExpireQuote()}
            />
          </>
        ) : (
          <TruthMatrixView
            registry={registry}
            loading={registryLoading}
            error={registryError}
            onRefresh={() => void loadTruthRegistry()}
          />
        )}
      </main>
    </div>
  );
}
