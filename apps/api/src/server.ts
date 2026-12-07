import { createServer } from "node:http";
import { NodeHttpServer, NodeRuntime } from "@effect/platform-node";
import { Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { HttpApi, HttpApiBuilder, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { AppConfig } from "./config.ts";

const HealthResponse = Schema.Struct({
  ok: Schema.Boolean,
  service: Schema.String,
  attribution: Schema.String,
});

// TODO(security): GET /health is a public liveness probe. All future /v1/* endpoints must enforce
// wallet-bound session authentication and per-client rate limiting before exposing state or upstream quotes.
export class SystemGroup extends HttpApiGroup.make("system").add(
  HttpApiEndpoint.get("health", "/health", {
    success: HealthResponse,
  }),
) {}

export class TrueLiqApi extends HttpApi.make("trueliq").add(SystemGroup) {}

export const SystemGroupLive = HttpApiBuilder.group(TrueLiqApi, "system", (handlers) =>
  handlers.handle("health", () =>
    Effect.succeed({
      ok: true,
      service: "trueliq-api",
      attribution: "Data by CoinGecko API",
    }),
  ),
);

export const TrueLiqHandlersLive = SystemGroupLive;

export const TrueLiqApiLive = HttpApiBuilder.layer(TrueLiqApi).pipe(
  Layer.provide(TrueLiqHandlersLive),
);

export const SecurityHeadersMiddleware = HttpRouter.middleware(
  (httpEffect) =>
    Effect.map(
      httpEffect,
      HttpServerResponse.setHeaders({
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Referrer-Policy": "strict-origin-when-cross-origin",
        "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
        "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
        "Cache-Control": "no-store",
      }),
    ),
  { global: true },
);

export const makeAppLayer = (corsOrigin: string) =>
  Layer.mergeAll(
    TrueLiqApiLive,
    SecurityHeadersMiddleware,
    HttpRouter.cors({
      allowedOrigins: [corsOrigin],
      allowedMethods: ["GET", "POST", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization"],
    }),
  );

export const ServerLive = Layer.unwrap(
  Effect.gen(function* () {
    const cfg = yield* AppConfig;
    return HttpRouter.serve(makeAppLayer(cfg.corsOrigin)).pipe(
      Layer.provide(NodeHttpServer.layer(createServer, { host: cfg.host, port: cfg.port })),
    );
  }),
).pipe(Layer.provide(AppConfig.layer));

if (import.meta.main) {
  NodeRuntime.runMain(Layer.launch(ServerLive));
}
