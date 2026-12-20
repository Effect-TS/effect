import { getStartupValue, type Builtin, type Context, type Environment } from "./evaluate";
import {
  TlaError,
  TlaStepEngineDifferenceError,
  TlaStepEngineFallback,
  TlaWithheldValueError,
} from "./errors";
import { isCheckKept } from "./js-tla-canonical";
import {
  applyFunction,
  createRecord,
  createSet,
  createTuple,
  EMPTY_SET,
  formatValue,
  isCanonicalPage,
  updateFunction,
  valuesEqual,
  type Value,
} from "./values";
import {
  callOperatorCode,
  callTla,
  resolveStoredDispatchOperator,
  type Program,
} from "./step-engine/program";
import {
  addCount,
  counts,
  createConstants,
  registers,
  STATE,
  type Constants,
} from "./step-engine/engine";
import {
  createField,
  FIELDS,
  getField,
  getFieldOf,
  getFunction,
  getList,
  getNumber,
  getString,
} from "./step-engine/heap";
import {
  ABRUPT,
  getCode,
  getFragment,
  getHookFragment,
  runCode,
  runFragment,
  toNative,
  toResultTla,
  type Fragment,
  type NativePorts,
  type Slot,
} from "./step-engine/native-code";
import { ConversionTable } from "./step-engine/conversion-table";
import { STEP_ENGINE_MODE } from "./step-engine/mode";
import { BudgetedNativeHeap, NativeHeap } from "./step-engine/native-heap";
import { createNativePorts } from "./step-engine/native-ops";
import {
  fromTla,
  isEmptyModel,
  NRecord,
  Raw,
  toList,
  toTla,
  unitsToString,
} from "./step-engine/native-values";

export const IS_STEP_ENGINE_ON = STEP_ENGINE_MODE !== "off";

interface EngineProgram {
  program: Program;
  constants: Constants;
  natives: NativePorts | undefined;
  heap: NativeHeap | undefined;
  maxHeapObjects: number | undefined;
}

interface StepEngine {
  programs: WeakMap<Environment, EngineProgram>;
  isComparing: boolean;
  hookDepth: number;
  nativeDepth: number;
  fallbacks: number;
  conversions: ConversionTable;
}

const getProgram = (stepEngine: StepEngine, context: Context): EngineProgram => {
  const found = stepEngine.programs.get(context.environment);
  if (found !== undefined) return found;
  const program: Program = {
    context: { ...context, scope: undefined },
    inferred: new Map(),
  };
  const getValue = (key: string) => {
    const definition = context.environment.definitions.get(key);
    if (definition?.kind !== "Operator") throw new TlaStepEngineFallback(`no ${key}`);
    const value = getStartupValue(definition, context.environment);
    if (value === undefined && context.environment.deferredStartup.get(definition) === "withheld") {
      throw new TlaWithheldValueError(definition.name);
    }
    if (value === undefined) throw new TlaStepEngineFallback(`no startup value of ${key}`);
    return value;
  };
  const made: EngineProgram = {
    program,
    constants: createConstants(context.environment, getValue),
    natives: undefined,
    heap: undefined,
    maxHeapObjects: context.environment.runtime.maxHeapObjects,
  };
  stepEngine.programs.set(context.environment, made);
  return made;
};

const runNative = (
  stepEngine: StepEngine,
  engine: EngineProgram,
  state: Value,
  run: (natives: NativePorts) => Slot | typeof NOT_COMPILED,
  finish = (result: Slot): Value => toResultTla(registers.nativeHeap.materialize(), result),
): Value | undefined => {
  if (typeof state !== "object" || state.kind !== "Function") return undefined;
  const savedHeap = registers.nativeHeap;
  const savedConstants = registers.constants;
  stepEngine.nativeDepth++;
  try {
    registers.constants = engine.constants;
    if (stepEngine.nativeDepth === 1) {
      engine.heap =
        engine.heap?.restart(state) ??
        (engine.maxHeapObjects === undefined
          ? new NativeHeap(state)
          : new BudgetedNativeHeap(state, engine.maxHeapObjects));
      registers.nativeHeap = engine.heap;
    } else savedHeap.rebase(state);
    engine.natives ??= createNativePorts(engine.program);
    const result = run(engine.natives);
    return result === NOT_COMPILED ? undefined : finish(result);
  } catch (error) {
    if (!(error instanceof TlaStepEngineFallback)) throw error;
    addCount(counts.fallbacks, `native: ${error.message}`);
    if (stepEngine.nativeDepth > 1) savedHeap.discard();
    return undefined;
  } finally {
    registers.nativeHeap = savedHeap;
    registers.constants = savedConstants;
    stepEngine.nativeDepth--;
  }
};

const getAssumed = (engine: EngineProgram, args: Value[], result: Slot): Value => {
  const heap = registers.nativeHeap;
  if (result === ABRUPT && heap.completion.type === "throw") {
    return createRecord([
      ["changed", false],
      ["returned", ""],
      ["thrown", createTuple([toResultTla(heap.materialize(), result)])],
    ]);
  }
  const isKept = heap.isWritten ? isCheckKept(args[0], heap.materialize()) : true;
  if (isKept === undefined) throw new TlaStepEngineFallback("a CheckKept that TLA+ decides");
  return createRecord([
    ["changed", !isKept],
    [
      "returned",
      applyFunction(args[3], "kind") === "any"
        ? ""
        : callTla(engine.program, "ReturnedOf@ProgramCode", [
            toResultTla(heap.materialize(), result),
            args[3],
          ]),
    ],
    ["thrown", createTuple([])],
  ]);
};

const NOT_COMPILED: unique symbol = Symbol("not compiled");

const EXPORTS_PREFIX = "module.exports.";

const runModelCall = (
  stepEngine: StepEngine,
  hook: string,
  args: Value[],
  engine: EngineProgram,
  finish?: (result: Slot) => Value,
) => {
  const name = unitsToString(args[1]);
  const called = name.startsWith(EXPORTS_PREFIX)
    ? callTla(engine.program, "CalledValue@ProgramCode", [args[0], args[1]])
    : undefined;
  if (called !== undefined && getFieldOf(getFieldOf(called, FIELDS.c), FIELDS.type) !== "normal") {
    return undefined;
  }
  return runNative(
    stepEngine,
    engine,
    called === undefined ? args[0] : getFieldOf(called, FIELDS.s),
    (natives) => {
      const settle = getFragment(natives, "SettleJobs@ProgramCode");
      const call = natives.ports.get("Call");
      const binding = natives.ports.get("BindingValue");
      const modelCall = natives.ports.get("ModelCall");
      if (
        settle === null ||
        call === undefined ||
        binding === undefined ||
        modelCall === undefined
      ) {
        addCount(counts.fallbacks, `native: ${hook} without its ports`);
        return NOT_COMPILED;
      }
      addCount(counts.entries, hook);
      if (called === undefined) return modelCall.run(STATE, args[1], fromTla(args[2]));
      const func = fromTla(getFieldOf(getFieldOf(called, FIELDS.c), FIELDS.value));
      const helper = callTla(engine.program, "ActionHelper@ProgramCode", [args[1]]);
      const isPlainCall = getList(helper).length === 0;
      const target = isPlainCall ? func : binding.run(STATE, helper);
      const result =
        target === ABRUPT
          ? ABRUPT
          : call.run(
              STATE,
              target,
              fromTla(registers.constants.undefinedValue),
              isPlainCall ? fromTla(args[2]) : [toNative(func), ...toList(fromTla(args[2]))],
            );
      const settled = result === ABRUPT ? ABRUPT : runFragment(settle, []);
      if (!isEmptyModel(registers.nativeHeap.getField(FIELDS.exitCode))) {
        throw new TlaStepEngineFallback("a checked call that exits");
      }
      return settled === ABRUPT ? ABRUPT : result;
    },
    finish,
  );
};

const getHookId = (name: string, args: Value[]) =>
  name === "ProgramCallCode"
    ? getNumber(args[4])
    : getNumber(getField(args[2], name === "ProgramRunBody" ? FIELDS.code : FIELDS.file));

const getConverted = (result: Slot): Value => {
  if (!(result instanceof NRecord)) throw new TlaStepEngineFallback("a conversion of another rep");
  return createRecord([
    ["s", registers.nativeHeap.materialize()],
    ["v", toTla(toNative(result.fields.v))],
  ]);
};

const isNativeConverter = (fragment: Fragment | null): fragment is Fragment =>
  fragment !== null && fragment.rep === "record" && !fragment.isCrossing;

const runConverter = (
  stepEngine: StepEngine,
  engine: EngineProgram,
  name: string,
  args: Value[],
) => {
  const key = `${name}@ProgramCode`;
  const known = engine.natives?.fragments.get(key);
  if (known !== undefined && !isNativeConverter(known)) return undefined;
  return runNative(
    stepEngine,
    engine,
    args[0],
    (natives) => {
      const fragment = getFragment(natives, key);
      if (!isNativeConverter(fragment)) {
        addCount(counts.fallbacks, `native: ${name} that doesn't compile`);
        return NOT_COMPILED;
      }
      addCount(counts.entries, "Convert");
      return runFragment(fragment, [new Raw(args[1])]);
    },
    getConverted,
  );
};

const convert = (
  stepEngine: StepEngine,
  converter: number,
  name: string,
  args: Value[],
  context: Context,
  isNested: boolean,
) => {
  const engine = getProgram(stepEngine, context);
  const source = isNested || context.next === undefined ? undefined : context.state;
  if (source === undefined) return runConverter(stepEngine, engine, name, args);
  const found = stepEngine.conversions.find(source, converter, args[0], args[1]);
  if (found !== undefined) {
    addCount(counts.entries, "Convert reused");
    return found;
  }
  const runtime = context.environment.runtime;
  const fallbacks = stepEngine.fallbacks;
  const printed = runtime.printed;
  const converted = runConverter(stepEngine, engine, name, args);
  if (
    converted !== undefined &&
    stepEngine.fallbacks === fallbacks &&
    runtime.printed === printed
  ) {
    stepEngine.conversions.add(converted);
  }
  return converted;
};

type StepKind = "CheckStepOf" | "FaultStepOf" | "SettledStepOf";

interface ConvertedStep {
  kind: StepKind;
  twin: string;
  key: string;
  converter: number;
}

const CONVERTED_STEP = /^(Check\d+)(CheckStepOf|FaultStepOf|SettledStepOf)(Convert\d+)$/;

const isStepKind = (kind: string): kind is StepKind =>
  kind === "CheckStepOf" || kind === "FaultStepOf" || kind === "SettledStepOf";

const getStepped = (
  engine: EngineProgram,
  kind: StepKind,
  before: Value,
  forced: Value,
  documented: Value,
  result: Slot,
): Value => {
  const heap = registers.nativeHeap;
  const time = heap.getField(FIELDS.time);
  if (getList(getFieldOf(time, FIELDS.taken)).length > 0) {
    throw new TlaStepEngineFallback("a check step that compares times the host's clock gives");
  }
  if (getFieldOf(time, FIELDS.forced) !== forced) {
    heap.setField(
      "time",
      updateFunction(time, ["forced"], 0, () => forced),
    );
  }
  if (result === ABRUPT) {
    if (kind !== "FaultStepOf" || heap.completion.type !== "throw") {
      throw new TlaStepEngineFallback("a check step that stops");
    }
    const thrown = toResultTla(heap.materialize(), result);
    if (callTla(engine.program, "IsFault@ProgramCode", [thrown, documented]) !== false) {
      throw new TlaStepEngineFallback("a check step that throws a fault");
    }
    return EMPTY_SET;
  }
  if (
    kind === "SettledStepOf" &&
    valuesEqual(toTla(toNative(result)), registers.constants.falseValue)
  ) {
    throw new TlaStepEngineFallback("a settled check step that returns false");
  }
  if (!heap.isWritten) return EMPTY_SET;
  const after = heap.materialize();
  const isKept = isCheckKept(before, after);
  if (isKept === undefined) throw new TlaStepEngineFallback("a CheckKept that TLA+ decides");
  return isKept ? EMPTY_SET : createSet([callTla(engine.program, "StepEnd@ProgramCode", [after])]);
};

const runConversion = (fragment: Fragment, input: Value) => {
  addCount(counts.entries, "Convert");
  const converted = runFragment(fragment, [new Raw(input)]);
  if (!(converted instanceof NRecord)) {
    throw new TlaStepEngineFallback("a conversion of another rep");
  }
  return toNative(converted.fields.v);
};

const runConvertedStep = (
  stepEngine: StepEngine,
  step: ConvertedStep,
  name: string,
  args: Value[],
  context: Context,
  isNested: boolean,
) => {
  if (unitsToString(args[1]).startsWith(EXPORTS_PREFIX)) return undefined;
  const engine = getProgram(stepEngine, context);
  const known = engine.natives?.fragments.get(step.key);
  if (known !== undefined && !isNativeConverter(known)) return undefined;
  const input = args[args.length - 1];
  const source = isNested || context.next === undefined ? undefined : context.state;
  const found =
    source === undefined
      ? undefined
      : stepEngine.conversions.find(source, step.converter, args[0], input);
  if (found !== undefined) addCount(counts.entries, "Convert reused");
  const documented = step.kind === "FaultStepOf" ? args[3] : EMPTY_SET;
  let before: Value = args[0];
  let forced: Value = false;
  return runNative(
    stepEngine,
    engine,
    found === undefined ? args[0] : getFieldOf(found, FIELDS.s),
    (natives) => {
      const modelCall = natives.ports.get("ModelCall");
      const fragment = getFragment(natives, step.key);
      if (modelCall === undefined || !isNativeConverter(fragment)) {
        addCount(counts.fallbacks, `native: ${name} that doesn't compile`);
        return NOT_COMPILED;
      }
      const heap = registers.nativeHeap;
      const value =
        found === undefined ? runConversion(fragment, input) : fromTla(getFieldOf(found, FIELDS.v));
      before =
        found !== undefined
          ? heap.state
          : heap.isWritten
            ? heap.materialize()
            : heap.getFieldState();
      const time = heap.getField(FIELDS.time);
      forced = getFieldOf(time, FIELDS.forced);
      const empty = registers.constants.emptyTuple;
      let nextTime = time;
      if (forced !== empty) {
        nextTime = updateFunction(nextTime, ["forced"], 0, () => empty);
      }
      if (getFieldOf(time, FIELDS.taken) !== empty) {
        nextTime = updateFunction(nextTime, ["taken"], 0, () => empty);
      }
      if (nextTime !== time) heap.setField("time", nextTime);
      addCount(counts.entries, "ConvertedStep");
      return modelCall.run(STATE, args[1], [...toList(fromTla(args[2])), value]);
    },
    (result) => getStepped(engine, step.kind, before, forced, documented, result),
  );
};

const runNativeHook = (stepEngine: StepEngine, name: string, args: Value[], context: Context) =>
  name === "AssumedOf" || name === "ActionCall"
    ? runModelCall(
        stepEngine,
        name,
        args,
        getProgram(stepEngine, context),
        name === "AssumedOf"
          ? (result) => getAssumed(getProgram(stepEngine, context), args, result)
          : undefined,
      )
    : name === "RunModuleNode"
      ? runNative(stepEngine, getProgram(stepEngine, context), args[0], (natives) => {
          const runModule = natives.ports.get("RunModuleNode");
          if (runModule === undefined) return NOT_COMPILED;
          addCount(counts.entries, name);
          return runModule.run(STATE, args[1]);
        })
      : runNative(stepEngine, getProgram(stepEngine, context), args[0], (natives) => {
          const id = name === "Program" ? 0 : getHookId(name, args);
          const fragment =
            name === "Program"
              ? getFragment(natives, "Program@ProgramCode")
              : name === "ProgramCallCode"
                ? getCode(natives, id)
                : getHookFragment(natives, `${name}@ProgramCode`, args, id);
          if (fragment === null) {
            addCount(counts.fallbacks, `native: ${name} ${id} that doesn't compile`);
            return NOT_COMPILED;
          }
          addCount(counts.entries, name);
          return name === "ProgramCallCode"
            ? runCode(
                natives,
                id,
                fromTla(args[1]),
                fromTla(args[2]),
                getList(args[3]).map(fromTla),
              )
            : runFragment(fragment, args.slice(1).map(fromTla));
        });

const describeDifference = (native: Value, tla: Value): string => {
  if (getField(native, FIELDS.s) === undefined || getField(native, FIELDS.c) === undefined) {
    return findDifference(native, tla, "result");
  }
  const nativeState = getFieldOf(native, FIELDS.s);
  const tlaState = getFieldOf(tla, FIELDS.s);
  const parts: string[] = [];
  if (!valuesEqual(getFieldOf(native, FIELDS.c), getFieldOf(tla, FIELDS.c))) {
    parts.push(
      findDifference(getFieldOf(native, FIELDS.c), getFieldOf(tla, FIELDS.c), "completion"),
    );
  }
  for (const field of getFunction(nativeState).domain) {
    const name = getString(field);
    const left = getFieldOf(nativeState, createField(name));
    const right = getField(tlaState, createField(name));
    if (right !== undefined && valuesEqual(left, right)) continue;
    if (name !== "objs" && name !== "envs") {
      parts.push(
        `field ${name}: native ${formatValue(left).slice(0, 2000)}, JS.tla ${formatValue(right ?? 0).slice(0, 2000)}`,
      );
      continue;
    }
    const leftPages = getList(getFieldOf(left, FIELDS.pages));
    const rightPages = getList(getFieldOf(right ?? left, FIELDS.pages));
    parts.push(
      `${name} sizes: native ${String(getField(left, FIELDS.size))}, JS.tla ${String(getField(right ?? left, FIELDS.size))}`,
    );
    for (
      let page = 0;
      page < Math.max(leftPages.length, rightPages.length) && parts.length < 8;
      page++
    ) {
      const leftRecords = leftPages[page] === undefined ? [] : getPageRecords(leftPages[page]);
      const rightRecords = rightPages[page] === undefined ? [] : getPageRecords(rightPages[page]);
      for (let slot = 0; slot < Math.max(leftRecords.length, rightRecords.length); slot++) {
        const leftRecord = leftRecords[slot];
        const rightRecord = rightRecords[slot];
        if (
          leftRecord !== undefined &&
          rightRecord !== undefined &&
          valuesEqual(leftRecord, rightRecord)
        )
          continue;
        parts.push(
          leftRecord === undefined || rightRecord === undefined
            ? `${name} ${page * 256 + slot + 1}: native ${leftRecord === undefined ? "none" : formatValue(leftRecord).slice(0, 2000)}, JS.tla ${rightRecord === undefined ? "none" : formatValue(rightRecord).slice(0, 2000)}`
            : findDifference(leftRecord, rightRecord, `${name} ${page * 256 + slot + 1}`),
        );
        break;
      }
    }
  }
  return parts.join("\n");
};

const getPageRecords = (page: Value) => (isCanonicalPage(page) ? page.range : getList(page));

const findDifference = (left: Value, right: Value, path: string): string => {
  if (
    typeof left === "object" &&
    typeof right === "object" &&
    left.kind === "Function" &&
    right.kind === "Function" &&
    left.domain.length === right.domain.length &&
    left.domain.every((key, index) => valuesEqual(key, right.domain[index]))
  ) {
    for (let index = 0; index < left.domain.length; index++) {
      if (!valuesEqual(left.range[index], right.range[index])) {
        return findDifference(
          left.range[index],
          right.range[index],
          `${path}[${formatValue(left.domain[index])}]`,
        );
      }
    }
  }
  return `${path}: native ${formatValue(left).slice(0, 600)}, JS.tla ${formatValue(right).slice(0, 600)}`;
};

const sharedEnginePrograms = new WeakMap<Environment, EngineProgram>();

const HOOKS: [string, number][] = [
  ["Program", 1],
  ["ProgramCallCode", 5],
  ["ProgramRunBody", 3],
  ["ProgramModuleDeclarations", 3],
  ["AssumedOf", 4],
  ["ActionCall", 3],
];

export const createStepEngineRunModuleNode = (
  replaced: (name: string, args: Value[], context: Context | undefined) => Value,
): Builtin => {
  const stepEngine: StepEngine = {
    programs: sharedEnginePrograms,
    isComparing: false,
    hookDepth: 0,
    nativeDepth: 0,
    fallbacks: 0,
    conversions: new ConversionTable(),
  };
  return {
    kind: "Builtin",
    name: "RunModuleNode",
    arity: 2,
    evaluate: (args, context) => {
      if (
        STEP_ENGINE_MODE === "off" ||
        stepEngine.isComparing ||
        context === undefined ||
        context.environment.callStack !== undefined
      ) {
        return replaced("RunModuleNode", args, context);
      }
      const isNested = stepEngine.hookDepth > 0;
      stepEngine.hookDepth++;
      let native: Value | undefined;
      try {
        native = runNativeHook(stepEngine, "RunModuleNode", args, context);
      } finally {
        stepEngine.hookDepth--;
      }
      if (native === undefined) {
        stepEngine.fallbacks++;
        return replaced("RunModuleNode", args, context);
      }
      if (STEP_ENGINE_MODE === "on" || (STEP_ENGINE_MODE === "differential" && isNested)) {
        return native;
      }
      addCount(counts.entries, "RunModuleNode compared");
      stepEngine.isComparing = true;
      let tla: Value;
      try {
        tla = replaced("RunModuleNode", args, context);
      } catch (error) {
        if (!(error instanceof TlaError)) throw error;
        throw new TlaStepEngineDifferenceError(
          `The step engine's RunModuleNode returns a value where JS.tla stops:\n${error.message}`,
        );
      } finally {
        stepEngine.isComparing = false;
      }
      if (!valuesEqual(native, tla)) {
        throw new TlaStepEngineDifferenceError(
          `The step engine's RunModuleNode differs from JS.tla's:\n${describeDifference(native, tla)}`,
        );
      }
      return tla;
    },
    evaluateUnary: undefined,
    evaluateBinary: undefined,
    isReplacedBodyAnalyzed: false,
  };
};

const CONVERTER = /^Convert\d+$/;

const isConverter = (name: string) => CONVERTER.test(name);

export const createStepEngineOperators = (
  replaced: (name: string, args: Value[], context: Context | undefined) => Value,
  definitionNames: readonly string[],
): Builtin[] => {
  const stepEngine: StepEngine = {
    programs: sharedEnginePrograms,
    isComparing: false,
    hookDepth: 0,
    nativeDepth: 0,
    fallbacks: 0,
    conversions: new ConversionTable(),
  };
  const callConverter = (name: string, args: Value[], context: Context | undefined) => {
    const definition = context?.environment.replacedDefinitions.get(`${name}@ProgramCode`);
    return context === undefined || definition?.kind !== "Operator"
      ? replaced(name, args, context)
      : callOperatorCode(definition, context, args);
  };
  const converters: [string, number][] = [];
  for (let i = 0; i < definitionNames.length; i++) {
    const name = definitionNames[i];
    if (name.charCodeAt(0) === 67 && name.startsWith("Convert") && isConverter(name)) {
      converters.push([name, 2]);
    }
  }
  const hooks = [...HOOKS, ...converters];
  const hookIndexes = new Map(hooks.map((hook, index) => [hook[0], index]));
  const convertedSteps: [string, number, ConvertedStep][] = [];
  if (converters.length > 0) {
    for (let i = 0; i < definitionNames.length; i++) {
      const name = definitionNames[i];
      if (name.charCodeAt(0) !== 67 || !name.startsWith("Check")) continue;
      const match = CONVERTED_STEP.exec(name);
      const converter = match === null ? undefined : hookIndexes.get(match[3]);
      if (match === null || !isStepKind(match[2]) || converter === undefined) continue;
      convertedSteps.push([
        match[1],
        1,
        { kind: match[2], twin: `${name}@ProgramCode`, key: `${match[3]}@ProgramCode`, converter },
      ]);
    }
  }
  return [
    ...hooks.map((hook): [string, number, ConvertedStep | undefined] => [...hook, undefined]),
    ...convertedSteps,
  ].map((hook, hookIndex) => {
    const isHookConverter = isConverter(hook[0]);
    const step = hook[2];
    return {
      kind: "Builtin",
      name: hook[0],
      arity: hook[1],
      evaluate: (args, context) => {
        const name = hook[0];
        // TLC prints a fault's nested expressions, which only the interpreter records.
        const callReplaced =
          isHookConverter || (step !== undefined && context?.environment.callStack === undefined)
            ? callConverter
            : replaced;
        if (
          STEP_ENGINE_MODE === "off" ||
          stepEngine.isComparing ||
          context === undefined ||
          context.environment.callStack !== undefined
        ) {
          return callReplaced(name, args, context);
        }
        const twin =
          step === undefined ? undefined : context.environment.definitions.get(step.twin);
        const stepArgs =
          twin?.kind === "Operator" ? getList(callOperatorCode(twin, context, args)) : undefined;
        const isNested = stepEngine.hookDepth > 0;
        stepEngine.hookDepth++;
        let native: Value | undefined;
        try {
          native =
            step !== undefined
              ? stepArgs === undefined
                ? undefined
                : runConvertedStep(stepEngine, step, name, stepArgs, context, isNested)
              : isHookConverter
                ? convert(stepEngine, hookIndex, name, args, context, isNested)
                : runNativeHook(stepEngine, name, args, context);
        } finally {
          stepEngine.hookDepth--;
        }
        const callFallback = (
          operatorName: string,
          operatorArgs: Value[],
          operatorContext: Context | undefined,
        ) => {
          if (
            operatorContext !== undefined &&
            operatorContext.environment.callStack === undefined &&
            !stepEngine.isComparing &&
            (operatorName === "ProgramCallCode" || operatorName === "ProgramRunBody")
          ) {
            const target = resolveStoredDispatchOperator(
              operatorContext.environment,
              `${operatorName}@ProgramCode`,
              operatorArgs,
            );
            if (target !== undefined) {
              const sliced =
                target.params.length === operatorArgs.length
                  ? operatorArgs
                  : operatorArgs.slice(0, target.params.length);
              return callOperatorCode(target, operatorContext, sliced);
            }
          }
          return callReplaced(operatorName, operatorArgs, operatorContext);
        };
        if (native === undefined) {
          stepEngine.fallbacks++;
          return callFallback(name, args, context);
        }
        if (STEP_ENGINE_MODE === "on" || (STEP_ENGINE_MODE === "differential" && isNested))
          return native;
        addCount(counts.entries, `${name} compared`);
        stepEngine.isComparing = true;
        let tla: Value;
        try {
          tla = callReplaced(name, args, context);
        } catch (error) {
          if (!(error instanceof TlaError)) throw error;
          throw new TlaStepEngineDifferenceError(
            `The step engine's ${name} returns a value where JS.tla stops:\n${error.message}`,
          );
        } finally {
          stepEngine.isComparing = false;
        }
        if (!valuesEqual(native, tla)) {
          throw new TlaStepEngineDifferenceError(
            `The step engine's ${name} differs from JS.tla's:\n${describeDifference(native, tla)}`,
          );
        }
        return tla;
      },
      evaluateUnary: undefined,
      evaluateBinary: undefined,
      isReplacedBodyAnalyzed: step !== undefined,
    };
  });
};
