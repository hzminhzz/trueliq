import { DurableObject } from "cloudflare:workers";
import { Layer, Redacted } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { makeAppLayer } from "./app.ts";
import { AppConfig, type AppConfigShape } from "./config.ts";

export interface WorkerEnv {
  readonly COORDINATOR: DurableObjectNamespace;
  readonly JUPITER_API_BASE_URL?: string;
  readonly JUPITER_MIN_SPACING_MS?: string;
  readonly CORS_ORIGIN?: string;
  readonly COINGECKO_API_KEY?: string;
  readonly SOLANA_RPC_URL?: string;
  readonly JUPITER_API_KEY?: string;
}

function parseCorsOrigin(raw: string | undefined): string {
  const trimmed = (raw ?? "http://localhost:3000").trim();
  if (trimmed.length === 0 || trimmed === "*") {
    throw new Error("CORS_ORIGIN must be an explicit http(s) origin and never wildcard '*'");
  }
  const parsed = new URL(trimmed);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("CORS_ORIGIN must be a valid http(s) origin URL");
  }
  return parsed.origin;
}

function buildWorkerConfig(env: WorkerEnv): AppConfigShape {
  const corsOrigin = parseCorsOrigin(env.CORS_ORIGIN);
  const parsedSpacing = Number.parseInt(env.JUPITER_MIN_SPACING_MS ?? "1150", 10);
  const jupiterMinSpacingMs =
    Number.isFinite(parsedSpacing) && parsedSpacing >= 0 ? parsedSpacing : 1150;

  return {
    host: "0.0.0.0",
    port: 8787,
    corsOrigin,
    coingeckoApiKey:
      env.COINGECKO_API_KEY && env.COINGECKO_API_KEY.trim().length > 0
        ? Redacted.make(env.COINGECKO_API_KEY.trim())
        : undefined,
    solanaRpcUrl:
      env.SOLANA_RPC_URL && env.SOLANA_RPC_URL.trim().length > 0
        ? env.SOLANA_RPC_URL.trim()
        : "https://api.mainnet-beta.solana.com",
    jupiterApiBaseUrl:
      env.JUPITER_API_BASE_URL && env.JUPITER_API_BASE_URL.trim().length > 0
        ? env.JUPITER_API_BASE_URL.trim()
        : "https://lite-api.jup.ag",
    jupiterApiKey:
      env.JUPITER_API_KEY && env.JUPITER_API_KEY.trim().length > 0
        ? Redacted.make(env.JUPITER_API_KEY.trim())
        : undefined,
    jupiterMinSpacingMs,
  };
}

export class TrueLiqCoordinatorDO extends DurableObject<WorkerEnv> {
  private webHandler: ((request: Request) => Promise<Response>) | null = null;

  constructor(ctx: DurableObjectState, env: WorkerEnv) {
    super(ctx, env);
  }

  private ensureHandler(): (request: Request) => Promise<Response> {
    if (this.webHandler !== null) {
      return this.webHandler;
    }

    const cfg = buildWorkerConfig(this.env);
    const configLayer = Layer.succeed(AppConfig, cfg);
    const appLayer = makeAppLayer(cfg.corsOrigin, { appConfig: configLayer }).pipe(
      Layer.provide(HttpServer.layerServices),
    );
    const { handler } = HttpRouter.toWebHandler(appLayer);
    this.webHandler = (request) =>
      handler(request as unknown as globalThis.Request) as unknown as Promise<Response>;
    return this.webHandler;
  }

  override async fetch(request: Request): Promise<Response> {
    const handler = this.ensureHandler();
    return handler(request);
  }
}
