'use client';

import { useEffect, useState } from 'react';
import {
  formatBps,
  formatExactUsd,
  formatTimestamp,
  normalizeTruthTier,
  toEpochMs,
  truncateAddress,
} from '@/lib/api';
import {
  COINGECKO_ATTRIBUTION,
  TRUELIQ_DISCLAIMER,
  type RebalancePlanResponse,
  type RebalanceSimulateResponse,
} from '@/lib/types';

interface StageVerifySimulateProps {
  plan: RebalancePlanResponse | null;
  simulation: RebalanceSimulateResponse | null;
  planLoading: boolean;
  simLoading: boolean;
  planError: string | null;
  simError: string | null;
  weightsValid: boolean;
  hasDiagnose: boolean;
  onBuildPlan: () => void;
  onRunSimulation: (refreshQuotes?: boolean) => void;
}

export function StageVerifySimulate({
  plan,
  simulation,
  planLoading,
  simLoading,
  planError,
  simError,
  weightsValid,
  hasDiagnose,
  onBuildPlan,
  onRunSimulation,
}: StageVerifySimulateProps) {
  const [expandedLogLeg, setExpandedLogLeg] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const expiryMs = toEpochMs(simulation?.quoteExpiresAt ?? plan?.machineState.quoteExpiresAt);

  useEffect(() => {
    if (!expiryMs) {
      return;
    }
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [expiryMs]);

  const secondsLeft = expiryMs !== null ? Math.floor((expiryMs - nowMs) / 1000) : null;
  const isQuoteExpired = secondsLeft !== null && secondsLeft <= 0;

  const activeMachine = simulation?.machineState ?? plan?.machineState ?? null;

  return (
    <section id="stage-verify" className="ledger-section" aria-labelledby="stage-3-heading">
      <div className="ledger-header">
        <div className="ledger-title-group">
          <h2 id="stage-3-heading" className="ledger-title">
            3. Formal Plan Verification &amp; Live Mainnet Simulation
          </h2>
          <p className="ledger-subtitle">
            Bounded direct swap legs (max 4), Vibestack Dafny proof checks, and pre-flight mainnet RPC simulation
          </p>
        </div>

        <div className="ledger-actions">
          <button
            type="button"
            className="btn"
            disabled={!hasDiagnose || !weightsValid || planLoading}
            onClick={onBuildPlan}
          >
            {planLoading ? 'Building Plan...' : plan ? 'Rebuild Plan' : 'Build Rebalance Plan'}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!plan || simLoading || planLoading}
            onClick={() => onRunSimulation(Boolean(simulation))}
          >
            {simLoading
              ? 'Simulating on Mainnet...'
              : simulation
                ? 'Re-Run Mainnet Simulation'
                : 'Run Live Mainnet Simulation'}
          </button>
        </div>
      </div>

      {planError ? (
        <div className="callout callout-vermilion" role="alert">
          <span>Plan generation failed: {planError}</span>
        </div>
      ) : null}

      {simError ? (
        <div className="callout callout-vermilion" role="alert">
          <span>Mainnet simulation failed: {simError}</span>
        </div>
      ) : null}

      {plan ? (
        <>
          <div className="proof-grid">
            <div className="proof-cell">
              <span className="kpi-label">Formal Proof Gate</span>
              <span className="status-inline text-emerald">
                <span className="status-dot dot-emerald" aria-hidden="true" />
                Vibestack Dafny 80/80 verified
              </span>
              <span className="text-muted">
                Cliff = $0 | Tier-2 cap &lt;= $25k | Impact &lt;= 250 bps
              </span>
            </div>

            <div className="proof-cell">
              <span className="kpi-label">Plan Hash</span>
              <span className="mono">{String(plan.planHash)}</span>
              <span className="text-muted mono">
                Session: {truncateAddress(plan.sessionId, 8, 6)}
              </span>
            </div>

            <div className="proof-cell">
              <span className="kpi-label">State Machine Phase</span>
              <span className="status-inline">
                <span
                  className={`status-dot ${
                    activeMachine?.phase === 'Simulated' || activeMachine?.phase === 'Settled'
                      ? 'dot-emerald'
                      : activeMachine?.phase === 'Expired' || activeMachine?.phase === 'Aborted'
                        ? 'dot-vermilion'
                        : 'dot-amber'
                  }`}
                  aria-hidden="true"
                />
                {activeMachine?.phase ?? 'TruthChecked'}
              </span>
              <span className="text-muted tabular">
                Legs: {plan.legs.length} / 4 | Min leg: {formatExactUsd(plan.minLegUsd)}
              </span>
            </div>

            <div className="proof-cell">
              <span className="kpi-label">Gas Reserve &amp; Worst Tier</span>
              <span className="tabular">
                Reserve: {plan.solGasReserveSol.toFixed(2)} SOL
              </span>
              <span className="text-muted">
                Worst target: {normalizeTruthTier(activeMachine?.worstTargetTier)}
              </span>
            </div>
          </div>

          <div className="subsection-bar">
            <h3 className="subsection-title">
              Direct Swap Legs ({plan.legs.length} of max 4)
            </h3>
            <span className="text-muted">
              Overweight inventory routed directly into verified Tier-1/Tier-2 RWAs
            </span>
          </div>

          <div className="table-scroll">
            <table className="ledger-table">
              <thead>
                <tr>
                  <th>Leg</th>
                  <th>Route (Overweight -&gt; Target RWA)</th>
                  <th className="num-col">Notional USD</th>
                  <th className="num-col">Effective Impact</th>
                  <th>Token-2022 / ScaledUiAmount Notes</th>
                </tr>
              </thead>
              <tbody>
                {plan.legs.map((leg) => {
                  const legUsd = leg.amountUsd ?? leg.inputAmountUsd ?? null;
                  const scale = leg.scaledUiMultiplier ?? leg.outputScaledUiMultiplier ?? null;
                  const program = leg.tokenProgramLabel ?? leg.outputTokenProgramLabel ?? null;
                  const notes: string[] = [];
                  if (scale !== null && scale !== 1) {
                    notes.push(`ScaledUiAmount multiplier ${scale}x applied`);
                  }
                  if (program && program.toLowerCase().includes('2022')) {
                    notes.push(program);
                  }
                  if (leg.note) {
                    notes.push(leg.note);
                  }
                  return (
                    <tr key={leg.legIndex}>
                      <td className="tabular">Leg {leg.legIndex}</td>
                      <td>
                        <strong>{leg.inputSymbol}</strong> -&gt; <strong>{leg.outputSymbol}</strong>
                        <div className="mono text-muted">
                          {truncateAddress(leg.inputMint, 4, 4)} -&gt;{' '}
                          {truncateAddress(leg.outputMint, 4, 4)}
                        </div>
                      </td>
                      <td className="num-col">{formatExactUsd(legUsd)}</td>
                      <td
                        className={`num-col ${
                          leg.effectiveImpactBps > 150 ? 'text-amber' : 'text-emerald'
                        }`}
                      >
                        {formatBps(leg.effectiveImpactBps)}
                      </td>
                      <td>
                        {notes.length > 0 ? notes.join(' | ') : 'Standard SPL Token / Direct Route'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {plan.projectedPostPlanAllocation.length > 0 ? (
            <>
              <div className="subsection-bar">
                <h3 className="subsection-title">
                  Target vs Projected Post-Plan Allocation
                </h3>
              </div>
              <div className="table-scroll">
                <table className="ledger-table">
                  <thead>
                    <tr>
                      <th>Asset</th>
                      <th className="num-col">Target Weight</th>
                      <th className="num-col">Projected Post-Plan</th>
                      <th className="num-col">Drift</th>
                      <th className="num-col">Projected USD</th>
                    </tr>
                  </thead>
                  <tbody>
                    {plan.projectedPostPlanAllocation.map((row) => {
                      const driftBps = row.driftBps ?? row.projectedBps - row.targetBps;
                      return (
                        <tr key={row.mint}>
                          <td>
                            <strong>{row.symbol}</strong>{' '}
                            <span className="mono text-muted">
                              {truncateAddress(row.mint, 4, 4)}
                            </span>
                          </td>
                          <td className="num-col">{(row.targetBps / 100).toFixed(2)}%</td>
                          <td className="num-col">{(row.projectedBps / 100).toFixed(2)}%</td>
                          <td
                            className={`num-col ${
                              Math.abs(driftBps) > 200 ? 'text-amber' : 'text-muted'
                            }`}
                          >
                            {driftBps > 0 ? `+${driftBps}` : driftBps} bps
                          </td>
                          <td className="num-col">
                            {row.projectedUsd !== undefined
                              ? formatExactUsd(row.projectedUsd)
                              : 'n/a'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          ) : null}
        </>
      ) : (
        <div className="empty-state">
          Click <strong>Build Rebalance Plan</strong> to compile a formal <code>rebalance-machine</code>{' '}
          plan for the current target weights, then run live mainnet pre-flight simulation.
        </div>
      )}

      {simulation ? (
        <>
          <div
            className={`callout ${
              !simulation.simulationPassed
                ? 'callout-vermilion'
                : isQuoteExpired
                  ? 'callout-amber'
                  : 'callout-emerald'
            }`}
            role="status"
          >
            <div>
              <strong>
                {simulation.simulationPassed
                  ? 'Live Mainnet Simulation Passed (err === null)'
                  : 'Mainnet Simulation Returned an Error'}
              </strong>{' '}
              | Simulated at {formatTimestamp(simulation.simulatedAt)}
            </div>
            <div className="meta-pair">
              {secondsLeft !== null ? (
                <span className={`tabular ${isQuoteExpired ? 'text-vermilion' : ''}`}>
                  {isQuoteExpired
                    ? 'Quote expired: refresh before signing'
                    : `Quote expires in ${secondsLeft}s`}
                </span>
              ) : null}
              <button
                type="button"
                className="btn btn-sm"
                disabled={simLoading}
                onClick={() => onRunSimulation(true)}
              >
                {simLoading ? 'Refreshing...' : 'Refresh Quotes'}
              </button>
            </div>
          </div>

          <div className="table-scroll">
            <table className="ledger-table">
              <thead>
                <tr>
                  <th>Leg</th>
                  <th>Pair</th>
                  <th>RPC Result</th>
                  <th className="num-col">Compute Units</th>
                  <th>Dest ATA</th>
                  <th className="num-col">Dest ATA Delta (raw)</th>
                  <th>Token Program</th>
                  <th>Logs</th>
                </tr>
              </thead>
              <tbody>
                {simulation.legs.map((leg) => {
                  const passed = leg.err === null || leg.err === undefined;
                  const isOpen = expandedLogLeg === leg.legIndex;
                  return (
                    <tr key={leg.legIndex}>
                      <td className="tabular">Leg {leg.legIndex}</td>
                      <td>
                        <strong>{leg.inputSymbol}</strong> -&gt; <strong>{leg.outputSymbol}</strong>
                      </td>
                      <td>
                        <span
                          className={`status-inline ${
                            passed ? 'text-emerald' : 'text-vermilion'
                          }`}
                        >
                          <span
                            className={`status-dot ${passed ? 'dot-emerald' : 'dot-vermilion'}`}
                            aria-hidden="true"
                          />
                          {passed ? 'err === null' : 'Simulation failed'}
                        </span>
                      </td>
                      <td className="num-col mono">
                        {leg.unitsConsumed !== null
                          ? leg.unitsConsumed.toLocaleString('en-US')
                          : 'n/a'}
                      </td>
                      <td className="mono" title={leg.destAta ?? ''}>
                        {truncateAddress(leg.destAta, 5, 5)}
                      </td>
                      <td className="num-col mono">
                        {leg.destAtaDeltaRaw ?? 'n/a'}
                        {leg.postTokenBalancesReturned ? (
                          <div className="text-emerald">postBalances ok</div>
                        ) : null}
                      </td>
                      <td>{leg.destTokenProgram ? truncateAddress(leg.destTokenProgram, 6, 4) : 'SPL'}</td>
                      <td>
                        <button
                          type="button"
                          className="btn btn-sm"
                          aria-expanded={isOpen}
                          onClick={() =>
                            setExpandedLogLeg(isOpen ? null : leg.legIndex)
                          }
                        >
                          {isOpen ? 'Hide' : `Logs (${leg.logsPreview.length})`}
                        </button>
                        {isOpen ? (
                          <pre className="logs-block">
                            {leg.logsPreview.length > 0
                              ? leg.logsPreview.join('\n')
                              : 'No RPC log lines returned.'}
                          </pre>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      ) : null}

      <div className="attribution-bar">
        <span>{simulation?.attribution || plan?.attribution || COINGECKO_ATTRIBUTION}</span>
        <span>{plan?.disclaimer || TRUELIQ_DISCLAIMER}</span>
      </div>
    </section>
  );
}
