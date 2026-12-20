import { TlaProofError } from "../errors";
import {
  getHypName,
  type Bound,
  type Defn,
  type Expr,
  type Hyp,
  type Param,
  type Selector,
  type Sequent,
  type Shape,
} from "./expression";
import { format, formatDelimited, renderDoc, text, type Doc } from "./format";
import { getStandardForm, lookupOperator } from "./operators";

interface Ident {
  rep: string;
  salt: number;
}

export interface Context {
  stack: Ident[];
  idents: Map<string, Ident[]>;
  defined: Map<string, number>;
}

const getIdentName = (ident: Ident) =>
  ident.salt === 0 ? ident.rep : `${ident.rep}_${ident.salt}`;

export const createContext = (): Context => ({
  stack: [],
  idents: new Map(),
  defined: new Map(),
});

export const getBoundName = (context: Context, index: number) => {
  const ident = context.stack[context.stack.length - index];
  return ident && getIdentName(ident);
};

export const pushName = (context: Context, rep: string) => {
  const previous = context.idents.get(rep)?.at(-1);
  let ident: Ident = previous ? { rep, salt: previous.salt + 1 } : { rep, salt: 0 };
  while (context.defined.has(getIdentName(ident))) ident = { rep, salt: ident.salt + 1 };
  context.stack.push(ident);
  const idents = context.idents.get(rep);
  if (idents) idents.push(ident);
  else context.idents.set(rep, [ident]);
  const key = getIdentName(ident);
  context.defined.set(key, (context.defined.get(key) ?? 0) + 1);
  return key;
};

export const popNames = (context: Context, count: number) => {
  for (let index = 0; index < count; index++) {
    const ident = context.stack.pop();
    if (!ident) return;
    context.idents.get(ident.rep)?.pop();
    const key = getIdentName(ident);
    const remaining = (context.defined.get(key) ?? 1) - 1;
    if (remaining === 0) context.defined.delete(key);
    else context.defined.set(key, remaining);
  }
};

const withNames = <Result>(
  context: Context,
  names: string[],
  body: (idents: string[]) => Result,
) => {
  const idents = names.map((name) => pushName(context, name));
  const result = body(idents);
  popNames(context, names.length);
  return result;
};

type Assoc = "Left" | "Non" | "Right";

type Minimal =
  | { kind: "Atm"; doc: Doc }
  | { kind: "Big"; doc: Doc }
  | { kind: "Op"; name: string; doc: Doc; low: number; high: number; skeleton: Skeleton };

type Skeleton =
  | { kind: "Infix"; assoc: Assoc; left: Minimal; right: Minimal }
  | { kind: "Prefix"; operand: Minimal }
  | { kind: "Postfix"; operand: Minimal };

const isBelow = (high: number, expression: Minimal) =>
  expression.kind === "Atm" || (expression.kind === "Op" && high < expression.low);

const withParens = (doc: Doc): Doc => [format("("), doc, format(")")];

const printOperand = (operand: Minimal, isBare: boolean) =>
  isBare ? printMinimal(operand) : withParens(printMinimal(operand));

const printMinimal = (expression: Minimal): Doc => {
  if (expression.kind !== "Op") return expression.doc;
  const skeleton = expression.skeleton;
  const isUnder = (operand: Minimal) => isBelow(expression.high, operand);
  switch (skeleton.kind) {
    case "Prefix":
    case "Postfix": {
      const operand = skeleton.operand;
      const operandDoc = printOperand(
        operand,
        isUnder(operand) || (operand.kind === "Op" && operand.skeleton.kind === skeleton.kind),
      );
      const docs =
        skeleton.kind === "Prefix" ? [expression.doc, operandDoc] : [operandDoc, expression.doc];
      return [format("@[<h>"), ...docs, format("@]")];
    }
    case "Infix": {
      const left = skeleton.left;
      const right = skeleton.right;
      const isLeftBare =
        isUnder(left) ||
        (left.kind === "Op" && left.name === expression.name && skeleton.assoc === "Left");
      const isRightBare =
        isUnder(right) ||
        (skeleton.assoc === "Right" &&
          right.kind === "Op" &&
          right.skeleton.kind === "Infix" &&
          right.skeleton.assoc === "Right");
      return [
        format("@[<b0>"),
        printOperand(left, isLeftBare),
        expression.doc,
        printOperand(right, isRightBare),
        format("@]"),
      ];
    }
  }
};

const createAtom = (doc: Doc): Minimal => ({ kind: "Atm", doc });

const createBig = (doc: Doc): Minimal => ({ kind: "Big", doc });

const isWith = (expression: Expr): boolean => {
  if (expression.kind === "Lambda") return isWith(expression.body);
  if (expression.kind === "Sequent") return isWith(expression.sequent.active);
  return expression.kind === "With";
};

export interface PrinterOptions {
  isShowingHidden?: boolean;
  isShowingAllDefinitions?: boolean;
  isTemporal?: boolean;
}

const isElided = (hyp: Hyp, options: PrinterOptions) => {
  if (options.isShowingHidden) return false;
  if (hyp.kind === "Defn") {
    const definition = hyp.definition;
    const hasWith = definition.kind === "Operator" && isWith(definition.body);
    return (
      !options.isShowingAllDefinitions &&
      (hyp.visibility === "Hidden" || hasWith || hyp.whereDefined !== "User")
    );
  }
  if (hyp.kind === "Fact") return hyp.visibility === "Hidden" || isWith(hyp.expression);
  return false;
};

const printShape = (shape: Shape): Doc =>
  shape === 0
    ? []
    : format(
        "@[<hov1>(%a)@]",
        formatDelimited(
          Array.from({ length: shape }, () => "_"),
          text,
        ),
      );

const printParam = (param: Param): Doc => format("%s%a", param.name, printShape(param.shape));

const LEVEL_NAMES = {
  Constant: "CONSTANT",
  State: "STATE",
  Action: "ACTION",
  Temporal: "TEMPORAL",
  Unknown: "UNKNOWN",
};

const createPrinter = (hyps: Hyp[], options: PrinterOptions = {}) => {
  const context = createContext();
  const printExpr = (expression: Expr): Doc => printMinimal(formatExpr(expression));

  const printLambda = (params: Param[], body: Expr) =>
    withNames(
      context,
      params.map((param) => param.name),
      () =>
        format(
          "@[<b2>LAMBDA @[<hv0>%a@] :@ %a@]",
          formatDelimited(params, printParam),
          printExpr(body),
        ),
    );

  const formatBounds = <Result>(bounds: Bound[], body: (boundsDoc: Doc) => Result): Result => {
    const domains = bounds.map((bound) =>
      bound.domain.kind === "Domain" ? printExpr(bound.domain.expression) : undefined,
    );
    return withNames(
      context,
      bounds.map((bound) => bound.name),
      (names) => {
        const chunks: { names: string[]; index: number }[] = [];
        for (let index = 0; index < bounds.length; index++) {
          const bound = bounds[index];

          if (index > 0 && bound.domain.kind === "Ditto") chunks.at(-1)?.names.push(names[index]);
          else chunks.push({ names: [names[index]], index });
        }
        const boundsDoc = formatDelimited(chunks, (chunk) => {
          const namesDoc = formatDelimited(chunk.names, text);
          const domain = bounds[chunk.index].domain;
          if (domain.kind === "NoDomain") return namesDoc;
          if (domain.kind === "Ditto") return format("@[<hov0>%a@ \\in ??????@]", namesDoc);
          return format("@[<hov0>%a@ \\in %a@]", namesDoc, domains[chunk.index] ?? []);
        });
        return body(boundsDoc);
      },
    );
  };

  const printSelector = (selector: Selector): Doc => {
    switch (selector.kind) {
      case "Down":
        return format(":");
      case "Left":
        return format("<<");
      case "Right":
        return format(">>");
      case "At":
        return text("@");
      case "Number":
        return text(String(selector.value));
      case "Instance":
        return format("@[<b1>(%a)@]", formatDelimited(selector.args, printExpr));
      case "Label":
        return selector.args.length === 0
          ? text(selector.label)
          : format(
              "@[<b2>%s@,@[<b1>(%a)@]@]",
              selector.label,
              formatDelimited(selector.args, printExpr),
            );
    }
  };

  const printSelectors = (selectors: Selector[]): Doc =>
    selectors.length === 0
      ? []
      : [format("!"), formatDelimited(selectors, printSelector, format("!"))];

  const getIndexName = (index: number) => {
    if (index < 0) return `#$$${Math.abs(index)}`;
    if (index === 0) return "#$0";
    if (index <= context.stack.length) return getBoundName(context, index);
    const hyp = hyps[hyps.length - (index - context.stack.length)];
    if (hyp) return getHypName(hyp) ?? "??? FACT ???";
    return `#$${index}`;
  };

  const formatApply = (operator: Expr, args: Expr[]): Minimal => {
    if (operator.kind === "Lambda") {
      return {
        kind: "Op",
        name: " ",
        doc: format("@ "),
        low: 20,
        high: 20,
        skeleton: {
          kind: "Infix",
          assoc: "Left",
          left: createBig(printLambda(operator.params, operator.body)),
          right: createAtom(format("(%a)", formatDelimited(args, printExpr))),
        },
      };
    }
    if (operator.kind === "Bang") {
      return args.length === 0
        ? formatExpr(operator)
        : createAtom(
            format("@[<b2>%a@[<b1>(%a)@]@]", printExpr(operator), formatDelimited(args, printExpr)),
          );
    }
    if (operator.kind === "Internal" && args.length === 1) {
      if (operator.builtin === "BoxFalse" || operator.builtin === "Unprimable") {
        return formatExpr(args[0]);
      }
      if (operator.builtin === "Irregular") {
        return createAtom(format("@[<h>@<1>%s%a@<1>%s@]", "<[", printExpr(args[0]), "]>"));
      }
    }
    const form = (() => {
      switch (operator.kind) {
        case "Ix":
          return lookupOperator(getIndexName(operator.index));
        case "Opaque": {
          const found = lookupOperator(operator.name);
          return { ...found, name: `?${found.name}` };
        }
        case "Internal":
          return getStandardForm(operator.builtin);
        default:
          throw new TlaProofError("Cannot print this operator");
      }
    })();
    const getOperation = (doc: Doc, skeleton: Skeleton): Minimal => ({
      kind: "Op",
      name: form.name,
      doc,
      low: form.low,
      high: form.high,
      skeleton,
    });
    if (args.length === 0) return createAtom(text(form.name));
    if (form.fixity === "Nonfix") {
      return createAtom(
        format("@[<b2>%s@[<b1>(%a)@]@]", form.name, formatDelimited(args, printExpr)),
      );
    }
    if (form.fixity === "Prefix" && args.length === 1) {
      return getOperation(
        /[A-Za-z]$/.test(form.name) ? format("%s@ ", form.name) : text(form.name),
        {
          kind: "Prefix",
          operand: formatExpr(args[0]),
        },
      );
    }
    if (form.fixity === "Postfix" && args.length === 1) {
      return getOperation(text(form.name), { kind: "Postfix", operand: formatExpr(args[0]) });
    }
    if (form.fixity.startsWith("Infix") && args.length === 2) {
      const assoc: Assoc =
        form.fixity === "InfixLeft" ? "Left" : form.fixity === "InfixRight" ? "Right" : "Non";
      return getOperation(form.name === ".." ? text(form.name) : format("@ %s ", form.name), {
        kind: "Infix",
        assoc,
        left: formatExpr(args[0]),
        right: formatExpr(args[1]),
      });
    }
    throw new TlaProofError(`Arity mismatch for operator ${form.name}`);
  };

  const formatExpr = (expression: Expr): Minimal => {
    switch (expression.kind) {
      case "Ix":
      case "Opaque":
      case "Internal":
        return formatApply(expression, []);
      case "Lambda":
        return createBig(printLambda(expression.params, expression.body));
      case "Bang":
        return createAtom([printExpr(expression.expression), printSelectors(expression.selectors)]);
      case "Apply":
        return formatApply(expression.operator, expression.args);
      case "Sequent":
        return createBig(printSequent(expression.sequent));
      case "With":
        return formatExpr(expression.expression);
      case "If":
        return createBig(
          format(
            "@[<hv2>@[<b2>IF@ %a@]@ @[<b2>THEN %a@]@ @[<b2>ELSE %a@]@]",
            printExpr(expression.condition),
            printExpr(expression.consequent),
            printExpr(expression.alternative),
          ),
        );
      case "List": {
        if (expression.bullet === "Refs" && expression.items.length === 0) {
          return createAtom(format("TRUE"));
        }
        if (expression.bullet === "Refs" && expression.items.length === 1) {
          return formatExpr(expression.items[0]);
        }
        const bullet = expression.bullet === "Or" ? "\\/" : "/\\";
        return createBig(
          format(
            "@[<v0>%a@]",
            formatDelimited(
              expression.items,
              (item) => format("@[<h>%s %a@]", bullet, printExpr(item)),
              format("@,"),
            ),
          ),
        );
      }
      case "Let": {
        const definitionsDoc = formatDelimited(
          expression.definitions,
          printDefinition,
          format("@,"),
        );
        const bodyDoc = printExpr(expression.body);
        popNames(context, expression.definitions.length);
        return createBig([
          format("@[<hv0>LET @[<v0>"),
          definitionsDoc,
          format("@]@\nIN  %a@]", bodyDoc),
        ]);
      }
      case "Quant":
        return formatBounds(expression.bounds, (boundsDoc) =>
          createBig(
            format(
              "@[<b3>%s @[<b0>%a@] :@ %a@]",
              expression.quantifier === "Forall" ? "\\A" : "\\E",
              boundsDoc,
              printExpr(expression.body),
            ),
          ),
        );
      case "Tquant":
        return withNames(context, expression.names, (names) =>
          createBig(
            format(
              "@[<b4>%s @[<b0>%a@] : %a@]",
              expression.quantifier === "Forall" ? "\\AA" : "\\EE",
              formatDelimited(names, text),
              printExpr(expression.body),
            ),
          ),
        );
      case "Choose": {
        const domainDoc = expression.domain && printExpr(expression.domain);
        return withNames(context, [expression.name], (names) =>
          createBig(
            domainDoc
              ? format(
                  "@[<b2>CHOOSE @[<b2>%s \\in@ %a@] :@ %a@]",
                  names[0],
                  domainDoc,
                  printExpr(expression.body),
                )
              : format("@[<b2>CHOOSE %s :@ %a@]", names[0], printExpr(expression.body)),
          ),
        );
      }
      case "SetSt": {
        const domainDoc = printExpr(expression.domain);
        return withNames(context, [expression.name], (names) =>
          createAtom(
            format(
              "@[<b3>{@[<b2>%s \\in@ %a@] :@ %a}@]",
              names[0],
              domainDoc,
              printExpr(expression.body),
            ),
          ),
        );
      }
      case "SetOf":
        return formatBounds(expression.bounds, (boundsDoc) =>
          createAtom(format("@[<b3>{%a :@ %a}@]", printExpr(expression.element), boundsDoc)),
        );
      case "SetEnum":
        return createAtom(
          format("@[<h>{@[<b0>%a@]}@]", formatDelimited(expression.elements, printExpr)),
        );
      case "Arrow":
        return createAtom(
          format("@[<b3>[%a ->@ %a]@]", printExpr(expression.domain), printExpr(expression.range)),
        );
      case "Fcn":
        return formatBounds(expression.bounds, (boundsDoc) =>
          createAtom(format("@[<b3>[%a |->@ %a]@]", boundsDoc, printExpr(expression.body))),
        );
      case "FcnApp": {
        const target = formatExpr(expression.function);
        const isAtom = target.kind === "Atm";
        return createAtom(
          format(
            "@[<h>%s%a%s@[<b1>[%a]@]@]",
            isAtom ? "" : "(",
            printMinimal(target),
            isAtom ? "" : ")",
            formatDelimited(expression.args, printExpr),
          ),
        );
      }
      case "Product": {
        if (expression.factors.length === 1) return formatExpr(expression.factors[0]);
        if (expression.factors.length === 0)
          throw new TlaProofError("Expr.Fmt.fmt_expr: PRODUCT []");
        return {
          kind: "Op",
          name: "\\X",
          doc: format("@ \\X "),
          low: 10,
          high: 13,
          skeleton: {
            kind: "Infix",
            assoc: "Right",
            left: formatExpr(expression.factors[0]),
            right: formatExpr({ ...expression, factors: expression.factors.slice(1) }),
          },
        };
      }
      case "Tuple":
        return createAtom(
          format("@[<b2><<%a>>@]", formatDelimited(expression.elements, printExpr)),
        );
      case "Rect":
      case "Record": {
        const separator = expression.kind === "Rect" ? ":" : "|->";
        return createAtom(
          format(
            "@[<b1>[%a]@]",
            formatDelimited(expression.fields, (field) =>
              format(`@[<h>%s ${separator} %a@]`, field.name, printExpr(field.value)),
            ),
          ),
        );
      }
      case "Except":
        return createAtom(
          format(
            "@[<b3>[%a EXCEPT@ @[<v0>%a@]]@]",
            printExpr(expression.function),
            formatDelimited(expression.specs, (spec) =>
              format(
                "!@[<h>%a = %a@]",
                spec.trail.map((point) =>
                  point.kind === "Dot"
                    ? format(".%s", point.field)
                    : format("[%a]", printExpr(point.expression)),
                ),
                printExpr(spec.value),
              ),
            ),
          ),
        );
      case "Dot":
        return {
          kind: "Op",
          name: ".",
          doc: format("."),
          low: 16,
          high: 16,
          skeleton: {
            kind: "Infix",
            assoc: "Left",
            left: formatExpr(expression.expression),
            right: createAtom(text(expression.field)),
          },
        };
      case "Sub":
      case "Tsub": {
        const isBox = expression.modal === "Box";
        const open = expression.kind === "Sub" ? (isBox ? "[" : "<<") : isBox ? "[][" : "<><<";
        return createAtom(
          format(
            "@[<h>%s@[<b2>%a@]%s%a@]",
            open,
            printExpr(expression.action),
            isBox ? "]_" : ">>_",
            printExpr(expression.subscript),
          ),
        );
      }
      case "Fair":
        return createBig(
          format(
            "@[<h>%s_%a (%a)@]",
            expression.fairness === "Weak" ? "WF" : "SF",
            withParens(printExpr(expression.subscript)),
            printExpr(expression.action),
          ),
        );
      case "Case":
        return createBig(
          format(
            "@[<v2>CASE %a%a@]",
            formatDelimited(
              expression.arms,
              (arm) => format("@[<b2>%a ->@ %a@]", printExpr(arm.condition), printExpr(arm.body)),
              format("@,[] "),
            ),
            expression.other
              ? format("@,[] @[<b2>OTHER ->@ %a@]", printExpr(expression.other))
              : [],
          ),
        );
      case "String":
        return createAtom(format('"%s"', expression.value));
      case "Num":
        return createAtom(
          text(
            expression.fraction === ""
              ? expression.integer
              : `${expression.integer}.${expression.fraction}`,
          ),
        );
      case "At":
        return createAtom(text("@"));
      case "Parens": {
        const form = expression.form;
        if (form.kind === "Syntax") return formatExpr(expression.expression);
        const names =
          form.kind === "Nlabel"
            ? form.names
            : form.indices.map((entry) =>
                entry.index >= 1 && entry.index <= context.stack.length
                  ? getIndexName(entry.index)
                  : `¶${entry.index}`,
              );
        const inner = formatExpr(expression.expression);
        if (names.length === 0) {
          const pattern = inner.kind === "Op" ? "%s::(%a)" : "%s::%a";
          return createAtom(format(pattern, form.label, printMinimal(inner)));
        }
        const namesDoc = formatDelimited(names, text);
        const pattern =
          inner.kind === "Atm"
            ? "%s(%a)::%a"
            : inner.kind === "Big"
              ? "%s(%a)::(%a)"
              : "(%s(%a):: %a)";
        return createAtom(format(pattern, form.label, namesDoc, printMinimal(inner)));
      }
    }
  };

  const printDefinition = (definition: Defn): Doc => {
    switch (definition.kind) {
      case "Operator":
      case "Bpragma": {
        const body = definition.body;
        if (body.kind === "Lambda") {
          const bodyDoc = withNames(
            context,
            body.params.map((param) => param.name),
            () => printExpr(body.body),
          );
          const name = pushName(context, definition.name);
          return format(
            "@[<b2>%s@[<b1>(%a)@] ==@ %a@]",
            name,
            formatDelimited(body.params, printParam),
            bodyDoc,
          );
        }
        const bodyDoc = printExpr(body);
        return format("@[<b2>%s ==@ %a@]", pushName(context, definition.name), bodyDoc);
      }
      case "Instance": {
        const instance = definition.instance;
        const substitutionsDoc = withNames(context, instance.args, (args) => {
          const doc = format(
            "@[<b2>INSTANCE %s%a@]",
            instance.module,
            instance.substitutions.length === 0
              ? []
              : format(
                  "@ WITH@ %a",
                  formatDelimited(instance.substitutions, (entry) =>
                    format("@[<b2>%s <- %a@]", entry.name, printExpr(entry.expression)),
                  ),
                ),
          );
          return { doc, args };
        });
        const name = pushName(context, definition.name);
        const head =
          instance.args.length === 0
            ? text(name)
            : format("%s (@[<b0>%a@])", name, formatDelimited(substitutionsDoc.args, text));
        return format("@[<b2>%a == %a@]", head, substitutionsDoc.doc);
      }
      case "Recursive": {
        const name = pushName(context, definition.name);
        return format("@[<b2>NEW CONSTANT %s%a@]", name, printShape(definition.shape));
      }
    }
  };

  const printHyp = (hyp: Hyp): Doc => {
    switch (hyp.kind) {
      case "Fresh": {
        const domainDoc =
          hyp.domain && hyp.domainVisibility === "Visible" ? printExpr(hyp.domain) : undefined;
        const name = pushName(context, hyp.name);
        return [
          format("NEW %s %s%a", LEVEL_NAMES[hyp.level], name, printShape(hyp.shape)),
          domainDoc ? format(" \\in %a", domainDoc) : [],
        ];
      }
      case "Flex":
        return format("NEW VARIABLE %s", pushName(context, hyp.name));
      case "Defn": {
        const origin =
          hyp.whereDefined === "Builtin"
            ? "(* builtin *)@\n"
            : typeof hyp.whereDefined === "object"
              ? "(* from proof *)@\n"
              : "";
        return [
          options.isShowingAllDefinitions ? format(origin) : [],
          printDefinition(hyp.definition),
        ];
      }
      case "Fact": {
        const doc = format(
          "@[<h>%a %s@]",
          printExpr(hyp.expression),
          options.isTemporal && hyp.time === "Now" ? "(* non-[] *)" : "",
        );
        pushName(context, "");
        return doc;
      }
    }
  };

  const printSequent = (sequent: Sequent): Doc => {
    if (sequent.context.length === 0) return printExpr(sequent.active);
    const hypDocs: Doc[] = [];
    for (const hyp of sequent.context) {
      if (isElided(hyp, options)) {
        pushName(context, getHypName(hyp) ?? "");
        continue;
      }
      const isHidden = (hyp.kind === "Defn" || hyp.kind === "Fact") && hyp.visibility === "Hidden";
      hypDocs.push([
        options.isShowingHidden && isHidden ? format("(* hidden *)@\n") : [],
        printHyp(hyp),
      ]);
    }
    const activeDoc = printExpr(sequent.active);
    popNames(context, sequent.context.length);
    if (hypDocs.length === 0) return activeDoc;
    return [
      format("@[<v0>ASSUME @[<v0>"),
      formatDelimited(hypDocs, (doc) => doc),
      format("@]@\nPROVE  %a@]", activeDoc),
    ];
  };

  return { printSequent, printExpr };
};

export const printExpression = (hyps: Hyp[], expression: Expr) =>
  createPrinter(hyps).printExpr(expression);

export const printSequent = (sequent: Sequent, options: PrinterOptions = {}) =>
  createPrinter([], options).printSequent(sequent);

export const formatObligation = (sequent: Sequent, options: PrinterOptions = {}) =>
  renderDoc(format("@[<b0>%a@]", printSequent(sequent, options))).trimEnd();
