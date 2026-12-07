import { Effect } from "effect";
import { effectDriver } from "vibestack/testing/conformance";
import type { Driver, Options } from "../../gen/index.conformance.ts";
import { RebalanceSessionStore } from "../../src/index.ts";

export const driver: Driver = effectDriver(RebalanceSessionStore.layer, {
  dispatch: (key, event) =>
    Effect.gen(function* () {
      const store = yield* RebalanceSessionStore;
      if (event.type === "beginLeg") {
        return yield* store.beginLegWithReceipt(key, event.legIndex, event.now).pipe(
          Effect.as("accepted" as const),
          Effect.catchTag("Rejected", () => Effect.succeed("refused" as const)),
        );
      }
      return yield* store.send(key, event).pipe(
        Effect.as("accepted" as const),
        Effect.catchTag("Rejected", () => Effect.succeed("refused" as const)),
      );
    }),

  observe: (key) =>
    Effect.flatMap(RebalanceSessionStore, (store) => store.get(key)),

  observeReceipts: (key) =>
    Effect.flatMap(RebalanceSessionStore, (store) => store.lastReceipts(key)),

  receive: (key, raw) =>
    Effect.flatMap(RebalanceSessionStore, (store) =>
      store.receive(key, raw).pipe(
        Effect.as("accepted" as const),
        Effect.catchTags({
          NotAnEvent: () => Effect.succeed("refused" as const),
          Rejected: () => Effect.succeed("refused" as const),
        }),
      ),
    ),
});

export const options: Options = {
  keys: ["session-a", "session-b"],
  receipts: {
    beginLeg: ["swap_dispatch"],
  },
};
