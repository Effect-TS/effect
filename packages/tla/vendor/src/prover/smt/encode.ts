import {
  applyBuiltin,
  createContextMap,
  placeAt,
  mapChildren,
  mapHyp,
  type Expr,
  type Hyp,
  type Sequent,
} from "../../obligations/expression";
import { compareNames } from "../../obligations/module";
import { createPrinter } from "./context";
import { simplifySets } from "./simplify";
import { layOutCommand } from "./layout";
import { getSymbolSpec, type CollectState, type SymbolSpec } from "./data";
import type { Entry } from "./flatten";
import { declare, getTlaName, NATIVE_OPERATORS, replaceTokens } from "./format";
import { getSort } from "./types";
import {
  createEncoder,
  declareConstant,
  encodeBool,
  getEntries,
  getUniqueName,
  push,
  searchDeclarationType,
  type Binding,
  type Encoder,
  type EncodingSession,
  type Env,
  type Mode,
  type SmtEncoding,
} from "./rewrite";
import { compareAxioms, getAxiomKey, type Axiom } from "./table";

type RecordExpr = Extract<Expr, { kind: "Record" }>;

const isSameFieldSet = (left: RecordExpr, right: RecordExpr) =>
  left.fields.length === right.fields.length &&
  left.fields.every((field) => right.fields.some((other) => other.name === field.name)) &&
  right.fields.every((field) => left.fields.some((other) => other.name === field.name));

const conjoinRight = (items: Expr[]): Expr =>
  items.length === 1
    ? items[0]
    : applyBuiltin("Conj", [items[0], conjoinRight(items.slice(1))], items[0]);

const decompose = (left: Expr, right: Expr, from: Expr): Expr => {
  if (left.kind !== "Record" || right.kind !== "Record" || !isSameFieldSet(left, right))
    return applyBuiltin("Eq", [left, right], from);
  return conjoinRight(
    left.fields.map((field) =>
      decompose(
        field.value,
        right.fields.find((other) => other.name === field.name)?.value ?? field.value,
        from,
      ),
    ),
  );
};

const simplifyRecordEqualities = (expression: Expr): Expr => {
  const inner = mapChildren(expression, simplifyRecordEqualities);
  if (
    inner.kind !== "Apply" ||
    inner.operator.kind !== "Internal" ||
    inner.operator.builtin !== "Eq" ||
    inner.args.length !== 2 ||
    inner.args[0].kind !== "Record" ||
    inner.args[1].kind !== "Record"
  )
    return inner;
  return placeAt(decompose(inner.args[0], inner.args[1], inner), inner);
};

// tlapm doesn't visit the field values, so a record inside a record keeps its written order.
const sortRecordFields = (expression: Expr): Expr =>
  expression.kind === "Record" || expression.kind === "Rect"
    ? {
        ...expression,
        fields: expression.fields.toSorted((left, right) => compareNames(left.name, right.name)),
      }
    : mapChildren(expression, sortRecordFields);

const collectSymbols = (entries: Entry[], encoder: Encoder) => {
  const state: CollectState = {
    encoding: encoder.encoding,
    recordFields: encoder.recordFields,
    setTypes: encoder.setTypes,
    strings: [],
    integers: [],
    isFunConstr: false,
    isFunSet: false,
    isExcept: false,
    tuples: [],
    records: [],
    anonymous: encoder.anonymous,
  };
  const symbols = new Map<string, SymbolSpec>();
  const axioms = new Map<string, Axiom>();
  const add = (name: string) => {
    if (symbols.has(name)) return;
    const work = new Set([name]);
    while (work.size > 0) {
      let next: string | undefined;
      for (const candidate of work) {
        if (next === undefined || compareNames(candidate, next) < 0) next = candidate;
      }
      if (next === undefined) break;
      work.delete(next);
      if (symbols.has(next)) continue;
      const spec = getSymbolSpec(next, state);
      symbols.set(next, spec);
      for (let index = 0; index < spec.deps.length; index++) {
        const dep = spec.deps[index];
        if (!symbols.has(dep)) work.add(dep);
      }
      for (let index = 0; index < spec.axioms.length; index++) {
        const entry = spec.axioms[index];
        axioms.set(getAxiomKey(entry), entry);
      }
    }
  };
  const flattened = encoder.flattener.flattened;
  const visit = (text: string) => {
    const pending: { depth: number; text: string }[] = [];
    const length = text.length;
    let depth = 0;
    let prevWasOpen = false;
    let index = 0;
    while (index < length) {
      const code = text.charCodeAt(index);
      if (code <= 32) {
        index++;
        continue;
      }
      if (code === 40) {
        depth++;
        prevWasOpen = true;
        index++;
        continue;
      }
      if (code === 41) {
        if (pending.length > 0 && pending[pending.length - 1].depth === depth) {
          visit(pending.pop()?.text ?? "");
        }
        depth--;
        prevWasOpen = false;
        index++;
        continue;
      }
      const start = index;
      index++;
      while (index < length) {
        const nextCode = text.charCodeAt(index);
        if (nextCode <= 32 || nextCode === 40 || nextCode === 41) break;
        index++;
      }
      const token = text.slice(start, index);
      const flat = flattened.get(token);
      if (flat === undefined) {
        const builtin = getTlaName(token);
        if (builtin !== undefined) add(builtin);
      } else {
        if (flat.kind !== "") add(flat.kind);
        if (prevWasOpen) pending.push({ depth, text: flat.visit });
        else visit(flat.visit);
      }
      prevWasOpen = false;
    }
  };
  for (const entry of entries) {
    if (typeof entry === "string") visit(entry);
    else if ("omitted" in entry) visit(entry.omitted);
  }
  return { symbols, axioms };
};

const HYPOTHESIS: Mode = { isOmitted: false, polarity: "Negative", at: undefined, depth: 0 };

const isExpanded = (hyp: Extract<Hyp, { kind: "Defn" }>) =>
  hyp.definition.kind === "Bpragma" ||
  (hyp.definition.kind === "Operator" && hyp.visibility === "Visible");

const isSecondOrder = (expression: Expr) =>
  expression.kind === "Sequent" &&
  expression.sequent.context.some((hyp) => hyp.kind === "Fresh" && hyp.shape > 0);

interface EncodedContext {
  env: Env | undefined;
  entries: Entry[];
}

const simplifyAndSortRecords = (expression: Expr): Expr => {
  const simplified = simplifyRecordEqualities(expression);
  return sortRecordFields(simplified);
};

const prepareSmtContext = createContextMap(undefined, (_state, hyp) => [
  undefined,
  mapHyp(hyp, simplifyAndSortRecords, "all"),
]);

const encodeContext = (sequent: Sequent, encoder: Encoder): EncodedContext => {
  const context = sequent.context;
  let env: Env | undefined;
  const entries: Entry[] = [];
  const pushEntries = (items: Entry[]) => {
    for (let i = 0; i < items.length; i++) entries.push(items[i]);
  };
  for (let index = 0; index < context.length; index++) {
    const hyp = context[index];
    switch (hyp.kind) {
      case "Fresh": {
        const symbol = getUniqueName(encoder, hyp.name);
        if (hyp.shape > 0) {
          env = push(env, { kind: "operator", symbol, arity: hyp.shape });
          entries.push(declare(symbol, hyp.shape));
          break;
        }
        const restSequent: Sequent = { context: context.slice(index + 1), active: sequent.active };
        const declared = declareConstant(
          encoder,
          hyp,
          hyp.domainVisibility === "Visible" ? hyp.domain : undefined,
          restSequent,
          env,
          HYPOTHESIS,
        );
        const binding: Binding = { kind: "constant", symbol, type: declared.type };
        const declaration = declare(symbol, 0, getSort(declared.type));
        const guard = declared.getGuard(symbol);
        env = push(env, binding);
        entries.push(declaration);
        if (guard !== undefined) pushEntries(getEntries(encoder, `(assert ${guard})`));
        break;
      }
      case "Flex": {
        const rest: Expr = {
          kind: "Sequent",
          sequent: { context: context.slice(index + 1), active: sequent.active },
        };
        const symbol = getUniqueName(encoder, hyp.name);
        const primed = getUniqueName(encoder, `${hyp.name}_prime`);
        const type = searchDeclarationType(encoder, rest, true, env, HYPOTHESIS);
        const variable: Binding = { kind: "variable", name: hyp.name, symbol, primed, type };
        const primedType = searchDeclarationType(
          encoder,
          rest,
          true,
          push(env, variable),
          HYPOTHESIS,
          `${hyp.name}#prime`,
        );
        env = push(env, { ...variable, primedType });
        entries.push(declare(symbol, 0, getSort(type)), declare(primed, 0, getSort(primedType)));
        break;
      }
      case "Defn": {
        const definition = hyp.definition;
        if (isExpanded(hyp)) {
          env = push(env, { kind: "unsupported", reason: "an expanded definition" });
          break;
        }
        if (definition.kind === "Instance") {
          env = push(env, { kind: "unsupported", reason: "an instance" });
          entries.push(`; omitted declaration of '${definition.name}' (missing type)`);
          break;
        }
        if (definition.kind === "Recursive") {
          const symbol = getUniqueName(encoder, `CONSTANT_${definition.name}_`);
          env = push(env, { kind: "operator", symbol, arity: definition.shape });
          entries.push(declare(symbol, definition.shape));
          break;
        }
        if (definition.kind !== "Operator") {
          env = push(env, { kind: "unsupported", reason: "a definition" });
          break;
        }
        const body = definition.body;
        const params = body.kind === "Lambda" ? body.params : [];
        if (params.some((param) => param.shape > 0)) {
          env = push(env, {
            kind: "secondOrder",
            name: definition.name,
            shapes: params.map((param) => param.shape),
          });
          entries.push(`; omitted declaration of '${definition.name}' (second-order)`);
          break;
        }
        const symbol = getUniqueName(encoder, definition.name);
        const type =
          hyp.visibility === "Hidden" && body.kind !== "Lambda"
            ? searchDeclarationType(
                encoder,
                {
                  kind: "Sequent",
                  sequent: { context: context.slice(index + 1), active: sequent.active },
                },
                true,
                env,
                HYPOTHESIS,
              )
            : undefined;
        if (type !== undefined) {
          env = push(env, { kind: "constant", symbol, type });
          entries.push(declare(symbol, 0, getSort(type)));
        } else {
          env = push(env, { kind: "operator", symbol, arity: params.length });
          entries.push(declare(symbol, params.length));
        }
        break;
      }
      case "Fact": {
        const binding: Binding = { kind: "unsupported", reason: "a reference to a fact" };
        const currentEnv = env;
        env = push(env, binding);
        if (hyp.visibility === "Hidden") {
          entries.push("; hidden fact");
          break;
        }
        const isOmitted = isSecondOrder(hyp.expression);
        const factEntries = getEntries(
          encoder,
          `(assert ${encodeBool(encoder, hyp.expression, currentEnv, { ...HYPOTHESIS, isOmitted })})`,
        );
        if (isOmitted) {
          for (let i = 0; i < factEntries.length; i++) {
            const entry = factEntries[i];
            entries.push(typeof entry === "string" ? { omitted: entry } : entry);
          }
          entries.push("; omitted fact (second-order)");
        } else {
          pushEntries(factEntries);
        }
        break;
      }
    }
  }
  return { env, entries };
};

interface SmtHeader {
  version: string;
  id: number;
  location: string;
  logic: string;
}

export const encodeSmt = (
  prepared: Sequent,
  session: EncodingSession,
  header: SmtHeader,
  encoding: SmtEncoding,
  isCompact = false,
) => {
  const preparedSequent: Sequent = {
    context: prepareSmtContext(prepared.context).context,
    active: simplifyAndSortRecords(prepared.active),
  };
  const sequent = simplifySets(preparedSequent, encoding.rewriteLevel);
  const encoder = createEncoder(session, encoding);
  const context = encodeContext(sequent, encoder);
  const goal = isSecondOrder(sequent.active)
    ? []
    : getEntries(
        encoder,
        `(assert (! (not ${encodeBool(encoder, sequent.active, context.env, { ...HYPOTHESIS, polarity: "Positive" })}) :named |Goal|))`,
      );
  const resolve = createPrinter(encoder.declared);
  const collected = collectSymbols([...context.entries, ...goal], encoder);
  const declarations = [...collected.symbols]
    .toSorted((left, right) => compareNames(left[0], right[0]))
    .flatMap((symbol) => (symbol[1].declaration === undefined ? [] : [symbol[1].declaration]));
  const axioms = [...collected.axioms.values()]
    .toSorted(compareAxioms)
    .map((entry) =>
      entry.formula === undefined
        ? "; omitted fact (second-order)"
        : `(assert (! ${entry.formula} :named |${entry.label}|))`,
    );
  const keys = new Set(collected.axioms.keys());
  const getLines = (entries: Entry[]) =>
    entries.flatMap((entry) => {
      if (typeof entry === "string") return [entry];
      return "omitted" in entry ? [] : entry.getLines(keys);
    });
  const hypotheses = [...declarations, ...axioms, ...getLines(context.entries)];
  const lines = [...hypotheses, ...getLines(goal)];
  const isIdvUsed =
    lines.some((line) => /\bIdv\b/.test(line)) ||
    sequent.context.some(
      (hyp) =>
        hyp.kind === "Defn" &&
        (hyp.definition.kind === "Operator" || hyp.definition.kind === "Recursive") &&
        !isExpanded(hyp),
    );
  if (isCompact) {
    const parts: string[] = [`(set-logic ${header.logic})\n`];
    if (isIdvUsed) parts.push("(declare-sort Idv 0)\n");
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index];
      if (!line.startsWith(";")) parts.push(`${replaceTokens(resolve(line), NATIVE_OPERATORS)}\n`);
    }
    parts.push("(check-sat)\n(exit)\n");
    return parts.join("");
  }
  const printCommand = (line: string) => {
    if (line.startsWith(";")) return line;
    const command = layOutCommand(replaceTokens(resolve(line), NATIVE_OPERATORS));
    const name = /:named \|([^|]*)\|\)\)$/.exec(line)?.[1];
    if (name === undefined) return command;
    return `;; ${name === "Goal" ? name : `Axiom: ${name}`}\n${command}`;
  };
  return [
    `;; TLA+ Proof Manager ${header.version}\n`,
    `;; Proof obligation #${header.id}\n`,
    `;; Generated from ${header.location}\n\n`,
    `(set-logic ${header.logic})\n\n`,
    ";; Sorts\n\n",
    isIdvUsed ? "(declare-sort Idv 0)\n" : "",
    "\n;; Hypotheses\n\n",
    hypotheses.length === 0 ? "\n" : "",
    ...lines.map((line) => `${printCommand(line)}\n\n`),
    "(check-sat)\n(exit)\n",
  ].join("");
};
