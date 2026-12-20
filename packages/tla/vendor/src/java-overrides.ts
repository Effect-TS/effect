import type { Module } from "./ast";
import { TlaSyntaxError, TlaUnsupportedError } from "./errors";
import type { Value } from "./values";

interface PoolEntry {
  tag: number;
  text: string;
  value: number;
  first: number;
  second: number;
}

interface JavaMethod {
  name: string;
  arity: number;
  signature: string;
  code: Uint8Array | undefined;
}

export interface JavaOverride {
  module: string;
  operator: string;
  signature: string;
  isMatched: boolean;
}

interface ModuleOverrides {
  values: Map<string, Value>;
  overrides: JavaOverride[];
}

interface LiteralValue {
  literal: Value;
}

interface ObjectReference {
  className: string;
  literal: Value | undefined;
}

type StackItem = number | string | LiteralValue | ObjectReference;

const CLASS_MAGIC = 0xcafebabe;
const ACCESS_PUBLIC = 0x0001;
const ACCESS_STATIC = 0x0008;
const VALUE_PACKAGE = "tlc2/value/impl/";

const POOL_TAG = {
  utf8: 1,
  integer: 3,
  float: 4,
  long: 5,
  double: 6,
  class: 7,
  string: 8,
  methodHandle: 15,
  methodType: 16,
  module: 19,
  package: 20,
};

const OPCODE = {
  iconstM1: 0x02,
  iconst0: 0x03,
  iconst5: 0x08,
  bipush: 0x10,
  sipush: 0x11,
  ldc: 0x12,
  ldcW: 0x13,
  dup: 0x59,
  areturn: 0xb0,
  getstatic: 0xb2,
  invokespecial: 0xb7,
  invokestatic: 0xb8,
  new: 0xbb,
};

const createReader = (bytes: Uint8Array) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  const advance = (length: number) => {
    const start = offset;
    offset += length;
    return start;
  };
  return {
    readUint8: () => view.getUint8(advance(1)),
    readUint16: () => view.getUint16(advance(2)),
    readUint32: () => view.getUint32(advance(4)),
    readInt32: () => view.getInt32(advance(4)),
    readBytes: (length: number) => bytes.subarray(advance(length), offset),
  };
};

const PRIMITIVE_TYPES = new Map([
  ["B", "byte"],
  ["C", "char"],
  ["D", "double"],
  ["F", "float"],
  ["I", "int"],
  ["J", "long"],
  ["S", "short"],
  ["Z", "boolean"],
  ["V", "void"],
]);

const METHOD_MODIFIERS: [number, string][] = [
  [0x0001, "public"],
  [0x0004, "protected"],
  [0x0002, "private"],
  [0x0400, "abstract"],
  [0x0008, "static"],
  [0x0010, "final"],
  [0x0020, "synchronized"],
  [0x0100, "native"],
  [0x0800, "strictfp"],
];

const getTypeNames = (descriptor: string) =>
  [...descriptor.matchAll(/(\[*)(?:L([^;]*);|([BCDFIJSZV]))/g)].map(
    (match) =>
      `${match[2]?.replaceAll("/", ".") ?? PRIMITIVE_TYPES.get(match[3])}${"[]".repeat(match[1].length)}`,
  );

const getClassName = (pool: PoolEntry[], index: number) => pool[pool[index].first].text;

const getJavaClassName = (pool: PoolEntry[], index: number) =>
  getClassName(pool, index).replaceAll("/", ".");

const readClassFile = (bytes: Uint8Array) => {
  const reader = createReader(bytes);
  if (reader.readUint32() !== CLASS_MAGIC)
    throw new TlaSyntaxError("A module override is not a class file");
  reader.readUint16();
  reader.readUint16();
  const pool: PoolEntry[] = [];
  const poolSize = reader.readUint16();
  const decoder = new TextDecoder();
  for (let index = 1; index < poolSize; index++) {
    const tag = reader.readUint8();
    const entry = { tag, text: "", value: 0, first: 0, second: 0 };
    pool[index] = entry;
    if (tag === POOL_TAG.utf8) entry.text = decoder.decode(reader.readBytes(reader.readUint16()));
    else if (tag === POOL_TAG.integer) entry.value = reader.readInt32();
    else if (tag === POOL_TAG.float) reader.readUint32();
    else if (tag === POOL_TAG.long || tag === POOL_TAG.double) {
      reader.readBytes(8);
      index++;
    } else if (
      tag === POOL_TAG.class ||
      tag === POOL_TAG.string ||
      tag === POOL_TAG.methodType ||
      tag === POOL_TAG.module ||
      tag === POOL_TAG.package
    ) {
      entry.first = reader.readUint16();
    } else if (tag === POOL_TAG.methodHandle) {
      reader.readUint8();
      entry.first = reader.readUint16();
    } else {
      entry.first = reader.readUint16();
      entry.second = reader.readUint16();
    }
  }
  reader.readUint16();
  const className = getJavaClassName(pool, reader.readUint16());
  reader.readUint16();
  reader.readBytes(reader.readUint16() * 2);
  for (let fields = reader.readUint16(); fields > 0; fields--) {
    reader.readBytes(6);
    for (let attributes = reader.readUint16(); attributes > 0; attributes--) {
      reader.readUint16();
      reader.readBytes(reader.readUint32());
    }
  }
  const methods: JavaMethod[] = [];
  for (let remaining = reader.readUint16(); remaining > 0; remaining--) {
    const access = reader.readUint16();
    const name = pool[reader.readUint16()].text;
    const descriptor = pool[reader.readUint16()].text;
    const parametersEnd = descriptor.indexOf(")");
    const parameters = getTypeNames(descriptor.slice(1, parametersEnd));
    const attributes = Array.from({ length: reader.readUint16() }, () => ({
      name: pool[reader.readUint16()].text,
      reader: createReader(reader.readBytes(reader.readUint32())),
    }));
    const isOverride = (access & ACCESS_PUBLIC) !== 0 && (access & ACCESS_STATIC) !== 0;
    if (!isOverride) continue;
    const code = attributes.find((attribute) => attribute.name === "Code")?.reader;
    code?.readBytes(4);
    const thrown = attributes.find((attribute) => attribute.name === "Exceptions")?.reader;
    const exceptions = thrown
      ? Array.from({ length: thrown.readUint16() }, () =>
          getJavaClassName(pool, thrown.readUint16()),
        )
      : [];
    const modifiers = METHOD_MODIFIERS.filter((entry) => (access & entry[0]) !== 0).map(
      (entry) => entry[1],
    );
    const returnType = getTypeNames(descriptor.slice(parametersEnd + 1))[0];
    const throwsClause = exceptions.length === 0 ? "" : ` throws ${exceptions.join(",")}`;
    methods.push({
      name,
      arity: parameters.length,
      code: code?.readBytes(code.readUint32()),
      signature: `${modifiers.join(" ")} ${returnType} ${className}.${name}(${parameters.join(",")})${throwsClause}`,
    });
  }
  return { pool, methods };
};

const getMemberReference = (pool: PoolEntry[], index: number) => {
  const reference = pool[index];
  const nameAndType = pool[reference.second];
  return {
    className: getClassName(pool, reference.first),
    name: pool[nameAndType.first].text,
  };
};

const getReturnedValue = (method: JavaMethod, pool: PoolEntry[], className: string) => {
  const createUnsupportedError = () =>
    new TlaUnsupportedError(
      `The Java override ${className}.${method.name} computes its value, which tla-ts cannot run`,
    );
  const code = method.code;
  if (!code) throw createUnsupportedError();
  const stack: StackItem[] = [];
  const pop = () => {
    const item = stack.pop();
    if (item === undefined) throw createUnsupportedError();
    return item;
  };
  const getConstant = (index: number) => {
    const entry = pool[index];
    if (entry.tag === POOL_TAG.integer) return entry.value;
    if (entry.tag === POOL_TAG.string) return pool[entry.first].text;
    throw createUnsupportedError();
  };
  for (let offset = 0; offset < code.length;) {
    const opcode = code[offset];
    const getIndex = () => (code[offset + 1] << 8) | code[offset + 2];
    if (opcode >= OPCODE.iconstM1 && opcode <= OPCODE.iconst5) {
      stack.push(opcode - OPCODE.iconst0);
      offset += 1;
    } else if (opcode === OPCODE.bipush) {
      stack.push((code[offset + 1] << 24) >> 24);
      offset += 2;
    } else if (opcode === OPCODE.sipush) {
      stack.push((getIndex() << 16) >> 16);
      offset += 3;
    } else if (opcode === OPCODE.ldc) {
      stack.push(getConstant(code[offset + 1]));
      offset += 2;
    } else if (opcode === OPCODE.ldcW) {
      stack.push(getConstant(getIndex()));
      offset += 3;
    } else if (opcode === OPCODE.dup) {
      const top = pop();
      stack.push(top, top);
      offset += 1;
    } else if (opcode === OPCODE.getstatic) {
      const field = getMemberReference(pool, getIndex());
      if (field.className !== `${VALUE_PACKAGE}BoolValue`) throw createUnsupportedError();
      if (field.name !== "ValTrue" && field.name !== "ValFalse") throw createUnsupportedError();
      stack.push({ literal: field.name === "ValTrue" });
      offset += 3;
    } else if (opcode === OPCODE.invokestatic) {
      const callee = getMemberReference(pool, getIndex());
      const value = pop();
      if (callee.className !== `${VALUE_PACKAGE}IntValue` || callee.name !== "gen") {
        throw createUnsupportedError();
      }
      if (typeof value !== "number") throw createUnsupportedError();
      stack.push({ literal: value });
      offset += 3;
    } else if (opcode === OPCODE.new) {
      stack.push({ className: getClassName(pool, getIndex()), literal: undefined });
      offset += 3;
    } else if (opcode === OPCODE.invokespecial) {
      const constructor = getMemberReference(pool, getIndex());
      const text = pop();
      const instance = pop();
      const isStringValue =
        constructor.className === `${VALUE_PACKAGE}StringValue` &&
        constructor.name === "<init>" &&
        typeof text === "string" &&
        typeof instance === "object" &&
        "className" in instance;
      if (!isStringValue) throw createUnsupportedError();
      instance.literal = text;
      offset += 3;
    } else if (opcode === OPCODE.areturn) {
      const returned = pop();
      if (typeof returned !== "object" || returned.literal === undefined) {
        throw createUnsupportedError();
      }
      return returned.literal;
    } else {
      throw createUnsupportedError();
    }
  }
  throw createUnsupportedError();
};

export const getModuleOverrides = (
  module: Module,
  bytes: Uint8Array,
  isVisibleInRoot: (name: string) => boolean,
): ModuleOverrides => {
  const classFile = readClassFile(bytes);
  const arities = new Map(
    module.definitions
      .filter((definition) => isVisibleInRoot(definition.name))
      .map((definition) => [
        definition.name,
        definition.kind === "Operator" ? definition.params.length : 0,
      ]),
  );
  const isMatched = (method: JavaMethod) => arities.get(method.name) === method.arity;
  const values = new Map(
    module.definitions.flatMap((definition): [string, Value][] => {
      if (definition.kind !== "Operator") return [];
      const method = classFile.methods.find(
        (candidate) => candidate.name === definition.name && isMatched(candidate),
      );
      return method
        ? [[definition.name, getReturnedValue(method, classFile.pool, module.name)]]
        : [];
    }),
  );
  return {
    values,
    overrides: classFile.methods.map((method) => ({
      module: module.name,
      operator: method.name,
      signature: method.signature,
      isMatched: isMatched(method),
    })),
  };
};
