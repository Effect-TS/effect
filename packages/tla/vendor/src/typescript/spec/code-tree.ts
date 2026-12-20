import {
  getModuleUnitLocation,
  getRecursiveNames,
  type Bound,
  type ExceptPathStep,
  type Expression,
  type Module,
  type ModuleUnit,
  type OperatorDefinition,
  type SourceLocation,
  type SourceRange,
} from "../../ast";
import { TlaUnsupportedError } from "../../errors";
import { tokenize, type Token } from "../../lexer";
import { INFIX_OPERATORS, parenthesizedRanges, parse } from "../../parser";
import { formatString } from "../../printer";
import { TokenLocation, TokenRange } from "../../source-location";
import {
  createLazyArrayProxy,
  createLazyStoredShell,
  EMPTY_LAZY_PARAMS,
  markPureConstantLazyDefinition,
  registerLazyDefinitionList,
  type LazyBodies,
  type LazyStoredCode,
  type TreeNameIndex,
} from "../../lazy-body";
import { getParsedTexts } from "../../tlc/order";
import {
  CODE_KINDS,
  type CodeNode,
  type CodeStore,
  createCodeStoreFromRows,
  getBlankIndent,
  getCodeStore,
  getIndent,
  getInnerIndent,
  getPlacementId,
  isParenthesizedId,
  PLACEMENT_COUNT,
  Shapes,
} from "./code-store";

class Placement implements SourceLocation {
  readonly line = 0;
  readonly column = 0;
  readonly id: number;
  readonly indent: number;
  readonly isParenthesized: boolean;
  readonly innerIndent: number;
  readonly blankIndent: number;

  constructor(
    id: number,
    indent: number,
    isParenthesized: boolean,
    innerIndent: number,
    blankIndent: number,
  ) {
    this.id = id;
    this.indent = indent;
    this.isParenthesized = isParenthesized;
    this.innerIndent = innerIndent;
    this.blankIndent = blankIndent;
  }
}

const NO_GAP = -2;
const SPACE = -1;

const PLACEMENTS = Array.from(
  { length: PLACEMENT_COUNT },
  (_value, id) =>
    new Placement(id, getIndent(id), isParenthesizedId(id), getInnerIndent(id), getBlankIndent(id)),
);

const INLINE = PLACEMENTS[getPlacementId(SPACE, false, SPACE, -1)];

const getPlacement = (location: SourceLocation) =>
  location instanceof Placement ? location : INLINE;

const ref = (text: string): Expression => ({
  kind: "Identifier",
  name: text,
  location: INLINE,
});

const dot = (record: Operand, field: string): Expression => ({
  kind: "FieldAccess",
  record: toExpression(record),
  field,
  location: INLINE,
});

type Operand = Expression | string;

const toExpression = (operand: Operand): Expression => {
  if (typeof operand !== "string") return operand;
  const fields = operand.split(".");
  return fields.slice(1).reduce<Expression>((record, field) => dot(record, field), ref(fields[0]));
};

const string = (value: string): Expression => ({
  kind: "String",
  value,
  location: INLINE,
});

const PREFIX_WORDS = new Set(["DOMAIN", "SUBSET", "UNION", "ENABLED", "UNCHANGED"]);

const apply = (operator: string, args: readonly Operand[]): Expression => {
  const operands = args.map(toExpression);
  if (operands.length === 2 && INFIX_OPERATORS.has(operator)) {
    return { kind: "Apply", operator, spelling: undefined, args: operands, location: INLINE };
  }
  return operands.length === 1 &&
    (operator === "-." || operator === "~" || PREFIX_WORDS.has(operator))
    ? { kind: "Apply", operator, args: operands, location: INLINE }
    : { kind: "Apply", operator, args: operands, argumentsRange: undefined, location: INLINE };
};

const tuple = (elements: readonly Operand[]): Expression => ({
  kind: "Tuple",
  elements: elements.map(toExpression),
  location: INLINE,
});

const subscript = (value: Operand, args: readonly Operand[]): Expression => ({
  kind: "FunctionApplication",
  function: toExpression(value),
  args: args.map(toExpression),
  location: INLINE,
});

const ifThen = (condition: Operand, consequent: Operand, alternative: Operand): Expression => ({
  kind: "If",
  condition: toExpression(condition),
  consequent: toExpression(consequent),
  alternative: toExpression(alternative),
  location: INLINE,
});

const letIn = (definitions: OperatorDefinition[], body: Operand): Expression => ({
  kind: "Let",
  definitions,
  body: toExpression(body),
  location: INLINE,
});

const boundIn = (variable: string, values: Operand): Bound => ({
  pattern: { kind: "Name", name: variable, ranges: undefined },
  set: toExpression(values),
});

const functionOf = (bounds: Bound[], body: Operand): Expression => ({
  kind: "FunctionConstruction",
  bounds,
  body: toExpression(body),
  location: INLINE,
});

const setOf = (elements: readonly Operand[]): Expression => ({
  kind: "SetEnumeration",
  elements: elements.map(toExpression),
  location: INLINE,
});

const recordOf = (fields: readonly (readonly [string, Operand])[]): Expression => ({
  kind: "Record",
  fields: fields.map((field) => ({
    name: field[0],
    value: toExpression(field[1]),
    location: INLINE,
  })),
  location: INLINE,
});

const UNPLACED_RANGE: SourceRange = {
  module: "",
  start: { line: 0, column: 0 },
  end: { line: 0, column: 0 },
};

const pathTo = (step: string | readonly Operand[]): ExceptPathStep =>
  typeof step === "string"
    ? { kind: "Field", name: step }
    : { kind: "Index", args: step.map(toExpression), tupleRange: UNPLACED_RANGE };

const except = (
  value: Operand,
  updates: readonly (readonly [readonly ExceptPathStep[], Operand])[],
): Expression => ({
  kind: "Except",
  function: toExpression(value),
  updates: updates.map((update) => ({
    path: [...update[0]],
    value: toExpression(update[1]),
    range: UNPLACED_RANGE,
  })),
  location: INLINE,
});

const exceptAt = (): Expression => ({ kind: "ExceptAt", location: INLINE });

const caseOf = (
  arms: readonly (readonly [Operand, Operand, SourceRange?])[],
  other?: Operand,
): Expression => {
  const caseArms = arms.map((arm) => ({
    condition: toExpression(arm[0]),
    body: toExpression(arm[1]),
    range: arm[2],
  }));
  return other === undefined
    ? { kind: "Case", arms: caseArms, other: undefined, location: INLINE }
    : {
        kind: "Case",
        arms: caseArms,
        other: toExpression(other),
        otherRange: undefined,
        location: INLINE,
      };
};

const exists = (bounds: Bound[], body: Operand): Expression => ({
  kind: "Exists",
  bounds,
  body: toExpression(body),
  location: INLINE,
});

const defineOperator = (
  operatorName: string,
  params: readonly string[],
  body: Operand,
): OperatorDefinition => ({
  kind: "Operator",
  name: operatorName,
  params: params.map((param) => ({ name: param, arity: 0, location: INLINE })),
  head: undefined,
  body: toExpression(body),
  bodyRange: undefined,
  isLocal: false,
  isRecursive: false,
  location: INLINE,
});

export const materializeCode = (store: CodeStore, node: CodeNode): Expression => {
  const get = (position: number) => materializeCode(store, store.getOperand(node, position));
  const count = store.counts[node];
  const getAll = (start: number, end: number) =>
    Array.from({ length: end - start }, (_value, position) => get(start + position));
  const getBounds = () =>
    Array.from({ length: count - 1 }, (_value, position) => {
      const bound = store.getOperand(node, position);
      return boundIn(store.getName(bound), materializeCode(store, store.getOperand(bound, 0)));
    });
  const getTree = (): Expression => {
    switch (store.kinds[node]) {
      case CODE_KINDS.Number: {
        const text = store.getName(node);
        return { kind: "Number", value: Number(text), text, location: INLINE };
      }
      case CODE_KINDS.String:
        return string(store.getName(node));
      case CODE_KINDS.Identifier:
        return ref(store.getName(node));
      case CODE_KINDS.ExceptAt:
        return exceptAt();
      case CODE_KINDS.Apply:
        return apply(store.getName(node), getAll(0, count));
      case CODE_KINDS.If:
        return ifThen(get(0), get(1), get(2));
      case CODE_KINDS.Case: {
        const hasOther = store.names[node] === 1;
        const arms = (count - (hasOther ? 1 : 0)) / 2;
        return caseOf(
          Array.from({ length: arms }, (_value, arm) => [get(2 * arm), get(2 * arm + 1)] as const),
          hasOther ? get(count - 1) : undefined,
        );
      }
      case CODE_KINDS.Let:
        return letIn(
          Array.from({ length: count - 1 }, (_value, position) =>
            materializeDefinition(store, store.getOperand(node, position)),
          ),
          get(count - 1),
        );
      case CODE_KINDS.Tuple:
        return tuple(getAll(0, count));
      case CODE_KINDS.Units: {
        const text = store.getName(node);
        return tuple(
          Array.from({ length: text.length }, (_value, position): Expression => {
            const unit = String(text.charCodeAt(position));
            return { kind: "Number", value: Number(unit), text: unit, location: INLINE };
          }),
        );
      }
      case CODE_KINDS.SetEnumeration:
        return setOf(getAll(0, count));
      case CODE_KINDS.Record:
        return recordOf(
          Array.from({ length: count }, (_value, position) => {
            const field = store.getOperand(node, position);
            return [
              store.getName(field),
              materializeCode(store, store.getOperand(field, 0)),
            ] as const;
          }),
        );
      case CODE_KINDS.Except:
        return except(
          get(0),
          Array.from({ length: count - 1 }, (_value, position) => {
            const update = store.getOperand(node, position + 1);
            const steps = store.counts[update] - 1;
            return [
              Array.from({ length: steps }, (_step, index) => {
                const step = store.getOperand(update, index);
                return store.kinds[step] === CODE_KINDS.FieldStep
                  ? pathTo(store.getName(step))
                  : pathTo(
                      Array.from({ length: store.counts[step] }, (_argument, argument) =>
                        materializeCode(store, store.getOperand(step, argument)),
                      ),
                    );
              }),
              materializeCode(store, store.getOperand(update, steps)),
            ] as const;
          }),
        );
      case CODE_KINDS.FunctionApplication:
        return subscript(get(0), getAll(1, count));
      case CODE_KINDS.FieldAccess:
        return dot(get(0), store.getName(node));
      case CODE_KINDS.FunctionConstruction:
        return functionOf(getBounds(), get(count - 1));
      case CODE_KINDS.Exists:
        return exists(getBounds(), get(count - 1));
      default:
        throw new TlaUnsupportedError(`tla-ts can't build a node of kind ${store.kinds[node]}`);
    }
  };
  const tree = getTree();
  tree.location = PLACEMENTS[store.placements[node]];
  return tree;
};

export const materializeDefinition = (store: CodeStore, node: CodeNode): OperatorDefinition => {
  const count = store.counts[node];
  const definition = defineOperator(
    store.getName(node),
    Array.from({ length: count - 1 }, (_value, position) =>
      store.getName(store.getOperand(node, position)),
    ),
    materializeCode(store, store.getOperand(node, count - 1)),
  );
  definition.location = PLACEMENTS[store.placements[node]];
  return definition;
};

export interface CodeDefinition {
  name: string;
  arity: number;
  tree?: OperatorDefinition;
  code?: CodeNode;
  text?: string;
}

interface GrowingPositions {
  module: string;
  lines: Int32Array;
  columns: Int32Array;
  endColumns: Int32Array;
}

const ASCII_STRINGS = Array.from({ length: 256 }, (_value, code) => String(code));

const grow = (items: Int32Array) => {
  const grown = new Int32Array(items.length * 2);
  grown.set(items);
  return grown;
};

const TOK_LPAREN = 0;
const TOK_RPAREN = 1;
const TOK_COMMA = 2;
const TOK_EQEQ = 3;
const TOK_AT = 4;
const TOK_MINUS = 5;
const TOK_TILDE = 6;
const TOK_LET = 7;
const TOK_IN = 8;
const TOK_IF = 9;
const TOK_THEN = 10;
const TOK_ELSE = 11;
const TOK_CASE = 12;
const TOK_BOX = 13;
const TOK_ARROW = 14;
const TOK_OTHER = 15;
const TOK_LTUPLE = 16;
const TOK_RTUPLE = 17;
const TOK_LBRACE = 18;
const TOK_RBRACE = 19;
const TOK_LBRACKET = 20;
const TOK_RBRACKET = 21;
const TOK_MAPSTO = 22;
const TOK_EXCEPT = 23;
const TOK_BANG = 24;
const TOK_DOT = 25;
const TOK_EQ = 26;
const TOK_EXISTS = 27;
const TOK_COLON = 28;
const TOK_IN_SET = 29;
const TOK_STORE_BASE = 32;
const BIT_LPAREN = 1 << TOK_LPAREN;
const BIT_RPAREN = 1 << TOK_RPAREN;
const BIT_COMMA = 1 << TOK_COMMA;
const BIT_EQEQ = 1 << TOK_EQEQ;
const BIT_THEN = 1 << TOK_THEN;
const BIT_ELSE = 1 << TOK_ELSE;
const BIT_ARROW = 1 << TOK_ARROW;
const BIT_OTHER = 1 << TOK_OTHER;
const BIT_RTUPLE = 1 << TOK_RTUPLE;
const BIT_RBRACE = 1 << TOK_RBRACE;
const BIT_LBRACKET = 1 << TOK_LBRACKET;
const BIT_RBRACKET = 1 << TOK_RBRACKET;
const BIT_MAPSTO = 1 << TOK_MAPSTO;
const BIT_EXCEPT = 1 << TOK_EXCEPT;
const BIT_BANG = 1 << TOK_BANG;
const BIT_DOT = 1 << TOK_DOT;
const BIT_EQ = 1 << TOK_EQ;
const BIT_COLON = 1 << TOK_COLON;
const BIT_IN_SET = 1 << TOK_IN_SET;

class Layout {
  readonly positions: GrowingPositions;
  readonly texts: string[] = [];
  readonly isLocating: boolean;
  readonly isSkippingTexts: boolean;
  placements: Int32Array;
  readonly uniqueTexts: string[] | undefined;
  readonly stringTokens: number[] = [];
  readonly stringValues: string[] = [];
  readonly recordFields: string[] = [];
  readonly blankLines: number[] = [];
  readonly blankIndents: number[] = [];
  tokenCount = 0;
  line = 1;
  column = 1;
  length = 0;
  cursor = -1;

  constructor(
    module: string,
    isLocating: boolean,
    replayed?: GrowingPositions,
    hasUniqueTexts = false,
    initialCapacity = 1024,
    isSkippingTexts = false,
  ) {
    this.positions = replayed ?? {
      module,
      lines: new Int32Array(initialCapacity),
      columns: new Int32Array(initialCapacity),
      endColumns: new Int32Array(initialCapacity),
    };
    this.isLocating = isLocating;
    this.isSkippingTexts = isSkippingTexts;
    this.placements = new Int32Array(
      isLocating && replayed === undefined && !hasUniqueTexts && !isSkippingTexts
        ? initialCapacity
        : 0,
    );
    this.uniqueTexts = hasUniqueTexts ? [] : undefined;
  }

  replayFrom(token: number) {
    this.cursor = token;
    this.line = this.positions.lines[token - 1];
    this.column = this.positions.endColumns[token - 1] + 1;
  }

  private growPositions() {
    const positions = this.positions;
    positions.lines = grow(positions.lines);
    positions.columns = grow(positions.columns);
    positions.endColumns = grow(positions.endColumns);
    if (this.placements.length > 0) this.placements = grow(this.placements);
  }

  write(text: string, gap: number) {
    if (this.cursor >= 0) {
      const replayed = this.cursor++;
      const positions = this.positions;
      this.line = positions.lines[replayed];
      this.column = positions.endColumns[replayed] + 1;
      return replayed;
    }
    const index = this.tokenCount;
    const positions = this.positions;
    if (index === positions.lines.length) this.growPositions();
    const textLength = text.length;
    let column = this.column;
    if (gap === SPACE) {
      column += 1;
      this.length += 1 + textLength;
    } else if (gap >= 0) {
      this.line += 1;
      column = gap + 1;
      this.length += gap + 1 + textLength;
    } else {
      this.length += textLength;
    }
    positions.lines[index] = this.line;
    positions.columns[index] = column;
    positions.endColumns[index] = column + textLength - 1;
    this.tokenCount = index + 1;
    if (!this.isSkippingTexts) {
      if (this.uniqueTexts !== undefined) this.uniqueTexts.push(text);
      else this.texts.push(text);
    }
    this.column = column + textLength;
    return index;
  }

  writeBlankLine(indent: number) {
    this.line += 1;
    this.length += indent + 1;
    if (!this.isSkippingTexts) {
      this.blankLines.push(this.line);
      this.blankIndents.push(indent);
    }
  }

  getCount() {
    return this.cursor >= 0 ? this.cursor : this.tokenCount;
  }

  getRange(start: number, end: number) {
    return new TokenRange(this.positions.module, this.positions, start, end);
  }

  getLocation(token: number, start: number, end: number) {
    const positions = this.positions;
    const location = new TokenLocation(positions.lines[token], positions.columns[token], positions);
    location.setRange(start, end);
    return location;
  }

  locate(node: { location: SourceLocation }, token: number, start: number) {
    if (!this.isLocating) return;
    this.placements[token] = getPlacement(node.location).id;
    node.location = this.getLocation(token, start, this.getCount() - 1);
  }

  getLocatedPlacement(location: SourceLocation) {
    const positions = this.positions;
    let low = 0;
    let high = this.texts.length - 1;
    while (low < high) {
      const middle = (low + high) >> 1;
      const isBefore =
        positions.lines[middle] < location.line ||
        (positions.lines[middle] === location.line && positions.columns[middle] < location.column);
      if (isBefore) low = middle + 1;
      else high = middle;
    }
    return PLACEMENTS[this.placements[low]];
  }

  print(start: number, end: number, line: number) {
    const positions = this.positions;
    const parts: string[] = [];
    let blank = 0;
    while (blank < this.blankLines.length && this.blankLines[blank] <= line) blank += 1;
    let previousLine = line;
    let previousEnd = 0;
    for (let index = start; index < end; index++) {
      if (positions.lines[index] > previousLine) {
        while (blank < this.blankLines.length && this.blankLines[blank] < positions.lines[index]) {
          parts.push(`\n${" ".repeat(this.blankIndents[blank])}`);
          blank += 1;
        }
        parts.push(`\n${" ".repeat(positions.columns[index] - 1)}`);
      } else if (positions.columns[index] > previousEnd + 1) parts.push(" ");
      parts.push(this.texts[index]);
      previousLine = positions.lines[index];
      previousEnd = positions.endColumns[index];
    }
    return parts.join("");
  }
}

const copyLocated = (expression: Expression, layout: Layout): Expression => {
  const copy = (item: Expression) => copyLocated(item, layout);
  const copyBounds = (bounds: readonly Bound[]) =>
    bounds.map((item) => ({ pattern: { ...item.pattern }, set: copy(item.set) }));
  const getCopy = (): Expression => {
    switch (expression.kind) {
      case "Apply":
        return apply(expression.operator, expression.args.map(copy));
      case "Tuple":
        return tuple(expression.elements.map(copy));
      case "SetEnumeration":
        return setOf(expression.elements.map(copy));
      case "If":
        return ifThen(
          copy(expression.condition),
          copy(expression.consequent),
          copy(expression.alternative),
        );
      case "Case":
        return caseOf(
          expression.arms.map((arm) => [copy(arm.condition), copy(arm.body), arm.range] as const),
          expression.other === undefined ? undefined : copy(expression.other),
        );
      case "Let":
        return letIn(
          expression.definitions.map((definition) => {
            if (definition.kind !== "Operator")
              throw new TlaUnsupportedError(
                "tla-ts can't lay out a LET of a function's definition",
              );
            const definitionCopy = defineOperator(
              definition.name,
              definition.params.map((param) => param.name),
              copy(definition.body),
            );
            definitionCopy.location = layout.getLocatedPlacement(definition.location);
            return definitionCopy;
          }),
          copy(expression.body),
        );
      case "Record":
        return recordOf(expression.fields.map((field) => [field.name, copy(field.value)] as const));
      case "Except":
        return except(
          copy(expression.function),
          expression.updates.map(
            (update) =>
              [
                update.path.map((step) =>
                  step.kind === "Field" ? pathTo(step.name) : pathTo(step.args.map(copy)),
                ),
                copy(update.value),
              ] as const,
          ),
        );
      case "FunctionApplication":
        return subscript(copy(expression.function), expression.args.map(copy));
      case "FieldAccess":
        return dot(copy(expression.record), expression.field);
      case "FunctionConstruction":
        return functionOf(copyBounds(expression.bounds), copy(expression.body));
      case "Exists":
        return exists(copyBounds(expression.bounds), copy(expression.body));
      case "Number":
        return { kind: "Number", value: expression.value, text: expression.text, location: INLINE };
      case "String":
        return string(expression.value);
      case "Identifier":
        return ref(expression.name);
      case "ExceptAt":
        return exceptAt();
      default:
        throw new TlaUnsupportedError(
          `tla-ts can't lay out a ${expression.kind} expression of code`,
        );
    }
  };
  const copied = getCopy();
  copied.location = layout.getLocatedPlacement(expression.location);
  return copied;
};

const writeExpression = (input: Expression, gap: number, layout: Layout): Expression => {
  const expression =
    layout.isLocating && !(input.location instanceof Placement)
      ? copyLocated(input, layout)
      : input;
  const placement = getPlacement(expression.location);
  const first = placement.indent === SPACE ? gap : placement.indent;
  if (placement.blankIndent >= 0) layout.writeBlankLine(placement.blankIndent);
  if (placement.isParenthesized) {
    const open = layout.write("(", first);
    writeTokens(expression, NO_GAP, layout);
    const close = layout.write(")", NO_GAP);
    if (layout.isLocating) parenthesizedRanges.set(expression, layout.getRange(open, close));
    return expression;
  }
  writeTokens(expression, first, layout);
  return expression;
};

const writeList = (items: Expression[], layout: Layout) => {
  for (let position = 0; position < items.length; position++) {
    if (position > 0) layout.write(",", NO_GAP);
    items[position] = writeExpression(items[position], position === 0 ? NO_GAP : SPACE, layout);
  }
};

const writeBounds = (bounds: Bound[], layout: Layout, gap: number) => {
  for (let position = 0; position < bounds.length; position++) {
    const item = bounds[position];

    if (position > 0) layout.write(",", NO_GAP);
    const pattern = item.pattern;
    if (pattern.kind === "Name") {
      const name = layout.write(pattern.name, position === 0 ? gap : SPACE);
      if (layout.isLocating) pattern.ranges = [layout.getRange(name, name)];
    } else {
      layout.write("<<", position === 0 ? gap : SPACE);
      const names = pattern.names.map((patternName, namePosition) => {
        if (namePosition > 0) layout.write(",", NO_GAP);
        return layout.write(patternName, namePosition === 0 ? NO_GAP : SPACE);
      });
      if (layout.isLocating) pattern.ranges = names.map((name) => layout.getRange(name, name));
      layout.write(">>", NO_GAP);
    }
    layout.write("\\in", SPACE);
    item.set = writeExpression(item.set, SPACE, layout);
  }
};

const writeTokens = (expression: Expression, gap: number, layout: Layout): void => {
  const start = layout.getCount();
  switch (expression.kind) {
    case "Number": {
      const token = layout.write(expression.text ?? String(expression.value), gap);
      layout.locate(expression, token, token);
      return;
    }
    case "String": {
      const token = layout.write(formatString(expression.value), gap);
      if (layout.isLocating) {
        layout.stringTokens.push(token);
        layout.stringValues.push(expression.value);
      }
      layout.locate(expression, token, token);
      return;
    }
    case "Identifier":
    case "ExceptAt": {
      const token = layout.write(expression.kind === "Identifier" ? expression.name : "@", gap);
      layout.locate(expression, token, token);
      return;
    }
    case "Apply": {
      const args = expression.args;
      if (args.length === 2 && INFIX_OPERATORS.has(expression.operator)) {
        args[0] = writeExpression(args[0], gap, layout);
        const operator = layout.write(expression.operator, SPACE);
        args[1] = writeExpression(args[1], SPACE, layout);
        layout.locate(expression, operator, start);
        return;
      }
      if (args.length === 1 && (expression.operator === "-." || expression.operator === "~")) {
        const operator = layout.write(expression.operator === "-." ? "-" : "~", gap);
        args[0] = writeExpression(args[0], NO_GAP, layout);
        layout.locate(expression, operator, operator);
        return;
      }
      if (args.length === 1 && PREFIX_WORDS.has(expression.operator)) {
        const operator = layout.write(expression.operator, gap);
        args[0] = writeExpression(args[0], SPACE, layout);
        layout.locate(expression, operator, operator);
        return;
      }
      const name = layout.write(expression.operator, gap);
      const open = layout.write("(", NO_GAP);
      writeList(args, layout);
      const close = layout.write(")", NO_GAP);
      if (layout.isLocating) expression.argumentsRange = layout.getRange(open, close);
      layout.locate(expression, name, name);
      return;
    }
    case "If": {
      const keyword = layout.write("IF", gap);
      expression.condition = writeExpression(expression.condition, SPACE, layout);
      layout.write("THEN", SPACE);
      expression.consequent = writeExpression(expression.consequent, SPACE, layout);
      layout.write("ELSE", SPACE);
      expression.alternative = writeExpression(expression.alternative, SPACE, layout);
      layout.locate(expression, keyword, keyword);
      return;
    }
    case "Case": {
      const innerIndent = getPlacement(expression.location).innerIndent;
      const keyword = layout.write("CASE", gap);
      for (const [position, arm] of expression.arms.entries()) {
        if (position > 0) layout.write("[]", innerIndent);
        const armStart = layout.getCount();
        arm.condition = writeExpression(arm.condition, SPACE, layout);
        layout.write("->", SPACE);
        arm.body = writeExpression(arm.body, SPACE, layout);
        if (layout.isLocating) arm.range = layout.getRange(armStart, layout.getCount() - 1);
      }
      if (expression.other !== undefined) {
        layout.write("[]", innerIndent);
        const other = layout.write("OTHER", SPACE);
        layout.write("->", SPACE);
        expression.other = writeExpression(expression.other, SPACE, layout);
        if (layout.isLocating) {
          expression.otherRange = layout.getRange(other, layout.getCount() - 1);
        }
      }
      layout.locate(expression, keyword, keyword);
      return;
    }
    case "Let": {
      const keyword = layout.write("LET", gap);
      for (const definition of expression.definitions) {
        if (definition.kind !== "Operator") {
          throw new TlaUnsupportedError("tla-ts can't print a LET of a function's definition");
        }
        writeDefinition(definition, SPACE, layout);
      }
      layout.write("IN", getPlacement(expression.location).innerIndent);
      expression.body = writeExpression(expression.body, SPACE, layout);
      layout.locate(expression, keyword, keyword);
      return;
    }
    case "Tuple":
    case "SetEnumeration": {
      const isTuple = expression.kind === "Tuple";
      const open = layout.write(isTuple ? "<<" : "{", gap);
      writeList(expression.elements, layout);
      layout.write(isTuple ? ">>" : "}", NO_GAP);
      layout.locate(expression, open, open);
      return;
    }
    case "Record": {
      const open = layout.write("[", gap);
      for (const [position, field] of expression.fields.entries()) {
        if (position > 0) layout.write(",", NO_GAP);
        const name = layout.write(field.name, position === 0 ? NO_GAP : SPACE);
        layout.recordFields.push(field.name);
        layout.locate(field, name, name);
        layout.write("|->", SPACE);
        field.value = writeExpression(field.value, SPACE, layout);
      }
      layout.write("]", NO_GAP);
      layout.locate(expression, open, open);
      return;
    }
    case "Except": {
      const open = layout.write("[", gap);
      expression.function = writeExpression(expression.function, NO_GAP, layout);
      layout.write("EXCEPT", SPACE);
      for (const [position, update] of expression.updates.entries()) {
        if (position > 0) layout.write(",", NO_GAP);
        const heirStarts = [layout.write("!", SPACE)];
        for (const step of update.path) {
          if (step.kind === "Field") {
            heirStarts.push(layout.write(".", NO_GAP));
            layout.write(step.name, NO_GAP);
            continue;
          }
          heirStarts.push(layout.write("[", NO_GAP));
          writeList(step.args, layout);
          layout.write("]", NO_GAP);
        }
        const equals = layout.write("=", SPACE);
        heirStarts.push(equals, equals + 1);
        update.value = writeExpression(update.value, SPACE, layout);
        heirStarts.push(layout.getCount());
        if (!layout.isLocating) continue;
        const getHeirRange = (index: number) =>
          layout.getRange(heirStarts[index], heirStarts[index + 1] - 1);
        for (const [index, step] of update.path.entries()) {
          // SANY's Generator locates the $Tuple of component i at heir 2i + 1 of its ExceptSpec.
          if (step.kind === "Index") {
            step.tupleRange = getHeirRange(
              2 * index + 1 < heirStarts.length - 1 ? 2 * index + 1 : index + 1,
            );
          }
        }
        update.range = layout.getRange(heirStarts[0], layout.getCount() - 1);
      }
      layout.write("]", NO_GAP);
      layout.locate(expression, open, open);
      return;
    }
    case "FunctionApplication": {
      expression.function = writeExpression(expression.function, gap, layout);
      const open = layout.write("[", NO_GAP);
      writeList(expression.args, layout);
      layout.write("]", NO_GAP);
      layout.locate(expression, open, start);
      return;
    }
    case "FieldAccess": {
      expression.record = writeExpression(expression.record, gap, layout);
      const innerDot = layout.write(".", NO_GAP);
      layout.write(expression.field, NO_GAP);
      layout.locate(expression, innerDot, start);
      return;
    }
    case "FunctionConstruction": {
      const open = layout.write("[", gap);
      writeBounds(expression.bounds, layout, NO_GAP);
      layout.write("|->", SPACE);
      expression.body = writeExpression(expression.body, SPACE, layout);
      layout.write("]", NO_GAP);
      layout.locate(expression, open, open);
      return;
    }
    case "Exists": {
      const keyword = layout.write("\\E", gap);
      writeBounds(expression.bounds, layout, SPACE);
      layout.write(":", SPACE);
      expression.body = writeExpression(expression.body, SPACE, layout);
      layout.locate(expression, keyword, keyword);
      return;
    }
    default:
      throw new TlaUnsupportedError(`tla-ts can't print a ${expression.kind} expression of code`);
  }
};

const writeDefinition = (definition: OperatorDefinition, gap: number, layout: Layout) => {
  const placement = getPlacement(definition.location);
  const name = layout.write(definition.name, placement.indent === SPACE ? gap : placement.indent);
  const params = definition.params.map((param, position) => {
    layout.write(position === 0 ? "(" : ",", NO_GAP);
    return layout.write(param.name, position === 0 ? NO_GAP : SPACE);
  });
  if (params.length > 0) layout.write(")", NO_GAP);
  const head = layout.getCount() - 1;
  layout.write("==", SPACE);
  const bodyStart = layout.getCount();
  definition.body = writeExpression(definition.body, SPACE, layout);
  if (!layout.isLocating) return;
  for (const [position, param] of definition.params.entries()) {
    param.location = layout.getLocation(params[position], params[position], params[position]);
  }
  definition.head = layout.getRange(name, head);
  definition.bodyRange = layout.getRange(bodyStart, layout.getCount() - 1);
  layout.locate(definition, name, name);
};

interface StoredLet {
  kind: "Let";
  node: CodeNode;
  open: number;
  keyword: number;
  definitions: OperatorDefinition[];
}

interface StoredIf {
  kind: "If";
  node: CodeNode;
  open: number;
  keyword: number;
  condition: Expression;
  consequent: Expression;
}

const closeStored = (expression: Expression, open: number, layout: Layout) => {
  if (open >= 0) {
    const close = layout.write(")", NO_GAP);
    parenthesizedRanges.set(expression, layout.getRange(open, close));
  }
  return expression;
};

const writeStoredExpression = (
  store: CodeStore,
  root: CodeNode,
  rootGap: number,
  layout: Layout,
): Expression => {
  let spines: (StoredLet | StoredIf)[] | undefined;
  let node = root;
  let gap = rootGap;
  let expression: Expression | undefined;
  while (expression === undefined) {
    const placement = PLACEMENTS[store.placements[node]];
    const first = placement.indent === SPACE ? gap : placement.indent;
    if (placement.blankIndent >= 0) layout.writeBlankLine(placement.blankIndent);
    const open = placement.isParenthesized ? layout.write("(", first) : -1;
    const tokensGap = placement.isParenthesized ? NO_GAP : first;
    const kind = store.kinds[node];
    if (kind === CODE_KINDS.Let) {
      const keyword = layout.write("LET", tokensGap);
      const count = store.counts[node];
      const defCount = count - 1;
      const definitions: OperatorDefinition[] = [];
      definitions.length = defCount;
      const letFirst = store.firsts[node];
      for (let index = 0; index < defCount; index++) {
        definitions[index] = writeStoredDefinition(
          store,
          store.operands[letFirst + index],
          SPACE,
          layout,
        );
      }
      layout.write("IN", placement.innerIndent);
      spines ??= [];
      spines.push({ kind: "Let", node, open, keyword, definitions });
      node = store.operands[letFirst + defCount];
      gap = SPACE;
    } else if (kind === CODE_KINDS.If) {
      const keyword = layout.write("IF", tokensGap);
      const ifFirst = store.firsts[node];
      const condition = writeStoredExpression(store, store.operands[ifFirst], SPACE, layout);
      layout.write("THEN", SPACE);
      const consequent = writeStoredExpression(store, store.operands[ifFirst + 1], SPACE, layout);
      layout.write("ELSE", SPACE);
      spines ??= [];
      spines.push({ kind: "If", node, open, keyword, condition, consequent });
      node = store.operands[ifFirst + 2];
      gap = SPACE;
    } else {
      expression = closeStored(writeStoredTokens(store, node, tokensGap, layout), open, layout);
    }
  }
  if (spines === undefined) return expression;
  for (let index = spines.length - 1; index >= 0; index--) {
    const spine = spines[index];
    const made: Expression =
      spine.kind === "Let"
        ? { kind: "Let", definitions: spine.definitions, body: expression, location: INLINE }
        : {
            kind: "If",
            condition: spine.condition,
            consequent: spine.consequent,
            alternative: expression,
            location: INLINE,
          };
    locateStored(made, store.placements[spine.node], spine.keyword, spine.keyword, layout);
    expression = closeStored(made, spine.open, layout);
  }
  return expression;
};

const writeStoredList = (store: CodeStore, start: number, end: number, layout: Layout) => {
  const length = end - start;
  const items: Expression[] = [];
  items.length = length;
  for (let index = 0; index < length; index++) {
    if (index > 0) layout.write(",", NO_GAP);
    items[index] = writeStoredExpression(
      store,
      store.operands[start + index],
      index === 0 ? NO_GAP : SPACE,
      layout,
    );
  }
  return items;
};

const writeStoredBounds = (
  store: CodeStore,
  start: number,
  end: number,
  layout: Layout,
  gap: number,
) => {
  const length = end - start;
  const bounds: Bound[] = [];
  bounds.length = length;
  for (let index = 0; index < length; index++) {
    if (index > 0) layout.write(",", NO_GAP);
    const bound = store.operands[start + index];
    const boundName = store.texts[store.names[bound]];
    const name = layout.write(boundName, index === 0 ? gap : SPACE);
    layout.write("\\in", SPACE);
    const set = writeStoredExpression(store, store.operands[store.firsts[bound]], SPACE, layout);
    bounds[index] = {
      pattern: { kind: "Name", name: boundName, ranges: [layout.getRange(name, name)] },
      set,
    };
  }
  return bounds;
};

const locateStored = <Located extends { location: SourceLocation }>(
  node: Located,
  placement: number,
  token: number,
  start: number,
  layout: Layout,
): Located => {
  if (layout.placements.length > 0) layout.placements[token] = placement;
  node.location = layout.getLocation(token, start, layout.getCount() - 1);
  return node;
};

const writeStoredTokens = (
  store: CodeStore,
  node: CodeNode,
  gap: number,
  layout: Layout,
): Expression => {
  const start = layout.getCount();
  const placement = store.placements[node];
  const first = store.firsts[node];
  const count = store.counts[node];
  switch (store.kinds[node]) {
    case CODE_KINDS.Number: {
      const text = store.texts[store.names[node]];
      const token = layout.write(text, gap);
      return locateStored(
        { kind: "Number", value: Number(text), text, location: INLINE },
        placement,
        token,
        token,
        layout,
      );
    }
    case CODE_KINDS.String: {
      const value = store.texts[store.names[node]];
      const token = layout.write(formatString(value), gap);
      if (!layout.isSkippingTexts) {
        layout.stringTokens.push(token);
        layout.stringValues.push(value);
      }
      return locateStored(
        { kind: "String", value, location: INLINE },
        placement,
        token,
        token,
        layout,
      );
    }
    case CODE_KINDS.Identifier: {
      const name = store.texts[store.names[node]];
      const token = layout.write(name, gap);
      return locateStored(
        { kind: "Identifier", name, location: INLINE },
        placement,
        token,
        start,
        layout,
      );
    }
    case CODE_KINDS.ExceptAt:
      return locateStored(
        { kind: "ExceptAt", location: INLINE },
        placement,
        layout.write("@", gap),
        start,
        layout,
      );
    case CODE_KINDS.Apply: {
      const operator = store.texts[store.names[node]];
      if (count === 2 && INFIX_OPERATORS.has(operator)) {
        const left = writeStoredExpression(store, store.operands[first], gap, layout);
        const token = layout.write(operator, SPACE);
        const right = writeStoredExpression(store, store.operands[first + 1], SPACE, layout);
        return locateStored(
          { kind: "Apply", operator, spelling: undefined, args: [left, right], location: INLINE },
          placement,
          token,
          start,
          layout,
        );
      }
      if (count === 1 && (operator === "-." || operator === "~")) {
        const token = layout.write(operator === "-." ? "-" : "~", gap);
        const operand = writeStoredExpression(store, store.operands[first], NO_GAP, layout);
        return locateStored(
          { kind: "Apply", operator, args: [operand], location: INLINE },
          placement,
          token,
          token,
          layout,
        );
      }
      if (count === 1 && PREFIX_WORDS.has(operator)) {
        const token = layout.write(operator, gap);
        const operand = writeStoredExpression(store, store.operands[first], SPACE, layout);
        return locateStored(
          { kind: "Apply", operator, args: [operand], location: INLINE },
          placement,
          token,
          token,
          layout,
        );
      }
      const name = layout.write(operator, gap);
      const open = layout.write("(", NO_GAP);
      const args = writeStoredList(store, first, first + count, layout);
      const close = layout.write(")", NO_GAP);
      return locateStored(
        {
          kind: "Apply",
          operator,
          args,
          argumentsRange: layout.getRange(open, close),
          location: INLINE,
        },
        placement,
        name,
        name,
        layout,
      );
    }
    case CODE_KINDS.Case: {
      const innerIndent = PLACEMENTS[placement].innerIndent;
      const hasOther = store.names[node] === 1;
      const keyword = layout.write("CASE", gap);
      const armCount = (count - (hasOther ? 1 : 0)) >> 1;
      const arms: { condition: Expression; body: Expression; range: SourceRange }[] = [];
      arms.length = armCount;
      for (let arm = 0; arm < armCount; arm++) {
        if (arm > 0) layout.write("[]", innerIndent);
        const armStart = layout.getCount();
        const condition = writeStoredExpression(
          store,
          store.operands[first + 2 * arm],
          SPACE,
          layout,
        );
        layout.write("->", SPACE);
        const body = writeStoredExpression(
          store,
          store.operands[first + 2 * arm + 1],
          SPACE,
          layout,
        );
        arms[arm] = { condition, body, range: layout.getRange(armStart, layout.getCount() - 1) };
      }
      if (!hasOther) {
        return locateStored(
          { kind: "Case", arms, other: undefined, location: INLINE },
          placement,
          keyword,
          keyword,
          layout,
        );
      }
      layout.write("[]", innerIndent);
      const other = layout.write("OTHER", SPACE);
      layout.write("->", SPACE);
      const otherBody = writeStoredExpression(
        store,
        store.operands[first + count - 1],
        SPACE,
        layout,
      );
      return locateStored(
        {
          kind: "Case",
          arms,
          other: otherBody,
          otherRange: layout.getRange(other, layout.getCount() - 1),
          location: INLINE,
        },
        placement,
        keyword,
        keyword,
        layout,
      );
    }
    case CODE_KINDS.Units: {
      const text = store.texts[store.names[node]];
      const open = layout.write("<<", gap);
      const length = text.length;
      const elements: Expression[] = [];
      elements.length = length;
      const inlineId = INLINE.id;
      for (let position = 0; position < length; position++) {
        if (position > 0) layout.write(",", NO_GAP);
        const code = text.charCodeAt(position);
        const unit = code < 256 ? ASCII_STRINGS[code] : String(code);
        const token = layout.write(unit, position === 0 ? NO_GAP : SPACE);
        if (layout.placements.length > 0) layout.placements[token] = inlineId;
        elements[position] = {
          kind: "Number",
          value: code,
          text: unit,
          location: layout.getLocation(token, token, token),
        };
      }
      layout.write(">>", NO_GAP);
      return locateStored(
        { kind: "Tuple", elements, location: INLINE },
        placement,
        open,
        open,
        layout,
      );
    }
    case CODE_KINDS.Tuple: {
      const open = layout.write("<<", gap);
      const elements = writeStoredList(store, first, first + count, layout);
      layout.write(">>", NO_GAP);
      return locateStored(
        { kind: "Tuple", elements, location: INLINE },
        placement,
        open,
        open,
        layout,
      );
    }
    case CODE_KINDS.SetEnumeration: {
      const open = layout.write("{", gap);
      const elements = writeStoredList(store, first, first + count, layout);
      layout.write("}", NO_GAP);
      return locateStored(
        { kind: "SetEnumeration", elements, location: INLINE },
        placement,
        open,
        open,
        layout,
      );
    }
    case CODE_KINDS.Record: {
      const open = layout.write("[", gap);
      const fields: { name: string; value: Expression; location: SourceLocation }[] = [];
      fields.length = count;
      const inlineId = INLINE.id;
      for (let index = 0; index < count; index++) {
        if (index > 0) layout.write(",", NO_GAP);
        const field = store.operands[first + index];
        const fieldName = store.texts[store.names[field]];
        const token = layout.write(fieldName, index === 0 ? NO_GAP : SPACE);
        if (!layout.isSkippingTexts) layout.recordFields.push(fieldName);
        layout.write("|->", SPACE);
        const value = writeStoredExpression(
          store,
          store.operands[store.firsts[field]],
          SPACE,
          layout,
        );
        if (layout.placements.length > 0) layout.placements[token] = inlineId;
        fields[index] = {
          name: fieldName,
          value,
          location: layout.getLocation(token, token, token),
        };
      }
      layout.write("]", NO_GAP);
      return locateStored(
        { kind: "Record", fields, location: INLINE },
        placement,
        open,
        open,
        layout,
      );
    }
    case CODE_KINDS.Except: {
      const open = layout.write("[", gap);
      const value = writeStoredExpression(store, store.operands[first], NO_GAP, layout);
      layout.write("EXCEPT", SPACE);
      const updateCount = count - 1;
      const updates: { path: ExceptPathStep[]; value: Expression; range: SourceRange }[] = [];
      updates.length = updateCount;
      for (let updateIndex = 0; updateIndex < updateCount; updateIndex++) {
        if (updateIndex > 0) layout.write(",", NO_GAP);
        const update = store.operands[first + 1 + updateIndex];
        const updateFirst = store.firsts[update];
        const steps = store.counts[update] - 1;
        const heirStarts = [layout.write("!", SPACE)];
        const path: ExceptPathStep[] = [];
        path.length = steps;
        for (let index = 0; index < steps; index++) {
          const step = store.operands[updateFirst + index];
          if (store.kinds[step] === CODE_KINDS.FieldStep) {
            heirStarts.push(layout.write(".", NO_GAP));
            const stepName = store.texts[store.names[step]];
            layout.write(stepName, NO_GAP);
            path[index] = { kind: "Field", name: stepName };
            continue;
          }
          heirStarts.push(layout.write("[", NO_GAP));
          const stepFirst = store.firsts[step];
          path[index] = {
            kind: "Index",
            args: writeStoredList(store, stepFirst, stepFirst + store.counts[step], layout),
            tupleRange: UNPLACED_RANGE,
          };
          layout.write("]", NO_GAP);
        }
        const equals = layout.write("=", SPACE);
        heirStarts.push(equals, equals + 1);
        const updateValue = writeStoredExpression(
          store,
          store.operands[updateFirst + steps],
          SPACE,
          layout,
        );
        const updateEnd = layout.getCount();
        heirStarts.push(updateEnd);
        for (let index = 0; index < steps; index++) {
          const step = path[index];
          if (step.kind === "Index") {
            const heir = 2 * index + 1 < heirStarts.length - 1 ? 2 * index + 1 : index + 1;
            step.tupleRange = layout.getRange(heirStarts[heir], heirStarts[heir + 1] - 1);
          }
        }
        updates[updateIndex] = {
          path,
          value: updateValue,
          range: layout.getRange(heirStarts[0], updateEnd - 1),
        };
      }
      layout.write("]", NO_GAP);
      return locateStored(
        { kind: "Except", function: value, updates, location: INLINE },
        placement,
        open,
        open,
        layout,
      );
    }
    case CODE_KINDS.FunctionApplication: {
      const value = writeStoredExpression(store, store.operands[first], gap, layout);
      const open = layout.write("[", NO_GAP);
      const args = writeStoredList(store, first + 1, first + count, layout);
      layout.write("]", NO_GAP);
      return locateStored(
        { kind: "FunctionApplication", function: value, args, location: INLINE },
        placement,
        open,
        start,
        layout,
      );
    }
    case CODE_KINDS.FieldAccess: {
      const record = writeStoredExpression(store, store.operands[first], gap, layout);
      const token = layout.write(".", NO_GAP);
      const field = store.texts[store.names[node]];
      layout.write(field, NO_GAP);
      return locateStored(
        { kind: "FieldAccess", record, field, location: INLINE },
        placement,
        token,
        start,
        layout,
      );
    }
    case CODE_KINDS.FunctionConstruction: {
      const open = layout.write("[", gap);
      const bounds = writeStoredBounds(store, first, first + count - 1, layout, NO_GAP);
      layout.write("|->", SPACE);
      const body = writeStoredExpression(store, store.operands[first + count - 1], SPACE, layout);
      layout.write("]", NO_GAP);
      return locateStored(
        { kind: "FunctionConstruction", bounds, body, location: INLINE },
        placement,
        open,
        open,
        layout,
      );
    }
    case CODE_KINDS.Exists: {
      const keyword = layout.write("\\E", gap);
      const bounds = writeStoredBounds(store, first, first + count - 1, layout, SPACE);
      layout.write(":", SPACE);
      const body = writeStoredExpression(store, store.operands[first + count - 1], SPACE, layout);
      return locateStored(
        { kind: "Exists", bounds, body, location: INLINE },
        placement,
        keyword,
        keyword,
        layout,
      );
    }
    default:
      throw new TlaUnsupportedError(`tla-ts can't print a node of kind ${store.kinds[node]}`);
  }
};

const writeStoredHead = (store: CodeStore, node: CodeNode, gap: number, layout: Layout) => {
  const placement = store.placements[node];
  const first = store.firsts[node];
  const params = store.counts[node] - 1;
  const definitionName = store.texts[store.names[node]];
  const name = layout.write(
    definitionName,
    PLACEMENTS[placement].indent === SPACE ? gap : PLACEMENTS[placement].indent,
  );
  const paramList: OperatorDefinition["params"] = [];
  paramList.length = params;
  for (let position = 0; position < params; position++) {
    layout.write(position === 0 ? "(" : ",", NO_GAP);
    const paramName = store.texts[store.names[store.operands[first + position]]];
    const token = layout.write(paramName, position === 0 ? NO_GAP : SPACE);
    paramList[position] = {
      name: paramName,
      arity: 0,
      location: layout.getLocation(token, token, token),
    };
  }
  if (params > 0) layout.write(")", NO_GAP);
  const head = layout.getCount() - 1;
  layout.write("==", SPACE);
  return {
    placement,
    definitionName,
    name,
    params: paramList,
    head,
    bodyStart: layout.getCount(),
    bodyNode: store.operands[first + params],
  };
};

const writeStoredDefinition = (
  store: CodeStore,
  node: CodeNode,
  gap: number,
  layout: Layout,
): OperatorDefinition => {
  const written = writeStoredHead(store, node, gap, layout);
  const body = writeStoredExpression(store, written.bodyNode, SPACE, layout);
  const definition: OperatorDefinition = {
    kind: "Operator",
    name: written.definitionName,
    params: written.params,
    head: layout.getRange(written.name, written.head),
    body,
    bodyRange: layout.getRange(written.bodyStart, layout.getCount() - 1),
    isLocal: false,
    isRecursive: false,
    location: INLINE,
  };
  return locateStored(definition, written.placement, written.name, written.name, layout);
};

export const printCodeDefinition = (definition: OperatorDefinition) => {
  const layout = new Layout("", false);
  writeDefinition(definition, NO_GAP, layout);
  return layout.print(0, layout.getCount(), 1);
};

const getGapLength = (gap: number) => (gap === SPACE ? 1 : gap >= 0 ? gap + 1 : 0);

const getStoredHeadLength = (store: CodeStore, node: CodeNode, gap: number) => {
  const placement = PLACEMENTS[store.placements[node]];
  const params = store.counts[node] - 1;
  let paramsLength = params === 0 ? 0 : 2;
  for (let position = 0; position < params; position++) {
    paramsLength += store.getName(store.getOperand(node, position)).length + (position > 0 ? 2 : 0);
  }
  return (
    getGapLength(placement.indent === SPACE ? gap : placement.indent) +
    store.getName(node).length +
    paramsLength +
    3
  );
};

export interface LengthFloor {
  renamed: Uint8Array;
  shortestName: number;
  getReplacedLength: (node: CodeNode) => number | undefined;
}

const getNameLength = (
  store: CodeStore,
  node: CodeNode,
  name: string,
  floor: LengthFloor | undefined,
) =>
  floor !== undefined && floor.renamed[store.names[node]] === 1
    ? Math.min(name.length, floor.shortestName)
    : name.length;

const getStoredLength = (
  store: CodeStore,
  root: CodeNode,
  rootGap: number,
  floor: LengthFloor | undefined,
) => {
  const nodes = [root];
  const gaps = [rootGap];
  let size = 1;
  let length = 0;
  const push = (node: CodeNode, gap: number) => {
    nodes[size] = node;
    gaps[size] = gap;
    size++;
  };
  const pushList = (start: number, end: number) => {
    for (let slot = start; slot < end; slot++) {
      if (slot > start) length += 1;
      push(store.operands[slot], slot === start ? NO_GAP : SPACE);
    }
  };
  const pushBounds = (start: number, end: number, gap: number) => {
    for (let slot = start; slot < end; slot++) {
      const bound = store.operands[slot];
      length +=
        (slot > start ? 1 : 0) +
        getGapLength(slot === start ? gap : SPACE) +
        store.getName(bound).length +
        4;
      push(store.getOperand(bound, 0), SPACE);
    }
  };
  while (size > 0) {
    size--;
    const node = nodes[size];
    const replaced = floor?.getReplacedLength(node);
    if (replaced !== undefined) {
      length += replaced;
      continue;
    }
    const placement = PLACEMENTS[store.placements[node]];
    const indent = placement.indent === SPACE ? gaps[size] : placement.indent;
    const gap = placement.isParenthesized ? NO_GAP : indent;
    length += placement.blankIndent >= 0 ? placement.blankIndent + 1 : 0;
    if (placement.isParenthesized) length += getGapLength(indent) + 2;
    const first = store.firsts[node];
    const count = store.counts[node];
    const name = store.getName(node);
    switch (store.kinds[node]) {
      case CODE_KINDS.Number:
      case CODE_KINDS.Identifier:
        length += getGapLength(gap) + getNameLength(store, node, name, floor);
        break;
      case CODE_KINDS.String:
        length += getGapLength(gap) + formatString(name).length;
        break;
      case CODE_KINDS.ExceptAt:
        length += getGapLength(gap) + 1;
        break;
      case CODE_KINDS.Apply:
        if (count === 2 && INFIX_OPERATORS.has(name)) {
          length += 1 + name.length;
          push(store.getOperand(node, 0), gap);
          push(store.getOperand(node, 1), SPACE);
        } else if (count === 1 && (name === "-." || name === "~")) {
          length += getGapLength(gap) + 1;
          push(store.getOperand(node, 0), NO_GAP);
        } else if (count === 1 && PREFIX_WORDS.has(name)) {
          length += getGapLength(gap) + name.length;
          push(store.getOperand(node, 0), SPACE);
        } else {
          length += getGapLength(gap) + getNameLength(store, node, name, floor) + 2;
          pushList(first, first + count);
        }
        break;
      case CODE_KINDS.If:
        length += getGapLength(gap) + 2 + 5 + 5;
        push(store.getOperand(node, 0), SPACE);
        push(store.getOperand(node, 1), SPACE);
        push(store.getOperand(node, 2), SPACE);
        break;
      case CODE_KINDS.Case: {
        const innerGap = getGapLength(placement.innerIndent);
        const hasOther = store.names[node] === 1;
        length += getGapLength(gap) + 4;
        for (let arm = 0; arm < (count - (hasOther ? 1 : 0)) / 2; arm++) {
          length += (arm > 0 ? innerGap + 2 : 0) + 3;
          push(store.getOperand(node, 2 * arm), SPACE);
          push(store.getOperand(node, 2 * arm + 1), SPACE);
        }
        if (hasOther) {
          length += innerGap + 2 + 6 + 3;
          push(store.getOperand(node, count - 1), SPACE);
        }
        break;
      }
      case CODE_KINDS.Let:
        length += getGapLength(gap) + 3 + getGapLength(placement.innerIndent) + 2;
        for (let slot = first; slot < first + count - 1; slot++) {
          const definition = store.operands[slot];
          length += getStoredHeadLength(store, definition, SPACE);
          push(store.getOperand(definition, store.counts[definition] - 1), SPACE);
        }
        push(store.getOperand(node, count - 1), SPACE);
        break;
      case CODE_KINDS.Tuple:
        length += getGapLength(gap) + 4;
        pushList(first, first + count);
        break;
      case CODE_KINDS.Units:
        length += getGapLength(gap) + 4 + 2 * (name.length - 1);
        for (let position = 0; position < name.length; position++) {
          const unit = name.charCodeAt(position);
          length += unit < 10 ? 1 : unit < 100 ? 2 : unit < 1000 ? 3 : unit < 10000 ? 4 : 5;
        }
        break;
      case CODE_KINDS.SetEnumeration:
        length += getGapLength(gap) + 2;
        pushList(first, first + count);
        break;
      case CODE_KINDS.Record:
        length += getGapLength(gap) + 2;
        for (let slot = first; slot < first + count; slot++) {
          const field = store.operands[slot];
          length += (slot > first ? 2 : 0) + store.getName(field).length + 4;
          push(store.getOperand(field, 0), SPACE);
        }
        break;
      case CODE_KINDS.Except:
        length += getGapLength(gap) + 1 + 7 + 1;
        push(store.getOperand(node, 0), NO_GAP);
        for (let slot = first + 1; slot < first + count; slot++) {
          const update = store.operands[slot];
          const steps = store.counts[update] - 1;
          length += (slot > first + 1 ? 3 : 2) + 2;
          for (let index = 0; index < steps; index++) {
            const step = store.getOperand(update, index);
            if (store.kinds[step] === CODE_KINDS.FieldStep) {
              length += 1 + store.getName(step).length;
            } else {
              length += 2;
              pushList(store.firsts[step], store.firsts[step] + store.counts[step]);
            }
          }
          push(store.getOperand(update, steps), SPACE);
        }
        break;
      case CODE_KINDS.FunctionApplication:
        length += 2;
        push(store.getOperand(node, 0), gap);
        pushList(first + 1, first + count);
        break;
      case CODE_KINDS.FieldAccess:
        length += 1 + name.length;
        push(store.getOperand(node, 0), gap);
        break;
      case CODE_KINDS.FunctionConstruction:
        length += getGapLength(gap) + 1 + 4 + 1;
        pushBounds(first, first + count - 1, NO_GAP);
        push(store.getOperand(node, count - 1), SPACE);
        break;
      case CODE_KINDS.Exists:
        length += getGapLength(gap) + 2 + 2;
        pushBounds(first, first + count - 1, SPACE);
        push(store.getOperand(node, count - 1), SPACE);
        break;
      default:
        throw new TlaUnsupportedError(`tla-ts can't print a node of kind ${store.kinds[node]}`);
    }
  }
  return length;
};

export const getLeastCodeLength = (node: CodeNode, floor: LengthFloor | undefined) => {
  const store = getCodeStore();
  return (
    getStoredHeadLength(store, node, NO_GAP) +
    getStoredLength(store, store.getOperand(node, store.counts[node] - 1), SPACE, floor)
  );
};

export const getStoredCodeLength = (node: CodeNode) => getLeastCodeLength(node, undefined);

const PLACEMENT_OVERHEAD = new Uint16Array(PLACEMENT_COUNT);
const PLACEMENT_INNER_GAP = new Uint16Array(PLACEMENT_COUNT);
for (let id = 0; id < PLACEMENT_COUNT; id++) {
  const placement = PLACEMENTS[id];
  const blank = placement.blankIndent >= 0 ? placement.blankIndent + 1 : 0;
  const indent = placement.indent >= 0 ? placement.indent + 1 : placement.isParenthesized ? 1 : 0;
  PLACEMENT_OVERHEAD[id] = blank + indent + (placement.isParenthesized ? 2 : 0);
  PLACEMENT_INNER_GAP[id] = getGapLength(placement.innerIndent);
}

export const getStoredLengthUpperBound = (
  store: CodeStore,
  definitions: readonly CodeDefinition[],
  limit = Infinity,
) => {
  let stack = new Int32Array(Math.max(1024, definitions.length));
  let stackTop = 0;
  let total = -1;
  for (let index = 0; index < definitions.length; index++) {
    const definition = definitions[index];
    total += 1;
    if (definition.code === undefined) {
      total += (definition.text ?? "").length;
    } else {
      stack[stackTop++] = definition.code;
    }
  }
  const operands = store.operands;
  const firsts = store.firsts;
  const kinds = store.kinds;
  const placements = store.placements;
  const names = store.names;
  const counts = store.counts;
  const texts = store.texts;
  const textLengths = new Int32Array(texts.length);
  for (let index = 0; index < texts.length; index++) {
    textLengths[index] = texts[index].length;
  }
  while (stackTop > 0) {
    const node = stack[--stackTop];
    const placementId = placements[node];
    if (placementId !== 0) total += PLACEMENT_OVERHEAD[placementId];
    const count = counts[node];
    if (count > 0) {
      const needed = stackTop + count;
      if (needed > stack.length) {
        const grown = new Int32Array(Math.max(needed, stack.length * 2));
        grown.set(stack.subarray(0, stackTop));
        stack = grown;
      }
      const first = firsts[node];
      const end = first + count;
      for (let slot = first; slot < end; slot++) {
        const child = operands[slot];
        const childKind = kinds[child];
        if (childKind <= CODE_KINDS.ExceptAt) {
          const childPlacement = placements[child];
          if (childPlacement !== 0) total += PLACEMENT_OVERHEAD[childPlacement];
          if (childKind === CODE_KINDS.Identifier || childKind === CODE_KINDS.Number) {
            total += 1 + textLengths[names[child]];
          } else if (childKind === CODE_KINDS.String) {
            total += 3 + 2 * textLengths[names[child]];
          } else {
            total += 2;
          }
        } else if (childKind === CODE_KINDS.Units) {
          const childPlacement = placements[child];
          if (childPlacement !== 0) total += PLACEMENT_OVERHEAD[childPlacement];
          total += 5 + 7 * textLengths[names[child]];
        } else if (childKind === CODE_KINDS.Parameter) {
          const childPlacement = placements[child];
          if (childPlacement !== 0) total += PLACEMENT_OVERHEAD[childPlacement];
          total += textLengths[names[child]];
        } else if (childKind === CODE_KINDS.FieldStep) {
          const childPlacement = placements[child];
          if (childPlacement !== 0) total += PLACEMENT_OVERHEAD[childPlacement];
          total += 1 + textLengths[names[child]];
        } else {
          stack[stackTop++] = child;
        }
      }
    }
    switch (kinds[node]) {
      case CODE_KINDS.Number:
      case CODE_KINDS.Identifier:
        total += 1 + textLengths[names[node]];
        break;
      case CODE_KINDS.String:
        total += 3 + 2 * textLengths[names[node]];
        break;
      case CODE_KINDS.ExceptAt:
        total += 2;
        break;
      case CODE_KINDS.Apply:
        total += 3 + textLengths[names[node]] + (count > 1 ? count - 1 : 0);
        break;
      case CODE_KINDS.If:
        total += 13;
        break;
      case CODE_KINDS.Case: {
        const innerGap = PLACEMENT_INNER_GAP[placementId];
        const hasOther = names[node] === 1;
        const arms = (count - (hasOther ? 1 : 0)) / 2;
        total +=
          5 +
          (arms > 0 ? (arms - 1) * (innerGap + 2) + arms * 3 : 0) +
          (hasOther ? innerGap + 11 : 0);
        break;
      }
      case CODE_KINDS.Let:
        total += 6 + PLACEMENT_INNER_GAP[placementId];
        break;
      case CODE_KINDS.Tuple:
        total += 5 + (count > 1 ? count - 1 : 0);
        break;
      case CODE_KINDS.Units:
        total += 5 + 7 * textLengths[names[node]];
        break;
      case CODE_KINDS.SetEnumeration:
        total += 3 + (count > 1 ? count - 1 : 0);
        break;
      case CODE_KINDS.Record:
        total += 3 + (count > 1 ? 2 * (count - 1) : 0);
        break;
      case CODE_KINDS.Except:
        total += 10;
        break;
      case CODE_KINDS.FunctionApplication:
        total += 2 + (count > 2 ? count - 2 : 0);
        break;
      case CODE_KINDS.FieldAccess:
        total += 1 + textLengths[names[node]];
        break;
      case CODE_KINDS.FunctionConstruction:
        total += 7 + (count > 2 ? count - 2 : 0);
        break;
      case CODE_KINDS.Exists:
        total += 5 + (count > 2 ? count - 2 : 0);
        break;
      case CODE_KINDS.Definition:
        total += 4 + textLengths[names[node]] + (count > 1 ? 2 * (count - 1) : 0);
        break;
      case CODE_KINDS.Parameter:
        total += textLengths[names[node]];
        break;
      case CODE_KINDS.Field:
        total += 4 + textLengths[names[node]];
        break;
      case CODE_KINDS.Update:
        total += 5;
        break;
      case CODE_KINDS.FieldStep:
        total += 1 + textLengths[names[node]];
        break;
      case CODE_KINDS.IndexStep:
        total += 2 + (count > 1 ? count - 1 : 0);
        break;
      case CODE_KINDS.Bound:
        total += 5 + textLengths[names[node]];
        break;
      default:
        return Infinity;
    }
    if (total > limit) return total;
  }
  return total;
};

const printCodeExpression = (expression: Expression) => {
  const layout = new Layout("", false);
  writeExpression(expression, NO_GAP, layout);
  return layout.print(0, layout.getCount(), 1);
};

export const printCode = (node: CodeNode) =>
  printCodeExpression(materializeCode(getCodeStore(), node));

const CAPITALIZED = /\b[A-Z]\w*\b/g;

const NAME = /^[A-Za-z_]\w*$/;

export const walkCode = (
  root: Expression,
  replace: (expression: Expression) => Expression,
  visit?: (name: string, isInString: boolean) => void,
) => {
  const visitWords = (text: string) => {
    if (visit === undefined) return;
    const first = text.charCodeAt(0);
    if (first >= 65 && first <= 90 && NAME.test(text)) visit(text, false);
    else if (first === 34 || first === 92 || (first >= 65 && first <= 90)) {
      for (const match of text.matchAll(CAPITALIZED)) visit(match[0], first === 34);
    }
  };
  const walkList = (items: Expression[]) => {
    for (let position = 0; position < items.length; position++) {
      items[position] = walk(items[position]);
    }
  };
  const walkBounds = (bounds: Bound[]) => {
    for (const item of bounds) {
      const pattern = item.pattern;
      if (pattern.kind === "Name") visitWords(pattern.name);
      else for (const name of pattern.names) visitWords(name);
      item.set = walk(item.set);
    }
  };
  const walk = (input: Expression): Expression => {
    const expression = replace(input);
    switch (expression.kind) {
      case "String":
        if (visit !== undefined) visitWords(formatString(expression.value));
        break;
      case "Identifier":
        visitWords(expression.name);
        break;
      case "Apply": {
        const args = expression.args;
        if (args.length === 2 && INFIX_OPERATORS.has(expression.operator)) {
          args[0] = walk(args[0]);
          visitWords(expression.operator);
          args[1] = walk(args[1]);
        } else if (
          args.length === 1 &&
          (expression.operator === "-." || expression.operator === "~")
        ) {
          args[0] = walk(args[0]);
        } else {
          visitWords(expression.operator);
          walkList(args);
        }
        break;
      }
      case "If":
        visitWords("IF");
        expression.condition = walk(expression.condition);
        visitWords("THEN");
        expression.consequent = walk(expression.consequent);
        visitWords("ELSE");
        expression.alternative = walk(expression.alternative);
        break;
      case "Case":
        visitWords("CASE");
        for (const arm of expression.arms) {
          arm.condition = walk(arm.condition);
          arm.body = walk(arm.body);
        }
        if (expression.other !== undefined) {
          visitWords("OTHER");
          expression.other = walk(expression.other);
        }
        break;
      case "Let":
        visitWords("LET");
        for (const definition of expression.definitions) {
          visitWords(definition.name);
          if (definition.kind === "Operator") {
            for (const param of definition.params) visitWords(param.name);
          }
          definition.body = walk(definition.body);
        }
        visitWords("IN");
        expression.body = walk(expression.body);
        break;
      case "Tuple":
      case "SetEnumeration":
        walkList(expression.elements);
        break;
      case "Record":
        for (const field of expression.fields) {
          visitWords(field.name);
          field.value = walk(field.value);
        }
        break;
      case "Except":
        expression.function = walk(expression.function);
        visitWords("EXCEPT");
        for (const update of expression.updates) {
          for (const step of update.path) {
            if (step.kind === "Field") visitWords(step.name);
            else walkList(step.args);
          }
          update.value = walk(update.value);
        }
        break;
      case "FunctionApplication":
        expression.function = walk(expression.function);
        walkList(expression.args);
        break;
      case "FieldAccess":
        expression.record = walk(expression.record);
        visitWords(expression.field);
        break;
      case "FunctionConstruction":
        walkBounds(expression.bounds);
        expression.body = walk(expression.body);
        break;
      case "Exists":
        visitWords("\\E");
        walkBounds(expression.bounds);
        expression.body = walk(expression.body);
        break;
    }
    return expression;
  };
  return walk(root);
};

const KINDS = new Map<Expression["kind"], number>(
  (
    [
      "Number",
      "String",
      "Identifier",
      "ExceptAt",
      "Apply",
      "If",
      "Case",
      "Let",
      "Tuple",
      "SetEnumeration",
      "Record",
      "Except",
      "FunctionApplication",
      "FieldAccess",
      "FunctionConstruction",
      "Exists",
    ] as const
  ).map((kind, index) => [kind, index]),
);

export class CodeShapes extends Shapes {
  readonly words = new Map<string, number>();

  addWord(word: string) {
    const known = this.words.get(word);
    const id = known ?? this.words.size;
    if (known === undefined) this.words.set(word, id);
    this.add(id);
  }

  addBounds(bounds: readonly Bound[]) {
    this.add(bounds.length);
    for (const item of bounds) {
      const pattern = item.pattern;
      if (pattern.kind === "Name") {
        this.add(-1);
        this.addWord(pattern.name);
      } else {
        this.add(pattern.names.length);
        for (const patternName of pattern.names) this.addWord(patternName);
      }
    }
  }

  addHead(definition: OperatorDefinition) {
    this.add(getPlacement(definition.location).id);
    this.add(definition.params.length);
    for (const param of definition.params) this.addWord(param.name);
  }

  addNode(expression: Expression) {
    const kind = KINDS.get(expression.kind);
    if (kind === undefined) {
      throw new TlaUnsupportedError(`tla-ts can't print a ${expression.kind} expression of code`);
    }
    this.add(kind);
    this.add(getPlacement(expression.location).id);
    switch (expression.kind) {
      case "Number":
        this.addWord(expression.text ?? String(expression.value));
        return;
      case "String":
        this.addWord(expression.value);
        return;
      case "Identifier":
        this.addWord(expression.name);
        return;
      case "Apply":
        this.addWord(expression.operator);
        this.add(expression.args.length);
        return;
      case "Case":
        this.add(expression.arms.length);
        this.add(expression.other === undefined ? 0 : 1);
        return;
      case "Let":
        this.add(expression.definitions.length);
        for (const definition of expression.definitions) {
          this.addWord(definition.name);
          if (definition.kind === "Operator") this.addHead(definition);
        }
        return;
      case "Tuple":
      case "SetEnumeration":
        this.add(expression.elements.length);
        return;
      case "Record":
        this.add(expression.fields.length);
        for (const field of expression.fields) this.addWord(field.name);
        return;
      case "Except":
        this.add(expression.updates.length);
        for (const update of expression.updates) {
          this.add(update.path.length);
          for (const step of update.path) {
            if (step.kind === "Field") {
              this.add(-1);
              this.addWord(step.name);
            } else this.add(step.args.length);
          }
        }
        return;
      case "FunctionApplication":
        this.add(expression.args.length);
        return;
      case "FieldAccess":
        this.addWord(expression.field);
        return;
      case "FunctionConstruction":
      case "Exists":
        this.addBounds(expression.bounds);
        return;
      default:
        return;
    }
  }
}

const keepExpression = (expression: Expression) => expression;

const forEachCodeName = (
  expression: Expression,
  visit: (name: string, isInString: boolean) => void,
) => {
  walkCode(expression, keepExpression, visit);
};

export const forEachTextName = (
  text: string,
  visit: (name: string, isInString: boolean) => void,
) => {
  for (const match of text.matchAll(/"[^"\\]*(?:\\.[^"\\]*)*"|\b[A-Z]\w*\b/g)) {
    if (!match[0].startsWith('"')) visit(match[0], false);
    else for (const name of match[0].matchAll(CAPITALIZED)) visit(name[0], true);
  }
};

export const forEachBodyName = (
  definition: CodeDefinition,
  visit: (name: string, isInString: boolean) => void,
) => {
  if (definition.tree !== undefined) forEachCodeName(definition.tree.body, visit);
  else {
    const text = definition.text ?? "";
    forEachTextName(text.slice(text.indexOf("==")), visit);
  }
};

const mergeDefinitions = (
  module: Module,
  definitions: OperatorDefinition[],
  recordFields: string[],
  shippedTrees?: Int32Array,
): Module => {
  const leftDefs = module.definitions;
  const rightLen = definitions.length;
  const mergedDefs: Module["definitions"] = [];
  mergedDefs.length = leftDefs.length + rightLen;
  let written = 0;
  let position = 0;
  for (let i = 0; i < leftDefs.length; i++) {
    const item = leftDefs[i];
    const itemLine = item.location.line;
    if (shippedTrees !== undefined) {
      while (position < rightLen && shippedTrees[3 * position + 2] < itemLine) {
        mergedDefs[written++] = definitions[position++];
      }
    } else {
      while (position < rightLen && definitions[position].location.line < itemLine) {
        mergedDefs[written++] = definitions[position++];
      }
    }
    mergedDefs[written++] = item;
  }
  while (position < rightLen) mergedDefs[written++] = definitions[position++];

  const leftUnits = module.units;
  const mergedUnits: ModuleUnit[] = [];
  mergedUnits.length = leftUnits.length + rightLen;
  written = 0;
  position = 0;
  for (let i = 0; i < leftUnits.length; i++) {
    const item = leftUnits[i];
    const itemLine = getModuleUnitLocation(item).line;
    if (shippedTrees !== undefined) {
      while (position < rightLen && shippedTrees[3 * position + 2] < itemLine) {
        mergedUnits[written++] = { kind: "Definition", definition: definitions[position++] };
      }
    } else {
      while (position < rightLen && definitions[position].location.line < itemLine) {
        mergedUnits[written++] = { kind: "Definition", definition: definitions[position++] };
      }
    }
    mergedUnits[written++] = item;
  }
  while (position < rightLen) {
    mergedUnits[written++] = { kind: "Definition", definition: definitions[position++] };
  }

  return {
    ...module,
    definitions: mergedDefs,
    units: mergedUnits,
    recordFields,
  };
};

interface LaidOutTree {
  definition: OperatorDefinition;
  start: number;
  end: number;
  line: number;
  uniqueEnd: number;
}

const tokenizeStringChunk = (
  chunk: string,
  startLine: number,
  tokens: Token[],
): Token | undefined => {
  const isFirst = tokens.length === 0;
  const chunkTokens = tokenize(isFirst ? chunk : `---- MODULE _ ----\n${chunk}`);
  const endToken = chunkTokens.pop();
  const startIndex = isFirst ? 0 : 4;
  const shift = isFirst ? startLine - 1 : startLine - 2;
  for (let index = startIndex; index < chunkTokens.length; index++) {
    const token = chunkTokens[index];
    if (shift !== 0) token.line += shift;
    tokens.push(token);
  }
  if (endToken !== undefined && shift !== 0) endToken.line += shift;
  return endToken;
};

const countLines = (text: string) => {
  let count = 1;
  for (let index = 0; index < text.length; index++) {
    if (text.charCodeAt(index) === 10) count += 1;
  }
  return count;
};

export const patchCachedStringModuleDef = (
  module: Module,
  defName: string,
  oldPart: string,
  newPart: string,
): Module | undefined => {
  if (countLines(oldPart) !== countLines(newPart)) return undefined;
  let defIndex = -1;
  for (let i = 0; i < module.definitions.length; i++) {
    if (module.definitions[i].name === defName) {
      defIndex = i;
      break;
    }
  }
  if (defIndex === -1) return undefined;
  const oldDef = module.definitions[defIndex];
  let unitIndex = -1;
  for (let i = 0; i < module.units.length; i++) {
    const unit = module.units[i];
    if (unit.kind === "Definition" && unit.definition === oldDef) {
      unitIndex = i;
      break;
    }
  }
  if (unitIndex === -1) return undefined;
  const shift = oldDef.location.line - 2;
  const tokens = tokenize(`---- MODULE Patch ----\n${newPart}\n====`);
  if (shift !== 0) {
    for (let i = 4; i < tokens.length; i++) tokens[i].line += shift;
  }
  const parsed = parse("", "tlc", tokens);
  if (parsed.definitions.length !== 1 || parsed.definitions[0].name !== defName) return undefined;
  const newDef = parsed.definitions[0];
  module.definitions[defIndex] = newDef;
  module.units[unitIndex] = { kind: "Definition", definition: newDef };
  if (parsed.recordFields.length > 0) {
    let missing = false;
    for (let i = 0; i < parsed.recordFields.length; i++) {
      if (!module.recordFields.includes(parsed.recordFields[i])) {
        missing = true;
        break;
      }
    }
    if (missing) {
      module.recordFields = [...new Set([...module.recordFields, ...parsed.recordFields])].sort();
    }
  }
  return module;
};

const OP_INFIX = 1;
const OP_PREFIX = 2;
const OP_UMINUS = 4;
const OP_TILDE = 8;

const buildOperatorFlags = (store: CodeStore) => {
  const flags = new Uint8Array(store.texts.length);
  const textIds = store.textIds;
  for (const operator of INFIX_OPERATORS.keys()) {
    const id = textIds.get(operator);
    if (id !== undefined && id < flags.length) flags[id] |= OP_INFIX;
  }
  for (const operator of PREFIX_WORDS) {
    const id = textIds.get(operator);
    if (id !== undefined && id < flags.length) flags[id] |= OP_PREFIX;
  }
  const minusId = textIds.get("-.");
  if (minusId !== undefined && minusId < flags.length) flags[minusId] |= OP_UMINUS;
  const tildeId = textIds.get("~");
  if (tildeId !== undefined && tildeId < flags.length) flags[tildeId] |= OP_TILDE;
  return flags;
};

// V8 would keep the text's tokens alive in getText's closure context if this were inlined.
const getModuleTexts = (tokens: Token[], trees: readonly LaidOutTree[], layout: Layout) => {
  const parsed = new Set<string>();
  const strings = new Set<string>();
  let position = 0;
  let stringPosition = 0;
  let uniquePosition = 0;
  const uniqueTexts = layout.uniqueTexts;
  const addTokens = (end: number) => {
    if (end <= position) return;
    const slice = tokens.slice(position, end);
    position = end;
    for (const parsedText of getParsedTexts(slice)) parsed.add(parsedText);
    for (const token of slice) if (token.kind === "String") strings.add(token.text);
  };
  for (const tree of trees) {
    let end = position;
    while (end < tokens.length && tokens[end].line < tree.line) end++;
    if (end > position) addTokens(end);
    if (uniqueTexts !== undefined) {
      for (let index = uniquePosition; index < tree.uniqueEnd; index++) {
        parsed.add(uniqueTexts[index]);
      }
      uniquePosition = tree.uniqueEnd;
    } else {
      for (let index = tree.start; index < tree.end; index++) parsed.add(layout.texts[index]);
    }
    while (
      stringPosition < layout.stringTokens.length &&
      layout.stringTokens[stringPosition] < tree.end
    ) {
      strings.add(layout.stringValues[stringPosition]);
      stringPosition += 1;
    }
  }
  addTokens(tokens.length);
  return { parsed: [...parsed], strings: [...strings] };
};

export const layOutModule = (name: string, parts: readonly (string | OperatorDefinition)[]) =>
  layOutParts(name, parts, (definition, layout) => {
    writeDefinition(definition, NO_GAP, layout);
    return definition;
  });

const NO_OP_BUILT = () => {};

const ASCII_LENGTHS = new Uint8Array(256);
for (let code = 0; code < 256; code++) {
  ASCII_LENGTHS[code] = code < 10 ? 1 : code < 100 ? 2 : 3;
}

const FIXED_TOKEN_TEXTS = [
  "(",
  ")",
  ",",
  "==",
  "@",
  "-",
  "~",
  "LET",
  "IN",
  "IF",
  "THEN",
  "ELSE",
  "CASE",
  "[]",
  "->",
  "OTHER",
  "<<",
  ">>",
  "{",
  "}",
  "[",
  "]",
  "|->",
  "EXCEPT",
  "!",
  ".",
  "=",
  "\\E",
  ":",
  "\\in",
] as const;

interface StoredTextTracker {
  seenBits: Uint32Array;
  fixedTokIds: Int32Array;
  asciiTokIds: Int32Array;
  fixedTextToIndex: Map<string, number>;
  stringPartUnindexed: Set<string>;
  emittedExtra: Set<string>;
  seenStrings: Set<string>;
  parsedTexts: string[];
  parsedStrings: string[];
  seenFixedMask: number;
}

const createStoredLayouter = (
  store: CodeStore,
  layout: Layout,
  operatorFlags: Uint8Array,
  tracker: StoredTextTracker,
  skipParams = false,
) => {
  const kinds = store.kinds;
  const placements = store.placements;
  const names = store.names;
  const firsts = store.firsts;
  const counts = store.counts;
  const operands = store.operands;
  const texts = store.texts;
  const textCount = texts.length;
  const textLengths = new Int32Array(textCount);
  for (let index = 0; index < textCount; index++) textLengths[index] = texts[index].length;
  const stringFormattedLengths = new Int32Array(textCount);
  const textIds = store.textIds;
  const operatorFlagsLength = operatorFlags.length;
  const positions = layout.positions;
  let lines = positions.lines;
  let columns = positions.columns;
  let endColumns = positions.endColumns;
  let capacity = lines.length;
  const seenBits = tracker.seenBits;
  const fixedTokIds = tracker.fixedTokIds;
  const asciiTokIds = tracker.asciiTokIds;
  const stringPartUnindexed = tracker.stringPartUnindexed;
  const hasUnindexed = stringPartUnindexed.size > 0;
  const emittedExtra = tracker.emittedExtra;
  const seenStrings = tracker.seenStrings;
  const parsedTexts = tracker.parsedTexts;
  const parsedStrings = tracker.parsedStrings;
  let seenFixedMask = tracker.seenFixedMask;
  const seenRecordFields = new Uint32Array((textCount + 31) >>> 5);
  const recordFields = layout.recordFields;
  let tokenCount = layout.tokenCount;
  let line = layout.line;
  let column = layout.column;
  let length = layout.length;
  let hasBodyStart = false;
  let bodyStartLine = 0;
  let bodyStartColumn = 0;
  let bodyStartEndColumn = 0;

  const growTo = (needed: number) => {
    let next = capacity;
    while (next < needed) next *= 2;
    const nextLines = new Int32Array(next);
    nextLines.set(lines);
    const nextColumns = new Int32Array(next);
    nextColumns.set(columns);
    const nextEndColumns = new Int32Array(next);
    nextEndColumns.set(endColumns);
    lines = nextLines;
    columns = nextColumns;
    endColumns = nextEndColumns;
    positions.lines = nextLines;
    positions.columns = nextColumns;
    positions.endColumns = nextEndColumns;
    capacity = next;
  };

  const markFixed = (text: string, tokenIndex: number, tokenBit: number) => {
    seenFixedMask |= tokenBit;
    tracker.seenFixedMask = seenFixedMask;
    const bitId = fixedTokIds[tokenIndex];
    const word = bitId >>> 5;
    const bit = 1 << (bitId & 31);
    if ((seenBits[word] & bit) === 0) {
      seenBits[word] |= bit;
      parsedTexts.push(text);
    }
  };

  const markStoreIdSlow = (nameId: number, word: number, bit: number) => {
    seenBits[word] |= bit;
    const text = texts[nameId];
    if (!hasUnindexed || !stringPartUnindexed.has(text)) {
      parsedTexts.push(text);
    } else if (!emittedExtra.has(text)) {
      emittedExtra.add(text);
      parsedTexts.push(text);
    }
  };

  const writeHeadFixed = (text: string, textLength: number, gap: number, tokenIndex: number) => {
    const index = tokenCount;
    if (index === capacity) growTo(index + 1);
    let currentColumn = column;
    if (gap === SPACE) {
      currentColumn += 1;
      length += 1 + textLength;
    } else if (gap >= 0) {
      line += 1;
      currentColumn = gap + 1;
      length += gap + 1 + textLength;
    } else {
      length += textLength;
    }
    lines[index] = line;
    columns[index] = currentColumn;
    endColumns[index] = currentColumn + textLength - 1;
    tokenCount = index + 1;
    column = currentColumn + textLength;
    const tokenBit = 1 << tokenIndex;
    if ((seenFixedMask & tokenBit) === 0) markFixed(text, tokenIndex, tokenBit);
    return index;
  };

  const writeHeadStoreId = (nameId: number, gap: number) => {
    const index = tokenCount;
    if (index === capacity) growTo(index + 1);
    const textLength = textLengths[nameId];
    let currentColumn = column;
    if (gap === SPACE) {
      currentColumn += 1;
      length += 1 + textLength;
    } else if (gap >= 0) {
      line += 1;
      currentColumn = gap + 1;
      length += gap + 1 + textLength;
    } else {
      length += textLength;
    }
    lines[index] = line;
    columns[index] = currentColumn;
    endColumns[index] = currentColumn + textLength - 1;
    tokenCount = index + 1;
    column = currentColumn + textLength;
    const bitId = TOK_STORE_BASE + nameId;
    const word = bitId >>> 5;
    const bit = 1 << (bitId & 31);
    if ((seenBits[word] & bit) === 0) markStoreIdSlow(nameId, word, bit);
    return index;
  };

  const writeFixed = (text: string, textLength: number, gap: number, tokenIndex: number) => {
    let currentColumn = column;
    if (gap === SPACE) {
      currentColumn += 1;
      length += 1 + textLength;
    } else if (gap >= 0) {
      line += 1;
      currentColumn = gap + 1;
      length += gap + 1 + textLength;
    } else {
      length += textLength;
    }
    column = currentColumn + textLength;
    if (!hasBodyStart) {
      hasBodyStart = true;
      bodyStartLine = line;
      bodyStartColumn = currentColumn;
      bodyStartEndColumn = currentColumn + textLength - 1;
    }
    const tokenBit = 1 << tokenIndex;
    if ((seenFixedMask & tokenBit) === 0) markFixed(text, tokenIndex, tokenBit);
  };

  const writeStoreId = (nameId: number, gap: number) => {
    const textLength = textLengths[nameId];
    let currentColumn = column;
    if (gap === SPACE) {
      currentColumn += 1;
      length += 1 + textLength;
    } else if (gap >= 0) {
      line += 1;
      currentColumn = gap + 1;
      length += gap + 1 + textLength;
    } else {
      length += textLength;
    }
    column = currentColumn + textLength;
    if (!hasBodyStart) {
      hasBodyStart = true;
      bodyStartLine = line;
      bodyStartColumn = currentColumn;
      bodyStartEndColumn = currentColumn + textLength - 1;
    }
    const bitId = TOK_STORE_BASE + nameId;
    const word = bitId >>> 5;
    const bit = 1 << (bitId & 31);
    if ((seenBits[word] & bit) === 0) markStoreIdSlow(nameId, word, bit);
  };

  const writeStringId = (nameId: number, gap: number) => {
    let textLength = stringFormattedLengths[nameId];
    if (textLength === 0) {
      const value = texts[nameId];
      const formatted = formatString(value);
      textLength = formatted.length;
      stringFormattedLengths[nameId] = textLength;
      if (!emittedExtra.has(formatted)) {
        emittedExtra.add(formatted);
        parsedTexts.push(formatted);
      }
      if (!seenStrings.has(value)) {
        seenStrings.add(value);
        parsedStrings.push(value);
      }
    }
    let currentColumn = column;
    if (gap === SPACE) {
      currentColumn += 1;
      length += 1 + textLength;
    } else if (gap >= 0) {
      line += 1;
      currentColumn = gap + 1;
      length += gap + 1 + textLength;
    } else {
      length += textLength;
    }
    column = currentColumn + textLength;
    if (!hasBodyStart) {
      hasBodyStart = true;
      bodyStartLine = line;
      bodyStartColumn = currentColumn;
      bodyStartEndColumn = currentColumn + textLength - 1;
    }
  };

  const writePostFixed = (text: string, add: number, tokenIndex: number, tokenBit: number) => {
    column += add;
    length += add;
    if ((seenFixedMask & tokenBit) === 0) markFixed(text, tokenIndex, tokenBit);
  };

  const writePostStoreId = (nameId: number, gapSpace: number) => {
    const add = textLengths[nameId] + gapSpace;
    column += add;
    length += add;
    const bitId = TOK_STORE_BASE + nameId;
    const word = bitId >>> 5;
    const bit = 1 << (bitId & 31);
    if ((seenBits[word] & bit) === 0) markStoreIdSlow(nameId, word, bit);
  };

  const writeHeadOnly = (node: CodeNode, gap: number) => {
    const placement = placements[node];
    const first = firsts[node];
    const params = counts[node] - 1;
    const indent = PLACEMENTS[placement].indent;
    writeStoreId(names[node], indent === SPACE ? gap : indent);
    for (let position = 0; position < params; position++) {
      if (position === 0) writePostFixed("(", 1, TOK_LPAREN, BIT_LPAREN);
      else writePostFixed(",", 1, TOK_COMMA, BIT_COMMA);
      writePostStoreId(names[operands[first + position]], position === 0 ? 0 : 1);
    }
    if (params > 0) writePostFixed(")", 1, TOK_RPAREN, BIT_RPAREN);
    writePostFixed("==", 3, TOK_EQEQ, BIT_EQEQ);
    return operands[first + params];
  };

  const writeLayoutList = (start: number, end: number) => {
    for (let slot = start; slot < end; slot++) {
      const isNext = slot > start;
      if (isNext) writePostFixed(",", 1, TOK_COMMA, BIT_COMMA);
      const item = operands[slot];
      if (placements[item] === 0) {
        const itemKind = kinds[item];
        if (itemKind === CODE_KINDS.Identifier || itemKind === CODE_KINDS.Number) {
          writePostStoreId(names[item], isNext ? 1 : 0);
          continue;
        }
        if (itemKind === CODE_KINDS.FieldAccess) {
          const base = operands[firsts[item]];
          if (placements[base] === 0 && kinds[base] === CODE_KINDS.Identifier) {
            writePostStoreId(names[base], isNext ? 1 : 0);
            writePostFixed(".", 1, TOK_DOT, BIT_DOT);
            writePostStoreId(names[item], 0);
            continue;
          }
        }
        if (itemKind === CODE_KINDS.String) {
          writeStringId(names[item], isNext ? SPACE : NO_GAP);
          continue;
        }
      }
      writeExpr(item, isNext ? SPACE : NO_GAP);
    }
  };

  const writeLayoutBounds = (start: number, end: number, gap: number) => {
    for (let slot = start; slot < end; slot++) {
      if (slot > start) writePostFixed(",", 1, TOK_COMMA, BIT_COMMA);
      const bound = operands[slot];
      writeStoreId(names[bound], slot === start ? gap : SPACE);
      writePostFixed("\\in", 4, TOK_IN_SET, BIT_IN_SET);
      writeExpr(operands[firsts[bound]], SPACE);
    }
  };

  const writeLayoutTokens = (node: CodeNode, gap: number): void => {
    const first = firsts[node];
    const count = counts[node];
    switch (kinds[node]) {
      case CODE_KINDS.Number:
      case CODE_KINDS.Identifier:
        writeStoreId(names[node], gap);
        return;
      case CODE_KINDS.String:
        writeStringId(names[node], gap);
        return;
      case CODE_KINDS.ExceptAt:
        writeFixed("@", 1, gap, TOK_AT);
        return;
      case CODE_KINDS.Apply: {
        const nameId = names[node];
        const opFlags = nameId < operatorFlagsLength ? operatorFlags[nameId] : 0;
        if (count === 2 && (opFlags & OP_INFIX) !== 0) {
          writeExpr(operands[first], gap);
          writePostStoreId(nameId, 1);
          writeExpr(operands[first + 1], SPACE);
          return;
        }
        if (count === 1 && (opFlags & (OP_UMINUS | OP_TILDE)) !== 0) {
          if ((opFlags & OP_UMINUS) !== 0) writeFixed("-", 1, gap, TOK_MINUS);
          else writeFixed("~", 1, gap, TOK_TILDE);
          writeExpr(operands[first], NO_GAP);
          return;
        }
        if (count === 1 && (opFlags & OP_PREFIX) !== 0) {
          writeStoreId(nameId, gap);
          writeExpr(operands[first], SPACE);
          return;
        }
        writeStoreId(nameId, gap);
        writePostFixed("(", 1, TOK_LPAREN, BIT_LPAREN);
        writeLayoutList(first, first + count);
        writePostFixed(")", 1, TOK_RPAREN, BIT_RPAREN);
        return;
      }
      case CODE_KINDS.Case: {
        const innerIndent = PLACEMENTS[placements[node]].innerIndent;
        const hasOther = names[node] === 1;
        writeFixed("CASE", 4, gap, TOK_CASE);
        const armCount = (count - (hasOther ? 1 : 0)) >> 1;
        for (let arm = 0; arm < armCount; arm++) {
          if (arm > 0) writeFixed("[]", 2, innerIndent, TOK_BOX);
          writeExpr(operands[first + 2 * arm], SPACE);
          writePostFixed("->", 3, TOK_ARROW, BIT_ARROW);
          writeExpr(operands[first + 2 * arm + 1], SPACE);
        }
        if (hasOther) {
          writeFixed("[]", 2, innerIndent, TOK_BOX);
          writePostFixed("OTHER", 6, TOK_OTHER, BIT_OTHER);
          writePostFixed("->", 3, TOK_ARROW, BIT_ARROW);
          writeExpr(operands[first + count - 1], SPACE);
        }
        return;
      }
      case CODE_KINDS.Units: {
        const text = texts[names[node]];
        const textLength = text.length;
        writeFixed("<<", 2, gap, TOK_LTUPLE);
        if (textLength > 0) {
          let currentColumn = column;
          let totalLength = length;
          for (let position = 0; position < textLength; position++) {
            if (position > 0) {
              currentColumn += 2;
              totalLength += 2;
              if ((seenFixedMask & BIT_COMMA) === 0) markFixed(",", TOK_COMMA, BIT_COMMA);
            }
            const code = text.charCodeAt(position);
            if (code < 256) {
              const digits = ASCII_LENGTHS[code];
              currentColumn += digits;
              totalLength += digits;
              const bitId = asciiTokIds[code];
              const word = bitId >>> 5;
              const bit = 1 << (bitId & 31);
              if ((seenBits[word] & bit) === 0) {
                seenBits[word] |= bit;
                parsedTexts.push(ASCII_STRINGS[code]);
              }
            } else {
              const codeText = String(code);
              const digits = codeText.length;
              currentColumn += digits;
              totalLength += digits;
              const storeId = textIds.get(codeText);
              if (storeId !== undefined) {
                const bitId = TOK_STORE_BASE + storeId;
                const word = bitId >>> 5;
                const bit = 1 << (bitId & 31);
                if ((seenBits[word] & bit) === 0) markStoreIdSlow(storeId, word, bit);
              } else if (!emittedExtra.has(codeText)) {
                emittedExtra.add(codeText);
                parsedTexts.push(codeText);
              }
            }
          }
          column = currentColumn;
          length = totalLength;
        }
        writePostFixed(">>", 2, TOK_RTUPLE, BIT_RTUPLE);
        return;
      }
      case CODE_KINDS.Tuple:
        writeFixed("<<", 2, gap, TOK_LTUPLE);
        writeLayoutList(first, first + count);
        writePostFixed(">>", 2, TOK_RTUPLE, BIT_RTUPLE);
        return;
      case CODE_KINDS.SetEnumeration:
        writeFixed("{", 1, gap, TOK_LBRACE);
        writeLayoutList(first, first + count);
        writePostFixed("}", 1, TOK_RBRACE, BIT_RBRACE);
        return;
      case CODE_KINDS.Record: {
        writeFixed("[", 1, gap, TOK_LBRACKET);
        for (let index = 0; index < count; index++) {
          if (index > 0) writePostFixed(",", 1, TOK_COMMA, BIT_COMMA);
          const field = operands[first + index];
          const fieldNameId = names[field];
          writePostStoreId(fieldNameId, index === 0 ? 0 : 1);
          const fieldWord = fieldNameId >>> 5;
          const fieldBit = 1 << (fieldNameId & 31);
          if ((seenRecordFields[fieldWord] & fieldBit) === 0) {
            seenRecordFields[fieldWord] |= fieldBit;
            recordFields.push(texts[fieldNameId]);
          }
          writePostFixed("|->", 4, TOK_MAPSTO, BIT_MAPSTO);
          writeExpr(operands[firsts[field]], SPACE);
        }
        writePostFixed("]", 1, TOK_RBRACKET, BIT_RBRACKET);
        return;
      }
      case CODE_KINDS.Except: {
        writeFixed("[", 1, gap, TOK_LBRACKET);
        writeExpr(operands[first], NO_GAP);
        writePostFixed("EXCEPT", 7, TOK_EXCEPT, BIT_EXCEPT);
        const updateCount = count - 1;
        for (let updateIndex = 0; updateIndex < updateCount; updateIndex++) {
          if (updateIndex > 0) writePostFixed(",", 1, TOK_COMMA, BIT_COMMA);
          const update = operands[first + 1 + updateIndex];
          const updateFirst = firsts[update];
          const steps = counts[update] - 1;
          writePostFixed("!", 2, TOK_BANG, BIT_BANG);
          for (let index = 0; index < steps; index++) {
            const step = operands[updateFirst + index];
            if (kinds[step] === CODE_KINDS.FieldStep) {
              writePostFixed(".", 1, TOK_DOT, BIT_DOT);
              writePostStoreId(names[step], 0);
              continue;
            }
            writePostFixed("[", 1, TOK_LBRACKET, BIT_LBRACKET);
            const stepFirst = firsts[step];
            writeLayoutList(stepFirst, stepFirst + counts[step]);
            writePostFixed("]", 1, TOK_RBRACKET, BIT_RBRACKET);
          }
          writePostFixed("=", 2, TOK_EQ, BIT_EQ);
          writeExpr(operands[updateFirst + steps], SPACE);
        }
        writePostFixed("]", 1, TOK_RBRACKET, BIT_RBRACKET);
        return;
      }
      case CODE_KINDS.FunctionApplication:
        writeExpr(operands[first], gap);
        writePostFixed("[", 1, TOK_LBRACKET, BIT_LBRACKET);
        writeLayoutList(first + 1, first + count);
        writePostFixed("]", 1, TOK_RBRACKET, BIT_RBRACKET);
        return;
      case CODE_KINDS.FieldAccess:
        writeExpr(operands[first], gap);
        writePostFixed(".", 1, TOK_DOT, BIT_DOT);
        writePostStoreId(names[node], 0);
        return;
      case CODE_KINDS.FunctionConstruction:
        writeFixed("[", 1, gap, TOK_LBRACKET);
        writeLayoutBounds(first, first + count - 1, NO_GAP);
        writePostFixed("|->", 4, TOK_MAPSTO, BIT_MAPSTO);
        writeExpr(operands[first + count - 1], SPACE);
        writePostFixed("]", 1, TOK_RBRACKET, BIT_RBRACKET);
        return;
      case CODE_KINDS.Exists:
        writeFixed("\\E", 2, gap, TOK_EXISTS);
        writeLayoutBounds(first, first + count - 1, SPACE);
        writePostFixed(":", 2, TOK_COLON, BIT_COLON);
        writeExpr(operands[first + count - 1], SPACE);
        return;
      default:
        throw new TlaUnsupportedError(`tla-ts can't print a node of kind ${kinds[node]}`);
    }
  };

  const writeExpr = (root: CodeNode, rootGap: number): void => {
    let node = root;
    let gap = rootGap;
    let openCount = 0;
    for (;;) {
      const placementId = placements[node];
      let tokensGap = gap;
      let innerIndent = SPACE;
      if (placementId !== 0) {
        const placement = PLACEMENTS[placementId];
        const first = placement.indent === SPACE ? gap : placement.indent;
        if (placement.blankIndent >= 0) {
          line += 1;
          length += placement.blankIndent + 1;
          layout.blankLines.push(line);
          layout.blankIndents.push(placement.blankIndent);
        }
        tokensGap = first;
        if (placement.isParenthesized) {
          writeFixed("(", 1, first, TOK_LPAREN);
          openCount++;
          tokensGap = NO_GAP;
        }
        innerIndent = placement.innerIndent;
      }
      const kind = kinds[node];
      if (kind === CODE_KINDS.Identifier || kind === CODE_KINDS.Number) {
        writeStoreId(names[node], tokensGap);
        break;
      }
      if (kind === CODE_KINDS.FieldAccess) {
        const base = operands[firsts[node]];
        if (placements[base] === 0 && kinds[base] === CODE_KINDS.Identifier) {
          writeStoreId(names[base], tokensGap);
          writePostFixed(".", 1, TOK_DOT, BIT_DOT);
          writePostStoreId(names[node], 0);
          break;
        }
      }
      if (kind === CODE_KINDS.Let) {
        writeFixed("LET", 3, tokensGap, TOK_LET);
        const count = counts[node];
        const defCount = count - 1;
        const letFirst = firsts[node];
        for (let index = 0; index < defCount; index++) {
          const bodyNode = writeHeadOnly(operands[letFirst + index], SPACE);
          writeExpr(bodyNode, SPACE);
        }
        writeFixed("IN", 2, innerIndent, TOK_IN);
        node = operands[letFirst + defCount];
        gap = SPACE;
      } else if (kind === CODE_KINDS.If) {
        writeFixed("IF", 2, tokensGap, TOK_IF);
        const ifFirst = firsts[node];
        writeExpr(operands[ifFirst], SPACE);
        writePostFixed("THEN", 5, TOK_THEN, BIT_THEN);
        writeExpr(operands[ifFirst + 1], SPACE);
        writePostFixed("ELSE", 5, TOK_ELSE, BIT_ELSE);
        node = operands[ifFirst + 2];
        gap = SPACE;
      } else {
        writeLayoutTokens(node, tokensGap);
        break;
      }
    }
    while (openCount > 0) {
      writePostFixed(")", 1, TOK_RPAREN, BIT_RPAREN);
      openCount--;
    }
  };

  return (node: CodeNode) => {
    line = layout.line;
    column = layout.column;
    const placement = placements[node];
    const first = firsts[node];
    const params = counts[node] - 1;
    const nameId = names[node];
    const definitionName = texts[nameId];
    const indent = PLACEMENTS[placement].indent;
    const name = writeHeadStoreId(nameId, indent === SPACE ? NO_GAP : indent);
    let paramList: OperatorDefinition["params"];
    if (params === 0 || skipParams) {
      paramList = EMPTY_LAZY_PARAMS;
      if (params > 0) {
        for (let position = 0; position < params; position++) {
          if (position === 0) writeHeadFixed("(", 1, NO_GAP, TOK_LPAREN);
          else writeHeadFixed(",", 1, NO_GAP, TOK_COMMA);
          const paramId = names[operands[first + position]];
          writeHeadStoreId(paramId, position === 0 ? NO_GAP : SPACE);
        }
        writeHeadFixed(")", 1, NO_GAP, TOK_RPAREN);
      }
    } else {
      paramList = [];
      paramList.length = params;
      for (let position = 0; position < params; position++) {
        if (position === 0) writeHeadFixed("(", 1, NO_GAP, TOK_LPAREN);
        else writeHeadFixed(",", 1, NO_GAP, TOK_COMMA);
        const paramId = names[operands[first + position]];
        const token = writeHeadStoreId(paramId, position === 0 ? NO_GAP : SPACE);
        const paramLocation = new TokenLocation(lines[token], columns[token], positions);
        paramLocation.setRange(token, token);
        paramList[position] = {
          name: texts[paramId],
          arity: 0,
          location: paramLocation,
        };
      }
      writeHeadFixed(")", 1, NO_GAP, TOK_RPAREN);
    }
    const head = tokenCount - 1;
    writeHeadFixed("==", 2, SPACE, TOK_EQEQ);
    const bodyNode = operands[first + params];
    hasBodyStart = false;
    writeExpr(bodyNode, SPACE);
    const bodyStart = tokenCount;
    const bodyEndColumn = column - 1;
    if (bodyStartLine === line) {
      if (tokenCount === capacity) growTo(tokenCount + 1);
      lines[tokenCount] = bodyStartLine;
      columns[tokenCount] = bodyStartColumn;
      endColumns[tokenCount] = bodyEndColumn;
      tokenCount++;
    } else {
      if (tokenCount + 2 > capacity) growTo(tokenCount + 2);
      lines[tokenCount] = bodyStartLine;
      columns[tokenCount] = bodyStartColumn;
      endColumns[tokenCount] = bodyStartEndColumn;
      lines[tokenCount + 1] = line;
      columns[tokenCount + 1] = bodyEndColumn;
      endColumns[tokenCount + 1] = bodyEndColumn;
      tokenCount += 2;
    }
    layout.tokenCount = tokenCount;
    layout.line = line;
    layout.column = column;
    layout.length = length;
    return {
      definitionName,
      params: paramList,
      name,
      head,
      bodyStart,
      bodyNode,
      end: tokenCount,
    };
  };
};

interface StringChunkInfo {
  tokens: Token[];
  endToken: Token | undefined;
  parsedTexts: string[];
  lineCount: number;
  isFirst: boolean;
}

interface LazyIntlPartMeta {
  readonly name: string;
  readonly parsedTexts: readonly string[];
  readonly parsedStrings: readonly string[];
  readonly recordFields: readonly string[];
  readonly lineCount: number;
  readonly headEndColumn: number;
  readonly bodyStartLineOffset: number;
  readonly bodyStartColumn: number;
  readonly endLineOffset: number;
  readonly endColumn: number;
}

const LAZY_INTL_PART_RE = /^(Intl(?:Table|Shared|Learned)\d+) ==(?:\n| )/;
const WIDE_INTL_CHAR_RE = /[\u0100-\uffff]/;
const MAX_LAZY_INTL_CACHE = 512;
const lazyIntlPartCache = new Map<string, LazyIntlPartMeta | null>();

const getLazyIntlPartMeta = (part: string): LazyIntlPartMeta | undefined => {
  if (part.length < 64 || !LAZY_INTL_PART_RE.test(part)) return undefined;
  const cached = lazyIntlPartCache.get(part);
  if (cached !== undefined) {
    lazyIntlPartCache.delete(part);
    lazyIntlPartCache.set(part, cached);
    return cached ?? undefined;
  }
  let meta: LazyIntlPartMeta | null = null;
  if (!WIDE_INTL_CHAR_RE.test(part) && !/\b(?:INSTANCE|RECURSIVE)\b/.test(part)) {
    const rawTokens = tokenize(`---- MODULE _ ----\n${part}`);
    rawTokens.pop();
    const chunkTokens = rawTokens.slice(4);
    if (
      chunkTokens.length >= 3 &&
      chunkTokens[0].kind === "Identifier" &&
      chunkTokens[1].kind === "Operator" &&
      chunkTokens[1].text === "=="
    ) {
      const parsedTexts = getParsedTexts(chunkTokens);
      const parsedStrings: string[] = [];
      const seenStr = new Set<string>();
      const recordFields: string[] = [];
      const seenField = new Set<string>();
      for (let i = 0; i < chunkTokens.length; i++) {
        const token = chunkTokens[i];
        if (token.kind === "String" && !seenStr.has(token.text)) {
          seenStr.add(token.text);
          parsedStrings.push(token.text);
        } else if (
          token.kind === "Identifier" &&
          i + 1 < chunkTokens.length &&
          chunkTokens[i + 1].kind === "Operator" &&
          chunkTokens[i + 1].text === "|->" &&
          !seenField.has(token.text)
        ) {
          seenField.add(token.text);
          recordFields.push(token.text);
        }
      }
      const endTok = chunkTokens[chunkTokens.length - 1];
      meta = {
        name: chunkTokens[0].text,
        parsedTexts,
        parsedStrings,
        recordFields,
        lineCount: countLines(part),
        headEndColumn: chunkTokens[0].endColumn,
        bodyStartLineOffset: chunkTokens[2].line - 2,
        bodyStartColumn: chunkTokens[2].column,
        endLineOffset: endTok.line - 2,
        endColumn: endTok.endColumn,
      };
    }
  }
  if (lazyIntlPartCache.size >= MAX_LAZY_INTL_CACHE) {
    const oldest = lazyIntlPartCache.keys().next().value;
    if (oldest !== undefined) lazyIntlPartCache.delete(oldest);
  }
  lazyIntlPartCache.set(part, meta);
  return meta ?? undefined;
};

export const layOutStoredModule = (
  name: string,
  parts: readonly (string | CodeNode)[],
  onBuilt: LazyBodies["onBuilt"] = NO_OP_BUILT,
  cacheKey?: string,
) => {
  const store = getCodeStore();
  let treeCount = 0;
  let stringPartsLength = 0;
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index];
    if (typeof part === "string") stringPartsLength += part.length;
    else treeCount++;
  }
  const asciiBase = TOK_STORE_BASE + store.texts.length;
  const fixedTokIds = new Int32Array(FIXED_TOKEN_TEXTS.length);
  const fixedTextToIndex = new Map<string, number>();
  for (let index = 0; index < FIXED_TOKEN_TEXTS.length; index++) {
    const tokenText = FIXED_TOKEN_TEXTS[index];
    const storeId = store.textIds.get(tokenText);
    fixedTokIds[index] = storeId !== undefined ? TOK_STORE_BASE + storeId : index;
    fixedTextToIndex.set(tokenText, index);
  }
  const asciiTokIds = new Int32Array(256);
  for (let code = 0; code < 256; code++) {
    const storeId = store.textIds.get(ASCII_STRINGS[code]);
    asciiTokIds[code] = storeId !== undefined ? TOK_STORE_BASE + storeId : asciiBase + code;
  }
  const lookupBitId = (text: string): number => {
    const storeId = store.textIds.get(text);
    if (storeId !== undefined) return TOK_STORE_BASE + storeId;
    const fixedIndex = fixedTextToIndex.get(text);
    if (fixedIndex !== undefined) return fixedTokIds[fixedIndex];
    const textLength = text.length;
    if (textLength >= 1 && textLength <= 3) {
      const code = Number(text);
      if (code >= 0 && code < 256 && ASCII_STRINGS[code] === text) return asciiTokIds[code];
    }
    return -1;
  };
  const allowLazyIntlParts = cacheKey === undefined;
  const lazyIntlPartMetas: (LazyIntlPartMeta | undefined)[] | undefined = allowLazyIntlParts
    ? new Array(parts.length)
    : undefined;
  const stringChunks: StringChunkInfo[] = [];
  const stringPartUnindexed = new Set<string>();
  {
    let pending: string[] = [];
    let isFirstChunk = true;
    const collectChunk = () => {
      if (pending.length === 0) return;
      const chunk = pending.length === 1 ? pending[0] : pending.join("\n");
      let chunkLineCount = 0;
      for (let index = 0; index < pending.length; index++) {
        chunkLineCount += countLines(pending[index]);
      }
      const rawTokens = tokenize(isFirstChunk ? chunk : `---- MODULE _ ----\n${chunk}`);
      const endToken = rawTokens.pop();
      const startIndex = isFirstChunk ? 0 : 4;
      const chunkTokens = startIndex === 0 ? rawTokens : rawTokens.slice(startIndex);
      const chunkParsed = getParsedTexts(chunkTokens);
      for (let index = 0; index < chunkParsed.length; index++) {
        const parsedText = chunkParsed[index];
        if (lookupBitId(parsedText) === -1) stringPartUnindexed.add(parsedText);
      }
      stringChunks.push({
        tokens: chunkTokens,
        endToken,
        parsedTexts: chunkParsed,
        lineCount: chunkLineCount,
        isFirst: isFirstChunk,
      });
      if (chunkTokens.length > 0) isFirstChunk = false;
      pending = [];
    };
    for (let index = 0; index < parts.length; index++) {
      const part = parts[index];
      if (typeof part === "string") {
        if (allowLazyIntlParts && !isFirstChunk) {
          const meta = getLazyIntlPartMeta(part);
          if (meta !== undefined) {
            collectChunk();
            lazyIntlPartMetas![index] = meta;
            for (let pIndex = 0; pIndex < meta.parsedTexts.length; pIndex++) {
              const parsedText = meta.parsedTexts[pIndex];
              if (lookupBitId(parsedText) === -1) stringPartUnindexed.add(parsedText);
            }
            continue;
          }
        }
        pending.push(part);
      } else {
        collectChunk();
      }
    }
    collectChunk();
  }
  const tracker: StoredTextTracker = {
    seenBits: new Uint32Array((asciiBase + 256 + 31) >>> 5),
    fixedTokIds,
    asciiTokIds,
    fixedTextToIndex,
    stringPartUnindexed,
    emittedExtra: new Set<string>(),
    seenStrings: new Set<string>(),
    parsedTexts: [],
    parsedStrings: [],
    seenFixedMask: 0,
  };
  const addStringPartText = (text: string) => {
    const bitId = lookupBitId(text);
    if (bitId >= 0) {
      const word = bitId >>> 5;
      const bit = 1 << (bitId & 31);
      if ((tracker.seenBits[word] & bit) === 0) {
        tracker.seenBits[word] |= bit;
        tracker.parsedTexts.push(text);
      }
      const fixedIndex = fixedTextToIndex.get(text);
      if (fixedIndex !== undefined) tracker.seenFixedMask |= 1 << fixedIndex;
    } else if (!tracker.emittedExtra.has(text)) {
      tracker.emittedExtra.add(text);
      tracker.parsedTexts.push(text);
    }
  };
  const operatorFlags = buildOperatorFlags(store);
  const layout = new Layout(name, true, undefined, true, Math.max(1024, treeCount * 6));
  const bodyStarts = new Int32Array(treeCount);
  const definitionNodes = new Int32Array(treeCount);
  const bodyNodes = new Int32Array(treeCount);
  const shippedTrees = new Int32Array(treeCount * 3);
  const isLazyShells = treeCount > 256;
  const storedDefinitions: OperatorDefinition[] = [];
  if (!isLazyShells) storedDefinitions.length = treeCount;
  let lazyBodies!: LazyBodies;
  if (!isLazyShells) {
    lazyBodies = {
      build: (tree) => {
        const eqToken = bodyStarts[tree] - 1;
        const positions = layout.positions;
        const replay = new Layout(name, true, undefined, false, 64, true);
        replay.line = positions.lines[eqToken];
        replay.column = positions.endColumns[eqToken] + 1;
        return writeStoredExpression(store, bodyNodes[tree], SPACE, replay);
      },
      onBuilt,
      moduleName: name,
      stored: {
        code: store,
        definitionNodes,
        bodyNodes,
        definitions: storedDefinitions,
        cacheKey,
      },
    };
  }
  const layOutDefinition = createStoredLayouter(
    store,
    layout,
    operatorFlags,
    tracker,
    isLazyShells,
  );
  const tokens: Token[] = [];
  let lineCount = 0;
  let nextChunk = 0;
  let nextTree = 0;
  let isInStringRun = false;
  let lastEnd: Token | undefined;
  const flushNextChunk = () => {
    if (!isInStringRun) return;
    isInStringRun = false;
    const chunkInfo = stringChunks[nextChunk++];
    const startLine = lineCount + 1;
    const shift = chunkInfo.isFirst ? startLine - 1 : startLine - 2;
    const chunkTokens = chunkInfo.tokens;
    for (let index = 0; index < chunkTokens.length; index++) {
      const token = chunkTokens[index];
      if (shift !== 0) token.line += shift;
      tokens.push(token);
      if (token.kind === "String" && !tracker.seenStrings.has(token.text)) {
        tracker.seenStrings.add(token.text);
        tracker.parsedStrings.push(token.text);
      }
    }
    const chunkParsed = chunkInfo.parsedTexts;
    for (let index = 0; index < chunkParsed.length; index++) {
      addStringPartText(chunkParsed[index]);
    }
    const endToken = chunkInfo.endToken;
    if (endToken !== undefined && shift !== 0) endToken.line += shift;
    lastEnd = endToken;
    lineCount += chunkInfo.lineCount;
  };
  const lazyIntlTexts: string[] = [];
  const lazyIntlStartLines: number[] = [];
  const lazyIntlDefs: OperatorDefinition[] = [];
  const lazyIntlRecordFields: string[] = [];
  const lazyIntlBodies: LazyBodies = {
    build: (entryIndex) => {
      const partText = lazyIntlTexts[entryIndex];
      const startLine = lazyIntlStartLines[entryIndex];
      const rawTokens = tokenize(`---- MODULE ${name} ----\n${partText}\n====`);
      const shift = startLine - 2;
      if (shift !== 0) {
        for (let i = 4; i < rawTokens.length; i++) rawTokens[i].line += shift;
      }
      const parsed = parse("", "tlc", rawTokens);
      const def = parsed.definitions[0];
      if (def === undefined || def.kind !== "Operator") {
        throw new TlaUnsupportedError(
          `Expected lazy Intl operator definition at line ${startLine}`,
        );
      }
      return def.body;
    },
    onBuilt,
    moduleName: name,
  };
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index];
    if (typeof part === "string") {
      const intlMeta = lazyIntlPartMetas?.[index];
      if (intlMeta !== undefined) {
        flushNextChunk();
        lastEnd = undefined;
        const startLine = lineCount + 1;
        for (let pIndex = 0; pIndex < intlMeta.parsedStrings.length; pIndex++) {
          const text = intlMeta.parsedStrings[pIndex];
          if (!tracker.seenStrings.has(text)) {
            tracker.seenStrings.add(text);
            tracker.parsedStrings.push(text);
          }
        }
        for (let pIndex = 0; pIndex < intlMeta.parsedTexts.length; pIndex++) {
          addStringPartText(intlMeta.parsedTexts[pIndex]);
        }
        for (let fIndex = 0; fIndex < intlMeta.recordFields.length; fIndex++) {
          lazyIntlRecordFields.push(intlMeta.recordFields[fIndex]);
        }
        const entryIndex = lazyIntlTexts.length;
        lazyIntlTexts.push(part);
        lazyIntlStartLines.push(startLine);
        const endLine = startLine + intlMeta.endLineOffset;
        const shell = createLazyStoredShell(
          intlMeta.name,
          EMPTY_LAZY_PARAMS,
          {
            module: name,
            start: { line: startLine, column: 1 },
            end: { line: startLine, column: intlMeta.headEndColumn },
          },
          {
            module: name,
            start: {
              line: startLine + intlMeta.bodyStartLineOffset,
              column: intlMeta.bodyStartColumn,
            },
            end: { line: endLine, column: intlMeta.endColumn },
          },
          {
            line: startLine,
            column: 1,
            range: {
              module: name,
              start: { line: startLine, column: 1 },
              end: { line: endLine, column: intlMeta.endColumn },
            },
          },
          lazyIntlBodies,
          entryIndex,
        );
        markPureConstantLazyDefinition(shell);
        lazyIntlDefs.push(shell);
        lineCount += intlMeta.lineCount;
        continue;
      }
      isInStringRun = true;
      continue;
    }
    flushNextChunk();
    lastEnd = undefined;
    const treeLine = lineCount + 1;
    layout.line = treeLine;
    layout.column = 1;
    const start = layout.tokenCount;
    const tree = nextTree++;
    const written = layOutDefinition(part);
    const end = written.end;
    bodyStarts[tree] = written.bodyStart;
    definitionNodes[tree] = part;
    bodyNodes[tree] = written.bodyNode;
    const base = tree * 3;
    shippedTrees[base] = start;
    shippedTrees[base + 1] = end;
    shippedTrees[base + 2] = treeLine;
    if (!isLazyShells) {
      storedDefinitions[tree] = createLazyStoredShell(
        written.definitionName,
        written.params,
        layout.getRange(written.name, written.head),
        layout.getRange(written.bodyStart, end - 1),
        layout.getLocation(written.name, written.name, end - 1),
        lazyBodies,
        tree,
      );
    }
    if (layout.line > lineCount) lineCount = layout.line;
  }
  flushNextChunk();
  const finalEndToken: Token = lastEnd ?? {
    kind: "End",
    text: "",
    spelling: undefined,
    line: Math.max(1, lineCount),
    column: 1,
    endColumn: 1,
  };
  tokens.push(finalEndToken);
  for (const parsedText of getParsedTexts([finalEndToken])) {
    addStringPartText(parsedText);
  }
  const module = parse("", "tlc", tokens);
  const recursiveNames = getRecursiveNames(module);
  const recursiveSet = recursiveNames.length > 0 ? new Set(recursiveNames) : undefined;
  const shippedLines = layout.positions.lines.subarray(0, layout.tokenCount);
  const shippedColumns = layout.positions.columns.subarray(0, layout.tokenCount);
  const shippedEndColumns = layout.positions.endColumns.subarray(0, layout.tokenCount);
  const recordFields = [
    ...new Set([...module.recordFields, ...layout.recordFields, ...lazyIntlRecordFields]),
  ].sort();
  const baseModule =
    lazyIntlDefs.length > 0 ? mergeDefinitions(module, lazyIntlDefs, recordFields) : module;
  let mergedModule: Module;
  let treesOut: OperatorDefinition[];
  if (isLazyShells) {
    const positions: GrowingPositions = {
      module: name,
      lines: shippedLines,
      columns: shippedColumns,
      endColumns: shippedEndColumns,
    };
    const storeFirsts = store.firsts;
    const storeCounts = store.counts;
    const storeTexts = store.texts;
    const storeNames = store.names;
    const storeOperands = store.operands;
    const makeShell = (tree: number): OperatorDefinition => {
      const part = definitionNodes[tree];
      const base = 3 * tree;
      const start = shippedTrees[base];
      const end = shippedTrees[base + 1];
      const first = storeFirsts[part];
      const paramCount = storeCounts[part] - 1;
      const headToken = paramCount === 0 ? start : start + 2 * paramCount + 1;
      const bodyStart = bodyStarts[tree];
      let params: OperatorDefinition["params"];
      if (paramCount === 0) {
        params = EMPTY_LAZY_PARAMS;
      } else if (paramCount === 1) {
        const t0 = start + 2;
        params = [
          {
            name: storeTexts[storeNames[storeOperands[first]]],
            arity: 0,
            location: new TokenLocation(shippedLines[t0], shippedColumns[t0], positions, t0, t0),
          },
        ];
      } else if (paramCount === 2) {
        const t0 = start + 2;
        const t1 = start + 4;
        params = [
          {
            name: storeTexts[storeNames[storeOperands[first]]],
            arity: 0,
            location: new TokenLocation(shippedLines[t0], shippedColumns[t0], positions, t0, t0),
          },
          {
            name: storeTexts[storeNames[storeOperands[first + 1]]],
            arity: 0,
            location: new TokenLocation(shippedLines[t1], shippedColumns[t1], positions, t1, t1),
          },
        ];
      } else {
        // eslint-disable-next-line unicorn/no-new-array
        params = new Array<OperatorDefinition["params"][number]>(paramCount);
        for (let position = 0; position < paramCount; position++) {
          const token = start + 2 * position + 2;
          params[position] = {
            name: storeTexts[storeNames[storeOperands[first + position]]],
            arity: 0,
            location: new TokenLocation(
              shippedLines[token],
              shippedColumns[token],
              positions,
              token,
              token,
            ),
          };
        }
      }
      const defName = storeTexts[storeNames[part]];
      const shell = createLazyStoredShell(
        defName,
        params,
        new TokenRange(name, positions, start, headToken),
        new TokenRange(name, positions, bodyStart, end - 1),
        new TokenLocation(shippedLines[start], shippedColumns[start], positions, start, end - 1),
        lazyBodies,
        tree,
      );
      if (recursiveSet !== undefined && recursiveSet.has(defName)) shell.isRecursive = true;
      return shell;
    };
    const lazyDefs = createLazyArrayProxy(treeCount, makeShell);
    lazyBodies = {
      build: (tree) => {
        const eqToken = bodyStarts[tree] - 1;
        const replay = new Layout(name, true, undefined, false, 64, true);
        replay.line = positions.lines[eqToken];
        replay.column = positions.endColumns[eqToken] + 1;
        return writeStoredExpression(store, bodyNodes[tree], SPACE, replay);
      },
      onBuilt,
      moduleName: name,
      stored: {
        code: store,
        definitionNodes,
        bodyNodes,
        definitions: lazyDefs,
        cacheKey,
      },
    };
    mergedModule = mergeLazyDefinitions(
      baseModule,
      lazyDefs,
      treeCount,
      recordFields,
      shippedTrees,
      lazyBodies,
      store,
      definitionNodes,
    );
    treesOut = lazyDefs;
  } else {
    if (recursiveSet !== undefined) {
      for (let index = 0; index < storedDefinitions.length; index++) {
        const def = storedDefinitions[index];
        if (recursiveSet.has(def.name)) def.isRecursive = true;
      }
    }
    mergedModule = mergeDefinitions(baseModule, storedDefinitions, recordFields, shippedTrees);
    treesOut = storedDefinitions;
  }
  return {
    module: mergedModule,
    stringModule: module,
    texts: { parsed: tracker.parsedTexts, strings: tracker.parsedStrings },
    trees: treesOut,
    shipped: {
      lines: shippedLines,
      columns: shippedColumns,
      endColumns: shippedEndColumns,
      trees: shippedTrees,
      recordFields,
    },
    length: stringPartsLength + layout.length + parts.length - 1,
    getText: () => printStoredModule(name, store, parts),
  };
};

export const printStoredModule = (
  name: string,
  store: CodeStore,
  parts: readonly (string | CodeNode)[],
): string => {
  const printLayout = new Layout(name, false);
  let printLineCount = 0;
  return parts
    .map((part) => {
      if (typeof part === "string") {
        printLineCount += countLines(part);
        return part;
      }
      const treeLine = printLineCount + 1;
      printLayout.line = treeLine;
      printLayout.column = 1;
      const start = printLayout.getCount();
      writeStoredDefinition(store, part, NO_GAP, printLayout);
      if (printLayout.line > printLineCount) printLineCount = printLayout.line;
      return printLayout.print(start, printLayout.getCount(), treeLine);
    })
    .join("\n");
};

export interface ShippedLayout {
  lines: Int32Array;
  columns: Int32Array;
  endColumns: Int32Array;
  trees: Int32Array;
  recordFields: string[];
}

const mergeLazyDefinitions = (
  module: Module,
  definitions: OperatorDefinition[],
  treeCount: number,
  recordFields: string[],
  shippedTrees: Int32Array,
  lazyBodies: LazyBodies,
  store: CodeStore,
  definitionNodes: Int32Array,
  treeNameIndex?: TreeNameIndex,
): Module => {
  const leftDefs = module.definitions;
  let mergedDefs: Module["definitions"];
  let defMap: Int32Array | undefined;
  let extraPositions: number[] | undefined;
  if (leftDefs.length === 0) {
    mergedDefs = definitions;
  } else {
    const map = new Int32Array(leftDefs.length + treeCount);
    extraPositions = [];
    let written = 0;
    let position = 0;
    for (let i = 0; i < leftDefs.length; i++) {
      const itemLine = leftDefs[i].location.line;
      while (position < treeCount && shippedTrees[3 * position + 2] < itemLine) {
        map[written++] = position++;
      }
      extraPositions.push(written);
      map[written++] = -(i + 1);
    }
    while (position < treeCount) map[written++] = position++;
    defMap = map;
    mergedDefs = createLazyArrayProxy(map.length, (index) => {
      const m = map[index];
      return m >= 0 ? definitions[m] : leftDefs[-m - 1];
    });
  }

  const leftUnits = module.units;
  const unitMap = new Int32Array(leftUnits.length + treeCount);
  {
    let written = 0;
    let position = 0;
    for (let i = 0; i < leftUnits.length; i++) {
      const itemLine = getModuleUnitLocation(leftUnits[i]).line;
      while (position < treeCount && shippedTrees[3 * position + 2] < itemLine) {
        unitMap[written++] = position++;
      }
      unitMap[written++] = -(i + 1);
    }
    while (position < treeCount) unitMap[written++] = position++;
  }
  const mergedUnits = createLazyArrayProxy<ModuleUnit>(unitMap.length, (index) => {
    const m = unitMap[index];
    return m >= 0 ? { kind: "Definition", definition: definitions[m] } : leftUnits[-m - 1];
  });

  const storeTexts = store.texts;
  const storeNames = store.names;
  const storeCounts = store.counts;
  let isAllSimpleOperators = true;
  for (let i = 0; i < leftDefs.length; i++) {
    const def = leftDefs[i];
    if (def.kind !== "Operator" || def.isLocal) {
      isAllSimpleOperators = false;
      break;
    }
  }
  const stored = lazyBodies.stored;
  if (stored !== undefined) {
    const getTreeNameAt = (tree: number) => storeTexts[storeNames[definitionNodes[tree]]];
    registerLazyDefinitionList(mergedDefs, {
      stored,
      lazyBodies,
      treeCount,
      map: defMap,
      unitMap,
      extraDefs: leftDefs,
      extraPositions,
      extraUnits: leftUnits,
      isAllSimpleOperators,
      getNameAt:
        defMap === undefined
          ? getTreeNameAt
          : (index: number) => {
              const m = defMap[index];
              return m >= 0 ? storeTexts[storeNames[definitionNodes[m]]] : leftDefs[-m - 1].name;
            },
      getTreeNameAt,
      isLocalAt:
        defMap === undefined
          ? () => false
          : (index: number) => {
              const m = defMap[index];
              return m >= 0 ? false : leftDefs[-m - 1].isLocal;
            },
      isZeroArityAt:
        defMap === undefined
          ? (index: number) => storeCounts[definitionNodes[index]] === 1
          : (index: number) => {
              const m = defMap[index];
              if (m >= 0) return storeCounts[definitionNodes[m]] === 1;
              const def = leftDefs[-m - 1];
              return def.kind === "Operator" && def.params.length === 0;
            },
      treeNameIndex,
    });
  }

  return {
    ...module,
    definitions: mergedDefs,
    units: mergedUnits,
    recordFields,
  };
};

import type { LazyProgramHeader } from "./module-unit";

export const layOutLazyModuleFromHeader = (
  name: string,
  header: LazyProgramHeader,
  cachedStringModule: Module,
  onBuilt: LazyBodies["onBuilt"],
  cacheKey?: string,
  treeNameIndex?: TreeNameIndex,
) => {
  const treeCount = header.treeCount;
  const recursiveNames = getRecursiveNames(cachedStringModule);
  const recursiveSet = recursiveNames.length > 0 ? new Set(recursiveNames) : undefined;
  interface LoadedBodyState {
    readonly store: CodeStore;
    readonly positions: GrowingPositions;
    readonly bodyStarts: Int32Array;
    readonly definitionNodes: Int32Array;
    readonly bodyNodes: Int32Array;
    readonly shippedTrees: Int32Array;
    readonly shippedLines: Int32Array;
    readonly shippedColumns: Int32Array;
  }
  let loaded: LoadedBodyState | undefined;
  const ensureBody = (): LoadedBodyState => {
    if (loaded !== undefined) return loaded;
    const body = header.loadBody();
    const store = createCodeStoreFromRows(body.rows);
    const shipped = body.shipped;
    const positions: GrowingPositions = {
      module: name,
      lines: shipped.lines,
      columns: shipped.columns,
      endColumns: shipped.endColumns,
    };
    const bodyStarts = new Int32Array(treeCount);
    const definitionNodes = new Int32Array(treeCount);
    const bodyNodes = new Int32Array(treeCount);
    const storeFirsts = store.firsts;
    const storeCounts = store.counts;
    const storeOperands = store.operands;
    const shippedTrees = shipped.trees;
    let nextTree = 0;
    const parts = body.parts;
    for (let partIndex = 0; partIndex < parts.length; partIndex++) {
      const part = parts[partIndex];
      if (typeof part === "string") continue;
      const start = shippedTrees[3 * nextTree];
      const first = storeFirsts[part];
      const paramCount = storeCounts[part] - 1;
      bodyStarts[nextTree] = (paramCount === 0 ? start : start + 2 * paramCount + 1) + 2;
      definitionNodes[nextTree] = part;
      bodyNodes[nextTree] = storeOperands[first + paramCount];
      nextTree++;
    }
    loaded = {
      store,
      positions,
      bodyStarts,
      definitionNodes,
      bodyNodes,
      shippedTrees,
      shippedLines: shipped.lines,
      shippedColumns: shipped.columns,
    };
    return loaded;
  };
  let lazyBodies!: LazyBodies;
  const makeShell = (tree: number): OperatorDefinition => {
    const state = ensureBody();
    const store = state.store;
    const part = state.definitionNodes[tree];
    const base = 3 * tree;
    const start = state.shippedTrees[base];
    const end = state.shippedTrees[base + 1];
    const first = store.firsts[part];
    const paramCount = store.counts[part] - 1;
    const headToken = paramCount === 0 ? start : start + 2 * paramCount + 1;
    const bodyStart = state.bodyStarts[tree];
    const storeTexts = store.texts;
    const storeNames = store.names;
    const storeOperands = store.operands;
    const shippedLines = state.shippedLines;
    const shippedColumns = state.shippedColumns;
    const positions = state.positions;
    let params: OperatorDefinition["params"];
    if (paramCount === 0) {
      params = EMPTY_LAZY_PARAMS;
    } else if (paramCount === 1) {
      const t0 = start + 2;
      params = [
        {
          name: storeTexts[storeNames[storeOperands[first]]],
          arity: 0,
          location: new TokenLocation(shippedLines[t0], shippedColumns[t0], positions, t0, t0),
        },
      ];
    } else if (paramCount === 2) {
      const t0 = start + 2;
      const t1 = start + 4;
      params = [
        {
          name: storeTexts[storeNames[storeOperands[first]]],
          arity: 0,
          location: new TokenLocation(shippedLines[t0], shippedColumns[t0], positions, t0, t0),
        },
        {
          name: storeTexts[storeNames[storeOperands[first + 1]]],
          arity: 0,
          location: new TokenLocation(shippedLines[t1], shippedColumns[t1], positions, t1, t1),
        },
      ];
    } else {
      // eslint-disable-next-line unicorn/no-new-array
      params = new Array<OperatorDefinition["params"][number]>(paramCount);
      for (let position = 0; position < paramCount; position++) {
        const token = start + 2 * position + 2;
        params[position] = {
          name: storeTexts[storeNames[storeOperands[first + position]]],
          arity: 0,
          location: new TokenLocation(
            shippedLines[token],
            shippedColumns[token],
            positions,
            token,
            token,
          ),
        };
      }
    }
    const defName = storeTexts[storeNames[part]];
    const shell = createLazyStoredShell(
      defName,
      params,
      new TokenRange(name, positions, start, headToken),
      new TokenRange(name, positions, bodyStart, end - 1),
      new TokenLocation(shippedLines[start], shippedColumns[start], positions, start, end - 1),
      lazyBodies,
      tree,
    );
    if (recursiveSet !== undefined && recursiveSet.has(defName)) shell.isRecursive = true;
    return shell;
  };
  const definitions = createLazyArrayProxy(treeCount, makeShell);
  const stored: LazyStoredCode = {
    get code() {
      return ensureBody().store;
    },
    get definitionNodes() {
      return ensureBody().definitionNodes;
    },
    get bodyNodes() {
      return ensureBody().bodyNodes;
    },
    definitions,
    cacheKey,
    treeNameIndex,
    simpleCheckFlags: header.simpleCheckFlags,
  };
  lazyBodies = {
    build: (tree) => {
      const state = ensureBody();
      const eqToken = state.bodyStarts[tree] - 1;
      const replay = new Layout(name, true, undefined, false, 64, true);
      replay.line = state.positions.lines[eqToken];
      replay.column = state.positions.endColumns[eqToken] + 1;
      return writeStoredExpression(state.store, state.bodyNodes[tree], SPACE, replay);
    },
    onBuilt,
    moduleName: name,
    stored,
  };
  const leftDefs = cachedStringModule.definitions;
  let mergedDefs: Module["definitions"];
  let defMap: Int32Array | undefined;
  let extraPositions: number[] | undefined;
  if (leftDefs.length === 0) {
    mergedDefs = definitions;
  } else {
    const breaks = header.extraDefTreeBreaks;
    const map = new Int32Array(leftDefs.length + treeCount);
    extraPositions = [];
    let written = 0;
    let position = 0;
    for (let i = 0; i < leftDefs.length; i++) {
      const breakAt = breaks[i];
      while (position < breakAt) map[written++] = position++;
      extraPositions.push(written);
      map[written++] = -(i + 1);
    }
    while (position < treeCount) map[written++] = position++;
    defMap = map;
    mergedDefs = createLazyArrayProxy(map.length, (index) => {
      const m = map[index];
      return m >= 0 ? definitions[m] : leftDefs[-m - 1];
    });
  }
  const leftUnits = cachedStringModule.units;
  const unitMap = new Int32Array(leftUnits.length + treeCount);
  {
    const breaks = header.extraUnitTreeBreaks;
    let written = 0;
    let position = 0;
    for (let i = 0; i < leftUnits.length; i++) {
      const breakAt = breaks[i];
      while (position < breakAt) unitMap[written++] = position++;
      unitMap[written++] = -(i + 1);
    }
    while (position < treeCount) unitMap[written++] = position++;
  }
  const mergedUnits = createLazyArrayProxy<ModuleUnit>(unitMap.length, (index) => {
    const m = unitMap[index];
    return m >= 0 ? { kind: "Definition", definition: definitions[m] } : leftUnits[-m - 1];
  });
  let isAllSimpleOperators = true;
  for (let i = 0; i < leftDefs.length; i++) {
    const def = leftDefs[i];
    if (def.kind !== "Operator" || def.isLocal) {
      isAllSimpleOperators = false;
      break;
    }
  }
  const rowTexts = header.rowTexts;
  const treeNameTextIds = header.treeNameTextIds;
  const treeArities = header.treeArities;
  const getTreeNameAt = (tree: number) => rowTexts[treeNameTextIds[tree]];
  registerLazyDefinitionList(mergedDefs, {
    stored,
    lazyBodies,
    treeCount,
    map: defMap,
    unitMap,
    extraDefs: leftDefs,
    extraPositions,
    extraUnits: leftUnits,
    isAllSimpleOperators,
    getNameAt:
      defMap === undefined
        ? getTreeNameAt
        : (index: number) => {
            const m = defMap[index];
            return m >= 0 ? rowTexts[treeNameTextIds[m]] : leftDefs[-m - 1].name;
          },
    getTreeNameAt,
    isLocalAt:
      defMap === undefined
        ? () => false
        : (index: number) => {
            const m = defMap[index];
            return m >= 0 ? false : leftDefs[-m - 1].isLocal;
          },
    isZeroArityAt:
      defMap === undefined
        ? (index: number) => treeArities[index] === 0
        : (index: number) => {
            const m = defMap[index];
            if (m >= 0) return treeArities[m] === 0;
            const def = leftDefs[-m - 1];
            return def.kind === "Operator" && def.params.length === 0;
          },
    getArityAt:
      defMap === undefined
        ? (index: number) => {
            const a = treeArities[index];
            return a < 255 ? a : undefined;
          }
        : (index: number) => {
            const m = defMap[index];
            if (m >= 0) {
              const a = treeArities[m];
              return a < 255 ? a : undefined;
            }
            const def = leftDefs[-m - 1];
            return def.kind === "Operator" ? def.params.length : 0;
          },
    treeNameIndex,
  });
  return {
    module: {
      ...cachedStringModule,
      definitions: mergedDefs,
      units: mergedUnits,
      recordFields: header.recordFields,
    },
    trees: definitions,
  };
};

export const layOutLazyModule = (
  name: string,
  parts: readonly (string | CodeNode)[],
  shipped: ShippedLayout,
  onBuilt: LazyBodies["onBuilt"],
  cacheKey?: string,
  cachedStringModule?: Module,
  treeNameIndex?: TreeNameIndex,
) => {
  const store = getCodeStore();
  const positions: GrowingPositions = {
    module: name,
    lines: shipped.lines,
    columns: shipped.columns,
    endColumns: shipped.endColumns,
  };
  const treeCount = shipped.trees.length / 3;
  const bodyStarts = new Int32Array(treeCount);
  const definitionNodes = new Int32Array(treeCount);
  const bodyNodes = new Int32Array(treeCount);
  const storeFirsts = store.firsts;
  const storeCounts = store.counts;
  const storeNames = store.names;
  const storeOperands = store.operands;
  const storeTexts = store.texts;
  const shippedTrees = shipped.trees;
  const shippedLines = shipped.lines;
  const shippedColumns = shipped.columns;
  const recordTree = (tree: number, part: CodeNode): number => {
    const base = 3 * tree;
    const start = shippedTrees[base];
    const end = shippedTrees[base + 1];
    const first = storeFirsts[part];
    const paramCount = storeCounts[part] - 1;
    const headToken = paramCount === 0 ? start : start + 2 * paramCount + 1;
    bodyStarts[tree] = headToken + 2;
    definitionNodes[tree] = part;
    bodyNodes[tree] = storeOperands[first + paramCount];
    return shippedLines[end - 1];
  };
  let module: Module;
  if (cachedStringModule !== undefined) {
    let nextTree = 0;
    for (let partIndex = 0; partIndex < parts.length; partIndex++) {
      const part = parts[partIndex];
      if (typeof part === "string") continue;
      const start = shippedTrees[3 * nextTree];
      const first = storeFirsts[part];
      const paramCount = storeCounts[part] - 1;
      bodyStarts[nextTree] = (paramCount === 0 ? start : start + 2 * paramCount + 1) + 2;
      definitionNodes[nextTree] = part;
      bodyNodes[nextTree] = storeOperands[first + paramCount];
      nextTree++;
    }
    module = cachedStringModule;
  } else {
    const tokens: Token[] = [];
    let lineCount = 0;
    let nextTree = 0;
    let pendingStrings: string[] = [];
    let pendingStartLine = 1;
    let lastEnd: Token | undefined;
    const flushStrings = () => {
      if (pendingStrings.length === 0) return;
      const chunk = pendingStrings.length === 1 ? pendingStrings[0] : pendingStrings.join("\n");
      lastEnd = tokenizeStringChunk(chunk, pendingStartLine, tokens);
      pendingStrings = [];
    };
    for (let partIndex = 0; partIndex < parts.length; partIndex++) {
      const part = parts[partIndex];
      if (typeof part === "string") {
        if (pendingStrings.length === 0) pendingStartLine = lineCount + 1;
        pendingStrings.push(part);
        lineCount += countLines(part);
        continue;
      }
      flushStrings();
      lastEnd = undefined;
      const treeEndLine = recordTree(nextTree++, part);
      if (treeEndLine > lineCount) lineCount = treeEndLine;
    }
    flushStrings();
    if (lastEnd !== undefined) {
      tokens.push(lastEnd);
    } else {
      tokens.push({
        kind: "End",
        text: "",
        spelling: undefined,
        line: Math.max(1, lineCount),
        column: 1,
        endColumn: 1,
      });
    }
    module = parse("", "tlc", tokens);
  }
  const recursiveNames = getRecursiveNames(module);
  const recursiveSet = recursiveNames.length > 0 ? new Set(recursiveNames) : undefined;
  let lazyBodies!: LazyBodies;
  const makeShell = (tree: number): OperatorDefinition => {
    const part = definitionNodes[tree];
    const base = 3 * tree;
    const start = shippedTrees[base];
    const end = shippedTrees[base + 1];
    const first = storeFirsts[part];
    const paramCount = storeCounts[part] - 1;
    const headToken = paramCount === 0 ? start : start + 2 * paramCount + 1;
    const bodyStart = bodyStarts[tree];
    let params: OperatorDefinition["params"];
    if (paramCount === 0) {
      params = EMPTY_LAZY_PARAMS;
    } else if (paramCount === 1) {
      const t0 = start + 2;
      params = [
        {
          name: storeTexts[storeNames[storeOperands[first]]],
          arity: 0,
          location: new TokenLocation(shippedLines[t0], shippedColumns[t0], positions, t0, t0),
        },
      ];
    } else if (paramCount === 2) {
      const t0 = start + 2;
      const t1 = start + 4;
      params = [
        {
          name: storeTexts[storeNames[storeOperands[first]]],
          arity: 0,
          location: new TokenLocation(shippedLines[t0], shippedColumns[t0], positions, t0, t0),
        },
        {
          name: storeTexts[storeNames[storeOperands[first + 1]]],
          arity: 0,
          location: new TokenLocation(shippedLines[t1], shippedColumns[t1], positions, t1, t1),
        },
      ];
    } else {
      // eslint-disable-next-line unicorn/no-new-array
      params = new Array<OperatorDefinition["params"][number]>(paramCount);
      for (let position = 0; position < paramCount; position++) {
        const token = start + 2 * position + 2;
        params[position] = {
          name: storeTexts[storeNames[storeOperands[first + position]]],
          arity: 0,
          location: new TokenLocation(
            shippedLines[token],
            shippedColumns[token],
            positions,
            token,
            token,
          ),
        };
      }
    }
    const defName = storeTexts[storeNames[part]];
    const shell = createLazyStoredShell(
      defName,
      params,
      new TokenRange(name, positions, start, headToken),
      new TokenRange(name, positions, bodyStart, end - 1),
      new TokenLocation(shippedLines[start], shippedColumns[start], positions, start, end - 1),
      lazyBodies,
      tree,
    );
    if (recursiveSet !== undefined && recursiveSet.has(defName)) shell.isRecursive = true;
    return shell;
  };
  if (treeCount <= 256) {
    // eslint-disable-next-line unicorn/no-new-array
    const eagerDefs = new Array<OperatorDefinition>(treeCount);
    lazyBodies = {
      build: (tree) => {
        const eqToken = bodyStarts[tree] - 1;
        const replay = new Layout(name, true, undefined, false, 64, true);
        replay.line = positions.lines[eqToken];
        replay.column = positions.endColumns[eqToken] + 1;
        return writeStoredExpression(store, bodyNodes[tree], SPACE, replay);
      },
      onBuilt,
      moduleName: name,
      stored: {
        code: store,
        definitionNodes,
        bodyNodes,
        definitions: eagerDefs,
        cacheKey,
      },
    };
    for (let tree = 0; tree < treeCount; tree++) eagerDefs[tree] = makeShell(tree);
    return {
      module: mergeDefinitions(module, eagerDefs, shipped.recordFields, shippedTrees),
      trees: eagerDefs,
    };
  }
  const definitions = createLazyArrayProxy(treeCount, makeShell);
  lazyBodies = {
    build: (tree) => {
      const eqToken = bodyStarts[tree] - 1;
      const replay = new Layout(name, true, undefined, false, 64, true);
      replay.line = positions.lines[eqToken];
      replay.column = positions.endColumns[eqToken] + 1;
      return writeStoredExpression(store, bodyNodes[tree], SPACE, replay);
    },
    onBuilt,
    moduleName: name,
    stored: {
      code: store,
      definitionNodes,
      bodyNodes,
      definitions,
      cacheKey,
      treeNameIndex,
    },
  };
  return {
    module: mergeLazyDefinitions(
      module,
      definitions,
      treeCount,
      shipped.recordFields,
      shippedTrees,
      lazyBodies,
      store,
      definitionNodes,
      treeNameIndex,
    ),
    trees: definitions,
  };
};

const layOutParts = <Tree>(
  name: string,
  parts: readonly (string | Tree)[],
  writeTree: (tree: Tree, layout: Layout) => OperatorDefinition,
) => {
  const layout = new Layout(name, true);
  const tokens: Token[] = [];
  const trees: LaidOutTree[] = [];
  let lineCount = 0;
  let pendingStrings: string[] = [];
  let pendingStartLine = 1;
  let lastEnd: Token | undefined;
  const flushStrings = () => {
    if (pendingStrings.length === 0) return;
    const chunk = pendingStrings.length === 1 ? pendingStrings[0] : pendingStrings.join("\n");
    lastEnd = tokenizeStringChunk(chunk, pendingStartLine, tokens);
    pendingStrings = [];
  };
  for (const part of parts) {
    if (typeof part === "string") {
      if (pendingStrings.length === 0) pendingStartLine = lineCount + 1;
      pendingStrings.push(part);
      lineCount += countLines(part);
      continue;
    }
    flushStrings();
    lastEnd = undefined;
    const treeLine = lineCount + 1;
    layout.line = treeLine;
    layout.column = 1;
    const start = layout.getCount();
    const definition = writeTree(part, layout);
    trees.push({
      definition,
      start,
      end: layout.getCount(),
      line: treeLine,
      uniqueEnd: layout.uniqueTexts?.length ?? 0,
    });
    if (layout.line > lineCount) lineCount = layout.line;
  }
  flushStrings();
  if (lastEnd !== undefined) {
    tokens.push(lastEnd);
  } else {
    tokens.push({
      kind: "End",
      text: "",
      spelling: undefined,
      line: Math.max(1, lineCount),
      column: 1,
      endColumn: 1,
    });
  }
  const module = parse("", "tlc", tokens);
  const recursive = new Set(getRecursiveNames(module));
  for (const tree of trees) {
    tree.definition.isRecursive = recursive.has(tree.definition.name);
  }
  const texts = getModuleTexts(tokens, trees, layout);
  const definitions = trees.map((tree) => tree.definition);
  const recordFields = [...new Set([...module.recordFields, ...layout.recordFields])].sort();
  const shippedTrees = new Int32Array(trees.length * 3);
  for (let index = 0; index < trees.length; index++) {
    const tree = trees[index];
    const base = index * 3;
    shippedTrees[base] = tree.start;
    shippedTrees[base + 1] = tree.end;
    shippedTrees[base + 2] = tree.line;
  }
  return {
    module: mergeDefinitions(module, definitions, recordFields),
    texts,
    trees: definitions,
    shipped: {
      lines: layout.positions.lines.subarray(0, layout.getCount()),
      columns: layout.positions.columns.subarray(0, layout.getCount()),
      endColumns: layout.positions.endColumns.subarray(0, layout.getCount()),
      trees: shippedTrees,
      recordFields,
    },
    length:
      parts.reduce((total, part) => total + (typeof part === "string" ? part.length : 0), 0) +
      layout.length +
      parts.length -
      1,
    getText: () => {
      let tree = 0;
      return parts
        .map((part) => {
          if (typeof part === "string") return part;
          const laidOut = trees[tree];
          tree += 1;
          return layout.print(laidOut.start, laidOut.end, laidOut.line);
        })
        .join("\n");
    },
  };
};
