import type { Bound, BoundPattern, Definition, ExceptPathStep, Expression } from "./ast";
import { TlaUnsupportedError } from "./errors";
import { INFIX_OPERATORS } from "./parser";

const PREFIX_OPERATORS = new Map([
  ["~", { text: "~", precedence: 4 }],
  ["-.", { text: "-", precedence: 12 }],
  ["DOMAIN", { text: "DOMAIN ", precedence: 9 }],
  ["SUBSET", { text: "SUBSET ", precedence: 8 }],
  ["UNION", { text: "UNION ", precedence: 8 }],
]);

const JUNCTION_PRECEDENCE = 3;

const PRODUCT = { low: 10, high: 13 };

const TLA_ESCAPE_CHAR = /["\\\n\r\t\f]/;
const NON_JSON_TLA_CHAR = /[\x00-\x08\x0b\x0e-\x1f\ud800-\udfff]/;

export const formatString = (value: string) => {
  if (!TLA_ESCAPE_CHAR.test(value)) return `"${value}"`;
  if (!NON_JSON_TLA_CHAR.test(value)) return JSON.stringify(value);
  const length = value.length;
  let start = 0;
  let escaped = "";
  for (let index = 0; index < length; index++) {
    const code = value.charCodeAt(index);
    let replacement: string | undefined;
    if (code <= 34) {
      if (code === 34) replacement = '\\"';
      else if (code === 10) replacement = "\\n";
      else if (code === 9) replacement = "\\t";
      else if (code === 13) replacement = "\\r";
      else if (code === 12) replacement = "\\f";
    } else if (code === 92) {
      replacement = "\\\\";
    }
    if (replacement !== undefined) {
      escaped += value.slice(start, index) + replacement;
      start = index + 1;
    }
  }
  return start === 0 ? `"${value}"` : `"${escaped}${value.slice(start)}"`;
};

const join = (parts: (string | string[])[], separator = "") => {
  const lines = [""];
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index];
    const last = lines.length - 1;
    if (index > 0) lines[last] += separator;
    if (typeof part === "string") {
      lines[last] += part;
      continue;
    }
    const padding = part.length > 1 ? " ".repeat(lines[last].length) : "";
    lines[last] += part[0];
    for (let line = 1; line < part.length; line++) lines.push(padding + part[line]);
  }
  return lines;
};

const getInfix = (expression: Expression) =>
  expression.kind === "Apply" && expression.args.length === 2
    ? INFIX_OPERATORS.get(expression.operator)
    : undefined;

const getPrefix = (expression: Expression) =>
  expression.kind === "Apply" && expression.args.length === 1
    ? PREFIX_OPERATORS.get(expression.operator)
    : undefined;

const isAtomic = (expression: Expression): boolean => {
  switch (expression.kind) {
    case "Apply":
      return getInfix(expression) === undefined && getPrefix(expression) === undefined;
    case "Prime":
      return isAtomic(expression.expression);
    case "Number":
      return expression.value >= 0;
    case "Identifier":
    case "Decimal":
    case "String":
    case "OperatorReference":
    case "ExceptAt":
    case "Tuple":
    case "SetEnumeration":
    case "SetFilter":
    case "SetMap":
    case "Record":
    case "RecordSet":
    case "FunctionConstruction":
    case "FunctionSet":
    case "Except":
    case "FunctionApplication":
    case "FieldAccess":
    case "BoxAction":
    case "AngleAction":
    case "WeakFairness":
    case "StrongFairness":
      return true;
    default:
      return false;
  }
};

const printPattern = (pattern: BoundPattern) =>
  pattern.kind === "Name" ? pattern.name : `<<${pattern.names.join(", ")}>>`;

const printBounds = (bounds: Bound[]) =>
  join(
    bounds.map((bound) => join([`${printPattern(bound.pattern)} \\in `, print(bound.set)])),
    ", ",
  );

const printPath = (step: ExceptPathStep) =>
  step.kind === "Field" ? `.${step.name}` : join(["[", join(step.args.map(print), ", "), "]"]);

const parenthesize = (lines: string[]) => join(["(", lines, ")"]);

const printOperand = (
  expression: Expression,
  parentPrecedence: number,
  lines = print(expression),
): string[] => {
  if (isAtomic(expression)) return lines;
  const infix = getInfix(expression);
  if (infix !== undefined && infix.low > parentPrecedence) return lines;
  const prefix = getPrefix(expression);
  if (prefix !== undefined && prefix.precedence > parentPrecedence) return lines;
  if (expression.kind === "Product" && PRODUCT.low > parentPrecedence) return lines;
  return parenthesize(lines);
};

const printAtom = (expression: Expression) =>
  isAtomic(expression) && expression.kind !== "Prime"
    ? print(expression)
    : parenthesize(print(expression));

const printPart = (prefix: string[], expression: Expression, lines: string[], indent = "") =>
  lines.length > 1 &&
  (expression.kind === "Let" || expression.kind === "If" || expression.kind === "Exists")
    ? [...prefix.map((line) => line.trimEnd()), ...lines.map((line) => indent + line)]
    : join([prefix, lines]);

const printIf = (condition: string[], consequent: Expression, alternative: Expression) => {
  const consequentLines = print(consequent);
  const alternativeLines = print(alternative);
  const inline = `IF ${condition[0]} THEN ${consequentLines[0]} ELSE ${alternativeLines[0]}`;
  return [condition, consequentLines, alternativeLines].every((part) => part.length === 1) &&
    inline.length <= 80
    ? [inline]
    : [
        ...join(["IF ", condition]),
        ...printPart(["THEN "], consequent, consequentLines),
        ...printPart(["ELSE "], alternative, alternativeLines),
      ];
};

const print = (expression: Expression): string[] => {
  switch (expression.kind) {
    case "Number":
      return [expression.text ?? String(expression.value)];
    case "Decimal":
      return [expression.text];
    case "String":
      return [formatString(expression.value)];
    case "Identifier":
      return [expression.name];
    case "OperatorReference":
      return [expression.operator];
    case "ExceptAt":
      return ["@"];
    case "Apply": {
      const infix = getInfix(expression);
      if (infix !== undefined) {
        return join([
          infix.isAssociative && getInfix(expression.args[0]) === infix
            ? print(expression.args[0])
            : printOperand(expression.args[0], infix.high),
          ` ${expression.operator} `,
          printOperand(expression.args[1], infix.high),
        ]);
      }
      const prefix = getPrefix(expression);
      if (prefix !== undefined) {
        return join([prefix.text, printOperand(expression.args[0], prefix.precedence)]);
      }
      return join([`${expression.operator}(`, join(expression.args.map(print), ", "), ")"]);
    }
    case "Lambda":
      return join([`LAMBDA ${expression.params.join(", ")} : `, print(expression.body)]);
    case "And":
    case "Or": {
      const operands = expression.operands.map(print);
      const symbol = expression.kind === "And" ? "/\\" : "\\/";
      if (
        operands.length === 1 ||
        expression.isBulleted === true ||
        operands.some((operand) => operand.length > 1)
      ) {
        return operands.flatMap((operand) => join([`${symbol} `, operand]));
      }
      return join(
        operands.map((lines, index) =>
          printOperand(expression.operands[index], JUNCTION_PRECEDENCE, lines),
        ),
        ` ${symbol} `,
      );
    }
    case "Prime":
      return join([printAtom(expression.expression), "'"]);
    case "Unchanged":
      return join(["UNCHANGED ", printAtom(expression.expression)]);
    case "Enabled":
      return join(["ENABLED ", printAtom(expression.expression)]);
    case "Always":
      return join(["[]", printAtom(expression.expression)]);
    case "Eventually":
      return join(["<>", printAtom(expression.expression)]);
    case "If":
      return printIf(print(expression.condition), expression.consequent, expression.alternative);
    case "Case": {
      const arms = [
        ...expression.arms.map((arm) => join([print(arm.condition), " -> ", print(arm.body)])),
        ...(expression.other === undefined ? [] : [join(["OTHER -> ", print(expression.other)])]),
      ];
      return arms.flatMap((arm, index) => join([index === 0 ? "CASE " : "  [] ", arm]));
    }
    case "Let":
      if (expression.instances !== undefined && expression.instances.length > 0) {
        throw new TlaUnsupportedError("tla-ts can't print a LET that instantiates a module");
      }
      return [
        ...expression.definitions
          .flatMap((definition) =>
            definition.kind === "Operator" && definition.isRecursive
              ? [
                  [
                    `RECURSIVE ${formatParameter({ name: definition.name, arity: definition.params.length })}`,
                  ],
                  getDefinitionLines(definition),
                ]
              : [getDefinitionLines(definition)],
          )
          .flatMap((lines, index) => join([index === 0 ? "LET " : "    ", lines])),
        ...printPart(["IN  "], expression.body, print(expression.body)),
      ];
    case "Forall":
    case "Exists":
      return printPart(
        join([
          expression.kind === "Forall" ? "\\A " : "\\E ",
          printBounds(expression.bounds),
          " : ",
        ]),
        expression.body,
        print(expression.body),
      );
    case "UnboundedQuantifier":
      return join([
        `${expression.quantifier === "Forall" ? "\\A" : "\\E"}${expression.isTemporal ? "\\E" : ""} `,
        expression.names.join(", "),
        " : ",
        print(expression.body),
      ]);
    case "Choose":
      return join([
        `CHOOSE ${printPattern(expression.pattern)}`,
        expression.set === undefined ? "" : join([" \\in ", print(expression.set)]),
        " : ",
        print(expression.body),
      ]);
    case "SetEnumeration":
      return join(["{", join(expression.elements.map(print), ", "), "}"]);
    case "Tuple":
      return join(["<<", join(expression.elements.map(print), ", "), ">>"]);
    case "SetFilter":
      return join(["{", printBounds([expression.bound]), " : ", print(expression.predicate), "}"]);
    case "SetMap":
      return join(["{", print(expression.expression), " : ", printBounds(expression.bounds), "}"]);
    case "FunctionConstruction":
      return join(["[", printBounds(expression.bounds), " |-> ", print(expression.body), "]"]);
    case "FunctionSet":
      return join(["[", print(expression.domain), " -> ", print(expression.range), "]"]);
    case "Record":
    case "RecordSet":
      return join([
        "[",
        join(
          expression.fields.map((field) =>
            join([
              `${field.name} ${expression.kind === "Record" ? "|->" : ":"} `,
              print(field.value),
            ]),
          ),
          ", ",
        ),
        "]",
      ]);
    case "Except":
      return join([
        "[",
        print(expression.function),
        " EXCEPT ",
        join(
          expression.updates.map((update) =>
            join(["!", join(update.path.map(printPath)), " = ", print(update.value)]),
          ),
          ", ",
        ),
        "]",
      ]);
    case "FunctionApplication":
      return join([
        printAtom(expression.function),
        "[",
        join(expression.args.map(print), ", "),
        "]",
      ]);
    case "FieldAccess":
      return join([printAtom(expression.record), `.${expression.field}`]);
    case "Product":
      return join(
        expression.factors.map((factor) => printOperand(factor, PRODUCT.high)),
        " \\X ",
      );
    case "BoxAction":
      return join(["[", print(expression.action), "]_", printAtom(expression.subscript)]);
    case "AngleAction":
      return join(["<<", print(expression.action), ">>_", printAtom(expression.subscript)]);
    case "WeakFairness":
    case "StrongFairness":
      return join([
        expression.kind === "WeakFairness" ? "WF_" : "SF_",
        printAtom(expression.subscript),
        "(",
        print(expression.action),
        ")",
      ]);
    default:
      throw new TlaUnsupportedError(`tla-ts can't print a ${expression.kind} expression`);
  }
};

const getDefinitionLines = (definition: Definition) => {
  const head =
    definition.kind === "Function"
      ? join([definition.name, "[", printBounds(definition.bounds), "]"])
      : [
          definition.params.length === 0
            ? definition.name
            : `${definition.name}(${definition.params.map(formatParameter).join(", ")})`,
        ];
  return printPart(join([head, " == "]), definition.body, print(definition.body), "  ");
};

export const printDefinition = (definition: Definition) =>
  getDefinitionLines(definition).join("\n");

const formatParameter = (parameter: { name: string; arity: number }) =>
  parameter.arity === 0
    ? parameter.name
    : `${parameter.name}(${Array.from({ length: parameter.arity }, () => "_").join(", ")})`;
