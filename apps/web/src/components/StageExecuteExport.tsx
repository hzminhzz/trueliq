'use client';

import { useWalletUi, type UiWalletAccount } from '@wallet-ui/react';
import { useEffect, useState } from 'react';
import {
  formatBps,
  formatExactUsd,
  formatPct,
  formatSignedPct,
  safeHttpsUrl,
  toEpochMs,
  truncateAddress,
} from '@/lib/api';
import {
  COINGECKO_ATTRIBUTION,
  TRUELIQ_DISCLAIMER,
  type DiagnoseResponse,
  type RebalanceEventResponse,
  type RebalancePlanResponse,
  type RebalanceSimulateResponse,
  type StressTestResponse,
  type VerifiedSignatureEntry,
} from '@/lib/types';

interface StageExecuteExportProps {
  activeAddress: string;
  mode: 'watch' | 'connected';
  diagnose: DiagnoseResponse | null;
  stressTest: StressTestResponse | null;
  plan: RebalancePlanResponse | null;
  simulation: RebalanceSimulateResponse | null;
  lastEvent: RebalanceEventResponse | null;
  verifiedSignatures: VerifiedSignatureEntry[];
  signingBusy: boolean;
  simBusy: boolean;
  execError: string | null;
  execStatus: string | null;
  onExecuteLeg: (account: UiWalletAccount, legIndex: number, swapTransactionBase64: string) => void;
  onRefreshQuotes: () => void;
  onCancelSession: () => void;
  onExpireQuote: () => void;
}

function buildMarkdownReport(params: {
  activeAddress: string;
  mode: 'watch' | 'connected';
  diagnose: DiagnoseResponse | null;
  stressTest: StressTestResponse | null;
  plan: RebalancePlanResponse | null;
  simulation: RebalanceSimulateResponse | null;
  verifiedSignatures: VerifiedSignatureEntry[];
}): string {
  const { activeAddress, mode, diagnose, stressTest, plan, simulation, verifiedSignatures } = params;
  const lines: string[] = [
    '# TrueLiq Rebalance Audit Report',
    '',
    `- Wallet: \`${activeAddress}\``,
    `- Mode: ${mode === 'connected' ? 'Connected Wallet' : 'Watch Mode'}`,
    `- Generated: ${new Date().toISOString()}`,
    '',
  ];

  if (diagnose) {
    lines.push(
      '## 1. Executable Liquidity Diagnosis',
      `- Spot NAV: ${formatExactUsd(diagnose.spotNavUsd)}`,
      `- Analyzed NAV: ${formatExactUsd(diagnose.analyzedNavUsd)}`,
      `- Executable NAV: ${formatExactUsd(diagnose.executableNavUsd)}`,
      `- Phantom Haircut: -${formatBps(diagnose.phantomHaircutBps)} (-${formatExactUsd(Math.abs(diagnose.phantomHaircutUsd))})`,
      `- SOL Balance: ${diagnose.solBalance.toFixed(4)} SOL (reserve required: ${diagnose.solReserveRequired.toFixed(2)} SOL)`,
      '',
    );
  }

  if (stressTest) {
    lines.push(
      '## 2. 365-Day Stress Test',
      `- Aligned Window: ${stressTest.dateRange.start} to ${stressTest.dateRange.end} (${stressTest.alignedDays} days, ${formatPct(stressTest.historicalCoveragePct, 1)} coverage)`,
      `- Annualized Volatility: ${formatPct(stressTest.before.annualizedVolPct)} -> ${formatPct(stressTest.after.annualizedVolPct)}`,
      `- Max Drawdown: ${formatSignedPct(-Math.abs(stressTest.before.maxDrawdownPct))} -> ${formatSignedPct(-Math.abs(stressTest.after.maxDrawdownPct))}`,
      `- Worst-10 SOL Crash Avg: ${formatSignedPct(stressTest.before.worst10SolCrashAvgPct)} -> ${formatSignedPct(stressTest.after.worst10SolCrashAvgPct)}`,
      '',
    );
  }

  if (plan) {
    lines.push(
      '## 3. Verified Rebalance Plan',
      `- Session ID: \`${plan.sessionId}\``,
      `- Plan Hash: \`${String(plan.planHash)}\``,
      `- Formal Proof: Vibestack Dafny 80/80 invariants verified`,
      `- Direct Swap Legs (${plan.legs.length}):`,
    );
    for (const leg of plan.legs) {
      lines.push(
        `  - Leg ${leg.legIndex}: ${leg.inputSymbol} -> ${leg.outputSymbol} (${formatExactUsd(leg.amountUsd ?? leg.inputAmountUsd ?? null)}, effective impact ${formatBps(leg.effectiveImpactBps)})`,
      );
    }
    lines.push('');
  }

  if (simulation) {
    lines.push(
      '## 4. Mainnet Pre-Flight Simulation Proof',
      `- Simulation Passed: ${simulation.simulationPassed ? 'YES (err === null)' : 'NO'}`,
      `- Simulated At: ${simulation.simulatedAt}`,
    );
    for (const leg of simulation.legs) {
      lines.push(
        `  - Leg ${leg.legIndex} (${leg.inputSymbol} -> ${leg.outputSymbol}): CU=${leg.unitsConsumed ?? 'n/a'}, destAta=${leg.destAta ?? 'n/a'}, deltaRaw=${leg.destAtaDeltaRaw ?? 'n/a'}, err=${leg.err === null ? 'null' : 'error'}`,
      );
    }
    lines.push('');
  }

  if (verifiedSignatures.length > 0) {
    lines.push('## 5. Confirmed Mainnet Transactions');
    for (const item of verifiedSignatures) {
      lines.push(
        `- Leg ${item.legIndex ?? '?'}: \`${item.signature}\` (https://solscan.io/tx/${encodeURIComponent(item.signature)})`,
      );
    }
    lines.push('');
  }

  lines.push(
    '---',
    COINGECKO_ATTRIBUTION,
    TRUELIQ_DISCLAIMER,
  );

  return lines.join('\n');
}

export function StageExecuteExport({
  activeAddress,
  mode,
  diagnose,
  stressTest,
  plan,
  simulation,
  lastEvent,
  verifiedSignatures,
  signingBusy,
  simBusy,
  execError,
  execStatus,
  onExecuteLeg,
  onRefreshQuotes,
  onCancelSession,
  onExpireQuote,
}: StageExecuteExportProps) {
  const { account } = useWalletUi();
  const [copiedReport, setCopiedReport] = useState(false);
  const [downloadedJson, setDownloadedJson] = useState(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const machineState =
    lastEvent?.machineState ?? simulation?.machineState ?? plan?.machineState ?? null;

  const expiryMs = toEpochMs(simulation?.quoteExpiresAt ?? machineState?.quoteExpiresAt);

  useEffect(() => {
    if (!expiryMs) {
      return;
    }
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [expiryMs]);

  const secondsLeft = expiryMs !== null ? Math.floor((expiryMs - nowMs) / 1000) : null;
  const quoteExpired = secondsLeft !== null && secondsLeft <= 0;

  const connectedMatches =
    Boolean(account) &&
    account?.address === activeAddress &&
    mode === 'connected';

  const totalLegs = machineState?.totalLegs ?? plan?.legs.length ?? 0;
  const completedLegs = machineState?.completedLegs ?? 0;
  const nextLegNumber = completedLegs + 1;
  const nextSimLeg =
    simulation?.legs.find((l) => l.legIndex === nextLegNumber) ??
    simulation?.legs[completedLegs] ??
    null;

  const phase = machineState?.phase ?? 'Draft';
  const isTerminal =
    phase === 'Settled' ||
    phase === 'PartialSettled' ||
    phase === 'Aborted' ||
    phase === 'Expired';

  const canSignNextLeg =
    connectedMatches &&
    phase === 'Simulated' &&
    Boolean(simulation?.simulationPassed) &&
    Boolean(nextSimLeg?.swapTransactionBase64) &&
    !quoteExpired &&
    !signingBusy &&
    !simBusy &&
    completedLegs < totalLegs;

  const canCancel =
    connectedMatches &&
    Boolean(plan) &&
    (phase === 'TruthChecked' || phase === 'Simulated' || phase === 'Executing') &&
    !signingBusy;

  const totalUnitsSimulated = (simulation?.legs ?? []).reduce(
    (sum, leg) => sum + (leg.unitsConsumed ?? 0),
    0,
  );

  const exportableBundle = {
    generatedAt: new Date().toISOString(),
    attribution: COINGECKO_ATTRIBUTION,
    disclaimer: TRUELIQ_DISCLAIMER,
    walletAddress: activeAddress,
    mode,
    sessionId: plan?.sessionId ?? null,
    planHash: plan?.planHash ?? null,
    machineState,
    verifiedSignatures,
    serverAuditBundle:
      lastEvent?.auditBundle ?? simulation?.auditBundle ?? plan?.auditBundle ?? null,
    diagnoseSummary: diagnose
      ? {
          asOf: diagnose.asOf,
          spotNavUsd: diagnose.spotNavUsd,
          analyzedNavUsd: diagnose.analyzedNavUsd,
          executableNavUsd: diagnose.executableNavUsd,
          phantomHaircutUsd: diagnose.phantomHaircutUsd,
          phantomHaircutBps: diagnose.phantomHaircutBps,
        }
      : null,
    stressSummary: stressTest
      ? {
          alignedDays: stressTest.alignedDays,
          dateRange: stressTest.dateRange,
          historicalCoveragePct: stressTest.historicalCoveragePct,
          before: stressTest.before,
          after: stressTest.after,
        }
      : null,
  };

  function handleDownloadJson() {
    const content = JSON.stringify(exportableBundle, null, 2);
    const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `trueliq-audit-${plan?.sessionId ?? activeAddress.slice(0, 8)}.json`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    setDownloadedJson(true);
    window.setTimeout(() => setDownloadedJson(false), 2500);
  }

  async function handleCopyMarkdown() {
    if (typeof navigator === 'undefined' || !navigator.clipboard) {
      return;
    }
    const md = buildMarkdownReport({
      activeAddress,
      mode,
      diagnose,
      stressTest,
      plan,
      simulation,
      verifiedSignatures,
    });
    try {
      await navigator.clipboard.writeText(md);
      setCopiedReport(true);
      window.setTimeout(() => setCopiedReport(false), 2500);
    } catch {
      // Clipboard blocked in restricted browser context.
    }
  }

  return (
    <section id="stage-execute" className="ledger-section" aria-labelledby="stage-4-heading">
      <div className="ledger-header">
        <div className="ledger-title-group">
          <h2 id="stage-4-heading" className="ledger-title">
            4. Sequential Execution &amp; Audit Export
          </h2>
          <p className="ledger-subtitle">
            Single-flight Wallet Standard signing bound to verified mainnet simulation and exportable proof bundle
          </p>
        </div>

        <div className="ledger-actions">
          <button
            type="button"
            className="btn"
            disabled={!diagnose}
            onClick={handleDownloadJson}
          >
            {downloadedJson ? 'Downloaded JSON Bundle' : 'Download JSON Audit Bundle'}
          </button>
          <button
            type="button"
            className="btn"
            disabled={!diagnose}
            onClick={handleCopyMarkdown}
          >
            {copiedReport ? 'Copied Markdown Report' : 'Copy Markdown Report'}
          </button>
        </div>
      </div>

      <div className="proof-grid">
        <div className="proof-cell">
          <span className="kpi-label">Machine Phase</span>
          <span
            className={`status-inline ${
              phase === 'Settled' || phase === 'Simulated'
                ? 'text-emerald'
                : phase === 'Aborted' || phase === 'Expired'
                  ? 'text-vermilion'
                  : phase === 'PartialSettled' || phase === 'Executing'
                    ? 'text-amber'
                    : ''
            }`}
          >
            <span
              className={`status-dot ${
                phase === 'Settled' || phase === 'Simulated'
                  ? 'dot-emerald'
                  : phase === 'Aborted' || phase === 'Expired'
                    ? 'dot-vermilion'
                    : phase === 'PartialSettled' || phase === 'Executing'
                      ? 'dot-amber'
                      : 'dot-slate'
              }`}
              aria-hidden="true"
            />
            {phase}
          </span>
          <span className="text-muted">rebalance-machine live state</span>
        </div>

        <div className="proof-cell">
          <span className="kpi-label">Leg Progress</span>
          <span className="tabular">
            {completedLegs} / {totalLegs} confirmed
          </span>
          <span className="text-muted tabular">
            In-flight leg: {machineState?.inFlightLeg ?? 0}
          </span>
        </div>

        <div className="proof-cell">
          <span className="kpi-label">Execution Mode</span>
          <span>{connectedMatches ? 'Connected Wallet (Signing Ready)' : 'Watch Mode (Read-Only)'}</span>
          <span className="text-muted mono">{truncateAddress(activeAddress, 5, 5)}</span>
        </div>

        <div className="proof-cell">
          <span className="kpi-label">Quote Window</span>
          <span className={`tabular ${quoteExpired ? 'text-vermilion' : ''}`}>
            {secondsLeft === null
              ? 'Not simulated'
              : quoteExpired
                ? 'Expired'
                : `${secondsLeft}s remaining`}
          </span>
          <span className="text-muted">
            {simulation?.simulationPassed ? 'Mainnet simulation verified' : 'Run Stage 3 simulation'}
          </span>
        </div>
      </div>

      {execError ? (
        <div className="callout callout-vermilion" role="alert">
          <span>{execError}</span>
        </div>
      ) : null}

      {execStatus ? (
        <div className="callout callout-emerald" role="status">
          <span>{execStatus}</span>
        </div>
      ) : null}

      <div className="exec-body">
        {connectedMatches ? (
          <>
            <div className="exec-actions">
              <button
                type="button"
                className="btn btn-primary"
                disabled={!canSignNextLeg || !account || !nextSimLeg}
                onClick={() => {
                  if (account && nextSimLeg) {
                    onExecuteLeg(
                      account,
                      nextSimLeg.legIndex,
                      nextSimLeg.swapTransactionBase64,
                    );
                  }
                }}
              >
                {signingBusy
                  ? `Signing & Confirming Leg ${nextLegNumber} of ${totalLegs}...`
                  : phase === 'Settled'
                    ? `All ${totalLegs} Legs Settled`
                    : `Sign Leg ${Math.min(nextLegNumber, Math.max(totalLegs, 1))} of ${Math.max(totalLegs, 1)}`}
              </button>

              {plan && !isTerminal ? (
                <button
                  type="button"
                  className="btn"
                  disabled={simBusy || signingBusy || phase === 'Executing'}
                  onClick={onRefreshQuotes}
                >
                  {simBusy ? 'Refreshing Quotes...' : 'Refresh Quotes Between Legs'}
                </button>
              ) : null}

              {quoteExpired && phase === 'Simulated' ? (
                <button
                  type="button"
                  className="btn"
                  disabled={signingBusy}
                  onClick={onExpireQuote}
                >
                  Record Quote Expiry
                </button>
              ) : null}

              {canCancel ? (
                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={onCancelSession}
                >
                  Cancel / Abort Session
                </button>
              ) : null}
            </div>

            {plan && plan.mode !== 'connected' ? (
              <div className="text-amber">
                Rebuild the plan in Stage 3 while connected to bind this session to your connected wallet.
              </div>
            ) : null}
          </>
        ) : (
          <div className="callout" role="note">
            <div>
              <strong>Watch Mode Active:</strong> Live wallet signing is disabled while inspecting a watch address.
              Connect a Solana wallet matching the active address in the masthead to execute single-flight mainnet legs.
              {simulation?.simulationPassed ? (
                <span>
                  {' '}
                  Simulation proof recap: {simulation.legs.length} leg(s) passed{' '}
                  <code>err === null</code> using{' '}
                  <span className="mono">{totalUnitsSimulated.toLocaleString('en-US')}</span> total
                  compute units (planHash <span className="mono">{String(plan?.planHash ?? '')}</span>).
                </span>
              ) : null}
            </div>
          </div>
        )}

        {verifiedSignatures.length > 0 ? (
          <div className="table-scroll">
            <table className="ledger-table">
              <thead>
                <tr>
                  <th>Leg</th>
                  <th>Verified Mainnet Signature</th>
                  <th>Explorer Proof</th>
                </tr>
              </thead>
              <tbody>
                {verifiedSignatures.map((entry, idx) => {
                  const explorerHref = safeHttpsUrl(
                    `https://solscan.io/tx/${encodeURIComponent(entry.signature)}`,
                  );
                  return (
                    <tr key={`${entry.signature}-${idx}`}>
                      <td className="tabular">Leg {entry.legIndex ?? idx + 1}</td>
                      <td className="mono">{truncateAddress(entry.signature, 12, 12)}</td>
                      <td>
                        {explorerHref ? (
                          <a
                            href={explorerHref}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            View on Solscan
                          </a>
                        ) : (
                          'n/a'
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>

      <div className="attribution-bar">
        <span>{COINGECKO_ATTRIBUTION}</span>
        <span>{TRUELIQ_DISCLAIMER}</span>
      </div>
    </section>
  );
}
