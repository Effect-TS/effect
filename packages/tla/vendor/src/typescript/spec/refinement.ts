import { createHash } from "node:crypto";
import type { Expression, Module } from "../../ast";
import { checkSequentially, type CheckResult } from "../../check";
import { parseConfig } from "../../config";
import { TlaTypeScriptError } from "../../errors";
import { parseModule } from "../../parser";
import type { GraphState, StateGraph } from "../../state-graph";
import { formatValue, isFunctionValue, toFiniteFunction, type Value } from "../../values";
import { joinPath } from "../common-js";
import type { ProgramSystem } from "../system";
import type { JsTlaSpec } from "./compile";
import type { ModelRefinement } from "./frame";

export interface PreparedRefinement {
  readonly name: string;
  readonly index: number;
  readonly moduleName: string;
  readonly variables: readonly string[];
  readonly constants: readonly string[];
  readonly spec: string | undefined;
  readonly initName: string;
  readonly nextName: string;
  readonly hasLiveness: boolean;
  readonly fingerprint: string;
  readonly extraConfigLines: readonly string[];
  readonly loadModule: (name: string) => string | undefined;
}

const hashParts = (parts: readonly string[]): string => {
  const hash = createHash("sha256");
  for (const part of parts) {
    hash.update(String(part.length));
    hash.update(":");
    hash.update(part);
  }
  return hash.digest("hex");
};

const hasLivenessInExpression = (
  expression: Expression,
  operators: ReadonlyMap<string, Expression>,
  visited: Set<string>,
): boolean => {
  switch (expression.kind) {
    case "Eventually":
    case "WeakFairness":
    case "StrongFairness":
    case "AngleAction":
      return true;
    case "And":
    case "Or":
      return expression.operands.some((operand) =>
        hasLivenessInExpression(operand, operators, visited),
      );
    case "Always":
      if (expression.expression.kind === "BoxAction") return false;
      return hasLivenessInExpression(expression.expression, operators, visited);
    case "BoxAction":
      return false;
    case "Identifier": {
      const target = operators.get(expression.name);
      if (target === undefined || visited.has(expression.name)) return false;
      visited.add(expression.name);
      return hasLivenessInExpression(target, operators, visited);
    }
    case "Apply": {
      if (expression.operator === "~>" || expression.operator === "-+->") return true;
      if (expression.args.some((arg) => hasLivenessInExpression(arg, operators, visited))) {
        return true;
      }
      const target = operators.get(expression.operator);
      if (target === undefined || visited.has(expression.operator)) return false;
      visited.add(expression.operator);
      return hasLivenessInExpression(target, operators, visited);
    }
    case "Let":
      return (
        expression.definitions.some(
          (def) => def.kind === "Operator" && hasLivenessInExpression(def.body, operators, visited),
        ) || hasLivenessInExpression(expression.body, operators, visited)
      );
    case "If":
      return (
        hasLivenessInExpression(expression.condition, operators, visited) ||
        hasLivenessInExpression(expression.consequent, operators, visited) ||
        hasLivenessInExpression(expression.alternative, operators, visited)
      );
    case "Forall":
    case "Exists":
    case "UnboundedQuantifier":
      return hasLivenessInExpression(expression.body, operators, visited);
    case "Label":
      return hasLivenessInExpression(expression.body, operators, visited);
    default:
      return false;
  }
};

const specHasLiveness = (parsed: Module, specName: string | undefined): boolean => {
  if (specName === undefined) return false;
  const operators = new Map<string, Expression>();
  for (const def of parsed.definitions) {
    if (def.kind === "Operator") operators.set(def.name, def.body);
  }
  const body = operators.get(specName);
  if (body === undefined) return true;
  return hasLivenessInExpression(body, operators, new Set([specName]));
};

const getDirectory = (filePath: string) => {
  const slash = filePath.lastIndexOf("/");
  return slash === -1 ? "." : slash === 0 ? "/" : filePath.slice(0, slash);
};

const resolveTargetPath = (fileName: string, target: string, system: ProgramSystem): string => {
  const resolvedEntry = system.resolvePath(fileName);
  const directory = getDirectory(resolvedEntry);
  const candidate = target.startsWith("/") ? target : joinPath(directory, target);
  const resolved = system.resolvePath(candidate);
  if (system.fileExists(resolved)) return resolved;
  // Also try relative to cwd or raw target path in memory systems.
  if (system.fileExists(candidate)) return candidate;
  const fallback = system.resolvePath(target);
  if (system.fileExists(fallback)) return fallback;
  return resolved;
};

const isTlaPath = (path: string) => /\.tla$/i.test(path);

const isTypeScriptPath = (path: string) => /\.[cm]?[jt]sx?$/i.test(path);

const prepareTlaRefinement = (
  refinement: ModelRefinement,
  index: number,
  targetPath: string,
  system: ProgramSystem,
): PreparedRefinement => {
  const source = system.readFile(targetPath);
  if (source === undefined) {
    throw new TlaTypeScriptError(
      `@refines can't read ${refinement.target} (resolved to ${targetPath})`,
    );
  }
  const parsed = parseModule(source);
  const moduleName = parsed.name;
  const variables = parsed.variables.map((variable) => variable.name);
  if (variables.length === 0) {
    throw new TlaTypeScriptError(
      `@refines target ${refinement.target} declares no VARIABLES to map to`,
    );
  }
  const directory = getDirectory(targetPath);
  const cfgPath = targetPath.replace(/\.tla$/i, ".cfg");
  const cfgText = system.readFile(cfgPath);
  const parsedCfg = cfgText === undefined ? undefined : parseConfig(cfgText);
  const initName = parsedCfg?.init ?? "Init";
  const nextName = parsedCfg?.next ?? "Next";
  const spec =
    refinement.spec ??
    (parsedCfg?.init === undefined &&
    parsedCfg?.next === undefined &&
    parsedCfg?.specification !== undefined
      ? parsedCfg.specification
      : undefined);
  const definedNames = new Set(
    parsed.definitions.flatMap((def) => (def.kind === "Operator" ? [def.name] : [])),
  );
  if (spec !== undefined) {
    if (!definedNames.has(spec)) {
      throw new TlaTypeScriptError(`@refines target ${refinement.target} doesn't define ${spec}`);
    }
  } else {
    if (!definedNames.has(initName)) {
      throw new TlaTypeScriptError(
        `@refines target ${refinement.target} doesn't define ${initName}`,
      );
    }
    if (!definedNames.has(nextName)) {
      throw new TlaTypeScriptError(
        `@refines target ${refinement.target} doesn't define ${nextName}`,
      );
    }
  }
  const extraConfigLines =
    parsedCfg === undefined ? [] : parsedCfg.rawConstants.map((line) => `CONSTANT ${line}`);
  const constants = parsed.constants
    .map((constant) => constant.name)
    .filter((name) => name !== "TsNull" && name !== "TsUndefined");
  const fingerprintParts: string[] = [
    "tla",
    targetPath,
    spec ?? "",
    initName,
    nextName,
    source,
    cfgText ?? "",
  ];
  for (const ext of parsed.extends) {
    const sibling = joinPath(directory, `${ext}.tla`);
    const siblingSource = system.readFile(sibling);
    if (siblingSource !== undefined) {
      fingerprintParts.push(ext, siblingSource);
    }
  }
  const loadModule = (name: string): string | undefined => {
    if (name === moduleName) return source;
    const sibling = joinPath(directory, `${name}.tla`);
    return system.readFile(sibling);
  };
  return {
    name: refinement.name,
    index,
    moduleName,
    variables,
    constants,
    spec,
    initName,
    nextName,
    hasLiveness: specHasLiveness(parsed, spec),
    fingerprint: hashParts(fingerprintParts),
    extraConfigLines,
    loadModule,
  };
};

const formatRecordValue = (record: Record<string, Value>, variables: readonly string[]): string => {
  const fields = variables.map((name) => `${name} |-> ${formatValue(record[name])}`);
  return `[${fields.join(", ")}]`;
};

const valueToRecordFields = (value: Value): Record<string, Value> | undefined => {
  if (!isFunctionValue(value)) return undefined;
  const fn = toFiniteFunction(value);
  if (fn.domain.length === 0) return {};
  const record: Record<string, Value> = {};
  for (let i = 0; i < fn.domain.length; i++) {
    const key = fn.domain[i];
    if (typeof key !== "string") return undefined;
    record[key] = fn.range[i];
  }
  return record;
};

const prepareTsRefinement = (
  refinement: ModelRefinement,
  index: number,
  targetPath: string,
  system: ProgramSystem,
  compileAbstract: (
    source: string,
    fileName: string,
    refiningStack: ReadonlySet<string>,
  ) => { spec: JsTlaSpec; variables: readonly string[]; hasView: boolean },
  refiningStack: ReadonlySet<string>,
): PreparedRefinement => {
  if (refiningStack.has(targetPath)) {
    throw new TlaTypeScriptError(`@refines forms a cycle involving ${refinement.target}`);
  }
  if (refinement.spec !== undefined && refinement.spec !== "Spec") {
    throw new TlaTypeScriptError(
      `@refines target ${refinement.target} is a TypeScript model; omit the spec name or use Spec`,
    );
  }
  const source = system.readFile(targetPath);
  if (source === undefined) {
    throw new TlaTypeScriptError(
      `@refines can't read ${refinement.target} (resolved to ${targetPath})`,
    );
  }
  const nextStack = new Set(refiningStack);
  nextStack.add(targetPath);
  const compiled = compileAbstract(source, targetPath, nextStack);
  let variables: string[] = compiled.hasView ? [] : [...compiled.variables];
  if (!compiled.hasView && variables.length === 0) {
    throw new TlaTypeScriptError(
      `@refines target ${refinement.target} has no state variables or @view to map to`,
    );
  }

  const stateByFp = new Map<bigint, string>();
  const initialStates = new Set<string>();
  const edges = new Map<string, Set<string>>();

  const recordState = (state: GraphState): string => {
    const existing = stateByFp.get(state.fingerprint);
    if (existing !== undefined) return existing;
    let record: Record<string, Value> | undefined;
    if (compiled.hasView) {
      const viewVal = state.getView?.();
      if (viewVal === undefined) {
        throw new TlaTypeScriptError(
          `@refines target ${refinement.target} produced a state without a @view value`,
        );
      }
      record = valueToRecordFields(viewVal);
      if (record === undefined) {
        throw new TlaTypeScriptError(
          `@refines target ${refinement.target}'s @view must return an object to refine against`,
        );
      }
      if (variables.length === 0) {
        variables = Object.keys(record).sort();
        if (variables.length === 0) {
          throw new TlaTypeScriptError(
            `@refines target ${refinement.target}'s @view returned an empty object with no fields to map to`,
          );
        }
      }
    } else {
      record = state.getAlias();
      if (record === undefined) {
        throw new TlaTypeScriptError(
          `@refines target ${refinement.target} produced a state without an alias record`,
        );
      }
    }
    const formatted = formatRecordValue(record, variables);
    stateByFp.set(state.fingerprint, formatted);
    return formatted;
  };

  const stateGraph: StateGraph = {
    addInitialState(state) {
      initialStates.add(recordState(state));
    },
    addStep(state, successor) {
      const from = recordState(state);
      const to = recordState(successor);
      let targets = edges.get(from);
      if (targets === undefined) {
        targets = new Set<string>();
        edges.set(from, targets);
      }
      targets.add(to);
    },
  };

  const result = checkSequentially(
    {
      ...compiled.spec,
      stateGraph,
      onPrint: () => {},
      onProgress: () => {},
    },
    Date.now(),
    Date,
    { isTypedTierSkipped: true },
  ) as CheckResult;

  if (result.status !== "success") {
    throw new TlaTypeScriptError(
      `@refines target ${refinement.target} failed model checking: ${result.failure?.message ?? result.status}`,
    );
  }
  if (variables.length === 0) {
    throw new TlaTypeScriptError(
      `@refines target ${refinement.target} has no reachable states to map to`,
    );
  }

  const moduleName = `RefinementAbstract${index + 1}`;
  const stateTuple = `[${variables.map((v) => `${v} |-> ${v}`).join(", ")}]`;
  const nextTuple = `[${variables.map((v) => `${v} |-> ${v}'`).join(", ")}]`;
  const varsTuple = `<<${variables.join(", ")}>>`;
  const initBody =
    initialStates.size === 0 ? "FALSE" : `${stateTuple} \\in {${[...initialStates].join(", ")}}`;
  const edgeEntries = [...edges].map(
    ([from, targets]) => `<<${from}, {${[...targets].join(", ")}}>>`,
  );
  const edgesDef =
    edgeEntries.length === 0
      ? "AbstractEdges == <<>>"
      : `AbstractEdges == <<\n  ${edgeEntries.join(",\n  ")}\n>>`;
  const nextBody =
    edgeEntries.length === 0
      ? "FALSE"
      : `RefinementStepHolds(AbstractEdges, ${stateTuple}, ${nextTuple})`;

  const abstractModuleSource = [
    `---- MODULE ${moduleName} ----`,
    "EXTENDS TLC, ESCanonical",
    "CONSTANTS TsNull, TsUndefined",
    `VARIABLES ${variables.join(", ")}`,
    edgesDef,
    `Init == ${initBody}`,
    `Next == ${nextBody}`,
    `Spec == Init /\\ [][Next]_${varsTuple}`,
    "====",
  ].join("\n");

  return {
    name: refinement.name,
    index,
    moduleName,
    variables,
    constants: [],
    spec: refinement.spec,
    initName: "Init",
    nextName: "Next",
    hasLiveness: false,
    fingerprint: hashParts(["ts", targetPath, refinement.spec ?? "", abstractModuleSource]),
    extraConfigLines: [],
    loadModule: (name) => (name === moduleName ? abstractModuleSource : undefined),
  };
};

export const prepareRefinements = (
  refinements: readonly ModelRefinement[],
  fileName: string,
  system: ProgramSystem,
  compileAbstract: (
    source: string,
    fileName: string,
    refiningStack: ReadonlySet<string>,
  ) => { spec: JsTlaSpec; variables: readonly string[]; hasView: boolean },
  refiningStack: ReadonlySet<string>,
): PreparedRefinement[] =>
  refinements.map((refinement, index) => {
    const targetPath = resolveTargetPath(fileName, refinement.target, system);
    if (isTlaPath(targetPath)) {
      return prepareTlaRefinement(refinement, index, targetPath, system);
    }
    if (isTypeScriptPath(targetPath)) {
      return prepareTsRefinement(
        refinement,
        index,
        targetPath,
        system,
        compileAbstract,
        refiningStack,
      );
    }
    throw new TlaTypeScriptError(
      `@refines target ${refinement.target} must be a .tla or TypeScript/JavaScript file`,
    );
  });
