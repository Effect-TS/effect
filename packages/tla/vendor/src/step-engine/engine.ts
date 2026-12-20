import type { Environment } from "../evaluate";
import { TlaStepEngineFallback } from "../errors";
import { createTuple, isModelValue, type ModelValue, type Value } from "../values";
import {
  createEnvironmentLayout,
  createShape,
  FIELDS,
  type EnvironmentLayout,
  type Shape,
} from "./heap";
import type { NativeHeap } from "./native-heap";
import type { NSym } from "./native-values";

export const STATE: unique symbol = Symbol("state");

export type Kind = "value" | "state" | "result" | "record" | "iterated";

export interface Constants {
  undefinedValue: Value;
  nullValue: Value;
  noPrivateEnvironment: Value;
  trueValue: Value;
  falseValue: Value;
  empty: ModelValue;
  absent: ModelValue;
  emptyTuple: Value;
  makeCompletion: Shape;
  makeResult: Shape;
  makeTyped: Shape;
  makeBigInt: Shape;
  makeObjectRef: Shape;
  makeDescriptor: Shape;
  makeBinding: Shape;
  makeReference: Shape;
  makeEnvironmentBase: Shape;
  makeFrame: Shape;
  makeCaller: Shape;
  makeContext: Shape;
  makeNumber: Shape;
  makeLocalBase: Shape;
  makeCallee: Shape;
  makeType: Shape;
  makeData: Shape;
  makeObjectRecord: Shape;
  makeRandomKeyedObjectRecord: Shape;
  makeNone: Shape;
  makeMadeBy: Shape;
  makeArrayIterator: Shape;
  makeForInIterator: Shape;
  makeJsIterator: Shape;
  makeBoundSlots: Shape;
  makeLegacyRegExp: Shape;
  makeTypedArraySlots: Shape;
  makeArrayBufferSlots: Shape;
  makeDataBlock: Shape;
  makeSlots: Shape;
  numberSlotE: number;
  numberSlotI: number;
  numberSlotK: number;
  numberSlotM: number;
  numberSlotNeg: number;
  typedSlotType: number;
  typedSlotValue: number;
  refSlotId: number;
  refSlotType: number;
  contextSlotFn: number;
  contextSlotGen: number;
  contextSlotLex: number;
  contextSlotPriv: number;
  contextSlotVar: number;
  bindingSlotValue: number;
  bindingSlotMutable: number;
  bindingSlotInit: number;
  bindingSlotStrict: number;
  bindingSlotDeletable: number;
  descriptorSlotValue: number;
  descriptorSlotWritable: number;
  descriptorSlotGet: number;
  descriptorSlotSet: number;
  descriptorSlotEnumerable: number;
  descriptorSlotConfigurable: number;
  declarativeEnvironment: EnvironmentLayout;
  functionEnvironment: EnvironmentLayout;
  moduleEnvironment: EnvironmentLayout;
  symbols: NSym[];
  keys: Map<string, Value>;
  smallNumbers: (Value | undefined)[];
}

export const ENGINE_VALUE_NAMES = [
  "Undefined@ESRuntime",
  "Null@ESRuntime",
  "NoPrivateEnvironment@ESRuntime",
  "True@ESRuntime",
  "False@ESRuntime",
] as const;

export const createConstants = (environment: Environment, getValue: (name: string) => Value) => {
  const empty = environment.constants.get("Empty@ESRuntime");
  const absent = environment.constants.get("Absent@ESRuntime");
  if (
    empty === undefined ||
    absent === undefined ||
    !isModelValue(empty) ||
    !isModelValue(absent)
  ) {
    throw new TlaStepEngineFallback("a runtime whose Empty or Absent isn't a model value");
  }
  const [undefinedValue, nullValue, noPrivateEnvironment, trueValue, falseValue] =
    ENGINE_VALUE_NAMES.map(getValue);
  const makeTyped = createShape(["type", "value"]);
  const makeObjectRef = createShape(["type", "id"]);
  const makeDescriptor = createShape([
    "value",
    "writable",
    "get",
    "set",
    "enumerable",
    "configurable",
  ]);
  const makeBinding = createShape(["value", "mutable", "init", "strict", "deletable"]);
  const makeContext = createShape(["lex", "var", "priv", "fn", "gen"]);
  const makeNumber = createShape(["k", "neg", "i", "m", "e"]);
  return {
    undefinedValue,
    nullValue,
    noPrivateEnvironment,
    trueValue,
    falseValue,
    empty,
    absent,
    emptyTuple: createTuple([]),
    makeCompletion: createShape(["type", "value", "target"]),
    makeResult: createShape(["s", "c"]),
    makeTyped,
    makeBigInt: createShape(["neg", "mag"]),
    makeObjectRef,
    makeDescriptor,
    makeBinding,
    makeReference: createShape(["type", "base", "name", "strict", "this"]),
    makeEnvironmentBase: createShape(["type", "env"]),
    makeFrame: createShape(["f", "args", "this", "isNew", "site", "next"]),
    makeCaller: createShape(["f", "args", "next"]),
    makeContext,
    makeNumber,
    numberSlotE: FIELDS.e.slots[makeNumber.shape],
    numberSlotI: FIELDS.i.slots[makeNumber.shape],
    numberSlotK: FIELDS.k.slots[makeNumber.shape],
    numberSlotM: FIELDS.m.slots[makeNumber.shape],
    numberSlotNeg: FIELDS.neg.slots[makeNumber.shape],
    typedSlotType: FIELDS.type.slots[makeTyped.shape],
    typedSlotValue: FIELDS.value.slots[makeTyped.shape],
    refSlotId: FIELDS.id.slots[makeObjectRef.shape],
    refSlotType: FIELDS.type.slots[makeObjectRef.shape],
    contextSlotFn: FIELDS.fn.slots[makeContext.shape],
    contextSlotGen: FIELDS.gen.slots[makeContext.shape],
    contextSlotLex: FIELDS.lex.slots[makeContext.shape],
    contextSlotPriv: FIELDS.priv.slots[makeContext.shape],
    contextSlotVar: FIELDS.var.slots[makeContext.shape],
    bindingSlotValue: FIELDS.value.slots[makeBinding.shape],
    bindingSlotMutable: FIELDS.mutable.slots[makeBinding.shape],
    bindingSlotInit: FIELDS.init.slots[makeBinding.shape],
    bindingSlotStrict: FIELDS.strict.slots[makeBinding.shape],
    bindingSlotDeletable: FIELDS.deletable.slots[makeBinding.shape],
    descriptorSlotValue: FIELDS.value.slots[makeDescriptor.shape],
    descriptorSlotWritable: FIELDS.writable.slots[makeDescriptor.shape],
    descriptorSlotGet: FIELDS.get.slots[makeDescriptor.shape],
    descriptorSlotSet: FIELDS.set.slots[makeDescriptor.shape],
    descriptorSlotEnumerable: FIELDS.enumerable.slots[makeDescriptor.shape],
    descriptorSlotConfigurable: FIELDS.configurable.slots[makeDescriptor.shape],
    makeLocalBase: createShape(["type", "slot", "constant"]),
    makeCallee: createShape(["f", "this"]),
    makeType: createShape(["type"]),
    makeData: createShape(["data"]),
    makeObjectRecord: createShape(["proto", "ext", "props", "keys", "class", "slots", "privs"]),
    makeRandomKeyedObjectRecord: createShape([
      "proto",
      "ext",
      "props",
      "keys",
      "class",
      "slots",
      "privs",
      "randomKeys",
    ]),
    makeNone: createShape(["none"]),
    makeMadeBy: createShape(["none", "madeBy"]),
    makeArrayIterator: createShape(["iterated", "next", "kind", "state"]),
    makeForInIterator: createShape(["object", "visited", "visitedKeys", "remaining"]),
    makeJsIterator: createShape(["kind", "iterator", "next", "done"]),
    makeBoundSlots: createShape(["target", "this", "args", "constructor"]),
    makeLegacyRegExp: createShape([
      "input",
      "lastMatch",
      "lastParen",
      "leftContext",
      "rightContext",
      "parens",
    ]),
    makeTypedArraySlots: createShape(["buffer", "name", "byteLength", "byteOffset", "arrayLength"]),
    makeArrayBufferSlots: createShape(["data", "detached", "immutable", "shared", "max"]),
    makeDataBlock: createShape(["size", "pages"]),
    makeSlots: createShape([
      "realm",
      "kind",
      "params",
      "body",
      "env",
      "priv",
      "thisMode",
      "strict",
      "home",
      "ctorKind",
      "classCtor",
      "constructor",
      "fields",
      "privateMethods",
      "initializers",
      "initializerName",
      "sourceText",
    ]),
    declarativeEnvironment: createEnvironmentLayout(["kind", "outer"]),
    functionEnvironment: createEnvironmentLayout([
      "kind",
      "outer",
      "this",
      "thisStatus",
      "fn",
      "newTarget",
    ]),
    moduleEnvironment: createEnvironmentLayout(["kind", "outer", "module"]),
    symbols: [],
    keys: new Map(),
    // eslint-disable-next-line unicorn/no-new-array
    smallNumbers: new Array<Value | undefined>(258),
  } satisfies Constants;
};

export interface Counts {
  entries: Map<string, number>;
  fallbacks: Map<string, number>;
  crossings: Map<string, number>;
  pureCrossingSites: Map<string, number>;
}

export const counts: Counts = {
  entries: new Map(),
  fallbacks: new Map(),
  crossings: new Map(),
  pureCrossingSites: new Map(),
};

export const addCount = (map: Map<string, number>, key: string) => {
  map.set(key, (map.get(key) ?? 0) + 1);
};

class Registers {
  declare nativeHeap: NativeHeap;
  declare constants: Constants;
}

export const registers = new Registers();
