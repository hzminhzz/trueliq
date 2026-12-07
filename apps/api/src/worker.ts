import { TrueLiqCoordinatorDO, type WorkerEnv } from "./coordinator-do.ts";

export { TrueLiqCoordinatorDO };

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const id = env.COORDINATOR.idFromName("global");
    const stub = env.COORDINATOR.get(id);
    return stub.fetch(request);
  },
} satisfies ExportedHandler<WorkerEnv>;
