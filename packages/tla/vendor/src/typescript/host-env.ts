import { listProcessKeys } from "../worker";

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
