import { ConfigProvider, Effect, Layer } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { afterEach, describe, expect, it } from "vitest";
import { AppConfig } from "../src/config.ts";
import {
  BASE_ASSETS,
  CURATED_BY_SYMBOL,
  SPL_TOKEN_PROGRAM_ADDRESS,
  TOKEN_2022_PROGRAM_ADDRESS,
} from "../src/domain/index.ts";
import { RateLimiter } from "../src/rate-limit.ts";
import { makeAppLayer, type AppLayerOverrides } from "../src/server.ts";
import {
  CoinGeckoClient,
  SOL_NATIVE_MINT,
  type CoinGeckoClientShape,
} from "../src/services/coingecko.ts";
import {
  JupiterClient,
  JupiterRateLimitError,
  type JupiterClientShape,
  type JupiterQuoteParams,
  type JupiterQuoteResponse,
} from "../src/services/jupiter.ts";
import {
  sanitizeRpcJsonValue,
  SolanaRpcClient,
  SolanaSignatureVerificationError,
  type MintAudit,
  type SolanaRpcClientShape,
} from "../src/services/solana-rpc.ts";

const TEST_ORIGIN = "http://localhost:3000";
const TEST_WALLET = "86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY";
const SYRUP_USDC_MINT = CURATED_BY_SYMBOL.get("syrupUSDC")!.mint;
const USDY_MINT = CURATED_BY_SYMBOL.get("USDY")!.mint;
const SPYX_MINT = CURATED_BY_SYMBOL.get("SPYx")!.mint;
const GLDX_MINT = CURATED_BY_SYMBOL.get("GLDx")!.mint;
const USDC_MINT = BASE_ASSETS.USDC.mint;

// Valid 88-char Base58 Solana transaction signatures for testing
const VALID_CONFIRMED_SIG_1 =
  "5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW";
const VALID_CONFIRMED_SIG_2 =
  "4sGjMW1sUnHzSxGspuhpqLDx6wiyjNtZAMdL4VZHirAnRqrDCnF28wN3J6g6uM4gX4N5X9G4R4s5t6u7v8w9x1y2";
const VALID_UNCONFIRMED_SIG =
  "3Bxs4h24hBtQy9rw15u96p325V6x8t1r4G7k2m5n8p1q4r7s2t5u8v1w4x7y2z5a8b1c4d7e2f5g8h1j4k7m2n5p";

const SAMPLE_SWAP_TX_B64 = Buffer.from("trueliq-mock-swap-tx").toString("base64");

function makeDefaultMintAudit(mint: string): MintAudit {
  const isT22 = mint === SPYX_MINT || mint === GLDX_MINT;
  return {
    mint,
    tokenProgram: isT22 ? TOKEN_2022_PROGRAM_ADDRESS : SPL_TOKEN_PROGRAM_ADDRESS,
    tokenProgramLabel: isT22 ? "Token-2022" : "SPL",
    decimals: mint === SOL_NATIVE_MINT ? 9 : isT22 ? 8 : 6,
    supplyRaw: "1000000000000",
    isInitialized: true,
    mintAuthority: null,
    freezeAuthority: null,
    extensionKinds: isT22 ? ["ScaledUiAmountConfig"] : [],
    transferFeeBps: 0,
    permanentDelegate: null,
    pausable: false,
    paused: false,
    defaultAccountStateFrozen: false,
    scaledUiMultiplier: isT22 ? 1 : null,
    nonTransferable: false,
    transferHookProgramId: null,
  };
}

interface MockHarnessOptions {
  readonly jupiterQuoteMode?: "ok" | "rate_limit_429" | "high_impact";
  readonly rateLimit?: {
    readonly generalMax?: number;
    readonly expensiveMax?: number;
    readonly windowMs?: number;
  };
  readonly simFailLegIndex?: number;
  readonly simFailErr?: unknown;
}

function createTestHarness(options?: MockHarnessOptions) {
  let jupiterQuoteCalls = 0;
  let jupiterBuildSwapCalls = 0;
  const quotedPairs: Array<{ inputMint: string; outputMint: string; amountRaw: string }> = [];

  const mockCoinGecko: CoinGeckoClientShape = {
    getWalletBalances: (walletAddress) =>
      Effect.succeed({
        walletAddress,
        balances: [
          {
            mint: SOL_NATIVE_MINT,
            symbol: "SOL",
            name: "Solana",
            decimals: 9,
            balanceUi: 200, // 200 SOL @ $100 = $20,000
            priceUsd: 100,
            valueUsd: 20_000,
            isNative: true,
          },
          {
            mint: USDC_MINT,
            symbol: "USDC",
            name: "USD Coin",
            decimals: 6,
            balanceUi: 5_000,
            priceUsd: 1,
            valueUsd: 5_000,
            isNative: false,
          },
          {
            // Dust holding < $10
            mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
            symbol: "BONK",
            name: "Bonk",
            decimals: 5,
            balanceUi: 100_000,
            priceUsd: 0.00002,
            valueUsd: 2,
            isNative: false,
          },
        ],
      }),
    getRwaMarkets: () => Effect.succeed([]),
    getCoinsMarkets: () =>
      Effect.succeed([{ id: "solana", symbol: "sol", name: "Solana", current_price: 100 }]),
    getTokensMulti: (mints) =>
      Effect.succeed({
        data: mints.map((mint) => ({
          id: `solana_${mint}`,
          type: "token",
          attributes: {
            address: mint,
            price_usd: "100",
            total_reserve_in_usd: "500000",
          },
        })),
        included: [],
      }),
    getTokenInfo: (mint) =>
      Effect.succeed({
        mint,
        name: "Mock Token",
        symbol: "MOCK",
        decimals: 6,
        coingeckoCoinId: null,
        imageUrl: null,
        websites: [],
        gtScore: 90,
        raw: {},
      }),
    getCoinChart365d: (coinId) =>
      Effect.succeed({
        id: coinId,
        prices: [],
        dailySeries: [],
      }),
    getRwaChart365d: (rwaId) =>
      Effect.succeed({
        id: rwaId,
        prices: [],
        dailySeries: [],
      }),
  };

  const mockJupiter: JupiterClientShape = {
    quote: (params: JupiterQuoteParams) => {
      jupiterQuoteCalls += 1;
      const amountStr =
        typeof params.amountRaw === "bigint" ? params.amountRaw.toString() : params.amountRaw;
      quotedPairs.push({
        inputMint: params.inputMint,
        outputMint: params.outputMint,
        amountRaw: amountStr,
      });

      if (options?.jupiterQuoteMode === "rate_limit_429") {
        return Effect.fail(
          new JupiterRateLimitError({
            endpoint: "/swap/v1/quote",
            status: 429,
            attempts: 4,
            message: "Jupiter rate-limited (HTTP 429)",
          }),
        );
      }

      const inAmountBig = BigInt(amountStr);
      // SOL (9 dec, $100) -> USDC (6 dec, $1): 200 SOL ($20,000) -> $19,600 USDC (2% haircut = 200 bps)
      if (params.inputMint === SOL_NATIVE_MINT && params.outputMint === USDC_MINT) {
        const solUi = Number(inAmountBig) / 1e9;
        const spotUsd = solUi * 100;
        const outUsd = spotUsd * 0.98;
        const outRaw = Math.round(outUsd * 1e6).toString();
        const res: JupiterQuoteResponse = {
          inputMint: params.inputMint,
          inAmount: amountStr,
          outputMint: params.outputMint,
          outAmount: outRaw,
          priceImpactPct: "0.02",
          routePlan: [{ swapInfo: { label: "Whirlpool" }, percent: 100 }],
        };
        return Effect.succeed(res);
      }

      // Rebalance leg or inspect probe quote
      const highImpact = options?.jupiterQuoteMode === "high_impact";
      const impactPct = highImpact ? "0.05" : "0.004"; // 500 bps vs 40 bps
      const solUi =
        params.inputMint === SOL_NATIVE_MINT ? Number(inAmountBig) / 1e9 : Number(inAmountBig) / 1e6;
      const inUsd = params.inputMint === SOL_NATIVE_MINT ? solUi * 100 : solUi;
      const outPriceUsd =
        params.outputMint === SYRUP_USDC_MINT
          ? 1.15
          : params.outputMint === USDY_MINT
            ? 1.12
            : params.outputMint === SPYX_MINT
              ? 600
              : params.outputMint === GLDX_MINT
                ? 300
                : 1;
      const outDecimals =
        params.outputMint === SPYX_MINT || params.outputMint === GLDX_MINT ? 8 : 6;
      const netUsd = inUsd * (highImpact ? 0.95 : 0.996);
      const outRaw = Math.max(1, Math.round((netUsd / outPriceUsd) * 10 ** outDecimals)).toString();

      return Effect.succeed({
        inputMint: params.inputMint,
        inAmount: amountStr,
        outputMint: params.outputMint,
        outAmount: outRaw,
        priceImpactPct: impactPct,
        routePlan: [{ swapInfo: { label: "Meteora DLMM" }, percent: 100 }],
      });
    },
    buildSwap: () => {
      jupiterBuildSwapCalls += 1;
      return Effect.succeed({
        swapTransaction: SAMPLE_SWAP_TX_B64,
        lastValidBlockHeight: 478_500_000,
      });
    },
  };

  let simCallCount = 0;
  const mockSolanaRpc: SolanaRpcClientShape = {
    auditMints: (mints) =>
      Effect.succeed(new Map(mints.map((mint) => [mint, makeDefaultMintAudit(mint)] as const))),
    getSolBalance: () =>
      Effect.succeed({
        lamports: 200_000_000_000n, // 200 SOL
        sol: 200,
      }),
    getEpochAndSlot: () =>
      Effect.succeed({
        epoch: "1107",
        slot: "478491820",
      }),
    simulateSwapTransaction: (params) => {
      simCallCount += 1;
      const shouldFail =
        options?.simFailLegIndex !== undefined && simCallCount === options.simFailLegIndex;
      return Effect.succeed({
        destAta: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin",
        destTokenProgram: params.outputTokenProgram,
        err: shouldFail
          ? (options?.simFailErr ?? { InstructionError: [0, { Custom: 6001 }] })
          : null,
        unitsConsumed: 142_500,
        postTokenBalancesReturned: true,
        destAtaDeltaRaw: shouldFail ? 0n : 5_000_000_000n,
        logsPreview: ["Program JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 success"],
      });
    },
    verifyConfirmedSignature: (txSignature) => {
      if (txSignature === VALID_CONFIRMED_SIG_1 || txSignature === VALID_CONFIRMED_SIG_2) {
        return Effect.succeed({
          confirmed: true,
          slot: 478_492_010,
          err: null,
        });
      }
      return Effect.fail(
        new SolanaSignatureVerificationError({
          signature: txSignature,
          reason: "not_confirmed",
          message: `Transaction not yet confirmed: ${txSignature}`,
        }),
      );
    },
  };

  const overrides: AppLayerOverrides = {
    coingecko: Layer.succeed(CoinGeckoClient, mockCoinGecko),
    jupiter: Layer.succeed(JupiterClient, mockJupiter),
    solanaRpc: Layer.succeed(SolanaRpcClient, mockSolanaRpc),
    rateLimiter: RateLimiter.makeLayer(options?.rateLimit),
  };

  const webApp = HttpRouter.toWebHandler(
    makeAppLayer(TEST_ORIGIN, overrides).pipe(Layer.provide(HttpServer.layerServices)),
  );

  return {
    handler: webApp.handler,
    dispose: webApp.dispose,
    getStats: () => ({
      jupiterQuoteCalls,
      jupiterBuildSwapCalls,
      quotedPairs: [...quotedPairs],
    }),
  };
}

const disposers: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (disposers.length > 0) {
    const fn = disposers.pop();
    if (fn) {
      await fn();
    }
  }
});

function createManagedHarness(options?: MockHarnessOptions) {
  const h = createTestHarness(options);
  disposers.push(h.dispose);
  return h;
}

describe("TrueLiq API integration suite", () => {
  it("GET /health returns 200 with security headers, CORS, and seed metadata", async () => {
    const { handler } = createManagedHarness();
    const res = await handler(
      new Request("http://localhost/health", {
        method: "GET",
        headers: { Origin: TEST_ORIGIN },
      }),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("access-control-allow-origin")).toBe(TEST_ORIGIN);

    const body = (await res.json()) as {
      ok: boolean;
      service: string;
      attribution: string;
      seedGeneratedAt: string;
      epoch: number;
      slot: number;
    };
    expect(body.ok).toBe(true);
    expect(body.service).toBe("trueliq-api");
    expect(body.attribution).toBe("Data by CoinGecko API");
    expect(typeof body.seedGeneratedAt).toBe("string");
    expect(body.epoch).toBeGreaterThan(0);
    expect(body.slot).toBeGreaterThan(0);
  });

  it("GET /v1/presets returns 3 whale presets and 3 allocation presets summing to 10000 bps", async () => {
    const { handler } = createManagedHarness();
    const res = await handler(new Request("http://localhost/v1/presets"));
    expect(res.status).toBe(200);

    const body = (await res.json()) as {
      attribution: string;
      whalePresets: Array<{ id: string; address: string }>;
      allocationPresets: Array<{
        id: string;
        weights: Array<{ symbol: string; mint: string; weightBps: number }>;
      }>;
    };

    expect(body.attribution).toBe("Data by CoinGecko API");
    expect(body.whalePresets).toHaveLength(3);
    expect(body.allocationPresets).toHaveLength(3);
    for (const preset of body.allocationPresets) {
      const sum = preset.weights.reduce((acc, w) => acc + w.weightBps, 0);
      expect(sum).toBe(10_000);
    }
  });

  it("GET /v1/truth-registry returns 15 mints matching web wire contract", async () => {
    const { handler } = createManagedHarness();
    const res = await handler(new Request("http://localhost/v1/truth-registry"));
    expect(res.status).toBe(200);

    const body = (await res.json()) as {
      attribution: string;
      disclaimer: string;
      epoch: number;
      slot: number;
      mints: Array<{
        symbol: string;
        mint: string;
        computedTier: string;
        spotPriceUsd: number | null;
        tokenProgramLabel: string;
        extensions: { defaultAccountStateFrozen: boolean };
        buyLadder: Array<{ usd: number; status: string; effectiveImpactBps: number | null }>;
        exit25k: { status: string; effectiveImpactBps: number | null };
      }>;
    };

    expect(body.attribution).toBe("Data by CoinGecko API");
    expect(body.disclaimer.length).toBeGreaterThan(10);
    expect(typeof body.epoch).toBe("number");
    expect(typeof body.slot).toBe("number");
    expect(body.mints).toHaveLength(15);
    expect(body.mints[0]!.buyLadder.length).toBe(4);
    expect(typeof body.mints[0]!.buyLadder[0]!.usd).toBe("number");
    expect(typeof body.mints[0]!.extensions.defaultAccountStateFrozen).toBe("boolean");
  });

  it("GET /v1/truth-registry/inspect/:mint rejects invalid mint (400) and inspects valid mint (200)", async () => {
    const { handler } = createManagedHarness();

    const badRes = await handler(
      new Request("http://localhost/v1/truth-registry/inspect/not-a-mint"),
    );
    expect(badRes.status).toBe(400);

    const goodRes = await handler(
      new Request(`http://localhost/v1/truth-registry/inspect/${SYRUP_USDC_MINT}`),
    );
    expect(goodRes.status).toBe(200);

    const body = (await goodRes.json()) as {
      mint: string;
      symbol: string;
      computedTier: string;
      probe10k: { usd: number; status: string; effectiveImpactBps: number | null };
    };
    expect(body.mint).toBe(SYRUP_USDC_MINT);
    expect(body.symbol).toBe("syrupUSDC");
    expect(body.probe10k.usd).toBe(10_000);
    expect(body.probe10k.status).toBe("OK");
  });

  it("POST /v1/diagnose rejects invalid wallet (400) and computes accurate Phantom Haircut", async () => {
    const { handler } = createManagedHarness();

    const badRes = await handler(
      new Request("http://localhost/v1/diagnose", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ walletAddress: "not-a-wallet" }),
      }),
    );
    expect(badRes.status).toBe(400);

    const res = await handler(
      new Request("http://localhost/v1/diagnose", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ walletAddress: TEST_WALLET }),
      }),
    );
    expect(res.status).toBe(200);

    const body = (await res.json()) as {
      degradedQuotes: boolean;
      solBalance: number;
      hasSufficientSolReserve: boolean;
      spotNavUsd: number;
      analyzedNavUsd: number;
      executableNavUsd: number;
      phantomHaircutUsd: number;
      phantomHaircutBps: number;
      holdings: Array<{ symbol: string; bucket: string; statusTag: string }>;
    };

    expect(body.degradedQuotes).toBe(false);
    expect(body.solBalance).toBe(200);
    expect(body.hasSufficientSolReserve).toBe(true);
    // 200 SOL ($20,000) + $5,000 USDC = $25,000 analyzed; $2 BONK is Dust
    expect(body.analyzedNavUsd).toBe(25_000);
    // SOL quoted at 2% haircut ($19,600) + $5,000 USDC = $24,600 executable => $400 haircut (160 bps)
    expect(body.executableNavUsd).toBe(24_600);
    expect(body.phantomHaircutUsd).toBe(400);
    expect(body.phantomHaircutBps).toBe(160);
    expect(body.holdings.some((h) => h.symbol === "BONK" && h.bucket === "Dust")).toBe(true);
  });

  it("POST /v1/diagnose degrades gracefully (HTTP 200, degradedQuotes: true) on Jupiter 429", async () => {
    const { handler } = createManagedHarness({ jupiterQuoteMode: "rate_limit_429" });
    const res = await handler(
      new Request("http://localhost/v1/diagnose", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ walletAddress: TEST_WALLET }),
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      degradedQuotes: boolean;
      holdings: Array<{ symbol: string; statusTag: string; quoteSource: string }>;
    };
    expect(body.degradedQuotes).toBe(true);
    const sol = body.holdings.find((h) => h.symbol === "SOL");
    expect(sol?.statusTag).toBe("EstimatedFallback");
    expect(sol?.quoteSource).toBe("pool_fallback");
  });

  it("POST /v1/stress-test clamps Tier-2 GLDx <= $25k and returns 365d aligned metrics + Worst-10 SOL crash days", async () => {
    const { handler } = createManagedHarness();
    const res = await handler(
      new Request("http://localhost/v1/stress-test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          analyzedNavUsd: 500_000,
          presetId: "decorrelated-core", // requests 15% GLDx = $75k -> must clamp to <= $25k (500 bps)
          holdings: [
            {
              mint: SOL_NATIVE_MINT,
              symbol: "SOL",
              spotValueUsd: 400_000,
              bucket: "Analyzed",
              isSol: true,
              isStable: false,
            },
            {
              mint: USDC_MINT,
              symbol: "USDC",
              spotValueUsd: 100_000,
              bucket: "Analyzed",
              isSol: false,
              isStable: true,
            },
          ],
        }),
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      alignedDays: number;
      dateRange: { start: string; end: string };
      clamped: boolean;
      clampNotes: string[];
      targetAllocation: Array<{
        symbol: string;
        tier: string;
        clampedBps: number;
        allocUsd: number;
        allocCents: number;
      }>;
      before: { annualizedVolPct: number; maxDrawdownPct: number; worst10SolCrashAvgPct: number };
      after: { annualizedVolPct: number; maxDrawdownPct: number; worst10SolCrashAvgPct: number };
      worst10SolCrashDays: Array<{ date: string; solReturnPct: number }>;
      equityCurve: Array<{ date: string; beforeIndex: number; afterIndex: number; solIndex: number }>;
    };

    expect(body.clamped).toBe(true);
    expect(body.clampNotes.length).toBeGreaterThan(0);

    const gldx = body.targetAllocation.find((t) => t.symbol === "GLDx");
    expect(gldx).toBeDefined();
    expect(gldx!.allocCents).toBeLessThanOrEqual(2_500_000);
    expect(gldx!.allocUsd).toBeLessThanOrEqual(25_000);

    const weightSum = body.targetAllocation.reduce((acc, t) => acc + t.clampedBps, 0);
    expect(weightSum).toBe(10_000);

    expect(body.alignedDays).toBeGreaterThanOrEqual(300);
    expect(body.dateRange.start.length).toBe(10);
    expect(body.dateRange.end.length).toBe(10);
    expect(body.worst10SolCrashDays).toHaveLength(10);
    expect(body.equityCurve.length).toBe(body.alignedDays);
    expect(body.after.annualizedVolPct).toBeLessThan(body.before.annualizedVolPct);
  });

  it("Full rebalance lifecycle: plan -> simulate (cached quote) -> beginLeg -> reject unconfirmed sig -> confirmLeg -> Settled", async () => {
    const { handler, getStats } = createManagedHarness();

    // 1. Build Plan (2-leg Treasury Shield on 200 SOL + $5k USDC -> SOL 25% / syrupUSDC 40% / USDY 35%)
    const planRes = await handler(
      new Request("http://localhost/v1/rebalance/plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          walletAddress: TEST_WALLET,
          mode: "connected",
          presetId: "treasury-shield",
        }),
      }),
    );
    expect(planRes.status).toBe(200);
    const plan = (await planRes.json()) as {
      sessionId: string;
      planHash: number;
      machineState: { phase: string; totalLegs: number; completedLegs: number };
      legs: Array<{ legIndex: number; effectiveImpactBps: number }>;
      auditBundle: Record<string, unknown>;
    };

    expect(plan.sessionId.length).toBeGreaterThan(10);
    expect(plan.machineState.phase).toBe("TruthChecked");
    expect(plan.legs.length).toBeGreaterThanOrEqual(1);
    expect(plan.legs.length).toBeLessThanOrEqual(4);
    expect(plan.legs[0]!.legIndex).toBe(1);
    expect(plan.auditBundle).toBeDefined();

    const quoteCallsAfterPlan = getStats().jupiterQuoteCalls;

    // 2. Simulate using cached quoteResponse (MUST NOT re-quote Jupiter)
    const simRes = await handler(
      new Request("http://localhost/v1/rebalance/simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: plan.sessionId }),
      }),
    );
    expect(simRes.status).toBe(200);
    const sim = (await simRes.json()) as {
      simulationPassed: boolean;
      machineState: { phase: string; simulatedPlanHash: number; quoteExpiresAt: number };
      legs: Array<{ legIndex: number; swapTransactionBase64: string; err: unknown }>;
    };

    expect(getStats().jupiterQuoteCalls).toBe(quoteCallsAfterPlan); // zero double-quoting!
    expect(sim.simulationPassed).toBe(true);
    expect(sim.machineState.phase).toBe("Simulated");
    expect(sim.machineState.simulatedPlanHash).toBe(plan.planHash);
    expect(sim.legs).toHaveLength(plan.legs.length);
    expect(sim.legs[0]!.swapTransactionBase64).toBe(SAMPLE_SWAP_TX_B64);

    // 3. Execute all legs sequentially, verifying unconfirmed/invalid sig rejection on leg 1
    const confirmedSigs = [VALID_CONFIRMED_SIG_1, VALID_CONFIRMED_SIG_2];
    let lastPhase = sim.machineState.phase;
    let verifiedCount = 0;

    for (let i = 0; i < plan.legs.length; i++) {
      const legNum = i + 1;

      const beginRes = await handler(
        new Request(`http://localhost/v1/rebalance/session/${plan.sessionId}/event`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ type: "beginLeg", legIndex: legNum }),
        }),
      );
      expect(beginRes.status).toBe(200);
      const beginBody = (await beginRes.json()) as {
        machineState: { phase: string; inFlightLeg: number };
        receipt?: Record<string, unknown>;
      };
      expect(beginBody.machineState.phase).toBe("Executing");
      expect(beginBody.machineState.inFlightLeg).toBe(legNum);
      expect(beginBody.receipt).toBeDefined();

      if (legNum === 1) {
        // Invalid Base58 signature -> 400 without advancing state
        const invalidSigRes = await handler(
          new Request(`http://localhost/v1/rebalance/session/${plan.sessionId}/event`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ type: "confirmLeg", signature: "not-a-valid-sig" }),
          }),
        );
        expect(invalidSigRes.status).toBe(400);

        // Unconfirmed valid-format signature -> 400 without advancing state
        const unconfirmedRes = await handler(
          new Request(`http://localhost/v1/rebalance/session/${plan.sessionId}/event`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ type: "confirmLeg", signature: VALID_UNCONFIRMED_SIG }),
          }),
        );
        expect(unconfirmedRes.status).toBe(400);
      }

      // Confirmed signature -> advances state
      const sig = confirmedSigs[i % confirmedSigs.length]!;
      const confirmRes = await handler(
        new Request(`http://localhost/v1/rebalance/session/${plan.sessionId}/event`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ type: "confirmLeg", signature: sig }),
        }),
      );
      expect(confirmRes.status).toBe(200);
      const confirmBody = (await confirmRes.json()) as {
        machineState: { phase: string; completedLegs: number };
        verifiedSignatures: Array<{ legIndex: number; signature: string; slot?: number }>;
      };
      expect(confirmBody.machineState.completedLegs).toBe(legNum);
      lastPhase = confirmBody.machineState.phase;
      verifiedCount = confirmBody.verifiedSignatures.length;
    }

    expect(lastPhase).toBe("Settled");
    expect(verifiedCount).toBe(plan.legs.length);
  });

  it("POST /v1/rebalance/plan rejects plan when Truth Gate impact ceiling (>250 bps) is breached (400)", async () => {
    const { handler } = createManagedHarness({ jupiterQuoteMode: "high_impact" });
    const res = await handler(
      new Request("http://localhost/v1/rebalance/plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          walletAddress: TEST_WALLET,
          mode: "watch",
          presetId: "treasury-shield",
        }),
      }),
    );

    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; reasons?: string[] };
    expect(body.error).toBe("truth_gate_rejected");
    expect(body.reasons?.some((r) => r.includes("exceeds cap 250 bps"))).toBe(true);
  });

  it("POST /v1/rebalance/simulate and /event return 404 on unknown sessionId (no blank Draft auto-creation)", async () => {
    const { handler } = createManagedHarness();
    const unknownId = "00000000-0000-4000-8000-000000000000";

    const simRes = await handler(
      new Request("http://localhost/v1/rebalance/simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: unknownId }),
      }),
    );
    expect(simRes.status).toBe(404);

    const eventRes = await handler(
      new Request(`http://localhost/v1/rebalance/session/${unknownId}/event`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "beginLeg", legIndex: 1 }),
      }),
    );
    expect(eventRes.status).toBe(404);
  });

  it("POST /v1/rpc-relay does not exist and returns 404", async () => {
    const { handler } = createManagedHarness();
    const res = await handler(
      new Request("http://localhost/v1/rpc-relay", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getSlot" }),
      }),
    );
    expect(res.status).toBe(404);
  });

  it("RateLimiter enforces per-IP limits and returns HTTP 429 with retryAfterSeconds", async () => {
    const { handler } = createManagedHarness({
      rateLimit: { generalMax: 2, expensiveMax: 1, windowMs: 60_000 },
    });

    const ipHeaders = { "x-forwarded-for": "203.0.113.42, 10.0.0.1" };
    const r1 = await handler(new Request("http://localhost/health", { headers: ipHeaders }));
    const r2 = await handler(new Request("http://localhost/health", { headers: ipHeaders }));
    const r3 = await handler(new Request("http://localhost/health", { headers: ipHeaders }));

    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r3.status).toBe(429);
    const body = (await r3.json()) as { error: string; retryAfterSeconds: number };
    expect(body.error).toBe("rate_limit_exceeded");
    expect(body.retryAfterSeconds).toBeGreaterThanOrEqual(1);

    // Distinct IP is unaffected
    const otherIp = await handler(
      new Request("http://localhost/health", {
        headers: { "x-forwarded-for": "198.51.100.7" },
      }),
    );
    expect(otherIp.status).toBe(200);

    // Expensive tier enforces expensiveMax independently
    const expIp = { "x-forwarded-for": "198.51.100.99", "Content-Type": "application/json" };
    const e1 = await handler(
      new Request("http://localhost/v1/diagnose", {
        method: "POST",
        headers: expIp,
        body: JSON.stringify({ walletAddress: TEST_WALLET }),
      }),
    );
    const e2 = await handler(
      new Request("http://localhost/v1/diagnose", {
        method: "POST",
        headers: expIp,
        body: JSON.stringify({ walletAddress: TEST_WALLET }),
      }),
    );
    expect(e1.status).toBe(200);
    expect(e2.status).toBe(429);
  });

  it("POST /v1/rebalance/simulate does NOT advance phase when simulation err !== null, and supports refreshQuotes + failOrCancelLeg -> Aborted", async () => {
    const failedHarness = createManagedHarness({ simFailLegIndex: 1 });
    const planRes1 = await failedHarness.handler(
      new Request("http://localhost/v1/rebalance/plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          walletAddress: TEST_WALLET,
          mode: "connected",
          presetId: "treasury-shield",
        }),
      }),
    );
    const plan1 = (await planRes1.json()) as { sessionId: string };

    const badSimRes = await failedHarness.handler(
      new Request("http://localhost/v1/rebalance/simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: plan1.sessionId }),
      }),
    );
    expect(badSimRes.status).toBe(200);
    const badSim = (await badSimRes.json()) as {
      simulationPassed: boolean;
      machineState: { phase: string };
    };
    expect(badSim.simulationPassed).toBe(false);
    expect(badSim.machineState.phase).toBe("TruthChecked");

    // Cancel before leg 1 -> Aborted, and further transitions reject with 409
    const abortRes = await failedHarness.handler(
      new Request(`http://localhost/v1/rebalance/session/${plan1.sessionId}/event`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "failOrCancelLeg", reason: "user_cancelled" }),
      }),
    );
    expect(abortRes.status).toBe(200);
    const abortBody = (await abortRes.json()) as { machineState: { phase: string } };
    expect(abortBody.machineState.phase).toBe("Aborted");

    const afterAbort = await failedHarness.handler(
      new Request(`http://localhost/v1/rebalance/session/${plan1.sessionId}/event`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "beginLeg", legIndex: 1 }),
      }),
    );
    expect(afterAbort.status).toBe(409);

    // Verify refreshQuotes: true re-quotes Jupiter on /simulate
    const okHarness = createManagedHarness();
    const planRes2 = await okHarness.handler(
      new Request("http://localhost/v1/rebalance/plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          walletAddress: TEST_WALLET,
          mode: "connected",
          presetId: "treasury-shield",
        }),
      }),
    );
    const plan2 = (await planRes2.json()) as { sessionId: string; legs: unknown[] };
    const quotesBeforeSim = okHarness.getStats().jupiterQuoteCalls;

    const refreshedSimRes = await okHarness.handler(
      new Request("http://localhost/v1/rebalance/simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: plan2.sessionId, refreshQuotes: true }),
      }),
    );
    expect(refreshedSimRes.status).toBe(200);
    expect(okHarness.getStats().jupiterQuoteCalls).toBe(quotesBeforeSim + plan2.legs.length);
  });

  it("POST /v1/rebalance/simulate safely serializes BigInt RPC errors (HTTP 200, never 500) and sanitizeRpcJsonValue handles unsafe BigInts", async () => {
    expect(
      sanitizeRpcJsonValue({
        InstructionError: [3n, { Custom: 6001n }],
        huge: 9007199254740993n,
        nested: [{ ok: true, small: 42n }],
      }),
    ).toEqual({
      InstructionError: [3, { Custom: 6001 }],
      huge: "9007199254740993",
      nested: [{ ok: true, small: 42 }],
    });

    const bigintErrHarness = createManagedHarness({
      simFailLegIndex: 1,
      simFailErr: { InstructionError: [3n, { Custom: 6001n }] },
    });
    const planRes = await bigintErrHarness.handler(
      new Request("http://localhost/v1/rebalance/plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          walletAddress: TEST_WALLET,
          mode: "connected",
          presetId: "treasury-shield",
        }),
      }),
    );
    expect(planRes.status).toBe(200);
    const plan = (await planRes.json()) as { sessionId: string };

    const simRes = await bigintErrHarness.handler(
      new Request("http://localhost/v1/rebalance/simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: plan.sessionId }),
      }),
    );
    expect(simRes.status).toBe(200);
    const sim = (await simRes.json()) as {
      simulationPassed: boolean;
      machineState: { phase: string };
      legs: Array<{ err: unknown }>;
    };
    expect(sim.simulationPassed).toBe(false);
    expect(sim.machineState.phase).toBe("TruthChecked");
    expect(sim.legs[0]?.err).toEqual({ InstructionError: [3, { Custom: 6001 }] });
  });

  it("AppConfig parses explicit comma-separated CORS_ORIGIN and still rejects wildcard '*'", async () => {
    const validProvider = ConfigProvider.fromEnv({
      env: { CORS_ORIGIN: "https://trueliq.minhvh-coding.workers.dev, http://localhost:3000/" },
    });
    const validCfg = await Effect.runPromise(
      Effect.gen(function* () {
        return yield* AppConfig;
      }).pipe(
        Effect.provide(AppConfig.layer),
        Effect.provideService(ConfigProvider.ConfigProvider, validProvider),
      ),
    );
    expect(validCfg.corsOrigins).toEqual([
      "https://trueliq.minhvh-coding.workers.dev",
      "http://localhost:3000",
    ]);

    for (const badOrigin of ["*", "https://trueliq.minhvh-coding.workers.dev,*"]) {
      const provider = ConfigProvider.fromEnv({ env: { CORS_ORIGIN: badOrigin } });
      const exit = await Effect.runPromiseExit(
        Effect.gen(function* () {
          return yield* AppConfig;
        }).pipe(
          Effect.provide(AppConfig.layer),
          Effect.provideService(ConfigProvider.ConfigProvider, provider),
        ),
      );
      expect(exit._tag).toBe("Failure");
    }
  });
});
