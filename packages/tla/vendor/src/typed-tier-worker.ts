import { createChunkExpander } from "./typed-tier-runtime";
import type { TypedWorkerData, TypedWorkerMessage } from "./typed-tier-workers";

const threads: typeof import("node:worker_threads") =
  process.getBuiltinModule("node:worker_threads");

const serve = (data: TypedWorkerData) => {
  let expander: ReturnType<typeof createChunkExpander> | undefined;
  threads.parentPort?.on("message", (message: TypedWorkerMessage) => {
    if (message.kind === "program") {
      expander = createChunkExpander(message.program);
      Atomics.store(data.control, data.position + 1, message.generation);
      return;
    }
    if (expander === undefined) return;
    if (message.kind === "records") return expander.loadRecords(message.pools);
    const result = expander.expand(message);
    // Transferring a buffer detaches it, which deoptimizes every function V8 compiled to read typed arrays.
    data.port.postMessage(result);
    Atomics.add(data.control, 0, 1);
    Atomics.notify(data.control, 0);
  });
};

serve(threads.workerData);
