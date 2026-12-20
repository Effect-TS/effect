import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { getErrorExitCode, TlaHeapLimitError } from "../errors";
import { EXIT_STATUS } from "../exit-codes";
import {
  clearHeldOutput,
  createRecordReader,
  createHeldOutput,
  flushHeldOutput,
  holdWrite,
  markCheckedExport,
  PIPED_RECORD,
  releaseHeldOutput,
  releaseOutOfHeap,
  writeAll,
} from "./held-output";

const GROUP_ARGUMENT = "--tla-ts-shared-group=";

interface SharedGroup {
  first: number;
  count: number;
}

interface ChildGroup extends SharedGroup {
  heldExports: readonly number[];
}

const isGroup = (value: unknown): value is SharedGroup =>
  typeof value === "object" &&
  value !== null &&
  typeof Reflect.get(value, "first") === "number" &&
  typeof Reflect.get(value, "count") === "number";

const isChildGroup = (value: unknown): value is ChildGroup => {
  const heldExports: unknown = isGroup(value) ? Reflect.get(value, "heldExports") : undefined;
  return Array.isArray(heldExports) && heldExports.every((index) => typeof index === "number");
};

export const getSharedGroup = (): SharedGroup | undefined => {
  const group: unknown = Reflect.get(
    Object(process.getBuiltinModule("node:worker_threads").workerData),
    "sharedGroup",
  );
  return isGroup(group) ? group : undefined;
};

export const getChildGroup = (): ChildGroup | undefined => {
  const argument = process.argv[2];
  if (argument === undefined || !argument.startsWith(GROUP_ARGUMENT)) return undefined;
  const group: unknown = JSON.parse(argument.slice(GROUP_ARGUMENT.length));
  return isChildGroup(group) ? group : undefined;
};

// A worker that runs out of heap in one large allocation aborts the whole process instead of failing with ERR_WORKER_OUT_OF_MEMORY: https://github.com/nodejs/node/issues/47224
const checkGroup = (
  argv: string[],
  group: SharedGroup,
  exitCodes: number[],
  heldExports: readonly number[] = [],
): Promise<number> =>
  new Promise((resolve) => {
    let checked = 0;
    let isOutOfHeap = false;
    let held = createHeldOutput();
    const child = process
      .getBuiltinModule("node:child_process")
      .spawn(
        process.execPath,
        [
          ...process.execArgv,
          fileURLToPath(new URL("./cli.js", import.meta.url)),
          `${GROUP_ARGUMENT}${JSON.stringify({ ...group, heldExports } satisfies ChildGroup)}`,
          ...argv,
        ],
        { stdio: ["inherit", "inherit", "pipe", "pipe"] },
      );
    const errors: Uint8Array[] = [];
    child.stdio[2]?.on("data", (chunk: Uint8Array) => errors.push(chunk));
    const readRecord = createRecordReader((kind, value, bytes) => {
      if (kind === PIPED_RECORD.release && group.count === 1) releaseHeldOutput(held);
      if (kind === PIPED_RECORD.clear) clearHeldOutput(held);
      if (kind === PIPED_RECORD.mark) markCheckedExport(held, value);
      if (kind === PIPED_RECORD.outOfHeap) isOutOfHeap = true;
      if (kind === PIPED_RECORD.checked) {
        flushHeldOutput(held);
        held = createHeldOutput();
        exitCodes.push(value);
        checked += 1;
      }
      if (kind <= 2 && !holdWrite(held, kind, bytes)) writeAll(kind, bytes);
    });
    child.stdio[3]?.on("data", readRecord);
    child.on("close", (code, signal) => {
      const stderr = Buffer.concat(errors);
      if (isOutOfHeap || (signal === "SIGABRT" && stderr.includes("heap out of memory"))) {
        const retried = group.count === 1 ? releaseOutOfHeap(held, heldExports) : undefined;
        return resolve(retried ? checkGroup(argv, group, exitCodes, retried) : checked);
      }
      flushHeldOutput(held);
      writeAll(2, stderr);
      if (checked < group.count) exitCodes.push(code ?? EXIT_STATUS.abort);
      resolve(group.count);
    });
  });

export const checkSharedGroups = async (argv: string[], paths: readonly string[]) => {
  const exitCodes: number[] = [];
  const heapMb =
    process.getBuiltinModule("node:worker_threads").resourceLimits.maxOldGenerationSizeMb ?? 0;
  const checkFrom = async (first: number, count: number): Promise<void> => {
    if (first >= paths.length) return;
    const size = Math.min(count, paths.length - first);
    const checked = await checkGroup(argv, { first, count: size }, exitCodes);
    if (checked === 0 && size === 1) {
      const stop = new TlaHeapLimitError(heapMb);
      console.error(`${stop.name}: ${stop.message}`);
      exitCodes.push(getErrorExitCode(stop));
      return checkFrom(first + 1, paths.length);
    }
    if (checked < size) {
      console.log(
        `tla-ts checks ${basename(paths[first + checked])} alone [heap-split]: its group ran out of Node's heap`,
      );
      return checkFrom(first + checked, 1);
    }
    return checkFrom(first + size, paths.length);
  };
  await checkFrom(0, paths.length);
  return exitCodes.find((exitCode) => exitCode !== EXIT_STATUS.success) ?? EXIT_STATUS.success;
};
