import { evaluateStartupDefinitions } from "./evaluate";
import {
  createFingerprintTable,
  createSharedFingerprintsFromBuffers,
  flushSharedFingerprints,
  insertSharedFingerprint,
  isSharedFingerprintsFull,
  writeStateFingerprint,
} from "./fingerprints";
import type { Natives } from "./js-tla-native";
import {
  type CoordinatorMessage,
  type StartMessage,
  WORKER_COUNT_STRIDE,
  WORKER_INT_STRIDE,
  type WorkerMessage,
} from "./parallel";
import { createCheckEnvironment, createSearch } from "./search";
import { getSuccessors, type Successor } from "./successors";
import { OUT_DEGREE_BUCKETS } from "./tlc/summary";
import { createStateDecoder, createStateEncoder, type EncodedStates } from "./transfer";
import { createCanonicalizer, getUnorderedString, type Value } from "./values";
import { createBreak, getParentPort, type Port } from "./worker";

const LOCKED = -1;
const BREAK_INTERVAL = 100;

interface Expansion {
  states: Value[][];
  origin: number;
  end: number;
  successors: Successor[] | undefined;
  index: number;
  added: number;
  generated: number;
  outDegrees: number[];
  next: Value[][];
  fingerprintStates: Value[][];
  breakAt: number;
  canonicalize: (state: Value[]) => Value[];
}

const runWorker = (
  start: StartMessage,
  parent: Port<CoordinatorMessage | StartMessage>,
  natives: Natives | undefined,
) => {
  const modules = new Map(start.modules);
  const loadModule = (name: string) => modules.get(name);
  const classes = new Map(start.classes);
  const created = createCheckEnvironment(
    start.config,
    {
      ...start,
      loadModule,
      loadClass: (name) => classes.get(name),
      natives,
      isStringOrderFrozen: true,
    },
    () => {},
  );
  const specification = created.specification;
  const environment = specification.environment;
  evaluateStartupDefinitions(specification.startupModules, environment);
  const search = createSearch(start.config, environment, created, undefined, []);
  const nextAction = search.spec.next;
  if (nextAction === undefined)
    return parent.postMessage({ type: "abort" } satisfies WorkerMessage);
  const workerIndex = start.index;
  const workerSlot = workerIndex * WORKER_INT_STRIDE;
  const countOffset = workerIndex * WORKER_COUNT_STRIDE;
  const decode = createStateDecoder(environment.variables.length);
  let sharedFingerprints = createSharedFingerprintsFromBuffers(start.fingerprints);
  const usedBatch = { count: 0 };
  const requests = start.requests;
  const remaining = start.remaining;
  const counts = start.counts;
  const generatedStates = search.isSymmetric ? createFingerprintTable() : undefined;
  const isCanonicalizedFirst = search.isSymmetric && !search.isFingerprintedFirst;
  const fingerprint = new Int32Array(2);
  let resumeLevel = () => {};
  let receiveLoot = (_states: EncodedStates) => {};
  for (const port of start.ports) {
    port?.addEventListener("message", (event) => receiveLoot(event.data));
    port?.start?.();
  }
  let frontier = decode(start.frontier).map(createCanonicalizer());
  let isDrawnAfterNext = false;
  let isWarned = false;
  environment.runtime.warn = () => {
    isWarned = true;
  };
  const takeBreak = createBreak();

  const answerRequest = (expansion: Expansion, request: number) => {
    const thief = Atomics.load(requests, workerSlot) - 1;
    const given = Math.floor((expansion.end - expansion.origin - 1) / 2);
    const encoder = createStateEncoder();
    const states = expansion.states.slice(expansion.end - given, expansion.end);
    const isEncoded = given > 0 && states.every((state) => encoder.encode(state));
    if (isEncoded) expansion.end -= given;
    const loot = isEncoded ? encoder.finish() : createStateEncoder().finish();
    start.ports[thief]?.postMessage(loot, [loot.words.buffer]);
    Atomics.store(requests, workerSlot, request);
    Atomics.notify(requests, workerSlot);
  };

  const lockRequests = (expansion: Expansion) => {
    Atomics.store(remaining, workerSlot, 0);
    if (Atomics.compareExchange(requests, workerSlot, 0, LOCKED) === 0) return;
    answerRequest(expansion, LOCKED);
  };

  const unlockRequests = (expansion: Expansion) => {
    Atomics.store(remaining, workerSlot, expansion.end - expansion.origin);
    Atomics.store(requests, workerSlot, 0);
  };

  const expand = (expansion: Expansion) => {
    for (; expansion.origin < expansion.end; expansion.origin++) {
      const state = expansion.states[expansion.origin];
      if (!expansion.successors) {
        if (performance.now() >= expansion.breakAt) return "break";
        if (Atomics.load(requests, workerSlot) > 0) answerRequest(expansion, 0);
        Atomics.store(remaining, workerSlot, expansion.end - expansion.origin - 1);
        expansion.successors = getSuccessors(nextAction, state, environment, search.spec.scope);
        expansion.generated += expansion.successors.length;
        if (expansion.successors.length === 0 && start.config.checkDeadlock) return undefined;
      }
      const successors = expansion.successors;
      for (; expansion.index < successors.length; expansion.index++) {
        if (isSharedFingerprintsFull(sharedFingerprints, usedBatch.count)) return "paused";
        const successor = successors[expansion.index];
        if (search.findViolatedActionProperty(state, successor.state)) return undefined;
        if (!search.satisfiesActionConstraints(state, successor.state)) {
          // TLC checks the invariants of every successor it has not seen, even outside the model.
          if (search.findViolatedInvariant(successor.state, state)) return undefined;
          continue;
        }
        if (generatedStates) {
          writeStateFingerprint(successor.state, fingerprint);
          if (!generatedStates.insert(fingerprint[0], fingerprint[1])) continue;
        }
        if (isCanonicalizedFirst) expansion.canonicalize(successor.state);
        const fingerprintState = search.getFingerprintState(successor.state);
        writeStateFingerprint(fingerprintState, fingerprint);
        if (
          !insertSharedFingerprint(sharedFingerprints, fingerprint[0], fingerprint[1], usedBatch)
        ) {
          continue;
        }
        if (!isCanonicalizedFirst) expansion.canonicalize(successor.state);
        if (search.findViolatedInvariant(successor.state, state)) return undefined;
        if (!search.satisfiesConstraints(successor.state, state)) continue;
        expansion.next.push(successor.state);
        expansion.fingerprintStates.push(fingerprintState);
        expansion.added++;
      }
      expansion.outDegrees[Math.min(expansion.added, OUT_DEGREE_BUCKETS - 1)]++;
      expansion.successors = undefined;
      expansion.index = 0;
      expansion.added = 0;
    }
    return "done";
  };

  const steal = async (expansion: Expansion) => {
    const skipped = new Set<number>();
    for (;;) {
      const victim = start.ports.reduce<number | undefined>((best, port, index) => {
        if (!port || skipped.has(index) || Atomics.load(remaining, index * WORKER_INT_STRIDE) < 2)
          return best;
        return best === undefined ||
          Atomics.load(remaining, index * WORKER_INT_STRIDE) >
            Atomics.load(remaining, best * WORKER_INT_STRIDE)
          ? index
          : best;
      }, undefined);
      if (victim === undefined) return false;
      const victimSlot = victim * WORKER_INT_STRIDE;
      const request = Atomics.compareExchange(requests, victimSlot, 0, workerIndex + 1);
      if (request === LOCKED) skipped.add(victim);
      if (request > 0) Atomics.wait(requests, victimSlot, request);
      if (request !== 0) continue;
      const loot = await new Promise<EncodedStates>((resolve) => (receiveLoot = resolve));
      if (loot.count === 0) {
        skipped.add(victim);
        continue;
      }
      expansion.states = decode(loot).map(expansion.canonicalize);
      expansion.origin = 0;
      expansion.end = expansion.states.length;
      unlockRequests(expansion);
      return true;
    }
  };

  const publishCounts = (expansion: Expansion) => {
    const expanded = expansion.outDegrees.reduce((sum, count) => sum + count, 0);
    Atomics.add(counts, countOffset, 1n);
    Atomics.store(counts, countOffset + 1, BigInt(expansion.generated));
    Atomics.store(counts, countOffset + 2, BigInt(expansion.next.length));
    Atomics.store(counts, countOffset + 3, BigInt(expanded));
    Atomics.add(counts, countOffset, 1n);
  };

  const report = (message: WorkerMessage) =>
    parent.postMessage(message, message.type === "level" ? [message.fingerprints.buffer] : []);

  const runLevel = async (): Promise<WorkerMessage | undefined> => {
    const expansion: Expansion = {
      states: frontier,
      origin: 0,
      end: frontier.length,
      successors: undefined,
      index: 0,
      added: 0,
      generated: 0,
      outDegrees: Array.from({ length: OUT_DEGREE_BUCKETS }, () => 0),
      next: [],
      fingerprintStates: [],
      breakAt: performance.now() + BREAK_INTERVAL,
      canonicalize: createCanonicalizer(),
    };
    environment.runtime.getCurrentState = () => {
      if (expansion.successors !== undefined) isDrawnAfterNext = true;
      return expansion.states[expansion.origin];
    };
    for (;;) {
      const status = expand(expansion);
      if (status === undefined) return undefined;
      // HACK: Bun frees memory on event loop timers, so a long level returns to the loop.
      if (status === "break") {
        publishCounts(expansion);
        await takeBreak();
        expansion.breakAt = performance.now() + BREAK_INTERVAL;
        continue;
      }
      lockRequests(expansion);
      if (status === "paused") {
        flushSharedFingerprints(sharedFingerprints, usedBatch);
        const resumed = new Promise<void>((resolve) => (resumeLevel = resolve));
        report({ type: "paused" });
        await resumed;
        unlockRequests(expansion);
        continue;
      }
      if (!(await steal(expansion))) break;
    }
    flushSharedFingerprints(sharedFingerprints, usedBatch);
    publishCounts(expansion);
    if (isDrawnAfterNext || isWarned) return { type: "abort" };
    const unorderedString = getUnorderedString();
    if (unorderedString !== undefined) return { type: "abort", string: unorderedString };
    frontier = expansion.next;
    Atomics.store(remaining, workerSlot, frontier.length);
    return {
      type: "level",
      generated: expansion.generated,
      added: expansion.next.length,
      outDegrees: expansion.outDegrees,
      fingerprints: search.getStoredFingerprints(expansion.next, expansion.fingerprintStates),
    };
  };

  const startLevel = () => {
    runLevel().then(
      (message) => report(message ?? { type: "abort" }),
      () => report({ type: "abort" }),
    );
  };
  parent.addEventListener("message", (event) => {
    const message = event.data;
    if (message.type === "level") startLevel();
    if (message.type === "resize") {
      sharedFingerprints = createSharedFingerprintsFromBuffers(message.fingerprints);
      resumeLevel();
    }
  });
  Atomics.store(remaining, workerSlot, frontier.length);
  report({ type: "ready" });
};

void getParentPort<CoordinatorMessage | StartMessage>().then((parent) => {
  const onStart = (event: { data: CoordinatorMessage | StartMessage }) => {
    const message = event.data;
    if (message.type !== "start") return;
    parent.removeEventListener?.("message", onStart);
    const start = (natives: Natives | undefined) => {
      try {
        runWorker(message, parent, natives);
      } catch {
        parent.postMessage({ type: "abort" } satisfies WorkerMessage);
      }
    };
    if (!message.hasNatives) return start(undefined);
    void import("./js-tla-native").then((module) => start(module.natives));
  };
  parent.addEventListener("message", onStart);
  parent.start?.();
});
