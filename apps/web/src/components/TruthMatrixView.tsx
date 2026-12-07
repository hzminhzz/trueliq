'use client';

import { isAddress } from '@solana/kit';
import { useMemo, useState, type FormEvent } from 'react';
import {
  formatBps,
  formatExactUsd,
  formatTimestamp,
  inspectTruthMint,
  normalizeTruthTier,
  truncateAddress,
} from '@/lib/api';
import {
  COINGECKO_ATTRIBUTION,
  TRUELIQ_DISCLAIMER,
  type CanonicalTruthTier,
  type MintInspectResponse,
  type Token2022Extensions,
  type TruthRegistryMint,
  type TruthRegistryResponse,
} from '@/lib/types';

interface TruthMatrixViewProps {
  registry: TruthRegistryResponse | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
}

type TierFilter = 'All' | CanonicalTruthTier;

const LADDER_TIERS = [1000, 10000, 25000, 100000] as const;

function tierColorClass(tier: CanonicalTruthTier): string {
  if (tier === 'Tier-1 Core') return 'text-emerald';
  if (tier === 'Tier-2 Capped') return 'text-amber';
  return 'text-vermilion';
}

function tierDotClass(tier: CanonicalTruthTier): string {
  if (tier === 'Tier-1 Core') return 'dot-emerald';
  if (tier === 'Tier-2 Capped') return 'dot-amber';
  return 'dot-vermilion';
}

function formatLadderCell(
  mint: TruthRegistryMint,
  usd: number,
): { text: string; tone: 'emerald' | 'amber' | 'vermilion' | 'muted' } {
  const step = mint.buyLadder.find((b) => Math.round(b.usd) === usd);
  if (!step) {
    return { text: 'n/a', tone: 'muted' };
  }
  const statusLower = step.status.toLowerCase();
  if (
    step.effectiveImpactBps === null ||
    statusLower.includes('unrout') ||
    statusLower.includes('fail') ||
    statusLower.includes('no_route')
  ) {
    return { text: 'Unroutable', tone: 'vermilion' };
  }
  const bps = Math.round(step.effectiveImpactBps);
  if (bps > 250 || statusLower.includes('cliff')) {
    return { text: `${bps} bps`, tone: 'vermilion' };
  }
  if (bps > 100) {
    return { text: `${bps} bps`, tone: 'amber' };
  }
  return { text: `${bps} bps`, tone: 'emerald' };
}

function formatExitCell(mint: TruthRegistryMint): {
  text: string;
  tone: 'emerald' | 'amber' | 'vermilion' | 'muted';
} {
  const exit = mint.exit25k;
  if (!exit) {
    return { text: 'n/a', tone: 'muted' };
  }
  const statusLower = exit.status.toLowerCase();
  if (
    exit.effectiveImpactBps === null ||
    statusLower.includes('unrout') ||
    statusLower.includes('fail') ||
    statusLower.includes('no_route')
  ) {
    return { text: 'Unroutable', tone: 'vermilion' };
  }
  const bps = Math.round(exit.effectiveImpactBps);
  if (bps > 250) {
    return { text: `${bps} bps`, tone: 'vermilion' };
  }
  if (bps > 100) {
    return { text: `${bps} bps`, tone: 'amber' };
  }
  return { text: `${bps} bps`, tone: 'emerald' };
}

function summarizeExtensions(
  ext: Token2022Extensions | undefined,
  spoofRisk: boolean | undefined,
): string[] {
  const flags: string[] = [];
  if (spoofRisk) {
    flags.push('SpoofRisk');
  }
  if (!ext) {
    return flags;
  }
  if (ext.permanentDelegate) {
    flags.push('PermanentDelegate');
  }
  if (ext.scaledUiMultiplier !== null && ext.scaledUiMultiplier !== 1) {
    flags.push(`ScaledUiAmount (${ext.scaledUiMultiplier}x)`);
  }
  if (ext.defaultAccountStateFrozen) {
    flags.push('DefaultAccountState=Frozen');
  }
  if (ext.transferFeeBps !== null && ext.transferFeeBps > 0) {
    flags.push(`TransferFee (${ext.transferFeeBps} bps)`);
  }
  if (ext.paused) {
    flags.push('Paused');
  } else if (ext.pausable) {
    flags.push('Pausable');
  }
  if (ext.nonTransferable) {
    flags.push('NonTransferable');
  }
  if (ext.transferHookProgramId) {
    flags.push('TransferHook');
  }
  return flags;
}

export function TruthMatrixView({
  registry,
  loading,
  error,
  onRefresh,
}: TruthMatrixViewProps) {
  const [tierFilter, setTierFilter] = useState<TierFilter>('All');
  const [inspectInput, setInspectInput] = useState('');
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [inspectLoading, setInspectLoading] = useState(false);
  const [inspectResult, setInspectResult] = useState<MintInspectResponse | null>(null);

  const mints = registry?.mints ?? [];

  const tierCounts = useMemo(() => {
    const counts: Record<CanonicalTruthTier, number> = {
      'Tier-1 Core': 0,
      'Tier-2 Capped': 0,
      Cliff: 0,
      Unroutable: 0,
    };
    for (const m of mints) {
      counts[normalizeTruthTier(m.computedTier)] += 1;
    }
    return counts;
  }, [mints]);

  const filteredMints = useMemo(() => {
    if (tierFilter === 'All') {
      return mints;
    }
    return mints.filter((m) => normalizeTruthTier(m.computedTier) === tierFilter);
  }, [mints, tierFilter]);

  async function handleInspectSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const candidate = inspectInput.trim();
    if (!candidate) {
      setInspectError('Paste a Solana token mint address to run a live $10k probe.');
      return;
    }
    if (!isAddress(candidate)) {
      setInspectError('Invalid Solana mint address. Expected a valid base58 public key.');
      return;
    }
    setInspectError(null);
    setInspectLoading(true);
    try {
      const result = await inspectTruthMint(candidate);
      setInspectResult(result);
    } catch (err) {
      setInspectError(err instanceof Error ? err.message : 'Single-mint inspection failed.');
    } finally {
      setInspectLoading(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <section className="ledger-section" aria-labelledby="truth-matrix-heading">
        <div className="ledger-header">
          <div className="ledger-title-group">
            <h1 id="truth-matrix-heading" className="ledger-title">
              Solana RWA Truth Matrix
            </h1>
            <p className="ledger-subtitle">
              Live mainnet buy/exit impact ladder and Token-2022 extension audit across curated Solana RWAs
            </p>
          </div>

          <div className="ledger-actions">
            <button
              type="button"
              className="btn"
              disabled={loading}
              onClick={onRefresh}
            >
              {loading ? 'Refreshing...' : 'Refresh Matrix'}
            </button>
          </div>
        </div>

        <div className="meta-strip">
          <div className="meta-pair">
            <span className="meta-label">Epoch:</span>
            <span className="mono">{registry ? registry.epoch : 'n/a'}</span>
            <span className="meta-label">| Slot:</span>
            <span className="mono">{registry ? registry.slot.toLocaleString('en-US') : 'n/a'}</span>
            <span className="meta-label">| Updated:</span>
            <span className="tabular">{registry ? formatTimestamp(registry.generatedAt) : 'Loading...'}</span>
            {registry?.stale ? (
              <span className="text-amber">(Stale cache: refreshing upstream)</span>
            ) : null}
          </div>

          <div className="segmented" role="tablist" aria-label="Filter RWAs by Truth Tier">
            {(
              [
                ['All', mints.length],
                ['Tier-1 Core', tierCounts['Tier-1 Core']],
                ['Tier-2 Capped', tierCounts['Tier-2 Capped']],
                ['Cliff', tierCounts.Cliff],
                ['Unroutable', tierCounts.Unroutable],
              ] as const
            ).map(([label, count]) => (
              <button
                key={label}
                type="button"
                role="tab"
                aria-selected={tierFilter === label}
                className="segmented-btn"
                onClick={() => setTierFilter(label)}
              >
                {label} ({count})
              </button>
            ))}
          </div>
        </div>

        {error ? (
          <div className="callout callout-vermilion" role="alert">
            <span>Truth Registry failed to load: {error}</span>
            <button type="button" className="btn btn-sm" onClick={onRefresh}>
              Retry
            </button>
          </div>
        ) : null}

        {loading && mints.length === 0 ? (
          <div className="empty-state">Loading Solana RWA Truth Registry...</div>
        ) : (
          <div className="table-scroll">
            <table className="ledger-table">
              <thead>
                <tr>
                  <th>Asset / Issuer / Mint</th>
                  <th>Computed Tier</th>
                  <th className="num-col">Spot Price</th>
                  <th className="num-col">Buy $1k</th>
                  <th className="num-col">Buy $10k</th>
                  <th className="num-col">Buy $25k</th>
                  <th className="num-col">Buy $100k</th>
                  <th className="num-col">Exit $25k</th>
                  <th>Token Program &amp; Extensions</th>
                  <th>Classification Reason</th>
                </tr>
              </thead>
              <tbody>
                {filteredMints.map((item) => {
                  const canonicalTier = normalizeTruthTier(item.computedTier);
                  const extFlags = summarizeExtensions(item.extensions, item.spoofRisk);
                  const exitCell = formatExitCell(item);

                  return (
                    <tr key={item.mint}>
                      <td>
                        <div className="asset-symbol">
                          {item.symbol} <span className="text-muted">({item.issuer})</span>
                        </div>
                        <div className="asset-name">{item.name}</div>
                        <div className="mono text-muted" title={item.mint}>
                          {truncateAddress(item.mint, 6, 4)}
                        </div>
                      </td>
                      <td>
                        <span className={`status-inline ${tierColorClass(canonicalTier)}`}>
                          <span
                            className={`status-dot ${tierDotClass(canonicalTier)}`}
                            aria-hidden="true"
                          />
                          {canonicalTier}
                        </span>
                      </td>
                      <td className="num-col">{formatExactUsd(item.spotPriceUsd)}</td>
                      {LADDER_TIERS.map((usd) => {
                        const cell = formatLadderCell(item, usd);
                        return (
                          <td
                            key={usd}
                            className={`num-col ${
                              cell.tone === 'emerald'
                                ? 'text-emerald'
                                : cell.tone === 'amber'
                                  ? 'text-amber'
                                  : cell.tone === 'vermilion'
                                    ? 'text-vermilion'
                                    : 'text-muted'
                            }`}
                          >
                            {cell.text}
                          </td>
                        );
                      })}
                      <td
                        className={`num-col ${
                          exitCell.tone === 'emerald'
                            ? 'text-emerald'
                            : exitCell.tone === 'amber'
                              ? 'text-amber'
                              : exitCell.tone === 'vermilion'
                                ? 'text-vermilion'
                                : 'text-muted'
                        }`}
                      >
                        {exitCell.text}
                      </td>
                      <td>
                        <div>{item.tokenProgramLabel}</div>
                        {extFlags.length > 0 ? (
                          <div
                            className={
                              item.spoofRisk || item.extensions.defaultAccountStateFrozen
                                ? 'text-vermilion'
                                : 'text-amber'
                            }
                          >
                            {extFlags.join(', ')}
                          </div>
                        ) : (
                          <div className="text-muted">No hazardous extensions</div>
                        )}
                      </td>
                      <td>{item.classificationReason}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <div className="attribution-bar">
          <span>{registry?.attribution || COINGECKO_ATTRIBUTION}</span>
          <span>{registry?.disclaimer || TRUELIQ_DISCLAIMER}</span>
        </div>
      </section>

      <section className="ledger-section" aria-labelledby="single-mint-inspector-heading">
        <div className="ledger-header">
          <div className="ledger-title-group">
            <h2 id="single-mint-inspector-heading" className="ledger-title">
              Single-Mint Paste Inspector
            </h2>
            <p className="ledger-subtitle">
              Run an on-demand $10k mainnet liquidity probe and Token-2022 extension check for any Solana SPL mint
            </p>
          </div>
        </div>

        <form className="inspector-form" onSubmit={handleInspectSubmit} noValidate>
          <input
            type="text"
            className="text-input inspector-input"
            value={inspectInput}
            onChange={(e) => {
              setInspectInput(e.target.value);
              if (inspectError) setInspectError(null);
            }}
            placeholder="Paste any Solana SPL or Token-2022 mint address"
            aria-label="Solana mint address to inspect"
            spellCheck={false}
            autoComplete="off"
          />
          <button
            type="submit"
            className="btn btn-primary"
            disabled={inspectLoading}
          >
            {inspectLoading ? 'Probing $10k Route...' : 'Inspect Mint ($10k Probe)'}
          </button>
        </form>

        {inspectError ? (
          <div className="callout callout-vermilion" role="alert">
            <span>{inspectError}</span>
          </div>
        ) : null}

        {inspectResult ? (
          <div className="table-scroll">
            <table className="ledger-table">
              <thead>
                <tr>
                  <th>Mint</th>
                  <th>Program / Decimals</th>
                  <th>Tier / Status</th>
                  <th className="num-col">$10k Probe Impact</th>
                  <th>Token-2022 Extensions</th>
                  <th>Notes</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>
                    <div className="asset-symbol">
                      {inspectResult.symbol || 'Unknown Mint'}{' '}
                      {inspectResult.name ? (
                        <span className="text-muted">({inspectResult.name})</span>
                      ) : null}
                    </div>
                    <div className="mono text-muted">{inspectResult.mint}</div>
                  </td>
                  <td>
                    <div>{inspectResult.tokenProgramLabel || 'SPL Token'}</div>
                    <div className="text-muted tabular">
                      Decimals: {inspectResult.decimals ?? 'n/a'}
                    </div>
                  </td>
                  <td>
                    {inspectResult.computedTier
                      ? normalizeTruthTier(inspectResult.computedTier)
                      : inspectResult.probe10k?.status ?? 'Checked'}
                  </td>
                  <td className="num-col">
                    {inspectResult.probe10k?.effectiveImpactBps !== null &&
                    inspectResult.probe10k?.effectiveImpactBps !== undefined
                      ? formatBps(inspectResult.probe10k.effectiveImpactBps)
                      : inspectResult.buyLadder?.find((b) => Math.round(b.usd) === 10000)
                            ?.effectiveImpactBps !== undefined
                        ? formatBps(
                            inspectResult.buyLadder.find((b) => Math.round(b.usd) === 10000)
                              ?.effectiveImpactBps,
                          )
                        : 'Unroutable'}
                  </td>
                  <td>
                    {summarizeExtensions(inspectResult.extensions, inspectResult.spoofRisk).join(
                      ', ',
                    ) || 'None detected'}
                  </td>
                  <td>
                    {inspectResult.classificationReason ||
                      inspectResult.probe10k?.status ||
                      'Live $10k probe complete'}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        ) : null}

        <div className="attribution-bar">
          <span>{inspectResult?.attribution || COINGECKO_ATTRIBUTION}</span>
          <span>{inspectResult?.disclaimer || TRUELIQ_DISCLAIMER}</span>
        </div>
      </section>
    </div>
  );
}
