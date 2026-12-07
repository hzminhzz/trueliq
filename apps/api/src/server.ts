import { createServer } from "node:http";
import { NodeHttpServer, NodeRuntime } from "@effect/platform-node";
import { Effect, Layer } from "effect";
import { HttpRouter } from "effect/http";
import { makeAppLayer } from "./app.ts";
import { AppConfig } from "./config.ts";

export * from "./app.ts";

export const ServerLive = Layer.unwrap(
  Effect.gen(function* () {
    const cfg = yield* AppConfig;
    const configLayer = Layer.succeed(AppConfig, cfg);
    return HttpRouter.serve(makeAppLayer(cfg.corsOrigin, { appConfig: configLayer })).pipe(
      Layer.provide(NodeHttpServer.layer(createServer, { host: cfg.host, port: cfg.port })),
    );
  }),
).pipe(Layer.provide(AppConfig.layer));

if (import.meta.main) {
  NodeRuntime.runMain(Layer.launch(ServerLive));
}
