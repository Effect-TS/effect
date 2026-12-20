import { TlaProverError } from "../errors";
import { spawnWorkers } from "../worker";
import type { Backend, DecideOptions, Decision } from "./verdict";

export interface DecideRequest {
  prover: Backend;
  text: string;
  timeLimitMs: number;
}

export type DecideResponse = Decision | { error: string };

interface PendingDecision {
  request: DecideRequest;
  priority: number;
  resolve: (decision: Decision) => void;
  reject: (error: unknown) => void;
}

export interface DecidePool {
  decide: (
    prover: Backend,
    text: string,
    options: DecideOptions,
    priority: number,
  ) => Promise<Decision>;
  terminate: (reason: unknown) => void;
}

export const createDecidePool = async (workerCount: number): Promise<DecidePool> => {
  const queue: PendingDecision[] = [];
  const running = new Map<number, PendingDecision>();
  let failure: { reason: unknown } | undefined;
  const assign = (index: number, decision: PendingDecision) => {
    running.set(index, decision);
    workers[index].postMessage(decision.request);
  };
  const onResponse = (index: number, response: DecideResponse) => {
    const decision = running.get(index);
    running.delete(index);
    if ("verdict" in response) decision?.resolve(response);
    if ("error" in response) decision?.reject(new TlaProverError(response.error));
    if (queue.length === 0) {
      idle.push(index);
      return;
    }
    let earliest = 0;
    for (let position = 1; position < queue.length; position++) {
      if (queue[position].priority < queue[earliest].priority) earliest = position;
    }
    const [next] = queue.splice(earliest, 1);
    assign(index, next);
  };
  const terminate = (reason: unknown) => {
    if (failure) return;
    failure = { reason };
    for (const decision of queue) decision.reject(reason);
    queue.length = 0;
    for (const decision of running.values()) decision.reject(reason);
    running.clear();
    for (const worker of workers) worker.terminate();
  };
  const workers = await spawnWorkers(
    new URL("./prove-worker.js", import.meta.url),
    Array.from(
      { length: workerCount },
      (_value, index) => (response: DecideResponse) => onResponse(index, response),
    ),
    terminate,
  );
  const idle = [...workers.keys()];
  return {
    decide: (prover, text, options, priority) =>
      new Promise((resolve, reject) => {
        if (failure) return reject(failure.reason);
        const decision = {
          request: { prover, text, timeLimitMs: options.timeLimitMs },
          priority,
          resolve,
          reject,
        };
        const index = idle.pop();
        if (index !== undefined) return assign(index, decision);
        queue.push(decision);
      }),
    terminate,
  };
};
