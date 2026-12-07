'use client';

import { useMemo, useState } from 'react';
import {
  formatExactUsd,
  formatPct,
  formatSignedPct,
  normalizeTruthTier,
} from '@/lib/api';
import {
  COINGECKO_ATTRIBUTION,
  TRUELIQ_DISCLAIMER,
  type AllocationPreset,
  type AllocationWeightInput,
  type EquityCurvePoint,
  type StressTestResponse,
  type TruthRegistryMint,
} from '@/lib/types';

interface StageTargetStressProps {
  allocationPresets: AllocationPreset[];
  selectedPresetId: string | null;
  customWeights: AllocationWeightInput[];
  analyzedNavUsd: number;
  truthMints: TruthRegistryMint[];
  stressTest: StressTestResponse | null;
  loading: boolean;
  error: string | null;
  onSelectPreset: (preset: AllocationPreset) => void;
  onUpdateWeightBps: (mint: string, weightBps: number) => void;
  onNormalizeWeights: () => void;
  onRunStressTest: () => void;
}

const TIER2_CAP_USD = 25_000;

function EquityCurveChart({ points }: { points: EquityCurvePoint[] }) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const chartGeometry = useMemo(() => {
    if (points.length < 2) {
      return null;
    }
    const width = 820;
    const height = 250;
    const padLeft = 48;
    const padRight = 18;
    const padTop = 16;
    const padBottom = 30;
    const innerW = width - padLeft - padRight;
    const innerH = height - padTop - padBottom;

    let minVal = Infinity;
    let maxVal = -Infinity;
    for (const pt of points) {
      for (const v of [pt.beforeIndex, pt.afterIndex, pt.solIndex]) {
        if (Number.isFinite(v)) {
          if (v < minVal) minVal = v;
          if (v > maxVal) maxVal = v;
        }
      }
    }
    if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) {
      return null;
    }
    const span = Math.max(maxVal - minVal, 5);
    const yMin = Math.floor((minVal - span * 0.08) / 5) * 5;
    const yMax = Math.ceil((maxVal + span * 0.08) / 5) * 5;
    const ySpan = Math.max(yMax - yMin, 10);

    const xOf = (idx: number) =>
      padLeft + (idx / Math.max(points.length - 1, 1)) * innerW;
    const yOf = (val: number) =>
      padTop + innerH - ((val - yMin) / ySpan) * innerH;

    const toPath = (selector: (pt: EquityCurvePoint) => number) =>
      points
        .map((pt, i) => `${i === 0 ? 'M' : 'L'}${xOf(i).toFixed(1)},${yOf(selector(pt)).toFixed(1)}`)
        .join(' ');

    const tickCount = 4;
    const yTicks = Array.from({ length: tickCount + 1 }, (_, i) => {
      const val = yMin + (ySpan * i) / tickCount;
      return { val, y: yOf(val) };
    });

    const midIdx = Math.floor(points.length / 2);
    const xTicks = [
      { idx: 0, label: points[0].date, x: xOf(0) },
      { idx: midIdx, label: points[midIdx].date, x: xOf(midIdx) },
      { idx: points.length - 1, label: points[points.length - 1].date, x: xOf(points.length - 1) },
    ];

    return {
      width,
      height,
      padLeft,
      padRight,
      padTop,
      padBottom,
      innerW,
      innerH,
      xOf,
      yOf,
      yTicks,
      xTicks,
      beforePath: toPath((p) => p.beforeIndex),
      afterPath: toPath((p) => p.afterIndex),
      solPath: toPath((p) => p.solIndex),
      baselineY: yMin <= 100 && yMax >= 100 ? yOf(100) : null,
    };
  }, [points]);

  if (!chartGeometry) {
    return (
      <div className="empty-state">
        Equity curve series will appear once 365-day aligned history loads.
      </div>
    );
  }

  const activePoint =
    hoverIdx !== null && points[hoverIdx] ? points[hoverIdx] : points[points.length - 1];
  const activeX =
    hoverIdx !== null ? chartGeometry.xOf(hoverIdx) : null;

  return (
    <div className="chart-wrap">
      <div className="chart-legend">
        <div className="legend-items">
          <span className="legend-item">
            <span className="legend-swatch" style={{ backgroundColor: '#0E5A42', height: 3 }} />
            <span>Target RWA ({activePoint.afterIndex.toFixed(1)})</span>
          </span>
          <span className="legend-item">
            <span className="legend-swatch" style={{ backgroundColor: '#4A544E' }} />
            <span>Current ({activePoint.beforeIndex.toFixed(1)})</span>
          </span>
          <span className="legend-item">
            <span className="legend-swatch" style={{ backgroundColor: '#B92B27' }} />
            <span>SOL ({activePoint.solIndex.toFixed(1)})</span>
          </span>
        </div>
        <span className="text-muted tabular">
          {hoverIdx !== null ? `Date: ${activePoint.date}` : `End: ${activePoint.date} (Index = 100 at start)`}
        </span>
      </div>

      <svg
        viewBox={`0 0 ${chartGeometry.width} ${chartGeometry.height}`}
        className="equity-svg"
        role="img"
        aria-label="365-day indexed equity curve comparing current portfolio, target RWA portfolio, and SOL benchmark"
        onMouseLeave={() => setHoverIdx(null)}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          if (rect.width <= 0) return;
          const relX = ((e.clientX - rect.left) / rect.width) * chartGeometry.width;
          const ratio = (relX - chartGeometry.padLeft) / chartGeometry.innerW;
          const clamped = Math.max(0, Math.min(1, ratio));
          setHoverIdx(Math.round(clamped * (points.length - 1)));
        }}
      >
        {chartGeometry.yTicks.map((tick) => (
          <g key={tick.val.toFixed(2)}>
            <line
              x1={chartGeometry.padLeft}
              x2={chartGeometry.width - chartGeometry.padRight}
              y1={tick.y}
              y2={tick.y}
              stroke="#DCE1DA"
              strokeWidth="1"
            />
            <text
              x={chartGeometry.padLeft - 8}
              y={tick.y + 4}
              textAnchor="end"
              fill="#4A544E"
              fontSize="13"
            >
              {Math.round(tick.val)}
            </text>
          </g>
        ))}

        {chartGeometry.baselineY !== null ? (
          <line
            x1={chartGeometry.padLeft}
            x2={chartGeometry.width - chartGeometry.padRight}
            y1={chartGeometry.baselineY}
            y2={chartGeometry.baselineY}
            stroke="#C3CCC0"
            strokeDasharray="4 4"
            strokeWidth="1"
          />
        ) : null}

        <path
          d={chartGeometry.solPath}
          fill="none"
          stroke="#B92B27"
          strokeWidth="1.4"
          strokeOpacity="0.65"
        />
        <path
          d={chartGeometry.beforePath}
          fill="none"
          stroke="#4A544E"
          strokeWidth="1.9"
        />
        <path
          d={chartGeometry.afterPath}
          fill="none"
          stroke="#0E5A42"
          strokeWidth="2.4"
        />

        {activeX !== null && hoverIdx !== null ? (
          <g>
            <line
              x1={activeX}
              x2={activeX}
              y1={chartGeometry.padTop}
              y2={chartGeometry.height - chartGeometry.padBottom}
              stroke="#111613"
              strokeWidth="1"
              strokeDasharray="2 3"
            />
            <circle
              cx={activeX}
              cy={chartGeometry.yOf(points[hoverIdx].afterIndex)}
              r="4"
              fill="#0E5A42"
            />
            <circle
              cx={activeX}
              cy={chartGeometry.yOf(points[hoverIdx].beforeIndex)}
              r="3.5"
              fill="#4A544E"
            />
            <circle
              cx={activeX}
              cy={chartGeometry.yOf(points[hoverIdx].solIndex)}
              r="3"
              fill="#B92B27"
            />
          </g>
        ) : null}

        {chartGeometry.xTicks.map((tick) => (
          <text
            key={tick.idx}
            x={tick.x}
            y={chartGeometry.height - 8}
            textAnchor={tick.idx === 0 ? 'start' : tick.idx === points.length - 1 ? 'end' : 'middle'}
            fill="#4A544E"
            fontSize="13"
          >
            {tick.label}
          </text>
        ))}
      </svg>
    </div>
  );
}

export function StageTargetStress({
  allocationPresets,
  selectedPresetId,
  customWeights,
  analyzedNavUsd,
  truthMints,
  stressTest,
  loading,
  error,
  onSelectPreset,
  onUpdateWeightBps,
  onNormalizeWeights,
  onRunStressTest,
}: StageTargetStressProps) {
  const [showCrashDays, setShowCrashDays] = useState(false);

  const tierByMint = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of truthMints) {
      map.set(m.mint, normalizeTruthTier(m.computedTier));
    }
    if (stressTest) {
      for (const t of stressTest.targetAllocation) {
        map.set(t.mint, normalizeTruthTier(t.tier));
      }
    }
    return map;
  }, [truthMints, stressTest]);

  const totalBps = customWeights.reduce((acc, w) => acc + w.weightBps, 0);
  const sumValid = totalBps === 10_000;

  const liveTier2Warnings = useMemo(() => {
    const warnings: string[] = [];
    for (const w of customWeights) {
      const tier = tierByMint.get(w.mint);
      const allocUsd = (analyzedNavUsd * w.weightBps) / 10_000;
      if (tier === 'Tier-2 Capped' && allocUsd > TIER2_CAP_USD) {
        warnings.push(
          `${w.symbol} (${formatExactUsd(allocUsd)}) exceeds the $25,000 Tier-2 liquidity cap and will be clamped during planning.`,
        );
      }
    }
    return warnings;
  }, [customWeights, tierByMint, analyzedNavUsd]);

  const volDelta = stressTest
    ? stressTest.after.annualizedVolPct - stressTest.before.annualizedVolPct
    : null;
  const ddDelta = stressTest
    ? stressTest.after.maxDrawdownPct - stressTest.before.maxDrawdownPct
    : null;
  const crashDelta = stressTest
    ? stressTest.after.worst10SolCrashAvgPct - stressTest.before.worst10SolCrashAvgPct
    : null;
  const returnDelta = stressTest
    ? stressTest.after.totalReturnPct - stressTest.before.totalReturnPct
    : null;

  return (
    <section id="stage-stress" className="ledger-section" aria-labelledby="stage-2-heading">
      <div className="ledger-header">
        <div className="ledger-title-group">
          <h2 id="stage-2-heading" className="ledger-title">
            2. Target Allocation &amp; 365-Day Stress Test
          </h2>
          <p className="ledger-subtitle">
            Integer-bps target weights with Tier-2 $25k cap enforcement and historical drawdown replay
          </p>
        </div>

        <div className="ledger-actions">
          {allocationPresets.length > 0 ? (
            <div className="segmented" role="tablist" aria-label="Allocation presets">
              {allocationPresets.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  role="tab"
                  aria-selected={selectedPresetId === preset.id}
                  className="segmented-btn"
                  onClick={() => onSelectPreset(preset)}
                  disabled={loading}
                >
                  {preset.name}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </div>

      {error ? (
        <div className="callout callout-vermilion" role="alert">
          <span>Stress test failed: {error}</span>
          <button type="button" className="btn btn-sm" onClick={onRunStressTest}>
            Retry
          </button>
        </div>
      ) : null}

      {(stressTest?.clamped || liveTier2Warnings.length > 0) ? (
        <div className="callout callout-amber" role="status">
          <div>
            <strong>Tier-2 $25,000 liquidity cap active:</strong>{' '}
            {stressTest?.clampNotes && stressTest.clampNotes.length > 0
              ? stressTest.clampNotes.join(' ')
              : liveTier2Warnings.join(' ')}
          </div>
        </div>
      ) : null}

      <div className="ledger-split">
        <div className="ledger-pane">
          <h3 className="pane-heading">Target weights (integer bps, sum = 10,000)</h3>

          {customWeights.length === 0 ? (
            <div className="text-muted">Loading allocation presets...</div>
          ) : (
            <div>
              {customWeights.map((weight) => {
                const tier = tierByMint.get(weight.mint) ?? 'Tier-1 Core';
                const estUsd = (analyzedNavUsd * weight.weightBps) / 10_000;
                const exceedsCap = tier === 'Tier-2 Capped' && estUsd > TIER2_CAP_USD;
                const clampedEntry = stressTest?.targetAllocation.find(
                  (t) => t.mint === weight.mint,
                );
                const wasClamped =
                  clampedEntry && clampedEntry.clampedBps !== clampedEntry.requestedBps;

                return (
                  <div key={weight.mint} className="slider-row">
                    <div className="slider-row-top">
                      <span className="meta-pair">
                        <strong>{weight.symbol}</strong>
                        <span
                          className={
                            tier === 'Tier-1 Core'
                              ? 'text-emerald'
                              : tier === 'Tier-2 Capped'
                                ? 'text-amber'
                                : 'text-vermilion'
                          }
                        >
                          {tier}
                        </span>
                      </span>
                      <span className="tabular text-muted">
                        {(weight.weightBps / 100).toFixed(2)}% ({formatExactUsd(estUsd)})
                      </span>
                    </div>

                    <div className="slider-controls">
                      <input
                        type="range"
                        className="bps-range"
                        min={0}
                        max={10000}
                        step={50}
                        value={weight.weightBps}
                        aria-label={`${weight.symbol} target weight in basis points`}
                        onChange={(e) =>
                          onUpdateWeightBps(weight.mint, Number.parseInt(e.target.value, 10) || 0)
                        }
                      />
                      <input
                        type="number"
                        className="bps-input"
                        min={0}
                        max={10000}
                        step={50}
                        value={weight.weightBps}
                        aria-label={`${weight.symbol} bps numeric value`}
                        onChange={(e) => {
                          const parsed = Number.parseInt(e.target.value, 10);
                          const clamped = Number.isFinite(parsed)
                            ? Math.max(0, Math.min(10000, parsed))
                            : 0;
                          onUpdateWeightBps(weight.mint, clamped);
                        }}
                      />
                    </div>

                    {exceedsCap || wasClamped ? (
                      <div className="text-amber">
                        {wasClamped && clampedEntry
                          ? `Clamped by server from ${clampedEntry.requestedBps} bps to ${clampedEntry.clampedBps} bps (${formatExactUsd(clampedEntry.allocUsd)}).`
                          : `Exceeds Tier-2 $25,000 cap (${formatExactUsd(estUsd)}).`}
                      </div>
                    ) : null}
                  </div>
                );
              })}

              <div className="slider-summary">
                <span className={`tabular ${sumValid ? 'text-emerald' : 'text-vermilion'}`}>
                  Total: {totalBps.toLocaleString('en-US')} / 10,000 bps
                </span>
                <div className="ledger-actions">
                  {!sumValid ? (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={onNormalizeWeights}
                    >
                      Normalize to 10,000
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={!sumValid || loading}
                    onClick={onRunStressTest}
                  >
                    {loading ? 'Simulating...' : 'Run Stress Test'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="ledger-pane">
          <div className="slider-row-top" style={{ marginBottom: 10 }}>
            <h3 className="pane-heading" style={{ margin: 0 }}>
              365-Day Equity Curve (Indexed = 100)
            </h3>
            {stressTest ? (
              <span className="text-muted tabular">
                Aligned Window: {stressTest.dateRange.start} to {stressTest.dateRange.end} (
                {stressTest.alignedDays}d) | Coverage: {formatPct(stressTest.historicalCoveragePct, 1)}
              </span>
            ) : null}
          </div>

          {loading && !stressTest ? (
            <div className="empty-state">Running 365-day historical replay...</div>
          ) : (
            <EquityCurveChart points={stressTest?.equityCurve ?? []} />
          )}
        </div>
      </div>

      {stressTest ? (
        <>
          <div className="table-scroll">
            <table className="ledger-table">
              <thead>
                <tr>
                  <th>Risk / Performance Metric</th>
                  <th className="num-col">Current Portfolio (Before)</th>
                  <th className="num-col">Target RWA Portfolio (After)</th>
                  <th className="num-col">Change</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Annualized Volatility</td>
                  <td className="num-col">{formatPct(stressTest.before.annualizedVolPct)}</td>
                  <td className="num-col">{formatPct(stressTest.after.annualizedVolPct)}</td>
                  <td
                    className={`num-col ${
                      volDelta !== null && volDelta < 0 ? 'text-emerald' : 'text-vermilion'
                    }`}
                  >
                    {volDelta !== null ? formatSignedPct(volDelta) : 'n/a'}
                  </td>
                </tr>
                <tr>
                  <td>Max Drawdown</td>
                  <td className="num-col text-vermilion">
                    {formatSignedPct(-Math.abs(stressTest.before.maxDrawdownPct))}
                  </td>
                  <td className="num-col">
                    {formatSignedPct(-Math.abs(stressTest.after.maxDrawdownPct))}
                  </td>
                  <td
                    className={`num-col ${
                      ddDelta !== null && Math.abs(stressTest.after.maxDrawdownPct) < Math.abs(stressTest.before.maxDrawdownPct)
                        ? 'text-emerald'
                        : 'text-vermilion'
                    }`}
                  >
                    {ddDelta !== null
                      ? `${formatSignedPct(Math.abs(stressTest.before.maxDrawdownPct) - Math.abs(stressTest.after.maxDrawdownPct))} less drawdown`
                      : 'n/a'}
                  </td>
                </tr>
                <tr>
                  <td>Worst-10 SOL Crash Days Average</td>
                  <td className="num-col text-vermilion">
                    {formatSignedPct(stressTest.before.worst10SolCrashAvgPct)}
                  </td>
                  <td className="num-col">
                    {formatSignedPct(stressTest.after.worst10SolCrashAvgPct)}
                  </td>
                  <td
                    className={`num-col ${
                      crashDelta !== null && crashDelta > 0 ? 'text-emerald' : 'text-vermilion'
                    }`}
                  >
                    {crashDelta !== null ? `${formatSignedPct(crashDelta)} buffer` : 'n/a'}
                  </td>
                </tr>
                <tr>
                  <td>Aligned Window Total Return</td>
                  <td className="num-col">{formatSignedPct(stressTest.before.totalReturnPct)}</td>
                  <td className="num-col">{formatSignedPct(stressTest.after.totalReturnPct)}</td>
                  <td
                    className={`num-col ${
                      returnDelta !== null && returnDelta >= 0 ? 'text-emerald' : 'text-muted'
                    }`}
                  >
                    {returnDelta !== null ? formatSignedPct(returnDelta) : 'n/a'}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="subsection-bar">
            <h3 className="subsection-title">
              Worst-10 SOL Crash Days ({stressTest.worst10SolCrashDays.length} days)
            </h3>
            <button
              type="button"
              className="btn btn-sm"
              aria-expanded={showCrashDays}
              onClick={() => setShowCrashDays((prev) => !prev)}
            >
              {showCrashDays ? 'Hide Crash Days' : 'Expand Worst-10 Crash Days'}
            </button>
          </div>

          {showCrashDays ? (
            <div className="table-scroll">
              <table className="ledger-table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th className="num-col">SOL Return</th>
                    <th className="num-col">Current Portfolio</th>
                    <th className="num-col">Target RWA Portfolio</th>
                    <th className="num-col">Downside Protection</th>
                  </tr>
                </thead>
                <tbody>
                  {stressTest.worst10SolCrashDays.map((day) => {
                    const buffer = day.afterReturnPct - day.beforeReturnPct;
                    return (
                      <tr key={day.date}>
                        <td className="tabular">{day.date}</td>
                        <td className="num-col text-vermilion">
                          {formatSignedPct(day.solReturnPct)}
                        </td>
                        <td className="num-col text-vermilion">
                          {formatSignedPct(day.beforeReturnPct)}
                        </td>
                        <td className="num-col">{formatSignedPct(day.afterReturnPct)}</td>
                        <td
                          className={`num-col ${buffer >= 0 ? 'text-emerald' : 'text-vermilion'}`}
                        >
                          {formatSignedPct(buffer)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : null}
        </>
      ) : null}

      <div className="attribution-bar">
        <span>{stressTest?.attribution || COINGECKO_ATTRIBUTION}</span>
        <span>{stressTest?.disclaimer || TRUELIQ_DISCLAIMER}</span>
      </div>
    </section>
  );
}
