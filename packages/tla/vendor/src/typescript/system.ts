import ts from "@typescript/typescript6";
import {
  getLiveHostNavigator,
  getLiveHostProcess,
  type HostNavigator,
  type HostProcess,
} from "./host-env";
import { joinPath } from "./common-js";

export type { HostProcess };

interface DirectoryEntries {
  files: string[];
  directories: string[];
}

// HACK: TypeScript's types leave out matchFiles, which its system's readDirectory runs.
const matchFiles: (
  path: string,
  extensions: readonly string[] | undefined,
  excludes: readonly string[] | undefined,
  includes: readonly string[] | undefined,
  useCaseSensitiveFileNames: boolean,
  currentDirectory: string,
  depth: number | undefined,
  getFileSystemEntries: (path: string) => DirectoryEntries,
  realpath: (path: string) => string,
) => string[] = Reflect.get(ts, "matchFiles");

export const createSingleFileReadDirectory = (
  targetFile: string,
  system: ProgramSystem,
): ProgramSystem["readDirectory"] => {
  const normTarget = targetFile.replaceAll("\\", "/");
  const compareTarget = system.useCaseSensitiveFileNames ? normTarget : normTarget.toLowerCase();
  const emptyEntries: DirectoryEntries = { files: [], directories: [] };
  const getFileSystemEntries = (dirPath: string): DirectoryEntries => {
    const raw = dirPath.replaceAll("\\", "/");
    const norm = raw.length > 1 && raw.endsWith("/") ? raw.slice(0, -1) : raw;
    const compareDir = system.useCaseSensitiveFileNames ? norm : norm.toLowerCase();
    const prefix = compareDir === "/" ? "/" : `${compareDir}/`;
    if (!compareTarget.startsWith(prefix)) return emptyEntries;
    const rest = normTarget.slice(prefix.length);
    const slash = rest.indexOf("/");
    return slash === -1
      ? { files: [rest], directories: [] }
      : { files: [], directories: [rest.slice(0, slash)] };
  };
  return (rootDir, extensions, excludes, includes, depth) =>
    matchFiles(
      rootDir,
      extensions,
      excludes,
      includes,
      system.useCaseSensitiveFileNames,
      system.getCurrentDirectory(),
      depth,
      getFileSystemEntries,
      system.realpath,
    );
};

interface ParsedProject {
  project: ts.ParsedCommandLine;
  fileNames: ReadonlySet<string>;
}

export interface ProgramSystem {
  // Whether the files are the host's own, which Node's resolution finds where Node runs.
  isHost: boolean;
  useCaseSensitiveFileNames: boolean;
  fileExists: (path: string) => boolean;
  directoryExists: (path: string) => boolean;
  getDirectories: (path: string) => string[];
  readDirectory: (
    path: string,
    extensions?: readonly string[],
    excludes?: readonly string[],
    includes?: readonly string[],
    depth?: number,
  ) => string[];
  readFile: (path: string) => string | undefined;
  realpath: (path: string) => string;
  resolvePath: (path: string) => string;
  getCurrentDirectory: () => string;
  getEnvironmentVariable: (name: string) => string | undefined;
  // The process that Node gives a program it runs here, or undefined where no Node runs it.
  getProcess: () => HostProcess | undefined;
  // The navigator that Node gives a program it runs here, or undefined where no Node runs it.
  getNavigator: () => HostNavigator | undefined;
  projects: Map<string, ParsedProject>;
}

export const getHostSystem = (): ProgramSystem => {
  const system = ts.sys;
  return {
    isHost: true,
    useCaseSensitiveFileNames: system.useCaseSensitiveFileNames,
    fileExists: system.fileExists,
    directoryExists: system.directoryExists,
    getDirectories: system.getDirectories,
    readDirectory: system.readDirectory,
    readFile: (path) => system.readFile(path),
    realpath: (path) => system.realpath?.(path) ?? path,
    resolvePath: system.resolvePath,
    getCurrentDirectory: system.getCurrentDirectory,
    getEnvironmentVariable: (name) => process.env[name],
    getProcess: getLiveHostProcess,
    getNavigator: getLiveHostNavigator,
    projects: new Map(),
  };
};

interface EntryFile {
  fileName: string;
  source: string;
}

export const createMemorySystem = (
  files: ReadonlyMap<string, string>,
  entry: EntryFile,
): ProgramSystem => {
  const texts = new Map(
    [...files, [entry.fileName, entry.source] as const].map((file) => [
      joinPath("/", file[0]),
      file[1],
    ]),
  );
  const entries = new Map([["/", { files: new Set<string>(), directories: new Set<string>() }]]);
  for (const path of texts.keys()) {
    const segments = path.split("/").slice(1);
    for (let index = 0; index < segments.length; index++) {
      const segment = segments[index];

      const directory = `/${segments.slice(0, index).join("/")}`;
      const parent = entries.get(directory) ?? { files: new Set(), directories: new Set() };
      entries.set(directory, parent);
      (index === segments.length - 1 ? parent.files : parent.directories).add(segment);
    }
  }
  const resolveFromRoot = (path: string) => joinPath("/", path);
  return {
    isHost: false,
    useCaseSensitiveFileNames: true,
    fileExists: (path) => texts.has(resolveFromRoot(path)),
    directoryExists: (path) => entries.has(resolveFromRoot(path)),
    getDirectories: (path) => [...(entries.get(resolveFromRoot(path))?.directories ?? [])],
    readDirectory: (path, extensions, excludes, includes, depth) =>
      matchFiles(
        path,
        extensions,
        excludes,
        includes,
        true,
        "/",
        depth,
        (directory) => {
          const found = entries.get(resolveFromRoot(directory));
          return { files: [...(found?.files ?? [])], directories: [...(found?.directories ?? [])] };
        },
        resolveFromRoot,
      ),
    readFile: (path) => texts.get(resolveFromRoot(path)),
    realpath: resolveFromRoot,
    resolvePath: resolveFromRoot,
    getCurrentDirectory: () => "/",
    getEnvironmentVariable: (name) => (name === "NODE_ENV" ? "production" : undefined),
    getProcess: () => undefined,
    getNavigator: () => undefined,
    projects: new Map(),
  };
};
