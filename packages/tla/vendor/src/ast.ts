import { getLazyDefinitionList } from "./lazy-body";
import type { DefEntryError } from "./sany/generator-def-entries";

interface LocalResolution {
  kind: "Local";
  isSelf?: boolean;
  isSubstitute?: boolean;
  isDefinition?: boolean;
}

export interface SourceLocation {
  readonly line: number;
  readonly column: number;
  readonly range?: SourceRange;
}

export interface SourceRange {
  module: string;
  start: SourceLocation;
  end: SourceLocation;
}

export interface NumberExpression {
  kind: "Number";
  value: number;
  text?: string;
  location: SourceLocation;
}

export interface DecimalExpression {
  kind: "Decimal";
  text: string;
  location: SourceLocation;
}

interface StringExpression {
  kind: "String";
  value: string;
  location: SourceLocation;
}

export interface IdentifierExpression {
  kind: "Identifier";
  name: string;
  spelling?: string;
  selectorRanges?: SourceRange[];
  location: SourceLocation;
  resolution?: LocalResolution;
  writtenKey?: string;
}

export interface ApplyExpression {
  kind: "Apply";
  operator: string;
  spelling?: string;
  args: Expression[];
  argumentCounts?: number[];
  argumentsRange?: SourceRange;
  selectorRanges?: SourceRange[];
  argumentRanges?: (SourceRange | undefined)[];
  location: SourceLocation;
  resolution?: LocalResolution;
  writtenKey?: string;
  hasSubstitutedOperator?: boolean;
}

interface OperatorReferenceExpression {
  kind: "OperatorReference";
  operator: string;
  spelling?: string;
  location: SourceLocation;
}

interface LambdaExpression {
  kind: "Lambda";
  params: string[];
  paramRanges?: SourceRange[];
  body: Expression;
  operator?: string;
  location: SourceLocation;
}

interface JunctionExpression {
  kind: "And" | "Or";
  operands: Expression[];
  isBulleted?: boolean;
  prefixEnds?: SourceLocation[];
  location: SourceLocation;
}

interface PrimeExpression {
  kind: "Prime";
  expression: Expression;
  location: SourceLocation;
}

interface UnchangedExpression {
  kind: "Unchanged";
  expression: Expression;
  location: SourceLocation;
}

interface EnabledExpression {
  kind: "Enabled";
  expression: Expression;
  location: SourceLocation;
}

interface IfExpression {
  kind: "If";
  condition: Expression;
  consequent: Expression;
  alternative: Expression;
  location: SourceLocation;
}

export interface CaseArm {
  condition: Expression;
  body: Expression;
  range?: SourceRange;
}

interface CaseExpression {
  kind: "Case";
  arms: CaseArm[];
  other: Expression | undefined;
  otherRange?: SourceRange;
  location: SourceLocation;
}

export interface LetExpression {
  kind: "Let";
  definitions: Definition[];
  instances?: Instance[];
  recursive?: Declaration[];
  body: Expression;
  location: SourceLocation;
}

export interface TuplePattern {
  kind: "Tuple";
  names: string[];
  ranges?: SourceRange[];
}

export type BoundPattern = { kind: "Name"; name: string; ranges?: SourceRange[] } | TuplePattern;

export interface Bound {
  pattern: BoundPattern;
  set: Expression;
}

export interface QuantifierExpression {
  kind: "Forall" | "Exists";
  bounds: Bound[];
  body: Expression;
  location: SourceLocation;
}

interface UnboundedQuantifierExpression {
  kind: "UnboundedQuantifier";
  quantifier: "Forall" | "Exists";
  names: string[];
  nameRanges?: SourceRange[];
  isTemporal?: boolean;
  body: Expression;
  location: SourceLocation;
}

interface ChooseExpression {
  kind: "Choose";
  pattern: BoundPattern;
  set: Expression | undefined;
  body: Expression;
  location: SourceLocation;
}

interface SetEnumerationExpression {
  kind: "SetEnumeration";
  elements: Expression[];
  location: SourceLocation;
}

interface SetFilterExpression {
  kind: "SetFilter";
  bound: Bound;
  predicate: Expression;
  location: SourceLocation;
}

interface SetMapExpression {
  kind: "SetMap";
  expression: Expression;
  bounds: Bound[];
  location: SourceLocation;
}

interface TupleExpression {
  kind: "Tuple";
  elements: Expression[];
  location: SourceLocation;
}

export interface FunctionConstructionExpression {
  kind: "FunctionConstruction";
  bounds: Bound[];
  body: Expression;
  location: SourceLocation;
  isRecursive?: boolean;
  definition?: FunctionDefinition;
}

interface FunctionSetExpression {
  kind: "FunctionSet";
  domain: Expression;
  range: Expression;
  location: SourceLocation;
}

export interface RecordField {
  name: string;
  value: Expression;
  location: SourceLocation;
}

interface RecordExpression {
  kind: "Record" | "RecordSet";
  fields: RecordField[];
  location: SourceLocation;
}

export type ExceptPathStep =
  | { kind: "Field"; name: string }
  | { kind: "Index"; args: Expression[]; tupleRange: SourceRange };

interface ExceptUpdate {
  path: ExceptPathStep[];
  value: Expression;
  range: SourceRange;
}

interface ExceptExpression {
  kind: "Except";
  function: Expression;
  updates: ExceptUpdate[];
  location: SourceLocation;
}

interface ExceptAtExpression {
  kind: "ExceptAt";
  location: SourceLocation;
}

interface EnabledVariableExpression {
  kind: "EnabledVariable";
  name: string;
  substitution: Expression;
  location: SourceLocation;
}

interface FunctionApplicationExpression {
  kind: "FunctionApplication";
  function: Expression;
  args: Expression[];
  location: SourceLocation;
}

interface BracketExpression {
  kind: "Bracket";
  args: Expression[];
  location: SourceLocation;
}

interface FieldAccessExpression {
  kind: "FieldAccess";
  record: Expression;
  field: string;
  location: SourceLocation;
}

interface ProductExpression {
  kind: "Product";
  factors: Expression[];
  location: SourceLocation;
}

interface TemporalExpression {
  kind: "Always" | "Eventually";
  expression: Expression;
  location: SourceLocation;
}

interface ActionExpression {
  kind: "BoxAction" | "AngleAction";
  action: Expression;
  subscript: Expression;
  location: SourceLocation;
}

interface FairnessExpression {
  kind: "WeakFairness" | "StrongFairness";
  subscript: Expression;
  action: Expression;
  enabled?: Expression;
  location: SourceLocation;
}

export interface LabelExpression {
  kind: "Label";
  name: string;
  params: string[];
  paramRanges?: SourceRange[];
  head?: SourceRange;
  body: Expression;
  location: SourceLocation;
}

export type Selector =
  | { kind: "Name"; name: string; args: Expression[] }
  | { kind: "Operand"; operand: number | "<<" | ">>" }
  | { kind: "Bound"; args: Expression[] }
  | { kind: "At" }
  | { kind: "Colon" };

interface SubexpressionExpression {
  kind: "Subexpression";
  selectors: Selector[];
  selectorRanges?: SourceRange[];
  argumentRanges?: (SourceRange | undefined)[];
  location: SourceLocation;
}

interface SelectionExpression {
  kind: "Selection";
  expression: Expression;
  location: SourceLocation;
}

export type Expression =
  | NumberExpression
  | DecimalExpression
  | StringExpression
  | IdentifierExpression
  | ApplyExpression
  | OperatorReferenceExpression
  | LambdaExpression
  | JunctionExpression
  | PrimeExpression
  | UnchangedExpression
  | EnabledExpression
  | IfExpression
  | CaseExpression
  | LetExpression
  | QuantifierExpression
  | UnboundedQuantifierExpression
  | ChooseExpression
  | SetEnumerationExpression
  | SetFilterExpression
  | SetMapExpression
  | TupleExpression
  | FunctionConstructionExpression
  | FunctionSetExpression
  | RecordExpression
  | ExceptExpression
  | ExceptAtExpression
  | EnabledVariableExpression
  | FunctionApplicationExpression
  | BracketExpression
  | FieldAccessExpression
  | ProductExpression
  | TemporalExpression
  | ActionExpression
  | FairnessExpression
  | LabelExpression
  | SubexpressionExpression
  | SelectionExpression;

export interface OperatorParam {
  name: string;
  arity: number;
  location?: SourceLocation;
}

export interface OperatorDefinition {
  kind: "Operator";
  name: string;
  sourceName?: string;
  params: OperatorParam[];
  body: Expression;
  bodyRange?: SourceRange;
  head?: SourceRange;
  isLocal: boolean;
  isRecursive: boolean;
  location: SourceLocation;
  theoremRange?: SourceRange;
}

export interface FunctionDefinition {
  kind: "Function";
  name: string;
  sourceName?: string;
  bounds: Bound[];
  body: Expression;
  isLocal: boolean;
  isRecursive: boolean;
  isSelfReferential?: boolean;
  location: SourceLocation;
}

// An ASSUME/PROVE theorem as an operator: its body is TLC's runtime form, and SANY levels its whole statement.
interface TheoremDefinition extends OperatorDefinition {
  statement: AssumeProve;
}

interface LetSubstituteDefinition extends OperatorDefinition {
  isLetSubstitute: true;
}

interface StandardAliasDefinition extends OperatorDefinition {
  standardDefinition: Definition;
}

export type Definition =
  | OperatorDefinition
  | FunctionDefinition
  | TheoremDefinition
  | LetSubstituteDefinition
  | StandardAliasDefinition;

export interface Declaration {
  name: string;
  arity: number;
  location: SourceLocation;
}

export interface Assumption {
  name: string | undefined;
  expression: Expression;
  isAxiom: boolean;
  location: SourceLocation;
}

interface InstanceSubstitution {
  name: string;
  nameRange: SourceRange;
  expression: Expression;
}

export interface Instance {
  kind: "Instance";
  name: string | undefined;
  params: OperatorParam[];
  module: string;
  substitutions: InstanceSubstitution[];
  isLocal: boolean;
  location: SourceLocation;
  instanceRange: SourceRange;
  definitionRange?: SourceRange;
  head?: SourceRange;
}

export interface NewSymbol {
  kind: "NewSymbol";
  name: string;
  arity: number;
  level: "Constant" | "Variable" | "State" | "Action" | "Temporal";
  set: Expression | undefined;
  nameRange?: SourceRange;
  location: SourceLocation;
}

interface AssumeProveLabel {
  name: string;
  location: SourceLocation;
}

export interface AssumeProve {
  kind: "AssumeProve";
  label?: AssumeProveLabel;
  isBoxed?: boolean;
  isProveBoxed?: boolean;
  assumptions: (Expression | NewSymbol | AssumeProve)[];
  conclusion: Expression;
  location: SourceLocation;
}

export type Fact = Expression | { kind: "ModuleFact"; name: string; location: SourceLocation };

export interface UseOrHide {
  kind: "Use" | "Hide";
  isOnly: boolean;
  facts: Fact[];
  defs: Fact[];
  defErrors?: ReadonlyMap<number, DefEntryError[]>;
  keyword: SourceRange;
  location: SourceLocation;
}

export type Proof =
  | { kind: "Obvious" | "Omitted"; keyword: SourceRange; location: SourceLocation }
  | {
      kind: "By";
      isOnly: boolean;
      facts: Fact[];
      defs: Fact[];
      defErrors?: ReadonlyMap<number, DefEntryError[]>;
      keyword: SourceRange;
      location: SourceLocation;
    }
  | {
      kind: "Steps";
      level: number;
      steps: ProofStep[];
      location: SourceLocation;
    };

export interface DefineStep {
  kind: "Define";
  definitions: (Definition | Instance)[];
  location: SourceLocation;
}

export type StepBody =
  | UseOrHide
  | Instance
  | DefineStep
  | { kind: "Have"; expression: Expression }
  | { kind: "Take"; names: string[]; nameRanges?: SourceRange[]; bounds: Bound[] }
  | { kind: "Witness"; expressions: Expression[] }
  | {
      kind: "Pick";
      names: string[];
      nameRanges?: SourceRange[];
      bounds: Bound[];
      body: Expression;
    }
  | { kind: "Case"; expression: Expression }
  | { kind: "Assert"; isSuffices: boolean; statement: Expression | AssumeProve }
  | { kind: "Qed" };

export interface ProofStep {
  name: string | undefined;
  token: string;
  body: StepBody;
  head: SourceRange;
  statement: SourceRange;
  proof: Proof | undefined;
  location: SourceLocation;
}

export interface Theorem {
  name: string | undefined;
  statement: Expression | AssumeProve;
  proof: Proof | undefined;
  location: SourceLocation;
}

export type ModuleUnit =
  | { kind: "Constants" | "Variables"; declarations: Declaration[]; location: SourceLocation }
  | { kind: "Recursive"; declarations: Declaration[]; location: SourceLocation }
  | { kind: "Definition"; definition: Definition }
  | { kind: "Instance"; instance: Instance }
  | { kind: "Assumption"; assumption: Assumption }
  | { kind: "Theorem"; theorem: Theorem }
  | { kind: "Use"; use: UseOrHide }
  | { kind: "Module"; module: Module };

export interface Module {
  name: string;
  modules: Module[];
  extends: string[];
  extendsRanges: SourceRange[];
  constants: Declaration[];
  variables: Declaration[];
  definitions: Definition[];
  instances: Instance[];
  assumptions: Assumption[];
  location: SourceLocation;
  theorems: Theorem[];
  uses: UseOrHide[];
  units: ModuleUnit[];
  hasRecursiveLet: boolean;
  recordFields: string[];
}

export const getModuleUnitLocation = (unit: ModuleUnit): SourceLocation => {
  switch (unit.kind) {
    case "Definition":
      return unit.definition.location;
    case "Instance":
      return unit.instance.location;
    case "Assumption":
      return unit.assumption.location;
    case "Theorem":
      return unit.theorem.location;
    case "Use":
      return unit.use.location;
    case "Module":
      return unit.module.location;
    default:
      return unit.location;
  }
};

export const getRecursiveDeclarations = (module: Module): Declaration[] => {
  const meta = getLazyDefinitionList(module.definitions);
  const units = meta !== undefined ? meta.extraUnits : module.units;
  const declarations: Declaration[] = [];
  for (let index = 0; index < units.length; index++) {
    const unit = units[index];
    if (unit.kind !== "Recursive") continue;
    for (const declaration of unit.declarations) declarations.push(declaration);
  }
  return declarations;
};

export const getRecursiveNames = (module: Module): string[] =>
  getRecursiveDeclarations(module).map((declaration) => declaration.name);

const functionConstructions = new WeakMap<FunctionDefinition, Expression>();

export const getFunctionConstruction = (definition: FunctionDefinition) => {
  const known = functionConstructions.get(definition);
  if (known) return known;
  const construction: Expression = {
    kind: "FunctionConstruction",
    bounds: definition.bounds,
    body: definition.body,
    location: definition.location,
    definition,
  };
  functionConstructions.set(definition, construction);
  return construction;
};

export const getOpDefBody = (definition: Definition) =>
  definition.kind === "Function" ? getFunctionConstruction(definition) : definition.body;

export const isRecursiveConstruction = (expression: FunctionConstructionExpression) =>
  expression.isRecursive || expression.definition?.isSelfReferential === true;

export const hasSameSetAsPrevious = (bounds: Bound[], index: number) =>
  index > 0 && bounds[index - 1].set === bounds[index].set;

export const getDefinitionExpressions = (definition: Definition) =>
  definition.kind === "Function"
    ? [...definition.bounds.map((bound) => bound.set), definition.body]
    : [definition.body];

export const forEachDefinitionExpression = (
  definition: Definition,
  visit: (expression: Expression) => void,
): void => {
  if (definition.kind === "Function") {
    const bounds = definition.bounds;
    for (let index = 0; index < bounds.length; index++) visit(bounds[index].set);
  }
  visit(definition.body);
};

const NO_CHILDREN: readonly Expression[] = [];

export const forEachChild = (expression: Expression, visit: (child: Expression) => void): void => {
  switch (expression.kind) {
    case "Number":
    case "Decimal":
    case "String":
    case "Identifier":
    case "OperatorReference":
    case "ExceptAt":
      return;
    case "Apply":
    case "Bracket": {
      const args = expression.args;
      for (let index = 0; index < args.length; index++) visit(args[index]);
      return;
    }
    case "Lambda":
    case "UnboundedQuantifier":
    case "Label":
      visit(expression.body);
      return;
    case "EnabledVariable":
      visit(expression.substitution);
      return;
    case "And":
    case "Or": {
      const operands = expression.operands;
      for (let index = 0; index < operands.length; index++) visit(operands[index]);
      return;
    }
    case "Prime":
    case "Unchanged":
    case "Enabled":
    case "Always":
    case "Eventually":
    case "Selection":
      visit(expression.expression);
      return;
    case "If":
      visit(expression.condition);
      visit(expression.consequent);
      visit(expression.alternative);
      return;
    case "Case": {
      const arms = expression.arms;
      for (let index = 0; index < arms.length; index++) {
        visit(arms[index].condition);
        visit(arms[index].body);
      }
      if (expression.other !== undefined) visit(expression.other);
      return;
    }
    case "Let": {
      const definitions = expression.definitions;
      for (let index = 0; index < definitions.length; index++) {
        forEachDefinitionExpression(definitions[index], visit);
      }
      visit(expression.body);
      return;
    }
    case "Forall":
    case "Exists":
    case "FunctionConstruction": {
      const bounds = expression.bounds;
      for (let index = 0; index < bounds.length; index++) visit(bounds[index].set);
      visit(expression.body);
      return;
    }
    case "Choose":
      if (expression.set !== undefined) visit(expression.set);
      visit(expression.body);
      return;
    case "SetEnumeration":
    case "Tuple": {
      const elements = expression.elements;
      for (let index = 0; index < elements.length; index++) visit(elements[index]);
      return;
    }
    case "SetFilter":
      visit(expression.bound.set);
      visit(expression.predicate);
      return;
    case "SetMap": {
      visit(expression.expression);
      const bounds = expression.bounds;
      for (let index = 0; index < bounds.length; index++) visit(bounds[index].set);
      return;
    }
    case "FunctionSet":
      visit(expression.domain);
      visit(expression.range);
      return;
    case "Record":
    case "RecordSet": {
      const fields = expression.fields;
      for (let index = 0; index < fields.length; index++) visit(fields[index].value);
      return;
    }
    case "Except": {
      visit(expression.function);
      const updates = expression.updates;
      for (let index = 0; index < updates.length; index++) {
        const update = updates[index];
        const path = update.path;
        for (let stepIndex = 0; stepIndex < path.length; stepIndex++) {
          const step = path[stepIndex];
          if (step.kind === "Index") {
            const args = step.args;
            for (let argIndex = 0; argIndex < args.length; argIndex++) visit(args[argIndex]);
          }
        }
        visit(update.value);
      }
      return;
    }
    case "FunctionApplication": {
      visit(expression.function);
      const args = expression.args;
      for (let index = 0; index < args.length; index++) visit(args[index]);
      return;
    }
    case "FieldAccess":
      visit(expression.record);
      return;
    case "Product": {
      const factors = expression.factors;
      for (let index = 0; index < factors.length; index++) visit(factors[index]);
      return;
    }
    case "BoxAction":
    case "AngleAction":
      visit(expression.action);
      visit(expression.subscript);
      return;
    case "WeakFairness":
    case "StrongFairness":
      visit(expression.subscript);
      visit(expression.action);
      return;
    case "Subexpression": {
      const selectors = expression.selectors;
      for (let index = 0; index < selectors.length; index++) {
        const selector = selectors[index];
        if ("args" in selector) {
          const args = selector.args;
          for (let argIndex = 0; argIndex < args.length; argIndex++) visit(args[argIndex]);
        }
      }
      return;
    }
  }
};

export const someChild = (
  expression: Expression,
  predicate: (child: Expression) => boolean,
): boolean => {
  switch (expression.kind) {
    case "Number":
    case "Decimal":
    case "String":
    case "Identifier":
    case "OperatorReference":
    case "ExceptAt":
      return false;
    case "Apply":
    case "Bracket": {
      const args = expression.args;
      for (let index = 0; index < args.length; index++) if (predicate(args[index])) return true;
      return false;
    }
    case "Lambda":
    case "UnboundedQuantifier":
    case "Label":
      return predicate(expression.body);
    case "EnabledVariable":
      return predicate(expression.substitution);
    case "And":
    case "Or": {
      const operands = expression.operands;
      for (let index = 0; index < operands.length; index++) {
        if (predicate(operands[index])) return true;
      }
      return false;
    }
    case "Prime":
    case "Unchanged":
    case "Enabled":
    case "Always":
    case "Eventually":
    case "Selection":
      return predicate(expression.expression);
    case "If":
      return (
        predicate(expression.condition) ||
        predicate(expression.consequent) ||
        predicate(expression.alternative)
      );
    case "Case": {
      const arms = expression.arms;
      for (let index = 0; index < arms.length; index++) {
        if (predicate(arms[index].condition) || predicate(arms[index].body)) return true;
      }
      return expression.other !== undefined && predicate(expression.other);
    }
    case "Let": {
      const definitions = expression.definitions;
      for (let index = 0; index < definitions.length; index++) {
        const definition = definitions[index];
        if (definition.kind === "Function") {
          const bounds = definition.bounds;
          for (let bIndex = 0; bIndex < bounds.length; bIndex++) {
            if (predicate(bounds[bIndex].set)) return true;
          }
        }
        if (predicate(definition.body)) return true;
      }
      return predicate(expression.body);
    }
    case "Forall":
    case "Exists":
    case "FunctionConstruction": {
      const bounds = expression.bounds;
      for (let index = 0; index < bounds.length; index++) {
        if (predicate(bounds[index].set)) return true;
      }
      return predicate(expression.body);
    }
    case "Choose":
      return (
        (expression.set !== undefined && predicate(expression.set)) || predicate(expression.body)
      );
    case "SetEnumeration":
    case "Tuple": {
      const elements = expression.elements;
      for (let index = 0; index < elements.length; index++) {
        if (predicate(elements[index])) return true;
      }
      return false;
    }
    case "SetFilter":
      return predicate(expression.bound.set) || predicate(expression.predicate);
    case "SetMap": {
      if (predicate(expression.expression)) return true;
      const bounds = expression.bounds;
      for (let index = 0; index < bounds.length; index++) {
        if (predicate(bounds[index].set)) return true;
      }
      return false;
    }
    case "FunctionSet":
      return predicate(expression.domain) || predicate(expression.range);
    case "Record":
    case "RecordSet": {
      const fields = expression.fields;
      for (let index = 0; index < fields.length; index++) {
        if (predicate(fields[index].value)) return true;
      }
      return false;
    }
    case "Except": {
      if (predicate(expression.function)) return true;
      const updates = expression.updates;
      for (let index = 0; index < updates.length; index++) {
        const update = updates[index];
        const path = update.path;
        for (let stepIndex = 0; stepIndex < path.length; stepIndex++) {
          const step = path[stepIndex];
          if (step.kind === "Index") {
            const args = step.args;
            for (let argIndex = 0; argIndex < args.length; argIndex++) {
              if (predicate(args[argIndex])) return true;
            }
          }
        }
        if (predicate(update.value)) return true;
      }
      return false;
    }
    case "FunctionApplication": {
      if (predicate(expression.function)) return true;
      const args = expression.args;
      for (let index = 0; index < args.length; index++) if (predicate(args[index])) return true;
      return false;
    }
    case "FieldAccess":
      return predicate(expression.record);
    case "Product": {
      const factors = expression.factors;
      for (let index = 0; index < factors.length; index++)
        if (predicate(factors[index])) return true;
      return false;
    }
    case "BoxAction":
    case "AngleAction":
      return predicate(expression.action) || predicate(expression.subscript);
    case "WeakFairness":
    case "StrongFairness":
      return predicate(expression.subscript) || predicate(expression.action);
    case "Subexpression": {
      const selectors = expression.selectors;
      for (let index = 0; index < selectors.length; index++) {
        const selector = selectors[index];
        if ("args" in selector) {
          const args = selector.args;
          for (let argIndex = 0; argIndex < args.length; argIndex++) {
            if (predicate(args[argIndex])) return true;
          }
        }
      }
      return false;
    }
  }
};

export const getChildren = (expression: Expression): readonly Expression[] => {
  switch (expression.kind) {
    case "Number":
    case "Decimal":
    case "String":
    case "Identifier":
    case "OperatorReference":
    case "ExceptAt":
      return NO_CHILDREN;
    case "Apply":
      return expression.args;
    case "Lambda":
      return [expression.body];
    case "EnabledVariable":
      return [expression.substitution];
    case "And":
    case "Or":
      return expression.operands;
    case "Prime":
    case "Unchanged":
    case "Enabled":
    case "Always":
    case "Eventually":
      return [expression.expression];
    case "If":
      return [expression.condition, expression.consequent, expression.alternative];
    case "Case":
      return [
        ...expression.arms.flatMap((arm) => [arm.condition, arm.body]),
        ...(expression.other ? [expression.other] : []),
      ];
    case "Let":
      return [...expression.definitions.flatMap(getDefinitionExpressions), expression.body];
    case "Forall":
    case "Exists":
      return [...expression.bounds.map((bound) => bound.set), expression.body];
    case "UnboundedQuantifier":
      return [expression.body];
    case "Choose":
      return [...(expression.set ? [expression.set] : []), expression.body];
    case "SetEnumeration":
    case "Tuple":
      return expression.elements;
    case "SetFilter":
      return [expression.bound.set, expression.predicate];
    case "SetMap":
      return [expression.expression, ...expression.bounds.map((bound) => bound.set)];
    case "FunctionConstruction":
      return [...expression.bounds.map((bound) => bound.set), expression.body];
    case "FunctionSet":
      return [expression.domain, expression.range];
    case "Record":
    case "RecordSet":
      return expression.fields.map((field) => field.value);
    case "Except":
      return [
        expression.function,
        ...expression.updates.flatMap((update) => [
          ...update.path.flatMap((step) => (step.kind === "Index" ? step.args : [])),
          update.value,
        ]),
      ];
    case "FunctionApplication":
      return [expression.function, ...expression.args];
    case "Bracket":
      return expression.args;
    case "FieldAccess":
      return [expression.record];
    case "Product":
      return expression.factors;
    case "BoxAction":
    case "AngleAction":
      return [expression.action, expression.subscript];
    case "WeakFairness":
    case "StrongFairness":
      return [expression.subscript, expression.action];
    case "Label":
      return [expression.body];
    case "Subexpression":
      return expression.selectors.flatMap((selector) => ("args" in selector ? selector.args : []));
    case "Selection":
      return [expression.expression];
  }
};

export const getReferencedName = (expression: Expression) => {
  if (expression.kind === "Identifier") return expression.name;
  if (expression.kind === "Apply" || expression.kind === "OperatorReference")
    return expression.operator;
  return undefined;
};

export const isLocallyResolved = (expression: Expression) =>
  (expression.kind === "Identifier" || expression.kind === "Apply") &&
  expression.resolution?.kind === "Local";

export const getArgumentName = (index: number) => `#${index}`;

export const getExceptAtExpression = (
  expression: Expression & { kind: "Except" },
  position: number,
) =>
  expression.updates[position].path.reduce<Expression>(
    (base, step) =>
      step.kind === "Field"
        ? { kind: "FieldAccess", record: base, field: step.name, location: expression.location }
        : {
            kind: "FunctionApplication",
            function: base,
            args: step.args,
            location: expression.location,
          },
    position === 0
      ? expression.function
      : {
          kind: "Except",
          function: expression.function,
          updates: expression.updates.slice(0, position),
          location: expression.location,
        },
  );

const ASSUME_PROVE_OPERATOR = "$AssumeProve";

const NEW_DECLARATION = "$New";

// Deviation from TLC: TLC never processes the numbers in an ASSUME/PROVE, so a clause selected with arguments, as P(1)!T!1, fails with a NullPointerException.
export const getAssumeProveExpression = (assumeProve: AssumeProve): Expression => {
  const assumptions = assumeProve.assumptions;
  const declarationIndex = assumptions.findIndex((assumption) => assumption.kind === "NewSymbol");
  const clauses =
    declarationIndex === -1
      ? [...assumptions, assumeProve.conclusion]
      : assumptions.slice(0, declarationIndex + 1);
  return {
    kind: "Apply",
    operator: ASSUME_PROVE_OPERATOR,
    args: clauses.map((clause) =>
      clause.kind === "NewSymbol"
        ? { kind: "Identifier", name: NEW_DECLARATION, location: clause.location }
        : clause.kind === "AssumeProve" && clause.label
          ? {
              kind: "Label",
              name: clause.label.name,
              params: [],
              body: getAssumeProveExpression(clause),
              location: clause.label.location,
            }
          : clause.kind === "AssumeProve"
            ? getAssumeProveExpression(clause)
            : clause,
    ),
    location: assumeProve.location,
  };
};

export const isAssumeProve = (expression: Expression) =>
  expression.kind === "Apply" && expression.operator === ASSUME_PROVE_OPERATOR;

export const getAssumeProveBody = (body: Expression): Expression | undefined =>
  body.kind === "Let" ? getAssumeProveBody(body.body) : isAssumeProve(body) ? body : undefined;

export const isNewDeclaration = (expression: Expression | undefined) =>
  expression?.kind === "Identifier" && expression.name === NEW_DECLARATION;
