import type {
  CanonicalTruthTier,
  DiagnoseResponse,
  HealthResponse,
  MintInspectResponse,
  PresetsResponse,
  RebalanceEventResponse,
  RebalancePlanRequest,
  RebalancePlanResponse,
  RebalanceSessionEventPayload,
  RebalanceSimulateResponse,
  StressTestRequest,
  StressTestResponse,
  TruthRegistryResponse,
} from './types';

const DEFAULT_API_URL = 'http://localhost:8787';

export function getApiBaseUrl(): string {
  const configured = process.env.NEXT_PUBLIC_API_URL?.trim();
  const base = configured && configured.length > 0 ? configured : DEFAULT_API_URL;
  return base.replace(/\/+$/, '');
}

/**
 * Security helper (W011): strictly allows https: URLs only.
 * Rejects javascript:, data:, http:, protocol-relative, and malformed URLs.
 */
export function safeHttpsUrl(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed.startsWith('https://')) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export class ApiRequestError extends Error {
  readonly status: number;
  readonly detail: string;

  constructor(status: number, detail: string) {
    super(detail);
    this.name = 'ApiRequestError';
    this.status = status;
    this.detail = detail;
  }
}

async function requestJson<T>(
  path: string,
  init?: RequestInit & { signal?: AbortSignal },
): Promise<T> {
  const url = `${getApiBaseUrl()}${path}`;
  const response = await fetch(url, {
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });

  if (!response.ok) {
    let detail = `Request failed with HTTP ${response.status}`;
    try {
      const payload = (await response.json()) as {
        message?: unknown;
        error?: unknown;
        detail?: unknown;
        reasons?: unknown;
      };
      if (Array.isArray(payload.reasons) && payload.reasons.length > 0) {
        detail = payload.reasons.map(String).join('; ');
      } else if (typeof payload.message === 'string' && payload.message.trim().length > 0) {
        detail = payload.message;
      } else if (typeof payload.detail === 'string' && payload.detail.trim().length > 0) {
        detail = payload.detail;
      } else if (typeof payload.error === 'string' && payload.error.trim().length > 0) {
        detail = payload.error;
      }
    } catch {
      try {
        const text = await response.text();
        if (text.trim().length > 0) {
          detail = text.trim().slice(0, 240);
        }
      } catch {
        // Keep HTTP status fallback.
      }
    }
    throw new ApiRequestError(response.status, detail);
  }

  return (await response.json()) as T;
}

export function fetchHealth(signal?: AbortSignal): Promise<HealthResponse> {
  return requestJson<HealthResponse>('/health', { method: 'GET', signal });
}

export function fetchPresets(signal?: AbortSignal): Promise<PresetsResponse> {
  return requestJson<PresetsResponse>('/v1/presets', { method: 'GET', signal });
}

export function fetchTruthRegistry(signal?: AbortSignal): Promise<TruthRegistryResponse> {
  return requestJson<TruthRegistryResponse>('/v1/truth-registry', { method: 'GET', signal });
}

export function inspectTruthMint(
  mint: string,
  signal?: AbortSignal,
): Promise<MintInspectResponse> {
  return requestJson<MintInspectResponse>(
    `/v1/truth-registry/inspect/${encodeURIComponent(mint.trim())}`,
    { method: 'GET', signal },
  );
}

export function postDiagnose(
  walletAddress: string,
  signal?: AbortSignal,
): Promise<DiagnoseResponse> {
  return requestJson<DiagnoseResponse>('/v1/diagnose', {
    method: 'POST',
    body: JSON.stringify({ walletAddress }),
    signal,
  });
}

export function postStressTest(
  payload: StressTestRequest,
  signal?: AbortSignal,
): Promise<StressTestResponse> {
  return requestJson<StressTestResponse>('/v1/stress-test', {
    method: 'POST',
    body: JSON.stringify(payload),
    signal,
  });
}

export function postRebalancePlan(
  payload: RebalancePlanRequest,
  signal?: AbortSignal,
): Promise<RebalancePlanResponse> {
  return requestJson<RebalancePlanResponse>('/v1/rebalance/plan', {
    method: 'POST',
    body: JSON.stringify(payload),
    signal,
  });
}

export function postRebalanceSimulate(
  sessionId: string,
  refreshQuotes?: boolean,
  signal?: AbortSignal,
): Promise<RebalanceSimulateResponse> {
  return requestJson<RebalanceSimulateResponse>('/v1/rebalance/simulate', {
    method: 'POST',
    body: JSON.stringify(
      refreshQuotes === undefined ? { sessionId } : { sessionId, refreshQuotes },
    ),
    signal,
  });
}

export function postRebalanceSessionEvent(
  sessionId: string,
  event: RebalanceSessionEventPayload,
  signal?: AbortSignal,
): Promise<RebalanceEventResponse> {
  return requestJson<RebalanceEventResponse>(
    `/v1/rebalance/session/${encodeURIComponent(sessionId)}/event`,
    {
      method: 'POST',
      body: JSON.stringify(event),
      signal,
    },
  );
}

export function normalizeTruthTier(raw: string | undefined | null): CanonicalTruthTier {
  const normalized = (raw ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (normalized === 'tier1core' || normalized === 'tier1') {
    return 'Tier-1 Core';
  }
  if (normalized === 'tier2capped' || normalized === 'tier2') {
    return 'Tier-2 Capped';
  }
  if (normalized === 'cliff') {
    return 'Cliff';
  }
  return 'Unroutable';
}

export function formatUsd(value: number | null | undefined, compact = false): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return 'n/a';
  }
  const abs = Math.abs(value);
  if (compact && abs >= 1_000_000) {
    return `${value < 0 ? '-' : ''}$${(abs / 1_000_000).toFixed(2)}M`;
  }
  if (compact && abs >= 100_000) {
    return `${value < 0 ? '-' : ''}$${(abs / 1_000).toFixed(1)}k`;
  }
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: abs >= 100 ? 0 : 2,
    maximumFractionDigits: abs >= 100 ? 2 : 4,
  }).format(value);
}

export function formatExactUsd(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return 'n/a';
  }
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

export function formatBps(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return 'n/a';
  }
  return `${Math.round(value).toLocaleString('en-US')} bps`;
}

export function formatPct(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return 'n/a';
  }
  return `${value.toFixed(digits)}%`;
}

export function formatSignedPct(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return 'n/a';
  }
  const prefix = value > 0 ? '+' : '';
  return `${prefix}${value.toFixed(digits)}%`;
}

export function formatTokenAmount(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return 'n/a';
  }
  const abs = Math.abs(value);
  const maxFrac = abs >= 1000 ? 2 : abs >= 1 ? 4 : 6;
  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: maxFrac,
  }).format(value);
}

export function truncateAddress(addr: string | null | undefined, head = 5, tail = 4): string {
  if (!addr) {
    return 'n/a';
  }
  if (addr.length <= head + tail + 3) {
    return addr;
  }
  return `${addr.slice(0, head)}...${addr.slice(-tail)}`;
}

export function toEpochMs(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) {
      return null;
    }
    return value < 1_000_000_000_000 ? value * 1000 : value;
  }
  const numeric = Number(value);
  if (Number.isFinite(numeric) && numeric > 0) {
    return numeric < 1_000_000_000_000 ? numeric * 1000 : numeric;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function formatTimestamp(value: string | number | null | undefined): string {
  const ms = toEpochMs(value);
  if (ms === null) {
    return 'n/a';
  }
  return new Date(ms).toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}
