import type { TlcVersion } from "../tlc/version";
import {
  type AssumeProve,
  type Definition,
  type Expression,
  type Fact,
  getChildren,
  getDefinitionExpressions,
  type Instance,
  type Module,
  type NewSymbol,
  type Proof,
  type StepBody,
} from "../ast";
import { TlaMissingModuleError, TlaSanyFatalError, TlaSyntaxError } from "../errors";
import { tokenize, type Token } from "../lexer";
import { parse } from "../parser";
import { compareLocations, isBefore } from "../resolve";
import { getSany174LexicalError } from "./lexer";
import { getSanyParseError } from "./parse-error";

export interface ParsedSource {
  text: string;
  module: Module;
  tokens: Token[];
}

export interface ParsedSanySource extends ParsedSource {
  dependencies: { extendees: string[]; instancees: string[] };
}

interface SanyParseOptions {
  rootFileName?: string;
  rootFilePath?: string;
  onParse?: (name: string) => void;
  version?: TlcVersion;
  rootExtendees?: string[];
  parsedSources?: ReadonlyMap<string, ParsedSource>;
}

interface UnresolvedName {
  name: string;
  importer: string;
  namingModule: string;
}

const addInstances = (instances: Instance[], instance: Instance) => {
  instances.push(instance);
  for (const substitution of instance.substitutions)
    addLetInstances(instances, substitution.expression);
};

const addLetInstances = (instances: Instance[], expression: Expression) => {
  if (expression.kind === "Let") {
    for (const definition of [...expression.definitions, ...(expression.instances ?? [])].sort(
      (left, right) => compareLocations(left.location, right.location),
    ))
      addDefinitionInstances(instances, definition);
    return addLetInstances(instances, expression.body);
  }
  const children = getChildren(expression);
  for (let index = 0; index < children.length; index++) {
    addLetInstances(instances, children[index]);
  }
};

const addDefinitionInstances = (instances: Instance[], definition: Definition | Instance) => {
  if (definition.kind === "Instance") return addInstances(instances, definition);
  for (const expression of getDefinitionExpressions(definition))
    addLetInstances(instances, expression);
};

const addFactInstances = (instances: Instance[], use: { facts: Fact[]; defs: Fact[] }) => {
  const addFact = (fact: Fact) => {
    if (fact.kind !== "ModuleFact") addLetInstances(instances, fact);
  };
  for (const item of use.facts) addFact(item);
  for (const item of use.defs) addFact(item);
};

const addStatementInstances = (
  instances: Instance[],
  statement: Expression | AssumeProve | NewSymbol,
) => {
  if (statement.kind === "NewSymbol") {
    if (statement.set) addLetInstances(instances, statement.set);
    return;
  }
  if (statement.kind !== "AssumeProve") return addLetInstances(instances, statement);
  for (const assumption of statement.assumptions) addStatementInstances(instances, assumption);
  addStatementInstances(instances, statement.conclusion);
};

const addStepInstances = (instances: Instance[], body: StepBody) => {
  switch (body.kind) {
    case "Use":
    case "Hide":
      return addFactInstances(instances, body);
    case "Instance":
      return addInstances(instances, body);
    case "Define":
      for (const definition of body.definitions) addDefinitionInstances(instances, definition);
      return;
    case "Have":
    case "Case":
      return addLetInstances(instances, body.expression);
    case "Witness":
      for (const expression of body.expressions) addLetInstances(instances, expression);
      return;
    case "Take":
      for (const bound of body.bounds) addLetInstances(instances, bound.set);
      return;
    case "Pick":
      for (const bound of body.bounds) addLetInstances(instances, bound.set);
      return addLetInstances(instances, body.body);
    case "Assert":
      return addStatementInstances(instances, body.statement);
    case "Qed":
      return;
  }
};

const addProofInstances = (instances: Instance[], proof: Proof | undefined) => {
  if (proof?.kind === "By") return addFactInstances(instances, proof);
  if (proof?.kind !== "Steps") return;
  for (const step of proof.steps) {
    addStepInstances(instances, step.body);
    addProofInstances(instances, step.proof);
  }
};

const isInternalInstance = (module: Module, instance: Instance) => {
  const seen = new Set<string>();
  for (const unit of module.units) {
    if (unit.kind === "Module") seen.add(unit.module.name);
    if (unit.kind === "Instance" && unit.instance.module === instance.module) {
      return seen.has(instance.module);
    }
  }
  // Deviation from SANY: SpecObj#instanceResolvesToInternalModule reads only top-level INSTANCEs, so SANY loads an inner module that only a LET instantiates a second time. MonolithSpecExtractor#module copies it from the root file up to the first ==== line, so SANY rejects it as multiply defined, or fails to parse it when it has an inner module of its own.
  return module.modules.some(
    (inner) => inner.name === instance.module && isBefore(inner.location, instance.location),
  );
};

const getDependencies = (module: Module) => {
  const extendees: string[] = [];
  const instancees: string[] = [];
  const importers = new Map<string, string>();
  const visit = (current: Module, context: Map<string, Module>) => {
    const addImports = (names: string[], imports: string[]) => {
      for (const name of names) {
        imports.push(name);
        if (!importers.has(name)) importers.set(name, current.name);
      }
    };
    const isExternal = (name: string) => !context.has(name);
    addImports(current.extends.filter(isExternal), extendees);
    const instances: Instance[] = [];
    for (const unit of current.units) {
      if (unit.kind === "Instance") {
        addInstances(instances, unit.instance);
        continue;
      }
      if (unit.kind === "Definition") {
        addDefinitionInstances(instances, unit.definition);
        continue;
      }
      if (unit.kind === "Theorem") {
        addStatementInstances(instances, unit.theorem.statement);
        addProofInstances(instances, unit.theorem.proof);
        continue;
      }
      if (unit.kind === "Assumption") {
        addLetInstances(instances, unit.assumption.expression);
        continue;
      }
      if (unit.kind === "Use") addFactInstances(instances, unit.use);
    }
    addImports(
      instances
        .filter((instance) => isExternal(instance.module) && !isInternalInstance(current, instance))
        .map((instance) => instance.module),
      instancees,
    );
    const peers = new Map(context);
    for (const inner of current.modules) {
      const innerContext = new Map(peers);
      const extenders = new Set<Module>();
      const addExtendedInnerModules = (extender: Module) => {
        if (extenders.has(extender)) return;
        extenders.add(extender);
        for (const name of extender.extends) {
          const extendee = innerContext.get(name);
          if (extendee === undefined) continue;
          for (const extendeeInner of extendee.modules) {
            if (!innerContext.has(extendeeInner.name)) {
              innerContext.set(extendeeInner.name, extendeeInner);
            }
          }
          addExtendedInnerModules(extendee);
        }
      };
      addExtendedInnerModules(inner);
      visit(inner, innerContext);
      peers.set(inner.name, inner);
    }
  };
  visit(module, new Map());
  return { extendees, instancees, importers };
};

export const parseSanySpecification = (
  rootSource: string,
  loadModule: (name: string) => string | undefined,
  options: SanyParseOptions = {},
): ParsedSanySource[] => {
  const sources = new Map<
    string,
    ParsedSource & { dependencies: ReturnType<typeof getDependencies> }
  >();

  const parseSource = (name: string, text: string) => {
    const file = (name === options.rootFileName && options.rootFilePath) || `${name}.tla`;
    const getParseFailure = (parseError: string) =>
      new TlaSanyFatalError(`Could not parse module ${name} from file ${file}`, name, parseError);
    const lexicalError = options.version === "1.7.4" ? getSany174LexicalError(text) : undefined;
    if (lexicalError !== undefined) throw getParseFailure(lexicalError);
    const parsed = options.parsedSources?.get(name);
    if (parsed?.text === text) return parsed;
    // HACK: the parser's errors are not SANY's, so a failing module gets SANY's parser's report.
    try {
      const tokens = tokenize(text);
      return { module: parse(text, "sany", tokens), tokens };
    } catch (error) {
      if (!(error instanceof TlaSyntaxError)) throw error;
      throw getParseFailure(getSanyParseError(text) ?? `***Parse Error***\n${error.message}`);
    }
  };

  const getSource = (name: string, text: string | undefined, importer?: string) => {
    const cached = sources.get(name);
    if (cached) return cached;
    if (text === undefined) {
      throw new TlaMissingModuleError(
        name,
        importer,
        options.version === "1.7.4" ? undefined : importer,
      );
    }
    options.onParse?.(name);
    const parsed = parseSource(name, text);
    const module = parsed.module;
    if (module.name !== name) {
      throw new TlaSanyFatalError(
        `File name '${name}' does not match the name '${module.name}' of the top level module it contains.`,
        undefined,
      );
    }
    const entry = {
      text,
      tokens: parsed.tokens,
      module,
      dependencies: getModuleDependencies(name, module),
    };
    sources.set(name, entry);
    return entry;
  };

  const order: string[] = [];
  const visiting = new Set<string>();
  const path: string[] = [];
  const calculateDependencies = (name: string, text: string | undefined, importer?: string) => {
    const cycleStart = path.indexOf(name);
    if (cycleStart !== -1) {
      throw new TlaSanyFatalError(
        `Circular dependency among .tla files; dependency cycle is:\n\n  ${[...path.slice(cycleStart), name].map((file) => `${file}.tla`).join(" --> ")}`,
        undefined,
      );
    }
    if (visiting.has(name)) return;
    visiting.add(name);
    path.push(name);
    const dependencies = getSource(name, text, importer).dependencies;
    for (const dependency of [...dependencies.extendees, ...dependencies.instancees])
      calculateDependencies(dependency, loadModule(dependency), name);
    path.pop();
    order.push(name);
  };
  const resolutions = new Map<string, Set<string>>();
  const isResolved = (importer: string, name: string) =>
    resolutions.get(importer)?.has(name) === true;
  const findUnresolved = (
    name: string,
    kind: "extendees" | "instancees",
    visited: Set<string>,
  ): UnresolvedName | undefined => {
    const entry = sources.get(name);
    if (!entry || visited.has(name)) return undefined;
    visited.add(name);
    const dependencies = entry.dependencies;
    const unresolved = dependencies[kind].find((dependency) => !isResolved(name, dependency));
    if (unresolved !== undefined) {
      const namingModule = dependencies.importers.get(unresolved) ?? name;
      return { name: unresolved, importer: name, namingModule };
    }
    for (const dependency of [...dependencies.extendees, ...dependencies.instancees]) {
      const found = isResolved(name, dependency)
        ? findUnresolved(dependency, kind, visited)
        : undefined;
      if (found) return found;
    }
    return undefined;
  };
  const loadSpecification = (rootName: string) => {
    getSource(rootName, rootSource);
    const findNext = () =>
      findUnresolved(rootName, "extendees", new Set()) ??
      findUnresolved(rootName, "instancees", new Set());
    for (let next = findNext(); next !== undefined; next = findNext()) {
      if (!sources.has(next.name)) {
        getSource(next.name, loadModule(next.name), next.namingModule);
      }
      const resolved = resolutions.get(next.importer) ?? new Set<string>();
      resolved.add(next.name);
      resolutions.set(next.importer, resolved);
    }
  };
  const rootName = options.rootFileName ?? parseSource("", rootSource).module.name;
  const getModuleDependencies = (name: string, module: Module) => {
    const dependencies = getDependencies(module);
    if (name !== rootName || options.rootExtendees === undefined) return dependencies;
    dependencies.extendees.splice(module.extends.length, 0, ...options.rootExtendees);
    for (const extendee of options.rootExtendees) {
      if (!dependencies.importers.has(extendee)) dependencies.importers.set(extendee, name);
    }
    return dependencies;
  };
  loadSpecification(rootName);
  calculateDependencies(rootName, rootSource);
  return order.map((name) => getSource(name, undefined));
};
