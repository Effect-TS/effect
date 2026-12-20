import { getBuiltBody, getDefinitionNameTable, getLazyDefinitionList } from "./lazy-body";
import {
  forEachChild,
  getChildren,
  getRecursiveDeclarations,
  hasSameSetAsPrevious,
  someChild,
  isLocallyResolved,
  type ApplyExpression,
  type AssumeProve,
  type Bound,
  type BoundPattern,
  type Declaration,
  type Definition,
  type Expression,
  type Fact,
  type Instance,
  type LabelExpression,
  type Module,
  type NewSymbol,
  type OperatorParam,
  type Proof,
  type ProofStep,
  type Selector,
  type SourceLocation,
  type SourceRange,
  type StepBody,
  type Theorem,
  type UseOrHide,
} from "./ast";
import { formatRange, TlaSyntaxError, type CodedSanyError, type SanyError } from "./errors";
import { getAtSteps, getDefEntryBinder, parenthesizedRanges } from "./parser";
import type { DefEntryError } from "./sany/generator-def-entries";
import { formatSanyLocation } from "./sany/nodes";
import { resolveSynonym } from "./tlc/jar-data";
import { withRangeEnd, withRangeStart } from "./source-location";

export type SymbolKind =
  | "Builtin"
  | "Constant"
  | "Variable"
  | "Definition"
  | "Instance"
  | "Theorem"
  | "Parameter"
  | `New${NewSymbol["level"]}`;

interface Binding {
  kind: SymbolKind;
  arity: number;
  params?: number[];
  range?: SourceRange;
  functionArity?: number;
  goal?: Goal;
  isSubstituted?: boolean;
  sourceRange?: SourceRange;
  nonFactStep?: "Use" | "Hide" | "Instance" | "Define";
  isCopiedTheorem?: boolean;
}

export interface ModuleSymbol extends Binding {
  key: string;
}

export interface Symbols {
  readonly size: number;
  get(key: string): ModuleSymbol | undefined;
  has(key: string): boolean;
  set(key: string, value: ModuleSymbol): unknown;
  keys(): MapIterator<string>;
  values(): MapIterator<ModuleSymbol>;
  entries(): MapIterator<[string, ModuleSymbol]>;
  [Symbol.iterator](): MapIterator<[string, ModuleSymbol]>;
}

interface Goal {
  statement: Expression | AssumeProve;
  isSuffices: boolean;
  isInProof: boolean;
  keyword: string | undefined;
}

interface LocalName extends Binding {
  name: string;
  isSelf?: boolean;
  parent: LocalName | undefined;
  isPending?: boolean;
}

interface ModuleBinding extends Binding {
  key?: string;
  position: SourceLocation;
  isPending?: boolean;
}

interface ModuleBindings {
  get: (name: string) => ModuleBinding | undefined;
  keys: () => Iterable<string>;
}

interface MutableModuleBindings extends ModuleBindings {
  set: (name: string, value: ModuleBinding) => void;
}

interface SymbolLookup {
  get: (name: string) => ModuleSymbol | undefined;
}

interface Unit {
  imported: SymbolLookup;
  linkSymbol: (key: string) => void;
  getInstance: (instance: Instance) => InstancedModule;
  definitions: Map<string, Definition>;
  getKey: (item: { name: string }) => string;
  isModuleKnown: (name: string, location: SourceLocation) => boolean;
  location: SourceLocation;
  self: Definition | undefined;
  bindings: ModuleBindings;
  recursive: Set<Binding>;
  errors: SanyError[];
  warnings: SanyError[];
  hasLabelScope: boolean;
  isLabelForbidden: boolean;
  isInExcept: boolean;
  stepAt?: Expression;
  labelParams: string[];
  labels: Set<string>;
  isGenerated: boolean;
  goalOperands: WeakMap<Expression, Expression[]>;
  goalSelections: WeakMap<Expression, Expression>;
}

export interface SelectionArguments {
  operator: string;
  range: SourceRange | undefined;
  args: Expression[];
  params: number[];
}

interface SelectionError {
  applications: SelectionArguments[];
  nulls: NullSelection[];
  error: SanyError;
}

interface SelectionState {
  node: Expression | NewSymbol | AssumeProve;
  isGoal: boolean;
  isSufficesOpen: boolean;
}

type Reference = Expression & { kind: "Identifier" | "Apply" | "Subexpression" };

type SelectionUse = "Expression" | "Fact" | "Definition";

export const LOCAL_RESOLUTION = { kind: "Local" } as const;

export const SUBSTITUTE_RESOLUTION = { kind: "Local", isSubstitute: true } as const;

const SELF_RESOLUTION = { kind: "Local", isSelf: true } as const;

export const DEFINITION_RESOLUTION = { kind: "Local", isDefinition: true } as const;

// SANY names the operator that a selection with arguments applies LAMBDA.
export const SELECTION_NAME = "LAMBDA";

export interface NullSelection {
  node: Expression;
  error: SanyError;
  isEmpty: boolean;
  applications: SelectionArguments[];
}

interface SelectionArgument {
  operator: string;
  index: number;
  range: SourceRange | undefined;
}

interface InstancePrefix {
  name: string;
  arity: number;
  params: number[] | undefined;
  range: SourceRange | undefined;
}

export interface SelectedDefinition {
  definition: Definition;
  params: string[];
}

export interface SubexpressionRecords {
  selectedDefinitions: WeakMap<Expression, SelectedDefinition>;
  instanceReferences: WeakMap<Instance, Instance>;
  instanceArguments: WeakSet<Expression>;
  instanceOperators: WeakSet<Expression>;
  declaredArities: WeakMap<Definition, number>;
}

export const selections = new WeakMap<Expression, Expression>();
export const selectionErrors = new WeakMap<Expression, SelectionError>();
export const operatorSelectionErrors = new WeakMap<Expression, SanyError>();
export const operatorParamSelections = new WeakSet<Expression>();
export const factReferences = new WeakMap<Fact[], Fact[]>();
export const selectionArguments = new WeakMap<Expression, SelectionArgument>();
export const nullSelections = new WeakMap<Expression, NullSelection[]>();
export const generatedArgumentCounts = new WeakMap<Expression, number>();
export const operandApplications = new WeakMap<Expression, ApplyExpression[]>();
export const untracedExpressions = new WeakSet<Expression>();
export const variableDeclarations = new WeakMap<Expression, SourceRange>();
const unresolvedExpressions = new WeakSet<Expression>();
const emptyExpressions = new WeakSet<Expression>();

export const isUnresolved = (expression: Expression) => unresolvedExpressions.has(expression);

export const copyResolution = (expression: Expression, copy: Expression) => {
  if (unresolvedExpressions.has(expression)) unresolvedExpressions.add(copy);
  if (emptyExpressions.has(expression)) emptyExpressions.add(copy);
};

// SANY's failed selection is an operator application with no operands.
const isEmptyExpression = (expression: Expression): boolean =>
  emptyExpressions.has(expression) || findNullError(nullSelections.get(expression)) !== undefined;

export const hasNoOperands = (expression: Expression) =>
  expression.kind === "Apply" &&
  generatedArgumentCounts.get(expression) === undefined &&
  isEmptyExpression(expression);

const findNullSelection = (nulls: NullSelection[] | undefined) =>
  nulls?.find((selection) =>
    selection.isEmpty
      ? emptyExpressions.has(selection.node)
      : unresolvedExpressions.has(selection.node),
  );

const findNullError = (nulls: NullSelection[] | undefined) => findNullSelection(nulls)?.error;

const renamedSymbols = new WeakMap<Expression, ModuleSymbol>();

export const KEY_SEPARATOR = "@";

const isKey = (name: string) => {
  const index = name.lastIndexOf(KEY_SEPARATOR);
  return index > 0 && index < name.length - 1;
};

export const getKeyName = (key: string) =>
  isKey(key) ? key.slice(0, key.lastIndexOf(KEY_SEPARATOR)) : key;

export const CORE_SYMBOLS: Symbols = new Map([
  ...["~>", "-+->", "\\cdot", "\\X"].map((name): [string, ModuleSymbol] => [
    name,
    { key: name, arity: 2, kind: "Builtin" },
  ]),
  ...["'", "[]", "<>", "ENABLED", "UNCHANGED"].map((name): [string, ModuleSymbol] => [
    name,
    { key: name, arity: 1, kind: "Builtin" },
  ]),
]);

export const isBefore = (left: SourceLocation, right: SourceLocation) =>
  left.line < right.line || (left.line === right.line && left.column < right.column);

export const compareLocations = (left: SourceLocation, right: SourceLocation) =>
  isBefore(left, right) ? -1 : isBefore(right, left) ? 1 : 0;

export const getArity = (definition: Definition) =>
  definition.kind === "Operator" ? definition.params.length : 0;

const ZERO_PARAM_ARITIES: number[][] = [[], [0], [0, 0], [0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0, 0]];

export const getParamArities = (definition: Definition): number[] => {
  if (definition.kind !== "Operator") return ZERO_PARAM_ARITIES[0];
  const params = definition.params;
  const length = params.length;
  if (length === 0) return ZERO_PARAM_ARITIES[0];
  if (length <= 5) {
    let isAllZero = true;
    for (let index = 0; index < length; index++) {
      if (params[index].arity !== 0) {
        isAllZero = false;
        break;
      }
    }
    if (isAllZero) return ZERO_PARAM_ARITIES[length];
  }
  const arities: number[] = [];
  arities.length = length;
  for (let index = 0; index < length; index++) arities[index] = params[index].arity;
  return arities;
};

export const isInstantiated = (definition: Definition) => definition.name.includes("!");

export const getFunctionArity = (definition: Definition) =>
  definition.kind === "Function" && !isInstantiated(definition)
    ? definition.bounds.length
    : undefined;

const lookupLocal = (scope: LocalName | undefined, name: string) => {
  for (let current = scope; current; current = current.parent) {
    if (current.name === name) return current;
  }
  return undefined;
};

const getModuleBinding = (name: string, unit: Unit, range: SourceRange | undefined) => {
  const binding = unit.bindings.get(name);
  return binding &&
    isBefore(binding.position, unit.location) &&
    (!range || isBefore(binding.position, range.start))
    ? binding
    : undefined;
};

export const isSameRange = (left: SourceRange | undefined, right: SourceRange | undefined) =>
  left !== undefined &&
  right !== undefined &&
  left.module === right.module &&
  left.start.line === right.start.line &&
  left.start.column === right.start.column &&
  left.end.line === right.end.line &&
  left.end.column === right.end.column;

const isBindable = (name: string, current: Binding | undefined, added: Binding, unit: Unit) => {
  if (current === undefined) return true;
  // SANY's ThmOrAssumpDefNode constructor adds a theorem's copy to the symbol table before it sets the copy's arity.
  const addedArity = added.isCopiedTheorem ? 0 : added.arity;
  if (
    isSameRange(current.sourceRange ?? current.range, added.sourceRange ?? added.range) &&
    current.kind === added.kind &&
    current.arity === addedArity
  ) {
    return false;
  }
  const range = added.range;
  if (range === undefined || unit.isGenerated || (current.kind !== "Builtin" && !current.range)) {
    return true;
  }
  const location = formatRange(range);
  const existing = current.range && formatRange(current.range);
  if (current.kind === "Builtin") {
    unit.errors.push({
      location,
      message: `Symbol ${resolveSynonym(name)} is a built-in operator, and cannot be redefined.`,
    });
  } else if (
    added.kind === "Parameter" ||
    current.kind !== added.kind ||
    current.arity !== addedArity ||
    (current.nonFactStep === undefined) !== (added.nonFactStep === undefined)
  ) {
    unit.errors.push({
      location,
      message: `Multiply-defined symbol '${resolveSynonym(name)}': this definition or declaration conflicts \nwith the one at ${existing}.`,
    });
  } else {
    unit.warnings.push({
      location,
      message: `Multiple declarations or definitions for symbol ${resolveSynonym(name)}.  \nThis duplicates the one at ${existing}.`,
    });
  }
  return false;
};

const bindName = (
  scope: LocalName | undefined,
  name: string,
  added: Binding,
  unit: Unit,
): LocalName | undefined =>
  isBindable(
    name,
    lookupLocal(scope, name) ?? getModuleBinding(name, unit, added.range),
    added,
    unit,
  )
    ? { ...added, name, parent: scope }
    : scope;

const bindModuleName = (
  bindings: MutableModuleBindings,
  name: string,
  added: Binding,
  unit: Unit,
) => {
  if (isBindable(name, bindings.get(name), added, unit)) {
    bindings.set(name, { ...added, position: unit.location });
  }
};

const bindNames = (
  scope: LocalName | undefined,
  names: string[],
  ranges: SourceRange[] | undefined,
  unit: Unit,
) =>
  names.reduce(
    (parent, name, index) =>
      bindName(parent, name, { kind: "Parameter", arity: 0, range: ranges?.[index] }, unit),
    scope,
  );

const bindParams = (scope: LocalName | undefined, params: OperatorParam[], unit: Unit) =>
  params.reduce(
    (parent, param) =>
      bindName(
        parent,
        param.name,
        { kind: "Parameter", arity: param.arity, range: param.location?.range },
        unit,
      ),
    scope,
  );

export const getPatternNames = (pattern: BoundPattern) =>
  pattern.kind === "Name" ? [pattern.name] : pattern.names;

export const getBoundNames = (bounds: Bound[]) =>
  bounds.flatMap((bound) => getPatternNames(bound.pattern));

const getVisibleDefinition = (name: string, unit: Unit) => {
  const definition = unit.definitions.get(name);
  const binding = getModuleBinding(name, unit, undefined);
  const isVisible =
    definition !== undefined &&
    (definition.isRecursive
      ? binding?.isPending === true || isSameRange(binding?.range, definition.location.range)
      : definition !== unit.self &&
        (isBefore(definition.location, unit.location) ||
          unit.bindings.get(name)?.position === definition.location) &&
        (binding === undefined || !isBefore(binding.position, definition.location)));
  return isVisible ? definition : undefined;
};

const hasKey = (binding: ModuleBinding | undefined): binding is ModuleBinding & ModuleSymbol =>
  binding?.key !== undefined;

const findSymbol = (name: string, unit: Unit): ModuleSymbol | undefined => {
  const definition = getVisibleDefinition(name, unit);
  if (definition) {
    const declared = definition.isRecursive ? unit.bindings.get(name) : undefined;
    return {
      key: unit.getKey(definition),
      arity: declared?.arity ?? getArity(definition),
      params: declared?.params ?? getParamArities(definition),
      kind: "Definition",
      range: definition.location.range,
      functionArity: getFunctionArity(definition),
    };
  }
  const binding = getModuleBinding(name, unit, undefined);
  if (binding?.isPending) {
    return { key: name, arity: binding.arity, params: binding.params, kind: binding.kind };
  }
  if (hasKey(binding)) return binding;
  return binding && binding.kind !== "Instance" ? unit.imported.get(name) : undefined;
};

const isFact = (name: string, unit: Unit) => unit.bindings.get(name)?.kind === "Theorem";

const getGoal = (name: string, unit: Unit) => unit.bindings.get(name)?.goal;

const isAssumeProveTheorem = (name: string, scope: LocalName | undefined, unit: Unit) => {
  const binding = lookupLocal(scope, name) ?? unit.bindings.get(name);
  // SANY sees no ASSUME/PROVE in a theorem whose body an instance wraps in its substitutions.
  return binding?.goal?.statement.kind === "AssumeProve" && !binding.isSubstituted;
};

const findBinding = (name: string, scope: LocalName | undefined, unit: Unit): Binding | undefined =>
  lookupLocal(scope, name) ?? findSymbol(name, unit);

const getNameRange = (location: SourceLocation, name: string): SourceRange => ({
  module: location.range?.module ?? "",
  start: location,
  end: { line: location.line, column: location.column + name.length - 1 },
});

const getSpelledNameRange = (
  expression: Expression & { kind: "Identifier" | "Apply" | "OperatorReference" },
  name: string,
): SourceRange => {
  const selectorRange =
    expression.kind === "OperatorReference" ? undefined : expression.selectorRanges?.at(-1);
  return selectorRange
    ? { module: selectorRange.module, start: expression.location, end: selectorRange.end }
    : getNameRange(expression.location, expression.spelling ?? name);
};

const getFixity = (expression: Expression) => {
  if (expression.kind !== "Apply" || expression.argumentsRange) return undefined;
  if (expression.args.length === 2) return "infix";
  if (expression.args.length !== 1) return undefined;
  return expression.operator === "-." ? "prefix" : "postfix";
};

const BUILTIN_LOCATION = "In module --TLA+ BUILTINS--";

const SELECTABLE_KINDS = new Set<SymbolKind>(["Definition", "Instance", "Theorem"]);

const reportUnselectable = (name: string, range: SourceRange, unit: Unit) =>
  unit.errors.push({
    location: formatRange(range),
    message: `Cannot take subexpression of \`${resolveSynonym(name)}'.`,
  });

const isOperatorSymbol = (name: string) => !/^[\p{L}\d_]/u.test(name);

const isStepName = (name: string) =>
  name.startsWith("<") && ((name[1] >= "0" && name[1] <= "9") || name[1] === "*");

export const getOperandIndex = (operand: number | "<<" | ">>", count: number) => {
  if (typeof operand === "number") return operand >= 1 && operand <= count ? operand - 1 : -1;
  if (operand === "<<") return count > 0 ? 0 : -1;
  return count === 2 ? 1 : -1;
};

export const getNameSelectors = (
  name: string,
  args: Expression[],
  counts: number[] | undefined,
): Selector[] => {
  const parts = name.split("!");
  const partCounts =
    counts ?? parts.map((_part, index) => (index === parts.length - 1 ? args.length : 0));
  return parts.map((part, index) => {
    const start = partCounts.slice(0, index).reduce((sum, count) => sum + count, 0);
    return { kind: "Name", name: part, args: args.slice(start, start + partCounts[index]) };
  });
};

const getSelectors = (reference: Reference): Selector[] =>
  reference.kind === "Subexpression"
    ? reference.selectors
    : reference.kind === "Identifier"
      ? getNameSelectors(reference.name, [], undefined)
      : getNameSelectors(reference.operator, reference.args, reference.argumentCounts);

export const getBoundSets = (bounds: Bound[]) =>
  bounds.filter((_bound, index) => !hasSameSetAsPrevious(bounds, index)).map((bound) => bound.set);

export const getBinder = (
  expression: Expression,
): { names: string[]; body: Expression; sets: Expression[] } | undefined => {
  switch (expression.kind) {
    case "Forall":
    case "Exists":
    case "FunctionConstruction":
      return {
        names: getBoundNames(expression.bounds),
        body: expression.body,
        sets: getBoundSets(expression.bounds),
      };
    case "SetMap":
      return {
        names: getBoundNames(expression.bounds),
        body: expression.expression,
        sets: getBoundSets(expression.bounds),
      };
    case "SetFilter":
      return {
        names: getPatternNames(expression.bound.pattern),
        body: expression.predicate,
        sets: [expression.bound.set],
      };
    case "Choose":
      return {
        names: getPatternNames(expression.pattern),
        body: expression.body,
        sets: expression.set ? [expression.set] : [],
      };
    case "UnboundedQuantifier":
    case "Lambda":
      return {
        names: expression.kind === "Lambda" ? expression.params : expression.names,
        body: expression.body,
        sets: [],
      };
    default:
      return undefined;
  }
};

// SANY parses `a /\ b /\ c` as `(a /\ b) /\ c`, so an infix junction has two operands.
const getJunctionOperands = (expression: Expression & { kind: "And" | "Or" }) => {
  const operands = expression.operands;
  const range = expression.location.range;
  const end = expression.prefixEnds?.[operands.length - 3];
  if (expression.isBulleted || !range || !end) return operands;
  return [
    {
      ...expression,
      operands: operands.slice(0, -1),
      prefixEnds: expression.prefixEnds?.slice(0, -1),
      location: { ...expression.location, range: withRangeEnd(range, end) },
    },
    operands[operands.length - 1],
  ];
};

export const getOperands = (expression: Expression): Expression[] | undefined => {
  switch (expression.kind) {
    case "Apply":
      return expression.args;
    case "And":
    case "Or":
      return getJunctionOperands(expression);
    case "If":
      return [expression.condition, expression.consequent, expression.alternative];
    case "Tuple":
    case "SetEnumeration":
      return expression.elements;
    case "Record":
    case "RecordSet":
      return expression.fields.map((field) => field.value);
    case "FunctionApplication":
      return [
        expression.function,
        expression.args.length === 1
          ? expression.args[0]
          : { kind: "Tuple", elements: expression.args, location: expression.location },
      ];
    case "FieldAccess":
      return [
        expression.record,
        { kind: "String", value: expression.field, location: expression.location },
      ];
    case "Prime":
    case "Unchanged":
    case "Enabled":
    case "Always":
    case "Eventually":
    case "Selection":
      return [expression.expression];
    case "BoxAction":
    case "AngleAction":
      return [expression.action, expression.subscript];
    case "WeakFairness":
    case "StrongFairness":
      return [expression.subscript, expression.action];
    case "FunctionSet":
      return [expression.domain, expression.range];
    case "Product":
      return expression.factors;
    case "Except":
      return [expression.function];
    default:
      return undefined;
  }
};

const isReference = (expression: Expression): expression is Reference =>
  expression.kind === "Identifier" ||
  expression.kind === "Apply" ||
  expression.kind === "Subexpression";

const isInScopeOfDeclaration = (assumeProve: AssumeProve, clause: number) =>
  assumeProve.assumptions.slice(0, clause).some((assumption) => assumption.kind === "NewSymbol");

const findLabel = (expression: Expression, name: string): LabelExpression | undefined => {
  if (expression.kind === "Label") return expression.name === name ? expression : undefined;
  if (expression.kind === "Lambda" || expression.kind === "Selection") return undefined;
  if (expression.kind === "Let") return findLabel(expression.body, name);
  if (hasNoOperands(expression)) return undefined;
  if (expression.kind === "FunctionApplication" && isEmptyExpression(expression))
    return findLabel(expression.function, name);
  return getChildren(expression)
    .slice(0, generatedArgumentCounts.get(expression))
    .reduce<LabelExpression | undefined>(
      (found, child) => found ?? findLabel(child, name),
      undefined,
    );
};

const findAssumeProveLabel = (assumeProve: AssumeProve, name: string) =>
  [...assumeProve.assumptions, assumeProve.conclusion].reduce<
    LabelExpression | AssumeProve | undefined
  >(
    (found, clause, index) =>
      found ?? findClauseLabel(clause, name, isInScopeOfDeclaration(assumeProve, index)),
    undefined,
  );

const findClauseLabel = (
  clause: Expression | NewSymbol | AssumeProve,
  name: string,
  isForbidden: boolean,
): LabelExpression | AssumeProve | undefined => {
  if (isForbidden) return undefined;
  if (clause.kind === "AssumeProve" && clause.label)
    return clause.label.name === name ? clause : undefined;
  if (clause.kind === "AssumeProve") return findAssumeProveLabel(clause, name);
  if (clause.kind === "NewSymbol") return clause.set && findLabel(clause.set, name);
  return findLabel(clause, name);
};

const getLabelBody = (expression: Expression): Expression =>
  expression.kind === "Label" ? getLabelBody(expression.body) : expression;

const getSelectedBody = (expression: Expression): Expression =>
  expression.kind === "Let" && !expression.location.range
    ? getSelectedBody(expression.body)
    : getLabelBody(expression);

const getOperandName = (operand: number | "<<" | ">>") =>
  typeof operand === "number" ? `argument selector ${operand}` : operand;

const SCOPE_MESSAGE = "within the scope of a declaration\n from outside that declaration's scope.";

const checkSelection = (
  reference: Reference,
  selectors: Selector[],
  nameLength: number,
  goal: Goal,
  unit: Unit,
  use: SelectionUse,
  formals: string[],
) => {
  const report = (index: number | undefined, message: string) => {
    const range =
      (index === undefined ? undefined : reference.selectorRanges?.[index]) ??
      reference.location.range;
    if (range) unit.errors.push({ location: formatRange(range), message });
    return undefined;
  };
  const isOutOfScope = goal.isSuffices === goal.isInProof;
  const statement = goal.statement;
  const state: SelectionState = {
    node: statement,
    isGoal: true,
    isSufficesOpen: goal.isSuffices,
  };
  let params = 0;
  let args = 0;
  for (const [offset, selector] of selectors.slice(nameLength).entries()) {
    const index = offset + nameLength;
    const node = state.node;
    if (selector.kind === "Name") {
      if (selectors[index - 1].kind !== "Name") {
        const isLet =
          node.kind !== "NewSymbol" &&
          node.kind !== "AssumeProve" &&
          getLabelBody(node).kind === "Let";
        return isLet ? node : report(index - 1, "A name selector here must be from a LET clause.");
      }
      const clauses =
        statement.kind === "AssumeProve"
          ? [...statement.assumptions, statement.conclusion]
          : [statement];
      const found =
        index === nameLength
          ? clauses
              .map((clause, position) => ({
                position,
                label: findClauseLabel(clause, selector.name, false),
              }))
              .find((item) => item.label !== undefined)
          : {
              position: 0,
              label:
                node.kind === "Label"
                  ? findLabel(node.body, selector.name)
                  : node.kind === "AssumeProve"
                    ? findAssumeProveLabel(node, selector.name)
                    : undefined,
            };
      if (!found?.label) return report(index, `Cannot find label \`${selector.name}'.`);
      if (
        index === nameLength &&
        statement.kind === "AssumeProve" &&
        isInScopeOfDeclaration(statement, found.position) &&
        isOutOfScope
      ) {
        return report(
          nameLength,
          `Accessing subexpression labeled \`${selector.name}' of ASSUME/PROVE clause ${SCOPE_MESSAGE}`,
        );
      }
      if (selector.args.length !== (found.label.kind === "Label" ? found.label.params.length : 0)) {
        return report(index, `Label \`${selector.name}' used with wrong number of arguments.`);
      }
      if (found.label.kind === "Label") formals.push(...found.label.params);
      state.node = found.label;
      state.isGoal = false;
      state.isSufficesOpen = false;
      continue;
    }
    if (selector.kind === "Colon") {
      if (selectors[index - 1].kind !== "Name") {
        return report(index - 1, "!: should not follow an operand selector.");
      }
      const next = selectors[index + 1];
      if (next === undefined ? index !== nameLength : next.kind !== "Name") {
        return report(
          index,
          "`!:' can be used only after a name and either at the end after an\noperator name or before an operator name.",
        );
      }
      continue;
    }
    const operand =
      selector.kind === "Operand"
        ? getOperandName(selector.operand)
        : selector.kind === "At"
          ? "@"
          : "!(...)";
    const getPosition = (count: number) =>
      selector.kind === "Operand" ? getOperandIndex(selector.operand, count) : -1;
    const unexpectedNull = `An unexpected null node specified by '${operand}'.\nThis is probably due to a previous error.`;
    if (state.isSufficesOpen) {
      if (getPosition(1) !== 0) {
        return report(
          index,
          node.kind === "AssumeProve"
            ? "Accessing non-existent subexpression of a SUFFICES"
            : `Nonexistent operand specified by \`${operand}'.`,
        );
      }
      state.isSufficesOpen = false;
      continue;
    }
    if (node.kind === "NewSymbol") return node;
    if (node.kind !== "AssumeProve") {
      const expression = getSelectedBody(node);
      if (unresolvedExpressions.has(expression)) {
        return report(
          index,
          "Subexpression selection failed, probably due to an error in the selected expression.",
        );
      }
      if (expression.kind === "Let") {
        if (selector.kind !== "Operand" || getPosition(1) !== 0) {
          return report(index, "A LET/IN expression has only one operand.");
        }
        state.node = expression.body;
        state.isGoal = false;
        continue;
      }
      if (["Number", "Decimal", "String"].includes(expression.kind)) {
        return report(index, "Selecting subexpression of expression that has none.");
      }
      if (isEmptyExpression(expression)) {
        return report(index, `Choosing operand \`${operand}' of subexpression with no operands.`);
      }
      const binder = getBinder(expression);
      if (binder && selector.kind !== "Operand") {
        const count = selector.kind === "Bound" ? selector.args.length : 0;
        if (selector.kind === "Bound" && count !== binder.names.length) {
          return report(
            index,
            `Selector with ${count} argument(s) used for quantifier with ${binder.names.length} bound identifier(s).`,
          );
        }
        params += binder.names.length;
        formals.push(...binder.names);
        args += count;
        state.node = binder.body;
        state.isGoal = false;
        continue;
      }
      const operands =
        unit.goalOperands.get(expression) ??
        (expression.kind === "Identifier" ? [] : (binder?.sets ?? getOperands(expression)));
      if (!operands) return node;
      const isExcept = expression.kind === "Except";
      const position = getPosition(isExcept ? expression.updates.length + 1 : operands.length);
      if (position === -1) return report(index, `Nonexistent operand specified by \`${operand}'.`);
      if (isExcept && position > 0) {
        return report(index, "Selecting subexpression of an EXCEPT not yet implemented.");
      }
      state.node = operands[position];
      state.isGoal = false;
      if (unresolvedExpressions.has(state.node)) return report(index, unexpectedNull);
      continue;
    }
    const clauses = [...node.assumptions, node.conclusion];
    const position = getPosition(clauses.length);
    if (position === -1) return report(index, `Nonexistent operand specified by \`${operand}'.`);
    if (isInScopeOfDeclaration(node, position) && (!state.isGoal || isOutOfScope)) {
      return report(index, `Accessing ASSUME/PROVE clause ${SCOPE_MESSAGE}`);
    }
    const clause = clauses[position];
    if (clause.kind === "NewSymbol" && index !== selectors.length - 1) {
      return report(index, "Selected a subexpression of a NEW clause of an ASSUME.");
    }
    state.node = clause;
    state.isGoal = false;
    if (
      clause.kind !== "NewSymbol" &&
      clause.kind !== "AssumeProve" &&
      unresolvedExpressions.has(clause)
    ) {
      return report(index, unexpectedNull);
    }
  }
  if (state.node.kind === "AssumeProve") {
    return use === "Fact" || (use === "Definition" && state.node.label !== undefined)
      ? state.node
      : report(
          undefined,
          state.node.label
            ? "ASSUME/PROVE used where an expression is required."
            : "Selected ASSUME/PROVE instead of expression.",
        );
  }
  if (state.node.kind === "NewSymbol") {
    return use === "Fact"
      ? state.node
      : report(undefined, "Selected a NEW declaration as an expression or operator.");
  }
  if (params !== args) return report(undefined, `Expected ${params} arguments but found ${args}.`);
  return state.node;
};

const isLabelReported = (location: SourceLocation, unit: Unit) => {
  const message = unit.isGenerated
    ? undefined
    : !unit.hasLabelScope
      ? "Label not in definition or proof step."
      : unit.isLabelForbidden
        ? "Label not allowed within scope of declaration in nested ASSUME/PROVE."
        : unit.isInExcept
          ? "Labels inside EXCEPT clauses are not yet implemented."
          : undefined;
  if (message === undefined || !location.range) return false;
  unit.errors.push({ location: formatRange(location.range), message });
  return true;
};

const checkLabel = (
  label: Pick<LabelExpression, "name" | "params" | "paramRanges" | "location">,
  scope: LocalName | undefined,
  unit: Unit,
) => {
  const range = label.location.range;
  if (!range || unit.isGenerated) return;
  const location = formatRange(range);
  const legal = label.params.filter((param, index) => {
    const isLegal = lookupLocal(scope, param)?.kind === "Parameter";
    const paramRange = label.paramRanges?.[index];
    if (!isLegal && paramRange) {
      unit.errors.push({
        location: formatRange(paramRange),
        message: `Illegal parameter ${param} of label \`${label.name}'.`,
      });
    }
    return isLegal;
  });
  for (const param of legal.filter((innerParam, index) => legal.indexOf(innerParam) !== index))
    unit.errors.push({
      location,
      message: `Repeated formal parameter ${param} \nin label \`${label.name}'.`,
    });
  for (const param of unit.labelParams.filter((innerParam) => !legal.includes(innerParam)))
    unit.errors.push({
      location,
      message: `Label ${label.name} must contain formal parameter \`${param}'.`,
    });
  const extra = [
    ...new Set(legal.filter((param) => !unit.labelParams.includes(param))),
    ...label.params.filter((param) => !legal.includes(param)),
  ];
  if (extra.length > 0) {
    unit.errors.push({
      location,
      message: `Label ${label.name} declares extra parameter(s)  ${extra.map((param) => `${param}  `).join("")}`,
    });
  }
  if (unit.labels.has(label.name)) {
    unit.errors.push({ location, message: `Duplicate label \`${label.name}'.` });
  }
  unit.labels.add(label.name);
};

const checkReference = (
  expression: Expression,
  scope: LocalName | undefined,
  unit: Unit,
  use: SelectionUse,
) => {
  if (!isReference(expression)) return false;
  if (
    expression.kind !== "Subexpression" &&
    !(expression.kind === "Identifier" ? expression.name : expression.operator).includes("!")
  ) {
    return undefined;
  }
  const selectors = getSelectors(expression);
  let name = "";
  let argumentCount = 0;
  for (let nameLength = 1; nameLength < selectors.length; nameLength++) {
    const selector = selectors[nameLength - 1];
    if (selector.kind !== "Name") return undefined;
    name = nameLength === 1 ? selector.name : `${name}!${selector.name}`;
    argumentCount += selector.args.length;
    const goal = lookupLocal(scope, name)?.goal ?? getGoal(name, unit);
    if (goal) {
      const arity = (lookupLocal(scope, name) ?? unit.bindings.get(name))?.arity ?? 0;
      const range =
        (expression.kind === "Identifier"
          ? undefined
          : expression.argumentRanges?.[nameLength - 1]) ?? expression.location.range;
      if (use !== "Definition" && argumentCount !== arity && range) {
        unit.errors.push({
          location: formatRange(range),
          message: `The operator ${name} requires ${arity - argumentCount + selector.args.length} arguments.`,
        });
        emptyExpressions.add(expression);
        return { node: undefined };
      }
      const formals: string[] = [];
      const node = checkSelection(expression, selectors, nameLength, goal, unit, use, formals);
      if (!node) emptyExpressions.add(expression);
      if (node && node.kind !== "NewSymbol" && node.kind !== "AssumeProve") {
        const args = selectors.flatMap((innerSelector) =>
          "args" in innerSelector ? innerSelector.args : [],
        );
        // SANY applies a LAMBDA to a selection's arguments, or wraps a selection without them in $Nop.
        unit.goalOperands.set(expression, args.length > 0 ? args : [node]);
        unit.goalSelections.set(
          expression,
          args.length > 0
            ? { kind: "Lambda", params: formals, body: node, location: expression.location }
            : node,
        );
      }
      return { node };
    }
  }
  return undefined;
};

const isInstanceName = (name: string, scope: LocalName | undefined, unit: Unit) => {
  const binding = lookupLocal(scope, name) ?? getModuleBinding(name, unit, undefined);
  if (binding) return binding.kind === "Instance";
  return (
    findInstance(name, scope, unit) !== undefined &&
    [...unit.bindings.keys()].some((key) => key.startsWith(`${name}!`))
  );
};

const getSymbolArity = (
  expression: Expression & { kind: "Identifier" | "Apply" | "OperatorReference" },
  name: string,
  scope: LocalName | undefined,
  unit: Unit,
  isOperatorArgument = false,
) => {
  const location = expression.location;
  if (isSelectionReported(expression, scope, unit)) return undefined;
  const renamed = renamedSymbols.get(expression);
  if (renamed !== undefined) return renamed.arity;
  if (isKey(name)) return expression.kind === "Apply" ? expression.args.length : 0;
  const local = lookupLocal(scope, name);
  if (local?.nonFactStep) {
    unit.errors.push({
      location: formatRange(getSpelledNameRange(expression, name)),
      message: "Step number of non-expression step used as an expression.",
    });
    return undefined;
  }
  const keyword = local?.goal?.keyword;
  if (keyword) {
    unit.errors.push({
      location: formatRange(getSpelledNameRange(expression, name)),
      message: `${keyword} proof step selected instead of expression.`,
    });
    return undefined;
  }
  if (checkReference(expression, scope, unit, "Expression") || (isStepName(name) && local)) {
    return expression.kind === "Apply" ? expression.args.length : 0;
  }
  if (isInstanceName(name, scope, unit)) {
    const instance = lookupLocal(scope, name) ?? getModuleBinding(name, unit, undefined);
    const count = expression.kind === "Apply" ? expression.args.length : 0;
    const names = name.split("!");
    // SANY counts an instance's arguments only where an expression is expected.
    if (!isOperatorArgument && instance?.kind === "Instance" && instance.arity !== count) {
      const prefixes = getInstances(names, scope, unit);
      if (expression.kind === "Apply") {
        matchInstanceArguments(
          getSelectors(expression),
          expression.selectorRanges,
          prefixes,
          scope,
          unit,
        );
      }
      unit.errors.push({
        location: formatRange(
          (expression.kind === "Apply" && expression.argumentsRange) ||
            getSpelledNameRange(expression, name),
        ),
        message: `The operator ${name} requires ${instance.arity - (prefixes.findLast((prefix) => prefix !== undefined)?.arity ?? 0)} arguments.`,
      });
      return undefined;
    }
    const range = getSpelledNameRange(expression, name);
    if (!isOperatorArgument && expression.kind === "Apply") {
      matchInstanceArguments(
        getSelectors(expression),
        expression.selectorRanges,
        getInstances(names, scope, unit, names.length),
        scope,
        unit,
      );
    }
    unit.errors.push({
      location: formatRange(
        withRangeStart(range, {
          line: range.end.line,
          column: range.end.column - name.slice(name.lastIndexOf("!") + 1).length + 1,
        }),
      ),
      message: `Operator name ${name} is incomplete.`,
    });
    return undefined;
  }
  const prefix = name.includes("!") ? name.slice(0, name.indexOf("!")) : "";
  const selected =
    prefix === "" ? undefined : (lookupLocal(scope, prefix) ?? findSymbol(prefix, unit));
  if (
    selected &&
    (!SELECTABLE_KINDS.has(selected.kind) || lookupLocal(scope, prefix)?.nonFactStep)
  ) {
    reportUnselectable(
      prefix,
      (expression.kind !== "OperatorReference" && expression.selectorRanges?.[0]) ||
        getSpelledNameRange(expression, name),
      unit,
    );
    return undefined;
  }
  if (
    expression.kind !== "OperatorReference" &&
    prefix !== "" &&
    isPendingSelectionReported(
      prefix,
      expression.kind === "Apply" && expression.argumentCounts
        ? expression.args.slice(0, expression.argumentCounts[0])
        : [],
      expression.selectorRanges?.[0],
      (expression.kind === "Apply" ? expression.argumentRanges?.[0] : undefined) ?? location.range,
      scope,
      unit,
    )
  ) {
    return undefined;
  }
  if (local && expression.kind !== "OperatorReference") {
    expression.resolution = local.isSelf
      ? SELF_RESOLUTION
      : local.kind === "Definition"
        ? DEFINITION_RESOLUTION
        : LOCAL_RESOLUTION;
  }
  if (local) return local.arity;
  const binding = unit.bindings.get(name);
  if (binding?.goal?.statement.kind === "AssumeProve" && !binding.isSubstituted) {
    return binding.arity;
  }
  const symbol = findSymbol(name, unit);
  if (symbol) {
    unit.linkSymbol(symbol.key);
    if (expression.kind === "Identifier") expression.name = symbol.key;
    else expression.operator = symbol.key;
    if (symbol.kind === "Variable" && symbol.range) {
      variableDeclarations.set(expression, symbol.range);
    }
    for (const application of operandApplications.get(expression) ?? []) {
      application.operator = symbol.key;
    }
    renamedSymbols.set(expression, symbol);
    return symbol.arity;
  }
  const parts = name.split("!");
  const isSelectedInto = parts.slice(1).some((_part, index) => {
    const head = parts.slice(0, index + 1).join("!");
    const headBinding = lookupLocal(scope, head) ?? findSymbol(head, unit);
    return headBinding !== undefined && headBinding.kind !== "Instance";
  });
  if ((selected && isSelectedInto) || (prefix !== "" && isFact(prefix, unit))) {
    return expression.kind === "Apply" ? expression.args.length : 0;
  }
  const fixity = getFixity(expression);
  const isOperatorApplication = expression.kind === "OperatorReference" || fixity !== undefined;
  if (!isOperatorSymbol(name) || isStepName(name) || !isOperatorApplication) {
    if (!isOperatorArgument && expression.kind === "Apply") {
      matchInstanceArguments(
        getSelectors(expression),
        expression.selectorRanges,
        getInstances(parts, scope, unit),
        scope,
        unit,
      );
    }
    unit.errors.push({
      location: formatRange(getSpelledNameRange(expression, name)),
      message: `Unknown operator: \`${resolveSynonym(name)}'.`,
    });
    return undefined;
  }
  const spelling = expression.spelling ?? name;
  unit.errors.push({
    location: formatRange(
      fixity === "prefix" && spelling === "-."
        ? getNameRange(location, "-")
        : getSpelledNameRange(expression, name),
    ),
    message: `Could not find declaration or definition of symbol '${spelling}'.`,
  });
  if (fixity) unresolvedExpressions.add(expression);
  if (fixity && location.range) {
    unit.errors.push({
      location: formatRange(location.range),
      message: `Couldn't resolve ${fixity} operator symbol \`${spelling}'.`,
    });
  }
  return undefined;
};

const resolveBounds = (bounds: Bound[], scope: LocalName | undefined, unit: Unit) => {
  for (const set of getBoundSets(bounds)) resolveExpression(set, scope, unit);
  return bounds.reduce(
    (current, bound) =>
      bindNames(current, getPatternNames(bound.pattern), bound.pattern.ranges, unit),
    scope,
  );
};

const isReferenced = (expression: Expression, name: string): boolean => {
  const visit = (node: Expression): boolean =>
    (node.kind === "Identifier" && node.name === name && isLocallyResolved(node)) ||
    someChild(node, visit);
  return visit(expression);
};

const markRecursiveConstructions = (expression: Expression, name: string): void => {
  const visit = (node: Expression): void => {
    if (node.kind === "FunctionConstruction" && isReferenced(node.body, name)) {
      node.isRecursive = true;
    }
    forEachChild(node, visit);
  };
  visit(expression);
};

const resolveDefinition = (
  definition: Definition,
  scope: LocalName | undefined,
  outer: Unit,
  recursive: Set<Binding>,
) => {
  const unit = {
    ...outer,
    hasLabelScope: true,
    labelParams: definition.kind === "Function" ? getBoundNames(definition.bounds) : [],
    labels: new Set<string>(),
  };
  const name = definition.name;
  const range = definition.location.range;
  const report = (message: string) => {
    if (range && !unit.isGenerated) unit.errors.push({ location: formatRange(range), message });
  };
  const inner =
    definition.kind === "Function"
      ? resolveBounds(definition.bounds, scope, unit)
      : bindParams(scope, definition.params, unit);
  const current = lookupLocal(inner, name) ?? getModuleBinding(name, unit, range);
  const isDeclared = current?.isPending === true && recursive.has(current);
  if (current?.isPending && !isDeclared) {
    report(
      `Recursive ${definition.kind === "Function" ? "function" : "operator"} ${resolveSynonym(name)} defined at wrong LET/IN level.`,
    );
  } else if (current && !isDeclared) {
    report(
      definition.kind === "Function"
        ? `Function name \`${name}' already defined or declared.`
        : `Operator ${resolveSynonym(name)} already defined or declared.`,
    );
  } else if (current && definition.kind === "Function" && current.arity > 0) {
    report(`Function ${resolveSynonym(name)} has operator arguments in its RECURSIVE declaration.`);
  } else if (
    current &&
    definition.kind === "Operator" &&
    // Deviation from SANY: Generator#processOperator compares only the last parameter's arity with the RECURSIVE declaration's.
    (current.arity !== definition.params.length ||
      definition.params.some((param) => param.arity > 0))
  ) {
    report(
      `Definition of ${resolveSynonym(name)} has different arity than its RECURSIVE declaration.`,
    );
  }
  if (current && isDeclared && definition.kind === "Operator") {
    current.params = getParamArities(definition);
  }
  if (definition.kind === "Function") {
    const isTaken = current !== undefined && !isDeclared;
    const isTakenByDefinition =
      isTaken &&
      !current.isPending &&
      (current.kind === "Definition" || current.kind === "Instance");
    resolveExpression(
      definition.body,
      !isTaken
        ? { name, kind: "Parameter", arity: 0, range, parent: inner, isSelf: !isDeclared }
        : isTakenByDefinition
          ? inner
          : scope,
      unit,
    );
    markRecursiveConstructions(definition.body, name);
    definition.isSelfReferential = isReferenced(definition.body, name);
  } else resolveExpression(definition.body, inner, unit);
  if (current && isDeclared) {
    if (definition.kind === "Operator" || current.arity === 0) {
      current.isPending = false;
      current.range = range;
    }
    return false;
  }
  return definition.kind === "Function"
    ? current === undefined
    : isBindable(
        name,
        lookupLocal(scope, name) ?? getModuleBinding(name, unit, range),
        { kind: "Definition", arity: getArity(definition), range },
        unit,
      );
};

const resolveDefinitions = (
  definitions: Definition[],
  scope: LocalName | undefined,
  unit: Unit,
  instances: Instance[] = [],
  declarations: Declaration[] = [],
  recursive = new Set<Binding>(),
) => {
  const declaredLocals = new Map<Declaration, LocalName | undefined>();
  const bindDeclaration = (parent: LocalName | undefined, declaration: Declaration) => {
    const binding: Binding = {
      kind: "Definition",
      arity: declaration.arity,
      params: Array(declaration.arity).fill(0),
      range: declaration.location.range,
    };
    const local: LocalName | undefined = isBindable(
      declaration.name,
      lookupLocal(parent, declaration.name) ??
        getModuleBinding(declaration.name, unit, binding.range),
      binding,
      unit,
    )
      ? { ...binding, name: declaration.name, parent, isPending: true }
      : undefined;
    if (local) recursive.add(local);
    declaredLocals.set(declaration, local);
    return local ?? parent;
  };
  const pending = [...(unit.isGenerated ? [] : instances), ...declarations].toSorted(
    (left, right) => compareLocations(left.location, right.location),
  );
  const resolvePending = (
    current: LocalName | undefined,
    isDue: (item: Instance | Declaration) => boolean,
  ) => {
    const count = pending.findIndex((item) => !isDue(item));
    return pending
      .splice(0, count === -1 ? pending.length : count)
      .reduce(
        (parent, item) =>
          "kind" in item ? resolveLocalInstance(item, parent, unit) : bindDeclaration(parent, item),
        current,
      );
  };
  const resolved = definitions.reduce<LocalName | undefined>((previous, definition) => {
    if (isInstantiated(definition) && !unit.isGenerated) return previous;
    const isCopy = isKey(definition.name) || isInstantiated(definition);
    const current = isCopy
      ? previous
      : resolvePending(previous, (item) => !isBefore(definition.location, item.location));
    const local: LocalName = {
      name: definition.name,
      arity: getArity(definition),
      kind: "Definition",
      range: definition.location.range,
      parent: current,
      functionArity: getFunctionArity(definition),
    };
    if (isCopy) return { ...local, params: getParamArities(definition) };
    const isInstanced = instances.some((instance) => instance.location === definition.location);
    const isGenerated = unit.isGenerated || definition.isLocal;
    const inner = isInstanced
      ? { ...unit, isGenerated: true, errors: [], warnings: [] }
      : isGenerated
        ? { ...unit, isGenerated }
        : unit;
    return resolveDefinition(definition, current, inner, recursive)
      ? { ...local, params: getParamArities(definition) }
      : current;
  }, scope);
  const resolvedScope = resolvePending(resolved, () => true);
  for (const [declaration, local] of declaredLocals) {
    const range = declaration.location.range;
    if (range && !unit.isGenerated && (!local || local.isPending)) {
      unit.errors.push({
        location: formatRange(range),
        message: `Symbol ${resolveSynonym(declaration.name)} declared in RECURSIVE statement but not defined.`,
      });
    }
  }
  return resolvedScope;
};

const getInstances = (
  names: string[],
  scope: LocalName | undefined,
  unit: Unit,
  prefixCount = names.length - 1,
) => {
  const prefixes = names
    .slice(0, prefixCount)
    .map((_name, index) => names.slice(0, index + 1).join("!"));
  const bindings = prefixes.map(
    (prefix) => lookupLocal(scope, prefix) ?? getModuleBinding(prefix, unit, undefined),
  );
  const end = bindings.findIndex((binding) => binding !== undefined && binding.kind !== "Instance");
  return bindings.map((binding, index) =>
    binding?.kind === "Instance" && (end === -1 || index < end)
      ? {
          name: prefixes[index],
          arity: binding.arity,
          params: binding.params,
          range: binding.range,
        }
      : undefined,
  );
};

const matchInstanceArguments = (
  selectors: Selector[],
  ranges: SourceRange[] | undefined,
  instances: (InstancePrefix | undefined)[],
  scope: LocalName | undefined,
  unit: Unit,
) =>
  instances.flatMap((instance, position) => {
    const selector = selectors[position];
    if (!instance || selector.kind !== "Name") return [];
    const offset = instances[position - 1]?.arity ?? 0;
    return selector.args.map((argument, index) =>
      matchArgument(
        argument,
        instance.params?.[offset + index] ?? 0,
        offset + index,
        instance.name,
        ranges?.[position],
        scope,
        unit,
      ),
    );
  });

const findInstance = (name: string, scope: LocalName | undefined, unit: Unit) => {
  const names = name.split("!");
  return getInstances(names, scope, unit, names.length)[0];
};

const isInstanceArityReported = (
  expression: Expression,
  scope: LocalName | undefined,
  unit: Unit,
) => {
  if (!isReference(expression)) return false;
  const name =
    expression.kind === "Subexpression"
      ? undefined
      : expression.kind === "Identifier"
        ? expression.name
        : expression.operator;
  if (name !== undefined && !name.includes("!")) return false;
  const selectors = getSelectors(expression);
  const nameCount = selectors.findIndex((selector) => selector.kind !== "Name");
  const names = selectors
    .slice(0, nameCount === -1 ? selectors.length : nameCount)
    .flatMap((selector) => (selector.kind === "Name" ? [selector] : []));
  const instances = getInstances(
    names.map((innerName) => innerName.name),
    scope,
    unit,
    nameCount === -1 ? names.length - 1 : names.length,
  );
  const index = instances.findIndex(
    (instance, position) =>
      instance !== undefined &&
      (instances[position - 1]?.arity ?? 0) + names[position].args.length !== instance.arity,
  );
  const instance = instances[index];
  if (!instance) return false;
  matchInstanceArguments(
    selectors,
    expression.selectorRanges,
    instances.slice(0, index),
    scope,
    unit,
  );
  const range =
    (expression.kind === "Identifier" ? undefined : expression.argumentRanges?.[index]) ??
    expression.location.range;
  if (range) {
    unit.errors.push({
      location: formatRange(range),
      message: `The operator ${instance.name} requires ${instance.arity - (instances[index - 1]?.arity ?? 0)} arguments.`,
    });
  }
  return true;
};

const isArgumentCountReported = (
  callee: Binding | undefined,
  expression: Expression & { kind: "Identifier" | "Apply" },
  name: string,
  unit: Unit,
) => {
  const params = callee?.kind === "Definition" ? callee.params : undefined;
  if (!callee || !params || params.length === callee.arity) return false;
  const range =
    expression.kind === "Identifier"
      ? getSpelledNameRange(expression, name)
      : expression.location.range;
  if (range && !unit.isGenerated) {
    unit.errors.push({
      location: formatRange(range),
      message: `Wrong number of arguments (${expression.kind === "Identifier" ? 0 : expression.args.length}) given to operator '${resolveSynonym(name)}', \nwhich requires ${params.length} arguments.`,
    });
  }
  return true;
};

const reportAt = (unit: Unit, range: SourceRange | undefined, message: string) => {
  if (range) unit.errors.push({ location: formatRange(range), message });
};

const resolveExpressionArgument = (
  argument: Expression,
  scope: LocalName | undefined,
  unit: Unit,
) => {
  const selectionError = operatorSelectionErrors.get(argument);
  // Deviation from SANY: SANY names its internal node kind here, where tla-ts words it as for a name.
  if (argument.kind === "Lambda" && argument.operator !== undefined) {
    unresolvedExpressions.add(argument);
    reportAt(
      unit,
      argument.location.range,
      `The operator ${resolveSynonym(argument.operator)} requires 1 arguments.`,
    );
  } else if (selectionError) {
    unit.errors.push(selectionError);
  } else if (argument.kind === "Lambda" && argument.location.range) {
    unresolvedExpressions.add(argument);
    reportAt(
      unit,
      argument.location.range,
      "LAMBDA expression used where an expression is required.",
    );
  } else if (argument.kind === "OperatorReference") {
    unresolvedExpressions.add(argument);
    const operator = argument.operator;
    const argArity = getSymbolArity(argument, operator, scope, unit);
    if (argArity !== undefined) {
      reportAt(
        unit,
        argument.location.range,
        `The operator ${resolveSynonym(operator)} requires ${argArity} arguments.`,
      );
    }
  } else resolveExpression(argument, scope, unit);
};

const getSelectorArgumentError = (reference: Expression, isDefEntry = false) => {
  if (!isReference(reference)) return undefined;
  // SANY reads a reference that ends in arguments as an application, not as a selector's arguments, outside a DEF clause.
  const selectors =
    isDefEntry ||
    reference.kind === "Subexpression" ||
    (reference.kind === "Apply" && reference.argumentCounts?.at(-1) === 0)
      ? getSelectors(reference)
      : [];
  const index = selectors.findIndex((selector) => "args" in selector && selector.args.length > 0);
  if (index === -1) return undefined;
  const selector = selectors[index];
  return {
    index,
    range: reference.selectorRanges?.[index],
    message: `Selector \`${selector.kind === "Name" ? selector.name : "!(...)"}' should not have argument(s).`,
  };
};

const reportOperatorArity = (
  name: string,
  arity: number,
  expected: number,
  index: number,
  operator: string,
  operatorRange: SourceRange | undefined,
  scope: LocalName | undefined,
  unit: Unit,
) => {
  const definition =
    findInstance(operator, scope, unit)?.range ?? findBinding(operator, scope, unit)?.range;
  if (!definition) return;
  reportAt(
    unit,
    operatorRange,
    `Operator with incorrect arity passed as argument. \nOperator '${resolveSynonym(name)}' of arity ${arity} is argument number ${index + 1} (counting from 1) to operator \`${formatRange(definition)}', \nbut an operator of arity ${expected} was expected.`,
  );
};

const isSelectorArgumentReported = (reference: Expression, unit: Unit) => {
  const argumentError = getSelectorArgumentError(reference);
  if (argumentError) reportAt(unit, argumentError.range, argumentError.message);
  return argumentError !== undefined;
};

const matchArgument = (
  innerArgument: Expression,
  expected: number,
  index: number,
  operator: string,
  operatorRange: SourceRange | undefined,
  scope: LocalName | undefined,
  unit: Unit,
) => {
  if (expected === 0) {
    resolveExpressionArgument(innerArgument, scope, unit);
    return true;
  }
  const parenthesized = parenthesizedRanges.get(innerArgument);
  if (parenthesized) {
    reportAt(
      unit,
      parenthesized,
      `An expression appears as argument number ${index + 1} (counting from 1) to operator '${operator}', in a position an operator is required.`,
    );
    return false;
  }
  const reference = selections.get(innerArgument) ?? innerArgument;
  if (isSelectorArgumentReported(reference, unit)) return false;
  if (innerArgument.kind === "Lambda") {
    if (selections.has(innerArgument)) resolveExpression(innerArgument, scope, unit);
    else resolveLambda(innerArgument, scope, unit);
    if (findNullError(nullSelections.get(innerArgument))) return false;
    const isMatched = innerArgument.params.length === expected;
    if (!isMatched && selections.has(innerArgument)) {
      reportAt(
        unit,
        innerArgument.location.range,
        `Expected arity ${expected} but found operator of arity ${innerArgument.params.length}.`,
      );
    } else if (!isMatched && innerArgument.location.range && innerArgument.operator === undefined) {
      reportAt(
        unit,
        operatorRange,
        `Lambda expression with arity ${innerArgument.params.length} used as argument ${index + 1} of operator \`${operator}', \nbut an operator of arity ${expected} is required.`,
      );
    } else if (!isMatched && innerArgument.operator !== undefined) {
      reportOperatorArity(
        innerArgument.operator,
        innerArgument.params.length,
        expected,
        index,
        operator,
        operatorRange,
        scope,
        unit,
      );
    }
    return isMatched && !operatorParamSelections.has(innerArgument);
  }
  if (reference !== innerArgument) {
    const failed = findNullError(nullSelections.get(innerArgument));
    if (failed) unit.errors.push(failed);
    if (!failed) {
      reportAt(
        unit,
        reference.location.range,
        `Expected arity ${expected} but found operator of arity 0.`,
      );
    }
    return false;
  }
  if (innerArgument.kind === "Subexpression") {
    resolveExpression(innerArgument, scope, unit);
    return false;
  }
  if (innerArgument.kind === "ExceptAt") {
    reportAt(unit, innerArgument.location.range, "Unknown operator: `@'.");
    return false;
  }
  if (innerArgument.kind !== "Identifier" && innerArgument.kind !== "OperatorReference") {
    reportAt(
      unit,
      innerArgument.location.range,
      `An expression appears as argument number ${index + 1} (counting from 1) to operator '${operator}', in a position an operator is required.`,
    );
    return false;
  }
  const name = innerArgument.kind === "Identifier" ? innerArgument.name : innerArgument.operator;
  const binding = findBinding(name, scope, unit);
  const argParams = binding?.kind === "Theorem" ? [] : (binding?.params ?? []);
  const argArity = getSymbolArity(innerArgument, name, scope, unit, true);
  if (innerArgument.kind === "Identifier" && argArity !== undefined && argArity !== expected) {
    reportAt(
      unit,
      getSpelledNameRange(innerArgument, name),
      `Expected arity ${expected} but found operator of arity ${argArity}.`,
    );
  }
  if (
    innerArgument.kind === "OperatorReference" &&
    argArity !== undefined &&
    argArity !== expected
  ) {
    reportOperatorArity(name, argArity, expected, index, operator, operatorRange, scope, unit);
  }
  if (argArity === expected && isAssumeProveTheorem(name, scope, unit)) {
    reportAt(
      unit,
      innerArgument.location.range,
      "ASSUME/PROVE used where an expression is required.",
    );
    return false;
  }
  // Deviation from SANY: OpDefNode#matchingOpArgOperand reads as many parameters as a RECURSIVE declaration gives and crashes when the definition has fewer.
  return argArity === expected && argParams.every((param) => param === 0);
};

const reportApplyArity = (
  expression: Expression & { kind: "Apply" },
  operator: string,
  arity: number,
  scope: LocalName | undefined,
  unit: Unit,
) => {
  const instances = getInstances(operator.split("!"), scope, unit);
  matchInstanceArguments(
    getNameSelectors(operator, expression.args, expression.argumentCounts),
    expression.selectorRanges,
    instances,
    scope,
    unit,
  );
  unit.errors.push({
    location: formatRange(expression.argumentsRange ?? getSpelledNameRange(expression, operator)),
    message: `The operator ${resolveSynonym(operator)} requires ${arity - (instances.findLast((instance) => instance !== undefined)?.arity ?? 0)} arguments.`,
  });
};

const matchOperatorArguments = (
  expression: Expression & { kind: "Apply" },
  operator: string,
  params: number[],
  scope: LocalName | undefined,
  unit: Unit,
) => {
  const prefixMatches = matchInstanceArguments(
    getNameSelectors(operator, expression.args, expression.argumentCounts),
    expression.selectorRanges,
    getInstances(operator.split("!"), scope, unit),
    scope,
    unit,
  );
  const operatorRange =
    expression.selectorRanges?.at(-1) ?? getSpelledNameRange(expression, operator);
  return [
    ...prefixMatches,
    ...expression.args
      .slice(prefixMatches.length, params.length)
      .map((argument, index) =>
        matchArgument(
          argument,
          params[prefixMatches.length + index],
          prefixMatches.length + index,
          operator,
          operatorRange,
          scope,
          unit,
        ),
      ),
  ];
};

const resolveApply = (
  expression: Expression & { kind: "Apply" },
  scope: LocalName | undefined,
  unit: Unit,
) => {
  const operator = expression.operator;
  const callee = findBinding(operator, scope, unit) ?? renamedSymbols.get(expression);
  const arity = isInstanceArityReported(expression, scope, unit)
    ? undefined
    : getSymbolArity(expression, operator, scope, unit);
  if (arity !== undefined && arity !== expression.args.length) {
    reportApplyArity(expression, operator, arity, scope, unit);
  }
  if (arity !== expression.args.length) {
    emptyExpressions.add(expression);
    return;
  }
  const params =
    callee &&
    (callee.kind === "Definition" || callee.kind === "Theorem"
      ? callee.params
      : expression.args.map(() => 0));
  if (params === undefined) {
    for (const argument of expression.args) resolveArgument(argument, scope, unit);
    return;
  }
  const matches =
    operator === SELECTION_NAME
      ? expression.args.slice(0, params.length).map((argument, index) => {
          const source = selectionArguments.get(argument);
          return matchArgument(
            argument,
            params[index],
            source?.index ?? index,
            source?.operator ?? operator,
            source?.range ??
              expression.selectorRanges?.at(-1) ??
              getSpelledNameRange(expression, operator),
            scope,
            { ...unit, isGenerated: false },
          );
        })
      : matchOperatorArguments(expression, operator, params, scope, unit);
  if (isAssumeProveTheorem(operator, scope, unit) && expression.location.range) {
    unit.errors.push({
      location: formatRange(expression.location.range),
      message: "ASSUME/PROVE used where an expression is required.",
    });
    return;
  }
  if (isArgumentCountReported(callee, expression, operator, unit)) return;
  if (callee?.kind === "Theorem") return;
  for (let index = 0; index < matches.length; index++) {
    const isMatched = matches[index];

    if (!isMatched && expression.location.range) {
      unit.errors.push({
        location: formatRange(expression.location.range),
        message: `Argument number ${index + 1} to operator '${operator}' \nshould be a ${params[index]}-parameter operator.`,
      });
    }
  }
};

const resolveArgument = (argument: Expression, scope: LocalName | undefined, unit: Unit) => {
  if (argument.kind === "Identifier") getSymbolArity(argument, argument.name, scope, unit);
  else resolveExpression(argument, scope, unit);
};

const matchApplications = (
  applications: SelectionArguments[],
  scope: LocalName | undefined,
  unit: Unit,
) => {
  for (const application of applications) {
    for (const [index, argument] of application.args
      .slice(0, application.params.length)
      .entries()) {
      const source = selectionArguments.get(argument);
      matchArgument(
        argument,
        application.params[index],
        source?.index ?? index,
        source?.operator ?? application.operator,
        source?.range ?? application.range,
        scope,
        unit,
      );
    }
  }
};

const isSelectionReported = (expression: Expression, scope: LocalName | undefined, unit: Unit) => {
  const failed = selectionErrors.get(expression);
  if (!failed) return false;
  matchApplications(failed.applications, scope, unit);
  unit.errors.push(findNullError(failed.nulls) ?? failed.error);
  return true;
};

const resolveLambda = (
  expression: Expression & { kind: "Lambda" },
  scope: LocalName | undefined,
  unit: Unit,
) =>
  resolveExpression(
    expression.body,
    bindNames(scope, expression.params, expression.paramRanges, unit),
    {
      ...unit,
      labelParams: [...unit.labelParams, ...expression.params],
    },
  );

const resolveExpression = (
  expression: Expression,
  scope: LocalName | undefined,
  unit: Unit,
): void => {
  if (selections.has(expression) && !unit.isGenerated) {
    const reference = selections.get(expression);
    if (reference && isReference(reference) && isHeadReported(reference, false, scope, unit)) {
      emptyExpressions.add(expression);
      return;
    }
    const failed = findNullSelection(nullSelections.get(expression));
    if (failed) {
      emptyExpressions.add(expression);
      matchApplications(failed.applications, scope, unit);
      unit.errors.push(failed.error);
      return;
    }
    resolveExpression(expression, scope, { ...unit, isGenerated: true });
    return;
  }
  switch (expression.kind) {
    case "Number":
    case "Decimal":
    case "String":
      return;
    case "ExceptAt":
      if (!unit.isInExcept && expression !== unit.stepAt && expression.location.range) {
        emptyExpressions.add(expression);
        unit.errors.push({
          location: formatRange(expression.location.range),
          message: "@ used where its meaning is not defined.",
        });
      }
      return;
    case "Identifier": {
      const name = expression.name;
      const arity = isInstanceArityReported(expression, scope, unit)
        ? undefined
        : getSymbolArity(expression, name, scope, unit);
      if (arity === 0) {
        const binding = findBinding(name, scope, unit);
        const kind = binding?.kind;
        // SANY's selector chooses no operand of a variable, theorem, step or NEW symbol, unlike of a constant or definition.
        if (
          kind === "Variable" ||
          kind === "Theorem" ||
          kind?.startsWith("New") ||
          isFact(name, unit)
        ) {
          emptyExpressions.add(expression);
        }
        if (isAssumeProveTheorem(name, scope, unit)) {
          unit.errors.push({
            location: formatRange(getSpelledNameRange(expression, name)),
            message: "ASSUME/PROVE used where an expression is required.",
          });
          return;
        }
        isArgumentCountReported(binding, expression, name, unit);
        return;
      }
      if (arity !== undefined) {
        unit.errors.push({
          location: formatRange(getSpelledNameRange(expression, name)),
          message: `The operator ${resolveSynonym(name)} requires ${arity} arguments.`,
        });
      }
      emptyExpressions.add(expression);
      return;
    }
    case "OperatorReference": {
      const name = expression.operator;
      const range = expression.location.range;
      if (range === undefined) return;
      // SANY reads an operator fact with Generator#selectorToNode, so it names an unknown one instead of a missing declaration.
      if (findBinding(name, scope, unit) === undefined) {
        unit.errors.push({
          location: formatRange(range),
          message: `Unknown operator: \`${resolveSynonym(name)}'.`,
        });
        return;
      }
      const arity = getSymbolArity(expression, name, scope, unit);
      if (arity !== undefined) {
        unit.errors.push({
          location: formatRange(range),
          message: `The operator ${resolveSynonym(name)} requires ${arity} arguments.`,
        });
      }
      return;
    }
    case "Apply":
      resolveApply(expression, scope, unit);
      return;
    case "Lambda":
      if (selections.has(expression)) resolveLambda(expression, scope, unit);
      else if (expression.location.range) {
        unresolvedExpressions.add(expression);
        unit.errors.push({
          location: formatRange(expression.location.range),
          message: "LAMBDA expression used where an expression is required.",
        });
      }
      return;
    case "And":
    case "Or":
      resolveExpressions(expression.operands, scope, unit);
      return;
    case "Prime":
    case "Unchanged":
    case "Enabled":
    case "Always":
    case "Eventually":
      resolveExpression(expression.expression, scope, unit);
      return;
    case "If":
      resolveExpression(expression.condition, scope, unit);
      resolveExpression(expression.consequent, scope, unit);
      resolveExpression(expression.alternative, scope, unit);
      return;
    case "Case":
      for (let index = 0; index < expression.arms.length; index++) {
        resolveExpression(expression.arms[index].condition, scope, unit);
        resolveExpression(expression.arms[index].body, scope, unit);
      }
      if (expression.other) resolveExpression(expression.other, scope, unit);
      return;
    case "Let":
      resolveExpression(
        expression.body,
        resolveDefinitions(
          expression.definitions,
          scope,
          unit,
          expression.instances,
          expression.recursive,
        ),
        unit,
      );
      return;
    case "Forall":
    case "Exists":
    case "FunctionConstruction":
      resolveExpression(
        expression.body,
        resolveBounds(expression.bounds, scope, unit),
        bindLabelParams(unit, getBoundNames(expression.bounds)),
      );
      return;
    case "UnboundedQuantifier":
      resolveExpression(
        expression.body,
        bindNames(scope, expression.names, expression.nameRanges, unit),
        bindLabelParams(unit, expression.names),
      );
      return;
    case "Choose": {
      if (expression.set) resolveExpression(expression.set, scope, unit);
      const range = expression.location.range;
      // SANY locates the identifier of an unbounded CHOOSE x at the CHOOSE.
      const ranges =
        !expression.set && expression.pattern.kind === "Name" && range
          ? [withRangeEnd(range, { ...range.start, column: range.start.column + 5 })]
          : expression.pattern.ranges;
      resolveExpression(
        expression.body,
        bindNames(scope, getPatternNames(expression.pattern), ranges, unit),
        bindLabelParams(unit, getPatternNames(expression.pattern)),
      );
      return;
    }
    case "SetEnumeration":
    case "Tuple":
      resolveExpressions(expression.elements, scope, unit);
      return;
    case "SetFilter":
      resolveExpression(
        expression.predicate,
        resolveBounds([expression.bound], scope, unit),
        bindLabelParams(unit, getPatternNames(expression.bound.pattern)),
      );
      return;
    case "SetMap":
      resolveExpression(
        expression.expression,
        resolveBounds(expression.bounds, scope, unit),
        bindLabelParams(unit, getBoundNames(expression.bounds)),
      );
      return;
    case "FunctionSet":
      resolveExpression(expression.domain, scope, unit);
      resolveExpression(expression.range, scope, unit);
      return;
    case "Record":
    case "RecordSet":
      for (let index = 0; index < expression.fields.length; index++) {
        const field = expression.fields[index];
        if (expression.fields.findIndex((earlier) => earlier.name === field.name) < index) {
          unit.errors.push({
            location: formatRange(field.location.range ?? getNameRange(field.location, field.name)),
            message: "Non-unique fields in constructor.",
          });
        }
        resolveExpression(field.value, scope, unit);
      }
      return;
    case "Except":
      resolveExpression(expression.function, scope, unit);
      for (let index = 0; index < expression.updates.length; index++) {
        const update = expression.updates[index];
        for (let position = 0; position < update.path.length; position++) {
          const step = update.path[position];
          if (step.kind === "Index") resolveExpressions(step.args, scope, unit);
        }
        resolveExpression(update.value, scope, { ...unit, isInExcept: true });
      }
      return;
    case "FunctionApplication": {
      const applied = expression.function;
      const name =
        applied.kind === "Identifier"
          ? applied.name
          : applied.kind === "Apply"
            ? applied.operator
            : undefined;
      const arity = name === undefined ? undefined : findBinding(name, scope, unit)?.functionArity;
      resolveExpression(applied, scope, unit);
      // SANY generates neither the arguments nor the application of a function it failed to generate.
      if (unresolvedExpressions.has(applied)) {
        unresolvedExpressions.add(expression);
        return;
      }
      const count = expression.args.length;
      if (arity === undefined || count < 2 || arity === count || isEmptyExpression(applied)) {
        resolveExpressions(expression.args, scope, unit);
        return;
      }
      emptyExpressions.add(expression);
      if (expression.location.range) {
        unit.errors.push({
          location: formatRange(expression.location.range),
          message: `Function '${name}' is defined with ${arity} parameters, but is applied to ${count} arguments.`,
        });
      }
      return;
    }
    case "FieldAccess":
      resolveExpression(expression.record, scope, unit);
      return;
    case "Product":
      resolveExpressions(expression.factors, scope, unit);
      return;
    case "BoxAction":
    case "AngleAction":
      resolveExpression(expression.action, scope, unit);
      resolveExpression(expression.subscript, scope, unit);
      return;
    case "WeakFairness":
    case "StrongFairness":
      resolveExpression(expression.subscript, scope, unit);
      resolveExpression(expression.action, scope, unit);
      return;
    case "Label":
      if (isLabelReported(expression.location, unit)) return;
      resolveExpression(expression.body, scope, { ...unit, labelParams: [], labels: new Set() });
      checkLabel(expression, scope, unit);
      return;
    case "Subexpression":
      if (isSubexpressionReported(expression, scope, unit)) emptyExpressions.add(expression);
      return;
    case "Bracket": {
      unresolvedExpressions.add(expression);
      const range = expression.location.range;
      if (range) {
        unit.errors.push({
          location: formatRange(withRangeEnd(range, range.start)),
          message: "Unsupported expression type `['.",
        });
      }
      return;
    }
    case "Selection":
      return;
  }
};

const resolveExpressions = (
  expressions: Expression[],
  scope: LocalName | undefined,
  unit: Unit,
) => {
  for (let index = 0; index < expressions.length; index++) {
    resolveExpression(expressions[index], scope, unit);
  }
};

const bindLabelParams = (unit: Unit, names: string[]) => ({
  ...unit,
  labelParams: [...unit.labelParams, ...names],
});

const isPendingSelectionReported = (
  name: string,
  args: Expression[] | undefined,
  selectorRange: SourceRange | undefined,
  argumentsRange: SourceRange | undefined,
  scope: LocalName | undefined,
  unit: Unit,
) => {
  const pending = lookupLocal(scope, name) ?? getModuleBinding(name, unit, undefined);
  if (!pending?.isPending || !selectorRange || !argumentsRange) return false;
  if (args && args.length !== pending.arity) {
    unit.errors.push({
      location: formatRange(argumentsRange),
      message: `The operator ${name} requires ${pending.arity} arguments.`,
    });
    return true;
  }
  for (const argument of args ?? []) resolveExpression(argument, scope, unit);
  unit.errors.push({
    location: formatRange(selectorRange),
    message: `Subexpression of  \`${name}' used inside the operator's definition.`,
  });
  return true;
};

const isUnselectableReported = (reference: Reference, scope: LocalName | undefined, unit: Unit) => {
  const head = getSelectors(reference)[0];
  const range = reference.selectorRanges?.[0];
  if (head.kind !== "Name" || !range) return false;
  const local = lookupLocal(scope, head.name);
  const binding = local ?? findSymbol(head.name, unit);
  if (!binding || (SELECTABLE_KINDS.has(binding.kind) && !local?.nonFactStep)) return false;
  reportUnselectable(head.name, range, unit);
  return true;
};

// SANY's Generator#selectorToNode stops at a selection's first name when it names a symbol other than an instance.
const isStoppedAtHead = (reference: Reference, scope: LocalName | undefined, unit: Unit) => {
  const head = getSelectors(reference)[0];
  const range = reference.selectorRanges?.[0];
  if (head.kind !== "Name" || !range) return false;
  const binding =
    lookupLocal(scope, head.name) ??
    findSymbol(head.name, unit) ??
    getModuleBinding(head.name, unit, range);
  return binding !== undefined && binding.kind !== "Instance";
};

const isHeadReported = (
  reference: Reference,
  isDefEntry: boolean,
  scope: LocalName | undefined,
  unit: Unit,
) => {
  if (isUnselectableReported(reference, scope, unit)) return true;
  const head = getSelectors(reference)[0];
  return (
    head.kind === "Name" &&
    isPendingSelectionReported(
      head.name,
      isDefEntry ? undefined : head.args,
      reference.selectorRanges?.[0],
      (reference.kind === "Identifier" ? undefined : reference.argumentRanges?.[0]) ??
        reference.location.range,
      scope,
      unit,
    )
  );
};

const isSubexpressionReported = (
  expression: Expression & { kind: "Subexpression" },
  scope: LocalName | undefined,
  unit: Unit,
) => {
  if (
    isHeadReported(expression, false, scope, unit) ||
    isInstanceArityReported(expression, scope, unit) ||
    isSelectionReported(expression, scope, unit)
  ) {
    return true;
  }
  const head = expression.selectors[0];
  const range = expression.selectorRanges?.[0];
  const nameCount = expression.selectors.findIndex((selector) => selector.kind !== "Name");
  const names = expression.selectors
    .slice(0, nameCount)
    .flatMap((selector) => (selector.kind === "Name" ? [selector.name] : []));
  const symbolIndex = isStoppedAtHead(expression, scope, unit)
    ? -1
    : names.findIndex(
        (_name, index) =>
          index > 0 &&
          (findBinding(names.slice(0, index + 1).join("!"), scope, unit)?.kind ?? "Instance") !==
            "Instance",
      );
  const isInstance =
    names.length > 1 &&
    (lookupLocal(scope, names[0]) ?? getModuleBinding(names[0], unit, undefined))?.kind ===
      "Instance";
  const lastRange = expression.selectorRanges?.[nameCount - 1];
  if (isInstance && symbolIndex === -1 && range && lastRange) {
    matchInstanceArguments(
      expression.selectors,
      expression.selectorRanges,
      getInstances(names, scope, unit, names.length),
      scope,
      unit,
    );
    unit.errors.push({
      location: formatRange({ module: range.module, start: range.start, end: lastRange.end }),
      message: `Unknown operator: \`${resolveSynonym(names.join("!"))}'.`,
    });
    return true;
  }
  const name = names.slice(0, symbolIndex + 1).join("!");
  const symbol = symbolIndex > 0 ? findBinding(name, scope, unit) : undefined;
  const getArgumentCount = (end: number) =>
    expression.selectors
      .slice(0, end)
      .flatMap((selector) => ("args" in selector ? selector.args : [])).length;
  const argumentCount = getArgumentCount(symbolIndex + 1);
  const argumentRange = expression.argumentRanges?.[symbolIndex] ?? expression.location.range;
  if (symbol && symbol.arity !== argumentCount && argumentRange) {
    unit.errors.push({
      location: formatRange(argumentRange),
      message: `The operator ${resolveSynonym(name)} requires ${symbol.arity - getArgumentCount(symbolIndex)} arguments.`,
    });
    return true;
  }
  if (head.kind === "Name" && range && lastRange) {
    const binding = lookupLocal(scope, head.name) ?? findSymbol(head.name, unit);
    const isUnknown = binding === undefined && !isFact(head.name, unit);
    if (expression.selectors[1].kind !== "Name" && (isUnknown || binding?.kind === "Instance")) {
      matchInstanceArguments(
        expression.selectors,
        expression.selectorRanges,
        getInstances([head.name], scope, unit, 1),
        scope,
        unit,
      );
      unit.errors.push({
        location: formatRange(range),
        message: `Unknown operator: \`${resolveSynonym(head.name)}'.`,
      });
      return true;
    }
    if (isUnknown && !isInstance && symbolIndex === -1) {
      unit.errors.push({
        location: formatRange({ module: range.module, start: range.start, end: lastRange.end }),
        message: `Unknown operator: \`${resolveSynonym(names.join("!"))}'.`,
      });
      return true;
    }
  }
  for (const argument of expression.selectors.flatMap((selector) =>
    "args" in selector ? selector.args : [],
  ))
    resolveArgument(argument, scope, unit);
  const selected = checkReference(expression, scope, unit, "Expression");
  return selected ? selected.node === undefined : false;
};

const reportUnknownModule = (fact: Fact & { kind: "ModuleFact" }, unit: Unit) => {
  const range = fact.location.range;
  if (unit.isModuleKnown(fact.name, fact.location) || !range) return;
  unit.errors.push({
    location: formatRange(
      withRangeStart(range, {
        line: range.end.line,
        column: range.end.column - fact.name.length + 1,
      }),
    ),
    message: `Module \`${fact.name}' used without being extended or instantiated.`,
  });
};

const checkFact = (fact: Fact, reference: Fact, scope: LocalName | undefined, unit: Unit) => {
  if (fact.kind === "ModuleFact") {
    reportUnknownModule(fact, unit);
    return undefined;
  }
  if (fact.kind === "ExceptAt" && fact.location.range) {
    unit.errors.push({
      location: formatRange(fact.location.range),
      message: "Unknown operator: `@'.",
    });
    return BUILTIN_LOCATION;
  }
  if (
    reference.kind !== "ModuleFact" &&
    isReference(reference) &&
    (isHeadReported(reference, false, scope, unit) ||
      (isStoppedAtHead(reference, scope, unit) && isSelectionReported(fact, scope, unit)))
  ) {
    return BUILTIN_LOCATION;
  }
  const hidden = getHiddenExpressionLocation(fact, reference, scope, unit);
  if (selections.has(fact)) {
    resolveExpression(fact, scope, unit);
    return hidden;
  }
  if (isInstanceArityReported(fact, scope, unit)) return BUILTIN_LOCATION;
  const selected = checkReference(fact, scope, unit, "Fact");
  if (selected) {
    const node = selected.node;
    if (node === undefined) return BUILTIN_LOCATION;
    return (node.kind === "AssumeProve" && node.label === undefined) || node.kind === "NewSymbol"
      ? undefined
      : fact.location.range && formatRange(fact.location.range);
  }
  if (fact.kind === "Subexpression") {
    return isSubexpressionReported(fact, scope, unit) ? BUILTIN_LOCATION : hidden;
  }
  const name = fact.kind === "Identifier" ? fact.name : fact.kind === "Apply" ? fact.operator : "";
  if (fact.kind === "Identifier" && lookupLocal(scope, name)?.nonFactStep) {
    unit.errors.push({
      location: formatRange(getSpelledNameRange(fact, name)),
      message: "Step number of non-fact used as a fact",
    });
    return BUILTIN_LOCATION;
  }
  const theorem = unit.bindings.get(name);
  if (fact.kind === "Apply" && theorem?.kind === "Theorem" && theorem.arity !== fact.args.length) {
    reportApplyArity(fact, name, theorem.arity, scope, unit);
    return BUILTIN_LOCATION;
  }
  if (fact.kind === "Apply" && theorem?.kind === "Theorem" && theorem.params) {
    matchOperatorArguments(fact, name, theorem.params, scope, unit);
  }
  const instance = lookupLocal(scope, name) ?? getModuleBinding(name, unit, undefined);
  if (fact.kind === "Identifier" && instance?.kind === "Instance" && instance.arity !== 0) {
    unit.errors.push({
      location: formatRange(getSpelledNameRange(fact, name)),
      message: `The operator ${name} requires ${instance.arity} arguments.`,
    });
    return BUILTIN_LOCATION;
  }
  if (
    !isFact(name, unit) &&
    !lookupLocal(scope, name)?.goal &&
    !(fact.kind === "Identifier" && isInstanceName(name, scope, unit))
  ) {
    resolveExpression(fact, scope, unit);
  }
  return hidden;
};

const isDefinitionEntry = (
  def: Fact,
  entryErrors: DefEntryError[],
  scope: LocalName | undefined,
  unit: Unit,
) => {
  if (def.kind === "ModuleFact") {
    reportUnknownModule(def, unit);
    return unit.isModuleKnown(def.name, def.location);
  }
  unit.errors.push(
    ...entryErrors.map((error) => ({
      location: formatSanyLocation(error.location),
      message: error.message,
    })),
  );
  if (entryErrors.length > 0) return false;
  const binder = getDefEntryBinder(def);
  const reference = binder ?? selections.get(def) ?? def;
  const range = reference.location.range;
  if (!range) return true;
  const name =
    reference.kind === "Identifier"
      ? reference.name
      : reference.kind === "Apply" || reference.kind === "OperatorReference"
        ? reference.operator
        : "";
  const local = lookupLocal(scope, name);
  const binding = local ?? findSymbol(name, unit) ?? getModuleBinding(name, unit, range);
  if (binding === undefined && isFact(name, unit)) return true;
  // Deviation from SANY: Generator#genIdToSelector throws an internal error on the arguments of a name after a prefix, as in DEF A!B(1); tla-ts rejects them as Generator#selectorToNode rejects a selector's arguments in a DEF clause.
  const isDefined =
    isReference(reference) &&
    getSelectors(reference).length > 1 &&
    (binding === undefined ||
      getSelectorArgumentError(reference, true) ||
      isStoppedAtHead(reference, scope, unit))
      ? isDefinitionSelected(def, reference, scope, unit)
      : name === "" || isDefinitionName(name, local, binding, range, unit);
  if (isDefined) return true;
  unit.errors.push({
    location: formatRange((binder ? def : reference).location.range ?? range),
    message: "DEF clause entry should describe a defined operator.",
  });
  return false;
};

const isDefinitionName = (
  name: string,
  local: LocalName | undefined,
  binding: Binding | undefined,
  range: SourceRange,
  unit: Unit,
) => {
  if (binding === undefined) {
    unit.errors.push({
      location: formatRange(range),
      message: `Unknown operator: \`${resolveSynonym(name)}'.`,
    });
  }
  if (local?.nonFactStep === "Define") return true;
  if (local?.nonFactStep) {
    unit.errors.push({
      location: formatRange(range),
      message: "DEF clause entry refers to a non-definition step.",
    });
  }
  return binding !== undefined && SELECTABLE_KINDS.has(binding.kind) && !isStepName(name);
};

const isDefinitionSelected = (
  def: Expression,
  reference: Reference,
  scope: LocalName | undefined,
  unit: Unit,
) => {
  const report = (range: SourceRange | undefined, message: string) => {
    if (range) unit.errors.push({ location: formatRange(range), message });
    return false;
  };
  const argumentError = getSelectorArgumentError(reference, true);
  if (argumentError?.index === 0) return report(argumentError.range, argumentError.message);
  if (isHeadReported(reference, true, scope, unit)) return false;
  const selectors = getSelectors(reference);
  const ranges = reference.selectorRanges;
  const failed = selectionErrors.get(def);
  if (!failed && !selections.has(def)) {
    if (argumentError) return report(argumentError.range, argumentError.message);
    if (checkReference(reference, scope, unit, "Definition")) return false;
    const first = ranges?.[0];
    const last = ranges?.[selectors.findLastIndex((selector) => selector.kind === "Name")];
    const names = selectors.flatMap((selector) =>
      selector.kind === "Name" ? [selector.name] : [],
    );
    return report(
      first && last && withRangeEnd(first, last.end),
      `Unknown operator: \`${resolveSynonym(names.join("!"))}'.`,
    );
  }
  if (argumentError) return report(argumentError.range, argumentError.message);
  const error = failed
    ? (findNullError(failed.nulls) ?? failed.error)
    : findNullError(nullSelections.get(def));
  if (error) {
    unit.errors.push(error);
    return false;
  }
  return selectors.at(-1)?.kind === "Name" && selectors.at(-2)?.kind !== "Name";
};

const getHiddenExpressionLocation = (
  fact: Expression,
  reference: Fact,
  scope: LocalName | undefined,
  unit: Unit,
) => {
  const range = fact.location.range && formatRange(fact.location.range);
  if (selections.has(fact)) {
    return findNullError(nullSelections.get(fact))
      ? BUILTIN_LOCATION
      : reference.location.range && formatRange(reference.location.range);
  }
  if (selectionErrors.has(fact) || fact.kind === "ExceptAt") return BUILTIN_LOCATION;
  switch (fact.kind) {
    case "Number":
    case "String":
    case "Decimal":
    case "Let":
    case "Label":
      return undefined;
    case "Identifier":
    case "Apply":
    case "Subexpression": {
      const first = getSelectors(fact)[0];
      if (fact.kind === "Subexpression" || first.kind !== "Name") return undefined;
      const name = fact.kind === "Identifier" ? fact.name : fact.operator;
      const goal = lookupLocal(scope, first.name)?.goal ?? getGoal(first.name, unit);
      if (
        isFact(name, unit) ||
        goal ||
        (isStepName(name) && lookupLocal(scope, name)) ||
        (fact.kind === "Identifier" && isInstanceName(name, scope, unit))
      ) {
        return undefined;
      }
      const binding = findBinding(name, scope, unit);
      const count = fact.kind === "Apply" ? fact.args.length : 0;
      // Deviation from SANY: UseOrHideNode#factCheck crashes on a fact whose operator Generator#generateExpression could not resolve, where tla-ts reports it like a null node.
      return binding?.arity === count ? range : BUILTIN_LOCATION;
    }
    default:
      return range;
  }
};

const checkUseOrHide = (
  statement: UseOrHide | Extract<Proof, { kind: "By" }>,
  scope: LocalName | undefined,
  unit: Unit,
) => {
  const references = factReferences.get(statement.facts) ?? statement.facts;
  const hidden = statement.facts.map((fact, index) =>
    checkFact(fact, references[index], scope, unit),
  );
  const factCount = statement.facts.filter(
    (fact) => fact.kind !== "ModuleFact" || unit.isModuleKnown(fact.name, fact.location),
  ).length;
  const defCount = statement.defs.filter((def, index) =>
    isDefinitionEntry(def, statement.defErrors?.get(index) ?? [], scope, unit),
  ).length;
  for (const location of hidden) {
    if (location && statement.kind === "Hide") {
      unit.errors.push({
        location,
        message:
          "The only expression allowed as a fact in a HIDE is \nthe name of a theorem, assumption, or step.",
      });
    }
  }
  const range = statement.location.range;
  if (factCount + defCount === 0 && range) {
    const location = formatRange(range);
    if (!statement.isOnly && statement.facts.length + statement.defs.length === 0) {
      unit.errors.push({ location, message: "Empty BY, USE, or HIDE" });
    }
    unit.errors.push({
      location,
      message: statement.kind === "By" ? "Empty BY" : "Empty USE or HIDE statement.",
    });
  }
};

const resolveNewSymbol = (symbol: NewSymbol, scope: LocalName | undefined, unit: Unit) => {
  if (symbol.set) resolveExpression(symbol.set, scope, unit);
  return bindName(
    scope,
    symbol.name,
    { kind: `New${symbol.level}`, arity: symbol.arity, range: symbol.nameRange },
    unit,
  );
};

const IN_ASSUME = "$$InAssume";

const resolveAssumeProve = (
  assumeProve: AssumeProve,
  scope: LocalName | undefined,
  unit: Unit,
  isNested = false,
): LocalName | undefined => {
  const isBoxed = assumeProve.isBoxed === true;
  const range = assumeProve.location.range;
  const report = (message: string) => {
    if (!range) return;
    const end = { ...range.start, column: range.start.column + (isBoxed ? 7 : 5) };
    unit.errors.push({ location: formatRange(withRangeEnd(range, end)), message });
  };
  if (isBoxed !== (assumeProve.isProveBoxed === true)) {
    report(
      isBoxed
        ? "[]ASSUME matched by PROVE instead of []PROVE"
        : "ASSUME matched by []PROVE instead of PROVE",
    );
  }
  if (isBoxed && lookupLocal(scope, IN_ASSUME)) {
    report("[]ASSUME used within the scope of an ordinary ASSUME's assumptions");
  }
  const assumeScope: LocalName | undefined = isBoxed
    ? scope
    : { name: IN_ASSUME, kind: "Constant", arity: 0, parent: scope };
  const assumed = assumeProve.assumptions.reduce(
    (current, assumption) => {
      if (assumption.kind === "NewSymbol") {
        return {
          scope: resolveNewSymbol(assumption, current.scope, current.unit),
          unit: isNested ? { ...current.unit, isLabelForbidden: true } : current.unit,
        };
      }
      if (assumption.kind !== "AssumeProve") {
        resolveExpression(assumption, current.scope, current.unit);
      } else if (assumption.label === undefined) {
        resolveAssumeProve(assumption, current.scope, current.unit, true);
      } else if (!isLabelReported(assumption.label.location, current.unit)) {
        resolveAssumeProve(
          assumption,
          current.scope,
          { ...current.unit, labelParams: [], labels: new Set() },
          true,
        );
        checkLabel({ ...assumption.label, params: [] }, current.scope, current.unit);
      }
      return current;
    },
    { scope: assumeScope, unit },
  );
  resolveExpression(assumeProve.conclusion, assumed.scope, assumed.unit);
  return assumed.scope;
};

const resolveStatement = (
  statement: Expression | AssumeProve,
  scope: LocalName | undefined,
  unit: Unit,
) => {
  if (statement.kind === "AssumeProve") return resolveAssumeProve(statement, scope, unit);
  resolveExpression(statement, scope, unit);
  return scope;
};

const resolveProof = (proof: Proof | undefined, scope: LocalName | undefined, outer: Unit) => {
  const unit = outer.hasLabelScope ? { ...outer, hasLabelScope: false } : outer;
  if (proof?.kind === "By") checkUseOrHide(proof, scope, unit);
  if (proof?.kind !== "Steps") return;
  const atSteps = getAtSteps(proof.steps);
  proof.steps.reduce(
    (current, step) => resolveStep(step, current, unit, atSteps.get(step)?.at),
    scope,
  );
};

export const getInstanceBinding = (instance: Instance): Binding => ({
  kind: "Instance",
  arity: instance.params.length,
  params: instance.params.map((param) => param.arity),
  range: instance.location.range,
});

const resolveLocalInstance = (instance: Instance, scope: LocalName | undefined, unit: Unit) => {
  const instanced = resolveInstance(instance, scope, unit);
  return instance.name === undefined
    ? instanced
    : bindName(instanced, instance.name, getInstanceBinding(instance), unit);
};

const getStepGoal = (body: StepBody, location: SourceLocation): Goal | undefined => {
  const createGoal = (keyword: string, statement: Expression) => ({
    statement,
    isSuffices: false,
    isInProof: false,
    keyword,
  });
  switch (body.kind) {
    case "Have":
      return createGoal("HAVE", { kind: "Tuple", elements: [body.expression], location });
    case "Case":
      return createGoal("CASE", { kind: "Tuple", elements: [body.expression], location });
    case "Witness":
      return createGoal("WITNESS", { kind: "Tuple", elements: body.expressions, location });
    case "Take":
      return createGoal("TAKE", { kind: "Tuple", elements: getBoundSets(body.bounds), location });
    case "Pick":
      return createGoal(
        "PICK",
        body.bounds.length > 0
          ? { kind: "Exists", bounds: body.bounds, body: body.body, location }
          : {
              kind: "UnboundedQuantifier",
              quantifier: "Exists",
              names: body.names,
              body: body.body,
              location,
            },
      );
    case "Qed":
      return createGoal("QED step", { kind: "Tuple", elements: [], location });
    default:
      return undefined;
  }
};

const moveStep = (
  named: LocalName | undefined,
  from: LocalName | undefined,
  parent: LocalName | undefined,
) => (parent === from ? named : named && named !== from ? { ...named, parent } : parent);

const resolveStep = (
  step: ProofStep,
  scope: LocalName | undefined,
  unit: Unit,
  stepAt: Expression | undefined,
): LocalName | undefined => {
  const body = step.body;
  const stepUnit =
    step.name === undefined
      ? unit
      : { ...unit, hasLabelScope: true, labelParams: [], labels: new Set<string>() };
  const goal = getStepGoal(body, step.location);
  const start = step.head.start;
  const numberRange =
    step.name === undefined
      ? undefined
      : withRangeEnd(step.head, { ...start, column: start.column + step.token.length - 1 });
  if (numberRange && (step.token[1] === "*" || step.token[1] === "+")) {
    unit.errors.push({
      location: formatRange(numberRange),
      message: "<*> and <+> cannot be used for a named step.",
    });
  }
  const bindStep = (parent: LocalName | undefined, stepGoal = goal) =>
    step.name === undefined
      ? parent
      : bindName(
          parent,
          step.name,
          { kind: "Theorem", arity: 0, range: numberRange, goal: stepGoal },
          unit,
        );
  const bindNonFactStep = (parent: LocalName | undefined, nonFactStep: Binding["nonFactStep"]) =>
    step.name === undefined
      ? parent
      : bindName(
          parent,
          step.name,
          { kind: "Theorem", arity: 0, range: step.head, nonFactStep },
          unit,
        );
  switch (body.kind) {
    case "Assert": {
      const assumed = resolveStatement(body.statement, scope, { ...stepUnit, stepAt });
      const assertion = {
        statement: body.statement,
        isSuffices: body.isSuffices,
        isInProof: true,
        keyword: body.isSuffices && body.statement.kind !== "AssumeProve" ? "SUFFICES" : undefined,
      };
      const named = bindStep(scope, assertion);
      resolveProof(step.proof, moveStep(named, scope, body.isSuffices ? scope : assumed), unit);
      assertion.isInProof = false;
      return moveStep(named, scope, body.isSuffices ? assumed : scope);
    }
    case "Use":
    case "Hide":
      checkUseOrHide(body, scope, unit);
      return bindNonFactStep(scope, body.kind);
    case "Instance":
      return bindNonFactStep(resolveLocalInstance(body, scope, stepUnit), body.kind);
    case "Define":
      return bindNonFactStep(
        body.definitions.reduce(
          (current, definition) =>
            definition.kind === "Instance"
              ? resolveLocalInstance(definition, current, stepUnit)
              : resolveDefinitions([definition], current, unit, [], [], unit.recursive),
          scope,
        ),
        body.kind,
      );
    case "Have":
    case "Case": {
      resolveExpression(body.expression, scope, stepUnit);
      const named = bindStep(scope);
      resolveProof(step.proof, named, unit);
      return named;
    }
    case "Witness":
      for (const expression of body.expressions) resolveExpression(expression, scope, stepUnit);
      return bindStep(scope);
    case "Take":
      return bindStep(
        bindNames(
          resolveBounds(body.bounds, scope, stepUnit),
          body.names,
          body.nameRanges,
          stepUnit,
        ),
      );
    case "Pick": {
      const picked = bindNames(
        resolveBounds(body.bounds, scope, stepUnit),
        body.names,
        body.nameRanges,
        stepUnit,
      );
      resolveExpression(body.body, picked, {
        ...stepUnit,
        labelParams: [...stepUnit.labelParams, ...getBoundNames(body.bounds), ...body.names],
      });
      const named = bindStep(scope);
      resolveProof(step.proof, named, unit);
      return moveStep(named, scope, picked);
    }
    default: {
      const named = bindStep(scope);
      resolveProof(step.proof, named, unit);
      return named;
    }
  }
};

export const getTheoremGoal = (theorem: Theorem): Goal | undefined =>
  theorem.name !== undefined && theorem.statement.kind === "AssumeProve"
    ? { statement: theorem.statement, isSuffices: false, isInProof: false, keyword: undefined }
    : undefined;

const resolveTheorem = (
  theorem: Theorem,
  unit: Unit,
  bindings: MutableModuleBindings,
  isDefinitionBody: boolean,
) => {
  const scope = isDefinitionBody ? undefined : resolveStatement(theorem.statement, undefined, unit);
  const goal = getTheoremGoal(theorem);
  if (theorem.name !== undefined) {
    bindModuleName(
      bindings,
      theorem.name,
      { kind: "Theorem", arity: 0, range: theorem.location.range, goal },
      unit,
    );
  }
  if (goal) goal.isInProof = true;
  resolveProof(theorem.proof, scope, unit);
  if (goal) goal.isInProof = false;
};

interface InstancedModule {
  declarations: Declaration[];
  symbols: Symbols;
  instancer: string;
  getSubstitutionErrors: (substitutionCount: number) => SanyError[];
  setSubstitutions: (substitutions: Map<string, Expression>) => void;
}

export interface ModuleReport {
  location: SourceLocation;
  errors: SanyError[];
  warnings: SanyError[];
}

export interface ModuleUnit {
  imported: Symbols;
  linkSymbol: (key: string) => void;
  getInstance: (instance: Instance) => InstancedModule;
  bound: Symbols;
  definitions: Map<string, Definition>;
  getKey: (item: { name: string }) => string;
  isModuleKnown: (name: string, location: SourceLocation) => boolean;
  instanced: Map<Instance, Symbols>;
  reports: ModuleReport[];
  warnings: SanyError[];
  goalOperands: WeakMap<Expression, Expression[]>;
  goalSelections: WeakMap<Expression, Expression>;
  recursiveCount: RecursiveCount;
  nestedRecursion: NestedRecursion[];
}

export const MODULE_START: SourceLocation = { line: 0, column: 0 };

export const isTheoremDefinition = (module: Module, definition: Definition) =>
  [...module.theorems, ...module.assumptions].some(
    (item) =>
      item.name === definition.name &&
      item.location.line === definition.location.line &&
      item.location.column === definition.location.column,
  );

interface RecursiveDeclaration {
  declaration: Declaration;
  isTaken: boolean;
}

export interface RecursiveCount {
  declarations: RecursiveDeclaration[];
  closed: number;
}

export interface NestedRecursion {
  location: SourceLocation;
  definitions: Definition[];
  declarations: Declaration[];
  closed: number;
}

const getStepDefinitions = (proof: Proof | undefined): Definition[] =>
  proof?.kind === "Steps"
    ? proof.steps.flatMap((step) => [
        ...(step.body.kind === "Define"
          ? step.body.definitions.flatMap((definition) =>
              definition.kind === "Instance" ? [] : [definition],
            )
          : []),
        ...getStepDefinitions(step.proof),
      ])
    : [];

const getProofDefinitions = (module: Module) =>
  module.theorems.flatMap((theorem) => getStepDefinitions(theorem.proof));

export const getRecursiveDefinitions = (
  module: Module,
  declarations: Declaration[],
  definitions: Definition[],
) => {
  const names = new Set(declarations.map((declaration) => declaration.name));
  if (names.size === 0) return new Map<string, Definition[]>();
  const meta = getLazyDefinitionList(definitions);
  if (meta !== undefined) {
    const matched: Definition[] = [];
    const table = getDefinitionNameTable(definitions);
    if (table.uniqueCount === definitions.length) {
      for (const name of names) {
        const index = table.getIndex(name);
        if (index !== -1) {
          const definition = definitions[index];
          if (!isTheoremDefinition(module, definition)) matched.push(definition);
        }
      }
    } else {
      const getNameAt = meta.getNameAt;
      for (let index = 0; index < definitions.length; index++) {
        if (names.has(getNameAt(index))) {
          const definition = definitions[index];
          if (!isTheoremDefinition(module, definition)) matched.push(definition);
        }
      }
    }
    if (module.theorems.length > 0) {
      for (const definition of getProofDefinitions(module)) {
        if (names.has(definition.name) && !isTheoremDefinition(module, definition)) {
          matched.push(definition);
        }
      }
    }
    return Map.groupBy(matched, (definition) => definition.name);
  }
  return Map.groupBy(
    [...definitions, ...getProofDefinitions(module)].filter(
      (definition) => names.has(definition.name) && !isTheoremDefinition(module, definition),
    ),
    (definition) => definition.name,
  );
};

// SANY counts a RECURSIVE declaration whose name is taken, and nothing defines it.
const getOpenRecursive = (
  declarations: RecursiveDeclaration[],
  definitions: Map<string, Definition[]>,
  location: SourceLocation,
) =>
  declarations.filter(
    (declared) =>
      isBefore(declared.declaration.location, location) &&
      (declared.isTaken ||
        definitions
          .get(declared.declaration.name)
          ?.some(
            (definition) =>
              isBefore(declared.declaration.location, definition.location) &&
              isBefore(definition.location, location) &&
              (definition.kind === "Operator" || declared.declaration.arity === 0),
          ) !== true),
  );

// SANY shares its RECURSIVE counter with inner modules: their undefined declarations stay counted, and each module's end takes the count off the sum that flags a section.
export const getRecursiveCount = (
  start: RecursiveCount,
  declarations: RecursiveDeclaration[],
  nested: NestedRecursion[],
  definitions: Map<string, Definition[]>,
  location: SourceLocation,
): RecursiveCount => ({
  declarations: getOpenRecursive(
    [
      ...start.declarations,
      ...declarations,
      ...nested.flatMap((item) =>
        item.declarations.map((declaration) => ({ declaration, isTaken: true })),
      ),
    ],
    definitions,
    location,
  ),
  closed: nested.findLast((item) => isBefore(item.location, location))?.closed ?? start.closed,
});

const getRecursiveBinding = (declaration: Declaration, key: string): ModuleBinding => ({
  key,
  kind: "Definition",
  arity: declaration.arity,
  params: Array(declaration.arity).fill(0),
  range: declaration.location.range,
  position: declaration.location,
  isPending: true,
});

const getDeclarationSymbol = (
  declaration: Declaration,
  kind: "Constant" | "Variable",
  getKey: (item: { name: string }) => string,
): ModuleSymbol => ({
  key: kind === "Constant" ? getKey(declaration) : declaration.name,
  arity: declaration.arity,
  kind,
  range: declaration.location.range,
});

const createSymbols = (module: Module, unit: ModuleUnit): SymbolLookup => {
  if (module.constants.length === 0 && module.variables.length === 0) {
    return {
      get: (name) => unit.imported.get(name) ?? CORE_SYMBOLS.get(name),
    };
  }
  const own = new Map<string, ModuleSymbol>();
  for (const constant of module.constants) {
    own.set(constant.name, getDeclarationSymbol(constant, "Constant", unit.getKey));
  }
  for (const variable of module.variables) {
    own.set(variable.name, getDeclarationSymbol(variable, "Variable", unit.getKey));
  }
  return {
    get: (name) => own.get(name) ?? unit.imported.get(name) ?? CORE_SYMBOLS.get(name),
  };
};

const checkSubstitutions = (
  instance: Instance,
  declarations: Declaration[],
  instancer: string,
  scope: LocalName | undefined,
  unit: Unit,
) => {
  const reportArity = (declaration: Declaration, location: string) =>
    unit.errors.push({
      location,
      message: `An operator must be substituted for symbol '${resolveSynonym(declaration.name)}', and it must have arity ${declaration.arity}.`,
    });
  // Deviation from SANY: Generator#generateSubst checks only the arity of an operator it substitutes and skips OpDefNode#matchingOpArgOperand's check for an operator parameter, so TLC binds that parameter to a value.
  const hasOperatorParam = (name: string) =>
    (findBinding(name, scope, unit)?.params ?? []).some((param) => param > 0);
  const resolveSubstitute = (declaration: Declaration, expression: Expression) => {
    const range = expression.location.range;
    if (declaration.arity === 0) {
      resolveExpressionArgument(expression, scope, unit);
      return;
    }
    const parenthesized = parenthesizedRanges.get(expression);
    const reference = parenthesized ? undefined : selections.get(expression);
    if (!parenthesized && isSelectorArgumentReported(reference ?? expression, unit)) {
      reportArity(declaration, BUILTIN_LOCATION);
      return;
    }
    if (reference) {
      const arity = expression.kind === "Lambda" ? expression.params.length : 0;
      const failed = findNullError(nullSelections.get(expression));
      if (expression.kind === "Lambda") resolveExpression(expression, scope, unit);
      else if (failed) unit.errors.push(failed);
      if (!failed && arity !== declaration.arity && reference.location.range) {
        unit.errors.push({
          location: formatRange(reference.location.range),
          message: `Expected arity ${declaration.arity} but found operator of arity ${arity}.`,
        });
      }
      if (failed || arity !== declaration.arity) reportArity(declaration, BUILTIN_LOCATION);
      else if (operatorParamSelections.has(expression) && reference.location.range) {
        reportArity(declaration, formatRange(reference.location.range));
      }
      return;
    }
    if (expression.kind === "Subexpression" && !parenthesized) {
      resolveExpression(expression, scope, unit);
      reportArity(declaration, BUILTIN_LOCATION);
      return;
    }
    if (expression.kind === "Lambda" && !parenthesized) {
      resolveLambda(expression, scope, unit);
      if (expression.params.length !== declaration.arity && range) {
        reportArity(declaration, formatRange(range));
      }
      return;
    }
    if (expression.kind === "OperatorReference" && !parenthesized) {
      const arity = getSymbolArity(expression, expression.operator, scope, unit);
      if (arity === undefined) reportArity(declaration, BUILTIN_LOCATION);
      else if (arity !== declaration.arity && range) reportArity(declaration, formatRange(range));
      return;
    }
    if (expression.kind !== "Identifier" || parenthesized) {
      const errorRange = parenthesized ?? range;
      if (errorRange) {
        unit.errors.push({
          location: formatRange(errorRange),
          message: `Arity ${declaration.arity} operator (not an expression) is expected \nto substitute for CONSTANT '${resolveSynonym(declaration.name)}'.`,
        });
      }
      reportArity(declaration, BUILTIN_LOCATION);
      return;
    }
    const name = expression.name;
    const arity = getSymbolArity(expression, name, scope, unit, true);
    if (arity !== undefined && arity !== declaration.arity) {
      unit.errors.push({
        location: formatRange(getSpelledNameRange(expression, name)),
        message: `Expected arity ${declaration.arity} but found operator of arity ${arity}.`,
      });
    }
    if (arity !== declaration.arity) reportArity(declaration, BUILTIN_LOCATION);
    else if (hasOperatorParam(name)) {
      reportArity(declaration, formatRange(getSpelledNameRange(expression, name)));
    }
  };
  const instanceRange = instance.location.range;
  const implicit = declarations.flatMap((declaration) => {
    const name = declaration.name;
    const binding = getModuleBinding(name, unit, undefined);
    const symbol =
      lookupLocal(scope, name) ??
      findSymbol(name, unit) ??
      (binding?.kind === "Instance" ? binding : undefined);
    if (symbol === undefined) return [];
    const expression: Expression & { kind: "Identifier" } = {
      kind: "Identifier",
      name,
      location: instance.location,
    };
    return [{ declaration, symbol, expression }];
  });
  for (const item of implicit.filter((innerItem) => innerItem.declaration.arity === 0)) {
    const symbol = item.symbol;
    const arity =
      symbol.kind === "Instance"
        ? undefined
        : getSymbolArity(item.expression, item.declaration.name, scope, unit);
    const message =
      symbol.kind === "Instance"
        ? "Module instance identifier where operator should be."
        : !arity || symbol.kind === "Parameter" || symbol.kind === "Theorem"
          ? undefined
          : symbol.kind === "Definition"
            ? `Wrong number of arguments (0) given to operator '${resolveSynonym(item.declaration.name)}', \nwhich requires ${arity} arguments.`
            : "Operator used with the wrong number of arguments.";
    if (message && instanceRange) {
      unit.errors.push({ location: formatRange(instanceRange), message });
    }
  }
  const substitutions = new Map<string, Expression>();
  for (const substitution of instance.substitutions) {
    const name = substitution.name;
    const declaration = declarations.find((item) => item.name === name);
    if (!declaration) {
      unit.errors.push({
        location: formatRange(substitution.nameRange),
        message: `Identifier '${name}' is not a legal target of a substitution. \nA legal target must be a declared CONSTANT or VARIABLE in the module being instantiated. \n(Also, check for warnings about multiple declarations of this same identifier.)`,
      });
      continue;
    }
    const expression = substitution.expression;
    resolveSubstitute(declaration, expression);
    const range = expression.location.range;
    if (!substitutions.has(name)) substitutions.set(name, expression);
    else if (range) {
      unit.errors.push({
        location: formatRange(range),
        message: `Multiple substitutions for symbol '${name}' in substitution.`,
      });
    }
  }
  for (const item of implicit.filter(
    (innerItem) => !substitutions.has(innerItem.declaration.name),
  )) {
    const arity =
      item.declaration.arity === 0
        ? 0
        : item.symbol.kind === "Instance"
          ? item.symbol.arity
          : getSymbolArity(item.expression, item.declaration.name, scope, unit);
    if (
      (arity !== item.declaration.arity ||
        (item.declaration.arity > 0 &&
          // Deviation from SANY: Generator#checkSubstitutionForCorrectArity accepts a module instance of the right arity, and level checking the substitute then throws a NullPointerException.
          (hasOperatorParam(item.declaration.name) || item.symbol.kind === "Instance"))) &&
      instanceRange
    ) {
      reportArity(item.declaration, formatRange(instanceRange));
    }
    substitutions.set(item.declaration.name, item.expression);
  }
  for (const declaration of declarations.filter(
    (innerDeclaration) => !substitutions.has(innerDeclaration.name),
  )) {
    const declared = declaration.location.range;
    if (instanceRange && declared) {
      unit.errors.push({
        location: formatRange(instanceRange),
        message: `Substitution missing for symbol ${resolveSynonym(declaration.name)} declared at ${formatRange(declared)} \nand instantiated in module ${instancer}.`,
      });
    }
  }
  const getOrder = (name: string) => {
    const index = implicit.findIndex((item) => item.declaration.name === name);
    return index === -1 ? implicit.length : index;
  };
  return new Map(
    [...substitutions].toSorted((left, right) => getOrder(left[0]) - getOrder(right[0])),
  );
};

const resolveInstance = (instance: Instance, scope: LocalName | undefined, unit: Unit) => {
  const instanced = unit.getInstance(instance);
  const substitutions = checkSubstitutions(
    instance,
    instanced.declarations,
    instanced.instancer,
    bindParams(scope, instance.params, unit),
    unit,
  );
  instanced.setSubstitutions(substitutions);
  unit.errors.push(...instanced.getSubstitutionErrors(substitutions.size));
  return [...instanced.symbols].reduce(
    (parent, entry) => bindName(parent, entry[0], entry[1], unit),
    scope,
  );
};

export const resolveSubstitutions = (
  instance: Instance,
  declarations: Declaration[],
  symbols: Symbols,
  instancer: string,
  unit: ModuleUnit,
) => {
  const imported: SymbolLookup = {
    get: (name) => symbols.get(name) ?? CORE_SYMBOLS.get(name),
  };
  const report: ModuleReport = { location: instance.location, errors: [], warnings: [] };
  unit.reports.push(report);
  return checkSubstitutions(
    instance,
    declarations,
    instancer,
    instance.params.reduce<LocalName | undefined>(
      (parent, param) =>
        symbols.has(param.name) || CORE_SYMBOLS.has(param.name) || lookupLocal(parent, param.name)
          ? parent
          : {
              name: param.name,
              arity: param.arity,
              kind: "Parameter",
              range: param.location?.range,
              parent,
            },
      undefined,
    ),
    {
      imported,
      linkSymbol: unit.linkSymbol,
      getInstance: unit.getInstance,
      definitions: unit.definitions,
      getKey: unit.getKey,
      isModuleKnown: unit.isModuleKnown,
      location: instance.location,
      self: undefined,
      bindings: {
        get: (name): ModuleBinding | undefined => {
          const symbol = imported.get(name);
          return symbol && { ...symbol, range: symbol.range, position: MODULE_START };
        },
        *keys() {
          for (const key of CORE_SYMBOLS.keys()) {
            if (!symbols.has(key)) yield key;
          }
          yield* symbols.keys();
        },
      },
      recursive: new Set(),
      errors: report.errors,
      warnings: report.warnings,
      hasLabelScope: false,
      isLabelForbidden: false,
      isInExcept: false,
      labelParams: [],
      labels: new Set(),
      isGenerated: false,
      goalOperands: unit.goalOperands,
      goalSelections: unit.goalSelections,
    },
  );
};

interface SemanticUnit {
  location: SourceLocation;
  check: (reported: CodedSanyError[], warned: SanyError[]) => void;
}

export const isSameSanyError = (left: CodedSanyError, right: CodedSanyError) =>
  left.location === right.location && left.message === right.message && left.code === right.code;

export const collectSemanticErrors = (units: SemanticUnit[], warnings: SanyError[]) => {
  const errors: CodedSanyError[] = [];
  const addUnique = (list: CodedSanyError[], item: CodedSanyError) => {
    if (!list.some((existing) => isSameSanyError(existing, item))) list.push(item);
  };
  for (const unit of units.toSorted((left, right) =>
    compareLocations(left.location, right.location),
  )) {
    const reported: CodedSanyError[] = [];
    const warned: SanyError[] = [];
    try {
      unit.check(reported, warned);
    } catch (error) {
      if (!(error instanceof TlaSyntaxError) || (!error.sany && reported.length === 0)) {
        throw error;
      }
      reported.push(...(error.sany?.errors ?? []));
    }
    for (const item of reported) addUnique(errors, item);
    for (const item of warned) addUnique(warnings, item);
  }
  return errors;
};

export const resolveModule = (
  module: Module,
  unit: ModuleUnit,
  resolved: ReadonlySet<Definition>,
) => {
  const symbols = createSymbols(module, unit);
  const localBindings = new Map<string, ModuleBinding>();
  const wrappedBase = new Map<string, ModuleBinding>();
  const bindings: MutableModuleBindings = {
    get: (name) => {
      const local = localBindings.get(name);
      if (local !== undefined) return local;
      const wrapped = wrappedBase.get(name);
      if (wrapped !== undefined) return wrapped;
      const base = unit.bound.get(name) ?? CORE_SYMBOLS.get(name);
      if (base === undefined) return undefined;
      const binding: ModuleBinding = { ...base, range: base.range, position: MODULE_START };
      wrappedBase.set(name, binding);
      return binding;
    },
    set: (name, value) => {
      localBindings.set(name, value);
    },
    *keys() {
      const yielded = new Set<string>();
      for (const key of localBindings.keys()) {
        yielded.add(key);
        yield key;
      }
      for (const key of unit.bound.keys()) {
        if (!yielded.has(key)) {
          yielded.add(key);
          yield key;
        }
      }
      for (const key of CORE_SYMBOLS.keys()) {
        if (!yielded.has(key)) yield key;
      }
    },
  };
  const recursive = new Set<Binding>();
  const outerBindings = new Map(
    unit.recursiveCount.declarations
      .filter((declared) => !declared.isTaken)
      .map((declared) => [
        declared.declaration.name,
        getRecursiveBinding(declared.declaration, unit.getKey(declared.declaration)),
      ]),
  );
  for (const [name, binding] of outerBindings) {
    bindings.set(name, binding);
    recursive.add(binding);
  }
  const nestedDefinitions = unit.nestedRecursion.flatMap((item) => item.definitions);
  const recursiveDeclarations = getRecursiveDeclarations(module);
  const recursiveDefinitions = getRecursiveDefinitions(
    module,
    [
      ...unit.recursiveCount.declarations.map((declared) => declared.declaration),
      ...recursiveDeclarations,
    ],
    [...module.definitions, ...nestedDefinitions],
  );
  const declarations: RecursiveDeclaration[] = [];
  const createCheck = (
    location: SourceLocation,
    self: Definition | undefined,
    hasLabelScope: boolean,
    check: (inner: Unit) => void,
  ): SemanticUnit => ({
    location,
    check: (errors, warnings) =>
      check({
        imported: symbols,
        linkSymbol: unit.linkSymbol,
        getInstance: unit.getInstance,
        definitions: unit.definitions,
        getKey: unit.getKey,
        isModuleKnown: unit.isModuleKnown,
        location,
        self,
        bindings,
        recursive,
        errors,
        warnings,
        hasLabelScope,
        isLabelForbidden: false,
        isInExcept: false,
        labelParams: [],
        labels: new Set(),
        isGenerated: false,
        goalOperands: unit.goalOperands,
        goalSelections: unit.goalSelections,
      }),
  });
  let definitionBodies: Set<Expression | AssumeProve | undefined> | undefined;
  const isDefinitionBody = (statement: Expression | AssumeProve) =>
    (definitionBodies ??= new Set(module.definitions.map(getBuiltBody))).has(statement);
  const bindDeclarations = (innerDeclarations: Declaration[], kind: "Constant" | "Variable") =>
    innerDeclarations.map((declaration) =>
      createCheck(declaration.location, undefined, false, (inner) => {
        bindModuleName(
          bindings,
          declaration.name,
          getDeclarationSymbol(declaration, kind, inner.getKey),
          inner,
        );
      }),
    );
  const end = module.location.range?.end ?? module.location;
  const semanticErrors = collectSemanticErrors(
    [
      ...module.units.flatMap((item): SemanticUnit[] => {
        const section =
          item.kind === "Variables"
            ? { type: "A VARIABLE declaration", location: item.location }
            : item.kind === "Constants"
              ? { type: "A declaration", location: item.location }
              : item.kind === "Module"
                ? { type: "A MODULE ", location: item.module.location }
                : item.kind === "Theorem"
                  ? { type: "A THEOREM", location: item.theorem.location }
                  : item.kind === "Assumption"
                    ? { type: "An ASSUME", location: item.assumption.location }
                    : item.kind === "Use"
                      ? { type: "A USE or HIDE", location: item.use.location }
                      : undefined;
        const range = section?.location.range;
        if (!section || !range) return [];
        return [
          {
            location: section.location,
            check: (errors) => {
              const count = getRecursiveCount(
                unit.recursiveCount,
                declarations,
                unit.nestedRecursion,
                recursiveDefinitions,
                section.location,
              );
              if (count.declarations.length > count.closed) {
                errors.push({
                  location: formatRange(range),
                  message: `${section.type} may not appear within a recursive definition section.`,
                });
              }
            },
          },
        ];
      }),
      ...module.instances.map((instance) =>
        createCheck(instance.location, undefined, false, (inner) =>
          bindParams(undefined, instance.params, inner),
        ),
      ),
      ...unit.reports.map((report) => ({
        location: report.location,
        check: (errors: SanyError[], warnings: SanyError[]) => {
          errors.push(...report.errors);
          warnings.push(...report.warnings);
        },
      })),
      ...nestedDefinitions.map((definition) => ({
        location: definition.location,
        check: () => {
          const binding = bindings.get(definition.name);
          if (!binding?.isPending) return;
          binding.isPending = false;
          binding.range = definition.location.range;
          if (definition.kind === "Operator") binding.params = getParamArities(definition);
        },
      })),
      ...bindDeclarations(module.constants, "Constant"),
      ...bindDeclarations(module.variables, "Variable"),
      ...recursiveDeclarations.map((declaration) =>
        createCheck(declaration.location, undefined, false, (inner) => {
          const binding = getRecursiveBinding(declaration, unit.getKey(declaration));
          const isBound = isBindable(
            declaration.name,
            bindings.get(declaration.name),
            binding,
            inner,
          );
          if (isBound) {
            bindings.set(declaration.name, binding);
            recursive.add(binding);
          }
          declarations.push({ declaration, isTaken: !isBound });
        }),
      ),
      ...module.definitions.map((definition) =>
        createCheck(definition.location, definition, true, (inner) => {
          if (resolved.has(definition)) {
            bindings.set(definition.name, {
              kind: "Definition",
              arity: getArity(definition),
              range: definition.location.range,
              position: definition.location,
            });
          } else if (isTheoremDefinition(module, definition)) {
            resolveExpression(definition.body, undefined, inner);
          } else if (resolveDefinition(definition, undefined, inner, recursive)) {
            bindings.set(definition.name, {
              kind: "Definition",
              arity: getArity(definition),
              range: definition.location.range,
              position: definition.location,
            });
          }
        }),
      ),
      ...module.instances.map((instance) =>
        createCheck(instance.location, undefined, false, (inner) => {
          for (const [name, symbol] of unit.instanced.get(instance) ?? [])
            bindModuleName(bindings, name, symbol, inner);
          if (instance.name !== undefined) {
            bindModuleName(bindings, instance.name, getInstanceBinding(instance), inner);
          }
        }),
      ),
      ...module.assumptions.map((assumption) =>
        createCheck(assumption.location, undefined, assumption.name !== undefined, (inner) => {
          if (!isDefinitionBody(assumption.expression)) {
            resolveExpression(assumption.expression, undefined, inner);
          }
          if (assumption.name !== undefined) {
            bindModuleName(
              bindings,
              assumption.name,
              { kind: "Theorem", arity: 0, range: assumption.location.range },
              inner,
            );
          }
        }),
      ),
      ...module.theorems.map((theorem) =>
        createCheck(theorem.location, undefined, theorem.name !== undefined, (inner) =>
          resolveTheorem(theorem, inner, bindings, isDefinitionBody(theorem.statement)),
        ),
      ),
      ...module.uses.map((use) =>
        createCheck(use.location, undefined, false, (inner) =>
          checkUseOrHide(use, undefined, inner),
        ),
      ),
      {
        location: end,
        check: (errors: SanyError[]) => {
          for (const item of getOpenRecursive(declarations, recursiveDefinitions, end)) {
            const range = item.declaration.location.range;
            if (range) {
              errors.push({
                location: formatRange(range),
                message: `Symbol ${resolveSynonym(item.declaration.name)} declared in RECURSIVE statement but not defined.`,
              });
            }
          }
        },
      },
    ],
    unit.warnings,
  );
  const endCount = getRecursiveCount(
    unit.recursiveCount,
    declarations,
    unit.nestedRecursion,
    recursiveDefinitions,
    end,
  );
  return {
    errors: semanticErrors,
    boundDefinitions: module.definitions.filter(
      (definition) =>
        !outerBindings.has(definition.name) &&
        isSameRange(bindings.get(definition.name)?.range, definition.location.range),
    ),
    boundRecursive: declarations
      .filter((item) => !item.isTaken && bindings.get(item.declaration.name)?.isPending === true)
      .map((item) => item.declaration),
    boundTheorems: module.theorems.flatMap((theorem) => {
      if (theorem.name === undefined) return [];
      const binding = bindings.get(theorem.name);
      return binding?.goal && isSameRange(binding.range, theorem.location.range)
        ? [{ name: theorem.name, location: theorem.location, goal: binding.goal }]
        : [];
    }),
    recursion: {
      location: module.location,
      definitions: [
        ...module.definitions,
        ...getProofDefinitions(module),
        ...nestedDefinitions,
      ].filter((definition) =>
        isSameRange(outerBindings.get(definition.name)?.range, definition.location.range),
      ),
      declarations: endCount.declarations
        .filter((item) => !unit.recursiveCount.declarations.includes(item))
        .map((item) => item.declaration),
      closed: endCount.closed + endCount.declarations.length,
    },
  };
};
