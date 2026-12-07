export const DEFAULT_WHALE_PRESET_ADDRESS =
  '86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY';

export const COINGECKO_ATTRIBUTION = 'Data by CoinGecko API';
export const TRUELIQ_DISCLAIMER =
  'Truth Tiers, Phantom Haircut, and Stress Metrics are TrueLiq-computed, not CoinGecko fields.';

export type CanonicalTruthTier =
  | 'Tier-1 Core'
  | 'Tier-2 Capped'
  | 'Cliff'
  | 'Unroutable';

export interface HealthResponse {
  ok: boolean;
  service: string;
  attribution: string;
}

export interface WhalePreset {
  id: string;
  label: string;
  address: string;
  solBalance: number;
  analyzedNavUsd: number;
  pricedNonStableCount: number;
}

export interface AllocationWeightInput {
  symbol: string;
  mint: string;
  weightBps: number;
}

export interface AllocationPreset {
  id: string;
  name: string;
  description: string;
  weights: AllocationWeightInput[];
}

export interface PresetsResponse {
  attribution: string;
  whalePresets: WhalePreset[];
  allocationPresets: AllocationPreset[];
}

export interface Token2022Extensions {
  transferFeeBps: number | null;
  permanentDelegate: string | boolean | null;
  pausable: boolean;
  paused: boolean;
  defaultAccountStateFrozen: boolean;
  scaledUiMultiplier: number | null;
  nonTransferable: boolean;
  transferHookProgramId: string | null;
}

export interface BuyLadderEntry {
  usd: number;
  status: string;
  effectiveImpactBps: number | null;
}

export interface ExitProbeResult {
  status: string;
  effectiveImpactBps: number | null;
}

export interface TruthRegistryMint {
  symbol: string;
  name: string;
  mint: string;
  issuer: string;
  computedTier: string;
  classificationReason: string;
  spotPriceUsd: number | null;
  commodityCapUsd: number | null;
  spoofRisk: boolean;
  tokenProgramLabel: string;
  decimals: number;
  extensions: Token2022Extensions;
  buyLadder: BuyLadderEntry[];
  exit25k: ExitProbeResult;
}

export interface TruthRegistryResponse {
  attribution: string;
  disclaimer: string;
  generatedAt: string;
  epoch: number;
  slot: number;
  stale: boolean;
  mints: TruthRegistryMint[];
}

export interface MintInspectResponse {
  attribution?: string;
  disclaimer?: string;
  mint: string;
  symbol?: string | null;
  name?: string | null;
  issuer?: string | null;
  computedTier?: string;
  classificationReason?: string;
  spotPriceUsd?: number | null;
  spoofRisk?: boolean;
  tokenProgramLabel?: string;
  decimals?: number | null;
  extensions?: Token2022Extensions;
  probe10k?: {
    usd?: number;
    status: string;
    effectiveImpactBps: number | null;
    priceImpactBps?: number | null;
    quoteSource?: string | null;
  };
  buyLadder?: BuyLadderEntry[];
  exit25k?: ExitProbeResult;
  checkedAt?: string;
}

export interface DiagnosedHolding {
  mint: string;
  symbol: string;
  name: string;
  logoUrl: string | null;
  decimals: number;
  balanceRaw: string;
  balanceUi: number;
  scaledUiMultiplier: number | null;
  spotPriceUsd: number | null;
  spotValueUsd: number;
  executableValueUsd: number | null;
  haircutUsd: number | null;
  haircutBps: number | null;
  priceImpactBps: number | null;
  bucket: string;
  statusTag: string;
  quoteSource: string;
  coinId: string | null;
  isSol: boolean;
  isStable: boolean;
}

export interface DiagnoseResponse {
  attribution: string;
  disclaimer: string;
  walletAddress: string;
  asOf: string;
  degradedQuotes: boolean;
  solBalance: number;
  solReserveRequired: number;
  hasSufficientSolReserve: boolean;
  spotNavUsd: number;
  analyzedNavUsd: number;
  executableNavUsd: number;
  phantomHaircutUsd: number;
  phantomHaircutBps: number;
  holdings: DiagnosedHolding[];
}

export interface TargetAllocationItem {
  symbol: string;
  mint: string;
  tier: string;
  requestedBps: number;
  clampedBps: number;
  allocUsd: number;
  allocCents: number;
}

export interface RiskSummaryMetrics {
  annualizedVolPct: number;
  maxDrawdownPct: number;
  worst10SolCrashAvgPct: number;
  totalReturnPct: number;
}

export interface WorstCrashDay {
  date: string;
  solReturnPct: number;
  beforeReturnPct: number;
  afterReturnPct: number;
}

export interface EquityCurvePoint {
  date: string;
  beforeIndex: number;
  afterIndex: number;
  solIndex: number;
}

export interface StressTestRequest {
  holdings: DiagnosedHolding[];
  analyzedNavUsd: number;
  presetId?: string;
  targetWeights?: AllocationWeightInput[];
}

export interface StressTestResponse {
  attribution: string;
  disclaimer: string;
  alignedDays: number;
  dateRange: { start: string; end: string };
  historicalCoveragePct: number;
  clamped: boolean;
  clampNotes: string[];
  targetAllocation: TargetAllocationItem[];
  before: RiskSummaryMetrics;
  after: RiskSummaryMetrics;
  worst10SolCrashDays: WorstCrashDay[];
  equityCurve: EquityCurvePoint[];
}

export type RebalancePhase =
  | 'Draft'
  | 'TruthChecked'
  | 'Simulated'
  | 'Executing'
  | 'Settled'
  | 'PartialSettled'
  | 'Aborted'
  | 'Expired';

export interface RebalanceMachineState {
  phase: RebalancePhase;
  targetWeightSumBps: number;
  totalLegs: number;
  worstTargetTier: string;
  maxLegImpactBps: number;
  maxTier2AllocCents: number;
  cliffAllocCents: number;
  planHash: number;
  simulatedPlanHash: number;
  quoteExpiresAt: number;
  inFlightLeg: number;
  completedLegs: number;
  clock: number;
}

export interface RebalancePlanLeg {
  legIndex: number;
  inputMint: string;
  inputSymbol: string;
  outputMint: string;
  outputSymbol: string;
  amountUsd?: number;
  inputAmountUsd?: number;
  inputAmountRaw?: string;
  inputAmountUi?: number;
  outputAmountUi?: number;
  effectiveImpactBps: number;
  priceImpactBps?: number;
  outputTier?: string;
  tier?: string;
  scaledUiMultiplier?: number | null;
  outputScaledUiMultiplier?: number | null;
  tokenProgramLabel?: string;
  outputTokenProgramLabel?: string;
  note?: string | null;
}

export interface ProjectedAllocationEntry {
  symbol: string;
  mint: string;
  targetBps: number;
  projectedBps: number;
  driftBps?: number;
  targetUsd?: number;
  projectedUsd?: number;
}

export interface RebalancePlanRequest {
  walletAddress: string;
  mode: 'watch' | 'connected';
  presetId?: string;
  targetWeights?: AllocationWeightInput[];
}

export interface RebalancePlanResponse {
  attribution: string;
  disclaimer?: string;
  sessionId: string;
  mode: 'watch' | 'connected';
  minLegUsd: number;
  solGasReserveSol: number;
  planHash: number | string;
  machineState: RebalanceMachineState;
  targetAllocation: TargetAllocationItem[];
  projectedPostPlanAllocation: ProjectedAllocationEntry[];
  legs: RebalancePlanLeg[];
  auditBundle: Record<string, unknown>;
}

export interface SimulatedLeg {
  legIndex: number;
  inputSymbol: string;
  outputSymbol: string;
  swapTransactionBase64: string;
  lastValidBlockHeight: number | null;
  destAta: string | null;
  destTokenProgram: string | null;
  err: unknown;
  unitsConsumed: number | null;
  postTokenBalancesReturned: boolean;
  destAtaDeltaRaw: string | null;
  logsPreview: string[];
}

export interface RebalanceSimulateResponse {
  attribution: string;
  sessionId: string;
  machineState: RebalanceMachineState;
  simulationPassed: boolean;
  quoteExpiresAt: string | number;
  simulatedAt: string;
  legs: SimulatedLeg[];
  auditBundle: Record<string, unknown>;
}

export type RebalanceSessionEventPayload =
  | { type: 'beginLeg'; legIndex: number }
  | { type: 'confirmLeg'; signature: string }
  | { type: 'failOrCancelLeg'; reason?: string }
  | { type: 'expireQuote' };

export interface VerifiedSignatureEntry {
  legIndex?: number;
  signature: string;
  confirmedAt?: string;
  slot?: number;
}

export interface RebalanceEventResponse {
  attribution: string;
  sessionId: string;
  machineState: RebalanceMachineState;
  receipt?: Record<string, unknown>;
  verifiedSignatures: Array<string | VerifiedSignatureEntry>;
  auditBundle: Record<string, unknown>;
}
