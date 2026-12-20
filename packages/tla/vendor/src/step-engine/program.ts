import type { Definition, Expression } from "../ast";
import {
  evaluate,
  getDefinitionClosure,
  getOperatorCode,
  getStartupValue,
  type ArgumentBinding,
  type Context,
  type Environment,
} from "../evaluate";
import { TlaStepEngineFallback } from "../errors";
import { CODE_KINDS, getStoredBody } from "../lazy-body";
import type { Value } from "../values";
import { addCount, counts, type Kind } from "./engine";
import { createField, FIELDS, getField } from "./heap";

export interface Program {
  context: Context;
  inferred: Map<string, Kind | undefined>;
}

export const getShortName = (key: string) => key.slice(0, key.indexOf("@") >>> 0);

export const getGlobalValue = (
  program: Program,
  expression: Expression & { kind: "Identifier" },
) => {
  const environment = program.context.environment;
  const name = expression.name;
  if (environment.constants.size > 0) {
    const constant = environment.constants.get(name);
    if (constant !== undefined) return constant;
  }
  const definition = environment.definitions.get(name);
  if (definition !== undefined) {
    if (definition.kind !== "Operator" || definition.params.length > 0) {
      throw new TlaStepEngineFallback(`the operator ${name} as a value`);
    }
    const startup = getStartupValue(definition, environment);
    if (startup !== undefined) return startup;
    return evaluate(expression, { ...program.context, scope: undefined });
  }
  const builtin = environment.builtins.get(name);
  if (builtin !== undefined && builtin.arity === 0) return builtin.evaluate([], program.context);
  throw new TlaStepEngineFallback(`the operator ${name} as a value`);
};

export const getOperatorGlobalValue = (
  program: Program,
  definition: Definition & { kind: "Operator" },
  getName: () => string,
) => {
  if (definition.params.length > 0) {
    throw new TlaStepEngineFallback(`the operator ${getName()} as a value`);
  }
  const environment = program.context.environment;
  const startup = getStartupValue(definition, environment);
  if (startup !== undefined) return startup;
  return evaluate(
    { kind: "Identifier", name: getName(), location: { line: 0, column: 0 } },
    { ...program.context, scope: undefined },
  );
};

export const getTlaDefinition = (program: Program, key: string) => {
  const environment = program.context.environment;
  return environment.definitions.get(key) ?? environment.replacedDefinitions.get(key);
};

export const resolveStoredDispatchOperator = (
  environment: Environment,
  hookKey: string,
  args: Value[],
  minDepth = 0,
): (Definition & { kind: "Operator" }) | undefined => {
  const definition =
    environment.replacedDefinitions.get(hookKey) ?? environment.definitions.get(hookKey);
  if (definition?.kind !== "Operator") return undefined;
  const lazy = getStoredBody(definition);
  if (lazy === undefined) return undefined;
  const code = lazy.stored.code;
  const params = definition.params;
  const paramCount = params.length;
  let node = lazy.stored.bodyNodes[lazy.tree];
  let depth = 0;
  while (code.kinds[node] === CODE_KINDS.If) {
    depth++;
    const first = code.firsts[node];
    const condition = code.operands[first];
    if (
      code.kinds[condition] !== CODE_KINDS.Apply ||
      code.counts[condition] !== 2 ||
      code.texts[code.names[condition]] !== "<="
    ) {
      return undefined;
    }
    const conditionFirst = code.firsts[condition];
    const left = code.operands[conditionFirst];
    const right = code.operands[conditionFirst + 1];
    if (code.kinds[right] !== CODE_KINDS.Number) return undefined;
    const limit = Number(code.texts[code.names[right]]);
    let value: Value | undefined;
    if (code.kinds[left] === CODE_KINDS.Identifier) {
      const targetName = code.texts[code.names[left]];
      for (let index = 1; index < paramCount; index++) {
        if (params[index].name === targetName) {
          value = args[index];
          break;
        }
      }
    } else if (code.kinds[left] === CODE_KINDS.FieldAccess) {
      const record = code.operands[code.firsts[left]];
      if (code.kinds[record] !== CODE_KINDS.Identifier) return undefined;
      const recordName = code.texts[code.names[record]];
      const fieldName = code.texts[code.names[left]];
      for (let index = 1; index < paramCount; index++) {
        if (params[index].name === recordName) {
          value = getField(args[index], fieldName === "id" ? FIELDS.id : createField(fieldName));
          break;
        }
      }
    } else {
      return undefined;
    }
    if (typeof value !== "number") return undefined;
    node = value <= limit ? code.operands[first + 1] : code.operands[first + 2];
  }
  if (depth < minDepth || code.kinds[node] !== CODE_KINDS.Apply) return undefined;
  const count = code.counts[node];
  if (count > paramCount) return undefined;
  const first = code.firsts[node];
  for (let index = 0; index < count; index++) {
    const argument = code.operands[first + index];
    if (
      code.kinds[argument] !== CODE_KINDS.Identifier ||
      code.texts[code.names[argument]] !== params[index].name
    ) {
      return undefined;
    }
  }
  const operatorName = code.texts[code.names[node]];
  const target =
    environment.definitions.get(`${operatorName}@ProgramCode`) ??
    environment.definitions.get(`${operatorName}@ESRuntime`);
  return target?.kind === "Operator" && target.params.length === count ? target : undefined;
};

export const callOperatorCode = (
  definition: Definition & { kind: "Operator" },
  context: Context,
  args: Value[],
) =>
  getOperatorCode(getDefinitionClosure(definition), context.environment).call(
    context,
    ...args.map((value): ArgumentBinding => ({
      kind: "Value",
      value,
      argument: undefined,
      isSelf: false,
    })),
  );

export const callTla = (program: Program, key: string, args: Value[]): Value => {
  const environment = program.context.environment;
  const definition = environment.definitions.get(key);
  if (definition?.kind === "Operator") {
    if (definition.params.some((param) => param.arity > 0))
      throw new TlaStepEngineFallback(`${key} of an operator`);
    return callOperatorCode(definition, program.context, args);
  }
  const builtin = environment.builtins.get(key);
  if (builtin === undefined) throw new TlaStepEngineFallback(`no definition of ${key}`);
  return builtin.evaluate(args, program.context);
};

interface LocalBinding {
  readonly name: string;
  readonly parent: LocalBinding | undefined;
  readonly body: Expression | undefined;
  computed: boolean;
  kind: Kind | undefined;
}

export const inferKind = (program: Program, key: string, argKinds: Kind[]): Kind | undefined => {
  const override = OVERRIDE_KINDS.get(key);
  if (override !== undefined) return override;
  let memo = key;
  if (argKinds.length > 0) {
    memo = `${key}(${argKinds.join(",")})`;
  } else {
    memo = `${key}()`;
  }
  const existing = program.inferred.get(memo);
  if (existing !== undefined || program.inferred.has(memo)) return existing;
  program.inferred.set(memo, undefined);
  const definition = getTlaDefinition(program, key);
  let kind: Kind | undefined = "value";
  if (definition?.kind === "Operator") {
    let locals: LocalBinding | undefined;
    const params = definition.params;
    for (let index = 0; index < params.length; index++) {
      locals = {
        name: params[index].name,
        parent: locals,
        body: undefined,
        computed: true,
        kind: argKinds[index],
      };
    }
    kind = inferExpressionKind(program, definition.body, locals, key);
  }
  program.inferred.set(memo, kind);
  return kind;
};

const OVERRIDE_KINDS = new Map<string, Kind>([
  ["UnhandledRejection@ESRuntime", "result"],
  ["AssignKeys@ESRuntime", "result"],
  ["HasBinding@ESRuntime", "result"],
  ["GetBindingValue@ESRuntime", "result"],
  ["NamespaceGet@ESRuntime", "result"],
  ["IdentifierValue@ESRuntime", "result"],
]);

const INTRINSIC_KINDS = new Map<string, Kind>([
  ["Ok", "result"],
  ["Abrupt", "result"],
  ["ThrowValue", "result"],
  ["IsAbrupt", "value"],
  ["Val", "value"],
  ["IsSuspended", "value"],
  ["StatementResult", "result"],
  ["InCallerRealm", "result"],
]);

export const isStop = (expression: Expression) =>
  expression.kind === "Apply" && expression.operator === "Assert";

const inferExpressionKind = (
  program: Program,
  expression: Expression,
  locals: LocalBinding | undefined,
  key: string,
): Kind | undefined => {
  switch (expression.kind) {
    case "Identifier": {
      if (expression.resolution?.kind === "Local") {
        const name = expression.name;
        for (let binding = locals; binding !== undefined; binding = binding.parent) {
          if (binding.name === name) {
            if (!binding.computed) {
              binding.computed = true;
              binding.kind =
                binding.body === undefined
                  ? undefined
                  : inferExpressionKind(program, binding.body, binding.parent, key);
            }
            return binding.kind;
          }
        }
        return undefined;
      }
      const definition = getTlaDefinition(program, expression.name);
      return definition?.kind === "Operator" && isStop(definition.body) ? undefined : "value";
    }
    case "Let": {
      let inner = locals;
      const definitions = expression.definitions;
      for (let index = 0; index < definitions.length; index++) {
        const definition = definitions[index];
        if (definition.kind !== "Operator" || definition.params.length > 0) continue;
        inner = {
          name: definition.name,
          parent: inner,
          body: definition.body,
          computed: false,
          kind: undefined,
        };
      }
      return inferExpressionKind(program, expression.body, inner, key);
    }
    case "If": {
      const left = inferExpressionKind(program, expression.consequent, locals, key);
      const right = inferExpressionKind(program, expression.alternative, locals, key);
      if (left === undefined) return right;
      if (right === undefined || left === right) return left;
      addCount(counts.fallbacks, `infer: tails of different kinds in ${key}: ${left}, ${right}`);
      return undefined;
    }
    case "Case": {
      let result: Kind | undefined;
      let conflict = false;
      const arms = expression.arms;
      let known: Kind[] | undefined;
      for (let index = 0; index < arms.length; index++) {
        const armKind = inferExpressionKind(program, arms[index].body, locals, key);
        if (armKind === undefined) continue;
        if (result === undefined) {
          result = armKind;
        } else if (armKind !== result) {
          conflict = true;
        }
        if (conflict) {
          if (known === undefined) {
            known = [];
            for (let prior = 0; prior < index; prior++) {
              const priorKind = inferExpressionKind(program, arms[prior].body, locals, key);
              if (priorKind !== undefined) known.push(priorKind);
            }
          }
          known.push(armKind);
        }
      }
      if (expression.other !== undefined) {
        const otherKind = inferExpressionKind(program, expression.other, locals, key);
        if (otherKind !== undefined) {
          if (result === undefined) {
            result = otherKind;
          } else if (otherKind !== result) {
            conflict = true;
          }
          if (conflict) {
            if (known === undefined) {
              known = [];
              for (let prior = 0; prior < arms.length; prior++) {
                const priorKind = inferExpressionKind(program, arms[prior].body, locals, key);
                if (priorKind !== undefined) known.push(priorKind);
              }
            }
            known.push(otherKind);
          }
        }
      }
      if (conflict && known !== undefined) {
        addCount(
          counts.fallbacks,
          `infer: tails of different kinds in ${key}: ${known.join(", ")}`,
        );
        return undefined;
      }
      return result;
    }
    case "Except":
      return inferExpressionKind(program, expression.function, locals, key);
    case "FieldAccess": {
      const record = inferExpressionKind(program, expression.record, locals, key);
      if (record === undefined) return undefined;
      return expression.field === "s" &&
        (record === "result" || record === "record" || record === "iterated")
        ? "state"
        : "value";
    }
    case "Record": {
      let hasS = false;
      let hasC = false;
      let hasIt = false;
      const fields = expression.fields;
      for (let index = 0; index < fields.length; index++) {
        const name = fields[index].name;
        if (name === "s") hasS = true;
        else if (name === "c") hasC = true;
        else if (name === "it") hasIt = true;
      }
      if (!hasS) return "value";
      if (!hasC) return "record";
      return hasIt ? "iterated" : "result";
    }
    case "Apply": {
      if (expression.resolution?.kind === "Local") return undefined;
      const operator = expression.operator;
      const intrinsic = operator.endsWith("@ESRuntime")
        ? INTRINSIC_KINDS.get(getShortName(operator))
        : undefined;
      if (intrinsic !== undefined) return intrinsic;
      if (isStop(expression)) return undefined;
      const args = expression.args;
      const known: Kind[] = [];
      for (let index = 0; index < args.length; index++) {
        const argKind = inferExpressionKind(program, args[index], locals, key);
        if (argKind === undefined) return undefined;
        known.push(argKind);
      }
      return inferKind(program, operator, known);
    }
    default:
      return "value";
  }
};
