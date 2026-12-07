'use client';

import { useState } from 'react';
import {
  formatBps,
  formatExactUsd,
  formatTokenAmount,
  formatTimestamp,
  safeHttpsUrl,
  truncateAddress,
} from '@/lib/api';
import {
  COINGECKO_ATTRIBUTION,
  TRUELIQ_DISCLAIMER,
  type DiagnoseResponse,
  type DiagnosedHolding,
} from '@/lib/types';

interface StageDiagnoseProps {
  diagnose: DiagnoseResponse | null;
  loading: boolean;
  error: string | null;
  activeAddress: string;
  mode: 'watch' | 'connected';
  onRefresh: () => void;
}

type BucketFilter = 'analyzed' | 'all';

function isAnalyzedHolding(holding: DiagnosedHolding): boolean {
  const b = (holding.bucket ?? '').toLowerCase();
  return b === 'analyzed' || b === 'core' || b === 'executable' || b.includes('analyz');
}

function statusTone(statusTag: string): 'emerald' | 'amber' | 'vermilion' | 'slate' {
  const normalized = statusTag.toLowerCase();
  if (
    normalized.includes('executable') ||
    normalized.includes('verified') ||
    normalized.includes('liquid') ||
    normalized.includes('tier-1') ||
    normalized.includes('tier1') ||
    normalized === 'ok'
  ) {
    return 'emerald';
  }
  if (
    normalized.includes('cliff') ||
    normalized.includes('strand') ||
    normalized.includes('unrout') ||
    normalized.includes('fail') ||
    normalized.includes('illiquid')
  ) {
    return 'vermilion';
  }
  if (
    normalized.includes('cap') ||
    normalized.includes('haircut') ||
    normalized.includes('severe') ||
    normalized.includes('degraded') ||
    normalized.includes('tier-2')
  ) {
    return 'amber';
  }
  return 'slate';
}

export function StageDiagnose({
  diagnose,
  loading,
  error,
  activeAddress,
  mode,
  onRefresh,
}: StageDiagnoseProps) {
  const [filter, setFilter] = useState<BucketFilter>('analyzed');
  const [copiedWallet, setCopiedWallet] = useState(false);

  const holdings = diagnose?.holdings ?? [];
  const analyzedHoldings = holdings.filter(isAnalyzedHolding);
  const visibleHoldings =
    filter === 'analyzed' && analyzedHoldings.length > 0 ? analyzedHoldings : holdings;

  async function handleCopyWallet() {
    const target = diagnose?.walletAddress ?? activeAddress;
    if (!target || typeof navigator === 'undefined' || !navigator.clipboard) {
      return;
    }
    try {
      await navigator.clipboard.writeText(target);
      setCopiedWallet(true);
      window.setTimeout(() => setCopiedWallet(false), 2000);
    } catch {
      // Clipboard write unavailable in current browser context.
    }
  }

  return (
    <section id="stage-diagnose" className="ledger-section" aria-labelledby="stage-1-heading">
      <div className="ledger-header">
        <div className="ledger-title-group">
          <h1 id="stage-1-heading" className="ledger-title">
            1. Executable Liquidity Diagnosis
          </h1>
          <p className="ledger-subtitle">
            Live spot valuation compared against mainnet executable exit depth
          </p>
        </div>

        <div className="ledger-actions">
          <div className="segmented" role="tablist" aria-label="Holdings bucket filter">
            <button
              type="button"
              role="tab"
              aria-selected={filter === 'analyzed'}
              className="segmented-btn"
              onClick={() => setFilter('analyzed')}
            >
              Analyzed ({analyzedHoldings.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={filter === 'all'}
              className="segmented-btn"
              onClick={() => setFilter('all')}
            >
              All Buckets ({holdings.length})
            </button>
          </div>
          <button
            type="button"
            className="btn"
            onClick={onRefresh}
            disabled={loading}
          >
            {loading ? 'Refreshing...' : 'Refresh Diagnosis'}
          </button>
        </div>
      </div>

      <div className="meta-strip">
        <div className="meta-pair">
          <span className="meta-label">Wallet:</span>
          <span className="mono" title={diagnose?.walletAddress ?? activeAddress}>
            {truncateAddress(diagnose?.walletAddress ?? activeAddress, 6, 6)}
          </span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={handleCopyWallet}
          >
            {copiedWallet ? 'Copied' : 'Copy'}
          </button>
          <span className="meta-label">
            ({mode === 'connected' ? 'Connected wallet' : 'Watch mode'})
          </span>
        </div>

        <div className="meta-pair">
          <span className="meta-label">SOL gas reserve:</span>
          {diagnose ? (
            <span
              className={`status-inline tabular ${
                diagnose.hasSufficientSolReserve ? 'text-emerald' : 'text-vermilion'
              }`}
            >
              <span
                className={`status-dot ${
                  diagnose.hasSufficientSolReserve ? 'dot-emerald' : 'dot-vermilion'
                }`}
                aria-hidden="true"
              />
              {diagnose.solBalance.toFixed(4)} SOL (min {diagnose.solReserveRequired.toFixed(2)}{' '}
              SOL: {diagnose.hasSufficientSolReserve ? 'Sufficient' : 'Insufficient'})
            </span>
          ) : (
            <span className="text-muted">Checking...</span>
          )}
        </div>

        <div className="meta-pair">
          <span className="meta-label">Snapshot:</span>
          <span className="tabular">{diagnose ? formatTimestamp(diagnose.asOf) : 'Loading...'}</span>
        </div>
      </div>

      {error ? (
        <div className="callout callout-vermilion" role="alert">
          <span>Diagnosis request failed: {error}</span>
          <button type="button" className="btn btn-sm" onClick={onRefresh}>
            Retry
          </button>
        </div>
      ) : null}

      {diagnose?.degradedQuotes ? (
        <div className="callout callout-amber" role="status">
          <span>
            Degraded quote warning: one or more upstream routes returned partial or stale exit depth.
          </span>
        </div>
      ) : null}

      <div className="kpi-strip">
        <div className="kpi-cell">
          <span className="kpi-label">Spot NAV</span>
          <span className="kpi-value tabular">
            {diagnose ? formatExactUsd(diagnose.spotNavUsd) : 'Loading...'}
          </span>
          <span className="kpi-sub">Total spot-marked wallet inventory</span>
        </div>

        <div className="kpi-cell">
          <span className="kpi-label">Analyzed NAV</span>
          <span className="kpi-value tabular">
            {diagnose ? formatExactUsd(diagnose.analyzedNavUsd) : 'Loading...'}
          </span>
          <span className="kpi-sub">Rebalance-eligible scope (excl. dust/unpriced)</span>
        </div>

        <div className="kpi-cell">
          <span className="kpi-label">Executable NAV</span>
          <span className="kpi-value tabular text-emerald">
            {diagnose ? formatExactUsd(diagnose.executableNavUsd) : 'Loading...'}
          </span>
          <span className="kpi-sub">Live quoted mainnet liquidation proceeds</span>
        </div>

        <div className="kpi-cell">
          <span className="kpi-label">Phantom Haircut</span>
          <span
            className={`kpi-value tabular ${
              diagnose && diagnose.phantomHaircutBps > 0 ? 'text-vermilion' : ''
            }`}
          >
            {diagnose ? `-${formatBps(diagnose.phantomHaircutBps)}` : 'Loading...'}
          </span>
          <span className="kpi-sub text-vermilion">
            {diagnose ? `-${formatExactUsd(Math.abs(diagnose.phantomHaircutUsd))} unrealized slippage` : 'Computing...'}
          </span>
        </div>
      </div>

      {loading && !diagnose ? (
        <div className="empty-state">
          Fetching live balances, spot marks, and executable mainnet exit quotes...
        </div>
      ) : visibleHoldings.length === 0 ? (
        <div className="empty-state">
          No holdings matched this bucket filter for {truncateAddress(activeAddress)}.
        </div>
      ) : (
        <div className="table-scroll">
          <table className="ledger-table">
            <thead>
              <tr>
                <th>Asset</th>
                <th>Bucket</th>
                <th className="num-col">Balance</th>
                <th className="num-col">Spot price</th>
                <th className="num-col">Spot value</th>
                <th className="num-col">Executable value</th>
                <th className="num-col">Haircut</th>
                <th className="num-col">Impact</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {visibleHoldings.map((holding) => {
                const safeLogo = safeHttpsUrl(holding.logoUrl);
                const tone = statusTone(holding.statusTag);
                const hasScale =
                  holding.scaledUiMultiplier !== null &&
                  holding.scaledUiMultiplier !== 1;
                return (
                  <tr key={holding.mint}>
                    <td>
                      <div className="asset-cell">
                        {safeLogo ? (
                          <img
                            src={safeLogo}
                            alt={`${holding.symbol} icon`}
                            className="asset-logo"
                            width={22}
                            height={22}
                            loading="lazy"
                          />
                        ) : (
                          <span className="asset-fallback" aria-hidden="true">
                            {holding.symbol.slice(0, 2).toUpperCase()}
                          </span>
                        )}
                        <div>
                          <div className="asset-symbol">{holding.symbol}</div>
                          <div className="asset-name">{holding.name}</div>
                        </div>
                      </div>
                    </td>
                    <td>{holding.bucket}</td>
                    <td className="num-col">
                      <div>{formatTokenAmount(holding.balanceUi)}</div>
                      {hasScale ? (
                        <div className="text-amber">
                          ScaledUi {holding.scaledUiMultiplier}x
                        </div>
                      ) : null}
                    </td>
                    <td className="num-col">{formatExactUsd(holding.spotPriceUsd)}</td>
                    <td className="num-col">{formatExactUsd(holding.spotValueUsd)}</td>
                    <td className="num-col">
                      {holding.executableValueUsd !== null
                        ? formatExactUsd(holding.executableValueUsd)
                        : 'Unquoted'}
                    </td>
                    <td
                      className={`num-col ${
                        holding.haircutUsd !== null && holding.haircutUsd > 0
                          ? 'text-vermilion'
                          : ''
                      }`}
                    >
                      {holding.haircutUsd !== null
                        ? `-${formatExactUsd(Math.abs(holding.haircutUsd))}`
                        : 'n/a'}
                      {holding.haircutBps !== null ? (
                        <div className="text-muted">{formatBps(holding.haircutBps)}</div>
                      ) : null}
                    </td>
                    <td className="num-col">
                      {holding.priceImpactBps !== null
                        ? formatBps(holding.priceImpactBps)
                        : 'n/a'}
                    </td>
                    <td>
                      <span
                        className={`status-inline ${
                          tone === 'emerald'
                            ? 'text-emerald'
                            : tone === 'amber'
                              ? 'text-amber'
                              : tone === 'vermilion'
                                ? 'text-vermilion'
                                : 'text-muted'
                        }`}
                      >
                        <span className={`status-dot dot-${tone}`} aria-hidden="true" />
                        {holding.statusTag}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <div className="attribution-bar">
        <span>{diagnose?.attribution || COINGECKO_ATTRIBUTION}</span>
        <span>{diagnose?.disclaimer || TRUELIQ_DISCLAIMER}</span>
      </div>
    </section>
  );
}
