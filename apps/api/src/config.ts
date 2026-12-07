import { Config, ConfigProvider, Context, Effect, Layer, Redacted } from "effect";

export interface AppConfigShape {
  readonly host: string;
  readonly port: number;
  readonly corsOrigin: string;
  readonly coingeckoApiKey: Redacted.Redacted<string> | undefined;
  readonly solanaRpcUrl: string;
  readonly jupiterApiBaseUrl: string;
  readonly jupiterApiKey: Redacted.Redacted<string> | undefined;
  readonly jupiterMinSpacingMs: number;
}

const validateCorsOrigin = (origin: string): Effect.Effect<string, Config.ConfigError> => {
  const trimmed = origin.trim();
  if (trimmed.length === 0 || trimmed === "*") {
    return Effect.fail(
      new Config.ConfigError(
        new ConfigProvider.SourceError({
          message: "CORS_ORIGIN must be an explicit origin and never wildcard '*'",
        }),
      ),
    );
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("Unsupported protocol");
    }
    return Effect.succeed(parsed.origin);
  } catch {
    return Effect.fail(
      new Config.ConfigError(
        new ConfigProvider.SourceError({
          message: "CORS_ORIGIN must be a valid http(s) origin URL",
        }),
      ),
    );
  }
};

export class AppConfig extends Context.Service<AppConfig, AppConfigShape>()(
  "@trueliq/api/AppConfig",
) {
  static readonly layer: Layer.Layer<AppConfig, Config.ConfigError> = Layer.effect(
    AppConfig,
    Effect.gen(function* () {
      const host = yield* Config.String("HOST").pipe(Config.withDefault("127.0.0.1"));
      const port = yield* Config.Int("PORT").pipe(Config.withDefault(8787));
      const rawCorsOrigin = yield* Config.String("CORS_ORIGIN").pipe(
        Config.withDefault("http://localhost:3000"),
      );
      const corsOrigin = yield* validateCorsOrigin(rawCorsOrigin);
      const coingeckoApiKey = yield* Config.option(Config.Redacted("COINGECKO_API_KEY"));
      const solanaRpcUrl = yield* Config.String("SOLANA_RPC_URL").pipe(
        Config.withDefault("https://api.mainnet-beta.solana.com"),
      );
      const jupiterApiBaseUrl = yield* Config.String("JUPITER_API_BASE_URL").pipe(
        Config.withDefault("https://lite-api.jup.ag"),
      );
      const jupiterApiKey = yield* Config.option(Config.Redacted("JUPITER_API_KEY"));
      const jupiterMinSpacingMs = yield* Config.Int("JUPITER_MIN_SPACING_MS").pipe(
        Config.withDefault(1150),
      );

      if (jupiterMinSpacingMs < 0) {
        return yield* Effect.fail(
          new Config.ConfigError(
            new ConfigProvider.SourceError({
              message: "JUPITER_MIN_SPACING_MS must be >= 0",
            }),
          ),
        );
      }

      return AppConfig.of({
        host,
        port,
        corsOrigin,
        coingeckoApiKey: coingeckoApiKey._tag === "Some" ? coingeckoApiKey.value : undefined,
        solanaRpcUrl,
        jupiterApiBaseUrl,
        jupiterApiKey: jupiterApiKey._tag === "Some" ? jupiterApiKey.value : undefined,
        jupiterMinSpacingMs,
      });
    }),
  );
}
