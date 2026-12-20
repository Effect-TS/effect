import {
  getChildren,
  getDefinitionExpressions,
  type Assumption,
  type Declaration,
  type Definition,
  type Expression,
} from "./ast";
import type { ConfigValue, ModelConfig } from "./config";
import {
  TlaConfigError,
  TlaEvaluationError,
  TlaFeatureUnsupportedError,
  TlaModuleError,
  UNEXPECTED_EXCEPTION,
} from "./errors";
import { EXIT_STATUS, setExitCode } from "./exit-codes";
import type { LinkedModule } from "./environment";
import type { Builtin } from "./evaluate";
import { createLocalAlias, sortByDependencies } from "./instances";
import { KEY_SEPARATOR, LOCAL_RESOLUTION, type Symbols } from "./resolve";
import { getHashtableOrder, type TlcOrder } from "./tlc/order";
import {
  createEnumeratedSet,
  createModelValue,
  formatValue,
  isEqualLikeTlc,
  isTlcInteger,
  markNormalized,
  toFiniteSet,
  type Value,
} from "./values";

export interface CopySource {
  source: string;
  prefix: number;
  getCopy: (key: string) => string | undefined;
  letCopies: Definition[] | undefined;
}

interface RootOverride {
  source: string;
  prefix: number;
  target: string | undefined;
}

interface ConfigName {
  name: string;
  module?: string;
}

interface ConfigRow {
  args: ConfigValue[];
  value: ConfigValue;
}

interface ConfigTable extends ConfigName {
  rows: ConfigRow[];
}

interface LinkedSpecification {
  root: LinkedModule;
  rootKeys: Pick<ReadonlyMap<string, string>, "get" | "has">;
  moduleSymbols: Map<string, Symbols>;
  definitions: Map<string, Definition>;
  assumptions: Assumption[];
  builtins: Map<string, Builtin>;
  copySources: Map<string, CopySource>;
  exportedCopies: Set<string>;
  standardAliasBodies: Set<Expression>;
  operatorConstants: Map<string, Value>;
  javaValues: Map<Expression, Value>;
  order: TlcOrder;
  getDefinitionArity?: (key: string) => number | undefined;
  getMaterializedDefinition?: (key: string) => Definition | undefined;
  isRootTheorem?: (name: string) => boolean;
  getRootDefinitionArity?: (name: string) => number | undefined;
}

interface AppliedConfig {
  constants: Map<string, Value>;
  bodyValues: WeakMap<Expression, Value>;
  substitutions: Map<string, string>;
  overriddenOperatorConstants: Map<string, Declaration>;
}

const toValue = (value: ConfigValue): Value => {
  switch (value.kind) {
    case "Number":
      if (!isTlcInteger(value.value)) {
        throw setExitCode(
          new TlaModuleError(`TLC can't handle a number this big.\n${value.value}`),
          EXIT_STATUS.error,
        );
      }
      return value.value;
    case "String":
    case "Boolean":
      return value.value;
    case "ModelValue":
      return createModelValue(value.name);
    case "Set":
      return toFiniteSet({ kind: "MixedSet", elements: value.elements.map(toValue) });
  }
};

const toConstantValue = (value: ConfigValue) => {
  try {
    return toValue(value);
  } catch (error) {
    if (
      !(error instanceof TlaEvaluationError) ||
      error instanceof TlaModuleError ||
      error instanceof TlaFeatureUnsupportedError
    ) {
      throw error;
    }
    throw setExitCode(
      new TlaEvaluationError(`${UNEXPECTED_EXCEPTION}${error.message}`),
      EXIT_STATUS.error,
    );
  }
};

// TLC normalizes only the value of a constant, and keeps a definition's as written, like a set literal.
const toLiteralValue = (value: ConfigValue): Value =>
  value.kind === "Set" ? createEnumeratedSet(value.elements.map(toLiteralValue)) : toValue(value);

const createOperatorTable = (name: string, arity: number, rows: [Value[], Value][]): Builtin => {
  const getTable = () =>
    `{ ${rows.map((row) => `<${[...row[0], row[1]].map((value) => formatValue(value)).join(", ")}>`).join(", ")}}`;
  return {
    kind: "Builtin",
    name,
    arity,
    evaluate: (args) => {
      const row = rows.find((candidate) => {
        if (candidate[0].length !== args.length) {
          throw new TlaEvaluationError(
            `Attempted to apply the operator ${getTable()}\nwith wrong number of arguments.`,
          );
        }
        return candidate[0].every((value, index) => {
          const argument = args[index];
          return (
            !(typeof argument === "object" && argument.kind === "Operator") &&
            isEqualLikeTlc(value, argument)
          );
        });
      });
      if (row) return row[1];
      throw new TlaEvaluationError(
        `Attempted to apply operator:\n${getTable()}\nto arguments (${args.map((argument) => (typeof argument === "object" && argument.kind === "Operator" ? argument.name : formatValue(argument))).join(", ")}), which is undefined.`,
      );
    },
    evaluateUnary: undefined,
    evaluateBinary: undefined,
    isLazy: arity === 0,
  };
};

const createReusedTargetError = (target: string) =>
  new TlaConfigError(
    `In the configuration file, the identifier ${target} appears\non the right-hand side of a <- after already appearing on the\nleft-hand side of one.`,
  );

const createArityError = (name: string, target: string) =>
  new TlaConfigError(
    `The configuration file substitutes for ${name} with ${target} of different number of arguments.`,
  );

const createMissingError = (name: string) =>
  new TlaConfigError(
    `In the configuration file, the identifier ${name} does not appear in the specification.`,
  );

const getModuleOrder = (module: LinkedModule, visited: Set<LinkedModule>): LinkedModule[] => {
  if (visited.has(module)) return [];
  visited.add(module);
  return [...module.extended.flatMap((extended) => getModuleOrder(extended, visited)), module];
};

const createModelValues = (value: ConfigValue) => {
  if (value.kind === "ModelValue") createModelValue(value.name);
  if (value.kind === "Set") for (const item of value.elements) createModelValues(item);
};

// TLC's instance copy has an OpDefNode of its own, so it reads the [Mod] entries on the body but not a plain entry.
const getCopyKey = (key: string) => `${key}${KEY_SEPARATOR}`;

const getModuleEntryKeys = (
  config: ModelConfig,
  getSymbols: (module: string) => Symbols | undefined,
) =>
  new Set(
    [...config.constants, ...config.substitutions].flatMap((item) => {
      const symbol =
        item.module === undefined ? undefined : getSymbols(item.module)?.get(item.name);
      return symbol?.kind === "Definition" ? [symbol.key] : [];
    }),
  );

export const createScopedOverrides = (
  config: ModelConfig,
  getSymbols: (module: string) => Symbols | undefined,
  copySources: Map<string, CopySource>,
) => {
  const scopedKeys = getModuleEntryKeys(config, getSymbols);
  // Deviation from TLC: a copy passes an override its instance's arguments too, and the ArrayIndexOutOfBoundsException crashes TLC.
  const getOverride = (
    key: string,
    prefix: number,
  ): Pick<CopySource, "source" | "prefix"> | undefined => {
    if (scopedKeys.has(key)) return { source: getCopyKey(key), prefix };
    const copy = copySources.get(key);
    return copy && getOverride(copy.source, prefix + copy.prefix);
  };
  return getOverride;
};

export const applyConfig = (config: ModelConfig, linked: LinkedSpecification): AppliedConfig => {
  for (const assignment of config.constants) {
    for (const argument of assignment.args ?? []) createModelValues(argument);
    createModelValues(assignment.value);
  }
  const getRootKey = (name: string) => linked.rootKeys.get(name) ?? name;
  const declaredConstants = new Set(linked.root.constants.map((constant) => constant.name));
  const getScopedSymbol = (item: ConfigName) => {
    const symbol = linked.moduleSymbols.get(item.module ?? "")?.get(item.name);
    return symbol?.kind === "Definition" ? symbol : undefined;
  };
  const isDefined = (name: string) => {
    const key = linked.rootKeys.get(name);
    return (
      key !== undefined &&
      (linked.definitions.has(key) || linked.builtins.has(key) || declaredConstants.has(name))
    );
  };
  const plainKeys = new Set(
    [...config.constants, ...config.substitutions]
      .filter((item) => item.module === undefined && isDefined(item.name))
      .map((item) => getRootKey(item.name)),
  );
  const getSubstitutedKeys = (item: ConfigName) => {
    if (item.module === undefined) return [getRootKey(item.name)];
    const symbol = getScopedSymbol(item);
    if (!symbol) return [];
    // TLC sets a [Mod] entry on the definition's body, which its lookup reads only when no plain entry set the OpDefNode.
    return plainKeys.has(symbol.key)
      ? [getCopyKey(symbol.key)]
      : [symbol.key, getCopyKey(symbol.key)];
  };
  const isJavaOverridden = (key: string) => {
    if (linked.javaValues.size === 0) return false;
    const definition =
      linked.getMaterializedDefinition !== undefined
        ? linked.getMaterializedDefinition(key)
        : linked.definitions.get(key);
    return definition?.kind === "Operator" && linked.javaValues.has(definition.body);
  };
  const getScopedKeys = (item: ConfigName) => {
    if (item.module === undefined) return isDefined(item.name) ? [getRootKey(item.name)] : [];
    // TLC sets a Java override on the body after a [Mod] value or table, which it replaces.
    return getSubstitutedKeys(item).filter((key) => !isJavaOverridden(key));
  };
  const getKeyArity = (key: string) => {
    if (linked.getDefinitionArity !== undefined) {
      const arity = linked.getDefinitionArity(key);
      if (arity !== undefined) return arity;
      return (
        linked.root.constants.find((constant) => constant.key === key)?.arity ??
        linked.builtins.get(key)?.arity ??
        0
      );
    }
    const definition = linked.definitions.get(key);
    return definition?.kind === "Operator"
      ? definition.params.length
      : (linked.root.constants.find((constant) => constant.key === key)?.arity ??
          linked.builtins.get(key)?.arity ??
          0);
  };
  const tables = new Map<string, ConfigTable>();
  const addRows = (isRoot: boolean) => {
    for (const assignment of config.constants) {
      if (assignment.args === undefined || (assignment.module === undefined) !== isRoot) continue;
      const tableKey = `${assignment.module ?? ""}!${assignment.name}`;
      const table = tables.get(tableKey) ?? {
        name: assignment.name,
        module: assignment.module,
        rows: [],
      };
      if (table.rows.length > 0 && table.rows[0].args.length !== assignment.args.length) {
        throw new TlaConfigError(
          `The arity of the operator ${assignment.name} is inconsistent in the configuration file.`,
        );
      }
      table.rows.push({ args: assignment.args, value: assignment.value });
      tables.set(tableKey, table);
    }
  };
  addRows(true);
  const assignedNames = new Set(
    [...config.constants, ...config.substitutions]
      .filter((item) => item.module === undefined)
      .map((item) => item.name),
  );
  const unassigned = linked.root.constants
    .filter(
      (constant) =>
        !linked.operatorConstants.has(constant.key) && !assignedNames.has(constant.name),
    )
    .map((constant) => constant.name);
  if (unassigned.length > 0) {
    const name =
      linked.order
        .getDeclarationOrder("constant")
        .find((constant) => unassigned.includes(constant)) ?? unassigned[0];
    throw new TlaConfigError(
      `The constant parameter ${name} is not assigned a value by the configuration file.`,
    );
  }
  addRows(false);
  const lastSubstitutions = [
    ...new Map(
      config.substitutions.map((substitution) => [
        `${substitution.module ?? ""}!${substitution.name}`,
        substitution,
      ]),
    ).values(),
  ];
  // Defns holds the value of a definition the configuration assigns one, so TLC checks no arity against it.
  const getTargetArity = (target: string) => {
    const isAssigned = config.constants.some(
      (assignment) => assignment.module === undefined && assignment.name === target,
    );
    if (isAssigned) return undefined;
    const targetKey = getRootKey(target);
    if (linked.getDefinitionArity !== undefined) {
      return linked.getDefinitionArity(targetKey);
    }
    const definition = linked.definitions.get(targetKey);
    if (definition === undefined) return undefined;
    return definition.kind === "Operator" ? definition.params.length : 0;
  };
  const isRootTheorem = (name: string) =>
    linked.isRootTheorem !== undefined
      ? linked.isRootTheorem(name)
      : linked.root.visible.get(name)?.kind === "Theorem";
  const checkTarget = (
    name: string,
    target: string,
    others: Map<string, string>,
    arity: number | undefined,
  ) => {
    if (others.has(target)) throw createReusedTargetError(target);
    // TLC looks the target up in defns, which holds no theorem or assumption.
    if (
      !isDefined(target) ||
      (linked.root.visible.get(target)?.kind === "Theorem" && !linked.builtins.has(target))
    ) {
      throw new TlaConfigError(
        `The configuration file substitutes for ${name} with the undefined identifier ${target}.`,
      );
    }
    const targetArity = getTargetArity(target);
    if (arity !== undefined && targetArity !== undefined && targetArity !== arity) {
      throw createArityError(name, target);
    }
  };
  const getOverrides = (module: string | undefined) =>
    new Map(
      lastSubstitutions
        .filter((substitution) => substitution.module === module)
        .map((substitution) => [substitution.name, substitution.target]),
    );
  const overrides = getOverrides(undefined);
  if (overrides.size > 0) {
    let hasRootOverrideIssue = false;
    for (const [name, target] of overrides) {
      const isDeclaredConstant = declaredConstants.has(name);
      let visibleDefArity: number | undefined;
      let isVisibleDefinition = false;
      if (!isDeclaredConstant) {
        if (linked.getRootDefinitionArity !== undefined) {
          visibleDefArity = linked.getRootDefinitionArity(name);
          isVisibleDefinition = visibleDefArity !== undefined;
        } else {
          const visibleSymbol = linked.root.visible.get(name);
          isVisibleDefinition = visibleSymbol?.kind === "Definition";
          visibleDefArity = visibleSymbol?.arity;
        }
      }
      if (!isDeclaredConstant && !isVisibleDefinition) {
        hasRootOverrideIssue = true;
        break;
      }
      if (
        overrides.has(target) ||
        !isDefined(target) ||
        (isRootTheorem(target) && !linked.builtins.has(target))
      ) {
        hasRootOverrideIssue = true;
        break;
      }
      const targetArity = getTargetArity(target);
      const arity = isDeclaredConstant ? undefined : visibleDefArity;
      if (arity !== undefined && targetArity !== undefined && targetArity !== arity) {
        hasRootOverrideIssue = true;
        break;
      }
    }
    if (hasRootOverrideIssue) {
      for (const name of linked.order.getDeclarationOrder("constant")) {
        const target = overrides.get(name);
        if (target !== undefined) checkTarget(name, target, overrides, undefined);
      }
      const rootDefinitions = linked.order
        .getDefinitionOrder(undefined)
        .filter((name) => linked.root.visible.get(name)?.kind === "Definition");
      for (const name of rootDefinitions) {
        const target = overrides.get(name);
        if (target !== undefined) {
          checkTarget(name, target, overrides, linked.root.visible.get(name)?.arity);
        }
      }
      const missing = getHashtableOrder([...overrides.keys()]).find(
        (name) => !declaredConstants.has(name) && !rootDefinitions.includes(name),
      );
      if (missing !== undefined) throw createMissingError(missing);
    }
  }
  for (const module of Array.from(linked.moduleSymbols.keys())) {
    const moduleOverrides = getOverrides(module);
    if (moduleOverrides.size === 0) continue;
    let hasModuleOverrideIssue = false;
    for (const [name, target] of moduleOverrides) {
      const scoped = getScopedSymbol({ name, module });
      if (scoped === undefined) {
        hasModuleOverrideIssue = true;
        break;
      }
      if (
        moduleOverrides.has(target) ||
        !isDefined(target) ||
        (linked.root.visible.get(target)?.kind === "Theorem" && !linked.builtins.has(target))
      ) {
        hasModuleOverrideIssue = true;
        break;
      }
      const targetArity = getTargetArity(target);
      if (targetArity !== undefined && targetArity !== scoped.arity) {
        hasModuleOverrideIssue = true;
        break;
      }
    }
    if (hasModuleOverrideIssue) {
      const definitions = linked.order
        .getDefinitionOrder(module === linked.root.module.name ? undefined : module)
        .filter((name) => getScopedSymbol({ name, module }) !== undefined);
      for (const name of definitions) {
        const target = moduleOverrides.get(name);
        if (target !== undefined) {
          checkTarget(name, target, moduleOverrides, getScopedSymbol({ name, module })?.arity);
        }
      }
      const moduleMissing = getHashtableOrder([...moduleOverrides.keys()]).find(
        (name) => !definitions.includes(name),
      );
      if (moduleMissing !== undefined) throw createMissingError(moduleMissing);
    }
  }
  const unknownModule = getHashtableOrder(
    config.substitutions.flatMap((substitution) => substitution.module ?? []),
  ).find((module) => !linked.moduleSymbols.has(module));
  if (unknownModule !== undefined) {
    throw new TlaConfigError(
      `In the configuration file, the module name ${unknownModule} is not a module in the specification.`,
    );
  }
  const scopedKeys = getModuleEntryKeys(config, (module) => linked.moduleSymbols.get(module));
  for (const key of [...plainKeys, ...scopedKeys]) {
    const builtin = linked.builtins.get(key);
    if (builtin) linked.builtins.set(getCopyKey(key), builtin);
    const definition = scopedKeys.has(key) ? linked.definitions.get(key) : undefined;
    if (definition) linked.definitions.set(getCopyKey(key), definition);
  }
  const constants = new Map<string, Value>();
  const bodyValues = new WeakMap(linked.javaValues);
  const setOperator = (key: string, operator: Builtin) => {
    linked.builtins.set(key, operator);
    linked.definitions.delete(key);
    constants.delete(key);
  };
  const constantOrder = new Set(
    getModuleOrder(linked.root, new Set()).flatMap((module) =>
      module.constants.length === 0
        ? []
        : linked.order.getDeclarationOrder(
            "constant",
            module === linked.root ? undefined : module.module.name,
          ),
    ),
  );
  const isConstant = (item: ConfigName) =>
    item.module === undefined && constantOrder.has(item.name);
  const setValue = (item: ConfigName, configValue: ConfigValue, keys: string[]) => {
    const isNormalized = isConstant(item);
    const value = isNormalized ? toConstantValue(configValue) : toLiteralValue(configValue);
    if (isNormalized) markNormalized(value);
    for (const key of keys) {
      const arity = getKeyArity(key);
      if (item.module === linked.root.module.name && arity === 0) {
        const definition = linked.definitions.get(key);
        // Deviation from TLC: TLC applies a [Mod] value to a <- or a config name only when the body is a literal.
        if (definition?.kind === "Operator") {
          bodyValues.set(definition.body, value);
          continue;
        }
      }
      if (arity === 0) constants.set(key, value);
      else
        setOperator(key, {
          kind: "Builtin",
          name: item.name,
          arity,
          evaluate: () => value,
          evaluateUnary: undefined,
          evaluateBinary: undefined,
          isLazy: true,
        });
    }
  };
  const setTable = (table: ConfigTable) => {
    const toRowValue = isConstant(table) ? toConstantValue : toLiteralValue;
    const rows = table.rows.map((row): [Value[], Value] => [
      row.args.map(toRowValue),
      toRowValue(row.value),
    ]);
    for (const key of getScopedKeys(table))
      setOperator(key, createOperatorTable(table.name, getKeyArity(key), rows));
  };
  const values = new Map(
    config.constants
      .filter((assignment) => assignment.args === undefined)
      .map((assignment) => [`${assignment.module ?? ""}!${assignment.name}`, assignment]),
  );
  for (const name of constantOrder) {
    const target = overrides.get(name);
    if (target === undefined) {
      const assignment = values.get(`!${name}`);
      const table = tables.get(`!${name}`);
      if (assignment) setValue(assignment, assignment.value, getScopedKeys(assignment));
      if (table) setTable(table);
      continue;
    }
    const forwarded = values.get(`!${target}`);
    if (forwarded) setValue({ name }, forwarded.value, [getRootKey(name)]);
    for (const row of tables.get(`!${target}`)?.rows ?? [])
      for (const value of [...row.args, row.value]) toConstantValue(value);
    const targetArity = getTargetArity(target);
    const arity = linked.root.constants.find((constant) => constant.name === name)?.arity;
    if (targetArity !== undefined && targetArity !== arity) throw createArityError(name, target);
  }
  // Deviation from TLC: TLC's Java override of a builtin replaces a = [Mod] value or table on the same body.
  for (const assignment of values.values()) {
    if (!isConstant(assignment)) {
      setValue(assignment, assignment.value, getScopedKeys(assignment));
    }
  }
  for (const table of tables.values()) {
    if (!isConstant(table)) setTable(table);
  }
  for (const substitution of lastSubstitutions) {
    const assignment = values.get(`!${substitution.target}`);
    if (assignment && !isConstant(substitution)) {
      setValue(substitution, assignment.value, getSubstitutedKeys(substitution));
    }
  }
  const substitutions = new Map<string, string>();
  const rootSubstituted = new Set<string>();
  for (const substitution of lastSubstitutions.filter(
    (innerSubstitution) => !values.has(`!${innerSubstitution.target}`),
  )) {
    const targetKey = getRootKey(substitution.target);
    const builtin = linked.builtins.get(targetKey);
    for (const key of getSubstitutedKeys(substitution)) {
      if (builtin !== undefined && builtin.arity > 0 && getKeyArity(key) === 0) {
        setOperator(key, { ...builtin, arity: 0, isLazy: true, evaluateLazy: undefined });
      } else {
        // Deviation from TLC: TLC applies a [Mod] <- only where an expression refers to the name, not to a definition the configuration names.
        substitutions.set(key, targetKey);
        if (substitution.module === undefined) rootSubstituted.add(key);
      }
    }
  }
  for (const key of Array.from(substitutions.keys())) constants.delete(key);
  const overriddenOperatorConstants = new Map(
    linked.root.constants
      .filter((constant) => constant.arity > 0 && substitutions.has(constant.key))
      .map((constant) => [constant.key, constant]),
  );
  const getUnsubstitutedKey = (key: string) =>
    plainKeys.has(key) && linked.builtins.has(getCopyKey(key)) ? getCopyKey(key) : key;
  for (const body of linked.standardAliasBodies) {
    if (body.kind === "Apply") body.operator = getUnsubstitutedKey(body.operator);
    else if (body.kind === "Identifier") body.name = getUnsubstitutedKey(body.name);
  }
  const getOverride = createScopedOverrides(
    config,
    (module) => linked.moduleSymbols.get(module),
    linked.copySources,
  );
  const rootOverridden = new Set(
    [...config.constants, ...config.substitutions].flatMap((item) => {
      const symbol = item.module === undefined ? linked.root.visible.get(item.name) : undefined;
      return symbol?.kind === "Definition" ? [symbol.key] : [];
    }),
  );
  // TLC sets a root override on the definition's OpDefNode, which the bodies an instance copies still name, but I!D is a node of its own.
  const getRootOverride = (key: string, prefix: number): RootOverride | undefined => {
    const copy = linked.copySources.get(key);
    if (!copy || linked.exportedCopies.has(key)) return undefined;
    const copyPrefix = prefix + copy.prefix;
    const override = rootOverridden.has(copy.source)
      ? {
          source: copy.source,
          prefix: copyPrefix,
          target: rootSubstituted.has(copy.source) ? substitutions.get(copy.source) : undefined,
        }
      : getRootOverride(copy.source, copyPrefix);
    // Deviation from TLC: SpecProcessor#processConstantDefns caches a definition the target names in the empty context, so TLC reads it outside the instance if it cached it first.
    return override && { ...override, target: override.target && copy.getCopy(override.target) };
  };
  const getRootAlias = (
    definition: Definition,
    key: string,
    resolution: typeof LOCAL_RESOLUTION | undefined,
  ) => {
    const override = getRootOverride(key, 0);
    if (!override) return definition;
    const params = definition.kind === "Operator" ? definition.params : [];
    return override.target === undefined
      ? createLocalAlias(
          key,
          override.source,
          params,
          params.slice(override.prefix),
          definition.location,
        )
      : createLocalAlias(key, override.target, params, params, definition.location, resolution);
  };
  for (const [key, copy] of linked.copySources) {
    const definition = linked.definitions.get(key);
    if (!definition) continue;
    const override = getOverride(copy.source, copy.prefix);
    const params = definition.kind === "Operator" ? definition.params : [];
    const scoped = override
      ? createLocalAlias(
          key,
          override.source,
          params,
          params.slice(override.prefix),
          definition.location,
        )
      : definition;
    linked.definitions.set(key, getRootAlias(scoped, key, undefined));
  }
  const isLetOverridden = [...linked.copySources.keys()].some(
    (key) => !linked.definitions.has(key) && getRootOverride(key, 0) !== undefined,
  );
  if (isLetOverridden) {
    const getLetAlias = (definition: Definition) =>
      getRootAlias(definition, definition.name, LOCAL_RESOLUTION);
    const isEnclosing = (definition: Definition, expression: Expression) => {
      const expressions = getDefinitionExpressions(definition);
      for (let current = expressions.pop(); current; current = expressions.pop()) {
        if (current === expression) return true;
        expressions.push(...getChildren(current));
      }
      return false;
    };
    const getAddedCopies = (definitions: Definition[], expression: Expression) => {
      const names = new Set(definitions.map((definition) => definition.name));
      const letCopies = new Set(
        definitions.map((definition) => linked.copySources.get(definition.name)?.letCopies),
      );
      return [...letCopies].flatMap(
        (copies) =>
          copies?.filter((copy) => !names.has(copy.name) && !isEnclosing(copy, expression)) ?? [],
      );
    };
    const visited = new Set<Expression>();
    const pending = [
      ...[...linked.definitions.values()].flatMap(getDefinitionExpressions),
      ...linked.assumptions.map((assumption) => assumption.expression),
    ];
    for (let expression = pending.pop(); expression; expression = pending.pop()) {
      if (visited.has(expression)) continue;
      visited.add(expression);
      if (
        expression.kind === "Let" &&
        expression.definitions.some((definition) => getRootOverride(definition.name, 0))
      ) {
        const definitions = expression.definitions.map(getLetAlias);
        for (
          let added = getAddedCopies(definitions, expression);
          added.length > 0;
          added = getAddedCopies(definitions, expression)
        ) {
          definitions.push(...added.map(getLetAlias));
        }
        expression.definitions = sortByDependencies(definitions);
      }
      for (const child of getChildren(expression)) pending.push(child);
    }
  }
  for (const [name, value] of linked.operatorConstants) constants.set(name, value);
  return { constants, bodyValues, substitutions, overriddenOperatorConstants };
};
