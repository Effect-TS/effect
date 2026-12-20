import {
  getChildren,
  getDefinitionExpressions,
  getRecursiveNames,
  type Definition,
  type Expression,
  type Instance,
  type Module,
} from "../ast";
import { BUILTIN_OPERATORS } from "./builtins";
import type { ParsedSanySource } from "./parse";
import {
  formatSanyLocation,
  getContextSymbol,
  type ModuleNode,
  type OpApplNode,
  type SanyMessage,
  type SemanticNode,
} from "./nodes";

const getNodeChildren = (node: SemanticNode): (SemanticNode | undefined)[] => {
  switch (node.kind) {
    case "OpAppl":
      return [...node.ranges, ...node.operands];
    case "OpDef":
    case "ThmOrAssumpDef":
    case "Label":
      return [node.body];
    case "LetIn":
      return [...node.opDefs, ...node.instances, node.body];
    case "SubstIn":
    case "APSubstIn":
      return [node.body, ...node.substs.map((subst) => subst.expr)];
    case "Instance":
      return node.substs.map((subst) => subst.expr);
    case "AssumeProve":
      return [...node.assumptions, node.goal];
    case "NewSymb":
      return [node.set];
    default:
      return [];
  }
};

const SET_OPERATORS = new Map([
  ["Integers", "Int"],
  ["Naturals", "Nat"],
  // SANY compares the name of the definition with the module's, so no definition of Reals counts.
  ["Reals", "Reals"],
]);

const isBuiltFromDeclarations = (node: SemanticNode | undefined) => {
  const visited = new Set<SemanticNode>();
  const visit = (current: SemanticNode | undefined): boolean => {
    if (current === undefined || visited.has(current)) return false;
    visited.add(current);
    if (current.kind === "OpAppl") {
      const operator = current.operator;
      if (operator.kind === "OpDecl" || operator.kind === "FormalParam") return true;
      if (operator.kind === "OpDef") {
        if (operator.name === "BOOLEAN") return true;
        const moduleName = operator.module?.name;
        if (moduleName !== undefined && SET_OPERATORS.get(moduleName) === operator.name)
          return true;
        if (visit(operator)) return true;
      }
    }
    return getNodeChildren(current).some(visit);
  };
  return visit(node);
};

const getFieldPairs = (record: OpApplNode) =>
  record.operands.filter((operand): operand is OpApplNode => operand?.kind === "OpAppl");

const getFieldName = (pair: OpApplNode) => {
  const name = pair.operands[0];
  return name?.kind === "String" ? name : undefined;
};

const getDomain = (record: OpApplNode) =>
  JSON.stringify([
    record.operands.length,
    ...getFieldPairs(record)
      .map((pair) => getFieldName(pair)?.value)
      .sort(),
  ]);

const getExtendedModules = (module: ModuleNode, found = new Set<ModuleNode>()) => {
  for (const extendee of module.extendees) {
    if (found.has(extendee)) continue;
    found.add(extendee);
    getExtendedModules(extendee, found);
  }
  return found;
};

export const lintSanyModule = (module: ModuleNode): SanyMessage[] => {
  const linted = module.records.map((record) => ({
    domain: getDomain(record),
    warnings: getFieldPairs(record).flatMap((pair): SanyMessage[] => {
      const name = getFieldName(pair);
      const symbol = name && getContextSymbol(module.context, name.value);
      if (name === undefined || symbol === undefined) return [];
      return [
        {
          location: name.location,
          text: `The field name "${name.value}" in the record constructor is identical to the existing definition or declaration\nnamed ${name.value}, located at ${formatSanyLocation(symbol.location)}.\nThe field in the record will not take the value of the ${name.value} definition or declaration.\nIn TLA+, field names in records are strings, regardless of any similarly named declarations or definitions.\nTherefore, DOMAIN [${name.value} |-> ...] = {"${name.value}"} holds true.`,
          isWarning: true,
        },
      ];
    }),
  }));
  const warnedDomains = new Set(
    linted.flatMap((item) => (item.warnings.length > 0 ? [item.domain] : [])),
  );
  const exemptDomains = new Set<string>();
  for (const record of [
    ...[...getExtendedModules(module)].flatMap((extended) => extended.records),
    ...module.records,
  ]) {
    const domain = getDomain(record);
    if (
      warnedDomains.has(domain) &&
      !exemptDomains.has(domain) &&
      getFieldPairs(record).some(isBuiltFromDeclarations)
    ) {
      exemptDomains.add(domain);
    }
  }
  return linted.flatMap((item) => (exemptDomains.has(item.domain) ? [] : item.warnings));
};

type RecordExpression = Extract<Expression, { kind: "Record" | "RecordSet" }>;

const getSymbolNames = (module: Module): string[] => [
  ...module.constants.map((declaration) => declaration.name),
  ...module.variables.map((declaration) => declaration.name),
  ...module.definitions.map((definition) => definition.name),
  ...module.instances.flatMap((instance) => instance.name ?? []),
  ...module.assumptions.flatMap((assumption) => assumption.name ?? []),
  ...module.theorems.flatMap((theorem) => theorem.name ?? []),
  ...getRecursiveNames(module),
  ...module.modules.flatMap((inner) => [inner.name, ...getSymbolNames(inner)]),
];

const getRecordFields = (module: Module): string[] => [
  ...module.recordFields,
  ...module.modules.flatMap(getRecordFields),
];

const isRecordExpression = (value: object): value is RecordExpression =>
  "kind" in value && (value.kind === "Record" || value.kind === "RecordSet") && "fields" in value;

const isDefinition = (value: object): value is Definition =>
  "kind" in value &&
  (value.kind === "Operator" || value.kind === "Function") &&
  "name" in value &&
  typeof value.name === "string";

const getModuleSyntax = (module: Module) => {
  const records: RecordExpression[] = [];
  const definitions: Definition[] = [];
  const names: string[] = [];
  const pending: Expression[] = [];
  const addInstances = (instances: Instance[]) => {
    for (const instance of instances) {
      if (instance.name !== undefined) names.push(instance.name);
      for (const substitution of instance.substitutions) pending.push(substitution.expression);
    }
  };
  const addDefinitions = (added: Definition[]) => {
    for (const definition of added) {
      definitions.push(definition);
      names.push(definition.name);
      pending.push(...getDefinitionExpressions(definition));
    }
  };
  const proofObjects: unknown[] = [];
  for (const unit of module.units) {
    if (unit.kind === "Definition") addDefinitions([unit.definition]);
    if (unit.kind === "Instance") addInstances([unit.instance]);
    if (unit.kind === "Assumption") pending.push(unit.assumption.expression);
    if (unit.kind === "Theorem" || unit.kind === "Use") proofObjects.push(unit);
  }
  const visited = new Set<object>();
  while (proofObjects.length > 0) {
    const current = proofObjects.pop();
    if (typeof current !== "object" || current === null || visited.has(current)) continue;
    visited.add(current);
    if (isRecordExpression(current)) records.push(current);
    if (isDefinition(current)) {
      definitions.push(current);
      names.push(current.name);
    }
    if ("kind" in current && current.kind === "Instance" && "name" in current) {
      if (typeof current.name === "string") names.push(current.name);
    }
    proofObjects.push(...Object.values(current));
  }
  while (pending.length > 0) {
    const current = pending.pop();
    if (current === undefined) continue;
    if (current.kind === "Record" || current.kind === "RecordSet") records.push(current);
    if (current.kind === "Let") {
      addDefinitions(current.definitions);
      addInstances(current.instances ?? []);
      pending.push(current.body);
      continue;
    }
    pending.push(...getChildren(current));
  }
  return { records, definitions, names };
};

const getRecordDomain = (record: RecordExpression) =>
  JSON.stringify([record.fields.length, ...record.fields.map((field) => field.name).sort()]);

interface LintEntry {
  module: Module;
  dependencies: string[];
  imports: string[];
  names: string[];
}

export const isLintClean = (sources: ParsedSanySource[], lintedNames: ReadonlySet<string>) => {
  const entries = sources.map((parsedSource): LintEntry => ({
    module: parsedSource.module,
    dependencies: [...parsedSource.dependencies.extendees, ...parsedSource.dependencies.instancees],
    imports: [
      ...parsedSource.module.extends,
      ...parsedSource.module.instances.flatMap((instance) =>
        instance.name === undefined ? [instance.module] : [],
      ),
    ],
    names: getSymbolNames(parsedSource.module),
  }));
  const entriesByName = new Map(entries.map((entry) => [entry.module.name, entry]));
  const getClosure = (entry: LintEntry, getNames: (current: LintEntry) => string[]) => {
    const closure = new Set([entry]);
    for (const current of closure) {
      for (const name of getNames(current)) {
        const dependency = entriesByName.get(name);
        if (dependency !== undefined) closure.add(dependency);
      }
    }
    return [...closure];
  };
  const builtinNames = BUILTIN_OPERATORS.map((operator) => operator[0]);
  return entries.every((entry) => {
    if (!lintedNames.has(entry.module.name)) return true;
    const fields = getRecordFields(entry.module);
    if (fields.length === 0) return true;
    const closure = getClosure(entry, (current) => current.dependencies);
    const known = new Set([...builtinNames, ...closure.flatMap((current) => current.names)]);
    if (!fields.some((field) => known.has(field))) return true;
    const syntax = getModuleSyntax(entry.module);
    const warnedDomains = new Set(
      syntax.records.flatMap((record) =>
        record.fields.some((field) => known.has(field.name)) ? [getRecordDomain(record)] : [],
      ),
    );
    if (warnedDomains.size === 0) return true;
    for (const name of syntax.names) known.add(name);
    const declared = new Set(
      getClosure(entry, (current) => current.module.extends).flatMap((current) =>
        [...current.module.constants, ...current.module.variables].map(
          (declaration) => declaration.name,
        ),
      ),
    );
    const imported = getClosure(entry, (current) => current.imports);
    const definitions = new Map<string, Definition | undefined>();
    for (const definition of [
      ...imported.flatMap((current) => current.module.definitions),
      ...syntax.definitions,
    ]) {
      const other = definitions.get(definition.name);
      definitions.set(
        definition.name,
        definitions.has(definition.name) && other !== definition ? undefined : definition,
      );
    }
    const setOperators = new Set(
      imported.flatMap((current) =>
        current.module.definitions.filter(
          (definition) => SET_OPERATORS.get(current.module.name) === definition.name,
        ),
      ),
    );
    const isInnerBuiltFromDeclarations = (expression: Expression) => {
      const visited = new Set<Definition>();
      const pending = [expression];
      while (pending.length > 0) {
        const current = pending.pop();
        if (current === undefined) continue;
        if (
          current.kind === "Lambda" ||
          current.kind === "OperatorReference" ||
          current.kind === "Subexpression" ||
          current.kind === "Selection"
        ) {
          continue;
        }
        if (current.kind === "Let") {
          for (const definition of current.definitions) known.add(definition.name);
          for (const instance of current.instances ?? []) {
            if (instance.name !== undefined) known.add(instance.name);
          }
        }
        if (current.kind === "Identifier" || current.kind === "Apply") {
          const name = current.kind === "Identifier" ? current.name : current.operator;
          if (name === "BOOLEAN" || declared.has(name)) return true;
          if (!known.has(name) && /^\w+$/.test(name)) return true;
          const definition = definitions.get(name);
          if (definition !== undefined && setOperators.has(definition)) return true;
          if (definition !== undefined && !visited.has(definition)) {
            visited.add(definition);
            pending.push(...getDefinitionExpressions(definition));
          }
        }
        pending.push(...getChildren(current));
      }
      return false;
    };
    return [...warnedDomains].every((domain) =>
      syntax.records.some(
        (record) =>
          getRecordDomain(record) === domain &&
          record.fields.some((field) => isInnerBuiltFromDeclarations(field.value)),
      ),
    );
  });
};
