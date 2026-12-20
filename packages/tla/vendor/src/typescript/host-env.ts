import { listProcessKeys } from "../worker";
import { foldNames } from "./spec/library";
import { getUnitsOf } from "./spec/units";

export interface HostStream {
  isTTY: boolean;
  columns: number | undefined;
  rows: number | undefined;
}

export interface HostProcess {
  execPath: string;
  platform: string;
  arch: string;
  version: string;
  cwd: string;
  env: [string, string][];
  versions: [string, string][];
  stdin: HostStream;
  stdout: HostStream;
  stderr: HostStream;
  keys: string[];
}

export interface HostNavigator {
  userAgent: string;
  platform: string;
  language: string;
}

const getHostStream = (descriptor: number, stream: NodeJS.WriteStream): HostStream => {
  const isTTY = process.getBuiltinModule("node:tty").isatty(descriptor);
  return {
    isTTY,
    columns: isTTY ? stream.columns : undefined,
    rows: isTTY ? stream.rows : undefined,
  };
};

// A Node worker's process lacks some of the main thread's methods, such as _debugProcess.
const getProcessKeys = () => {
  const mainKeys: unknown = Reflect.get(
    Object(process.getBuiltinModule("node:worker_threads").workerData),
    "mainProcessKeys",
  );
  return Array.isArray(mainKeys) ? mainKeys : listProcessKeys();
};

export const getLiveHostProcess = (): HostProcess => ({
  execPath: process.execPath,
  platform: process.platform,
  arch: process.arch,
  version: process.version,
  cwd: process.cwd(),
  env: Object.entries(process.env).flatMap((entry): [string, string][] =>
    entry[1] === undefined ? [] : [[entry[0], entry[1]]],
  ),
  versions: Object.entries(process.versions).flatMap((entry): [string, string][] =>
    entry[1] === undefined ? [] : [[entry[0], entry[1]]],
  ),
  stdin: {
    isTTY: process.getBuiltinModule("node:tty").isatty(0),
    columns: undefined,
    rows: undefined,
  },
  stdout: getHostStream(1, process.stdout),
  stderr: getHostStream(2, process.stderr),
  keys: getProcessKeys(),
});

export const getLiveHostNavigator = (): HostNavigator => ({
  userAgent: navigator.userAgent,
  platform: navigator.platform,
  language: navigator.language,
});

export const getHostProcessKeyFromHost = (host: HostProcess | undefined, entry: string): string => {
  if (host === undefined) return "none";
  return JSON.stringify({
    execPath: host.execPath,
    entry,
    platform: host.platform,
    arch: host.arch,
    version: host.version,
    cwd: host.cwd,
    versions: host.versions,
    stdin: host.stdin,
    stdout: host.stdout,
    stderr: host.stderr,
    keys: host.keys,
  });
};

export const formatHostProcessDef = (
  host: HostProcess | undefined,
  entry: string,
  name = "HostProcess",
): string => {
  if (host === undefined) return `${name}(key) == IF key = "known" THEN FALSE ELSE Empty`;
  const getPairs = (pairs: readonly [string, string][]) =>
    `<<${pairs.map((pair) => `<<${getUnitsOf(pair[0])}, ${getUnitsOf(pair[1])}>>`).join(", ")}>>`;
  const getStream = (stream: HostProcess["stdout"]) =>
    `[isTTY |-> ${stream.isTTY ? "TRUE" : "FALSE"}, columns |-> ${stream.columns ?? -1}, rows |-> ${stream.rows ?? -1}]`;
  return `${name}(key) ==
  CASE key = "known" -> TRUE
    [] key = "execPath" -> ${getUnitsOf(host.execPath)}
    [] key = "entry" -> ${getUnitsOf(entry)}
    [] key = "platform" -> ${getUnitsOf(host.platform)}
    [] key = "arch" -> ${getUnitsOf(host.arch)}
    [] key = "version" -> ${getUnitsOf(host.version)}
    [] key = "cwd" -> ${getUnitsOf(host.cwd)}
    [] key = "versions" -> ${getPairs(host.versions)}
    [] key = "env" -> ${getPairs(host.env)}
    [] key = "stdin" -> ${getStream(host.stdin)}
    [] key = "stdout" -> ${getStream(host.stdout)}
    [] key = "stderr" -> ${getStream(host.stderr)}
    [] key = "keys" -> {${host.keys.map(getUnitsOf).join(", ")}}`;
};

export const patchProgramHostProcess = (
  parts: readonly (string | number)[],
  host: HostProcess | undefined,
  entry: string,
): readonly (string | number)[] => {
  const liveHostProcess = foldNames(formatHostProcessDef(host, entry, "ProgramHostProcess"));
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (typeof part === "string" && part.startsWith("ProgramHostProcess(key) ==")) {
      if (part !== liveHostProcess) {
        const copy = parts.slice();
        copy[i] = liveHostProcess;
        return copy;
      }
      break;
    }
  }
  return parts;
};
