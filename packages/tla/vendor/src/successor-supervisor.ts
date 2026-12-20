import type { MessagePort } from "node:worker_threads";
import { getStatusWord, notify, RESULTS, WORKER_GONE } from "./successor-control";
import type { WorkerData, WorkerStart } from "./successor-workers";
import { CHECK_STACK_MB } from "./worker";

const threads: typeof import("node:worker_threads") =
  process.getBuiltinModule("node:worker_threads");

interface SupervisorData {
  start: WorkerStart;
  ports: MessagePort[];
  heapLimitMb: number;
}

const data: SupervisorData = threads.workerData;
const control = data.start.control;
for (let worker = 0; worker < data.ports.length; worker++) {
  const port = data.ports[worker];
  const thread = new threads.Worker(new URL("./successor-worker.js", import.meta.url), {
    workerData: { start: data.start, port, worker } satisfies WorkerData,
    transferList: [port],
    resourceLimits: { stackSizeMb: CHECK_STACK_MB, maxOldGenerationSizeMb: data.heapLimitMb },
    stdout: true,
    stderr: true,
  });
  thread.stdout.resume();
  thread.stderr.resume();
  const end = () => {
    Atomics.store(control, getStatusWord(worker), WORKER_GONE);
    notify(control, RESULTS);
  };
  thread.on("error", end);
  thread.on("exit", end);
}
