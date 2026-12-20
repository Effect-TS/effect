import {
  getBodyModule,
  getBuiltBody,
  getDefinitionNameTable,
  getLazyBodiesGroup,
  getLazyDefinitionList,
  getStoredBody,
  type LazyDefinitionNameTable,
} from "./lazy-body";
import {
  getArgumentName,
  getChildren,
  getOpDefBody,
  getRecursiveDeclarations,
  type AssumeProve,
  type Assumption,
  type Declaration,
  type Definition,
  type Expression,
  type FunctionDefinition,
  type Instance,
  type Module,
  type OperatorParam,
  type Proof,
  type SourceLocation,
  type SourceRange,
} from "./ast";
import type { ModuleOperator } from "./check";
import type { ModelConfig } from "./config";
import { getEntryCode, generateOperator } from "./codegen";
import { applyConfig, createScopedOverrides, type CopySource } from "./environment-config";
import type { Natives } from "./js-tla-native";
import type { FileSystem } from "./json";
import {
  createSanyError,
  createMissingModuleError,
  formatRange,
  formatSanyWarnings,
  TlaEvaluationError,
  TlaHeapBudgetError,
  TlaSyntaxError,
  TlaTypeScriptError,
  type SanyError,
} from "./errors";
import {
  bindOperatorArguments,
  bindValue,
  createBigNumberError,
  createRealNumberError,
  DeferredStartupTable,
  evaluate,
  getDefinitionClosure,
  type Builtin,
  type Context,
  type Environment,
  type Scope,
  type StartupDefinition,
  type StartupModule,
  type StartupSubstitute,
} from "./evaluate";
import {
  areModuleUnitsEnabled,
  hashString,
  loadCachedFactsImage,
  saveCachedFactsImage,
  UNIT_FORMAT_VERSION,
} from "./typescript/spec/module-unit";
import { hasShownExcept, isEvaluatedAtStartup, isImpureDefinition } from "./dependencies";
import { getIsCodeGenerationAllowed } from "./codegen";
import {
  createInstanceArguments,
  createInstantiation,
  createLocalAlias,
  createLocalArguments,
  createLocalIdentifier,
  frameSubstitutions,
  getEnabledVariableName,
  getInstanceOperator,
  getLetInstanceExpansion,
  getOperatorDefinition,
  mentionsName,
  renameLocals,
  substitutedExpressions,
  withBoundFrames,
  withInstanceParams,
  type BoundSubstitutions,
  type Substitution,
} from "./instances";
import { getModuleOverrides, type JavaOverride } from "./java-overrides";
import { extractModule } from "./parser";
import {
  collectSemanticErrors,
  compareLocations,
  CORE_SYMBOLS,
  getArity,
  getBoundNames,
  getFunctionArity,
  getInstanceBinding,
  getKeyName,
  getParamArities,
  getRecursiveCount,
  getRecursiveDefinitions,
  getTheoremGoal,
  isBefore,
  isSameRange,
  isSameSanyError,
  isTheoremDefinition,
  isUnresolved,
  KEY_SEPARATOR,
  LOCAL_RESOLUTION,
  MODULE_START,
  resolveModule,
  resolveSubstitutions,
  SUBSTITUTE_RESOLUTION,
  untracedExpressions,
  type ModuleReport,
  type ModuleSymbol,
  type ModuleUnit,
  type NestedRecursion,
  type RecursiveCount,
  type SubexpressionRecords,
  type SymbolKind,
  type Symbols,
} from "./resolve";
import { getSanyName } from "./root-key";
import { createRuntime, type ExportChecks } from "./runtime";
import { ExportTables } from "./export-tables";
import { getSanyStandardModuleText, hasSanyStandardModule } from "./sany/standard-loader";
import {
  CORE_OPERATORS,
  getJavaOverrides,
  getStandardOperators,
  getIntegersArithmetic,
  STANDARD_DEPENDENCIES,
  STANDARD_EXTENDS,
} from "./standard-modules";
import { compileEnabled, holdsComposition } from "./successors";
import { getStandardModule, getStandardRange, STANDARD_LEVELS } from "./standard-definitions";
import {
  createModuleSubexpressions,
  type Lookup,
  resolveInstanceSubexpressions,
} from "./subexpressions";
import {
  addRecursiveSections,
  checkModuleLevels,
  createLevelAnalyzer,
  getSignatureLevels,
  type InstanceCopy,
  type InstanceLevelCheck,
  type InstanceSubstitutes,
  type LetInstance,
  type LevelData,
  type OperatorLevels,
  type SectionMember,
} from "./levels";
import {
  checkPlainModule,
  type PlainContext,
  type PlainRecord,
  recordPlainModule,
  replayPlainModule,
  resolveAcceptedModule,
} from "./plain-module";
import { createInstanceChecker, type KeyedDeclaration } from "./substitution-levels";
import { formatPrompt } from "./tlc/messages";
import {
  createDefinitionFacts,
  getPackedPreparedFacts,
  type LetOwners,
  type LocalFacts,
  type PackedPreparedFacts,
  type PreparedFactsTable,
} from "./dependencies";
import { resolveSynonym } from "./tlc/jar-data";
import { createTlcOrder, type PreparedModule, type TlcOrder } from "./tlc/order";
import { isTlcInteger, type Value } from "./values";
import type { TlcVersion } from "./tlc/version";

interface EnvironmentOptions {
  source: string | Module;
  loadModule: ((name: string) => string | undefined) | undefined;
  preparedModules?: readonly PreparedModule[];
  /** The JavaScript operators of a spec compiled from TypeScript, which a TLA+ spec never loads. */
  natives?: Natives;
  // Receives the levels SANY's checks found for the definitions of each module they checked.
  onModuleLevels?: (module: Module, levels: (OperatorLevels | undefined)[]) => void;
  /** Receives each module whose definitions the plain check accepted, with what records the check. */
  onPlainModule?: (module: Module, record: () => PlainRecord) => void;
  /** The local facts of a check's definitions, which its successor workers read instead of finding them again. */
  localFacts?: LocalFacts;
  onLocalFacts?: (local: LocalFacts) => void;
  order?: TlcOrder;
  loadClass?: (name: string) => Uint8Array | undefined;
  // The modules whose operators TLC overrides in Java, as the class path's override classes name them.
  overriddenModules?: ReadonlySet<string>;
  print: (text: string) => void;
  files: FileSystem;
  seed?: bigint;
  workers?: number;
  isTool?: boolean;
  hasUserFile?: boolean;
  traceFile?: string;
  isSanyReported?: boolean;
  // Whether SANY's checks accepted the spec, whose levels a check then doesn't check again.
  isSanyAccepted?: boolean;
  onFrontEnd?: (hasWarnings: boolean) => void;
  isWarningEnabled?: boolean;
  version?: TlcVersion;
  moduleOperators?: ModuleOperator[];
  readLine?: () => string | undefined;
  printPrompt?: (text: string, code?: number) => void;
  exportChecks?: ExportChecks;
  maxHeapObjects?: number;
  systemProperties?: ReadonlyMap<string, string>;
  environmentVariables?: ReadonlyMap<string, string>;
  runtimeInvariants?: RuntimeInvariant[];
}

export interface RuntimeInvariant {
  name: string;
  module: string | undefined;
}

// V8 keeps the variables that any closure in a function captures alive with each closure, so the deferred record closes over only its arguments.
const deferPlainRecord =
  (...args: Parameters<typeof recordPlainModule>) =>
  () =>
    recordPlainModule(...args);

const RUNTIME_VARIABLES = ["TLCGet", "Trace", "CounterExample"];
export interface ResolvedModuleOperator extends ModuleOperator {
  key: string | undefined;
}

export interface Specification {
  environment: Environment;
  assumptions: Assumption[];
  instanceActions: Map<string, InstanceAction>;
  startupModules: StartupModule[];
  javaOverrides: JavaOverride[];
  moduleOperators: ResolvedModuleOperator[];
  runtimeInvariants: RuntimeInvariant[];
  rootName: string;
  linkTraceOperator: (() => ResolvedModuleOperator) | undefined;
}

export interface InstanceAction {
  name: string;
  location: SourceLocation;
  head: SourceRange | undefined;
  body: SourceRange | undefined;
}

const ANNOTATED_OVERRIDE_MODULES = new Set(["IOUtils", "Json", "TLCExt"]);

// TLC evaluates the definitions of these modules that it doesn't override, such as Bags' SubBag.
const SOURCE_STANDARD_MODULES = new Set(["Bags", "Randomization", "TLCExt"]);

// SANY level-checks an instance's substitutes with the first definition it instances, an operator before a theorem, or else with the instance itself.
const getSubstitutesCheck = (exported: Symbols) => {
  const kinds = new Set([...exported.values()].map((symbol) => symbol.kind));
  if (kinds.has("Definition") || kinds.has("Builtin")) return "Definition";
  return kinds.has("Theorem") ? "Theorem" : "Instance";
};

// SANY's SubstInNode and APSubstInNode word the error for a body they can't substitute in apart.
const SUBSTITUTION_ERRORS = [
  {
    kind: "Definition",
    message: "Substitution error, probably due to error \nin module being instantiated.",
  },
  {
    kind: "Theorem",
    message: "Substitution error, probably due to error in module being instantiated.",
  },
];

interface LazyDefinitionMapLayer {
  readonly suffix: string;
  readonly suffixLen: number;
  readonly lastChar: number;
  readonly moduleName: string;
  readonly definitions: readonly Definition[];
  readonly table: LazyDefinitionNameTable;
  deleted: Set<string> | undefined;
}

export class LayeredDefinitions implements Map<string, Definition> {
  readonly own = new Map<string, Definition>();
  private readonly lookup = new Map<string, Definition>();
  readonly layers: LazyDefinitionMapLayer[] = [];

  addLayer(
    suffix: string,
    moduleName: string,
    definitions: readonly Definition[],
    table: LazyDefinitionNameTable,
  ): LazyDefinitionMapLayer {
    const layer: LazyDefinitionMapLayer = {
      suffix,
      suffixLen: suffix.length,
      lastChar: suffix.charCodeAt(suffix.length - 1),
      moduleName,
      definitions,
      table,
      deleted: undefined,
    };
    this.layers.push(layer);
    return layer;
  }

  get size(): number {
    let total = this.own.size;
    for (let i = 0; i < this.layers.length; i++) {
      const layer = this.layers[i];
      total += layer.definitions.length - (layer.deleted?.size ?? 0);
    }
    return total;
  }

  get(key: string): Definition | undefined {
    const found = this.lookup.get(key);
    if (found !== undefined) return found;
    const layers = this.layers;
    const layerCount = layers.length;
    if (layerCount === 0) return undefined;
    const keyLen = key.length;
    if (keyLen === 0) return undefined;
    const last = key.charCodeAt(keyLen - 1);
    if (layerCount === 1) {
      const layer = layers[0];
      if (last !== layer.lastChar || keyLen <= layer.suffixLen || !key.endsWith(layer.suffix)) {
        return undefined;
      }
      const name = key.slice(0, keyLen - layer.suffixLen);
      if (layer.deleted?.has(name)) return undefined;
      const def = layer.table.get(name);
      if (def !== undefined) this.lookup.set(key, def);
      return def;
    }
    for (let i = 0; i < layerCount; i++) {
      const layer = layers[i];
      if (last === layer.lastChar && keyLen > layer.suffixLen && key.endsWith(layer.suffix)) {
        const name = key.slice(0, keyLen - layer.suffixLen);
        if (layer.deleted?.has(name)) return undefined;
        const def = layer.table.get(name);
        if (def !== undefined) this.lookup.set(key, def);
        return def;
      }
    }
    return undefined;
  }

  getArity(key: string): number | undefined {
    const found = this.lookup.get(key);
    if (found !== undefined) return found.kind === "Operator" ? found.params.length : 0;
    const layers = this.layers;
    const layerCount = layers.length;
    if (layerCount === 0) return undefined;
    const keyLen = key.length;
    if (keyLen === 0) return undefined;
    const last = key.charCodeAt(keyLen - 1);
    for (let i = 0; i < layerCount; i++) {
      const layer = layers[i];
      if (last === layer.lastChar && keyLen > layer.suffixLen && key.endsWith(layer.suffix)) {
        const name = key.slice(0, keyLen - layer.suffixLen);
        if (layer.deleted?.has(name)) return undefined;
        return layer.table.getArity(name);
      }
    }
    return undefined;
  }

  getMaterialized(key: string): Definition | undefined {
    return this.lookup.get(key);
  }

  has(key: string): boolean {
    if (this.lookup.has(key)) return true;
    const layers = this.layers;
    const layerCount = layers.length;
    if (layerCount === 0) return false;
    const keyLen = key.length;
    if (keyLen === 0) return false;
    const last = key.charCodeAt(keyLen - 1);
    if (layerCount === 1) {
      const layer = layers[0];
      if (last !== layer.lastChar || keyLen <= layer.suffixLen || !key.endsWith(layer.suffix)) {
        return false;
      }
      const name = key.slice(0, keyLen - layer.suffixLen);
      if (layer.deleted?.has(name)) return false;
      return layer.table.getIndex(name) !== -1;
    }
    for (let i = 0; i < layerCount; i++) {
      const layer = layers[i];
      if (last === layer.lastChar && keyLen > layer.suffixLen && key.endsWith(layer.suffix)) {
        const name = key.slice(0, keyLen - layer.suffixLen);
        if (layer.deleted?.has(name)) return false;
        return layer.table.getIndex(name) !== -1;
      }
    }
    return false;
  }

  forEachValue(visit: (definition: Definition) => void): void {
    for (const def of this.own.values()) visit(def);
    for (let i = 0; i < this.layers.length; i++) {
      const layer = this.layers[i];
      const defs = layer.definitions;
      const deleted = layer.deleted;
      if (deleted === undefined || deleted.size === 0) {
        for (let j = 0; j < defs.length; j++) visit(defs[j]);
      } else {
        for (let j = 0; j < defs.length; j++) {
          const def = defs[j];
          if (!deleted.has(def.name)) visit(def);
        }
      }
    }
  }

  forEachOwnAndLayers(
    visitDef: (definition: Definition) => void,
    visitLayer: (
      definitions: readonly Definition[],
      deleted: ReadonlySet<string> | undefined,
    ) => void,
  ): void {
    for (const def of this.own.values()) visitDef(def);
    for (let i = 0; i < this.layers.length; i++) {
      const layer = this.layers[i];
      visitLayer(layer.definitions, layer.deleted);
    }
  }

  forEachKeyWithPrefixInModule(
    moduleName: string,
    prefix: string,
    visit: (key: string) => void,
  ): void {
    const suffix = `@${moduleName}`;
    const minLen = prefix.length + suffix.length;
    const prefixFirst = prefix.charCodeAt(0);
    for (const key of this.own.keys()) {
      if (
        key.length >= minLen &&
        key.charCodeAt(0) === prefixFirst &&
        key.startsWith(prefix) &&
        key.endsWith(suffix)
      ) {
        visit(key);
      }
    }
    for (let i = 0; i < this.layers.length; i++) {
      const layer = this.layers[i];
      if (layer.moduleName !== moduleName) continue;
      const defs = layer.definitions;
      const deleted = layer.deleted;
      const meta = getLazyDefinitionList(defs);
      if (meta !== undefined) {
        const preModuleNodes =
          prefix === "ModuleNode" ? meta.treeNameIndex?.moduleNodeNames : undefined;
        if (preModuleNodes !== undefined) {
          for (let j = 0; j < preModuleNodes.length; j++) {
            const name = preModuleNodes[j];
            if (deleted === undefined || !deleted.has(name)) visit(`${name}${suffix}`);
          }
          const extraDefs = meta.extraDefs;
          for (let j = 0; j < extraDefs.length; j++) {
            const name = extraDefs[j].name;
            if (
              name.charCodeAt(0) === prefixFirst &&
              name.startsWith(prefix) &&
              (deleted === undefined || !deleted.has(name))
            ) {
              visit(`${name}${suffix}`);
            }
          }
          continue;
        }
        const getNameAt = meta.getNameAt;
        const len = defs.length;
        if (deleted === undefined || deleted.size === 0) {
          for (let j = 0; j < len; j++) {
            const name = getNameAt(j);
            if (name.charCodeAt(0) === prefixFirst && name.startsWith(prefix)) {
              visit(`${name}${suffix}`);
            }
          }
        } else {
          for (let j = 0; j < len; j++) {
            const name = getNameAt(j);
            if (
              name.charCodeAt(0) === prefixFirst &&
              name.startsWith(prefix) &&
              !deleted.has(name)
            ) {
              visit(`${name}${suffix}`);
            }
          }
        }
      } else if (deleted === undefined || deleted.size === 0) {
        for (let j = 0; j < defs.length; j++) {
          const name = defs[j].name;
          if (name.charCodeAt(0) === prefixFirst && name.startsWith(prefix)) {
            visit(`${name}${suffix}`);
          }
        }
      } else {
        for (let j = 0; j < defs.length; j++) {
          const name = defs[j].name;
          if (name.charCodeAt(0) === prefixFirst && name.startsWith(prefix) && !deleted.has(name)) {
            visit(`${name}${suffix}`);
          }
        }
      }
    }
  }

  set(key: string, value: Definition): this {
    const layers = this.layers;
    for (let i = 0; i < layers.length; i++) {
      const layer = layers[i];
      const suffix = layer.suffix;
      if (key.length > suffix.length && key.endsWith(suffix)) {
        const name = key.slice(0, key.length - suffix.length);
        if (layer.table.getIndex(name) !== -1) {
          (layer.deleted ??= new Set()).add(name);
        }
        break;
      }
    }
    this.own.set(key, value);
    this.lookup.set(key, value);
    return this;
  }

  getOrInsert(key: string, defaultValue: Definition): Definition {
    const existing = this.get(key);
    if (existing !== undefined) return existing;
    this.set(key, defaultValue);
    return defaultValue;
  }

  getOrInsertComputed(key: string, callback: (key: string) => Definition): Definition {
    const existing = this.get(key);
    if (existing !== undefined) return existing;
    const value = callback(key);
    this.set(key, value);
    return value;
  }

  delete(key: string): boolean {
    let removed = this.own.delete(key);
    this.lookup.delete(key);
    const layers = this.layers;
    for (let i = 0; i < layers.length; i++) {
      const layer = layers[i];
      const suffix = layer.suffix;
      if (key.length > suffix.length && key.endsWith(suffix)) {
        const name = key.slice(0, key.length - suffix.length);
        if (!layer.deleted?.has(name) && layer.table.getIndex(name) !== -1) {
          (layer.deleted ??= new Set()).add(name);
          removed = true;
        }
        break;
      }
    }
    return removed;
  }

  clear(): void {
    this.own.clear();
    this.lookup.clear();
    this.layers.length = 0;
  }

  *values(): MapIterator<Definition> {
    yield* this.own.values();
    for (let i = 0; i < this.layers.length; i++) {
      const layer = this.layers[i];
      const defs = layer.definitions;
      const deleted = layer.deleted;
      if (deleted === undefined || deleted.size === 0) {
        for (let j = 0; j < defs.length; j++) yield defs[j];
      } else {
        for (let j = 0; j < defs.length; j++) {
          const def = defs[j];
          if (!deleted.has(def.name)) yield def;
        }
      }
    }
  }

  *valuesExcludingModules(
    isExcluded: (moduleName: string) => boolean,
  ): IterableIterator<Definition> {
    yield* this.own.values();
    for (let i = 0; i < this.layers.length; i++) {
      const layer = this.layers[i];
      if (isExcluded(layer.moduleName)) continue;
      const defs = layer.definitions;
      const deleted = layer.deleted;
      if (deleted === undefined || deleted.size === 0) {
        for (let j = 0; j < defs.length; j++) yield defs[j];
      } else {
        for (let j = 0; j < defs.length; j++) {
          const def = defs[j];
          if (!deleted.has(def.name)) yield def;
        }
      }
    }
  }

  *keys(): MapIterator<string> {
    yield* this.own.keys();
    for (let i = 0; i < this.layers.length; i++) {
      const layer = this.layers[i];
      const defs = layer.definitions;
      const suffix = layer.suffix;
      const deleted = layer.deleted;
      if (deleted === undefined || deleted.size === 0) {
        for (let j = 0; j < defs.length; j++) yield `${defs[j].name}${suffix}`;
      } else {
        for (let j = 0; j < defs.length; j++) {
          const name = defs[j].name;
          if (!deleted.has(name)) yield `${name}${suffix}`;
        }
      }
    }
  }

  *entries(): MapIterator<[string, Definition]> {
    yield* this.own.entries();
    for (let i = 0; i < this.layers.length; i++) {
      const layer = this.layers[i];
      const defs = layer.definitions;
      const suffix = layer.suffix;
      const deleted = layer.deleted;
      if (deleted === undefined || deleted.size === 0) {
        for (let j = 0; j < defs.length; j++) {
          const def = defs[j];
          yield [`${def.name}${suffix}`, def];
        }
      } else {
        for (let j = 0; j < defs.length; j++) {
          const def = defs[j];
          if (!deleted.has(def.name)) yield [`${def.name}${suffix}`, def];
        }
      }
    }
  }

  [Symbol.iterator](): MapIterator<[string, Definition]> {
    return this.entries();
  }

  forEach(
    callbackfn: (value: Definition, key: string, map: Map<string, Definition>) => void,
    thisArg?: unknown,
  ): void {
    for (const [key, value] of this.entries()) {
      callbackfn.call(thisArg, value, key, this);
    }
  }

  readonly [Symbol.toStringTag] = "Map";
}

interface LazyReplacedEntry {
  readonly definitions: readonly Definition[];
  readonly index: number;
}

class LazyReplacedDefinitions implements Map<string, Definition> {
  private readonly own = new Map<string, Definition>();
  private readonly lazy = new Map<string, LazyReplacedEntry>();

  get size(): number {
    return this.own.size + this.lazy.size;
  }

  has(key: string): boolean {
    return this.own.has(key) || this.lazy.has(key);
  }

  get(key: string): Definition | undefined {
    const found = this.own.get(key);
    if (found !== undefined) return found;
    const entry = this.lazy.get(key);
    if (entry === undefined) return undefined;
    const def = entry.definitions[entry.index];
    this.lazy.delete(key);
    this.own.set(key, def);
    return def;
  }

  set(key: string, value: Definition): this {
    this.lazy.delete(key);
    this.own.set(key, value);
    return this;
  }

  setLazy(key: string, definitions: readonly Definition[], index: number): this {
    this.own.delete(key);
    this.lazy.set(key, { definitions, index });
    return this;
  }

  getOrInsert(key: string, defaultValue: Definition): Definition {
    const existing = this.get(key);
    if (existing !== undefined) return existing;
    this.set(key, defaultValue);
    return defaultValue;
  }

  getOrInsertComputed(key: string, callback: (key: string) => Definition): Definition {
    const existing = this.get(key);
    if (existing !== undefined) return existing;
    const value = callback(key);
    this.set(key, value);
    return value;
  }

  delete(key: string): boolean {
    return this.own.delete(key) || this.lazy.delete(key);
  }

  clear(): void {
    this.own.clear();
    this.lazy.clear();
  }

  *keys(): MapIterator<string> {
    yield* this.own.keys();
    yield* this.lazy.keys();
  }

  *values(): MapIterator<Definition> {
    yield* this.own.values();
    for (const [key, entry] of [...this.lazy.entries()]) {
      const def = entry.definitions[entry.index];
      this.lazy.delete(key);
      this.own.set(key, def);
      yield def;
    }
  }

  *entries(): MapIterator<[string, Definition]> {
    yield* this.own.entries();
    for (const [key, entry] of [...this.lazy.entries()]) {
      const def = entry.definitions[entry.index];
      this.lazy.delete(key);
      this.own.set(key, def);
      yield [key, def];
    }
  }

  [Symbol.iterator](): MapIterator<[string, Definition]> {
    return this.entries();
  }

  forEach(
    callbackfn: (value: Definition, key: string, map: Map<string, Definition>) => void,
    thisArg?: unknown,
  ): void {
    for (const [key, value] of this.entries()) {
      callbackfn.call(thisArg, value, key, this);
    }
  }

  readonly [Symbol.toStringTag] = "Map";
}

interface LazyDefinitionLayer {
  readonly suffix: string;
  readonly definitions: LayeredDefinitions;
  readonly mapLayer: LazyDefinitionMapLayer | undefined;
  readonly replacedDefinitions: Map<string, Definition>;
  readonly moduleDefinitions: readonly Definition[];
  readonly table: LazyDefinitionNameTable;
  readonly zeroArityDefinitions: readonly Definition[] | undefined;
  readonly zeroArityPositions: readonly number[];
  readonly getSymbol: (definition: Definition, key: string) => ModuleSymbol;
}

const isEmptySymbols = (symbols: Symbols): boolean =>
  symbols instanceof LayeredSymbols ? symbols.isEmpty() : symbols.size === 0;

const hasSymbolsAbove = (symbols: Symbols, threshold: number): boolean =>
  symbols instanceof LayeredSymbols ? symbols.hasSizeAbove(threshold) : symbols.size > threshold;

class LayeredSymbols implements Symbols {
  readonly own = new Map<string, ModuleSymbol>();
  readonly parent: Symbols | undefined;
  readonly lazy: LazyDefinitionLayer | undefined;
  readonly fallback: ReadonlyMap<string, ModuleSymbol> | undefined;
  private cachedSize: number | undefined = undefined;

  constructor(
    parent?: Symbols,
    lazy?: LazyDefinitionLayer,
    fallback?: ReadonlyMap<string, ModuleSymbol>,
  ) {
    this.parent = parent;
    this.lazy = lazy;
    this.fallback = fallback;
  }

  private hasOwnInLazy(key: string): boolean {
    const lazy = this.lazy;
    if (lazy === undefined) return false;
    const mapLayer = lazy.mapLayer;
    if (mapLayer !== undefined) {
      if (
        mapLayer.table.getIndex(key) !== -1 &&
        (mapLayer.deleted?.has(key) !== true || lazy.definitions.own.has(`${key}${lazy.suffix}`))
      ) {
        return true;
      }
      if (
        lazy.replacedDefinitions.size > 0 &&
        lazy.replacedDefinitions.has(`${key}${lazy.suffix}`)
      ) {
        return true;
      }
      return false;
    }
    const fullKey = `${key}${lazy.suffix}`;
    return lazy.definitions.has(fullKey) || lazy.replacedDefinitions.has(fullKey);
  }

  private hasInLazyOrParent(key: string): boolean {
    if (this.hasOwnInLazy(key)) return true;
    return this.parent?.has(key) === true;
  }

  getRootKey(name: string): string | undefined {
    const owned = this.own.get(name);
    if (owned !== undefined) {
      return owned.kind !== "Theorem" && !(owned.kind === "Builtin" && owned.arity > 0)
        ? owned.key
        : undefined;
    }
    if (this.lazy !== undefined && this.hasOwnInLazy(name)) {
      return `${name}${this.lazy.suffix}`;
    }
    if (this.parent !== undefined) {
      if (this.parent instanceof LayeredSymbols) {
        const inherited = this.parent.getRootKey(name);
        if (inherited !== undefined) return inherited;
        if (this.parent.has(name)) return undefined;
      } else {
        const inherited = this.parent.get(name);
        if (inherited !== undefined) {
          return inherited.kind !== "Theorem" &&
            !(inherited.kind === "Builtin" && inherited.arity > 0)
            ? inherited.key
            : undefined;
        }
      }
    }
    const fb = this.fallback?.get(name);
    if (fb !== undefined) {
      return fb.kind !== "Theorem" && !(fb.kind === "Builtin" && fb.arity > 0) ? fb.key : undefined;
    }
    return undefined;
  }

  isBuiltin(name: string): boolean {
    const owned = this.own.get(name);
    if (owned !== undefined) return owned.kind === "Builtin";
    if (this.lazy !== undefined && this.hasOwnInLazy(name)) return false;
    if (this.parent !== undefined) {
      if (this.parent instanceof LayeredSymbols) {
        if (this.parent.has(name)) return this.parent.isBuiltin(name);
      } else {
        const inherited = this.parent.get(name);
        if (inherited !== undefined) return inherited.kind === "Builtin";
      }
    }
    return this.fallback?.get(name)?.kind === "Builtin";
  }

  isTheorem(name: string): boolean {
    const owned = this.own.get(name);
    if (owned !== undefined) return owned.kind === "Theorem";
    if (this.lazy !== undefined && this.hasOwnInLazy(name)) return false;
    if (this.parent !== undefined) {
      if (this.parent instanceof LayeredSymbols) {
        if (this.parent.has(name)) return this.parent.isTheorem(name);
      } else {
        const inherited = this.parent.get(name);
        if (inherited !== undefined) return inherited.kind === "Theorem";
      }
    }
    return this.fallback?.get(name)?.kind === "Theorem";
  }

  getDefinitionArity(name: string): number | undefined {
    const owned = this.own.get(name);
    if (owned !== undefined) return owned.kind === "Definition" ? owned.arity : undefined;
    const lazy = this.lazy;
    if (lazy !== undefined && this.hasOwnInLazy(name)) {
      const mapLayer = lazy.mapLayer;
      if (mapLayer !== undefined && mapLayer.deleted?.has(name) !== true) {
        return mapLayer.table.getArity(name);
      }
      const sym = this.get(name);
      return sym?.kind === "Definition" ? sym.arity : undefined;
    }
    if (this.parent !== undefined) {
      if (this.parent instanceof LayeredSymbols) {
        if (this.parent.has(name)) return this.parent.getDefinitionArity(name);
      } else {
        const inherited = this.parent.get(name);
        if (inherited !== undefined) {
          return inherited.kind === "Definition" ? inherited.arity : undefined;
        }
      }
    }
    const fb = this.fallback?.get(name);
    return fb?.kind === "Definition" ? fb.arity : undefined;
  }

  isEmpty(): boolean {
    return (
      this.own.size === 0 &&
      (this.lazy === undefined || this.lazy.moduleDefinitions.length === 0) &&
      (this.fallback === undefined || this.fallback.size === 0) &&
      (this.parent === undefined || isEmptySymbols(this.parent))
    );
  }

  hasSizeAbove(threshold: number): boolean {
    if (this.cachedSize !== undefined) return this.cachedSize > threshold;
    if (this.own.size > threshold) return true;
    if (this.lazy !== undefined && this.lazy.moduleDefinitions.length > threshold) return true;
    let current = this.parent;
    while (current !== undefined) {
      if (current instanceof LayeredSymbols) {
        if (current.cachedSize !== undefined) {
          if (current.cachedSize > threshold) return true;
          break;
        }
        if (current.own.size > threshold) return true;
        if (current.lazy !== undefined && current.lazy.moduleDefinitions.length > threshold) {
          return true;
        }
        current = current.parent;
      } else {
        if (current.size > threshold) return true;
        break;
      }
    }
    return this.size > threshold;
  }

  get size(): number {
    if (this.cachedSize !== undefined) return this.cachedSize;
    let total = this.parent?.size ?? 0;
    const lazy = this.lazy;
    if (lazy !== undefined) {
      const defs = lazy.moduleDefinitions;
      const parent = this.parent;
      if (parent === undefined || isEmptySymbols(parent)) {
        total += defs.length;
      } else if (parent instanceof Map && parent.size < defs.length) {
        let overlap = 0;
        const table = lazy.table;
        for (const name of parent.keys()) {
          if (table.getIndex(name) !== -1) overlap++;
        }
        total += defs.length - overlap;
      } else {
        for (let index = 0; index < defs.length; index++) {
          if (!parent.has(defs[index].name)) total++;
        }
      }
    }
    const fallback = this.fallback;
    if (fallback !== undefined) {
      for (const name of fallback.keys()) {
        if (!this.hasInLazyOrParent(name)) total++;
      }
    }
    for (const name of this.own.keys()) {
      if (!this.hasInLazyOrParent(name) && fallback?.has(name) !== true) total++;
    }
    this.cachedSize = total;
    return total;
  }

  get(key: string): ModuleSymbol | undefined {
    const owned = this.own.get(key);
    if (owned !== undefined) return owned;
    const lazy = this.lazy;
    if (lazy !== undefined) {
      const mapLayer = lazy.mapLayer;
      if (mapLayer !== undefined) {
        let definition = mapLayer.table.get(key);
        if (definition !== undefined) {
          const fullKey = `${key}${lazy.suffix}`;
          if (mapLayer.deleted?.has(key)) {
            definition = lazy.definitions.own.get(fullKey) ?? lazy.replacedDefinitions.get(fullKey);
          }
          if (definition !== undefined) return lazy.getSymbol(definition, fullKey);
        } else if (lazy.replacedDefinitions.size > 0) {
          const fullKey = `${key}${lazy.suffix}`;
          const replaced = lazy.replacedDefinitions.get(fullKey);
          if (replaced !== undefined) return lazy.getSymbol(replaced, fullKey);
        }
      } else {
        const fullKey = `${key}${lazy.suffix}`;
        const definition = lazy.definitions.get(fullKey) ?? lazy.replacedDefinitions.get(fullKey);
        if (definition !== undefined) return lazy.getSymbol(definition, fullKey);
      }
    }
    const inherited = this.parent?.get(key);
    if (inherited !== undefined) return inherited;
    return this.fallback?.get(key);
  }

  getLazySimpleDefinition(
    name: string,
  ): { key: string; definitions: readonly Definition[]; index: number } | undefined {
    if (this.own.has(name)) return undefined;
    const lazy = this.lazy;
    if (lazy !== undefined) {
      const mapLayer = lazy.mapLayer;
      if (mapLayer !== undefined) {
        const index = mapLayer.table.getIndex(name);
        if (index !== -1 && mapLayer.deleted?.has(name) !== true) {
          const key = `${name}${lazy.suffix}`;
          if (!lazy.definitions.own.has(key)) {
            return { key, definitions: mapLayer.definitions, index };
          }
          return undefined;
        }
      }
    }
    return this.parent instanceof LayeredSymbols
      ? this.parent.getLazySimpleDefinition(name)
      : undefined;
  }

  has(key: string): boolean {
    if (this.own.has(key)) return true;
    const lazy = this.lazy;
    if (lazy !== undefined) {
      const mapLayer = lazy.mapLayer;
      if (mapLayer !== undefined) {
        if (
          mapLayer.table.getIndex(key) !== -1 &&
          (mapLayer.deleted?.has(key) !== true || lazy.definitions.own.has(`${key}${lazy.suffix}`))
        ) {
          return true;
        }
        if (
          lazy.replacedDefinitions.size > 0 &&
          lazy.replacedDefinitions.has(`${key}${lazy.suffix}`)
        ) {
          return true;
        }
      } else {
        const fullKey = `${key}${lazy.suffix}`;
        if (lazy.definitions.has(fullKey) || lazy.replacedDefinitions.has(fullKey)) return true;
      }
    }
    if (this.parent?.has(key) === true) return true;
    return this.fallback?.has(key) === true;
  }

  hasQualifiedKey(): boolean {
    for (const symbol of this.own.values()) {
      if (symbol.key.includes("!")) return true;
    }
    const lazy = this.lazy;
    if (lazy !== undefined) {
      if (lazy.suffix.includes("!") || lazy.table.hasBang) return true;
    }
    if (this.fallback !== undefined) {
      for (const symbol of this.fallback.values()) {
        if (symbol.key.includes("!")) return true;
      }
    }
    const parent = this.parent;
    if (parent === undefined) return false;
    if (parent instanceof LayeredSymbols) return parent.hasQualifiedKey();
    for (const symbol of parent.values()) {
      if (symbol.key.includes("!")) return true;
    }
    return false;
  }

  snapshot(): Symbols {
    const parentSnap =
      this.parent instanceof LayeredSymbols
        ? this.parent.snapshot()
        : this.parent !== undefined
          ? new Map(this.parent)
          : undefined;
    const copy = new LayeredSymbols(parentSnap, this.lazy, this.fallback);
    for (const [k, v] of this.own) copy.own.set(k, v);
    return copy;
  }

  set(key: string, value: ModuleSymbol): this {
    this.cachedSize = undefined;
    this.own.set(key, value);
    return this;
  }

  *entries(): MapIterator<[string, ModuleSymbol]> {
    const seen = new Set<string>();
    for (const entry of this.own) {
      seen.add(entry[0]);
      yield entry;
    }
    const lazy = this.lazy;
    if (lazy !== undefined) {
      const defs = lazy.moduleDefinitions;
      const suffix = lazy.suffix;
      for (let index = 0; index < defs.length; index++) {
        const definition = defs[index];
        const name = definition.name;
        if (seen.has(name)) continue;
        seen.add(name);
        yield [name, lazy.getSymbol(definition, `${name}${suffix}`)];
      }
    }
    if (this.parent !== undefined) {
      for (const entry of this.parent) {
        if (seen.has(entry[0])) continue;
        seen.add(entry[0]);
        yield entry;
      }
    }
    if (this.fallback !== undefined) {
      for (const entry of this.fallback) {
        if (seen.has(entry[0])) continue;
        seen.add(entry[0]);
        yield entry;
      }
    }
  }

  *keys(): MapIterator<string> {
    for (const [key] of this.entries()) yield key;
  }

  *values(): MapIterator<ModuleSymbol> {
    for (const [, value] of this.entries()) yield value;
  }

  [Symbol.iterator](): MapIterator<[string, ModuleSymbol]> {
    return this.entries();
  }
}

class RootKeyMap implements Pick<ReadonlyMap<string, string>, "get" | "has"> {
  private readonly visible: Symbols;
  private readonly preOverrides: Map<string, string>;
  private readonly postOverrides: Map<string, string>;

  constructor(
    visible: Symbols,
    preOverrides: Map<string, string>,
    postOverrides: Map<string, string>,
  ) {
    this.visible = visible;
    this.preOverrides = preOverrides;
    this.postOverrides = postOverrides;
  }

  get(name: string): string | undefined {
    const post = this.postOverrides.get(name);
    if (post !== undefined) return post;
    if (name !== "<=" && name !== ">=") {
      if (this.visible instanceof LayeredSymbols) {
        const rootKey = this.visible.getRootKey(name);
        if (rootKey !== undefined) return rootKey;
      } else {
        const symbol = this.visible.get(name);
        if (
          symbol !== undefined &&
          symbol.kind !== "Theorem" &&
          !(symbol.kind === "Builtin" && symbol.arity > 0)
        ) {
          return symbol.key;
        }
      }
    }
    return this.preOverrides.get(name);
  }

  has(name: string): boolean {
    return this.get(name) !== undefined;
  }
}

export interface LinkedModule {
  module: Module;
  constants: KeyedDeclaration[];
  variables: string[];
  levelConstants: Map<string, number>;
  levelVariables: Set<string>;
  variableLocations: SourceLocation[];
  declarations: KeyedDeclaration[];
  visible: Symbols;
  enclosing: Symbols;
  exported: Symbols;
  modules: Map<string, LinkedModule>;
  extended: LinkedModule[];
  recursion: NestedRecursion;
}

interface ModuleScope {
  id: string;
  isHidden: boolean;
  symbols: Symbols;
  recursiveCount: RecursiveCount;
  getDefinition: (name: string) => Definition | undefined;
  modules: Map<string, LinkedModule>;
  nested: Module[];
  errors: SanyError[];
  warnings: SanyError[];
  levelChecks: ReturnType<typeof checkModuleLevels>[];
}

// SANY looks up a function's name among its bound names, so x[x \in S] defines nothing.
const isDefining = (definition: Definition) =>
  definition.kind !== "Function" ||
  definition.isRecursive ||
  !getBoundNames(definition.bounds).includes(definition.name);

const createModuleRedefinedError = (module: Module) =>
  new TlaSyntaxError(
    `Multiply-defined module '${module.name}' at line ${module.location.line}, column ${module.location.column}`,
  );

const getModuleRedefinition = (module: Module, existing: Module): SanyError | undefined =>
  module.location.range &&
  existing.location.range && {
    location: formatRange(module.location.range),
    message: `Multiply-defined module '${module.name}': this definition or declaration conflicts \nwith the one at ${formatRange(existing.location.range)}.`,
  };

const getNodeWord = (kind: SymbolKind) =>
  ["Builtin", "Definition", "Instance", "Parameter"].includes(kind) ? "definition" : "declaration";

const getNodeClass = (kind: SymbolKind) =>
  kind === "Theorem" ? "ThmOrAssumpDefNode" : getNodeWord(kind);

const createLocalFunction = (definition: FunctionDefinition, key: string) => ({
  ...getOperatorDefinition(definition),
  name: key,
  isLocal: true,
});

const getInstanceRange = (instance: Instance): SourceRange =>
  instance.location.range ?? instance.instanceRange;

const getSubstitutionFrame = (instance: Instance): Expression => {
  const range = getInstanceRange(instance);
  return {
    kind: "Identifier",
    name: instance.name ?? instance.module,
    location: { ...range.start, range },
  };
};

const getVariableRanges = (linked: LinkedModule) =>
  new Map(linked.variables.map((name, index) => [name, linked.variableLocations[index].range]));

const getVariableIndex = (variables: string[], declared: string[]) => {
  const index = new Map(variables.map((name, position) => [name, position]));
  for (const name of new Set(declared)) index.set(getEnabledVariableName(name), index.size);
  return index;
};

const getProofInstances = (proof: Proof | undefined): Instance[] =>
  proof?.kind === "Steps"
    ? proof.steps.flatMap((step) => [
        ...(step.body.kind === "Instance" ? [step.body] : []),
        ...(step.body.kind === "Define"
          ? step.body.definitions.flatMap((definition) =>
              definition.kind === "Instance" ? [definition] : [],
            )
          : []),
        ...getProofInstances(step.proof),
      ])
    : [];

const isCodeTreesChecked = globalThis.process?.env.TLA_TS_CODE_TREES !== undefined;

// SANY keeps a bounded operator's body in its OpApplNode's args, which SpecProcessor#processConstants walks before the bounds.
const getConstantChildren = (expression: Expression): readonly Expression[] => {
  switch (expression.kind) {
    case "Forall":
    case "Exists":
    case "FunctionConstruction":
      return [expression.body, ...expression.bounds.map((bound) => bound.set)];
    case "Choose":
      return expression.set ? [expression.body, expression.set] : [expression.body];
    case "SetFilter":
      return [expression.predicate, expression.bound.set];
    default:
      return getChildren(expression);
  }
};

const getConstantOrder = (
  definitions: Definition[],
  instances: Instance[],
  recursive: Declaration[],
) =>
  [
    ...definitions.map((definition): [SourceLocation, Definition | Instance] => [
      recursive.find((declaration) => declaration.name === definition.name)?.location ??
        definition.location,
      definition,
    ]),
    ...instances.map((instance): [SourceLocation, Definition | Instance] => [
      instance.location,
      instance,
    ]),
  ]
    .toSorted((left, right) => compareLocations(left[0], right[0]))
    .map((entry) => entry[1]);

const getModuleConstantOrder = (module: Module) =>
  getConstantOrder(
    module.units.flatMap((unit) => (unit.kind === "Definition" ? [unit.definition] : [])),
    module.instances,
    getRecursiveDeclarations(module),
  );

const getModuleScope = (module: Module, enclosing: ReadonlyMap<string, Module>) =>
  new Map([...enclosing, ...module.modules.map((inner): [string, Module] => [inner.name, inner])]);

class DefinitionSymbol implements ModuleSymbol {
  readonly key: string;
  readonly arity: number;
  readonly params: number[];
  readonly kind: SymbolKind;
  readonly functionArity: number | undefined;
  private readonly location: SourceLocation;
  private cachedRange: SourceRange | undefined;
  private isRangeRead = false;

  constructor(
    key: string,
    arity: number,
    params: number[],
    kind: SymbolKind,
    functionArity: number | undefined,
    location: SourceLocation,
  ) {
    this.key = key;
    this.arity = arity;
    this.params = params;
    this.kind = kind;
    this.functionArity = functionArity;
    this.location = location;
  }

  get range(): SourceRange | undefined {
    if (!this.isRangeRead) {
      this.cachedRange = this.location.range;
      this.isRangeRead = true;
    }
    return this.cachedRange;
  }
}

export const createEnvironment = (
  config: ModelConfig,
  options: EnvironmentOptions,
): Specification => {
  const order =
    options.order ?? createTlcOrder(options.source, options.loadModule, options.preparedModules);
  const root =
    typeof options.source === "string"
      ? order.getModule(undefined, options.source)
      : options.source;
  const definitions = new LayeredDefinitions();
  // The levels of the definitions of the prepared modules that SANY's checks accepted, by key.
  const preparedLevels = new Map<string, OperatorLevels>();
  const lazyPreparedLevels = new Map<
    string,
    [levels: readonly (OperatorLevels | undefined)[], position: number]
  >();
  const preparedLevelTables = new Map<
    string,
    {
      levels: readonly (OperatorLevels | undefined)[];
      definitions: readonly Definition[];
      positions: Map<string, number> | undefined;
    }
  >();
  const getOwnPreparedLevels = (key: string): OperatorLevels | undefined => {
    const cached = preparedLevels.get(key);
    if (cached !== undefined) return cached;
    const lazy = lazyPreparedLevels.get(key);
    if (lazy !== undefined) {
      lazyPreparedLevels.delete(key);
      const levels = lazy[0][lazy[1]];
      if (levels !== undefined) preparedLevels.set(key, levels);
      return levels;
    }
    if (preparedLevelTables.size > 0) {
      const separator = key.indexOf(KEY_SEPARATOR);
      if (separator !== -1) {
        const table = preparedLevelTables.get(key.slice(separator));
        if (table !== undefined) {
          let positions = table.positions;
          if (positions === undefined) {
            positions = new Map<string, number>();
            const defs = table.definitions;
            for (let index = 0; index < defs.length; index++) {
              positions.set(defs[index].name, index);
            }
            table.positions = positions;
          }
          const position = positions.get(key.slice(0, separator));
          if (position !== undefined) {
            const levels = table.levels[position];
            if (levels !== undefined) preparedLevels.set(key, levels);
            return levels;
          }
        }
      }
    }
    return undefined;
  };
  const preparedTextModules: PreparedModule[] = [];
  const preparedValues: ReadonlyMap<Definition, Value>[] = [];
  const preparedFactPacks: PackedPreparedFacts[] = [];
  const preparedFactEntries = new Map<Definition, number>();
  const preparedFacts: PreparedFactsTable = {
    packs: preparedFactPacks,
    entries: preparedFactEntries,
  };
  const letOwners = new Set<LetOwners>();
  const narrowDefinitionSet = new Set<Definition>();
  const narrowModules = new Set<string>();
  const narrowDefinitions: Pick<ReadonlySet<Definition>, "has"> & {
    readonly hasModule: (moduleName: string) => boolean;
  } = {
    has: (definition: Definition) => {
      if (narrowDefinitionSet.has(definition)) return true;
      if (narrowModules.size === 0) return false;
      const bodyModule = getBodyModule(definition) ?? definition.location.range?.module;
      return bodyModule !== undefined && narrowModules.has(bodyModule);
    },
    hasModule: (moduleName: string) => narrowModules.has(moduleName),
  };
  const theorems = new Map<string, SourceRange>();
  const unlinkedDefinitions = new Map<string, () => void>();
  const getLinkedDefinition = (key: string) => {
    unlinkedDefinitions.get(key)?.();
    return definitions.get(key);
  };
  const parameterized = new Map<string, boolean>();
  const parameterizedSuffixes = new Set<string>();
  const parameterizedKeySuffixes = new Set<string>();
  const setParameterized = (key: string, value: boolean) => {
    parameterized.set(key, value);
    const sep = key.indexOf(KEY_SEPARATOR);
    if (sep !== -1) parameterizedKeySuffixes.add(key.slice(sep));
  };
  const isKeyParameterized = (key: string): boolean => {
    const own = parameterized.get(key);
    if (own !== undefined) return own;
    if (parameterizedSuffixes.size === 0) return false;
    const sep = key.indexOf(KEY_SEPARATOR);
    return sep !== -1 && parameterizedSuffixes.has(key.slice(sep));
  };
  const unresolvedBodyKeys = new Set<string>();
  const copySources = new Map<string, CopySource>();
  const exportedCopies = new Set<string>();
  const substitutedDefinitions = new Set<Definition>();
  const enabledSubstitutions = new WeakSet<Expression>();
  const boundSubstitutions: BoundSubstitutions = {
    lets: new WeakMap(),
    references: new WeakMap(),
    calls: new WeakMap(),
  };
  const goalOperands = new WeakMap<Expression, Expression[]>();
  const goalSelections = new WeakMap<Expression, Expression>();
  const subexpressionRecords: SubexpressionRecords = {
    selectedDefinitions: new WeakMap(),
    instanceReferences: new WeakMap(),
    instanceArguments: new WeakSet(),
    instanceOperators: new WeakSet(),
    declaredArities: new WeakMap(),
  };
  const instanceParams = new Set<OperatorParam>();
  const substitutedNames = new Set(
    config.substitutions.flatMap((substitution) =>
      substitution.module === undefined ? [substitution.name] : [],
    ),
  );
  const builtins = new Map<string, Builtin>(
    CORE_OPERATORS.map((operator) => [operator.name, operator]),
  );
  const standardExports = new Map<string, Symbols>();
  const standardSources = new Map<string, LinkedModule>();
  const replacedDefinitions = new LazyReplacedDefinitions();
  const getReplacedLevelDefinition = (key: string, name: string) =>
    getSignatureLevels(name) === undefined ? replacedDefinitions.get(key) : undefined;
  // SANY levels the source definition of an operator that a Java override replaces.
  const getParsedDefinition = (key: string, name: string) =>
    getLinkedDefinition(key) ?? getReplacedLevelDefinition(key, name);
  const getInstanceDefinition = (key: string) =>
    getLinkedDefinition(key) ??
    (isKeyParameterized(key) ? replacedDefinitions.get(key) : undefined);
  const builtinAliases = new Map<string, string>();
  const standardAliasBodies = new Set<Expression>();
  const runtime = createRuntime(config.checkDeadlock, options.seed);
  runtime.workers = options.workers ?? 1;
  runtime.isWarningEnabled = options.isWarningEnabled ?? true;
  runtime.isTool = options.isTool ?? false;
  runtime.hasUserFile = options.hasUserFile ?? false;
  runtime.version = options.version ?? "master";
  runtime.readLine = options.readLine;
  runtime.maxHeapObjects = options.maxHeapObjects;
  const exportChecks = options.exportChecks;
  if (exportChecks !== undefined) {
    const evaluateAtStartup = runtime.evaluateAtStartup;
    let checked = -1;
    runtime.evaluateAtStartup = (runStartup, name) => {
      const index = exportChecks.tables.get(name);
      if (index === undefined) return evaluateAtStartup(runStartup, name);
      const outer = checked;
      checked = index;
      exportChecks.mark(index);
      try {
        return evaluateAtStartup(runStartup, name);
      } catch (error) {
        if (error instanceof TlaHeapBudgetError) error.exportIndex ??= index;
        throw error;
      } finally {
        checked = outer;
        exportChecks.mark(outer);
      }
    };
  }
  const print = (text: string) => {
    runtime.printed++;
    options.print(text);
  };
  runtime.printPrompt =
    options.printPrompt ??
    ((text, code) => options.print(formatPrompt(runtime.isTool, text, code)));
  runtime.properties = new Map(options.systemProperties);
  const linkedModules = new Map<string, LinkedModule>();
  const checkedModules = new Map<string, LinkedModule>();
  const linkOrder: LinkedModule[] = [];
  const dependencies = new Map<string, Set<string>>();
  const loading: Set<string>[] = [];
  const linking: string[] = [];
  const usedModules = new Set<string>();

  const useModule = (name: string, used: Iterable<string>) => {
    for (const closure of [usedModules, ...loading]) {
      closure.add(name);
      for (const dependency of Array.from(used)) closure.add(dependency);
    }
  };
  let copyCount = 0;
  const createName = (name: string) => `${name}#${copyCount++}`;
  const originalNames = new Map<string, string>();
  const instanceChecks: InstanceLevelCheck[] = [];
  const semanticErrors: SanyError[] = [];
  const warnings: SanyError[] = [];
  const instanceCopies = new WeakMap<Definition, InstanceCopy>();
  const letInstances = new Map<string, LetInstance>();
  const locallyInstantiated = new Set<string>();
  const recursiveSections = new WeakMap<Definition, SectionMember[]>();
  const checkedNodes = new WeakMap<Expression, boolean>();
  const statementLevels = new Map<Expression | AssumeProve, LevelData>();
  const resolvedSubstitutions = new WeakMap<Instance, Map<string, Expression>>();
  const getInstanceKey = (instance: Instance) =>
    subexpressionRecords.instanceReferences.get(instance) ?? instance;
  const getInstanceSubstitute = (instance: Instance, name: string): Expression =>
    resolvedSubstitutions.get(getInstanceKey(instance))?.get(name) ??
    instance.substitutions.find((substitution) => substitution.name === name)?.expression ?? {
      kind: "Identifier",
      name,
      location: instance.location,
    };
  const getSubstitutedDeclarations = <Item extends Declaration>(
    instance: Instance,
    declarations: Item[],
  ) => {
    const names = [...(resolvedSubstitutions.get(getInstanceKey(instance))?.keys() ?? [])];
    const getOrder = (declaration: Item) => {
      const index = names.indexOf(declaration.name);
      return index === -1 ? names.length : index;
    };
    return declarations.toSorted((left, right) => getOrder(left) - getOrder(right));
  };
  const createInstanceCopy = (
    sourceKey: string,
    module: string,
    substitutes: InstanceSubstitutes,
  ): InstanceCopy | undefined => {
    const source = getLinkedDefinition(sourceKey);
    return source && { ...substitutes, source, module };
  };
  const getInstanceSubstitutes = (instance: Instance) => {
    const linked = checkedModules.get(instance.module);
    return (
      linked && {
        params: instance.params,
        substitutions: new Map(
          getSubstitutedDeclarations(instance, linked.declarations).map((declaration) => [
            declaration.key,
            getInstanceSubstitute(instance, declaration.name),
          ]),
        ),
      }
    );
  };
  const instanceLevels = createInstanceChecker(
    (name) => {
      const linked = checkedModules.get(name) ?? getLinkedModule(name, name);
      return {
        constants: linked.constants,
        variables: linked.variables,
        levelConstants: linked.levelConstants,
        levelVariables: linked.levelVariables,
        // SANY starts an inner module's Context empty, so it reads the enclosing module's symbols through the symbol table alone.
        getDefinitions: () => [
          ...new Set(
            [...linked.visible].flatMap((entry) =>
              entry[1].kind === "Theorem" ||
              (linked.enclosing.has(entry[0]) && !linked.exported.has(entry[0])) ||
              (builtinAliases.has(entry[1].key) && unlinkedDefinitions.has(entry[1].key))
                ? []
                : (getParsedDefinition(entry[1].key, entry[0]) ?? []),
            ),
          ),
        ],
        assumptions: linked.module.assumptions.map((assumption) => assumption.expression),
        theorems: linked.module.theorems,
        instances: linked.module.instances,
        uses: linked.module.uses,
        extended: linked.extended.map((extended) => extended.module.name),
        getDefinition: (symbol) =>
          getParsedDefinition(linked.visible.get(symbol)?.key ?? symbol, symbol),
        getQualifiedName: (symbol) => qualifiedNames.get(linked.visible.get(symbol)?.key ?? symbol),
      };
    },
    {
      getCopy: (definition) => instanceCopies.get(definition),
      getSelectedDefinition: (expression) =>
        subexpressionRecords.selectedDefinitions.get(expression),
      getOriginalName: (name) => originalNames.get(name),
      getLetInstance: (instance) =>
        instance.location.range && letInstances.get(formatRange(instance.location.range)),
      checkInstantiation: (instance, instancer, scope) => {
        const linked = checkedModules.get(instance.module);
        if (!linked) return [];
        return instanceLevels.checkInstance({
          module: instance.module,
          instancer,
          scope,
          substitutions: new Map(
            getSubstitutedDeclarations(instance, linked.declarations).map((declaration) => [
              declaration.name,
              getInstanceSubstitute(instance, declaration.name),
            ]),
          ),
          location: instance.location,
        });
      },
      getInstanceDefinitions: (instance) => {
        const linked = checkedModules.get(instance.module);
        const substitutes = getInstanceSubstitutes(instance);
        if (!linked || !substitutes) return [];
        return [...linked.exported].flatMap((entry) => {
          const copy =
            entry[1].kind === "Definition" || entry[1].kind === "Theorem"
              ? createInstanceCopy(entry[1].key, instance.module, substitutes)
              : undefined;
          if (!copy) return [];
          const definition = {
            ...withInstanceParams(copy.source, instance.params),
            name: instance.name === undefined ? entry[0] : `${instance.name}!${entry[0]}`,
          };
          instanceCopies.set(definition, copy);
          return [definition];
        });
      },
      getSubstitutes: getInstanceSubstitutes,
    },
    recursiveSections,
    goalSelections,
  );
  const instanceActions = new Map<string, InstanceAction>();
  const instanceNames = new Map<string, string>();
  const qualifiedNames = new Map<string, string>();

  const addStandardModule = (name: string): Symbols | undefined => {
    const cached = standardExports.get(name);
    if (cached) return cached;
    const operators = getStandardOperators(name, print, runtime, options.files);
    if (!operators) return undefined;
    for (const dependency of STANDARD_DEPENDENCIES.get(name) ?? []) addStandardModule(dependency);
    const exported: Symbols = new Map();
    for (const extended of STANDARD_EXTENDS.get(name) ?? [])
      for (const [symbolName, symbol] of addStandardModule(extended) ?? [])
        exported.set(symbolName, symbol);
    for (const operator of operators) {
      builtins.set(operator.name, operator);
      exported.set(operator.name, {
        key: operator.name,
        arity: operator.arity,
        params: STANDARD_LEVELS.get(operator.name)?.formals.map((formal) => formal.arity),
        kind: "Definition",
        range:
          getStandardRange(name, operator.name, runtime.version) ??
          exported.get(operator.name)?.range,
      });
    }
    standardExports.set(name, exported);
    return exported;
  };

  const getStandardSymbols = (name: string) => {
    const innerDependencies = STANDARD_DEPENDENCIES.get(name) ?? [];
    if (
      SOURCE_STANDARD_MODULES.has(name) ||
      [name, ...innerDependencies].some(
        (module) =>
          order.getPreparedModule(module) !== undefined ||
          order.getLoadedSource(module) !== undefined,
      )
    )
      return undefined;
    const symbols = addStandardModule(name);
    if (symbols) useModule(name, innerDependencies);
    if (symbols && innerDependencies.includes("Integers")) addStandardModule("Integers");
    return symbols;
  };

  const rejectLiterals = (
    expressions: readonly Expression[],
    scope: ReadonlyMap<string, Module>,
  ): void => {
    for (const expression of expressions) {
      if (expression.kind === "Decimal") throw createRealNumberError(expression);
      if (expression.kind === "Number" && !isTlcInteger(expression.value)) {
        throw createBigNumberError(expression);
      }
      if (expression.kind !== "Let") {
        rejectLiterals(getConstantChildren(expression), scope);
        continue;
      }
      rejectDefinitionLiterals(
        getConstantOrder(
          expression.definitions,
          expression.instances ?? [],
          expression.recursive ?? [],
        ),
        scope,
        false,
      );
      rejectLiterals([expression.body], scope);
    }
  };
  const rejectDefinitionLiterals = (
    units: (Definition | Instance)[],
    scope: ReadonlyMap<string, Module>,
    isInstanced: boolean,
  ): void => {
    for (const unit of units) {
      if (isInstanced && unit.isLocal) continue;
      if (unit.kind !== "Instance") {
        rejectLiterals([getOpDefBody(unit)], scope);
        continue;
      }
      if (!order.hasInstancedDefinition(unit.module)) continue;
      rejectLiterals(
        unit.substitutions.map((substitution) => substitution.expression),
        scope,
      );
      const instanced = scope.get(unit.module);
      if (instanced) rejectInstancedLiterals(instanced, scope);
    }
  };
  const rejectInstancedLiterals = (
    module: Module,
    enclosing: ReadonlyMap<string, Module>,
  ): void => {
    const scope = getModuleScope(module, enclosing);
    for (const name of module.extends) {
      const extended = enclosing.get(name);
      if (extended) rejectInstancedLiterals(extended, enclosing);
    }
    rejectDefinitionLiterals(getModuleConstantOrder(module), scope, true);
  };
  // The definitions of each prepared module whose literals a compile found TLC's integers in.
  const checkedLiterals = new Map<Module, ReadonlySet<Definition>>();
  const storedLiteralsChecked = new Set<Module>();
  const rejectModuleLiterals = (module: Module, enclosing: ReadonlyMap<string, Module>): void => {
    const scope = getModuleScope(module, enclosing);
    const checked = checkedLiterals.get(module);
    const isAllStoredChecked = storedLiteralsChecked.has(module);
    if (isAllStoredChecked) {
      const uncheckedDefs: Definition[] = [];
      const lazyMeta = getLazyDefinitionList(module.definitions);
      const units = lazyMeta !== undefined ? lazyMeta.extraUnits : module.units;
      for (let i = 0; i < units.length; i++) {
        const unit = units[i];
        if (
          unit.kind === "Definition" &&
          (unit.definition.kind !== "Operator" || getStoredBody(unit.definition) === undefined) &&
          checked?.has(unit.definition) !== true
        ) {
          uncheckedDefs.push(unit.definition);
        }
      }
      if (uncheckedDefs.length > 0 || module.instances.length > 0) {
        rejectDefinitionLiterals(
          getConstantOrder(uncheckedDefs, module.instances, getRecursiveDeclarations(module)),
          scope,
          false,
        );
      }
    } else {
      rejectDefinitionLiterals(
        getModuleConstantOrder(module).filter(
          (unit) => unit.kind === "Instance" || checked?.has(unit) !== true,
        ),
        scope,
        false,
      );
    }
    for (const inner of module.modules) rejectModuleLiterals(inner, scope);
    rejectLiterals(
      [
        ...module.assumptions.map((assumption) => assumption.expression),
        ...module.theorems.flatMap((theorem) =>
          theorem.statement.kind === "AssumeProve" ? [] : [theorem.statement],
        ),
      ],
      scope,
    );
  };
  const uncheckedModules: Module[] = [];

  const acceptedModules = new Set<Module>();
  const loadModule = (name: string, importer: string) => {
    const prepared = order.getPreparedModule(name);
    if (prepared?.levels && runtime.version === "master") {
      acceptedModules.add(prepared.module);
      return prepared.module;
    }
    // A prepared module that SANY's checks didn't accept links as a module read from its text does.
    if (prepared !== undefined) {
      if (!isCodeTreesChecked) {
        if (prepared.checkedLiterals !== undefined) {
          checkedLiterals.set(prepared.module, prepared.checkedLiterals);
        }
        if (prepared.isStoredLiteralsChecked === true) {
          storedLiteralsChecked.add(prepared.module);
        }
      }
      return prepared.module;
    }
    const source =
      order.getLoadedSource(name) ??
      getSanyStandardModuleText(name, runtime.version) ??
      (typeof options.source === "string" ? extractModule(options.source, name) : undefined);
    if (source === undefined) throw createMissingModuleError(name, importer);
    const module = order.parseFile(source, name);
    if (module.name !== name) {
      throw createSanyError(
        [
          {
            location: "Unknown location",
            message: `File name '${name}' does not match the name '${module.name}' of the top level module it contains.`,
          },
        ],
        { isFatal: true },
      );
    }
    return module;
  };

  const linkTopLevel = (parsed: Module, isHidden = false) => {
    const cycleStart = linking.indexOf(parsed.name);
    if (cycleStart !== -1) {
      const cycle = [...linking.slice(cycleStart), parsed.name].map((name) => `${name}.tla`);
      throw new TlaSyntaxError(
        `Circular dependency among .tla files; dependency cycle is: ${cycle.join(" --> ")}`,
      );
    }
    const closure = new Set<string>();
    const nested: Module[] = [];
    const errors: SanyError[] = [];
    const levelChecks: ReturnType<typeof checkModuleLevels>[] = [];
    linking.push(parsed.name);
    loading.push(closure);
    const linked = linkModule(parsed, {
      id: parsed.name,
      isHidden,
      symbols: new Map(),
      recursiveCount: { declarations: [], closed: 0 },
      getDefinition: () => undefined,
      modules: new Map(),
      nested,
      errors,
      warnings,
      levelChecks,
    });
    loading.pop();
    linking.pop();
    if (!acceptedModules.has(parsed)) uncheckedModules.push(parsed);
    const duplicate = nested.find((module) => closure.has(module.name));
    const loaded =
      duplicate &&
      (linkedModules.get(duplicate.name)?.module ?? loadModule(duplicate.name, parsed.name));
    const redefinition = loaded && getModuleRedefinition(duplicate, loaded);
    if (duplicate && !redefinition) throw createModuleRedefinedError(duplicate);
    for (const error of [...errors, ...(redefinition ? [redefinition] : [])]) {
      if (!semanticErrors.some((other) => isSameSanyError(other, error))) {
        semanticErrors.push(error);
      }
    }
    // SANY's Errors#addMessage drops a message it already has, such as an instantiated body's.
    if (!isHidden && semanticErrors.length === 0) {
      semanticErrors.push(
        ...[
          ...collectSemanticErrors(
            levelChecks.flatMap((check) => check.sections),
            warnings,
          ),
          ...levelChecks.flatMap((check) => check.check(check !== levelChecks.at(-1))),
        ]
          .filter(
            (error, index, all) =>
              all.findIndex((other) => isSameSanyError(other, error)) === index,
          )
          .map((error) => ({ location: error.location, message: error.message })),
      );
      if (semanticErrors.length === 0) {
        for (const check of levelChecks) options.onModuleLevels?.(check.module, check.levels);
      }
    }
    if (linking.length === 0 && semanticErrors.length > 0) {
      throw createSanyError(semanticErrors, { warnings });
    }
    if (linking.length === 0) {
      for (const module of uncheckedModules.splice(0)) rejectModuleLiterals(module, new Map());
    }
    return { linked, closure };
  };

  const getLinkedModule = (name: string, importer: string): LinkedModule => {
    const cached = linkedModules.get(name);
    if (cached) {
      useModule(name, dependencies.get(name) ?? []);
      return cached;
    }
    const top = linkSource(name, importer, false);
    linkedModules.set(name, top.linked);
    dependencies.set(name, top.closure);
    useModule(name, top.closure);
    return top.linked;
  };

  const overrideWithJava = (name: string, linked: LinkedModule) => {
    const evaluateReplaced = (operator: string, args: Value[], context: Context | undefined) => {
      const definition = replacedDefinitions.get(linked.visible.get(operator)?.key ?? operator);
      const expressions = args.flatMap((argument) =>
        typeof argument === "object" && argument.kind === "Operator" && argument.expression
          ? [argument.expression]
          : [],
      );
      if (definition?.kind !== "Operator" || !context || args.length !== definition.params.length) {
        throw new TlaEvaluationError(`No definition of ${operator} to fall back to`);
      }
      return evaluate(definition.body, {
        environment: context.environment,
        scope:
          expressions.length === args.length
            ? bindOperatorArguments(getDefinitionClosure(definition), expressions, context)
            : definition.params.reduce<Scope | undefined>((scope, param, index) => {
                const argument = args[index];
                return typeof argument === "object" && argument.kind === "Operator"
                  ? {
                      name: param.name,
                      binding: { kind: "Operator", operator: argument },
                      parent: scope,
                    }
                  : bindValue(scope, param.name, argument);
              }, undefined),
        state: context.state,
        next: context.next,
        isKeepLazy: context.isKeepLazy,
        isPrimed: context.isPrimed,
      });
    };
    const isAnnotated =
      ANNOTATED_OVERRIDE_MODULES.has(name) || options.overriddenModules?.has(name) === true;
    let definitionNames: readonly string[];
    if (options.natives === undefined || name !== "ProgramCode") {
      definitionNames = [];
    } else {
      const modDefs = linked.module.definitions;
      const lazyMeta = getLazyDefinitionList(modDefs);
      if (lazyMeta !== undefined) {
        const preCPrefix = lazyMeta.treeNameIndex?.cPrefixNames;
        if (preCPrefix !== undefined) {
          const names: string[] = [];
          for (let index = 0; index < preCPrefix.length; index++) names.push(preCPrefix[index]);
          const extraDefs = lazyMeta.extraDefs;
          for (let index = 0; index < extraDefs.length; index++) {
            const defName = extraDefs[index].name;
            if (defName.charCodeAt(0) === 67) names.push(defName);
          }
          definitionNames = names;
        } else {
          const getNameAt = lazyMeta.getNameAt;
          const len = modDefs.length;
          const names: string[] = [];
          for (let index = 0; index < len; index++) {
            const defName = getNameAt(index);
            if (defName.charCodeAt(0) === 67) names.push(defName);
          }
          definitionNames = names;
        }
      } else {
        definitionNames = modDefs.map((definition) => definition.name);
      }
    }
    const lazyVisible =
      !isAnnotated && linked.visible instanceof LayeredSymbols ? linked.visible : undefined;
    for (const operator of getJavaOverrides(
      name,
      print,
      runtime,
      options.files,
      evaluateReplaced,
      () => order.getDeclarationOrder("variable"),
      options.overriddenModules,
      options.environmentVariables ?? new Map(),
      definitionNames,
      options.natives,
    ) ?? []) {
      if (lazyVisible !== undefined) {
        const lazyDef = lazyVisible.getLazySimpleDefinition(operator.name);
        if (lazyDef !== undefined) {
          replacedDefinitions.setLazy(lazyDef.key, lazyDef.definitions, lazyDef.index);
          builtins.set(lazyDef.key, operator);
          definitions.delete(lazyDef.key);
          continue;
        }
      }
      const symbol = linked.visible.get(operator.name);
      if (symbol?.kind !== "Definition") continue;
      if (symbol.arity !== operator.arity && isAnnotated) continue;
      const definition = definitions.get(symbol.key);
      if (definition) replacedDefinitions.set(symbol.key, definition);
      builtins.set(symbol.key, operator);
      definitions.delete(symbol.key);
    }
  };

  const linkSource = (name: string, importer: string, isHidden: boolean) => {
    const top = linkTopLevel(loadModule(name, importer), isHidden);
    overrideWithJava(name, top.linked);
    return top;
  };

  const getStandardSource = (name: string) => {
    const cached = standardSources.get(name);
    if (cached) return cached;
    const linked = linkSource(name, name, true).linked;
    standardSources.set(name, linked);
    return linked;
  };

  const getStandardDefinition = (builtin: string) => {
    const source = getStandardModule(builtin);
    const key =
      source !== undefined && hasSanyStandardModule(source, runtime.version)
        ? getStandardSource(source).visible.get(builtin)?.key
        : builtin;
    return key === undefined ? undefined : replacedDefinitions.get(key);
  };

  const createStandardAlias = (
    name: string,
    key: string,
    params: OperatorParam[],
    forwarded: OperatorParam[],
    instance: Instance,
  ) => {
    // Deviation from TLC: Tool#evalImplLetInKind binds a 0-arity LET definition to a LazyValue of its body, so a LET instance's copy of a 0-arity override runs SANY's placeholder body, such as Nat == {}, where the alias forwards to the Java override.
    const alias = {
      ...createLocalAlias(name, key, params, forwarded, instance.location),
      head: instance.head,
    };
    standardAliasBodies.add(alias.body);
    const standardDefinition = builtins.has(key) ? getStandardDefinition(key) : undefined;
    return standardDefinition ? { ...alias, standardDefinition } : alias;
  };

  // SANY substitutes for, arity-checks and reports missing an instanced module's declarations in its symbol table's hash order.
  const getSymbolTableOrdered = (module: string, declarations: KeyedDeclaration[]) => {
    const names = order.getInstanceDeclarations(module);
    return declarations.toSorted(
      (left, right) => names.indexOf(left.name) - names.indexOf(right.name),
    );
  };

  // SANY adds an instanced module's definitions, then its theorems, in its symbol table's hash order.
  const getSymbolTableSymbols = (instance: Instance, symbols: Symbols) => {
    const indexes = new Map<string, number>();
    for (const [index, name] of order.getInstanceDefinitions(instance.module).entries()) {
      if (!indexes.has(name)) indexes.set(name, index);
    }
    const prefixLength = instance.name === undefined ? 0 : instance.name.length + 1;
    const getIndex = (name: string) => indexes.get(resolveSynonym(name.slice(prefixLength))) ?? -1;
    return new Map([...symbols].toSorted((left, right) => getIndex(left[0]) - getIndex(right[0])));
  };

  // SANY infers a substitution for each declaration the instancing module resolves, in the order of the instanced module's symbol table, and appends the others.
  const setFrameSubstitutions = (
    frame: Expression,
    module: string,
    replacements: Map<string, Expression>,
    isInferred: (name: string) => boolean,
  ) => {
    const byName = new Map(
      [...replacements].map((entry): [string, Substitution] => [
        entry[0],
        { frame, replacement: entry[1] },
      ]),
    );
    for (const substitution of byName.values())
      substitutedExpressions.set(substitution.replacement, substitution);
    frameSubstitutions.set(frame, () => {
      const inferred = order
        .getInstanceDeclarations(module)
        .filter((name) => byName.has(name) && isInferred(name));
      return [
        ...inferred.flatMap((name) => byName.get(name) ?? []),
        ...[...byName].flatMap((entry) => (inferred.includes(entry[0]) ? [] : [entry[1]])),
      ];
    });
  };

  // SANY substitutes into the bodies of a module with parameters, or of any module a named instance substitutes for.
  const isSubstituted = (
    instance: Instance,
    linked: LinkedModule,
    substitutionCount: number,
    key: string,
  ) =>
    instance.name === undefined
      ? linked.declarations.length > 0 && isKeyParameterized(key)
      : substitutionCount > 0;

  const getSubstitutionErrors = (
    instance: Instance,
    linked: LinkedModule,
    substitutionCount: number,
  ) => {
    const range = instance.location.range;
    if (!range) return [];
    const failed = [...linked.exported.values()].filter(
      (symbol) =>
        unresolvedBodyKeys.has(symbol.key) &&
        isSubstituted(instance, linked, substitutionCount, symbol.key),
    );
    return SUBSTITUTION_ERRORS.filter((error) =>
      failed.some((symbol) => symbol.kind === error.kind),
    ).map((error) => ({ location: formatRange(range), message: error.message }));
  };

  const instantiate = (
    instance: Instance,
    module: Module,
    unit: ModuleUnit,
    isParameterFree: boolean,
    nested: LinkedModule | undefined,
    resolved: Symbols,
  ): Symbols => {
    const standardSymbols = nested ? undefined : getStandardSymbols(instance.module);
    if (standardSymbols) {
      resolveSubstitutions(instance, [], resolved, module.name, unit);
      return getStandardInstanceSymbols(instance, standardSymbols, (symbol, name) =>
        addOwnArgumentsAlias(symbol, name, instance.params, module.name, instance),
      );
    }
    const linked = nested ?? getLinkedModule(instance.module, module.name);
    const declarations = linked.declarations;
    const suffix = `#${copyCount++}`;
    const renamed = new Map(instance.params.map((param) => [param.name, `${param.name}${suffix}`]));
    const substitutions = resolveSubstitutions(
      resolveInstanceSubexpressions(
        instance,
        (name) =>
          module.definitions.find((definition) => definition.name === name) ??
          getLinkedDefinition(resolved.get(name)?.key ?? name),
        subexpressionRecords,
      ),
      getSymbolTableOrdered(instance.module, declarations),
      resolved,
      module.name,
      unit,
    );
    resolvedSubstitutions.set(getInstanceKey(instance), substitutions);
    unit.reports.push({
      location: instance.location,
      errors: getSubstitutionErrors(instance, linked, substitutions.size),
      warnings: [],
    });
    const params = instance.params.map((param) => ({ ...param, name: `${param.name}${suffix}` }));
    for (const param of params) instanceParams.add(param);
    const replacements = new Map(
      [...substitutions].map((entry) => [entry[0], renameLocals(entry[1], renamed)]),
    );
    const substitutes = {
      params,
      substitutions: new Map(
        getSubstitutedDeclarations(instance, declarations).flatMap(
          (declaration): [string, Expression][] => {
            const replacement = replacements.get(declaration.name);
            return replacement ? [[declaration.key, replacement]] : [];
          },
        ),
      ),
    };
    instanceChecks.push({
      location: instance.location,
      check: () =>
        instanceLevels.checkInstance({
          module: instance.module,
          instancer: module.name,
          scope: new Map(),
          substitutions,
          location: instance.location,
        }),
      substitutes,
      substitutesCheck: getSubstitutesCheck(linked.exported),
    });
    const frame = declarations.length > 0 ? getSubstitutionFrame(instance) : undefined;
    if (frame) {
      setFrameSubstitutions(
        frame,
        instance.module,
        replacements,
        (name) =>
          substitutions.get(name)?.location === instance.location ||
          instance.params.some((param) => param.name === name) ||
          resolved.has(name),
      );
    }
    const instantiation = createInstantiation({
      params,
      substitutions: substitutes.substitutions,
      identitySubstitutions: new Set(
        linked.constants.flatMap((constant) => {
          const replacement = substitutes.substitutions.get(constant.key);
          return replacement?.kind === "Identifier" && replacement.name === constant.key
            ? [constant.key]
            : [];
        }),
      ),
      substitutedVariables: new Set(
        linked.variables.filter((name) => {
          const replacement = substitutions.get(name);
          return !(
            replacement?.kind === "Identifier" &&
            replacement.name === name &&
            resolved.get(name)?.kind === "Variable"
          );
        }),
      ),
      variableRanges: getVariableRanges(linked),
      enabledSubstitutions,
      boundSubstitutions,
      instanceArguments: subexpressionRecords.instanceArguments,
      instanceOperators: subexpressionRecords.instanceOperators,
      getDefinition: getInstanceDefinition,
      getOuterDefinition: (key) =>
        module.definitions.find((definition) => unit.getKey(definition) === key),
      isSubstitutedConstant: (key) => {
        const name = getKeyName(key);
        const symbol = resolved.get(name);
        return (
          symbol?.kind === "Constant" &&
          symbol.arity === 0 &&
          symbol.key === key &&
          substitutedNames.has(name)
        );
      },
      isParameterized: isKeyParameterized,
      addDefinition: (source, name, isExported, getCopy, create, reservedKey) => {
        const key = reservedKey ?? createName(`${name}@${module.name}`);
        const created = create(key);
        const definition =
          instance.name !== undefined && declarations.length === 0 && created.kind === "Operator"
            ? { ...created, head: instance.head }
            : created;
        definitions.set(key, definition);
        if (theorems.has(source)) theorems.set(key, getInstanceRange(instance));
        const copy = createInstanceCopy(source, instance.module, substitutes);
        if (copy) instanceCopies.set(definition, copy);
        if (declarations.length > 0) substitutedDefinitions.add(definition);
        if (instance.name !== undefined) {
          instanceNames.set(key, `${instance.name}!${instanceNames.get(source) ?? name}`);
        }
        setParameterized(key, !isParameterFree);
        copySources.set(key, {
          source,
          prefix: instance.params.length,
          getCopy,
          letCopies: undefined,
        });
        if (isExported) exportedCopies.add(key);
        return key;
      },
      createName,
      originalNames,
      frame,
    });
    const setInstanceNames = (copy: string, name: string) => {
      if (declarations.length > 0) {
        instanceActions.set(copy, {
          name,
          location: instance.location,
          head: instance.head ?? instance.instanceRange,
          body: frame?.location.range,
        });
      }
      if (instance.name !== undefined) qualifiedNames.set(copy, name);
    };
    const addAliasCopy = (key: string) => {
      const copy = createName(`${key}@${module.name}`);
      setParameterized(copy, !isParameterFree);
      unlinkedDefinitions.set(copy, () => {
        unlinkedDefinitions.delete(copy);
        instantiation.getQualifiedKey(key, copy);
      });
      return copy;
    };
    return getInstanceSymbols(instance, linked.exported, declarations, (symbol, name) => {
      const key = symbol.key;
      if (
        symbol.goal?.statement.kind === "AssumeProve" &&
        (instance.name !== undefined || isKeyParameterized(key))
      ) {
        const theoremKey = createName(key);
        setParameterized(theoremKey, !isParameterFree);
        unlinkedDefinitions.set(theoremKey, () => {
          unlinkedDefinitions.delete(theoremKey);
          if (instance.name === undefined) instantiation.getKey(key, theoremKey);
          else instantiation.getQualifiedKey(key, theoremKey);
          setInstanceNames(theoremKey, name);
        });
        return theoremKey;
      }
      const copy =
        instance.name === undefined
          ? instance.isLocal && symbol.arity === 0 && definitions.has(key)
            ? instantiation.getLocalKey(key)
            : instantiation.getKey(key)
          : builtins.has(key) && !definitions.has(key)
            ? addOwnArgumentsAlias(symbol, name, params, module.name, instance, {
                ...substitutes,
                module: instance.module,
              })
            : builtinAliases.has(key)
              ? addAliasCopy(key)
              : instantiation.getQualifiedKey(key);
      if (copy !== key) setInstanceNames(copy, name);
      if (
        unresolvedBodyKeys.has(key) &&
        !isSubstituted(instance, linked, substitutions.size, key)
      ) {
        unresolvedBodyKeys.add(copy);
      }
      return copy;
    });
  };

  const getStandardInstanceSymbols = (
    instance: Instance,
    standardSymbols: Symbols,
    getKey: (symbol: ModuleSymbol, name: string) => string,
  ): Symbols =>
    instance.name === undefined
      ? standardSymbols
      : getInstanceSymbols(instance, standardSymbols, [], getKey);

  const getInstanceSymbols = (
    instance: Instance,
    exported: Symbols,
    declarations: Declaration[],
    getKey: (symbol: ModuleSymbol, name: string) => string,
  ): Symbols => {
    const declared = new Set(declarations.map((declaration) => declaration.name));
    return new Map(
      [...exported]
        .filter(
          (entry) =>
            !declared.has(entry[0]) &&
            (instance.name !== undefined ||
              (entry[1].kind !== "Instance" &&
                // SANY reuses a theorem that a module with parameters got from one without, but never adds its name.
                (instance.isLocal ||
                  declarations.length === 0 ||
                  entry[1].kind !== "Theorem" ||
                  isKeyParameterized(entry[1].key)))),
        )
        .map((entry): [string, ModuleSymbol] => {
          const isInnerSubstituted =
            entry[1].isSubstituted === true ||
            (entry[1].kind === "Theorem" &&
              declarations.length > 0 &&
              (instance.name !== undefined || isKeyParameterized(entry[1].key)));
          const copiedArity = entry[1].params?.length ?? entry[1].arity;
          if (instance.name === undefined) {
            return [
              entry[0],
              {
                key: getKey(entry[1], entry[0]),
                arity:
                  instance.isLocal || isKeyParameterized(entry[1].key)
                    ? copiedArity
                    : entry[1].arity,
                params: entry[1].params,
                kind: entry[1].kind,
                range:
                  instance.isLocal || isKeyParameterized(entry[1].key)
                    ? instance.location.range
                    : entry[1].range,
                // SANY copies what a LOCAL INSTANCE imports to the instance, but a copy from a module without parameters keeps the original's location.
                sourceRange:
                  entry[1].sourceRange ??
                  (instance.isLocal && !isKeyParameterized(entry[1].key)
                    ? entry[1].range
                    : undefined),
                functionArity: isKeyParameterized(entry[1].key)
                  ? undefined
                  : entry[1].functionArity,
                goal: entry[1].goal,
                isSubstituted: isInnerSubstituted,
                isCopiedTheorem:
                  entry[1].kind === "Theorem" &&
                  (instance.isLocal || isKeyParameterized(entry[1].key)),
              },
            ];
          }
          const qualified = `${instance.name}!${entry[0]}`;
          return [
            qualified,
            {
              key: entry[1].kind === "Instance" ? qualified : getKey(entry[1], qualified),
              arity: copiedArity + instance.params.length,
              params: entry[1].params && [
                ...instance.params.map((param) => param.arity),
                ...entry[1].params,
              ],
              kind: entry[1].kind,
              range: instance.location.range,
              sourceRange:
                entry[1].sourceRange ??
                (isKeyParameterized(entry[1].key) ? undefined : entry[1].range),
              functionArity: declarations.length > 0 ? undefined : entry[1].functionArity,
              goal: entry[1].goal,
              isSubstituted: isInnerSubstituted,
              isCopiedTheorem: entry[1].kind === "Theorem",
            },
          ];
        }),
    );
  };

  const createArgumentParams = (arity: number, params: number[] | undefined) =>
    Array.from({ length: arity }, (_value, index) => ({
      name: getArgumentName(index),
      arity: params?.[index] ?? 0,
    }));

  // Deviation from TLC: TLC applies a Java override to the arguments of an instance with parameters too, which fails.
  const addOwnArgumentsAlias = (
    symbol: ModuleSymbol,
    name: string,
    params: OperatorParam[],
    instancer: string,
    instance: Instance,
    copy?: Omit<InstanceCopy, "source">,
  ) => {
    const location = instance.location;
    const key = createName(`${symbol.key}${KEY_SEPARATOR}${instancer}`);
    builtinAliases.set(key, symbol.key);
    instanceNames.set(key, name);
    unlinkedDefinitions.set(key, () => {
      unlinkedDefinitions.delete(key);
      const ownParams = createArgumentParams(symbol.arity, symbol.params);
      const alias = {
        ...createLocalAlias(key, symbol.key, [...params, ...ownParams], ownParams, location),
        head: instance.head,
      };
      standardAliasBodies.add(alias.body);
      definitions.set(key, alias);
      if (copy) {
        instanceCopies.set(alias, {
          ...copy,
          source: createLocalAlias(key, symbol.key, ownParams, ownParams, location),
        });
      }
    });
    return key;
  };

  const getSubstitutionBody = (
    replacement: Expression,
    declaration: OperatorParam,
    location: SourceLocation,
  ): { params: OperatorParam[]; body: Expression } => {
    if (declaration.arity === 0) return { params: [], body: replacement };
    if (replacement.kind === "Lambda") {
      return {
        params: replacement.params.map((name) => ({ name, arity: 0 })),
        body: replacement.body,
      };
    }
    const params = createArgumentParams(declaration.arity, undefined);
    const operator =
      replacement.kind === "Identifier"
        ? replacement.name
        : replacement.kind === "OperatorReference"
          ? replacement.operator
          : declaration.name;
    const body: Expression = {
      kind: "Apply",
      operator,
      args: createLocalArguments(params, location),
      location,
    };
    untracedExpressions.add(body);
    return { params, body };
  };

  const instantiateLocally = (
    instance: Instance,
    lets: Definition[],
    lookup: Lookup,
    instancer: string,
    nested: LinkedModule | undefined,
    getResolvedKey: (name: string) => string | undefined,
  ): Definition[] => {
    const location = instance.location;
    const standardSymbols = nested ? undefined : getStandardSymbols(instance.module);
    if (standardSymbols) {
      if (instance.name === undefined) return [];
      return [...standardSymbols].map((entry) => {
        const forwarded = createArgumentParams(entry[1].arity, entry[1].params);
        return createStandardAlias(
          `${instance.name}!${entry[0]}`,
          entry[1].key,
          [...instance.params, ...forwarded],
          forwarded,
          instance,
        );
      });
    }
    const linked = nested ?? getLinkedModule(instance.module, instancer);
    const getOverride = createScopedOverrides(
      config,
      (module) => linkedModules.get(module)?.visible,
      copySources,
    );
    const suffix = `#${copyCount++}`;
    const declarations = linked.declarations;
    const operatorSubstitutions = resolveInstanceSubexpressions(
      {
        ...instance,
        substitutions: instance.substitutions.filter((item) =>
          declarations.some(
            (declaration) => declaration.name === item.name && declaration.arity > 0,
          ),
        ),
      },
      (name) => lets.find((definition) => definition.name === name) ?? lookup(name),
      subexpressionRecords,
    ).substitutions;
    const explicitSubstitutions = new Map(
      [...instance.substitutions, ...operatorSubstitutions].map((item) => [
        item.name,
        item.expression,
      ]),
    );
    const getReplacement = (declaration: OperatorParam): Expression =>
      explicitSubstitutions.get(declaration.name) ?? {
        kind: "Identifier",
        name: declaration.name,
        location,
      };
    const instanceParamNames = new Set(instance.params.map((param) => param.name));
    const isParameterDependent = (declaration: OperatorParam) =>
      mentionsName(getReplacement(declaration), instanceParamNames);
    const frame = declarations.length > 0 ? getSubstitutionFrame(instance) : undefined;
    const replacements = new Map(explicitSubstitutions);
    const substitutionDefinitions = declarations.map((declaration): Definition => {
      const replacement = getReplacement(declaration);
      const substitution = getSubstitutionBody(replacement, declaration, location);
      replacements.set(declaration.name, replacement);
      return {
        kind: "Operator",
        name: `${declaration.name}${suffix}`,
        params: [
          ...(isParameterDependent(declaration) ? instance.params : []),
          ...substitution.params,
        ],
        body: substitution.body,
        isLocal: true,
        isRecursive: false,
        location,
        isLetSubstitute: true,
      };
    });
    const copies: Definition[] = [];
    const localCopies = new Map<string, InstanceCopy>();
    const createLocalSubstitution = (declaration: KeyedDeclaration): Expression => {
      const replacement = getReplacement(declaration);
      const builtin =
        replacement.kind === "Identifier" && replacement.resolution === undefined
          ? replacement.name
          : replacement.kind === "OperatorReference"
            ? replacement.operator
            : undefined;
      if (
        declaration.arity > 0 &&
        builtin !== undefined &&
        builtins.has(builtin) &&
        !definitions.has(builtin)
      ) {
        return replacement;
      }
      const isDependent = isParameterDependent(declaration);
      if (isDependent && declaration.arity > 0) {
        return getInstanceOperator(
          `${declaration.name}${suffix}`,
          instance.params,
          declaration.arity,
          location,
          LOCAL_RESOLUTION,
          subexpressionRecords,
        );
      }
      const substitution: Expression = isDependent
        ? {
            kind: "Apply",
            operator: `${declaration.name}${suffix}`,
            args: createInstanceArguments(
              instance.params,
              location,
              subexpressionRecords.instanceArguments,
            ),
            location,
            resolution: SUBSTITUTE_RESOLUTION,
          }
        : createLocalIdentifier(`${declaration.name}${suffix}`, location);
      untracedExpressions.add(substitution);
      return substitution;
    };
    const substitutes = {
      params: instance.params,
      substitutions: new Map(
        declarations.map((declaration): [string, Expression] => [
          declaration.key,
          declaration.arity > 0
            ? getReplacement(declaration)
            : createLocalSubstitution(declaration),
        ]),
      ),
    };
    const instantiation = createInstantiation({
      params: instance.params,
      substitutions: new Map(
        declarations.map((declaration): [string, Expression] => [
          declaration.key,
          createLocalSubstitution(declaration),
        ]),
      ),
      identitySubstitutions: new Set(
        linked.constants.flatMap((constant) => {
          const replacement = getReplacement(constant);
          return replacement.kind === "Identifier" &&
            getResolvedKey(replacement.name) === constant.key
            ? [constant.key]
            : [];
        }),
      ),
      substitutedVariables: new Set(linked.variables),
      variableRanges: getVariableRanges(linked),
      enabledSubstitutions,
      boundSubstitutions,
      instanceArguments: subexpressionRecords.instanceArguments,
      instanceOperators: subexpressionRecords.instanceOperators,
      getDefinition: getInstanceDefinition,
      getOuterDefinition: (key) =>
        substitutionDefinitions.find((definition) => definition.name === key),
      isSubstitutedConstant: () => false,
      isParameterized: isKeyParameterized,
      addDefinition: (source, name, isExported, getCopy, create) => {
        const key = `${name}${KEY_SEPARATOR}${instance.module}${suffix}.${copies.length}`;
        const definition = create(key);
        const override = getOverride(source, instance.params.length);
        const params = definition.kind === "Operator" ? definition.params : [];
        const copy = override
          ? createLocalAlias(
              key,
              override.source,
              params,
              params.slice(override.prefix),
              definition.location,
            )
          : definition.kind === "Operator"
            ? { ...definition, name: key, body: definition.body }
            : createLocalFunction(definition, key);
        const isTheorem = theorems.has(source);
        copies.push(isTheorem ? { ...copy, theoremRange: getInstanceRange(instance) } : copy);
        copySources.set(key, {
          source,
          prefix: instance.params.length,
          getCopy,
          letCopies: copies,
        });
        if (isExported) exportedCopies.add(key);
        if (isTheorem) theorems.set(key, getInstanceRange(instance));
        const instanceCopy = createInstanceCopy(source, instance.module, substitutes);
        if (instanceCopy) localCopies.set(key, instanceCopy);
        return key;
      },
      createName,
      originalNames,
      isLocal: true,
    });
    if (frame) {
      setFrameSubstitutions(
        frame,
        instance.module,
        replacements,
        (name) =>
          !explicitSubstitutions.has(name) ||
          instanceParamNames.has(name) ||
          getResolvedKey(name) !== undefined ||
          lets.some((definition) => definition.name === name),
      );
    }
    const declared = new Set(declarations.map((declaration) => declaration.name));
    const exported = [...linked.exported]
      .filter((entry) => !declared.has(entry[0]) && entry[1].kind !== "Instance")
      .map((entry) => {
        const name = instance.name === undefined ? entry[0] : `${instance.name}!${entry[0]}`;
        const key = instantiation.getKey(entry[1].key);
        const copy = copies.find((candidate) => candidate.name === key);
        const original = getLinkedDefinition(key);
        const definition = copy ?? (original && withInstanceParams(original, instance.params));
        if (definition) {
          const operator =
            definition.kind === "Operator" ? definition : createLocalFunction(definition, name);
          const instanceCopy = copy
            ? localCopies.get(key)
            : createInstanceCopy(key, instance.module, substitutes);
          if (instanceCopy) localCopies.set(name, instanceCopy);
          const override = getOverride(entry[1].key, instance.params.length);
          return {
            ...operator,
            name,
            head: instance.head,
            body: override
              ? createLocalAlias(
                  name,
                  override.source,
                  operator.params,
                  operator.params.slice(override.prefix),
                  location,
                ).body
              : withBoundFrames(operator.body, frame ? [frame] : [], boundSubstitutions),
            theoremRange: theorems.has(key) ? getInstanceRange(instance) : undefined,
          };
        }
        const ownParams = createArgumentParams(entry[1].arity, entry[1].params);
        if (builtins.has(key)) {
          localCopies.set(name, {
            ...substitutes,
            module: instance.module,
            source: createLocalAlias(name, key, ownParams, ownParams, location),
          });
        }
        return createStandardAlias(
          name,
          key,
          [...instance.params, ...ownParams],
          ownParams,
          instance,
        );
      });
    if (instance.location.range) {
      letInstances.set(formatRange(instance.location.range), {
        copies: localCopies,
        params: instance.params,
        substitutions: new Map(
          declarations.map((declaration) => [declaration.key, getReplacement(declaration)]),
        ),
        getArgParams: () => instanceLevels.getArgParams(instance.module),
        getSubstitutionNames: () =>
          getSubstitutedDeclarations(instance, declarations).map(
            (declaration) => `${declaration.name}${suffix}`,
          ),
        substitutesCheck: getSubstitutesCheck(linked.exported),
      });
    }
    return [...substitutionDefinitions, ...copies, ...exported];
  };

  const coreOperatorEntries: [string, ModuleSymbol][] = CORE_OPERATORS.map((operator) => [
    operator.name,
    { key: operator.name, arity: operator.arity, kind: "Builtin" },
  ]);
  const coreOperatorMap = new Map<string, ModuleSymbol>(coreOperatorEntries);
  const linkModule = (parsed: Module, scope: ModuleScope): LinkedModule => {
    const firstCheck = instanceChecks.length;
    let visible: Symbols = new Map(coreOperatorEntries);
    if (scope.symbols.size > 0) {
      for (const [name, symbol] of scope.symbols) visible.set(name, symbol);
    }
    const extendsReport: ModuleReport = { location: MODULE_START, errors: [], warnings: [] };
    const reports = [extendsReport];
    let exported: Symbols = new Map();
    const mergeExtended = (symbols: Symbols) => {
      if (isEmptySymbols(exported)) {
        if (scope.symbols.size === 0 && hasSymbolsAbove(symbols, 4096)) {
          exported = new LayeredSymbols(symbols);
          visible = new LayeredSymbols(exported, undefined, coreOperatorMap);
          return;
        }
        if (scope.symbols.size === 0 && hasSymbolsAbove(symbols, 64)) {
          exported = new Map(symbols);
          visible = new Map(symbols);
          for (const [name, symbol] of coreOperatorEntries) {
            if (!visible.has(name)) visible.set(name, symbol);
          }
          return;
        }
        for (const [name, symbol] of symbols) {
          visible.set(name, symbol);
          exported.set(name, symbol);
        }
        return;
      }
      if (
        scope.symbols.size === 0 &&
        !(exported instanceof LayeredSymbols) &&
        hasSymbolsAbove(symbols, Math.max(4096, exported.size * 4))
      ) {
        const priorExported = exported;
        const nextExported = new LayeredSymbols(symbols);
        const nextVisible = new LayeredSymbols(nextExported, undefined, coreOperatorMap);
        for (const [name, current] of priorExported) {
          const symbol = symbols.get(name);
          nextExported.set(name, current);
          nextVisible.set(name, current);
          if (symbol === undefined || current === symbol || !current.range || !symbol.range) {
            continue;
          }
          const currentRange = current.sourceRange ?? current.range;
          const symbolRange = symbol.sourceRange ?? symbol.range;
          if (
            isSameRange(currentRange, symbolRange) ||
            formatRange(currentRange) === formatRange(symbolRange)
          ) {
            continue;
          }
          const location = formatRange(symbol.range);
          const existing = formatRange(current.range);
          if (getNodeClass(current.kind) === getNodeClass(symbol.kind)) {
            extendsReport.warnings.push({
              location,
              message: `Warning: the ${getNodeWord(current.kind)} of '${name}' conflicts with \nits ${getNodeWord(current.kind)} at ${existing}.`,
            });
            continue;
          }
          extendsReport.errors.push({
            location,
            message: `The ${getNodeWord(symbol.kind)} of '${name}' conflicts with \nits ${getNodeWord(current.kind)} at ${existing}.`,
          });
        }
        exported = nextExported;
        visible = nextVisible;
        return;
      }
      for (const [name, symbol] of symbols) {
        const current = exported.get(name);
        if (!current) {
          visible.set(name, symbol);
          exported.set(name, symbol);
          continue;
        }
        if (current === symbol || !current.range || !symbol.range) {
          continue;
        }
        const currentRange = current.sourceRange ?? current.range;
        const symbolRange = symbol.sourceRange ?? symbol.range;
        if (
          isSameRange(currentRange, symbolRange) ||
          formatRange(currentRange) === formatRange(symbolRange)
        ) {
          continue;
        }
        const location = formatRange(symbol.range);
        const existing = formatRange(current.range);
        if (getNodeClass(current.kind) === getNodeClass(symbol.kind)) {
          extendsReport.warnings.push({
            location,
            message: `Warning: the ${getNodeWord(current.kind)} of '${name}' conflicts with \nits ${getNodeWord(current.kind)} at ${existing}.`,
          });
          continue;
        }
        extendsReport.errors.push({
          location,
          message: `The ${getNodeWord(symbol.kind)} of '${name}' conflicts with \nits ${getNodeWord(current.kind)} at ${existing}.`,
        });
      }
    };
    const modules = new Map<string, LinkedModule>();
    const extended: LinkedModule[] = [];
    const getKey = (item: { name: string }) => `${item.name}${KEY_SEPARATOR}${scope.id}`;
    const extendedConstants: KeyedDeclaration[] = [];
    // SANY's nested module doesn't declare a name its enclosing module already binds.
    const declaredVariables = parsed.variables.filter(
      (variable, index) =>
        parsed.variables.findIndex((other) => other.name === variable.name) === index &&
        !scope.symbols.has(variable.name),
    );
    const variables = declaredVariables.map((variable) => variable.name);
    const variableLocations = declaredVariables.map((variable) => variable.location);
    for (const name of parsed.extends) {
      const nested = scope.modules.get(name);
      const standardSymbols = nested ? undefined : getStandardSymbols(name);
      if (standardSymbols) {
        mergeExtended(standardSymbols);
        continue;
      }
      const linked = nested ?? getLinkedModule(name, parsed.name);
      extendedConstants.push(
        ...linked.constants.filter(
          (constant) =>
            extendedConstants.every((existing) => existing.name !== constant.name) &&
            !variables.includes(constant.name),
        ),
      );
      for (const [index, variable] of linked.variables.entries()) {
        const isDeclared =
          variables.includes(variable) ||
          parsed.constants.some((constant) => constant.name === variable) ||
          extendedConstants.some((constant) => constant.name === variable);
        const position = variables.indexOf(variable);
        if (
          position !== -1 &&
          variableLocations[position] === declaredVariables[position]?.location
        ) {
          variableLocations[position] = linked.variableLocations[index];
        }
        if (isDeclared) continue;
        variables.push(variable);
        variableLocations.push(linked.variableLocations[index]);
      }
      mergeExtended(linked.exported);
      for (const [moduleName, module] of linked.modules) modules.set(moduleName, module);
      extended.push(linked);
    }
    const constants = [
      ...parsed.constants
        .filter(
          (constant) =>
            extendedConstants.every((existing) => existing.name !== constant.name) &&
            !scope.symbols.has(constant.name),
        )
        .map((constant) => ({ ...constant, key: getKey(constant) })),
      ...extendedConstants,
    ];
    const hasParsedTheorems =
      parsed.theorems.length > 0 ||
      parsed.assumptions.some((assumption) => assumption.name !== undefined);
    const bound: Symbols =
      parsed.instances.length === 0 && !hasParsedTheorems
        ? visible
        : visible instanceof LayeredSymbols
          ? new LayeredSymbols(visible)
          : new Map(visible);
    const declarations = [
      ...parsed.constants.map((constant) => ({ ...constant, kind: "Constant" as const })),
      ...parsed.variables.map((variable) => ({ ...variable, kind: "Variable" as const })),
    ];
    const getDeclarationSymbol = (declaration: (typeof declarations)[number]): ModuleSymbol => ({
      key: declaration.kind === "Constant" ? getKey(declaration) : declaration.name,
      arity: declaration.arity,
      kind: declaration.kind,
      range: declaration.location.range,
    });
    const firstDeclarations = new Map<string, (typeof declarations)[number]>();
    for (const declaration of declarations) {
      const first = firstDeclarations.get(declaration.name);
      if (first === undefined || isBefore(declaration.location, first.location)) {
        firstDeclarations.set(declaration.name, declaration);
      }
    }
    for (const declaration of declarations.filter(
      (innerDeclaration) =>
        !bound.has(innerDeclaration.name) &&
        firstDeclarations.get(innerDeclaration.name) === innerDeclaration,
    ))
      exported.set(declaration.name, getDeclarationSymbol(declaration));
    const recursiveDeclarations = getRecursiveDeclarations(parsed);
    const outerRecursive = scope.recursiveCount.declarations
      .filter((declared) => !declared.isTaken)
      .map((declared) => declared.declaration);
    const definedRecursive = [...outerRecursive, ...recursiveDeclarations];
    const firstRecursive = new Map(
      definedRecursive.toReversed().map((declaration) => [declaration.name, declaration]),
    );
    const recursiveDefinitions =
      definedRecursive.length === 0
        ? new Map<string, Definition[]>()
        : getRecursiveDefinitions(parsed, definedRecursive, parsed.definitions);
    // SANY's OpDefNode for a RECURSIVE operator keeps the declared arity.
    const getDefinitionSymbol = (
      definition: Definition,
      key = getKey(definition),
    ): ModuleSymbol => {
      const declared = firstRecursive.size === 0 ? undefined : firstRecursive.get(definition.name);
      return new DefinitionSymbol(
        key,
        declared !== undefined && isBefore(declared.location, definition.location)
          ? declared.arity
          : getArity(definition),
        getParamArities(definition),
        hasParsedTheorems && isTheoremDefinition(parsed, definition) ? "Theorem" : "Definition",
        getFunctionArity(definition),
        definition.location,
      );
    };
    const getRecursiveSymbol = (declaration: Declaration): ModuleSymbol => ({
      key: getKey(declaration),
      arity: declaration.arity,
      params: Array(declaration.arity).fill(0),
      kind: "Definition",
      range: declaration.location.range,
    });
    const getInstanceSymbol = (instance: Instance, name: string): ModuleSymbol => ({
      key: `${name}${KEY_SEPARATOR}${scope.id}`,
      ...getInstanceBinding(instance),
    });
    const isParameterFree = constants.length === 0 && variables.length === 0;
    const instanced = new Map<Instance, Symbols>();
    const nestedRecursion = new Map<Module, NestedRecursion>();
    const getVisibleModules = () => new Map([...scope.modules, ...modules]);
    const getLetModule = (instance: Instance) => {
      const ownModule = parsed.modules.find((nested) => nested.name === instance.module);
      if (!ownModule) return getVisibleModules().get(instance.module);
      return isBefore(ownModule.location, instance.location)
        ? modules.get(ownModule.name)
        : undefined;
    };
    const getUnit = (module: Module): ModuleUnit => ({
      imported: visible,
      linkSymbol: getLinkedDefinition,
      getInstance: (instance) => {
        locallyInstantiated.add(instance.module);
        const nested = getLetModule(instance);
        const standardSymbols = nested ? undefined : getStandardSymbols(instance.module);
        if (standardSymbols) {
          return {
            declarations: [],
            symbols: getStandardInstanceSymbols(instance, standardSymbols, (symbol) => symbol.key),
            instancer: parsed.name,
            getSubstitutionErrors: () => [],
            setSubstitutions: () => {},
          };
        }
        const linked = nested ?? getLinkedModule(instance.module, parsed.name);
        return {
          declarations: getSymbolTableOrdered(instance.module, linked.declarations),
          symbols: getSymbolTableSymbols(
            instance,
            getInstanceSymbols(
              instance,
              linked.exported,
              linked.declarations,
              (symbol) => symbol.key,
            ),
          ),
          instancer: parsed.name,
          getSubstitutionErrors: (substitutionCount) =>
            getSubstitutionErrors(instance, linked, substitutionCount),
          setSubstitutions: (substitutions) =>
            resolvedSubstitutions.set(getInstanceKey(instance), substitutions),
        };
      },
      bound,
      // SANY keeps the first of two definitions of a name.
      definitions: (() => {
        const map = new Map<string, Definition>();
        const defs = module.definitions;
        for (let index = defs.length - 1; index >= 0; index--) {
          const definition = defs[index];
          if (isDefining(definition)) map.set(definition.name, definition);
        }
        return map;
      })(),
      getKey,
      isModuleKnown: (name, location) =>
        name === parsed.name ||
        usedModules.has(name) ||
        scope.modules.has(name) ||
        parsed.modules.some(
          (nested) => nested.name === name && isBefore(nested.location, location),
        ),
      instanced,
      reports,
      warnings: scope.warnings,
      goalOperands,
      goalSelections,
      recursiveCount: scope.recursiveCount,
      nestedRecursion: [...nestedRecursion.values()],
    });
    const isPreparedWithoutLetInstances =
      order.getPreparedModule(parsed.name)?.module === parsed &&
      order.getPreparedModule(parsed.name)?.hasLetInstances === false;
    if (
      isPreparedWithoutLetInstances &&
      isCodeTreesChecked &&
      getLetInstanceExpansion(parsed, () => []) !== undefined
    ) {
      throw new TlaTypeScriptError(`tla-ts's compile found no LET instance in ${parsed.name}`);
    }
    const isBeforeSymbolsNeeded =
      parsed.instances.length > 0 || parsed.modules.length > 0 || !isPreparedWithoutLetInstances;
    const addedBefore = new Map<string, ModuleSymbol>();
    const hasSymbolBefore = (name: string) => addedBefore.has(name) || bound.has(name);
    const getSymbolBefore = (name: string) => addedBefore.get(name) ?? bound.get(name);
    const materializeSymbolsBefore = () => {
      const merged = new Map(bound);
      for (const [name, symbol] of addedBefore) merged.set(name, symbol);
      return merged;
    };
    const boundLocations = new Map<string, SourceLocation>();
    const bindBefore = (name: string, symbol: ModuleSymbol, location: SourceLocation) => {
      if (hasSymbolBefore(name)) return;
      addedBefore.set(name, symbol);
      boundLocations.set(name, location);
    };
    const pendingRecursive = new Set<string>();
    const bindDefinitionBefore = (definition: Definition, location: SourceLocation) => {
      if (!pendingRecursive.delete(definition.name)) {
        bindBefore(definition.name, getDefinitionSymbol(definition), location);
        return;
      }
      addedBefore.set(definition.name, getDefinitionSymbol(definition));
    };
    const isBoundBefore = (name: string, location: SourceLocation) => {
      const boundLocation = boundLocations.get(name);
      return bound.has(name) || (boundLocation !== undefined && isBefore(boundLocation, location));
    };
    let cachedSubexpressions: ReturnType<typeof createModuleSubexpressions> | undefined;
    const getSubexpressions = () =>
      (cachedSubexpressions ??= createModuleSubexpressions(
        parsed,
        isPreparedWithoutLetInstances
          ? undefined
          : getLetInstanceExpansion(parsed, (instance, lets, lookup) =>
              instantiateLocally(
                instance,
                lets,
                lookup,
                parsed.name,
                getLetModule(instance),
                (name) =>
                  isBoundBefore(name, instance.location) ? getSymbolBefore(name)?.key : undefined,
              ),
            ),
        (name) => {
          const symbol = visible.get(name);
          const definition =
            symbol && !builtinAliases.has(symbol.key) ? getLinkedDefinition(symbol.key) : undefined;
          if (!definition) return scope.getDefinition(name) ?? getLinkedDefinition(name);
          const named = { ...definition, name, body: definition.body };
          const copy = instanceCopies.get(definition);
          if (copy) instanceCopies.set(named, copy);
          return named;
        },
        (name) => {
          const symbol = visible.get(name);
          if (symbol?.kind !== "Definition") return undefined;
          const builtin = builtinAliases.get(symbol.key) ?? symbol.key;
          if (!builtins.has(builtin)) return undefined;
          const definition = getStandardDefinition(builtin);
          if (definition?.kind !== "Operator") {
            return definition && { ...definition, name, body: definition.body };
          }
          return {
            ...definition,
            name,
            body: definition.body,
            params: [
              ...createArgumentParams(symbol.arity - definition.params.length, symbol.params),
              ...definition.params,
            ],
          };
        },
        subexpressionRecords,
        (name, location) =>
          bound.has(name) ||
          parsed.instances.some(
            (instance) =>
              isBefore(instance.location, location) &&
              (instance.name === name || instanced.get(instance)?.has(name) === true),
          ) ||
          declarations.some(
            (declaration) => declaration.name === name && isBefore(declaration.location, location),
          ),
      ));
    const linkNested = (nested: Module) => {
      const visibleModules = getVisibleModules();
      const existing = visibleModules.get(nested.name);
      const redefinition = existing && getModuleRedefinition(nested, existing.module);
      if (existing && !redefinition) throw createModuleRedefinedError(nested);
      scope.nested.push(nested);
      const report: ModuleReport = { location: nested.location, errors: [], warnings: [] };
      reports.push(report);
      const getDefinitionBefore = getSubexpressions().getDefinitionsBefore(nested.location);
      const countedNames = new Set(outerRecursive.map((declaration) => declaration.name));
      const counted = recursiveDeclarations.map((declaration) => {
        const isTaken =
          CORE_SYMBOLS.has(declaration.name) ||
          isBoundBefore(declaration.name, declaration.location) ||
          countedNames.has(declaration.name);
        countedNames.add(declaration.name);
        return { declaration, isTaken };
      });
      const linked = linkModule(nested, {
        id: `${scope.id}/${nested.name}`,
        isHidden: scope.isHidden,
        symbols: new Map(
          [...materializeSymbolsBefore()].filter((entry) => !pendingRecursive.has(entry[0])),
        ),
        recursiveCount: getRecursiveCount(
          scope.recursiveCount,
          counted,
          [...nestedRecursion.values()],
          recursiveDefinitions,
          nested.location,
        ),
        getDefinition: (name) => getDefinitionBefore(name) ?? scope.getDefinition(name),
        modules: visibleModules,
        nested: scope.nested,
        errors: report.errors,
        warnings: report.warnings,
        levelChecks: scope.levelChecks,
      });
      if (redefinition) report.errors.push(redefinition);
      if (!existing) modules.set(nested.name, linked);
      nestedRecursion.set(nested, linked.recursion);
      for (const definition of linked.recursion.definitions) {
        recursiveDefinitions.set(definition.name, [
          ...(recursiveDefinitions.get(definition.name) ?? []),
          definition,
        ]);
        bindDefinitionBefore(definition, nested.location);
      }
    };
    if (isBeforeSymbolsNeeded) {
      const instancingUnit = parsed.instances.length > 0 ? getUnit(parsed) : undefined;
      for (const unit of [
        ...declarations.map((declaration) => ({
          location: declaration.location,
          link: () =>
            bindBefore(declaration.name, getDeclarationSymbol(declaration), declaration.location),
        })),
        ...recursiveDeclarations.map((declaration) => ({
          location: declaration.location,
          link: () => {
            if (!hasSymbolBefore(declaration.name)) pendingRecursive.add(declaration.name);
            bindBefore(declaration.name, getRecursiveSymbol(declaration), declaration.location);
          },
        })),
        ...parsed.definitions.filter(isDefining).map((definition) => ({
          location: definition.location,
          link: () => bindDefinitionBefore(definition, definition.location),
        })),
        ...parsed.theorems.map((theorem) => ({
          location: theorem.location,
          link: () => {
            const goal = getTheoremGoal(theorem);
            if (theorem.name === undefined || goal === undefined) return;
            bindBefore(
              theorem.name,
              {
                key: getKey({ name: theorem.name }),
                arity: 0,
                kind: "Theorem",
                range: theorem.location.range,
                goal,
              },
              theorem.location,
            );
          },
        })),
        ...parsed.instances.map((instance) => ({
          location: instance.location,
          link: () => {
            const symbols = instantiate(
              instance,
              parsed,
              instancingUnit ?? getUnit(parsed),
              isParameterFree,
              getVisibleModules().get(instance.module),
              materializeSymbolsBefore(),
            );
            instanced.set(instance, getSymbolTableSymbols(instance, symbols));
            for (const [name, symbol] of symbols) {
              if (hasSymbolBefore(name)) continue;
              visible.set(name, symbol);
              if (!instance.isLocal) exported.set(name, symbol);
            }
            if (
              instance.name !== undefined &&
              !instance.isLocal &&
              !hasSymbolBefore(instance.name)
            ) {
              const symbol = getInstanceSymbol(instance, instance.name);
              setParameterized(symbol.key, !isParameterFree);
              exported.set(instance.name, symbol);
            }
            if (instance.name !== undefined) {
              bindBefore(
                instance.name,
                getInstanceSymbol(instance, instance.name),
                instance.location,
              );
            }
            for (const [name, symbol] of symbols) bindBefore(name, symbol, instance.location);
          },
        })),
        ...parsed.modules.map((nested) => ({
          location: nested.location,
          link: () => linkNested(nested),
        })),
      ].sort((left, right) => compareLocations(left.location, right.location)))
        unit.link();
    }
    const isAccepted = acceptedModules.has(parsed) && parsed.modules.length === 0;
    const isPlainChecked = !(
      isAccepted ||
      runtime.version !== "master" ||
      scope.recursiveCount.declarations.length > 0 ||
      reports.some((report) => report.errors.length > 0 || report.warnings.length > 0)
    );
    const plainContext: PlainContext = {
      imported: visible,
      getKey: (name) => getKey({ name }),
      getLevels: (name) => {
        if (RUNTIME_VARIABLES.includes(name)) return undefined;
        const key = visible.get(name)?.key ?? name;
        if (definitions.has(key) || getReplacedLevelDefinition(key, name)) {
          return getOwnPreparedLevels(key);
        }
        return getSignatureLevels(name) ?? "declared";
      },
    };
    const prepared = order.getPreparedModule(parsed.name);
    const ownPrepared = prepared?.module === parsed ? prepared : undefined;
    const recorded = ownPrepared?.plain;
    const checkPlain = (checked: Module, isPrefix: boolean) => {
      if (recorded?.isPrefix === isPrefix) return replayPlainModule(checked, recorded);
      const result = checkPlainModule(checked, plainContext, isPrefix);
      if (result) {
        options.onPlainModule?.(parsed, deferPlainRecord(checked, result, isPrefix));
      }
      return result;
    };
    const fastResolved =
      isPlainChecked &&
      options.isSanyAccepted === true &&
      options.onPlainModule === undefined &&
      options.onModuleLevels === undefined
        ? resolveAcceptedModule(parsed, visible, (name) => getKey({ name }))
        : undefined;
    if (fastResolved !== undefined && !fastResolved.isWide) {
      if (parsed.definitions.length > 512 && scope.id === parsed.name) {
        narrowModules.add(parsed.name);
      } else {
        for (const item of parsed.definitions) narrowDefinitionSet.add(item);
      }
    }
    const plain =
      fastResolved === undefined && isPlainChecked ? checkPlain(parsed, false) : undefined;
    const plainLevels = plain?.levels;
    if (plain && !plain.isWide) {
      if (parsed.definitions.length > 512 && scope.id === parsed.name) {
        narrowModules.add(parsed.name);
      } else {
        for (const item of parsed.definitions) narrowDefinitionSet.add(item);
      }
    }
    const leadingUnits =
      fastResolved === undefined
        ? parsed.units.slice(
            0,
            parsed.units.findIndex((item) => item.kind !== "Definition"),
          )
        : [];
    const leading = leadingUnits.flatMap((item) =>
      item.kind === "Definition" ? [item.definition] : [],
    );
    const leadingPlain =
      fastResolved === undefined &&
      isPlainChecked &&
      plain === undefined &&
      leading.length > 0 &&
      prepared?.module === parsed
        ? checkPlain(
            {
              ...parsed,
              constants: [],
              variables: [],
              definitions: leading,
              instances: [],
              assumptions: [],
              theorems: [],
              uses: [],
              units: leadingUnits,
              modules: [],
            },
            true,
          )
        : undefined;
    const plainLeading = leading.slice(0, leadingPlain?.levels.length ?? 0);
    const resolvedLeading = new Set(plainLeading);
    if (leadingPlain && !leadingPlain.isWide)
      for (const item of plainLeading) narrowDefinitionSet.add(item);
    const isLinkedAsIs = isAccepted || fastResolved !== undefined || plainLevels !== undefined;
    const module = isLinkedAsIs
      ? parsed
      : getSubexpressions().resolve(
          leadingPlain?.hasQualifiedKey === false ? resolvedLeading : new Set(),
        );
    for (const instance of parsed.theorems
      .flatMap((theorem) => getProofInstances(theorem.proof))
      .filter((innerInstance) => !getVisibleModules().has(innerInstance.module)))
      if (!getStandardSymbols(instance.module)) getLinkedModule(instance.module, parsed.name);
    const getDefiningDefinitions = (list: Definition[]) => {
      const meta = getLazyDefinitionList(list);
      if (meta !== undefined && meta.isAllSimpleOperators) return list;
      for (let index = 0; index < list.length; index++) {
        if (!isDefining(list[index])) return list.filter(isDefining);
      }
      return list;
    };
    const resolved = isLinkedAsIs
      ? {
          errors: [],
          boundDefinitions: getDefiningDefinitions(module.definitions),
          boundRecursive: [],
          boundTheorems: [],
          recursion: {
            location: module.location,
            definitions: [],
            declarations: [],
            closed: scope.recursiveCount.closed,
          },
        }
      : resolveModule(module, getUnit(module), resolvedLeading);
    scope.errors.push(...resolved.errors);
    const accepted = isAccepted ? order.getPreparedModule(parsed.name) : undefined;
    const acceptedLevels = accepted?.levels ?? plainLevels;
    if (accepted) preparedTextModules.push(accepted);
    if (accepted?.values) preparedValues.push(accepted.values);
    if (ownPrepared?.letOwners) letOwners.add(ownPrepared.letOwners);
    const acceptedFacts = getPackedPreparedFacts(accepted?.facts);
    if (acceptedFacts !== undefined) {
      let packIndex = preparedFactPacks.indexOf(acceptedFacts);
      if (packIndex === -1) {
        packIndex = preparedFactPacks.length;
        preparedFactPacks.push(acceptedFacts);
      }
      const packBits = packIndex << 20;
      const slots = acceptedFacts.definitionSlots;
      const isWide = acceptedFacts.isWide;
      const moduleDefinitions = module.definitions;
      let isAllNarrow = scope.id === parsed.name && moduleDefinitions.length > 512;
      if (isAllNarrow) {
        for (let index = 0; index < isWide.length; index++) {
          if (isWide[index] !== 0) {
            isAllNarrow = false;
            break;
          }
        }
      }
      if (isAllNarrow) {
        narrowModules.add(parsed.name);
        for (let index = 0; index < moduleDefinitions.length; index++) {
          const definition = moduleDefinitions[index];
          const slot = slots.get(definition.name);
          if (slot !== undefined) preparedFactEntries.set(definition, packBits | slot);
        }
      } else {
        for (let index = 0; index < moduleDefinitions.length; index++) {
          const definition = moduleDefinitions[index];
          const slot = slots.get(definition.name);
          if (slot !== undefined) {
            preparedFactEntries.set(definition, packBits | slot);
            if (isWide[slot] === 0) narrowDefinitionSet.add(definition);
          }
        }
      }
    }
    const linkedDeclarations = [
      ...declarations
        .filter((declaration) => !isBoundBefore(declaration.name, declaration.location))
        .map((declaration) => ({ ...declaration, key: getDeclarationSymbol(declaration).key })),
      ...extended
        .flatMap((other) => other.declarations)
        .filter(
          (declaration, index, all) =>
            bound.get(declaration.name)?.key === declaration.key &&
            all.findIndex((other) => other.key === declaration.key) === index,
        ),
    ];
    const moduleDefinitions = module.definitions;
    const keySuffix = `${KEY_SEPARATOR}${scope.id}`;
    const isUniqueLinkedAsIs =
      isLinkedAsIs &&
      (fastResolved !== undefined ||
        ((accepted !== undefined || plainLevels !== undefined) &&
          moduleDefinitions.length === resolved.boundDefinitions.length));
    if (isUniqueLinkedAsIs) {
      const useParameterizedSuffix =
        !isParameterFree &&
        moduleDefinitions.length > 512 &&
        scope.symbols.size === 0 &&
        parsed.instances.length === 0 &&
        parsed.modules.length === 0;
      if (useParameterizedSuffix) parameterizedSuffixes.add(keySuffix);
      const hasParameterized =
        (!isParameterFree && !useParameterizedSuffix) ||
        parameterizedKeySuffixes.has(keySuffix) ||
        (isParameterFree && parameterizedSuffixes.has(keySuffix));
      const isUsingLazySymbols =
        moduleDefinitions.length > 4096 &&
        scope.symbols.size === 0 &&
        parsed.instances.length === 0 &&
        resolved.boundRecursive.length === 0 &&
        resolved.boundTheorems.length === 0;
      let isAllSimpleOperator = isUsingLazySymbols;
      let lazyZeroArityDefinitions: Definition[] | undefined = [];
      const lazyZeroArityPositions: number[] = [];
      const isUsingLevelTable = acceptedLevels !== undefined && moduleDefinitions.length > 512;
      if (isUsingLevelTable) {
        preparedLevelTables.set(keySuffix, {
          levels: acceptedLevels,
          definitions: moduleDefinitions,
          positions: undefined,
        });
      }
      const setLazyLevels = acceptedLevels !== undefined && !isUsingLevelTable;
      const checkUnresolved = accepted === undefined && fastResolved === undefined;
      let lazyTable: LazyDefinitionNameTable | undefined;
      let lazyMapLayer: LazyDefinitionMapLayer | undefined;
      if (isUsingLazySymbols && !hasParameterized && !setLazyLevels && !checkUnresolved) {
        const lazyMeta = getLazyDefinitionList(moduleDefinitions);
        if (lazyMeta !== undefined) {
          isAllSimpleOperator = lazyMeta.isAllSimpleOperators;
          if (isAllSimpleOperator) {
            lazyZeroArityDefinitions = undefined;
            const isZeroArityAt = lazyMeta.isZeroArityAt;
            for (let position = 0; position < moduleDefinitions.length; position++) {
              if (isZeroArityAt(position)) {
                lazyZeroArityPositions.push(position);
              }
            }
          }
        } else {
          for (let position = 0; position < moduleDefinitions.length; position++) {
            const definition = moduleDefinitions[position];
            if (definition.kind !== "Operator" || definition.isLocal) {
              isAllSimpleOperator = false;
              break;
            }
            if (definition.params.length === 0) {
              lazyZeroArityDefinitions.push(definition);
              lazyZeroArityPositions.push(position);
            }
          }
        }
        if (isAllSimpleOperator) {
          const table = getDefinitionNameTable(moduleDefinitions);
          if (table.uniqueCount === moduleDefinitions.length) {
            lazyTable = table;
            lazyMapLayer = definitions.addLayer(keySuffix, parsed.name, moduleDefinitions, table);
          } else {
            for (let position = 0; position < moduleDefinitions.length; position++) {
              const definition = moduleDefinitions[position];
              definitions.set(`${definition.name}${keySuffix}`, definition);
            }
          }
        } else {
          if (lazyZeroArityDefinitions !== undefined) lazyZeroArityDefinitions.length = 0;
          lazyZeroArityPositions.length = 0;
          for (let position = 0; position < moduleDefinitions.length; position++) {
            const definition = moduleDefinitions[position];
            if (!isDefining(definition)) continue;
            definitions.set(`${definition.name}${keySuffix}`, definition);
          }
        }
      } else {
        for (let position = 0; position < moduleDefinitions.length; position++) {
          const definition = moduleDefinitions[position];
          if (!isDefining(definition)) {
            isAllSimpleOperator = false;
            continue;
          }
          const defName = definition.name;
          const key = `${defName}${keySuffix}`;
          definitions.set(key, definition);
          if (setLazyLevels) {
            lazyPreparedLevels.set(key, [acceptedLevels, position]);
          }
          if (hasParameterized) {
            if (!isParameterFree) setParameterized(key, true);
            else if (parameterizedSuffixes.has(keySuffix)) setParameterized(key, false);
            else parameterized.delete(key);
          }
          if (
            checkUnresolved &&
            definition.kind === "Operator" &&
            getBuiltBody(definition) !== undefined &&
            isUnresolved(definition.body)
          ) {
            unresolvedBodyKeys.add(key);
          }
          if (isAllSimpleOperator) {
            if (definition.isLocal || definition.kind !== "Operator") {
              isAllSimpleOperator = false;
            } else if (definition.params.length === 0) {
              lazyZeroArityDefinitions.push(definition);
              lazyZeroArityPositions.push(position);
            }
          }
          if (!isUsingLazySymbols) {
            const symbol = getDefinitionSymbol(definition, key);
            visible.set(defName, symbol);
            if (!definition.isLocal) exported.set(defName, symbol);
            if (symbol.kind === "Theorem" && symbol.range) theorems.set(key, symbol.range);
          }
        }
      }
      if (isAllSimpleOperator) {
        exported = new LayeredSymbols(exported, {
          suffix: keySuffix,
          definitions,
          mapLayer: lazyMapLayer,
          replacedDefinitions,
          moduleDefinitions,
          table: lazyTable ?? getDefinitionNameTable(moduleDefinitions),
          zeroArityDefinitions: lazyZeroArityDefinitions,
          zeroArityPositions: lazyZeroArityPositions,
          getSymbol: getDefinitionSymbol,
        });
        visible = new LayeredSymbols(exported, undefined, coreOperatorMap);
      } else if (isUsingLazySymbols) {
        for (let position = 0; position < moduleDefinitions.length; position++) {
          const definition = moduleDefinitions[position];
          if (!isDefining(definition)) continue;
          const defName = definition.name;
          const key = `${defName}${keySuffix}`;
          const symbol = getDefinitionSymbol(definition, key);
          visible.set(defName, symbol);
          if (!definition.isLocal) exported.set(defName, symbol);
          if (symbol.kind === "Theorem" && symbol.range) theorems.set(key, symbol.range);
        }
      }
    } else {
      const ownDefinitions = new Map<string, Definition>();
      for (let index = moduleDefinitions.length - 1; index >= 0; index--) {
        const definition = moduleDefinitions[index];
        if (isDefining(definition)) ownDefinitions.set(definition.name, definition);
      }
      if (acceptedLevels !== undefined) {
        for (let position = 0; position < moduleDefinitions.length; position++) {
          const definition = moduleDefinitions[position];
          if (ownDefinitions.get(definition.name) === definition) {
            lazyPreparedLevels.set(getKey(definition), [acceptedLevels, position]);
          }
        }
      }
      for (const definition of ownDefinitions.values()) {
        const key = `${definition.name}${keySuffix}`;
        definitions.set(key, definition);
        if (!isParameterFree) setParameterized(key, true);
        else if (parameterizedSuffixes.has(keySuffix)) setParameterized(key, false);
        else if (parameterizedKeySuffixes.has(keySuffix)) parameterized.delete(key);
        // SANY's checks resolved every body of a module they accepted.
        if (
          definition.kind === "Operator" &&
          accepted === undefined &&
          fastResolved === undefined &&
          getBuiltBody(definition) !== undefined &&
          isUnresolved(definition.body)
        ) {
          unresolvedBodyKeys.add(key);
        }
      }
      for (const definition of resolved.boundDefinitions) {
        const key = `${definition.name}${keySuffix}`;
        const symbol = getDefinitionSymbol(definition, key);
        visible.set(definition.name, symbol);
        if (!definition.isLocal) exported.set(definition.name, symbol);
        if (symbol.kind === "Theorem" && symbol.range) theorems.set(key, symbol.range);
      }
    }
    const definitionLevels =
      acceptedLevels === undefined && leadingPlain !== undefined
        ? new Map(
            plainLeading.map((definition, position) => [definition, leadingPlain.levels[position]]),
          )
        : undefined;
    for (const declaration of resolved.boundRecursive) {
      const symbol = getRecursiveSymbol(declaration);
      setParameterized(symbol.key, !isParameterFree);
      unresolvedBodyKeys.add(symbol.key);
      visible.set(declaration.name, symbol);
      exported.set(declaration.name, symbol);
    }
    for (const theorem of resolved.boundTheorems) {
      const key = getKey(theorem);
      setParameterized(key, !isParameterFree);
      const body = getSubexpressions().getAssumeProve(theorem.name);
      const statement = theorem.goal.statement;
      if (body && statement.kind === "AssumeProve") {
        definitions.set(key, {
          kind: "Operator",
          name: theorem.name,
          params: [],
          body,
          statement,
          isLocal: false,
          isRecursive: false,
          location: theorem.location,
        });
      }
      const symbol: ModuleSymbol = {
        key,
        arity: 0,
        params: [],
        kind: "Theorem",
        range: theorem.location.range,
        goal: theorem.goal,
      };
      if (symbol.range) theorems.set(key, symbol.range);
      visible.set(theorem.name, symbol);
      exported.set(theorem.name, symbol);
    }
    const linked = {
      module,
      constants,
      variables,
      levelConstants: new Map([
        ...[...scope.symbols.values()].flatMap((symbol): [string, number][] =>
          symbol.kind === "Constant" ? [[symbol.key, symbol.arity]] : [],
        ),
        ...constants.map((constant): [string, number] => [constant.key, constant.arity]),
      ]),
      levelVariables: new Set([
        ...[...scope.symbols.values()].flatMap((symbol) =>
          symbol.kind === "Variable" ? [symbol.key] : [],
        ),
        ...variables,
      ]),
      variableLocations,
      declarations: linkedDeclarations,
      visible,
      enclosing: scope.symbols,
      exported,
      modules,
      extended,
      recursion: resolved.recursion,
    };
    if (!checkedModules.has(parsed.name)) checkedModules.set(parsed.name, linked);
    if (isLinkedAsIs && instanceChecks.length === firstCheck) {
      if (fastResolved !== undefined) {
        addRecursiveSections(module, recursiveSections, () => []);
      }
      if (plainLevels) options.onModuleLevels?.(module, plainLevels);
      if (!scope.isHidden) linkOrder.push(linked);
      return linked;
    }
    const sections = addRecursiveSections(module, recursiveSections, (instance) => {
      const instancee = checkedModules.get(instance.module);
      // Deviation from SANY: Generator#generateInstance shares a parameter-free module's OpDefNode (newOdn = odn), so an INSTANCE in a recursive section raises its level everywhere.
      return [...(instanced.get(instance) ?? [])].flatMap((entry) =>
        entry[1].kind === "Definition" &&
        (instance.isLocal || entry[1].key !== instancee?.exported.get(entry[0])?.key)
          ? (getParsedDefinition(entry[1].key, entry[0]) ?? [])
          : [],
      );
    });
    if (!options.isSanyAccepted) {
      scope.levelChecks.push(
        checkModuleLevels(
          module,
          sections,
          {
            module: module.name,
            constants: linked.levelConstants,
            variables: linked.levelVariables,
            getDefinition: (symbol) =>
              getParsedDefinition(visible.get(symbol)?.key ?? symbol, symbol),
            getQualifiedName: (symbol) => qualifiedNames.get(visible.get(symbol)?.key ?? symbol),
            getPreparedLevels: (symbol) => getOwnPreparedLevels(visible.get(symbol)?.key ?? symbol),
            instances: instanceLevels.instances,
            recursiveSections,
            checkedNodes,
            goalSelections,
            statementLevels,
          },
          instanceChecks.splice(firstCheck),
          warnings,
          leadingPlain && definitionLevels,
        ),
      );
    }
    if (!scope.isHidden) linkOrder.push(linked);
    return linked;
  };

  const linkedRoot = linkTopLevel(root).linked;
  const traceFile = options.traceFile;
  const traceOperator: ModuleOperator | undefined =
    traceFile === undefined
      ? undefined
      : {
          kind: "postcondition",
          module: "_TLCTrace",
          operator: "_TLCTraceSilent",
          constants: { _TLCTraceFile: traceFile },
        };
  const isLateLinkable = (name: string, visited: Set<string>): boolean => {
    if (visited.has(name) || linkedModules.has(name)) return true;
    visited.add(name);
    const standardText = getSanyStandardModuleText(name, runtime.version);
    const text = order.getLoadedSource(name) ?? standardText;
    if (text === undefined || options.loadClass?.(name) !== undefined) return false;
    const module = order.parseFile(text, name);
    const isInert =
      text === standardText ||
      (module.modules.length === 0 &&
        module.definitions.every(
          (definition) => definition.kind === "Operator" && definition.params.length > 0,
        ));
    return (
      isInert &&
      [...module.extends, ...module.instances.map((instance) => instance.module)].every(
        (dependency) => isLateLinkable(dependency, visited),
      )
    );
  };
  const isTraceLinkedLate =
    traceOperator !== undefined &&
    options.isSanyReported === true &&
    (options.moduleOperators ?? []).length === 0 &&
    (options.runtimeInvariants ?? []).length === 0 &&
    [...config.constants, ...config.substitutions].every((item) => item.module === undefined) &&
    isLateLinkable(traceOperator.module, new Set());
  const resolveModuleOperator = (operator: ModuleOperator): ResolvedModuleOperator => {
    const symbol = getLinkedModule(operator.module, root.name).visible.get(operator.operator);
    return { ...operator, key: symbol?.kind === "Definition" ? symbol.key : undefined };
  };
  const moduleOperators = [
    ...(options.moduleOperators ?? []),
    ...(traceOperator === undefined || isTraceLinkedLate ? [] : [traceOperator]),
  ].map(resolveModuleOperator);
  linkOrder.push(...linkOrder.splice(linkOrder.indexOf(linkedRoot), 1));
  if (warnings.length > 0 && !options.isSanyReported) options.print(formatSanyWarnings(warnings));
  options.onFrontEnd?.(warnings.length > 0);
  const runtimeInvariants = options.runtimeInvariants ?? [];
  let rootKeys: Pick<ReadonlyMap<string, string>, "get" | "has">;
  if (linkedRoot.visible.size > 512) {
    const preOverrides = new Map<string, string>();
    const postOverrides = new Map<string, string>();
    for (const invariant of runtimeInvariants) {
      if (invariant.module === undefined) continue;
      linkedModules.set(root.name, linkedRoot);
      const linked = getLinkedModule(invariant.module, root.name);
      linkOrder.splice(linkOrder.indexOf(linked), 1);
      const key = linked.visible.get(invariant.name)?.key;
      if (key !== undefined && getLinkedDefinition(key)) preOverrides.set(invariant.name, key);
    }
    for (const alias of ["<=", ">="] as const) {
      const symbol = linkedRoot.visible.get(alias);
      if (
        symbol !== undefined &&
        symbol.kind !== "Theorem" &&
        !(symbol.kind === "Builtin" && symbol.arity > 0)
      ) {
        const sanyName = getSanyName(alias);
        if (!linkedRoot.visible.has(sanyName)) postOverrides.set(sanyName, symbol.key);
      }
    }
    for (const constant of linkedRoot.constants) postOverrides.set(constant.name, constant.key);
    const rootKeyMap = new RootKeyMap(linkedRoot.visible, preOverrides, postOverrides);
    const layeredRootVisible =
      linkedRoot.visible instanceof LayeredSymbols ? linkedRoot.visible : undefined;
    for (const key of builtins.keys()) {
      const name = getKeyName(key);
      const sanyName = getSanyName(name);
      if (
        !rootKeyMap.has(sanyName) &&
        (layeredRootVisible !== undefined
          ? !layeredRootVisible.isBuiltin(name)
          : linkedRoot.visible.get(name)?.kind !== "Builtin")
      ) {
        postOverrides.set(sanyName, name);
      }
    }
    for (const operator of moduleOperators) {
      if (
        operator.kind !== "postcondition" &&
        operator.key !== undefined &&
        definitions.has(operator.key)
      ) {
        postOverrides.set(operator.operator, operator.key);
      }
    }
    rootKeys = rootKeyMap;
  } else {
    const rootKeysMap = new Map<string, string>();
    for (const invariant of runtimeInvariants) {
      if (invariant.module === undefined) continue;
      linkedModules.set(root.name, linkedRoot);
      const linked = getLinkedModule(invariant.module, root.name);
      linkOrder.splice(linkOrder.indexOf(linked), 1);
      const key = linked.visible.get(invariant.name)?.key;
      if (key !== undefined && getLinkedDefinition(key)) rootKeysMap.set(invariant.name, key);
    }
    // TLC's defns holds no theorem, so a name a root theorem shares with a Java override reaches the override.
    for (const [name, symbol] of linkedRoot.visible) {
      if (symbol.kind !== "Theorem" && !(symbol.kind === "Builtin" && symbol.arity > 0)) {
        rootKeysMap.set(getSanyName(name), symbol.key);
      }
    }
    for (const constant of linkedRoot.constants) rootKeysMap.set(constant.name, constant.key);
    // TLC's defns holds only the root's names and the Java overrides of every loaded module.
    for (const key of builtins.keys()) {
      const name = getKeyName(key);
      if (linkedRoot.visible.get(name)?.kind !== "Builtin" && !rootKeysMap.has(getSanyName(name))) {
        rootKeysMap.set(getSanyName(name), name);
      }
    }
    for (const operator of moduleOperators) {
      if (
        operator.kind !== "postcondition" &&
        operator.key !== undefined &&
        definitions.has(operator.key)
      ) {
        rootKeysMap.set(operator.operator, operator.key);
      }
    }
    rootKeys = rootKeysMap;
  }

  const assumptions: Assumption[] = [];
  const addAssumptions = (linked: LinkedModule, visited: Set<LinkedModule>) => {
    if (visited.has(linked)) return;
    visited.add(linked);
    for (const extended of linked.extended) addAssumptions(extended, visited);
    assumptions.push(...linked.module.assumptions);
  };
  addAssumptions(linkedRoot, new Set());
  const variables = linkedRoot.variables;

  const getSourceKey = (key: string) => {
    let source = key;
    for (let copy = copySources.get(source); copy; copy = copySources.get(source)) {
      source = copy.source;
    }
    return source;
  };
  const javaValues = new Map<Expression, Value>();
  const javaOverrides = linkOrder.flatMap((linked) => {
    const bytes = options.loadClass?.(linked.module.name);
    if (!bytes) return [];
    // TLC matches a method only to a definition the root module sees as originally defined in the class's module.
    const isVisibleInRoot = (name: string) => {
      const rootSymbol = linkedRoot.visible.get(name);
      const symbol = linked.visible.get(name);
      return (
        rootSymbol?.kind === "Definition" &&
        isSameRange(
          rootSymbol.sourceRange ?? rootSymbol.range,
          symbol?.sourceRange ?? symbol?.range,
        )
      );
    };
    const overridden = getModuleOverrides(linked.module, bytes, isVisibleInRoot);
    for (const [name, value] of overridden.values) {
      const key = linked.visible.get(name)?.key;
      for (const [definitionKey, definition] of definitions) {
        if (definition.kind !== "Operator" || getSourceKey(definitionKey) !== key) continue;
        let body = definition.body;
        javaValues.set(body, value);
        while (body.kind === "Let" && boundSubstitutions.lets.has(body)) {
          body = body.body;
          javaValues.set(body, value);
        }
      }
    }
    return overridden.overrides;
  });

  const applied = applyConfig(config, {
    root: linkedRoot,
    moduleSymbols: new Map([
      ...standardExports,
      ...[...linkedModules].map((entry): [string, Symbols] => [entry[0], entry[1].visible]),
      [root.name, linkedRoot.visible],
    ]),
    rootKeys,
    definitions,
    assumptions,
    builtins,
    copySources,
    exportedCopies,
    standardAliasBodies,
    operatorConstants: new Map(
      moduleOperators.flatMap((operator) =>
        getLinkedModule(operator.module, root.name).constants.flatMap(
          (constant): [string, Value][] => {
            const value = operator.constants?.[constant.name];
            return value === undefined ? [] : [[constant.key, value]];
          },
        ),
      ),
    ),
    javaValues,
    order,
    getDefinitionArity: (key) => definitions.getArity(key),
    getMaterializedDefinition: (key) => definitions.getMaterialized(key),
    isRootTheorem:
      linkedRoot.visible instanceof LayeredSymbols
        ? (name) => (linkedRoot.visible as LayeredSymbols).isTheorem(name)
        : undefined,
    getRootDefinitionArity:
      linkedRoot.visible instanceof LayeredSymbols
        ? (name) => (linkedRoot.visible as LayeredSymbols).getDefinitionArity(name)
        : undefined,
  });
  const constants = applied.constants;
  const bodyValues = applied.bodyValues;
  const substitutions = applied.substitutions;

  const replaceIntegersArithmetic = () => {
    for (const [name, builtin] of builtins) {
      const replacement = getIntegersArithmetic(builtin);
      if (replacement) builtins.set(name, replacement);
    }
  };
  // TLC's _TLCTrace and _Possible modules instance TLCExt, so Integers' Java methods override Naturals' arithmetic.
  if (traceFile !== undefined || config.possible.length > 0) replaceIntegersArithmetic();

  const variableIndex = getVariableIndex(
    variables,
    linkOrder.flatMap((linked) => linked.module.variables.map((variable) => variable.name)),
  );
  const runtimeModules = new Set(options.preparedModules?.map((prepared) => prepared.name));
  const programCodeCacheKey = order.getPreparedModule("ProgramCode")?.layout?.cacheKey;
  let factsCacheKey: string | undefined;
  let loadedCachedFacts: ReturnType<typeof loadCachedFactsImage>;
  const isStandardProgramLink =
    root.name === "Program" &&
    root.definitions.length === 1 &&
    root.definitions[0].name === "RootOrder" &&
    linkOrder.every(
      (linked) =>
        linked.module.name === "Program" ||
        linked.module.name === "ProgramCode" ||
        runtimeModules.has(linked.module.name) ||
        getStandardModule(linked.module.name) !== undefined,
    );
  if (
    programCodeCacheKey !== undefined &&
    isStandardProgramLink &&
    options.localFacts === undefined &&
    options.onLocalFacts === undefined &&
    areModuleUnitsEnabled()
  ) {
    const keyParts: string[] = [
      "facts",
      String(UNIT_FORMAT_VERSION),
      programCodeCacheKey,
      root.name,
      String(definitions.size),
      String(replacedDefinitions.size),
      String(assumptions.length),
      variables.join(","),
      ...linkOrder
        .filter((linked) => linked.module.name !== "ProgramCode")
        .map((linked) => `${linked.module.name}:${linked.module.definitions.length}`),
      ...[...substitutions.entries()]
        .toSorted((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
        .map(([k, v]) => `s:${k}=${v}`),
      ...[...constants.keys()].toSorted().map((k) => `c:${k}`),
      ...[...theorems.keys()].toSorted().map((k) => `t:${k}`),
      ...[...replacedDefinitions.keys()].toSorted().map((k) => `r:${k}`),
      ...[...originalNames.entries()]
        .toSorted((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
        .map(([k, v]) => `o:${k}=${v}`),
      ...[...builtins.entries()]
        .toSorted((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
        .map(
          ([k, b]) =>
            `b:${k}:${b.name}:${b.arity}:${b.isStateLevel ? 1 : 0}:${b.isActionLevel ? 1 : 0}:${b.isLevelConstant ? 1 : 0}:${b.isReplacedBodyAnalyzed ? 1 : 0}`,
        ),
    ];
    factsCacheKey = hashString(keyParts.join("\0"));
    loadedCachedFacts = loadCachedFactsImage(factsCacheKey);
  }
  const facts = createDefinitionFacts(
    {
      definitions,
      theorems,
      substitutions,
      constants,
      bodyValues,
      boundSubstitutions,
      variableIndex,
      originalNames,
      builtins,
      variables,
      replacedDefinitions,
    },
    assumptions.map((assumption) => assumption.expression),
    preparedFacts,
    [...letOwners],
    options.localFacts,
    options.onLocalFacts,
    loadedCachedFacts,
    factsCacheKey !== undefined && loadedCachedFacts === undefined
      ? (computed) => saveCachedFactsImage(factsCacheKey, computed)
      : undefined,
  );
  const runtimeVariables = RUNTIME_VARIABLES.filter((name) => builtins.has(name));
  const runtimeVariableName = new RegExp(`\\b(?:${runtimeVariables.join("|")})\\b`);
  const isPreparedLevelsLinked =
    runtimeVariables.length === 0 ||
    preparedTextModules.every(
      (prepared) =>
        prepared.hasRuntimeVariables === false || !runtimeVariableName.test(prepared.text),
    );
  const getPreparedLevels = (name: string) =>
    isPreparedLevelsLinked ? getOwnPreparedLevels(name) : undefined;
  const analyzer = createLevelAnalyzer({
    // TLC's getLevelBound counts a theorem's arguments but not its body.
    constants: new Map([...constants.keys(), ...theorems.keys()].map((key) => [key, 0])),
    variables: new Set([...variables, ...runtimeVariables]),
    getDefinition: (name) => {
      const key = substitutions.get(name) ?? name;
      return definitions.get(key) ?? getReplacedLevelDefinition(key, name);
    },
    getPreparedLevels,
    instances: instanceLevels.instances,
    recursiveSections,
  });
  const environment: Environment = {
    runtime,
    compiler: {
      getEntryCode,
      generateOperator,
      compileEnabled,
      holdsComposition,
      ...(options.natives?.createNativeCompiler() ?? {
        getNativeOperatorCode: () => undefined,
        getNativeOperatorCount: () => 0,
      }),
    },
    definitions,
    theorems,
    rootKeys,
    builtins,
    replacedDefinitions,
    constants,
    bodyValues,
    substitutions,
    overriddenOperatorConstants: applied.overriddenOperatorConstants,
    reevaluatedSubstitutes: new Map(),
    instanceNames,
    standardAliasBodies,
    variables,
    variableIndex,
    originalNames,
    variableLocations: linkedRoot.variableLocations,
    facts,
    narrowDefinitions,
    // eslint-disable-next-line unicorn/no-new-array
    startupValues: new Array<Value | undefined>(facts.ids.size).fill(undefined),
    // eslint-disable-next-line unicorn/no-new-array
    preparedStartup: new Array<ReadonlyMap<Definition, Value> | undefined>(facts.ids.size).fill(
      undefined,
    ),
    deferredStartup: new DeferredStartupTable(facts.ids),
    startupErrors: [],
    tlcEvalValues: new WeakMap(),
    substitutedDefinitions,
    enabledSubstitutions,
    boundSubstitutions,
    instanceParams,
    evaluators: new WeakMap(),
    entryEvaluators: new WeakMap(),
    operatorCodes: new WeakMap(),
    definitionEvaluators: new WeakMap(),
    levelBounds: new WeakMap(),
    initRunners: new WeakMap(),
    nextRunners: new WeakMap(),
    getOperatorLevels: analyzer.getOperatorLevels,
    getPreparedLevels,
    sanyLevels: createLevelAnalyzer({
      constants: new Map([...constants.keys()].map((key) => [key, 0])),
      variables: new Set(variables),
      getDefinition: (name) => definitions.get(name) ?? getReplacedLevelDefinition(name, name),
      getPreparedLevels,
      instances: instanceLevels.instances,
      recursiveSections,
    }),
    instances: instanceLevels.instances,
    recursiveSections,
    runtimeModules,
    getLetOrder: order.getLetOrder,
    definitionThunks: new WeakSet(),
    recursiveLetBodies: new WeakSet(),
    keptLazyExpressions: new WeakSet(),
    unchangedWrappers: new WeakMap(),
    enabledUnchangedWrappers: new WeakMap(),
    isCodeGenerationAllowed: getIsCodeGenerationAllowed(),
    programCodeCacheKey,
  };
  if (exportChecks?.tables instanceof ExportTables) {
    environment.releaseExportInput = exportChecks.tables.createRelease(environment);
  }
  for (const values of preparedValues) {
    for (const definition of values.keys()) {
      const id = facts.ids.get(definition);
      if (id === undefined) continue;
      environment.preparedStartup[id] = values;
    }
  }
  const getSubstitute = (key: string) => {
    const target = substitutions.get(key);
    if (target === undefined || definitions.getArity(target) !== 0) return undefined;
    const definition = definitions.get(target);
    return definition?.kind === "Function" ||
      (definition?.kind === "Operator" && definition.params.length === 0)
      ? definition
      : undefined;
  };
  const substitutes = new Map(
    linkedRoot.constants.flatMap((constant): [string, StartupSubstitute][] => {
      const target = substitutions.get(constant.key);
      const definition = getSubstitute(constant.key);
      return target !== undefined && definition
        ? [[constant.key, { key: constant.key, target, definition }]]
        : [];
    }),
  );
  // TLC's Tool#lookup evaluates the body of a substituted name's OpDefNode on each reference, so each substitute here is a copy without a startup value.
  for (const [key, target] of substitutions) {
    const definition = getSubstitute(key);
    if (definition && !environment.constants.has(target)) {
      environment.reevaluatedSubstitutes.set(key, { ...definition, body: definition.body });
    }
  }
  if (runtime.version !== "1.7.4") runtime.isStarted = true;
  const instantiated = new Set([
    ...linkOrder.flatMap((linked) => linked.module.instances.map((instance) => instance.module)),
    ...locallyInstantiated,
  ]);
  const isProcessedAtStartup = (linked: LinkedModule) =>
    !instantiated.has(linked.module.name) || linked.declarations.length === 0;
  const getModuleName = (linked: LinkedModule) =>
    linked === linkedRoot ? undefined : linked.module.name;
  const getStartupModules = (linked: LinkedModule): LinkedModule[] =>
    linked.modules.size === 0
      ? [linked]
      : [
          linked,
          ...order.getInnerModuleOrder(getModuleName(linked)).flatMap((name) => {
            const nested = linked.modules.get(name);
            return nested ? getStartupModules(nested) : [];
          }),
        ];
  const nestedModules = new Set(linkOrder.flatMap((linked) => [...linked.modules.values()]));
  const getDefinitionKey = (linked: LinkedModule, name: string) =>
    linked.visible.get(name)?.key ?? name;
  const hasSkippedOrigins = linkOrder.some((linked) => !isProcessedAtStartup(linked));
  let skippedOriginKeys: Set<string> | undefined;
  if (hasSkippedOrigins) {
    const getOwnDefinitionOrder = order.createDefinitionOrder();
    skippedOriginKeys = new Set<string>();
    for (let index = 0; index < linkOrder.length; index++) {
      const linked = linkOrder[index];
      const isProcessed = isProcessedAtStartup(linked);
      const ownNames = getOwnDefinitionOrder(getModuleName(linked));
      for (let nameIndex = 0; nameIndex < ownNames.length; nameIndex++) {
        const key = getDefinitionKey(linked, ownNames[nameIndex]);
        if (isProcessed) skippedOriginKeys.delete(key);
        else skippedOriginKeys.add(key);
      }
    }
  }
  const isKeyProcessedAtStartup = (key: string, fallbackLinked: LinkedModule) =>
    skippedOriginKeys === undefined
      ? isProcessedAtStartup(fallbackLinked)
      : !skippedOriginKeys.has(key);
  const getStartupDefinitions = (linked: LinkedModule, names: readonly string[]) => {
    const result: StartupDefinition[] = [];
    for (let index = 0; index < names.length; index++) {
      const key = getDefinitionKey(linked, names[index]);
      if (constants.has(key)) continue;
      const isOverride = substitutions.has(key);
      const definition = isOverride ? getSubstitute(key) : definitions.get(key);
      if (definition === undefined) continue;
      if (definition.kind === "Operator" && definition.params.length > 0) continue;
      if (!isKeyProcessedAtStartup(key, linked)) continue;
      result.push({ definition, isOverride });
    }
    return result;
  };
  let hasZeroArityOverride = false;
  for (const key of substitutions.keys()) {
    if (definitions.has(key) && getSubstitute(key) !== undefined) {
      hasZeroArityOverride = true;
      break;
    }
  }
  const processedExportEagers = new Map<Symbols, readonly StartupDefinition[]>();
  const getFastStartupDefinitions = (
    linked: LinkedModule,
  ): { definitions: StartupDefinition[]; deferredIds: number[] } | undefined => {
    const visibleSymbols = linked.visible;
    if (!hasSymbolsAbove(visibleSymbols, 512) || environment.runtimeModules.size === 0) {
      return undefined;
    }
    const result: StartupDefinition[] = [];
    const deferredIds: number[] = [];
    const eagerEntries: StartupDefinition[] = [];
    let ownDefs: Set<Definition> | undefined;
    const isOwnModuleDefinition = (definition: Definition): boolean => {
      const modDefs = linked.module.definitions;
      const lazyMeta = getLazyDefinitionList(modDefs);
      if (lazyMeta !== undefined) {
        return (
          getLazyBodiesGroup(definition) === lazyMeta.lazyBodies ||
          lazyMeta.extraDefs.includes(definition)
        );
      }
      return (ownDefs ??= new Set(modDefs)).has(definition);
    };
    const canOrderOwnEager =
      linked.module.instances.length === 0 &&
      linked.module.modules.length === 0 &&
      linked.module.theorems.length === 0 &&
      linked.module.assumptions.every((assumption) => assumption.name === undefined);
    let canOrderMultipleEager = canOrderOwnEager;
    const processEntry = (
      key: string,
      definition: Definition,
      isOverride: boolean,
      isInherited: boolean,
    ): boolean => {
      if (definition.kind === "Operator" && definition.params.length > 0) return true;
      if (!isKeyProcessedAtStartup(key, linked)) return true;
      if (!isOverride) {
        const defId = facts.ids.get(definition);
        if (defId !== undefined) {
          if (environment.preparedStartup[defId] !== undefined) return true;
          const bodyModule = getBodyModule(definition) ?? "";
          if (environment.runtimeModules.has(bodyModule) || bodyModule === "ProgramCode") {
            const status = facts.getFastStartupStatus(defId);
            if (status === 0) return true;
            if (status === 1) {
              deferredIds.push(defId);
              return true;
            }
          }
        }
      }
      if (!isEvaluatedAtStartup(definition, environment)) {
        return true;
      }
      const bodyModule = getBodyModule(definition) ?? "";
      const isDeferrableModule =
        environment.runtimeModules.has(bodyModule) || bodyModule === "ProgramCode";
      if (
        isOverride ||
        !isDeferrableModule ||
        hasShownExcept(definition, environment) !== false ||
        isImpureDefinition(definition, environment, "varying")
      ) {
        if (
          isOverride &&
          isDeferrableModule &&
          hasShownExcept(definition, environment) === false &&
          !isImpureDefinition(definition, environment, "varying")
        ) {
          result.push({ definition, isOverride });
        } else {
          if (
            isOverride ||
            isInherited ||
            definition.isRecursive ||
            !isOwnModuleDefinition(definition)
          ) {
            canOrderMultipleEager = false;
          }
          eagerEntries.push({ definition, isOverride });
          if (eagerEntries.length > 1 && !canOrderMultipleEager) return false;
        }
      } else {
        const defId = facts.ids.get(definition);
        if (defId !== undefined) deferredIds.push(defId);
        else result.push({ definition, isOverride });
      }
      return true;
    };
    const processSymbol = (symbol: ModuleSymbol, isInherited: boolean): boolean => {
      if (symbol.arity > 0 || symbol.kind !== "Definition") return true;
      const key = symbol.key;
      if (constants.has(key)) return true;
      const isOverride = substitutions.has(key);
      const definition = isOverride ? getSubstitute(key) : definitions.get(key);
      if (definition === undefined) return true;
      return processEntry(key, definition, isOverride, isInherited);
    };
    const isSkippingDeferredLayers = skippedOriginKeys === undefined;
    let inheritedEagers: readonly StartupDefinition[] | undefined;
    if (visibleSymbols instanceof LayeredSymbols) {
      const upperOwns: Map<string, ModuleSymbol>[] = [];
      const upperLazies: LazyDefinitionLayer[] = [];
      const isShadowedByUpper = (name: string) => {
        for (let upperIndex = 0; upperIndex < upperOwns.length; upperIndex++) {
          if (upperOwns[upperIndex].has(name)) return true;
        }
        for (let upperIndex = 0; upperIndex < upperLazies.length; upperIndex++) {
          const upperLazy = upperLazies[upperIndex];
          const upperKey = `${name}${upperLazy.suffix}`;
          if (upperLazy.definitions.has(upperKey) || upperLazy.replacedDefinitions.has(upperKey)) {
            return true;
          }
        }
        return false;
      };
      let current: Symbols | undefined = visibleSymbols;
      while (current !== undefined) {
        const isInheritedLayer = current !== visibleSymbols && current !== linked.exported;
        if (isInheritedLayer && isSkippingDeferredLayers) {
          const skipped = processedExportEagers.get(current);
          if (skipped !== undefined) {
            if (skipped.length > 0) {
              if (!canOrderMultipleEager) return undefined;
              for (let index = 0; index < skipped.length; index++) {
                if (isShadowedByUpper(skipped[index].definition.name)) return undefined;
              }
              inheritedEagers = skipped;
            }
            break;
          }
        }
        if (current instanceof LayeredSymbols) {
          for (const [name, symbol] of current.own) {
            if (symbol.arity > 0 || symbol.kind !== "Definition") continue;
            if (isShadowedByUpper(name)) continue;
            if (!processSymbol(symbol, isInheritedLayer)) return undefined;
          }
          if (current.own.size > 0) upperOwns.push(current.own);
          const lazy = current.lazy;
          if (lazy !== undefined) {
            const defs = lazy.zeroArityDefinitions;
            const modDefs = lazy.moduleDefinitions;
            const positions = lazy.zeroArityPositions;
            const lazyMeta = defs === undefined ? getLazyDefinitionList(modDefs) : undefined;
            const zeroCount = defs !== undefined ? defs.length : positions.length;
            const suffix = lazy.suffix;
            const hasUpper = upperOwns.length > 0 || upperLazies.length > 0;
            const lazyModuleName = suffix.startsWith("@") ? suffix.slice(1) : "";
            const isDeferrableLazy =
              lazyModuleName === "ProgramCode" || environment.runtimeModules.has(lazyModuleName);
            const hasConstants = constants.size > 0;
            let hasMatchingConstant = false;
            if (hasConstants) {
              const suffixLen = suffix.length;
              for (const constantKey of constants.keys()) {
                if (constantKey.endsWith(suffix)) {
                  const shortName = constantKey.slice(0, constantKey.length - suffixLen);
                  if (lazy.table.getIndex(shortName) !== -1) {
                    hasMatchingConstant = true;
                    break;
                  }
                }
              }
            }
            let hasMatchingOverride = false;
            if (hasZeroArityOverride) {
              const suffixLen = suffix.length;
              for (const overrideKey of substitutions.keys()) {
                if (overrideKey.endsWith(suffix)) {
                  const shortName = overrideKey.slice(0, overrideKey.length - suffixLen);
                  if (lazy.table.getIndex(shortName) !== -1) {
                    hasMatchingOverride = true;
                    break;
                  }
                }
              }
            }
            const preparedStartup = environment.preparedStartup;
            if (
              skippedOriginKeys === undefined &&
              !hasMatchingConstant &&
              !hasMatchingOverride &&
              isDeferrableLazy
            ) {
              const factIds = facts.ids;
              const factDefs = facts.definitions;
              const factTotal = factDefs.length;
              const getLazyIdAtPos = lazyMeta !== undefined ? facts.getLazyIdAtPos : undefined;
              const lazyGroup = lazyMeta?.lazyBodies;
              const baseDefId =
                getLazyIdAtPos !== undefined
                  ? -1
                  : modDefs.length > 0
                    ? (factIds.get(modDefs[0]) ?? -1)
                    : -1;
              const isOnlyCoreUpper =
                upperLazies.length === 0 &&
                upperOwns.length === 1 &&
                upperOwns[0] === coreOperatorMap;
              const singleUpperOwn =
                upperLazies.length === 0 && upperOwns.length === 1 ? upperOwns[0] : undefined;
              const skipUpperNameCheck =
                !hasUpper || (isOnlyCoreUpper && !lazy.table.hasNonIdentifierName);
              const getNameAt = lazyMeta?.getNameAt;
              for (let index = 0; index < zeroCount; index++) {
                const pos = positions[index];
                let defName: string | undefined;
                if (!skipUpperNameCheck) {
                  defName =
                    defs !== undefined
                      ? defs[index].name
                      : getNameAt !== undefined
                        ? getNameAt(pos)
                        : modDefs[pos].name;
                  if (isOnlyCoreUpper) {
                    const firstChar = defName.charCodeAt(0);
                    if (
                      !(
                        (firstChar >= 65 && firstChar <= 90) ||
                        (firstChar >= 97 && firstChar <= 122) ||
                        firstChar === 95
                      ) &&
                      coreOperatorMap.has(defName)
                    ) {
                      continue;
                    }
                  } else if (singleUpperOwn !== undefined) {
                    if (singleUpperOwn.has(defName)) continue;
                  } else if (isShadowedByUpper(defName)) {
                    continue;
                  }
                }
                let defId: number | undefined;
                if (getLazyIdAtPos !== undefined && lazyGroup !== undefined) {
                  const mapped = getLazyIdAtPos(lazyGroup, pos);
                  if (mapped >= 0) {
                    defId = mapped;
                  } else {
                    const def = modDefs[pos];
                    defId = factIds.get(def);
                  }
                } else {
                  const def = defs !== undefined ? defs[index] : modDefs[pos];
                  const seqId = baseDefId >= 0 ? baseDefId + pos : -1;
                  defId =
                    seqId >= 0 && seqId < factTotal && factDefs[seqId] === def
                      ? seqId
                      : factIds.get(def);
                }
                if (defId !== undefined) {
                  if (preparedStartup[defId] !== undefined) continue;
                  const status = facts.getFastStartupStatus(defId);
                  if (status === 0) continue;
                  if (status === 1) {
                    deferredIds.push(defId);
                    continue;
                  }
                }
                const def = defs !== undefined ? defs[index] : modDefs[pos];
                const resolvedName =
                  defName ??
                  (defs !== undefined
                    ? defs[index].name
                    : getNameAt !== undefined
                      ? getNameAt(pos)
                      : modDefs[pos].name);
                if (!processEntry(`${resolvedName}${suffix}`, def, false, isInheritedLayer)) {
                  return undefined;
                }
              }
            } else {
              const getNameAt = lazyMeta?.getNameAt;
              for (let index = 0; index < zeroCount; index++) {
                const pos = positions[index];
                const defName =
                  defs !== undefined
                    ? defs[index].name
                    : getNameAt !== undefined
                      ? getNameAt(pos)
                      : modDefs[pos].name;
                if (hasUpper && isShadowedByUpper(defName)) continue;
                const key = `${defName}${suffix}`;
                if (hasConstants && constants.has(key)) continue;
                const isOverride = hasZeroArityOverride && substitutions.has(key);
                const definition = isOverride
                  ? getSubstitute(key)
                  : defs !== undefined
                    ? defs[index]
                    : modDefs[pos];
                if (definition === undefined) continue;
                if (!processEntry(key, definition, isOverride, isInheritedLayer)) return undefined;
              }
            }
            upperLazies.push(lazy);
          }
          current = current.parent;
        } else {
          for (const [name, symbol] of current) {
            if (symbol.arity > 0 || symbol.kind !== "Definition") continue;
            if (isShadowedByUpper(name)) continue;
            if (!processSymbol(symbol, isInheritedLayer)) return undefined;
          }
          break;
        }
      }
    } else {
      for (const symbol of visibleSymbols.values()) {
        if (!processSymbol(symbol, false)) return undefined;
      }
    }
    const totalEagers = (inheritedEagers?.length ?? 0) + eagerEntries.length;
    if (totalEagers > 1) {
      if (!canOrderMultipleEager) return undefined;
      for (let index = 0; index < eagerEntries.length; index++) {
        const name = eagerEntries[index].definition.name;
        if (
          linked.extended.some((ext) => ext.exported.has(name)) ||
          builtins.has(name) ||
          getStandardModule(name) !== undefined
        ) {
          return undefined;
        }
      }
      if (eagerEntries.length > 1) {
        eagerEntries.sort((left, right) =>
          isBefore(left.definition.location, right.definition.location)
            ? -1
            : isBefore(right.definition.location, left.definition.location)
              ? 1
              : 0,
        );
      }
    }
    const allEagers: StartupDefinition[] = [];
    if (inheritedEagers !== undefined) {
      for (let index = 0; index < inheritedEagers.length; index++) {
        allEagers.push(inheritedEagers[index]);
        result.push(inheritedEagers[index]);
      }
    }
    for (let index = 0; index < eagerEntries.length; index++) {
      allEagers.push(eagerEntries[index]);
      result.push(eagerEntries[index]);
    }
    if (isSkippingDeferredLayers && linked.exported instanceof LayeredSymbols) {
      processedExportEagers.set(linked.exported, allEagers);
    }
    return { definitions: result, deferredIds };
  };
  // TLC's SpecProcessor#processConstantDefns walks a module's whole context, inherited constants and definitions too, and skips each definition by the module it comes from.
  const getStartupModuleList = (modules: readonly LinkedModule[]) =>
    modules
      .filter((linked) => !nestedModules.has(linked) && isProcessedAtStartup(linked))
      .flatMap(getStartupModules)
      .map((linked): StartupModule => {
        const moduleSubstitutes = new Map(
          linked.constants.flatMap((constant): [string, StartupSubstitute][] => {
            const substitute = substitutes.get(constant.key);
            return substitute ? [[constant.name, substitute]] : [];
          }),
        );
        const fastDefinitions = getFastStartupDefinitions(linked);
        return {
          substitutes:
            moduleSubstitutes.size === 0
              ? []
              : order
                  .getDeclarationOrder("constant", getModuleName(linked))
                  .flatMap((name) => moduleSubstitutes.get(name) ?? []),
          definitions:
            fastDefinitions?.definitions ??
            getStartupDefinitions(linked, order.getDefinitionOrder(getModuleName(linked))),
          deferredIds: fastDefinitions?.deferredIds,
          getOrderedDefinitions:
            fastDefinitions === undefined
              ? undefined
              : () =>
                  getStartupDefinitions(linked, order.getDefinitionOrder(getModuleName(linked))),
        };
      });
  return {
    environment,
    assumptions,
    instanceActions,
    startupModules: getStartupModuleList(linkOrder),
    javaOverrides,
    moduleOperators,
    runtimeInvariants,
    rootName: root.name,
    linkTraceOperator:
      traceOperator === undefined || !isTraceLinkedLate
        ? undefined
        : () => {
            const operator = resolveModuleOperator(traceOperator);
            for (const constant of getLinkedModule(operator.module, root.name).constants) {
              const value = operator.constants?.[constant.name];
              if (value !== undefined) constants.set(constant.key, value);
            }
            replaceIntegersArithmetic();
            return operator;
          },
  };
};
