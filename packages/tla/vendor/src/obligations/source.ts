import type {
  AssumeProve,
  Definition,
  Expression,
  Fact,
  Instance,
  Module,
  NewSymbol,
  ProofStep,
  QuantifierExpression,
  SourceLocation,
  SourceRange,
  UseOrHide,
} from "../ast";
import { hasSameSetAsPrevious } from "../ast";
import { TlaProofError, TlaUnsupportedError } from "../errors";
import {
  placeAt,
  getFact,
  mapChildren,
  type Bound,
  type Builtin,
  type Defn,
  type Expr,
  type Hyp,
  type InstanceDefinition,
  type Locus,
  type Selector,
  type Sequent,
} from "./expression";
import type { ModuleUnit, Mule } from "./module";
import type { createPragmas } from "./pragma";
import {
  expandChoose,
  expandFcn,
  expandQuant,
  expandSetOf,
  getUnbounded,
  type TuplyBound,
} from "./tuples";
import { lookupOperator } from "./operators";
import {
  getUnique,
  type Counter,
  type Proof,
  type Step,
  type StepNumber,
  type UseDef,
  type Usable,
} from "./proof";
import { withRangeEnd } from "../source-location";

const BUILTINS = new Map<string, Builtin>(
  Object.entries({
    "=>": "Implies",
    "<=>": "Equiv",
    "/\\": "Conj",
    "\\/": "Disj",
    "~": "Neg",
    "=": "Eq",
    "#": "Neq",
    SUBSET: "SUBSET",
    UNION: "UNION",
    DOMAIN: "DOMAIN",
    "\\subseteq": "Subseteq",
    "\\in": "Mem",
    "\\notin": "Notmem",
    "\\": "Setminus",
    "\\cap": "Cap",
    "\\cup": "Cup",
    "'": "Prime",
    "~>": "Leadsto",
    ENABLED: "ENABLED",
    UNCHANGED: "UNCHANGED",
    "\\cdot": "Cdot",
    "-+->": "Actplus",
    "[]": "BoxTrue",
    "<>": "Diamond",
    TRUE: "TRUE",
    FALSE: "FALSE",
    BOOLEAN: "BOOLEAN",
    STRING: "STRING",
  }),
);

const getOperatorDefinition = (name: string, body: Expr, location: Locus): Defn =>
  body.kind === "Fcn"
    ? { kind: "Operator", name, body, location, shouldBindSelf: true }
    : { kind: "Operator", name, body, location };

const getCanonicalName = (name: string) => lookupOperator(name).name;

const STEP_PATTERN = /^<(\d+|\*|\+)>([A-Za-z0-9_]*)\.*$/;

const mergeLoci = (left: Locus | undefined, right: Locus | undefined): Locus | undefined => {
  if (!left || !right) return left ?? right;
  const isLeftFirst =
    left.startLine < right.startLine ||
    (left.startLine === right.startLine && left.startColumn <= right.startColumn);
  const isLeftLast =
    left.endLine > right.endLine ||
    (left.endLine === right.endLine && left.endColumn >= right.endColumn);
  return {
    file: left.file,
    startLine: isLeftFirst ? left.startLine : right.startLine,
    startColumn: isLeftFirst ? left.startColumn : right.startColumn,
    endLine: isLeftLast ? left.endLine : right.endLine,
    endColumn: isLeftLast ? left.endColumn : right.endColumn,
  };
};

const TUPLY_FAILURE = "use instead the class`E_visit.iter_concrete`";
const STEP_TUPLY_FAILURE = "use instead the class `P_visit.map_concrete`";

export const createModuleConverter = (
  pragmas: ReturnType<typeof createPragmas>,
  text: string,
  counter: Counter,
  isExpandingTuples: boolean,
) => {
  const file = pragmas.file;
  const lines = text.split("\n");

  const getRangeLocus = (range: SourceRange): Locus => ({
    file,
    startLine: range.start.line,
    startColumn: range.start.column,
    endLine: range.end.line,
    endColumn: range.end.column + 1,
  });

  const withExpressionMethod = (expression: Expr, owner: Expression | AssumeProve): Expr => {
    const method = pragmas.methods.get(owner);
    return method ? placeAt({ kind: "With", expression, method }, expression) : expression;
  };

  const getPointLocus = (location: SourceLocation, length: number): Locus => ({
    file,
    startLine: location.line,
    startColumn: location.column,
    endLine: location.line,
    endColumn: location.column + length,
  });

  const getLocus = (location: SourceLocation): Locus =>
    location.range ? getRangeLocus(location.range) : getPointLocus(location, 1);

  const convertOperator = (canonical: string, location: Locus | undefined): Expr => {
    const builtin = BUILTINS.get(canonical);
    return placeAt(builtin ? { kind: "Internal", builtin } : { kind: "Opaque", name: canonical }, {
      location,
    });
  };

  const convertName = (
    name: string,
    args: Expr[],
    location: Locus,
    argumentCounts?: number[],
  ): Expr => {
    if (name.startsWith("<") && !name.includes("!")) {
      const operator = placeAt({ kind: "Opaque", name }, { location });
      return placeAt({ kind: "Bang", expression: operator, selectors: [] }, { location });
    }
    const builtin = BUILTINS.get(name);
    if (builtin && args.length === 0) return placeAt({ kind: "Internal", builtin }, { location });
    const names = name.split("!");
    if (names.length === 1) {
      const operator = placeAt({ kind: "Opaque", name }, { location });
      return args.length === 0
        ? operator
        : placeAt({ kind: "Apply", operator, args }, { location });
    }
    const counts =
      argumentCounts ?? names.map((_name, index) => (index === names.length - 1 ? args.length : 0));
    const offsets = counts.map((_count, index) =>
      counts.slice(0, index).reduce((total, count) => total + count, 0),
    );
    const getArgs = (index: number) => args.slice(offsets[index], offsets[index] + counts[index]);
    const head = placeAt({ kind: "Opaque", name: names[0] }, { location });
    return placeAt(
      {
        kind: "Bang",
        expression:
          counts[0] === 0
            ? head
            : placeAt({ kind: "Apply", operator: head, args: getArgs(0) }, { location }),
        selectors: names.slice(1).map((label, index) => ({
          kind: "Label",
          label: getCanonicalName(label),
          args: getArgs(index + 1),
        })),
      },
      { location },
    );
  };

  const convertBounds = (bounds: QuantifierExpression["bounds"], isExcept: boolean): Bound[] =>
    bounds.map((bound, index) => {
      if (bound.pattern.kind === "Tuple")
        throw new TlaProofError("Unexpected tuple declaration", { failure: TUPLY_FAILURE });
      const range = bound.pattern.ranges?.[0];
      return {
        name: bound.pattern.name,
        level: "Constant",
        domain: hasSameSetAsPrevious(bounds, index)
          ? { kind: "Ditto" }
          : { kind: "Domain", expression: convertExpression(bound.set, isExcept) },
        ...(range && { location: getRangeLocus(range) }),
      };
    });

  const getTuplyBounds = (
    bounds: QuantifierExpression["bounds"],
    isExcept: boolean,
  ): TuplyBound[] =>
    bounds.map((bound, index) => {
      const domain = convertExpression(bound.set, isExcept);
      if (bound.pattern.kind === "Tuple")
        return { kind: "Tuple", names: bound.pattern.names, domain };
      return {
        kind: "Name",
        name: bound.pattern.name,
        domain: hasSameSetAsPrevious(bounds, index)
          ? { kind: "Ditto" }
          : { kind: "Domain", expression: domain },
      };
    });

  const hasTuple = (bounds: QuantifierExpression["bounds"]) =>
    bounds.some((bound) => bound.pattern.kind === "Tuple");

  const convertStepBounds = (body: { names: string[]; bounds: QuantifierExpression["bounds"] }) => {
    if (hasTuple(body.bounds))
      throw new TlaProofError("Unexpected tuple declaration", { failure: STEP_TUPLY_FAILURE });
    return body.names.length > 0 ? getUnbounded(body.names) : convertBounds(body.bounds, false);
  };

  const expandTuples = (expanded: Expr, location: Locus) => {
    if (!isExpandingTuples)
      throw new TlaProofError("Unexpected tuple declaration", { failure: TUPLY_FAILURE });
    return placeAt(expanded, { location });
  };

  const convertExpression = (expression: Expression, isExcept: boolean): Expr => {
    const location = getLocus(expression.location);
    const recurse = (inner: Expression) => convertExpression(inner, isExcept);
    const applyUnary = (builtin: Builtin, operand: Expr): Expr =>
      placeAt(
        { kind: "Apply", operator: { kind: "Internal", builtin }, args: [operand] },
        { location },
      );
    switch (expression.kind) {
      case "Number":
        return placeAt(
          { kind: "Num", integer: expression.text ?? String(expression.value), fraction: "" },
          { location },
        );
      case "Decimal": {
        const [integer, fraction] = expression.text.split(".");
        return placeAt({ kind: "Num", integer, fraction }, { location });
      }
      case "String":
        return placeAt({ kind: "String", value: expression.value }, { location });
      case "Identifier":
        return convertName(expression.name, [], location);
      case "Apply": {
        const args = expression.args.map(recurse);
        const operator = lookupOperator(expression.operator);
        if (operator.fixity !== "Nonfix") {
          return placeAt(
            { kind: "Apply", operator: convertOperator(operator.name, undefined), args },
            { location },
          );
        }
        return convertName(expression.operator, args, location, expression.argumentCounts);
      }
      case "OperatorReference":
        return convertOperator(getCanonicalName(expression.operator), location);
      case "Lambda":
        return placeAt(
          {
            kind: "Lambda",
            params: expression.params.map((name) => ({ name, shape: 0 })),
            body: recurse(expression.body),
          },
          { location },
        );
      case "And":
      case "Or": {
        const items = expression.operands.map(recurse);
        if (expression.isBulleted)
          return placeAt({ kind: "List", bullet: expression.kind, items }, { location });
        const builtin = expression.kind === "And" ? "Conj" : "Disj";
        return items.reduce((left, right) =>
          placeAt(
            { kind: "Apply", operator: { kind: "Internal", builtin }, args: [left, right] },
            { location: mergeLoci(left.location, right.location) },
          ),
        );
      }
      case "Prime":
        return applyUnary("Prime", recurse(expression.expression));
      case "Unchanged":
        return applyUnary("UNCHANGED", recurse(expression.expression));
      case "Enabled":
        return applyUnary("ENABLED", recurse(expression.expression));
      case "If":
        return placeAt(
          {
            kind: "If",
            condition: recurse(expression.condition),
            consequent: recurse(expression.consequent),
            alternative: recurse(expression.alternative),
          },
          { location },
        );
      case "Case":
        return placeAt(
          {
            kind: "Case",
            arms: expression.arms.map((arm) => ({
              condition: recurse(arm.condition),
              body: recurse(arm.body),
            })),
            other: expression.other && recurse(expression.other),
          },
          { location },
        );
      case "Let":
        return placeAt(
          {
            kind: "Let",
            definitions: [...expression.definitions, ...(expression.instances ?? [])]
              .sort(
                (left, right) =>
                  left.location.line - right.location.line ||
                  left.location.column - right.location.column,
              )
              .map((definition) => convertDefinition(definition, isExcept)),
            body: recurse(expression.body),
          },
          { location },
        );
      case "Forall":
      case "Exists":
        if (hasTuple(expression.bounds)) {
          return expandTuples(
            expandQuant(
              expression.kind,
              getTuplyBounds(expression.bounds, isExcept),
              recurse(expression.body),
            ),
            location,
          );
        }
        return placeAt(
          {
            kind: "Quant",
            quantifier: expression.kind,
            bounds: convertBounds(expression.bounds, isExcept),
            body: recurse(expression.body),
          },
          { location },
        );
      case "UnboundedQuantifier": {
        const body = recurse(expression.body);
        const quantifier = expression.quantifier;
        return expression.isTemporal
          ? placeAt({ kind: "Tquant", quantifier, names: expression.names, body }, { location })
          : placeAt(
              { kind: "Quant", quantifier, bounds: getUnbounded(expression.names), body },
              { location },
            );
      }
      case "Choose":
        if (expression.pattern.kind === "Tuple") {
          return expandTuples(
            expandChoose(
              { kind: "Choose", domain: expression.set && recurse(expression.set) },
              expression.pattern.names,
              recurse(expression.body),
            ),
            location,
          );
        }
        return placeAt(
          {
            kind: "Choose",
            name: expression.pattern.name,
            domain: expression.set && recurse(expression.set),
            body: recurse(expression.body),
          },
          { location },
        );
      case "SetEnumeration":
        return placeAt(
          { kind: "SetEnum", elements: expression.elements.map(recurse) },
          { location },
        );
      case "SetFilter":
        if (expression.bound.pattern.kind === "Tuple") {
          return expandTuples(
            expandChoose(
              { kind: "SetSt", domain: recurse(expression.bound.set) },
              expression.bound.pattern.names,
              recurse(expression.predicate),
            ),
            location,
          );
        }
        return placeAt(
          {
            kind: "SetSt",
            name: expression.bound.pattern.name,
            domain: recurse(expression.bound.set),
            body: recurse(expression.predicate),
          },
          { location },
        );
      case "SetMap":
        if (hasTuple(expression.bounds)) {
          return expandTuples(
            expandSetOf(
              recurse(expression.expression),
              getTuplyBounds(expression.bounds, isExcept),
            ),
            location,
          );
        }
        return placeAt(
          {
            kind: "SetOf",
            element: recurse(expression.expression),
            bounds: convertBounds(expression.bounds, isExcept),
          },
          { location },
        );
      case "Tuple":
        return placeAt({ kind: "Tuple", elements: expression.elements.map(recurse) }, { location });
      case "FunctionConstruction":
        if (hasTuple(expression.bounds)) {
          return expandTuples(
            expandFcn(getTuplyBounds(expression.bounds, isExcept), recurse(expression.body)),
            location,
          );
        }
        return placeAt(
          {
            kind: "Fcn",
            bounds: convertBounds(expression.bounds, isExcept),
            body: recurse(expression.body),
          },
          { location },
        );
      case "FunctionSet":
        return placeAt(
          { kind: "Arrow", domain: recurse(expression.domain), range: recurse(expression.range) },
          { location },
        );
      case "Record":
      case "RecordSet":
        return placeAt(
          {
            kind: expression.kind === "Record" ? "Record" : "Rect",
            fields: expression.fields.map((field) => ({
              name: field.name,
              value: recurse(field.value),
            })),
          },
          { location },
        );
      case "Except":
        return placeAt(
          {
            kind: "Except",
            function: recurse(expression.function),
            specs: expression.updates.map((update) => ({
              trail: update.path.map((point) =>
                point.kind === "Field"
                  ? { kind: "Dot", field: point.name }
                  : {
                      kind: "Apply",
                      expression:
                        point.args.length === 1
                          ? recurse(point.args[0])
                          : { kind: "Tuple", elements: point.args.map(recurse) },
                    },
              ),
              value: convertExpression(update.value, true),
            })),
          },
          { location },
        );
      case "ExceptAt":
        return placeAt({ kind: "At", isExcept }, { location });
      case "EnabledVariable":
        throw new TlaProofError("Unexpected variable of an instance inside ENABLED");
      case "Bracket":
        throw new TlaProofError("Unexpected [ without a function or subscript");
      case "FunctionApplication":
        return placeAt(
          {
            kind: "FcnApp",
            function: recurse(expression.function),
            args: expression.args.map(recurse),
          },
          { location },
        );
      case "FieldAccess":
        return placeAt(
          { kind: "Dot", expression: recurse(expression.record), field: expression.field },
          { location },
        );
      case "Product":
        return placeAt({ kind: "Product", factors: expression.factors.map(recurse) }, { location });
      case "Always":
      case "Eventually": {
        const inner = expression.expression;
        if (
          (expression.kind === "Always" && inner.kind === "BoxAction") ||
          (expression.kind === "Eventually" && inner.kind === "AngleAction")
        ) {
          return placeAt(
            {
              kind: "Tsub",
              modal: expression.kind === "Always" ? "Box" : "Dia",
              action: recurse(inner.action),
              subscript: recurse(inner.subscript),
            },
            { location },
          );
        }
        return applyUnary(expression.kind === "Always" ? "BoxTrue" : "Diamond", recurse(inner));
      }
      case "BoxAction":
      case "AngleAction":
        return placeAt(
          {
            kind: "Sub",
            modal: expression.kind === "BoxAction" ? "Box" : "Dia",
            action: recurse(expression.action),
            subscript: recurse(expression.subscript),
          },
          { location },
        );
      case "WeakFairness":
      case "StrongFairness": {
        // tlapm lexes WF_vars as WF_ and vars, both located at the whole word.
        const isGlued = /\w/.test(lines[location.startLine - 1]?.[location.startColumn + 2] ?? "");
        const moveGluedStart = (inner: Expr): Expr =>
          isGlued &&
          inner.location?.startLine === location.startLine &&
          inner.location.startColumn === location.startColumn + 3
            ? mapChildren(
                { ...inner, location: { ...inner.location, startColumn: location.startColumn } },
                moveGluedStart,
              )
            : inner;
        return placeAt(
          {
            kind: "Fair",
            fairness: expression.kind === "WeakFairness" ? "Weak" : "Strong",
            subscript: moveGluedStart(recurse(expression.subscript)),
            action: recurse(expression.action),
          },
          { location },
        );
      }
      case "Label":
        return placeAt(
          {
            kind: "Parens",
            expression: recurse(expression.body),
            form: {
              kind: "Nlabel",
              label: expression.name,
              names: expression.params,
              location: expression.head && getRangeLocus(expression.head),
            },
          },
          { location },
        );
      case "Selection":
        return recurse(expression.expression);
      case "Subexpression": {
        const [head, ...selectors] = expression.selectors;
        if (head.kind !== "Name") throw new TlaProofError("Unexpected subexpression reference");
        const operator = placeAt({ kind: "Opaque", name: head.name }, { location });
        const base =
          head.args.length === 0
            ? operator
            : placeAt({ kind: "Apply", operator, args: head.args.map(recurse) }, { location });
        return placeAt(
          {
            kind: "Bang",
            expression: base,
            selectors: selectors.map((selector): Selector => {
              switch (selector.kind) {
                case "Name":
                  return {
                    kind: "Label",
                    label: getCanonicalName(selector.name),
                    args: selector.args.map(recurse),
                  };
                case "Operand":
                  if (selector.operand === "<<") return { kind: "Left" };
                  if (selector.operand === ">>") return { kind: "Right" };
                  return { kind: "Number", value: selector.operand };
                case "Bound":
                  return { kind: "Instance", args: selector.args.map(recurse) };
                case "At":
                  return { kind: "At" };
                case "Colon":
                  return { kind: "Down" };
              }
            }),
          },
          { location },
        );
      }
    }
  };

  const convertInstance = (instance: Instance): InstanceDefinition => ({
    location: getRangeLocus(instance.definitionRange ?? instance.instanceRange),
    instanceLocation: getRangeLocus(instance.instanceRange),
    args: instance.params.map((param) => param.name),
    module: instance.module,
    substitutions: instance.substitutions.map((substitution) => ({
      name: getCanonicalName(substitution.name),
      expression: convertExpression(substitution.expression, false),
      location: getRangeLocus(substitution.nameRange),
    })),
  });

  const convertDefinition = (definition: Definition | Instance, isExcept = false): Defn => {
    const location = getLocus(definition.location);
    if (definition.kind === "Instance") {
      if (definition.name === undefined) throw new TlaProofError("Unexpected keyword INSTANCE");
      return {
        kind: "Instance",
        name: definition.name,
        instance: convertInstance(definition),
        location,
      };
    }
    const name =
      definition.kind === "Operator" && definition.params.length === 1 && definition.name === "-"
        ? "-."
        : getCanonicalName(definition.name);
    const body = convertExpression(definition.body, isExcept);
    if (definition.kind === "Function") {
      return getOperatorDefinition(
        name,
        hasTuple(definition.bounds)
          ? expandTuples(expandFcn(getTuplyBounds(definition.bounds, isExcept), body), location)
          : placeAt(
              { kind: "Fcn", bounds: convertBounds(definition.bounds, isExcept), body },
              { location },
            ),
        location,
      );
    }
    const operatorBody =
      definition.params.length === 0
        ? body
        : placeAt(
            {
              kind: "Lambda",
              params: definition.params.map((param) => ({
                name: getCanonicalName(param.name),
                shape: param.arity,
                ...(param.location && {
                  location: getPointLocus(param.location, param.name.length),
                }),
              })),
              body,
            },
            { location },
          );
    const methods = pragmas.settings.get(definition);
    return methods
      ? { kind: "Bpragma", name, body: operatorBody, methods, location }
      : getOperatorDefinition(name, operatorBody, location);
  };

  const convertNewSymbol = (symbol: NewSymbol): Hyp => {
    const location = getLocus(symbol.location);
    if (symbol.level === "Variable") return { kind: "Flex", name: symbol.name, location };
    return {
      kind: "Fresh",
      name: symbol.name,
      shape: symbol.arity,
      level: symbol.level,
      domain: symbol.set && convertExpression(symbol.set, false),
      domainVisibility: "Visible",
      location,
    };
  };

  const convertSequent = (statement: Expression | AssumeProve): Sequent => {
    if (statement.kind !== "AssumeProve")
      return { context: [], active: convertExpression(statement, false) };
    return {
      context: statement.assumptions.map((assumption): Hyp => {
        if (assumption.kind === "NewSymbol") return convertNewSymbol(assumption);
        const expression =
          assumption.kind === "AssumeProve"
            ? getLabeled(
                placeAt(
                  { kind: "Sequent", sequent: convertSequent(assumption) },
                  { location: getLocus(assumption.location) },
                ),
                assumption.label,
              )
            : convertFactLabel(assumption);
        return getFact(expression, "Visible", "Now", expression.location);
      }),
      active: convertExpression(statement.conclusion, false),
    };
  };

  const getLabeled = (expression: Expr, label: AssumeProve["label"]): Expr =>
    label === undefined
      ? expression
      : placeAt(
          { kind: "Parens", expression, form: { kind: "Xlabel", label: label.name, indices: [] } },
          { location: getLocus(label.location) },
        );

  const convertFactLabel = (expression: Expression): Expr =>
    expression.kind !== "Label" || expression.params.length > 0
      ? convertExpression(expression, false)
      : getLabeled(convertExpression(expression.body, false), expression);

  const convertFact = (fact: Fact): Expr => {
    if (fact.kind === "ModuleFact") {
      throw new TlaUnsupportedError("MODULE facts in proof obligations are not supported");
    }
    const expression = convertExpression(fact, false);
    return expression.kind === "Bang" && expression.selectors.length === 0
      ? expression.expression
      : expression;
  };

  const convertDef = (fact: Fact): UseDef => {
    const location = getLocus(fact.location);
    if (fact.kind === "ModuleFact") return { kind: "Dvar", name: fact.name, location };
    if (fact.kind === "Identifier")
      return { kind: "Dvar", name: getCanonicalName(fact.name), location };
    if (fact.kind === "OperatorReference")
      return { kind: "Dvar", name: getCanonicalName(fact.operator), location };
    throw new TlaUnsupportedError("This DEF clause in proof obligations is not supported");
  };

  const convertUsable = (use: { facts: Fact[]; defs: Fact[] }): Usable => ({
    facts: use.facts.map(convertFact),
    defs: use.defs.map(convertDef),
  });

  const getStepNumber = (token: RegExpExecArray | null, level: number): StepNumber =>
    token?.[2]
      ? { kind: "Named", level, label: token[2], isAnonymous: false }
      : { kind: "Unnamed", level, id: getUnique(counter) };

  const convertProof = (
    proof: ProofStep["proof"],
    level: number,
    enclosing: Locus | undefined,
  ): Proof => {
    if (!proof) return { kind: "Omitted", omission: "Implicit", location: enclosing };
    switch (proof.kind) {
      case "Obvious":
        return {
          kind: "Obvious",
          location: getRangeLocus(proof.keyword),
          method: pragmas.methods.get(proof),
          isSuppressed: pragmas.suppressions.has(proof),
        };
      case "Omitted":
        return {
          kind: "Omitted",
          omission: "Explicit",
          location: getRangeLocus(proof.keyword),
        };
      case "By":
        return {
          kind: "By",
          usable: convertUsable(proof),
          isOnly: proof.isOnly,
          location: getRangeLocus(proof.keyword),
          step: { kind: "Unnamed", level, id: 0 },
          method: pragmas.methods.get(proof),
          isSuppressed: pragmas.suppressions.has(proof),
        };
      case "Steps": {
        const tokens = proof.steps.map((step) => STEP_PATTERN.exec(step.token));
        const first = tokens[0];
        const stepLevel = first && first[1] !== "*" && first[1] !== "+" ? Number(first[1]) : level;
        const steps = proof.steps
          .slice(0, -1)
          .map((step, index) =>
            convertStep(step, getStepNumber(tokens[index], stepLevel), stepLevel),
          );
        const last = proof.steps[proof.steps.length - 1];
        const number = getStepNumber(tokens[tokens.length - 1], stepLevel);
        const head = getRangeLocus(last.head);
        const qedProof = convertProof(last.proof, stepLevel + 1, head);
        const qed = { proof: qedProof, location: mergeLoci(head, qedProof.location), step: number };
        const location = steps.reduce<Locus | undefined>(
          (merged, step) => mergeLoci(merged, step.location),
          qed.location,
        );
        return { kind: "Steps", steps, qed, location, step: qed.step };
      }
    }
  };

  const getUseLocus = (use: UseOrHide) =>
    mergeLoci(
      getRangeLocus(use.keyword),
      use.defs.length > 0 ? getLocus(use.defs[use.defs.length - 1].location) : undefined,
    );

  const convertStep = (step: ProofStep, number: StepNumber, level: number): Step => {
    const head = getRangeLocus(step.head);
    const body = step.body;
    const withProof = (make: (proof: Proof) => Step): Step => {
      const proof = convertProof(step.proof, level + 1, head);
      return { ...make(proof), location: mergeLoci(head, proof.location), step: number };
    };
    const withStepMethod = (converted: Step): Step => ({
      ...converted,
      location: head,
      method: pragmas.methods.get(body),
      step: number,
      isSuppressed: pragmas.suppressions.has(body),
    });
    switch (body.kind) {
      case "Use":
      case "Hide": {
        const location = mergeLoci(
          getRangeLocus(withRangeEnd(step.head, step.head.start)),
          getUseLocus(body),
        );
        const usable = convertUsable(body);
        return body.kind === "Use"
          ? {
              kind: "Use",
              usable,
              isOnly: body.isOnly,
              location,
              step: number,
              method: pragmas.methods.get(body),
              isSuppressed: pragmas.suppressions.has(body),
            }
          : { kind: "Hide", usable, location, step: number };
      }
      case "Instance":
        throw new TlaProofError("Unexpected keyword INSTANCE");
      case "Define":
        return {
          kind: "Define",
          definitions: body.definitions.map((definition) => convertDefinition(definition)),
          location: head,
          step: number,
        };
      case "Have":
        return withStepMethod({
          kind: "Have",
          expression: convertExpression(body.expression, false),
        });
      case "Take":
        return withStepMethod({ kind: "Take", bounds: convertStepBounds(body) });
      case "Witness":
        return withStepMethod({
          kind: "Witness",
          expressions: body.expressions.map((expression) => convertExpression(expression, false)),
        });
      case "Pick": {
        const bounds = convertStepBounds(body);
        const expression = convertExpression(body.body, false);
        return withProof((proof) => ({ kind: "Pick", bounds, expression, proof }));
      }
      case "Case": {
        const expression = convertExpression(body.expression, false);
        return withProof((proof) => ({ kind: "Pcase", expression, proof }));
      }
      case "Assert": {
        const sequent = convertSequent(body.statement);
        return withProof((proof) =>
          body.isSuffices
            ? { kind: "Suffices", sequent, proof }
            : { kind: "Assert", sequent, proof },
        );
      }
      case "Qed":
        throw new TlaUnsupportedError("QED in the middle of a proof");
    }
  };

  const convertModule = (module: Module): Mule => ({
    name: module.name,
    extendees: module.extends,
    extendeeLocations: module.extendsRanges.map(getRangeLocus),
    isImportant: false,
    location: getLocus(module.location),
    body: module.units.map((unit): ModuleUnit => {
      switch (unit.kind) {
        case "Constants":
        case "Recursive":
          return {
            kind: unit.kind === "Constants" ? "Constants" : "Recursives",
            declarations: unit.declarations.map((declaration) => ({
              name: getCanonicalName(declaration.name),
              shape: declaration.arity,
            })),
            location: getLocus(
              unit.kind === "Constants" ? unit.declarations[0].location : unit.location,
            ),
          };
        case "Variables":
          return {
            kind: "Variables",
            names: unit.declarations.map((declaration) => declaration.name),
            location: getLocus(unit.declarations[0].location),
          };
        case "Definition":
          return {
            kind: "Definition",
            definition: convertDefinition(unit.definition),
            whereDefined: "User",
            visibility: "Hidden",
            isLocal: unit.definition.isLocal,
            location: getLocus(unit.definition.location),
          };
        case "Instance": {
          const instance = unit.instance;
          const location = getLocus(instance.location);
          return instance.name === undefined
            ? {
                kind: "Anoninst",
                instance: convertInstance(instance),
                isLocal: instance.isLocal,
                location,
              }
            : {
                kind: "Definition",
                definition: convertDefinition(instance),
                whereDefined: "User",
                visibility: "Hidden",
                isLocal: instance.isLocal,
                location: getRangeLocus(instance.instanceRange),
              };
        }
        case "Assumption":
          return {
            kind: "Axiom",
            name: unit.assumption.name,
            expression: withExpressionMethod(
              convertExpression(unit.assumption.expression, false),
              unit.assumption.expression,
            ),
            location: getLocus(unit.assumption.location),
          };
        case "Theorem": {
          const theorem = unit.theorem;
          const location = getLocus(theorem.location);

          const sequent = convertSequent(theorem.statement);
          return {
            kind: "Theorem",
            name: theorem.name,
            sequent: {
              ...sequent,
              active: withExpressionMethod(sequent.active, theorem.statement),
            },
            axiomCount: 0,
            proof: convertProof(theorem.proof, 0, {
              ...location,
              startLine: location.endLine,
              startColumn: location.endColumn,
            }),
            location,
          };
        }
        case "Use": {
          // A module unit's locus takes in the suppress pragma that tlapm reads as its first tokens.
          const pragma = pragmas.suppressions.get(unit.use);
          return {
            kind: "Mutate",
            mode: unit.use.kind,
            usable: convertUsable(unit.use),
            location: mergeLoci(pragma && getPointLocus(pragma, 0), getUseLocus(unit.use)),
          };
        }
        case "Module":
          return { kind: "Submod", module: { ...convertModule(unit.module), isImportant: true } };
      }
    }),
  });

  return convertModule;
};
