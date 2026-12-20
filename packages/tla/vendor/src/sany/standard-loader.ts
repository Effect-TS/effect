import { TlaError } from "../errors";
import type { TlcVersion } from "../tlc/version";
import {
  CORE_STANDARD_MODULES,
  CORE_STANDARD_TOKENS,
  SANY_174_STANDARD_MODULE_NAMES,
  SANY_STANDARD_MODULE_NAMES,
  TLC_GET_ALL_LINE_COUNT,
} from "./core-modules";

export {
  CORE_STANDARD_MODULES,
  SANY_174_STANDARD_MODULE_NAMES,
  SANY_STANDARD_MODULE_NAMES,
  TLC_GET_ALL_LINE_COUNT,
};

export type SanyStandardDataModule = typeof import("./standard-data");

let loaded: SanyStandardDataModule | undefined;
let storedTokensByText: Map<string, string> | undefined;
let storedTextsByText: Map<string, string> | undefined;

export const registerSanyStandardData = (impl: SanyStandardDataModule) => {
  loaded = impl;
};

export const getSanyStandardDataSync = (): SanyStandardDataModule => {
  if (loaded !== undefined) return loaded;
  const nodeModule = globalThis.process?.getBuiltinModule?.("node:module");
  if (nodeModule !== undefined) {
    const req = nodeModule.createRequire(import.meta.url);
    for (const candidate of [
      "./sany-standard-data.js",
      "./sany-standard-data.cjs",
      "./standard-data.ts",
      "../../dist/sany-standard-data.cjs",
      "./standard-data",
    ]) {
      try {
        loaded = req(candidate) as SanyStandardDataModule;
        if (loaded !== undefined) return loaded;
      } catch {
        // Try next candidate path (ESM dist, CJS dist, or unbundled source).
      }
    }
  }
  throw new TlaError("tla-ts could not load SANY standard module data synchronously");
};

export const hasSanyStandardModule = (name: string, version: TlcVersion = "master"): boolean =>
  version === "1.7.4"
    ? SANY_174_STANDARD_MODULE_NAMES.has(name)
    : SANY_STANDARD_MODULE_NAMES.has(name);

export const getSanyStandardModuleText = (
  name: string,
  version: TlcVersion = "master",
): string | undefined => {
  if (version !== "1.7.4") {
    const core = CORE_STANDARD_MODULES.get(name);
    if (core !== undefined) return core;
    if (!SANY_STANDARD_MODULE_NAMES.has(name)) return undefined;
  } else if (!SANY_174_STANDARD_MODULE_NAMES.has(name)) {
    return undefined;
  }
  return getSanyStandardDataSync().getSanyStandardModules(version).get(name);
};

const STANDARD_HEADER_RE = /^-{4,} MODULE ([A-Za-z0-9_]+) -{4,}/;

const getNonCoreStandardModuleName = (text: string): string | undefined => {
  if (text.length < 40 || text.charCodeAt(0) !== 45) return undefined;
  const match = STANDARD_HEADER_RE.exec(text);
  if (match === null) return undefined;
  const name = match[1];
  if (!SANY_STANDARD_MODULE_NAMES.has(name) || CORE_STANDARD_MODULES.has(name)) return undefined;
  return name;
};

let coreStoredTokensByText: Map<string, string> | undefined;

export const getStoredStandardTokens = (text: string): string | undefined => {
  if (text.length < 40 || text.charCodeAt(0) !== 45) return undefined;
  if (coreStoredTokensByText === undefined) {
    coreStoredTokensByText = new Map(
      [...CORE_STANDARD_MODULES].map((entry) => [entry[1], CORE_STANDARD_TOKENS[entry[0]]]),
    );
  }
  const coreHit = coreStoredTokensByText.get(text);
  if (coreHit !== undefined) return coreHit;
  if (storedTokensByText === undefined) {
    if (getNonCoreStandardModuleName(text) === undefined) return undefined;
    const data = getSanyStandardDataSync();
    storedTokensByText = new Map(
      [...data.SANY_STANDARD_MODULES].map((entry) => [entry[1], data.STANDARD_TOKENS[entry[0]]]),
    );
  }
  return storedTokensByText.get(text);
};

export const getStoredStandardTexts = (text: string): string | undefined => {
  if (storedTextsByText === undefined) {
    if (getNonCoreStandardModuleName(text) === undefined) return undefined;
    const data = getSanyStandardDataSync();
    storedTextsByText = new Map(
      [...data.SANY_STANDARD_MODULES].map((entry) => [entry[1], data.STANDARD_TEXTS[entry[0]]]),
    );
  }
  return storedTextsByText.get(text);
};
