import type { MessagePort } from "node:worker_threads";
import type {
  RecPoolData,
  TypedChunk,
  TypedChunkResult,
  TypedWorkerProgram,
} from "./typed-tier-runtime";
import { CHECK_STACK_MB, getWorkerThreads } from "./worker";

export interface TypedWorkerData {
  port: MessagePort;
  control: Int32Array;
  position: number;
}

interface TypedProgramMessage {
  kind: "program";
  program: TypedWorkerProgram;
  generation: number;
}

interface TypedRecordsMessage {
  kind: "records";
  pools: RecPoolData[];
}

export type TypedWorkerMessage = TypedProgramMessage | TypedRecordsMessage | TypedChunk;

export interface TypedWorkers {
  count: number;
  load: (program: TypedWorkerProgram) => void;
  loadRecords: (pools: RecPoolData[]) => void;
  isReady: () => boolean;
  send: (worker: number, chunk: TypedChunk) => void;
  getPending: (worker: number) => number;
  receive: (first: number, onWait: () => void) => TypedChunkResult;
  stop: () => void;
}

export const createTypedWorkers = (count: number): TypedWorkers | undefined => {
  const threads = getWorkerThreads();
  const fileSystem: typeof import("node:fs") | undefined =
    globalThis.process?.getBuiltinModule?.("node:fs");
  const url = new URL("./typed-tier-worker.js", import.meta.url);
  if (threads === undefined || fileSystem?.existsSync(url) !== true) return undefined;
  const control = new Int32Array(new SharedArrayBuffer(4 * (count + 1)));
  const results = new Map<number, TypedChunkResult>();
  const pending = new Int32Array(count);
  const workers: { worker: import("node:worker_threads").Worker; port: MessagePort }[] = [];
  let generation = 0;
  const drain = () => {
    for (let position = 0; position < workers.length; position++) {
      let received = threads.receiveMessageOnPort(workers[position].port);
      while (received) {
        const result: TypedChunkResult = received.message;
        results.set(result.first, result);
        pending[position]--;
        received = threads.receiveMessageOnPort(workers[position].port);
      }
    }
  };
  return {
    count,
    load: (program) => {
      for (let position = workers.length; position < count; position++) {
        const channel = new threads.MessageChannel();
        const worker = new threads.Worker(url, {
          workerData: { port: channel.port2, control, position } satisfies TypedWorkerData,
          transferList: [channel.port2],
          resourceLimits: { stackSizeMb: CHECK_STACK_MB },
        });
        worker.unref();
        channel.port1.unref();
        workers.push({ worker, port: channel.port1 });
      }
      generation++;
      for (const worker of workers) {
        worker.worker.postMessage({
          kind: "program",
          program,
          generation,
        } satisfies TypedProgramMessage);
      }
    },
    loadRecords: (pools) => {
      const message: TypedRecordsMessage = { kind: "records", pools };
      for (const worker of workers) worker.worker.postMessage(message);
    },
    isReady: () => {
      for (let position = 1; position <= count; position++) {
        if (Atomics.load(control, position) !== generation) return false;
      }
      return true;
    },
    send: (worker, chunk) => {
      pending[worker]++;
      // Transferring a buffer detaches it, which deoptimizes every function V8 compiled to read typed arrays.
      workers[worker].worker.postMessage(chunk);
    },
    getPending: (worker) => pending[worker],
    receive: (first, onWait) => {
      for (;;) {
        const seen = Atomics.load(control, 0);
        drain();
        const result = results.get(first);
        if (result) {
          results.delete(first);
          return result;
        }
        onWait();
        Atomics.wait(control, 0, seen);
      }
    },
    stop: () => {
      for (const worker of workers) void worker.worker.terminate();
    },
  };
};
