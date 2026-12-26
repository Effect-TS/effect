interface LocalResolution {
  kind: "Local"
  isSelf?: boolean | undefined
  isSubstitute?: boolean | undefined
  isDefinition?: boolean | undefined
}

export interface SourceLocation {
  readonly line: number
  readonly column: number
  readonly range?: SourceRange | undefined
}

export interface SourceRange {
  module: string
  start: SourceLocation
  end: SourceLocation
}

export interface NumberExpression {
  kind: "Number"
  value: number
  text?: string | undefined
  location: SourceLocation
}

export interface DecimalExpression {
  kind: "Decimal"
  text: string
  location: SourceLocation
}

interface StringExpression {
  kind: "String"
  value: string
  location: SourceLocation
}

export interface IdentifierExpression {
  kind: "Identifier"
  name: string
  spelling?: string | undefined
  selectorRanges?: Array<SourceRange> | undefined
  location: SourceLocation
  resolution?: LocalResolution | undefined
  writtenKey?: string | undefined
}

export interface ApplyExpression {
  kind: "Apply"
  operator: string
  spelling?: string | undefined
  args: Array<Expression>
  argumentCounts?: Array<number> | undefined
  argumentsRange?: SourceRange | undefined
  selectorRanges?: Array<SourceRange> | undefined
  argumentRanges?: Array<SourceRange | undefined>
  location: SourceLocation
  resolution?: LocalResolution | undefined
  writtenKey?: string | undefined
  hasSubstitutedOperator?: boolean | undefined
}

interface OperatorReferenceExpression {
  kind: "OperatorReference"
  operator: string
  spelling?: string | undefined
  location: SourceLocation
}

interface LambdaExpression {
  kind: "Lambda"
  params: Array<string>
  paramRanges?: Array<SourceRange> | undefined
  body: Expression
  operator?: string | undefined
  location: SourceLocation
}

interface JunctionExpression {
  kind: "And" | "Or"
  operands: Array<Expression>
  isBulleted?: boolean | undefined
  prefixEnds?: Array<SourceLocation> | undefined
  location: SourceLocation
}

interface PrimeExpression {
  kind: "Prime"
  expression: Expression
  location: SourceLocation
}

interface UnchangedExpression {
  kind: "Unchanged"
  expression: Expression
  location: SourceLocation
}

interface EnabledExpression {
  kind: "Enabled"
  expression: Expression
  location: SourceLocation
}

interface IfExpression {
  kind: "If"
  condition: Expression
  consequent: Expression
  alternative: Expression
  location: SourceLocation
}

export interface CaseArm {
  condition: Expression
  body: Expression
  range?: SourceRange | undefined
}

interface CaseExpression {
  kind: "Case"
  arms: Array<CaseArm>
  other: Expression | undefined
  otherRange?: SourceRange | undefined
  location: SourceLocation
}

export interface LetExpression {
  kind: "Let"
  definitions: Array<Definition>
  instances?: Array<Instance> | undefined
  recursive?: Array<Declaration> | undefined
  body: Expression
  location: SourceLocation
}

export interface TuplePattern {
  kind: "Tuple"
  names: Array<string>
  ranges?: Array<SourceRange> | undefined
}

export type BoundPattern = { kind: "Name"; name: string; ranges?: Array<SourceRange> | undefined } | TuplePattern

export interface Bound {
  pattern: BoundPattern
  set: Expression
}

export interface QuantifierExpression {
  kind: "Forall" | "Exists"
  bounds: Array<Bound>
  body: Expression
  location: SourceLocation
}

interface UnboundedQuantifierExpression {
  kind: "UnboundedQuantifier"
  quantifier: "Forall" | "Exists"
  names: Array<string>
  nameRanges?: Array<SourceRange> | undefined
  isTemporal?: boolean | undefined
  body: Expression
  location: SourceLocation
}

interface ChooseExpression {
  kind: "Choose"
  pattern: BoundPattern
  set: Expression | undefined
  body: Expression
  location: SourceLocation
}

interface SetEnumerationExpression {
  kind: "SetEnumeration"
  elements: Array<Expression>
  location: SourceLocation
}

interface SetFilterExpression {
  kind: "SetFilter"
  bound: Bound
  predicate: Expression
  location: SourceLocation
}

interface SetMapExpression {
  kind: "SetMap"
  expression: Expression
  bounds: Array<Bound>
  location: SourceLocation
}

interface TupleExpression {
  kind: "Tuple"
  elements: Array<Expression>
  location: SourceLocation
}

export interface FunctionConstructionExpression {
  kind: "FunctionConstruction"
  bounds: Array<Bound>
  body: Expression
  location: SourceLocation
  isRecursive?: boolean | undefined
  definition?: FunctionDefinition | undefined
}

interface FunctionSetExpression {
  kind: "FunctionSet"
  domain: Expression
  range: Expression
  location: SourceLocation
}

export interface RecordField {
  name: string
  value: Expression
  location: SourceLocation
}

interface RecordExpression {
  kind: "Record" | "RecordSet"
  fields: Array<RecordField>
  location: SourceLocation
}

export type ExceptPathStep =
  | { kind: "Field"; name: string }
  | { kind: "Index"; args: Array<Expression>; tupleRange: SourceRange }

interface ExceptUpdate {
  path: Array<ExceptPathStep>
  value: Expression
  range: SourceRange
}

interface ExceptExpression {
  kind: "Except"
  function: Expression
  updates: Array<ExceptUpdate>
  location: SourceLocation
}

interface ExceptAtExpression {
  kind: "ExceptAt"
  location: SourceLocation
}

interface EnabledVariableExpression {
  kind: "EnabledVariable"
  name: string
  substitution: Expression
  location: SourceLocation
}

interface FunctionApplicationExpression {
  kind: "FunctionApplication"
  function: Expression
  args: Array<Expression>
  location: SourceLocation
}

interface BracketExpression {
  kind: "Bracket"
  args: Array<Expression>
  location: SourceLocation
}

interface FieldAccessExpression {
  kind: "FieldAccess"
  record: Expression
  field: string
  location: SourceLocation
}

interface ProductExpression {
  kind: "Product"
  factors: Array<Expression>
  location: SourceLocation
}

interface TemporalExpression {
  kind: "Always" | "Eventually"
  expression: Expression
  location: SourceLocation
}

interface ActionExpression {
  kind: "BoxAction" | "AngleAction"
  action: Expression
  subscript: Expression
  location: SourceLocation
}

interface FairnessExpression {
  kind: "WeakFairness" | "StrongFairness"
  subscript: Expression
  action: Expression
  enabled?: Expression | undefined
  location: SourceLocation
}

export interface LabelExpression {
  kind: "Label"
  name: string
  params: Array<string>
  paramRanges?: Array<SourceRange> | undefined
  head?: SourceRange | undefined
  body: Expression
  location: SourceLocation
}

export type Selector =
  | { kind: "Name"; name: string; args: Array<Expression> }
  | { kind: "Operand"; operand: number | "<<" | ">>" }
  | { kind: "Bound"; args: Array<Expression> }
  | { kind: "At" }
  | { kind: "Colon" }

interface SubexpressionExpression {
  kind: "Subexpression"
  selectors: Array<Selector>
  selectorRanges?: Array<SourceRange> | undefined
  argumentRanges?: Array<SourceRange | undefined>
  location: SourceLocation
}

interface SelectionExpression {
  kind: "Selection"
  expression: Expression
  location: SourceLocation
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
  | SelectionExpression

export interface OperatorParam {
  name: string
  arity: number
  location?: SourceLocation | undefined
}

export interface OperatorDefinition {
  kind: "Operator"
  name: string
  sourceName?: string | undefined
  params: Array<OperatorParam>
  body: Expression
  bodyRange?: SourceRange | undefined
  head?: SourceRange | undefined
  isLocal: boolean
  isRecursive: boolean
  location: SourceLocation
  theoremRange?: SourceRange | undefined
}

export interface FunctionDefinition {
  kind: "Function"
  name: string
  sourceName?: string | undefined
  bounds: Array<Bound>
  body: Expression
  isLocal: boolean
  isRecursive: boolean
  isSelfReferential?: boolean | undefined
  location: SourceLocation
}

interface TheoremDefinition extends OperatorDefinition {
  statement: AssumeProve
}

interface LetSubstituteDefinition extends OperatorDefinition {
  isLetSubstitute: true
}

interface StandardAliasDefinition extends OperatorDefinition {
  standardDefinition: Definition
}

export type Definition =
  | OperatorDefinition
  | FunctionDefinition
  | TheoremDefinition
  | LetSubstituteDefinition
  | StandardAliasDefinition

export interface Declaration {
  name: string
  arity: number
  location: SourceLocation
}

export interface Assumption {
  name: string | undefined
  expression: Expression
  isAxiom: boolean
  location: SourceLocation
}

interface InstanceSubstitution {
  name: string
  nameRange: SourceRange
  expression: Expression
}

export interface Instance {
  kind: "Instance"
  name: string | undefined
  params: Array<OperatorParam>
  module: string
  substitutions: Array<InstanceSubstitution>
  isLocal: boolean
  location: SourceLocation
  instanceRange: SourceRange
  definitionRange?: SourceRange | undefined
  head?: SourceRange | undefined
}

export interface NewSymbol {
  kind: "NewSymbol"
  name: string
  arity: number
  level: "Constant" | "Variable" | "State" | "Action" | "Temporal"
  set: Expression | undefined
  nameRange?: SourceRange | undefined
  location: SourceLocation
}

interface AssumeProveLabel {
  name: string
  location: SourceLocation
}

export interface AssumeProve {
  kind: "AssumeProve"
  label?: AssumeProveLabel | undefined
  isBoxed?: boolean | undefined
  isProveBoxed?: boolean | undefined
  assumptions: Array<Expression | NewSymbol | AssumeProve>
  conclusion: Expression
  location: SourceLocation
}

export type Fact = Expression | { kind: "ModuleFact"; name: string; location: SourceLocation }

export interface UseOrHide {
  kind: "Use" | "Hide"
  isOnly: boolean
  facts: Array<Fact>
  defs: Array<Fact>
  keyword: SourceRange
  location: SourceLocation
}

export type Proof =
  | { kind: "Obvious" | "Omitted"; keyword: SourceRange; location: SourceLocation }
  | {
    kind: "By"
    isOnly: boolean
    facts: Array<Fact>
    defs: Array<Fact>
    keyword: SourceRange
    location: SourceLocation
  }
  | {
    kind: "Steps"
    level: number
    steps: Array<ProofStep>
    location: SourceLocation
  }

export interface DefineStep {
  kind: "Define"
  definitions: Array<Definition | Instance>
  location: SourceLocation
}

export type StepBody =
  | UseOrHide
  | Instance
  | DefineStep
  | { kind: "Have"; expression: Expression }
  | { kind: "Take"; names: Array<string>; nameRanges?: Array<SourceRange> | undefined; bounds: Array<Bound> }
  | { kind: "Witness"; expressions: Array<Expression> }
  | {
    kind: "Pick"
    names: Array<string>
    nameRanges?: Array<SourceRange> | undefined
    bounds: Array<Bound>
    body: Expression
  }
  | { kind: "Case"; expression: Expression }
  | { kind: "Assert"; isSuffices: boolean; statement: Expression | AssumeProve }
  | { kind: "Qed" }

export interface ProofStep {
  name: string | undefined
  token: string
  body: StepBody
  head: SourceRange
  statement: SourceRange
  proof: Proof | undefined
  location: SourceLocation
}

export interface Theorem {
  name: string | undefined
  statement: Expression | AssumeProve
  proof: Proof | undefined
  location: SourceLocation
}

export type ModuleUnit =
  | { kind: "Constants" | "Variables"; declarations: Array<Declaration>; location: SourceLocation }
  | { kind: "Recursive"; declarations: Array<Declaration>; location: SourceLocation }
  | { kind: "Definition"; definition: Definition }
  | { kind: "Instance"; instance: Instance }
  | { kind: "Assumption"; assumption: Assumption }
  | { kind: "Theorem"; theorem: Theorem }
  | { kind: "Use"; use: UseOrHide }
  | { kind: "Module"; module: Module }

export interface Module {
  name: string
  modules: Array<Module>
  extends: Array<string>
  extendsRanges: Array<SourceRange>
  constants: Array<Declaration>
  variables: Array<Declaration>
  definitions: Array<Definition>
  instances: Array<Instance>
  assumptions: Array<Assumption>
  location: SourceLocation
  theorems: Array<Theorem>
  uses: Array<UseOrHide>
  units: Array<ModuleUnit>
  hasRecursiveLet: boolean
  recordFields: Array<string>
}

export const hasSameSetAsPrevious = (bounds: Array<Bound>, index: number) =>
  index > 0 && bounds[index - 1].set === bounds[index].set

export const getArgumentName = (index: number) => `#${index}`
