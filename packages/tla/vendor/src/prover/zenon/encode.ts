import { TlapmBugError, TlaProverError, TlaUnsupportedError } from "../../errors";
import { createContext, getBoundName, popNames, pushName } from "../../obligations/printer";
import type { Bound, Builtin, Expr, Hyp, Sequent } from "../../obligations/expression";
import { format, formatDelimited, renderDoc, text, type Doc } from "../../obligations/format";
import { getUnprintableError, pickle, printFact, splitFirstBound } from "../first-order";
import {
  FALSE,
  FAPPLY_ID,
  GOAL_NAME,
  IN_ID,
  STRING_ID,
  TRUE,
  UNIVERSE,
  type Expressions,
  type VarExpr,
} from "./expr";
import type { Phrase } from "./parse";

type ZenonExpr = Parameters<Expressions["enot"]>[0];

const SPACE = format("@ ");

const ATOMS: Partial<Record<Builtin, string>> = {
  TRUE: "T.",
  FALSE: "F.",
  STRING: "TLA.STRING",
  BOOLEAN: "(TLA.set T. F.)",
  Nat: "arith.N",
  Int: "arith.Z",
  Real: "arith.R",
  Infinity: "arith.Infinity",
  Any: "TLA.Any",
};

const OPERATORS: Partial<Record<Builtin, [string, number]>> = {
  Implies: ["=>", 2],
  Equiv: ["<=>", 2],
  Conj: ["/\\", 2],
  Disj: ["\\/", 2],
  Neg: ["-.", 1],
  Eq: ["=", 2],
  DOMAIN: ["TLA.DOMAIN", 1],
  SUBSET: ["TLA.SUBSET", 1],
  UNION: ["TLA.UNION", 1],
  Subseteq: ["TLA.subseteq", 2],
  Mem: ["TLA.in", 2],
  Setminus: ["TLA.setminus", 2],
  Cap: ["TLA.cap", 2],
  Cup: ["TLA.cup", 2],
  Plus: ["arith.add", 2],
  Uminus: ["arith.minus", 1],
  Times: ["arith.mul", 2],
  Ratio: ["arith.div", 2],
  Quotient: ["arith.euclidiv", 2],
  Remainder: ["arith.mod", 2],
  Exp: ["arith.power", 2],
  Lteq: ["arith.le", 2],
  Lt: ["arith.lt", 2],
  Range: ["arith.intrange", 2],
  Seq: ["TLA.Seq", 1],
  Len: ["TLA.Len", 1],
  BSeq: ["TLA.BSeq", 1],
  Cat: ["TLA.concat", 2],
  Append: ["TLA.Append", 2],
  Head: ["TLA.Head", 1],
  Tail: ["TLA.Tail", 1],
  SubSeq: ["TLA.SubSeq", 3],
  SelectSeq: ["TLA.SelectSeq", 2],
  OneArg: ["TLA.oneArg", 2],
  Extend: ["TLA.extend", 2],
  Print: ["TLA.Print", 2],
  PrintT: ["TLA.PrintT", 1],
  Assert: ["TLA.Assert", 2],
  JavaTime: ["TLA.JavaTime", 0],
  TLCGet: ["TLA.TLCGet", 1],
  TLCSet: ["TLA.TLCSet", 2],
  Permutations: ["TLA.Permutations", 1],
  SortSeq: ["TLA.SortSeq", 2],
  RandomElement: ["TLA.RandomElement", 1],
  ToString: ["TLA.ToString", 1],
};

const getSuccessors = (integer: string) => {
  const count = Number.parseInt(integer, 10);
  return `${"(TLA.fapply TLA.Succ ".repeat(count)}0${")".repeat(count)}`;
};

export const encodeZenon = (id: number, sequent: Sequent) => {
  const context = createContext();
  const adjoin = (name: string) => pushName(context, pickle(name));
  const bump = () => pushName(context, "");

  const delimited = (args: Expr[]) => formatDelimited(args, printExpr, SPACE);
  const nonatomic = (name: string, args: Expr[]) => format("(%s %a)", name, delimited(args));

  const printBinder = (name: string, before: Doc, body: Expr) => {
    const bound = adjoin(name);
    const doc = format("%a((%s) %a))", before, bound, printExpr(body));
    popNames(context, 1);
    return doc;
  };

  const printInternal = (builtin: Builtin, args: Expr[]): Doc => {
    const atom = ATOMS[builtin];
    if (atom !== undefined && args.length === 0) return text(atom);
    const operator = OPERATORS[builtin];
    if (operator && operator[1] === args.length) return nonatomic(operator[0], args);
    if (args.length === 2) {
      switch (builtin) {
        case "Neq":
          return format("(-. %a)", nonatomic("=", args));
        case "Notmem":
          return format("(-. %a)", nonatomic("TLA.in", args));
        case "Minus":
          return nonatomic("arith.add", [
            args[0],
            {
              kind: "Apply",
              operator: { kind: "Internal", builtin: "Uminus", location: args[1].location },
              args: [args[1]],
              location: args[1].location,
            },
          ]);
        case "Gteq":
          return nonatomic("arith.le", args.toReversed());
        case "Gt":
          return nonatomic("arith.lt", args.toReversed());
      }
    }
    if (builtin === "Unprimable" && args.length === 1) return printExpr(args[0]);
    throw getUnprintableError(builtin, args.length, "Backend.Zenon.fmt_apply");
  };

  const printApply = (operator: Expr, args: Expr[]): Doc => {
    switch (operator.kind) {
      case "Ix": {
        const name = getBoundName(context, operator.index);
        if (operator.index <= 0 || name === undefined) throw new TlapmBugError();
        return args.length === 0 ? text(name) : nonatomic(name, args);
      }
      case "Opaque": {
        const name = pickle(operator.name);
        return args.length === 0 ? text(name) : nonatomic(name, args);
      }
      case "Internal":
        return printInternal(operator.builtin, args);
      case "Lambda": {
        const names = operator.params.map((param) => format("%s ", adjoin(param.name)));
        const doc = format("((%a) %a)", names, printExpr(operator.body));
        popNames(context, operator.params.length);
        return doc;
      }
      default:
        throw new TlapmBugError();
    }
  };

  const printQuant = (quantifier: "Forall" | "Exists", bounds: Bound[], body: Expr): Doc => {
    if (bounds.length === 0) return printExpr(body);
    const split = splitFirstBound(quantifier, bounds, body);
    const isForall = quantifier === "Forall";
    if (split.first.domain.kind === "NoDomain")
      return printBinder(split.first.name, text(isForall ? "(A. " : "(E. "), split.inner);
    if (split.first.domain.kind !== "Domain") throw new TlapmBugError();
    const domain = printExpr(split.first.domain.expression);
    return printBinder(
      split.first.name,
      format("(%s %a ", isForall ? "TLA.bAll" : "TLA.bEx", domain),
      split.inner,
    );
  };

  const printOneBound = (name: string, bounds: Bound[], body: Expr, what: string) => {
    if (bounds.length !== 1) throw new TlaUnsupportedError(`${what} (multiple declared constants)`);
    const bound = bounds[0];
    if (bound.domain.kind !== "Domain") throw new TlapmBugError();
    return printBinder(
      bound.name,
      format("(%s %a ", name, printExpr(bound.domain.expression)),
      body,
    );
  };

  const printNestedSequent = (innerSequent: Sequent): Doc => {
    if (innerSequent.context.length === 0) return printExpr(innerSequent.active);
    const hyp = innerSequent.context[0];
    const printRest = () =>
      printNestedSequent({ context: innerSequent.context.slice(1), active: innerSequent.active });
    if (hyp.kind === "Fact") {
      const fact = hyp.visibility === "Visible" ? printExpr(hyp.expression) : undefined;
      bump();
      const doc = fact ? format("(=> %a %a)", fact, printRest()) : printRest();
      popNames(context, 1);
      return doc;
    }
    if (hyp.kind === "Defn") throw new TlapmBugError();
    const domain =
      hyp.kind === "Fresh" && hyp.domain && hyp.domainVisibility === "Visible"
        ? printExpr(hyp.domain)
        : undefined;
    const name = adjoin(hyp.name);
    const doc =
      hyp.kind === "Flex"
        ? format("(A. ((%s) (A. ((%s') %a))))", name, name, printRest())
        : domain
          ? format("(TLA.bAll %a ((%s) %a))", domain, name, printRest())
          : format("(A. ((%s) %a))", name, printRest());
    popNames(context, 1);
    return doc;
  };

  const printExpr = (expression: Expr): Doc => {
    switch (expression.kind) {
      case "Ix":
      case "Internal":
      case "Opaque":
      case "Lambda":
        return printApply(expression, []);
      case "Apply":
        return printApply(expression.operator, expression.args);
      case "Sequent":
        return printNestedSequent(expression.sequent);
      case "With":
      case "Parens":
        return printExpr(expression.expression);
      case "If":
        return format(
          "(TLA.cond %a %a %a)",
          printExpr(expression.condition),
          printExpr(expression.consequent),
          printExpr(expression.alternative),
        );
      case "List":
        if (expression.bullet === "Refs" && expression.items.length === 0)
          throw new TlapmBugError();
        if (expression.bullet === "Refs" && expression.items.length === 1)
          return printExpr(expression.items[0]);
        return format(
          "(%s %a)",
          expression.bullet === "Or" ? "\\/" : "/\\",
          delimited(expression.items),
        );
      case "Quant":
        return printQuant(expression.quantifier, expression.bounds, expression.body);
      case "Tquant":
        throw new TlaUnsupportedError("\\AA or \\EE");
      case "Choose":
        return expression.domain
          ? printBinder(
              expression.name,
              format("(TLA.bChoice %a ", printExpr(expression.domain)),
              expression.body,
            )
          : printBinder(expression.name, text("(t. "), expression.body);
      case "SetSt":
        return printBinder(
          expression.name,
          format("(TLA.subsetOf %a ", printExpr(expression.domain)),
          expression.body,
        );
      case "SetOf":
        return printOneBound("TLA.setOfAll", expression.bounds, expression.element, "Setof");
      case "Fcn":
        return printOneBound("TLA.Fcn", expression.bounds, expression.body, "Fcn");
      case "SetEnum":
        if (expression.elements.length === 0) return text("TLA.emptyset");
        return [
          text("(TLA.set"),
          expression.elements.map((element) => format(" %a", printExpr(element))),
          text(")"),
        ];
      case "FcnApp": {
        const printedFunction = printExpr(expression.function);
        return expression.args.length === 1
          ? format("(TLA.fapply %a %a)", printedFunction, printExpr(expression.args[0]))
          : format("(TLA.fapply %a (TLA.tuple %a))", printedFunction, delimited(expression.args));
      }
      case "Arrow":
        return format(
          "(TLA.FuncSet %a %a)",
          printExpr(expression.domain),
          printExpr(expression.range),
        );
      case "Rect":
      case "Record":
        return [
          text(expression.kind === "Rect" ? "(TLA.recordset" : "(TLA.record"),
          expression.fields.map((field) => format(' "%s" %a', field.name, printExpr(field.value))),
          text(")"),
        ];
      case "Except": {
        const spec = expression.specs[0];
        if (expression.specs.length !== 1 || spec.trail.length !== 1)
          throw new TlaUnsupportedError("complex EXCEPT");
        const point = spec.trail[0];
        const argument =
          point.kind === "Dot" ? text(`"${point.field}"`) : printExpr(point.expression);
        return format(
          "(TLA.except %a %a %a)",
          printExpr(expression.function),
          argument,
          printExpr(spec.value),
        );
      }
      case "Dot":
        return format('(TLA.fapply %a "%s")', printExpr(expression.expression), expression.field);
      case "Tuple":
        return format("(TLA.tuple %a)", delimited(expression.elements));
      case "Product":
        return expression.factors.length === 2
          ? format(
              "(TLA.prod %a %a)",
              printExpr(expression.factors[0]),
              printExpr(expression.factors[1]),
            )
          : format("(TLA.Product (TLA.tuple %a))", delimited(expression.factors));
      case "Sub":
      case "Tsub":
      case "Fair":
        throw new TlaUnsupportedError(expression.kind);
      case "Case": {
        const arms = formatDelimited(
          expression.arms,
          (arm) => format("%a %a", printExpr(arm.condition), printExpr(arm.body)),
          SPACE,
        );
        return expression.other
          ? format("(TLA.CASE %a %a)@]", arms, printExpr(expression.other))
          : format("(TLA.CASE %a )", arms);
      }
      case "String":
        return format('"%s"', expression.value);
      case "Num":
        if (expression.fraction !== "") throw new TlaUnsupportedError("Real number constants");
        return text(getSuccessors(expression.integer));
      case "Bang":
      case "Let":
      case "At":
        throw new TlapmBugError();
    }
  };

  const printHyp = (hyp: Hyp): Doc => {
    switch (hyp.kind) {
      case "Fresh": {
        const domain =
          hyp.domain && hyp.domainVisibility === "Visible" ? printExpr(hyp.domain) : undefined;
        const name = adjoin(hyp.name);
        return domain ? format('$hyp "%s_in" (TLA.in %s %a)@\n', name, name, domain) : [];
      }
      case "Flex":
        adjoin(hyp.name);
        return [];
      case "Defn": {
        const name = adjoin(hyp.definition.name);
        return hyp.visibility === "Visible"
          ? format("; usable definition %s suppressed@.", name)
          : [];
      }
      case "Fact": {
        const count = String(context.stack.length);
        const fact =
          hyp.visibility === "Visible"
            ? printFact(context, () => printExpr(hyp.expression))
            : undefined;
        bump();
        if (fact instanceof TlaUnsupportedError)
          return format("; omitted temporal assumption : %s @.", fact.message);
        return fact ? format('$hyp "v\'%s" %a@\n', count, fact) : [];
      }
    }
  };

  const doc = (() => {
    try {
      return [sequent.context.map(printHyp), format("$goal %a", printExpr(sequent.active))];
    } catch (error) {
      if (!(error instanceof TlaUnsupportedError)) throw error;
      throw new TlaProverError(`Zenon: unsupported operator ${error.message}`);
    }
  })();
  return renderDoc([format(";; obligation #%s@\n", String(id)), doc]);
};

const ZENON_DOTTED_KEYWORDS = new Set(["T.", "F.", "A.", "E.", "t."]);

const isSafeZenonString = (value: string): boolean => {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || code >= 127 || code === 34 || code === 92) return false;
  }
  return true;
};

const isSafeZenonIdent = (value: string): boolean => {
  if (value.length === 0 || ZENON_DOTTED_KEYWORDS.has(value)) return false;
  const first = value.charCodeAt(0);
  if (!(
    (first >= 65 && first <= 90) ||
    (first >= 97 && first <= 122) ||
    (first >= 48 && first <= 57) ||
    first === 95
  )) {
    return false;
  }
  for (let index = 1; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (!(
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      (code >= 48 && code <= 57) ||
      code === 95 ||
      code === 39 ||
      code === 46
    )) {
      return false;
    }
  }
  return true;
};

const foldRightZenon = (
  combine: (left: ZenonExpr, right: ZenonExpr) => ZenonExpr,
  items: ZenonExpr[],
): ZenonExpr => {
  let result = items[items.length - 1];
  for (let index = items.length - 2; index >= 0; index--) {
    result = combine(items[index], result);
  }
  return result;
};

class FallbackZenonEncode extends Error {}

export const encodeZenonPhrases = (exprs: Expressions, sequent: Sequent): Phrase[] | undefined => {
  const context = createContext();
  const boundNames: string[] = [];
  const boundVars: (VarExpr | undefined)[] = [];
  const adjoin = (name: string) => {
    const bound = pushName(context, pickle(name));
    if (!isSafeZenonIdent(bound)) throw new FallbackZenonEncode();
    boundNames.push(bound);
    boundVars.push(undefined);
    return bound;
  };
  const bump = () => {
    pushName(context, "");
    boundNames.push("");
    boundVars.push(undefined);
  };
  const popBound = (count: number) => {
    popNames(context, count);
    boundNames.length -= count;
    boundVars.length -= count;
  };

  const makeString = (value: string): ZenonExpr => {
    if (!isSafeZenonString(value)) throw new FallbackZenonEncode();
    return exprs.eapp1ById("$string", STRING_ID, exprs.evar(`"${value}"`));
  };

  const buildArgs = (args: Expr[]): ZenonExpr[] => {
    const result: ZenonExpr[] = [];
    for (let index = 0; index < args.length; index++) result.push(buildExpr(args[index]));
    return result;
  };

  const buildInternal = (builtin: Builtin, args: Expr[]): ZenonExpr => {
    if (args.length === 0) {
      switch (builtin) {
        case "TRUE":
          return TRUE;
        case "FALSE":
          return FALSE;
        case "BOOLEAN":
          return exprs.eapp("TLA.set", [TRUE, FALSE]);
        default: {
          const atom = ATOMS[builtin];
          if (atom !== undefined) return exprs.evar(atom);
        }
      }
    }
    const operator = OPERATORS[builtin];
    if (operator && operator[1] === args.length) {
      const symbol = operator[0];
      switch (symbol) {
        case "=>":
          return exprs.eimply(buildExpr(args[0]), buildExpr(args[1]));
        case "<=>":
          return exprs.eequiv(buildExpr(args[0]), buildExpr(args[1]));
        case "/\\":
          return exprs.eand(buildExpr(args[0]), buildExpr(args[1]));
        case "\\/":
          return exprs.eor(buildExpr(args[0]), buildExpr(args[1]));
        case "-.":
          return exprs.enot(buildExpr(args[0]));
        case "=":
          return exprs.eeq(buildExpr(args[0]), buildExpr(args[1]));
        case "TLA.in":
          return exprs.eapp2ById("TLA.in", IN_ID, buildExpr(args[0]), buildExpr(args[1]));
        default:
          if (args.length === 2) return exprs.eapp2(symbol, buildExpr(args[0]), buildExpr(args[1]));
          if (args.length === 1) return exprs.eapp1(symbol, buildExpr(args[0]));
          return exprs.eapp(symbol, buildArgs(args));
      }
    }
    if (args.length === 2) {
      switch (builtin) {
        case "Neq":
          return exprs.eneq(buildExpr(args[0]), buildExpr(args[1]));
        case "Notmem":
          return exprs.enot(
            exprs.eapp2ById("TLA.in", IN_ID, buildExpr(args[0]), buildExpr(args[1])),
          );
        case "Minus":
          return exprs.eapp2(
            "arith.add",
            buildExpr(args[0]),
            exprs.eapp1("arith.minus", buildExpr(args[1])),
          );
        case "Gteq":
          return exprs.eapp2("arith.le", buildExpr(args[1]), buildExpr(args[0]));
        case "Gt":
          return exprs.eapp2("arith.lt", buildExpr(args[1]), buildExpr(args[0]));
      }
    }
    if (builtin === "Unprimable" && args.length === 1) return buildExpr(args[0]);
    throw getUnprintableError(builtin, args.length, "Backend.Zenon.fmt_apply");
  };

  const buildApply = (operator: Expr, args: Expr[]): ZenonExpr => {
    switch (operator.kind) {
      case "Ix": {
        const stackIndex = boundNames.length - operator.index;
        if (operator.index <= 0 || stackIndex < 0) throw new TlapmBugError();
        const name = boundNames[stackIndex];
        if (name.length === 0) throw new FallbackZenonEncode();
        if (args.length === 0) {
          let cached = boundVars[stackIndex];
          if (cached === undefined) {
            cached = exprs.evar(name);
            boundVars[stackIndex] = cached;
          }
          return cached;
        }
        if (args.length === 1) return exprs.eapp1(name, buildExpr(args[0]));
        if (args.length === 2) return exprs.eapp2(name, buildExpr(args[0]), buildExpr(args[1]));
        return exprs.eapp(name, buildArgs(args));
      }
      case "Opaque": {
        const name = pickle(operator.name);
        if (!isSafeZenonIdent(name)) throw new FallbackZenonEncode();
        if (args.length === 0) return exprs.evar(name);
        if (args.length === 1) return exprs.eapp1(name, buildExpr(args[0]));
        if (args.length === 2) return exprs.eapp2(name, buildExpr(args[0]), buildExpr(args[1]));
        return exprs.eapp(name, buildArgs(args));
      }
      case "Internal":
        return buildInternal(operator.builtin, args);
      case "Lambda": {
        const names: string[] = [];
        for (let index = 0; index < operator.params.length; index++) {
          names.push(adjoin(operator.params[index].name));
        }
        let body = buildExpr(operator.body);
        popBound(operator.params.length);
        for (let index = names.length - 1; index >= 0; index--) {
          body = exprs.elam(exprs.evar(names[index]), UNIVERSE, body);
        }
        return body;
      }
      default:
        throw new TlapmBugError();
    }
  };

  const buildQuant = (quantifier: "Forall" | "Exists", bounds: Bound[], body: Expr): ZenonExpr => {
    if (bounds.length === 0) return buildExpr(body);
    const split = splitFirstBound(quantifier, bounds, body);
    const isForall = quantifier === "Forall";
    if (split.first.domain.kind === "NoDomain") {
      const bound = adjoin(split.first.name);
      const inner = buildExpr(split.inner);
      popBound(1);
      return isForall
        ? exprs.eall(exprs.evar(bound), UNIVERSE, inner)
        : exprs.eex(exprs.evar(bound), UNIVERSE, inner);
    }
    if (split.first.domain.kind !== "Domain") throw new TlapmBugError();
    const domain = buildExpr(split.first.domain.expression);
    const bound = adjoin(split.first.name);
    const inner = buildExpr(split.inner);
    popBound(1);
    return exprs.eapp2(
      isForall ? "TLA.bAll" : "TLA.bEx",
      domain,
      exprs.elam(exprs.evar(bound), UNIVERSE, inner),
    );
  };

  const buildOneBound = (name: string, bounds: Bound[], body: Expr, what: string): ZenonExpr => {
    if (bounds.length !== 1) throw new TlaUnsupportedError(`${what} (multiple declared constants)`);
    const bound = bounds[0];
    if (bound.domain.kind !== "Domain") throw new TlapmBugError();
    const domain = buildExpr(bound.domain.expression);
    const boundName = adjoin(bound.name);
    const inner = buildExpr(body);
    popBound(1);
    return exprs.eapp2(name, domain, exprs.elam(exprs.evar(boundName), UNIVERSE, inner));
  };

  const buildNestedSequent = (innerSequent: Sequent, offset: number): ZenonExpr => {
    if (offset >= innerSequent.context.length) return buildExpr(innerSequent.active);
    const hyp = innerSequent.context[offset];
    if (hyp.kind === "Fact") {
      const fact = hyp.visibility === "Visible" ? buildExpr(hyp.expression) : undefined;
      bump();
      const rest = buildNestedSequent(innerSequent, offset + 1);
      popBound(1);
      return fact === undefined ? rest : exprs.eimply(fact, rest);
    }
    if (hyp.kind === "Defn") throw new TlapmBugError();
    const domain =
      hyp.kind === "Fresh" && hyp.domain && hyp.domainVisibility === "Visible"
        ? buildExpr(hyp.domain)
        : undefined;
    const name = adjoin(hyp.name);
    const rest = buildNestedSequent(innerSequent, offset + 1);
    popBound(1);
    if (hyp.kind === "Flex") {
      return exprs.eall(
        exprs.evar(name),
        UNIVERSE,
        exprs.eall(exprs.evar(`${name}'`), UNIVERSE, rest),
      );
    }
    return domain === undefined
      ? exprs.eall(exprs.evar(name), UNIVERSE, rest)
      : exprs.eapp2("TLA.bAll", domain, exprs.elam(exprs.evar(name), UNIVERSE, rest));
  };

  const buildExpr = (expression: Expr): ZenonExpr => {
    switch (expression.kind) {
      case "Ix":
      case "Internal":
      case "Opaque":
      case "Lambda":
        return buildApply(expression, []);
      case "Apply":
        return buildApply(expression.operator, expression.args);
      case "Sequent":
        return buildNestedSequent(expression.sequent, 0);
      case "With":
      case "Parens":
        return buildExpr(expression.expression);
      case "If":
        return exprs.eapp("TLA.cond", [
          buildExpr(expression.condition),
          buildExpr(expression.consequent),
          buildExpr(expression.alternative),
        ]);
      case "List": {
        if (expression.bullet === "Refs" && expression.items.length === 0)
          throw new TlapmBugError();
        if (expression.bullet === "Refs" && expression.items.length === 1)
          return buildExpr(expression.items[0]);
        if (expression.items.length === 0) throw new FallbackZenonEncode();
        return foldRightZenon(
          expression.bullet === "Or" ? exprs.eor : exprs.eand,
          buildArgs(expression.items),
        );
      }
      case "Quant":
        return buildQuant(expression.quantifier, expression.bounds, expression.body);
      case "Tquant":
        throw new TlaUnsupportedError("\\AA or \\EE");
      case "Choose": {
        if (expression.domain) {
          const domain = buildExpr(expression.domain);
          const bound = adjoin(expression.name);
          const body = buildExpr(expression.body);
          popBound(1);
          return exprs.eapp2("TLA.bChoice", domain, exprs.elam(exprs.evar(bound), UNIVERSE, body));
        }
        const bound = adjoin(expression.name);
        const body = buildExpr(expression.body);
        popBound(1);
        return exprs.etau(exprs.evar(bound), UNIVERSE, body);
      }
      case "SetSt": {
        const domain = buildExpr(expression.domain);
        const bound = adjoin(expression.name);
        const body = buildExpr(expression.body);
        popBound(1);
        return exprs.eapp2("TLA.subsetOf", domain, exprs.elam(exprs.evar(bound), UNIVERSE, body));
      }
      case "SetOf":
        return buildOneBound("TLA.setOfAll", expression.bounds, expression.element, "Setof");
      case "Fcn":
        return buildOneBound("TLA.Fcn", expression.bounds, expression.body, "Fcn");
      case "SetEnum":
        return expression.elements.length === 0
          ? exprs.evar("TLA.emptyset")
          : exprs.eapp("TLA.set", buildArgs(expression.elements));
      case "FcnApp": {
        const target = buildExpr(expression.function);
        return expression.args.length === 1
          ? exprs.eapp2ById("TLA.fapply", FAPPLY_ID, target, buildExpr(expression.args[0]))
          : exprs.eapp2ById(
              "TLA.fapply",
              FAPPLY_ID,
              target,
              exprs.eapp("TLA.tuple", buildArgs(expression.args)),
            );
      }
      case "Arrow":
        return exprs.eapp2(
          "TLA.FuncSet",
          buildExpr(expression.domain),
          buildExpr(expression.range),
        );
      case "Rect":
      case "Record": {
        const args: ZenonExpr[] = [];
        for (let index = 0; index < expression.fields.length; index++) {
          const field = expression.fields[index];
          args.push(makeString(field.name), buildExpr(field.value));
        }
        return exprs.eapp(expression.kind === "Rect" ? "TLA.recordset" : "TLA.record", args);
      }
      case "Except": {
        const spec = expression.specs[0];
        if (expression.specs.length !== 1 || spec.trail.length !== 1)
          throw new TlaUnsupportedError("complex EXCEPT");
        const point = spec.trail[0];
        const argument =
          point.kind === "Dot" ? makeString(point.field) : buildExpr(point.expression);
        return exprs.eapp("TLA.except", [
          buildExpr(expression.function),
          argument,
          buildExpr(spec.value),
        ]);
      }
      case "Dot":
        return exprs.eapp2ById(
          "TLA.fapply",
          FAPPLY_ID,
          buildExpr(expression.expression),
          makeString(expression.field),
        );
      case "Tuple":
        return exprs.eapp("TLA.tuple", buildArgs(expression.elements));
      case "Product":
        return expression.factors.length === 2
          ? exprs.eapp2(
              "TLA.prod",
              buildExpr(expression.factors[0]),
              buildExpr(expression.factors[1]),
            )
          : exprs.eapp1("TLA.Product", exprs.eapp("TLA.tuple", buildArgs(expression.factors)));
      case "Sub":
      case "Tsub":
      case "Fair":
        throw new TlaUnsupportedError(expression.kind);
      case "Case": {
        const args: ZenonExpr[] = [];
        for (let index = 0; index < expression.arms.length; index++) {
          const arm = expression.arms[index];
          args.push(buildExpr(arm.condition), buildExpr(arm.body));
        }
        if (expression.other !== undefined) args.push(buildExpr(expression.other));
        return exprs.eapp("TLA.CASE", args);
      }
      case "String":
        return makeString(expression.value);
      case "Num": {
        if (expression.fraction !== "") throw new TlaUnsupportedError("Real number constants");
        const count = Number.parseInt(expression.integer, 10);
        if (!Number.isSafeInteger(count) || count < 0) throw new FallbackZenonEncode();
        let current: ZenonExpr = exprs.evar("0");
        if (count > 0) {
          const succ = exprs.evar("TLA.Succ");
          for (let index = 0; index < count; index++) {
            current = exprs.eapp2ById("TLA.fapply", FAPPLY_ID, succ, current);
          }
        }
        return current;
      }
      case "Bang":
      case "Let":
      case "At":
        throw new TlapmBugError();
    }
  };

  try {
    const phrases: Phrase[] = [];
    for (let index = 0; index < sequent.context.length; index++) {
      const hyp = sequent.context[index];
      switch (hyp.kind) {
        case "Fresh": {
          const domain =
            hyp.domain && hyp.domainVisibility === "Visible" ? buildExpr(hyp.domain) : undefined;
          const name = adjoin(hyp.name);
          if (domain !== undefined) {
            phrases.push({
              kind: "hyp",
              name: `${name}_in`,
              formula: exprs.eapp2ById("TLA.in", IN_ID, exprs.evar(name), domain),
              goalness: 1,
            });
          }
          break;
        }
        case "Flex":
          adjoin(hyp.name);
          break;
        case "Defn":
          adjoin(hyp.definition.name);
          break;
        case "Fact": {
          const count = String(context.stack.length);
          const fact =
            hyp.visibility === "Visible"
              ? printFact(context, () => buildExpr(hyp.expression))
              : undefined;
          boundNames.length = context.stack.length;
          boundVars.length = context.stack.length;
          bump();
          if (fact !== undefined && !(fact instanceof TlaUnsupportedError)) {
            phrases.push({ kind: "hyp", name: `v'${count}`, formula: fact, goalness: 1 });
          }
          break;
        }
      }
    }
    phrases.push({
      kind: "hyp",
      name: GOAL_NAME,
      formula: exprs.enot(buildExpr(sequent.active)),
      goalness: 0,
    });
    return phrases;
  } catch (error) {
    if (error instanceof FallbackZenonEncode) return undefined;
    if (!(error instanceof TlaUnsupportedError)) throw error;
    throw new TlaProverError(`Zenon: unsupported operator ${error.message}`);
  }
};
