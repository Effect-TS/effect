const WORKER_THREADS_MODULE = "node:worker_threads";
const V8_MODULE = "node:v8";

export const CHECK_STACK_MB = 8;
const BUN_JSC_MODULE = "bun:jsc";

export const getHeapLimitMb = () => {
  const v8: typeof import("node:v8") | undefined =
    globalThis.process?.getBuiltinModule?.(V8_MODULE);
  return v8 && Math.floor(v8.getHeapStatistics().heap_size_limit / 2 ** 20);
};

interface PortEvent<Message> {
  data: Message;
}

export interface Port<Message> {
  postMessage(message: unknown, transfer?: readonly unknown[]): void;
  addEventListener(type: "message", listener: (event: PortEvent<Message>) => void): void;
  removeEventListener?(type: "message", listener: (event: PortEvent<Message>) => void): void;
  start?: () => void;
}

interface WorkerHandle {
  postMessage(message: unknown, transfer?: readonly unknown[]): void;
  terminate(): void;
}

interface WebWorker<Message> extends WorkerHandle {
  addEventListener: {
    (type: "message", listener: (event: PortEvent<Message>) => void): void;
    (type: "error", listener: (error: unknown) => void): void;
  };
}

declare const Worker: new <Message>(url: URL, options: { type: "module" }) => WebWorker<Message>;

export interface WorkerThreads {
  Worker: typeof import("node:worker_threads").Worker;
  MessageChannel: typeof import("node:worker_threads").MessageChannel;
  receiveMessageOnPort: typeof import("node:worker_threads").receiveMessageOnPort;
}

export const getWorkerThreads = (): WorkerThreads | undefined =>
  globalThis.process?.getBuiltinModule?.("node:worker_threads");

interface ParentThreads<Message> {
  parentPort: Port<Message>;
}

declare const self: Port<never>;

export const isWorkerSupported = () =>
  typeof Worker === "function" ||
  (typeof process !== "undefined" && process.versions?.node !== undefined);

export const spawnWorkers = async <Message>(
  url: URL,
  listeners: ((message: Message) => void)[],
  onError: (error: unknown) => void,
): Promise<WorkerHandle[]> => {
  const workers: WorkerHandle[] = [];
  try {
    if (typeof Worker === "function") {
      for (const onMessage of listeners) {
        const worker = new Worker<Message>(url, { type: "module" });
        workers.push(worker);
        worker.addEventListener("message", (event) => onMessage(event.data));
        worker.addEventListener("error", onError);
      }
      return workers;
    }
    const threads: typeof import("node:worker_threads") = await import(
      /* @vite-ignore */ /* webpackIgnore: true */ WORKER_THREADS_MODULE
    );
    const v8: typeof import("node:v8") = await import(
      /* @vite-ignore */ /* webpackIgnore: true */ V8_MODULE
    );
    for (const onMessage of listeners) {
      const worker = new threads.Worker(url, {
        resourceLimits: {
          stackSizeMb: CHECK_STACK_MB,
          maxOldGenerationSizeMb: Math.floor(v8.getHeapStatistics().heap_size_limit / 2 ** 20),
        },
      });
      workers.push(worker);
      worker.on("message", onMessage);
      worker.on("error", onError);
    }
    return workers;
  } catch (error) {
    for (const worker of workers) worker.terminate();
    throw error;
  }
};

export const getParentPort = async <Message>(): Promise<Port<Message>> => {
  if (typeof globalThis.postMessage === "function") return self;
  const threads: ParentThreads<Message> = await import(
    /* @vite-ignore */ /* webpackIgnore: true */ WORKER_THREADS_MODULE
  );
  return threads.parentPort;
};

export const createBreak = () => {
  const jsc: Promise<{ edenGC: () => void }> | undefined =
    "Bun" in globalThis
      ? import(/* @vite-ignore */ /* webpackIgnore: true */ BUN_JSC_MODULE)
      : undefined;
  return async () => {
    (await jsc)?.edenGC();
    await new Promise<void>((resolve) => {
      if (typeof setImmediate === "function") {
        setImmediate(resolve);
        return;
      }
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        channel.port1.close();
        resolve();
      };
      channel.port2.postMessage(undefined);
    });
  };
};

// Node defines process.mainModule only where a CommonJS module is the entry, which the CLI's isn't.
const ENTRY_KEYS = ["mainModule"];

export const listProcessKeys = () => {
  const keys = new Set(ENTRY_KEYS);
  for (
    let object: object | null = process;
    object !== null;
    object = Object.getPrototypeOf(object)
  ) {
    for (const key of Object.getOwnPropertyNames(object)) keys.add(key);
  }
  return [...keys];
};
