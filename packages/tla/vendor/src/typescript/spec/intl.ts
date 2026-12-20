import ts from "@typescript/typescript6";
import { getUnitsOf, joinInHalves } from "./units";
import {
  decodeCodeUnits,
  parsePrintedUnits,
  formatValue,
  getSequenceElements,
  isModelValue,
  type Value,
} from "../../values";

type Validator = (value: unknown) => boolean;

interface Literals {
  strings: Set<string>;
  arguments: Set<string>;
  numbers: Map<string, number>;
  bigints: Set<string>;
  times: Set<number>;
  temporals: Map<string, object>;
  durations: Map<string, unknown>;
  lists: string[][];
  objects: ts.ObjectLiteralExpression[];
  locales: Map<string, (string | string[] | undefined)[]>;
  openLocales: Set<string>;
  tags: Set<string>;
  values: Set<string>;
}

interface Service {
  name: string;
  options: Record<string, Validator>;
  getConfig: (bag: Record<string, unknown>, resolved: Record<string, unknown>) => string;
  getMethods(
    object: object,
    literals: Literals,
    words: ReadonlySet<string>,
    most: number,
  ): Map<string, string | undefined> | undefined;
  callers: string[];
  encoders?: Record<string, (value: unknown) => string | undefined>;
}

interface PartsFormat {
  formatToParts(...values: unknown[]): object[];
}

interface RangeFormat extends PartsFormat {
  formatRangeToParts(start: unknown, end: unknown): object[];
}

interface LocaleInformation {
  resolvedOptions: () => Record<string, unknown>;
}

interface LocaleConstructor {
  new (locales: unknown, options: unknown): LocaleInformation;
  supportedLocalesOf: (locales: unknown, options: unknown) => string[];
}

const isOneOf =
  (...values: string[]): Validator =>
  (value) =>
    values.includes(String(value));
const isInteger: Validator = (value) => Number.isInteger(value);
const isTypeSequence: Validator = (value) =>
  typeof value === "string" && /^[a-z0-9]{3,8}(?:-[a-z0-9]{3,8})*$/i.test(value);
const isBoolean: Validator = (value) => typeof value === "boolean";

const MATCHER = { localeMatcher: isOneOf("lookup", "best fit") };
const DIGITS = {
  minimumIntegerDigits: isInteger,
  minimumFractionDigits: isInteger,
  maximumFractionDigits: isInteger,
  minimumSignificantDigits: isInteger,
  maximumSignificantDigits: isInteger,
  roundingIncrement: isInteger,
  roundingMode: isOneOf(
    "ceil",
    "floor",
    "expand",
    "trunc",
    "halfCeil",
    "halfFloor",
    "halfExpand",
    "halfTrunc",
    "halfEven",
  ),
  roundingPriority: isOneOf("auto", "morePrecision", "lessPrecision"),
  trailingZeroDisplay: isOneOf("auto", "stripIfInteger"),
};

const MOST_BAGS_PER_LITERAL = 256;
const MOST_ENTRIES = 5000;
const MOST_COMPARES = 250_000;
const TABLE_SIZE = 200;
const TUPLE_ELEMENT = String.raw`(?:Empty|TRUE|FALSE|True|False|-?\d+|<<[\d, ]*>>|Str\(<<[\d, ]*>>\))`;
const REPEATED_TUPLE = new RegExp(String.raw`<<${TUPLE_ELEMENT}(?:, ${TUPLE_ELEMENT}){4,}>>`, "g");
const SHARED_LENGTH = 40;

const getNumberKey = (value: number) => (Object.is(value, -0) ? "-0" : String(value));

const isHostRejection = (error: unknown) =>
  error instanceof RangeError || error instanceof TypeError || error instanceof SyntaxError;

const attempt = <Result>(run: () => Result) => {
  try {
    return run();
  } catch (error) {
    if (!isHostRejection(error)) throw error;
    return undefined;
  }
};

const OPERATORS: Record<number, (left: number, right: number) => number | string> = {
  [ts.SyntaxKind.PlusToken]: (left, right) => left + right,
  [ts.SyntaxKind.MinusToken]: (left, right) => left - right,
  [ts.SyntaxKind.AsteriskToken]: (left, right) => left * right,
  [ts.SyntaxKind.SlashToken]: (left, right) => left / right,
  [ts.SyntaxKind.PercentToken]: (left, right) => left % right,
  [ts.SyntaxKind.AsteriskAsteriskToken]: (left, right) => left ** right,
};
const NUMBER_CONSTANTS = new Set([
  "MAX_SAFE_INTEGER",
  "MIN_SAFE_INTEGER",
  "MAX_VALUE",
  "MIN_VALUE",
  "EPSILON",
  "POSITIVE_INFINITY",
  "NEGATIVE_INFINITY",
  "NaN",
]);

const getNumber = (text: string) => Number(text.replaceAll("_", ""));

const getLiteralValue = (node: ts.Expression): { value: unknown } | undefined => {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return { value: node.text };
  }
  if (ts.isNumericLiteral(node)) return { value: getNumber(node.text) };
  if (ts.isBigIntLiteral(node))
    return { value: BigInt(node.text.slice(0, -1).replaceAll("_", "")) };
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken) {
    const operand = getLiteralValue(node.operand)?.value;
    return typeof operand === "bigint" || typeof operand === "number"
      ? { value: typeof operand === "bigint" ? -operand : -operand }
      : undefined;
  }
  if (ts.isParenthesizedExpression(node)) return getLiteralValue(node.expression);
  if (ts.isBinaryExpression(node) && Object.hasOwn(OPERATORS, node.operatorToken.kind)) {
    const left = getLiteralValue(node.left)?.value;
    const right = getLiteralValue(node.right)?.value;
    const isNumbers = typeof left === "number" && typeof right === "number";
    const isJoin =
      node.operatorToken.kind === ts.SyntaxKind.PlusToken &&
      (typeof left === "string" || typeof left === "number") &&
      (typeof right === "string" || typeof right === "number");
    if (isNumbers) return { value: OPERATORS[node.operatorToken.kind](left, right) };
    return isJoin ? { value: `${left}${right}` } : undefined;
  }
  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
    return node.expression.text === "Number" && NUMBER_CONSTANTS.has(node.name.text)
      ? { value: Reflect.get(Number, node.name.text) }
      : undefined;
  }
  if (node.kind === ts.SyntaxKind.TrueKeyword) return { value: true };
  if (node.kind === ts.SyntaxKind.FalseKeyword) return { value: false };
  if (ts.isIdentifier(node)) {
    return node.text === "undefined"
      ? { value: undefined }
      : node.text === "Infinity"
        ? { value: Infinity }
        : node.text === "NaN"
          ? { value: Number.NaN }
          : undefined;
  }
  return undefined;
};

const getStringList = (node: ts.Expression) => {
  if (!ts.isArrayLiteralExpression(node)) return undefined;
  const values = node.elements.map((element) =>
    ts.isExpression(element) ? getLiteralValue(element)?.value : undefined,
  );
  return values.every((value) => typeof value === "string") ? values : undefined;
};

const getCalleeName = (node: ts.NewExpression | ts.CallExpression) =>
  ts.isPropertyAccessExpression(node.expression)
    ? node.expression.name.text
    : ts.isIdentifier(node.expression)
      ? node.expression.text
      : "";

const getTemporal = (node: ts.Expression): { value: unknown } | undefined => {
  const temporal: unknown = Reflect.get(globalThis, "Temporal");
  if (typeof temporal !== "object" || temporal === null) return undefined;
  const evaluate = (inner: ts.Expression): { value: unknown } | undefined => {
    const literal = getLiteralValue(inner);
    if (literal !== undefined) return literal;
    if (ts.isParenthesizedExpression(inner)) return evaluate(inner.expression);
    if (ts.isIdentifier(inner)) return inner.text === "Temporal" ? { value: temporal } : undefined;
    if (ts.isObjectLiteralExpression(inner)) {
      const entries = inner.properties.flatMap((property) => {
        if (
          !ts.isPropertyAssignment(property) ||
          !(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
        ) {
          return [];
        }
        const evaluated = evaluate(property.initializer);
        return evaluated === undefined ? [] : [[property.name.text, evaluated.value]];
      });
      return entries.length === inner.properties.length
        ? { value: Object.fromEntries(entries) }
        : undefined;
    }
    if (ts.isPropertyAccessExpression(inner)) {
      const target = evaluate(inner.expression);
      return target === undefined || typeof target.value !== "object" || target.value === null
        ? undefined
        : { value: Reflect.get(target.value, inner.name.text) };
    }
    if (ts.isNewExpression(inner) || ts.isCallExpression(inner)) {
      const args = (inner.arguments ?? []).map(evaluate);
      if (args.some((argument) => argument === undefined)) return undefined;
      const values = args.map((argument) => argument?.value);
      if (ts.isNewExpression(inner)) {
        const callee = evaluate(inner.expression);
        return typeof callee?.value === "function"
          ? { value: Reflect.construct(callee.value, values) }
          : undefined;
      }
      if (!ts.isPropertyAccessExpression(inner.expression)) return undefined;
      const target = evaluate(inner.expression.expression);
      if (
        target === undefined ||
        target.value === null ||
        (typeof target.value !== "object" && typeof target.value !== "function")
      ) {
        return undefined;
      }
      const method: unknown = Reflect.get(target.value, inner.expression.name.text);
      return typeof method === "function"
        ? { value: Reflect.apply(method, target.value, values) }
        : undefined;
    }
    return undefined;
  };
  try {
    return evaluate(node);
  } catch (error) {
    if (!isHostRejection(error)) throw error;
    return undefined;
  }
};

const getTemporalKey = (value: unknown) => {
  if (typeof value !== "object" || value === null) return undefined;
  const kind = /^\[object Temporal\.(\w+)\]$/.exec(Object.prototype.toString.call(value))?.[1];
  const get = (key: string) => Reflect.get(value, key);
  const getIso = () => {
    const match = /^([+-]?\d{4,6})-(\d\d)-(\d\d)/.exec(
      String(Reflect.apply(get("toString"), value, [{ calendarName: "always" }])),
    );
    return match === null ? [] : [Number(match[1]), Number(match[2]), Number(match[3])];
  };
  const time = ["hour", "minute", "second", "millisecond", "microsecond", "nanosecond"];
  const calendar = () => getUnitsOf(String(get("calendarId")));
  if (kind === "PlainDate" || kind === "PlainYearMonth" || kind === "PlainMonthDay") {
    return `<<"${kind}", ${getIso().join(", ")}, ${calendar()}>>`;
  }
  if (kind === "PlainDateTime") {
    const iso: object = Reflect.apply(get("withCalendar"), value, ["iso8601"]);
    return `<<"${kind}", ${["year", "month", "day", ...time].map((key) => String(Reflect.get(iso, key))).join(", ")}, ${calendar()}>>`;
  }
  if (kind === "PlainTime")
    return `<<"${kind}", ${time.map((key) => String(get(key))).join(", ")}>>`;
  if (kind === "ZonedDateTime") {
    return `<<"${kind}", ${getUnitsOf(String(get("epochNanoseconds")))}, ${getUnitsOf(String(get("timeZoneId")))}, ${calendar()}>>`;
  }
  if (kind === "Instant") return `<<"${kind}", ${getUnitsOf(String(get("epochNanoseconds")))}>>`;
  return undefined;
};

const DURATION_FIELDS = [
  "years",
  "months",
  "weeks",
  "days",
  "hours",
  "minutes",
  "seconds",
  "milliseconds",
  "microseconds",
  "nanoseconds",
];
const DURATION_START = /^[+-]?[Pp]/;

const getDurationKey = (value: unknown) => {
  const temporal: unknown = Reflect.get(globalThis, "Temporal");
  if (typeof temporal !== "object" || temporal === null) return undefined;
  if (typeof value !== "string" && (typeof value !== "object" || value === null)) return undefined;
  if (typeof value === "string" && !DURATION_START.test(value)) return undefined;
  const duration = attempt((): object =>
    Reflect.apply(Reflect.get(Reflect.get(temporal, "Duration"), "from"), undefined, [value]),
  );
  return duration === undefined
    ? undefined
    : `<<"duration", <<${DURATION_FIELDS.map((field) => getUnitsOf(BigInt(Reflect.get(duration, field)).toString())).join(", ")}>>>>`;
};

interface FileLiterals {
  readonly strings: readonly string[];
  readonly arguments: readonly string[];
  readonly numbers: readonly (readonly [string, number])[];
  readonly bigints: readonly string[];
  readonly times: readonly number[];
  readonly temporals: readonly (readonly [string, object])[];
  readonly durations: readonly (readonly [string, unknown])[];
  readonly lists: readonly string[][];
  readonly objects: readonly ts.ObjectLiteralExpression[];
  readonly locales: readonly (readonly [string, readonly (string | string[] | undefined)[]])[];
  readonly openLocales: readonly string[];
  readonly subclasses: readonly (readonly [string, string])[];
  readonly prefixes: readonly string[];
  readonly hasBigIntWord: boolean;
  readonly hasSupportedValuesOf: boolean;
}

export interface IntlSourceInput {
  readonly cacheKey?: string;
  readonly getSourceFile: () => ts.SourceFile;
}

const MAX_FILE_LITERALS_CACHE = 256;
const fileLiteralsCache = new Map<string, FileLiterals>();

const extractFileLiterals = (sourceFile: ts.SourceFile): FileLiterals => {
  const strings = new Set<string>();
  const args = new Set<string>();
  const numbers = new Map<string, number>();
  const bigints = new Set<string>();
  const times = new Set<number>();
  const temporals = new Map<string, object>();
  const durations = new Map<string, unknown>();
  const lists: string[][] = [];
  const objects: ts.ObjectLiteralExpression[] = [];
  const locales = new Map<string, (string | string[] | undefined)[]>();
  const openLocales = new Set<string>();
  const subclasses = new Map<string, string>();
  const prefixes: string[] = [];
  const visit = (node: ts.Node) => {
    if ((ts.isClassDeclaration(node) || ts.isClassExpression(node)) && node.name !== undefined) {
      const base = node.heritageClauses?.[0]?.types[0]?.expression;
      if (base !== undefined && ts.isPropertyAccessExpression(base)) {
        subclasses.set(node.name.text, base.name.text);
      }
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      strings.add(node.text);
      const duration = getDurationKey(node.text);
      if (duration !== undefined) durations.set(duration, node.text);
      if (
        ts.isArrayLiteralExpression(node.parent) ||
        (ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node) ||
        ((ts.isCallExpression(node.parent) || ts.isNewExpression(node.parent)) &&
          node.parent.arguments?.includes(node))
      ) {
        args.add(node.text);
      }
    } else if (
      ts.isNumericLiteral(node) ||
      ts.isBinaryExpression(node) ||
      ts.isPropertyAccessExpression(node)
    ) {
      const folded = ts.isNumericLiteral(node)
        ? getNumber(node.text)
        : getLiteralValue(node)?.value;
      if (typeof folded === "string") strings.add(folded);
      for (const value of typeof folded === "number" ? [folded, -folded] : []) {
        numbers.set(getNumberKey(value), value);
      }
    } else if (ts.isBigIntLiteral(node)) {
      const digits = BigInt(node.text.slice(0, -1).replaceAll("_", ""));
      bigints.add(digits.toString());
      bigints.add((-digits).toString());
    } else if (ts.isObjectLiteralExpression(node)) {
      objects.push(node);
      const object = getTemporal(node);
      const duration = object === undefined ? undefined : getDurationKey(object.value);
      if (duration !== undefined) durations.set(duration, object?.value);
    } else if (ts.isArrayLiteralExpression(node)) {
      const list = getStringList(node);
      if (list !== undefined) lists.push(list);
    }
    if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      node.text.length <= 8
    ) {
      lists.push([...node.text]);
    }
    if (ts.isNewExpression(node) || ts.isCallExpression(node)) {
      const name = getCalleeName(node);
      const values = (node.arguments ?? []).map((argument) => getLiteralValue(argument));
      const isDate = ts.isNewExpression(node) ? name === "Date" : name === "UTC";
      if (
        isDate &&
        values.length > 0 &&
        values.every((value) => value !== undefined && value.value !== undefined)
      ) {
        const dateArgs = values.map((value) => value?.value);
        const time = attempt((): number =>
          ts.isNewExpression(node)
            ? Reflect.construct(Date, dateArgs).getTime()
            : Reflect.apply(Date.UTC, Date, dateArgs),
        );
        if (time !== undefined) times.add(time);
      }
      const localeArg = node.arguments?.[name === "localeCompare" ? 1 : 0];
      const named = locales.get(name) ?? [];
      locales.set(name, named);
      const temporal = getTemporal(node);
      const duration = temporal === undefined ? undefined : getDurationKey(temporal.value);
      if (duration !== undefined) durations.set(duration, temporal?.value);
      const key = temporal === undefined ? undefined : getTemporalKey(temporal.value);
      if (key !== undefined && typeof temporal?.value === "object" && temporal.value !== null)
        temporals.set(key, temporal.value);
      const literal = localeArg === undefined ? { value: undefined } : getLiteralValue(localeArg);
      const list = localeArg === undefined ? undefined : getStringList(localeArg);
      if (
        literal !== undefined &&
        (literal.value === undefined || typeof literal.value === "string")
      ) {
        named.push(literal.value);
      } else if (list !== undefined) named.push(list);
      else openLocales.add(name);
    }
    const prefix =
      ts.isTemplateExpression(node) &&
      node.templateSpans.length === 1 &&
      node.templateSpans[0].literal.text === ""
        ? node.head.text
        : ts.isBinaryExpression(node) &&
            node.operatorToken.kind === ts.SyntaxKind.PlusToken &&
            (ts.isStringLiteral(node.left) || ts.isNoSubstitutionTemplateLiteral(node.left)) &&
            getLiteralValue(node.right) === undefined
          ? node.left.text
          : undefined;
    if (prefix !== undefined && /^[A-Za-z0-9]{1,8}(?:-[A-Za-z0-9]{1,8})*-$/.test(prefix)) {
      prefixes.push(prefix);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return {
    strings: [...strings],
    arguments: [...args],
    numbers: [...numbers],
    bigints: [...bigints],
    times: [...times],
    temporals: [...temporals],
    durations: [...durations],
    lists,
    objects,
    locales: [...locales],
    openLocales: [...openLocales],
    subclasses: [...subclasses],
    prefixes,
    hasBigIntWord: /\bBig(?:Int\(|Int64Array|Uint64Array)/.test(sourceFile.text),
    hasSupportedValuesOf: /\bsupportedValuesOf\b/.test(sourceFile.text),
  };
};

const getCachedFileLiterals = (input: IntlSourceInput): FileLiterals => {
  const key = input.cacheKey;
  if (key !== undefined) {
    const cached = fileLiteralsCache.get(key);
    if (cached !== undefined) {
      fileLiteralsCache.delete(key);
      fileLiteralsCache.set(key, cached);
      return cached;
    }
  }
  const extracted = extractFileLiterals(input.getSourceFile());
  if (key !== undefined) {
    if (fileLiteralsCache.size >= MAX_FILE_LITERALS_CACHE) {
      const oldest = fileLiteralsCache.keys().next().value;
      if (oldest !== undefined) fileLiteralsCache.delete(oldest);
    }
    fileLiteralsCache.set(key, extracted);
  }
  return extracted;
};

const getLiteralsFromInputs = (inputs: readonly IntlSourceInput[]) => {
  const literals: Literals = {
    strings: new Set(),
    arguments: new Set(),
    numbers: new Map(
      [0, -0, 1, -1, Number.NaN, Infinity, -Infinity].map((value) => [getNumberKey(value), value]),
    ),
    bigints: new Set(),
    times: new Set(),
    temporals: new Map(),
    durations: new Map(),
    lists: [[]],
    objects: [],
    locales: new Map(),
    openLocales: new Set(),
    tags: new Set(),
    values: new Set(),
  };
  const subclasses = new Map<string, string>();
  const prefixes: string[] = [];
  let hasBigIntWord = false;
  let hasSupportedValuesOf = false;
  for (let i = 0; i < inputs.length; i++) {
    const part = getCachedFileLiterals(inputs[i]);
    for (let j = 0; j < part.strings.length; j++) literals.strings.add(part.strings[j]);
    for (let j = 0; j < part.arguments.length; j++) literals.arguments.add(part.arguments[j]);
    for (let j = 0; j < part.numbers.length; j++) {
      literals.numbers.set(part.numbers[j][0], part.numbers[j][1]);
    }
    for (let j = 0; j < part.bigints.length; j++) literals.bigints.add(part.bigints[j]);
    for (let j = 0; j < part.times.length; j++) literals.times.add(part.times[j]);
    for (let j = 0; j < part.temporals.length; j++) {
      literals.temporals.set(part.temporals[j][0], part.temporals[j][1]);
    }
    for (let j = 0; j < part.durations.length; j++) {
      literals.durations.set(part.durations[j][0], part.durations[j][1]);
    }
    for (let j = 0; j < part.lists.length; j++) literals.lists.push(part.lists[j]);
    for (let j = 0; j < part.objects.length; j++) literals.objects.push(part.objects[j]);
    for (let j = 0; j < part.locales.length; j++) {
      const [name, entries] = part.locales[j];
      let target = literals.locales.get(name);
      if (target === undefined) {
        target = [undefined];
        literals.locales.set(name, target);
      }
      for (let k = 0; k < entries.length; k++) target.push(entries[k]);
    }
    for (let j = 0; j < part.openLocales.length; j++) literals.openLocales.add(part.openLocales[j]);
    for (let j = 0; j < part.subclasses.length; j++) {
      subclasses.set(part.subclasses[j][0], part.subclasses[j][1]);
    }
    for (let j = 0; j < part.prefixes.length; j++) prefixes.push(part.prefixes[j]);
    if (part.hasBigIntWord) hasBigIntWord = true;
    if (part.hasSupportedValuesOf) hasSupportedValuesOf = true;
  }
  const subtags = [...literals.strings].filter((text) =>
    /^[A-Za-z0-9]{1,8}(?:-[A-Za-z0-9]{1,8})*$/.test(text),
  );
  for (const prefix of prefixes) {
    for (const subtag of subtags) literals.tags.add(prefix + subtag);
  }
  if (hasBigIntWord) {
    for (const value of literals.numbers.values()) {
      if (Number.isSafeInteger(value)) literals.bigints.add(BigInt(value).toString());
    }
  }
  if (hasSupportedValuesOf) {
    for (const key of [
      "calendar",
      "collation",
      "currency",
      "numberingSystem",
      "timeZone",
      "unit",
    ]) {
      if (!literals.strings.has(key)) continue;
      const supported: string[] = Reflect.apply(Reflect.get(Intl, "supportedValuesOf"), Intl, [
        key,
      ]);
      for (const value of supported) {
        literals.values.add(value);
      }
    }
  }
  for (const [name, service] of subclasses) {
    literals.locales.set(service, [
      ...(literals.locales.get(service) ?? [undefined]),
      ...(literals.locales.get(name) ?? []),
    ]);
    if (literals.openLocales.has(name)) literals.openLocales.add(service);
  }
  return literals;
};

const getLiterals = (sourceFiles: readonly ts.SourceFile[]) =>
  getLiteralsFromInputs(sourceFiles.map((sourceFile) => ({ getSourceFile: () => sourceFile })));

const getBags = (service: Pick<Service, "name" | "options" | "callers">, literals: Literals) => {
  const candidates = [
    ...literals.strings,
    ...literals.values,
    ...literals.numbers.values(),
    true,
    false,
  ];
  const optionCandidates = new Map(
    Object.entries(service.options).map((entry) => [entry[0], candidates.filter(entry[1])]),
  );
  const getNames = (name: ts.PropertyName | undefined) =>
    name !== undefined && (ts.isIdentifier(name) || ts.isStringLiteral(name))
      ? [name.text]
      : name !== undefined &&
          ts.isComputedPropertyName(name) &&
          getLiteralValue(name.expression) === undefined
        ? Object.keys(service.options).filter((option) => literals.strings.has(option))
        : [];
  const getObjectBags = (object: ts.ObjectLiteralExpression) =>
    object.properties.reduce<Record<string, unknown>[] | undefined>(
      (made, property) => {
        const names = getNames(property.name).filter((name) =>
          Object.hasOwn(service.options, name),
        );
        if (made === undefined || names.length === 0) return made;
        const literal = ts.isPropertyAssignment(property)
          ? getLiteralValue(property.initializer)
          : undefined;
        const next = made.flatMap((bag) =>
          names.flatMap((name) =>
            (literal === undefined ? (optionCandidates.get(name) ?? []) : [literal.value]).map(
              (value) => ({ ...bag, [name]: value }),
            ),
          ),
        );
        return next.length > MOST_BAGS_PER_LITERAL ? undefined : next;
      },
      [{}],
    ) ?? [];
  const bags = [{}, ...literals.objects.flatMap(getObjectBags)];
  return [...new Map(bags.map((bag) => [JSON.stringify(bag), bag])).values()];
};

const getLocaleCandidates = (service: Pick<Service, "name" | "callers">, literals: Literals) => {
  const names = [service.name, ...service.callers];
  const named = names.flatMap((name) => literals.locales.get(name) ?? []);
  const isTag = (text: string) => /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(text);
  const open = names.some((name) => literals.openLocales.has(name))
    ? [
        ...[...literals.strings, ...literals.tags].filter(isTag),
        ...literals.lists.filter((list) => list.length > 1 && list.every(isTag)),
      ]
    : [];
  return [undefined, ...named, ...open];
};

const getCanonical = (locales: string | string[] | undefined) => {
  try {
    return locales === undefined ? [] : Intl.getCanonicalLocales(locales);
  } catch (error) {
    if (!isHostRejection(error)) throw error;
    return undefined;
  }
};

const getTlaValue = (value: unknown): string =>
  value === undefined
    ? "Empty"
    : typeof value === "string"
      ? getUnitsOf(value)
      : typeof value === "boolean"
        ? value
          ? "TRUE"
          : "FALSE"
        : String(value);

const getJsTlaValue = (value: unknown): string | undefined =>
  value === undefined
    ? "Undefined"
    : typeof value === "string"
      ? `Str(${getUnitsOf(value)})`
      : typeof value === "boolean"
        ? value
          ? "True"
          : "False"
        : typeof value === "number" && Number.isInteger(value) && Math.abs(value) < 2 ** 31
          ? `IntV(${value})`
          : Array.isArray(value)
            ? getElements(value)
            : undefined;

const getElements = (values: readonly unknown[]) => {
  const elements = values.map(getJsTlaValue);
  return elements.some((element) => element === undefined)
    ? undefined
    : `[elements |-> <<${elements.join(", ")}>>]`;
};

const getArray = (values: readonly unknown[]) => {
  const elements = getElements(values);
  return elements === undefined ? undefined : `[found |-> "array", ${elements.slice(1)}`;
};

const getNumberArgument = (value: number) =>
  `<<"number", ${getUnitsOf(String(value))}, ${Object.is(value, -0) ? "TRUE" : "FALSE"}>>`;

const getParts = (parts: readonly object[]) =>
  `[found |-> "parts", parts |-> <<${parts
    .map(
      (part) =>
        `<<${Object.entries(part)
          .map((entry) => `<<${getUnitsOf(entry[0])}, ${getUnitsOf(String(entry[1]))}>>`)
          .join(", ")}>>`,
    )
    .join(", ")}>>]`;

const getValue = (value: unknown) => {
  const jsTla = getJsTlaValue(value);
  return jsTla === undefined ? undefined : `[found |-> "value", value |-> ${jsTla}]`;
};

const getAnswer = (answer: () => string | undefined) => {
  try {
    return answer();
  } catch (error) {
    return `[found |-> "error", error |-> "${error instanceof Error ? error.name : "Error"}"]`;
  }
};

const getNumbers = (literals: Literals) => [...literals.numbers.values()];

const getEntryCount = (count: number, isEach: boolean, isPairs: boolean) =>
  (isEach ? count : 0) + (isPairs ? count ** 2 : 0);

const getTimeClip = (time: number) =>
  !Number.isFinite(time) || Math.abs(time) > 8.64e15 ? Number.NaN : Math.trunc(time) + 0;

const NUMBER_FORMAT_SLOTS = [
  "style",
  "currency",
  "currencyDisplay",
  "currencySign",
  "unit",
  "unitDisplay",
  "minimumIntegerDigits",
  "minimumFractionDigits",
  "maximumFractionDigits",
  "minimumSignificantDigits",
  "maximumSignificantDigits",
  "useGrouping",
  "notation",
  "compactDisplay",
  "signDisplay",
  "roundingIncrement",
  "roundingMode",
  "roundingPriority",
  "trailingZeroDisplay",
];
const PLURAL_RULES_SLOTS = [
  "type",
  "notation",
  "compactDisplay",
  "minimumIntegerDigits",
  "minimumFractionDigits",
  "maximumFractionDigits",
  "minimumSignificantDigits",
  "maximumSignificantDigits",
  "roundingIncrement",
  "roundingMode",
  "roundingPriority",
  "trailingZeroDisplay",
];

const getSlots = (slots: string[], resolved: Record<string, unknown>) =>
  `<<${slots.map((key) => getTlaValue(resolved[key] === false ? "false" : resolved[key])).join(", ")}>>`;

const getRead = (service: Service, bag: Record<string, unknown>) => {
  const values = Object.entries(service.options).map((entry) => {
    const encode = service.encoders?.[entry[0]];
    return bag[entry[0]] === undefined
      ? "Empty"
      : encode !== undefined
        ? encode(bag[entry[0]])
        : entry[1] === isBoolean
          ? getTlaValue(Boolean(bag[entry[0]]))
          : getTlaValue(String(bag[entry[0]]));
  });
  return values.some((value) => value === undefined) ? undefined : `<<${values.join(", ")}>>`;
};

const getSegments = (segmenter: Intl.Segmenter, text: string) => {
  const segments = [...segmenter.segment(text)];
  const isWord = segmenter.resolvedOptions().granularity === "word";
  return `[found |-> "segments", starts |-> <<${segments.map((segment) => segment.index).join(", ")}>>, words |-> <<${isWord ? segments.map((segment) => (segment.isWordLike === true ? "TRUE" : "FALSE")).join(", ") : ""}>>]`;
};

const SERVICES: Service[] = [
  {
    name: "NumberFormat",
    options: {
      ...MATCHER,
      numberingSystem: isTypeSequence,
      style: isOneOf("decimal", "percent", "currency", "unit"),
      currency: (value) => typeof value === "string" && /^[A-Za-z]{3}$/.test(value),
      currencyDisplay: isOneOf("code", "symbol", "narrowSymbol", "name"),
      currencySign: isOneOf("standard", "accounting"),
      unit: (value) => typeof value === "string" && /^[a-z]+(?:-[a-z]+)*$/.test(value),
      unitDisplay: isOneOf("short", "narrow", "long"),
      notation: isOneOf("standard", "scientific", "engineering", "compact"),
      ...DIGITS,
      compactDisplay: isOneOf("short", "long"),
      useGrouping: (value) =>
        typeof value === "boolean" || isOneOf("min2", "auto", "always", "true", "false")(value),
      signDisplay: isOneOf("auto", "never", "always", "exceptZero", "negative"),
    },
    getConfig: (bag, resolved) =>
      `${getTlaValue(String(bag.localeMatcher ?? "best fit"))}, ${getTlaValue(bag.numberingSystem === undefined ? undefined : String(bag.numberingSystem))}, ${getSlots(
        NUMBER_FORMAT_SLOTS,
        {
          ...resolved,
          // Node's resolvedOptions gives "standard" where signDisplay is "never", but the slot keeps it.
          currencySign:
            resolved.style === "currency" ? String(bag.currencySign ?? "standard") : undefined,
        },
      )}`,
    getMethods: (format: RangeFormat, literals, words, most) => {
      const strings = [...literals.strings].filter(
        (text) => text.length <= 40 && /\d|Infinity/.test(text),
      );
      const isFormat = ["format", "formatToParts", "toLocaleString"].some((word) =>
        words.has(word),
      );
      const isRange = words.has("formatRange") || words.has("formatRangeToParts");
      const count = literals.numbers.size + literals.bigints.size + strings.length;
      if (getEntryCount(count, isFormat, isRange) > most) return undefined;
      const values = [
        ...getNumbers(literals).map((value) => ({ value, key: getNumberArgument(value) })),
        ...[...literals.bigints].map((value) => ({
          value: BigInt(value),
          key: `<<"bigint", ${getUnitsOf(value)}>>`,
        })),
        ...strings.map((value) => ({ value, key: `<<"string", ${getUnitsOf(value)}>>` })),
      ];
      const methods = new Map<string, string | undefined>();
      if (isFormat) {
        for (const value of values) {
          methods.set(
            `"formatToParts", <<${value.key}>>`,
            getCachedFormatToParts(format, value.key, value.value),
          );
        }
      }
      if (isRange) {
        for (const start of values) {
          for (const end of values) {
            methods.set(
              `"formatRangeToParts", <<${start.key}, ${end.key}>>`,
              getAnswer(() => getParts(format.formatRangeToParts(start.value, end.value))),
            );
          }
        }
      }
      return methods;
    },
    callers: ["toLocaleString"],
  },
  {
    name: "PluralRules",
    options: {
      ...MATCHER,
      type: isOneOf("cardinal", "ordinal"),
      notation: isOneOf("standard", "scientific", "engineering", "compact"),
      compactDisplay: isOneOf("short", "long"),
      ...DIGITS,
    },
    getConfig: (bag, resolved) =>
      `${getTlaValue(String(bag.localeMatcher ?? "best fit"))}, ${getSlots(PLURAL_RULES_SLOTS, resolved)}`,
    getMethods: (rules: Intl.PluralRules, literals, words, most) => {
      const numbers = getNumbers(literals);
      if (getEntryCount(numbers.length, words.has("select"), words.has("selectRange")) > most) {
        return undefined;
      }
      const methods = new Map<string, string | undefined>();
      if (words.has("select")) {
        for (const value of numbers) {
          methods.set(`"select", <<${getNumberArgument(value)}>>`, getValue(rules.select(value)));
        }
      }
      if (words.has("selectRange")) {
        for (const start of numbers) {
          for (const end of numbers) {
            methods.set(
              `"selectRange", <<${getNumberArgument(start)}, ${getNumberArgument(end)}>>`,
              getAnswer(() =>
                getValue(Reflect.apply(Reflect.get(rules, "selectRange"), rules, [start, end])),
              ),
            );
          }
        }
      }
      return methods;
    },
    callers: [],
  },
  {
    name: "Collator",
    options: {
      usage: isOneOf("sort", "search"),
      ...MATCHER,
      collation: isTypeSequence,
      numeric: isBoolean,
      caseFirst: isOneOf("upper", "lower", "false"),
      sensitivity: isOneOf("base", "accent", "case", "variant"),
      ignorePunctuation: isBoolean,
    },
    getConfig: () => "",
    getMethods: (collator: Intl.Collator, literals, words, most) => {
      const methods = new Map<string, string>();
      if (!words.has("compare") && !words.has("localeCompare")) return methods;
      const strings = [...literals.arguments].filter((text) => text.length <= 40);
      if (strings.length > most || strings.length ** 2 > MOST_COMPARES) return undefined;
      const count = strings.length;
      const order = Array.from({ length: count }, (_unused, index) => index);
      order.sort((left, right) => collator.compare(strings[left], strings[right]));
      const ranks = new Int32Array(count);
      let rank = 0;
      for (let pos = 0; pos < count; pos++) {
        if (pos > 0) {
          const comparison = collator.compare(strings[order[pos]], strings[order[pos - 1]]);
          if (comparison < 0) return undefined;
          if (comparison > 0) rank = pos;
        }
        ranks[order[pos]] = rank;
      }
      for (let index = 0; index < count; index++) {
        methods.set(
          `"rank", <<${getUnitsOf(strings[index])}>>`,
          `[found |-> "rank", rank |-> ${ranks[index]}]`,
        );
      }
      return methods;
    },
    callers: ["localeCompare"],
  },
  {
    name: "ListFormat",
    options: {
      ...MATCHER,
      type: isOneOf("conjunction", "disjunction", "unit"),
      style: isOneOf("long", "short", "narrow"),
    },
    getConfig: () => "",
    getMethods: (format: Intl.ListFormat, literals, words, most) => {
      const methods = new Map<string, string | undefined>();
      if (words.has("format") || words.has("formatToParts")) {
        const values = literals.lists.map((value) => ({
          value,
          key: `<<${value.map(getUnitsOf).join(", ")}>>`,
        }));
        if (new Set(values.map((value) => value.key)).size > most) return undefined;
        for (const list of values) {
          methods.set(
            `"formatToParts", <<${list.key}>>`,
            getParts(format.formatToParts(list.value)),
          );
        }
      }
      return methods;
    },
    callers: [],
  },
  {
    name: "RelativeTimeFormat",
    options: {
      ...MATCHER,
      numberingSystem: isTypeSequence,
      style: isOneOf("long", "short", "narrow"),
      numeric: isOneOf("always", "auto"),
    },
    getConfig: () => "",
    getMethods: (format: PartsFormat, literals, words, most) => {
      const methods = new Map<string, string | undefined>();
      if (words.has("format") || words.has("formatToParts")) {
        const units = [...literals.strings].filter((text) => /^[a-z]{3,12}$/.test(text));
        const numbers = getNumbers(literals);
        if (numbers.length * units.length > most) return undefined;
        for (const value of numbers) {
          for (const unit of units) {
            methods.set(
              `"formatToParts", <<${getNumberArgument(value)}, ${getUnitsOf(unit)}>>`,
              getAnswer(() => getParts(format.formatToParts(value, unit))),
            );
          }
        }
      }
      return methods;
    },
    callers: [],
  },
  {
    name: "DisplayNames",
    options: {
      ...MATCHER,
      style: isOneOf("narrow", "short", "long"),
      type: isOneOf("language", "region", "script", "currency", "calendar", "dateTimeField"),
      fallback: isOneOf("code", "none"),
      languageDisplay: isOneOf("dialect", "standard"),
    },
    getConfig: () => "",
    getMethods: (names: Intl.DisplayNames, literals, words, most) => {
      const methods = new Map<string, string | undefined>();
      if (words.has("of")) {
        const codes = [...literals.strings].filter((text) => text.length <= 40);
        if (codes.length > most) return undefined;
        for (const code of codes) {
          methods.set(
            `"of", <<${getUnitsOf(code)}>>`,
            getAnswer(() => getValue(names.of(code))),
          );
        }
      }
      return methods;
    },
    callers: [],
  },
  {
    name: "DateTimeFormat",
    options: {
      ...MATCHER,
      calendar: isTypeSequence,
      numberingSystem: isTypeSequence,
      hour12: isBoolean,
      hourCycle: isOneOf("h11", "h12", "h23", "h24"),
      timeZone: (value) =>
        typeof value === "string" &&
        /^(?:[A-Za-z_-]+\/[A-Za-z0-9_+/-]+|utc|gmt|[+-]\d\d(?::?\d\d)?)$/i.test(value),
      weekday: isOneOf("narrow", "short", "long"),
      era: isOneOf("narrow", "short", "long"),
      year: isOneOf("2-digit", "numeric"),
      month: isOneOf("2-digit", "numeric", "narrow", "short", "long"),
      day: isOneOf("2-digit", "numeric"),
      dayPeriod: isOneOf("narrow", "short", "long"),
      hour: isOneOf("2-digit", "numeric"),
      minute: isOneOf("2-digit", "numeric"),
      second: isOneOf("2-digit", "numeric"),
      fractionalSecondDigits: isInteger,
      timeZoneName: isOneOf(
        "short",
        "long",
        "shortOffset",
        "longOffset",
        "shortGeneric",
        "longGeneric",
      ),
      formatMatcher: isOneOf("basic", "best fit"),
      dateStyle: isOneOf("full", "long", "medium", "short"),
      timeStyle: isOneOf("full", "long", "medium", "short"),
    },
    encoders: {
      timeZone: (value) => {
        if (String(value).toUpperCase() === "UTC") return getUnitsOf("UTC");
        const temporal: unknown = Reflect.get(globalThis, "Temporal");
        if (typeof temporal !== "object" || temporal === null) return undefined;
        try {
          const zoned: object = Reflect.construct(Reflect.get(temporal, "ZonedDateTime"), [
            0n,
            String(value),
          ]);
          return getUnitsOf(String(Reflect.get(zoned, "timeZoneId")));
        } catch (error) {
          if (!isHostRejection(error)) throw error;
          return undefined;
        }
      },
      fractionalSecondDigits: (value) => String(Math.floor(Number(value))),
    },
    getConfig: () => "",
    getMethods: (format: RangeFormat, literals, words, most) => {
      const methods = new Map<string, string | undefined>();
      const times = [...new Set([...getNumbers(literals), ...literals.times].map(getTimeClip))];
      const isFormat = words.has("format") || words.has("formatToParts");
      const isRange = words.has("formatRange") || words.has("formatRangeToParts");
      const count = times.length + literals.temporals.size;
      if (getEntryCount(count, isFormat, isRange) > most) return undefined;
      const values = [
        ...times.map((time) => ({ key: getNumberArgument(time), value: time })),
        ...[...literals.temporals].map((entry) => ({ key: entry[0], value: entry[1] })),
      ];
      if (isFormat) {
        for (const value of values) {
          methods.set(
            `"formatToParts", <<${value.key}>>`,
            getAnswer(() => getParts(format.formatToParts(value.value))),
          );
        }
      }
      if (isRange) {
        for (const start of values) {
          for (const end of values) {
            methods.set(
              `"formatRangeToParts", <<${start.key}, ${end.key}>>`,
              getAnswer(() => getParts(format.formatRangeToParts(start.value, end.value))),
            );
          }
        }
      }
      return methods;
    },
    callers: [],
  },
  {
    name: "DurationFormat",
    options: {
      ...MATCHER,
      numberingSystem: isTypeSequence,
      style: isOneOf("long", "short", "narrow", "digital"),
      ...Object.fromEntries(
        DURATION_FIELDS.flatMap((field) => [
          [field, isOneOf("long", "short", "narrow", "numeric", "2-digit")],
          [`${field}Display`, isOneOf("auto", "always")],
        ]),
      ),
      fractionalDigits: isInteger,
    },
    getConfig: (bag) =>
      `${getTlaValue(String(bag.localeMatcher ?? "best fit"))}, ${getTlaValue(bag.numberingSystem === undefined ? undefined : String(bag.numberingSystem))}, ${getTlaValue(String(bag.style ?? "short"))}, <<${DURATION_FIELDS.flatMap(
        (field) =>
          [field, `${field}Display`].map((key) =>
            getTlaValue(bag[key] === undefined ? undefined : String(bag[key])),
          ),
      ).join(
        ", ",
      )}>>, ${bag.fractionalDigits === undefined ? "Empty" : String(Math.floor(Number(bag.fractionalDigits)))}`,
    getMethods: (format: PartsFormat, literals, words, most) => {
      const methods = new Map<string, string | undefined>();
      if (["format", "formatToParts", "toLocaleString"].some((word) => words.has(word))) {
        if (literals.durations.size > most) return undefined;
        for (const [key, value] of literals.durations) {
          methods.set(
            `"formatToParts", <<${key}>>`,
            getAnswer(() => getParts(format.formatToParts(value))),
          );
        }
      }
      return methods;
    },
    callers: ["toLocaleString"],
  },
  {
    name: "Segmenter",
    options: { ...MATCHER, granularity: isOneOf("grapheme", "word", "sentence") },
    getConfig: () => "",
    getMethods: (segmenter: Intl.Segmenter, literals, words, most) => {
      const methods = new Map<string, string>();
      if (!words.has("segment")) return methods;
      const texts = [...literals.strings].filter((string) => string.length <= 200);
      if (texts.length > most) return undefined;
      for (const text of texts) {
        methods.set(`"segment", <<${getUnitsOf(text)}>>`, getSegments(segmenter, text));
      }
      return methods;
    },
    callers: [],
  },
];

const isStringLike: Validator = (value) => typeof value === "string" || isInteger(value);
const TEMPORAL_FORMAT_OPTIONS = [
  "weekday",
  "era",
  "year",
  "month",
  "day",
  "dayPeriod",
  "hour",
  "minute",
  "second",
  "fractionalSecondDigits",
  "timeZoneName",
  "formatMatcher",
  "dateStyle",
  "timeStyle",
];

const getTemporalEntries = (literals: Literals) => {
  const entries = new Map<string, string>();
  const service = SERVICES.find((candidate) => candidate.name === "DateTimeFormat");
  if (service === undefined) return entries;
  const bags = getBags(service, literals);
  const locales = getLocaleCandidates(
    { ...service, name: "toLocaleString", callers: [] },
    literals,
  );
  for (const [key, value] of literals.temporals) {
    for (const locale of locales) {
      const requested = getCanonical(locale);
      if (requested === undefined) continue;
      for (const bag of bags) {
        const read = [
          ...["localeMatcher", "calendar", "numberingSystem"].map((option) =>
            bag[option] === undefined ? "Empty" : getTlaValue(String(bag[option])),
          ),
          bag.hour12 === undefined ? "Empty" : getTlaValue(Boolean(bag.hour12)),
          bag.hourCycle === undefined ? "Empty" : getTlaValue(String(bag.hourCycle)),
          bag.timeZone === undefined ? "Empty" : getTlaValue(String(bag.timeZone)),
          ...TEMPORAL_FORMAT_OPTIONS.map((option) =>
            bag[option] === undefined
              ? "Empty"
              : option === "fractionalSecondDigits"
                ? String(Math.floor(Number(bag[option])))
                : getTlaValue(String(bag[option])),
          ),
        ];
        if (entries.size > MOST_ENTRIES) break;
        const answer = getAnswer(() =>
          getValue(Reflect.apply(Reflect.get(value, "toLocaleString"), value, [locale, bag])),
        );
        if (answer !== undefined && entries.size <= MOST_ENTRIES) {
          entries.set(
            `<<"Temporal", <<<<${requested.map(getUnitsOf).join(", ")}>>, <<${read.join(", ")}>>>>, "toLocaleString", <<${key}>>>>`,
            answer,
          );
        }
      }
    }
  }
  return entries;
};

const DATE_METHODS = ["toLocaleString", "toLocaleDateString", "toLocaleTimeString"];
const getDateEntries = (literals: Literals, words: ReadonlySet<string>) => {
  const entries = new Map<string, string>();
  const service = SERVICES.find((candidate) => candidate.name === "DateTimeFormat");
  const methods = DATE_METHODS.filter((method) => words.has(method));
  if (
    service === undefined ||
    methods.length === 0 ||
    !words.has("Date") ||
    new Intl.DateTimeFormat().resolvedOptions().timeZone !== "UTC"
  ) {
    return entries;
  }
  const times = [...new Set([...getNumbers(literals), ...literals.times].map(getTimeClip))].filter(
    (time) => !Number.isNaN(time),
  );
  const bags = getBags(service, literals);
  for (const method of methods) {
    for (const locales of getLocaleCandidates(
      { ...service, name: method, callers: [] },
      literals,
    )) {
      const requested = getCanonical(locales);
      if (requested === undefined) continue;
      for (const bag of bags) {
        const read = getRead(service, bag);
        if (read === undefined) continue;
        for (const time of times) {
          if (entries.size > MOST_ENTRIES) break;
          const answer = getAnswer(() =>
            getValue(
              Reflect.apply(Reflect.get(Date.prototype, method), new Date(time), [locales, bag]),
            ),
          );
          if (answer !== undefined && entries.size <= MOST_ENTRIES) {
            entries.set(
              `<<"Date", <<<<${requested.map(getUnitsOf).join(", ")}>>, ${read}>>, "${method}", <<${getNumberArgument(time)}>>>>`,
              answer,
            );
          }
        }
      }
    }
  }
  return entries;
};

const LOCALE_OPTIONS: Record<string, Validator> = {
  language: isStringLike,
  script: isStringLike,
  region: isStringLike,
  calendar: isStringLike,
  collation: isStringLike,
  firstDayOfWeek: isStringLike,
  hourCycle: isOneOf("h11", "h12", "h23", "h24"),
  caseFirst: isOneOf("upper", "lower", "false"),
  numeric: isBoolean,
  numberingSystem: isStringLike,
};
const LOCALE_GETTERS = [
  "baseName",
  "calendar",
  "caseFirst",
  "collation",
  "firstDayOfWeek",
  "hourCycle",
  "language",
  "numberingSystem",
  "numeric",
  "region",
  "script",
];
const LOCALE_INFO = [
  "getCalendars",
  "getCollations",
  "getHourCycles",
  "getNumberingSystems",
  "getTextInfo",
  "getTimeZones",
  "getWeekInfo",
];
const LOCALE_STEPS = 3;

const getLocaleConfig = (tag: string, bag: Record<string, unknown>) =>
  `<<${getUnitsOf(tag)}, <<${Object.keys(LOCALE_OPTIONS)
    .map((key) =>
      bag[key] === undefined
        ? "Empty"
        : key === "numeric"
          ? getTlaValue(Boolean(bag[key]))
          : getTlaValue(String(bag[key])),
    )
    .join(", ")}>>>>`;

type LocaleConstruct = { kind: "locale"; locale: Intl.Locale } | { kind: "error"; error: string };

const getLocaleConstruct = (tag: string, bag: Record<string, unknown>): LocaleConstruct => {
  try {
    return { kind: "locale", locale: new Intl.Locale(tag, bag) };
  } catch (error) {
    return {
      kind: "error",
      error: `[found |-> "error", error |-> "${error instanceof Error ? error.name : "Error"}"]`,
    };
  }
};

const getLocaleAnswer = (locale: Intl.Locale, method: string) => {
  if (method === "construct")
    return `[found |-> "value", value |-> Str(${getUnitsOf(locale.toString())})]`;
  if (LOCALE_GETTERS.includes(method)) return getValue(Reflect.get(locale, method));
  if (LOCALE_INFO.includes(method)) {
    return getAnswer(() => {
      const value: unknown = Reflect.apply(Reflect.get(locale, method), locale, []);
      if (Array.isArray(value)) return getArray(value);
      if (typeof value === "object" && value !== null) {
        const pairs = Object.entries(value).map((entry) => [entry[0], getJsTlaValue(entry[1])]);
        return pairs.some((pair) => pair[1] === undefined)
          ? undefined
          : `[found |-> "options", pairs |-> <<${pairs.map((entry) => `<<${getUnitsOf(String(entry[0]))}, ${entry[1]}>>`).join(", ")}>>]`;
      }
      return getValue(value);
    });
  }
  return `[found |-> "value", value |-> Str(${getUnitsOf(String(Reflect.apply(Reflect.get(locale, method), locale, [])))})]`;
};

const getLocaleEntries = (literals: Literals) => {
  const entries = new Map<string, string>();
  const service = { name: "Locale", options: LOCALE_OPTIONS, callers: [] };
  const bags = getBags(service, literals);
  const record = (tag: string, bag: Record<string, unknown>) => {
    const config = getLocaleConfig(tag, bag);
    if (entries.has(`<<"Locale", ${config}, "construct", <<>>>>`) || entries.size > MOST_ENTRIES) {
      return [];
    }
    const constructed = getLocaleConstruct(tag, bag);
    if (constructed.kind === "error") {
      entries.set(`<<"Locale", ${config}, "construct", <<>>>>`, constructed.error);
      return [];
    }
    const locale = constructed.locale;
    for (const method of ["construct", ...LOCALE_GETTERS, ...LOCALE_INFO]) {
      const answer = getLocaleAnswer(locale, method);
      if (answer !== undefined) entries.set(`<<"Locale", ${config}, "${method}", <<>>>>`, answer);
    }
    return ["maximize", "minimize"].map((method) => {
      const made = String(Reflect.apply(Reflect.get(locale, method), locale, []));
      entries.set(
        `<<"Locale", ${config}, "${method}", <<>>>>`,
        `[found |-> "value", value |-> Str(${getUnitsOf(made)})]`,
      );
      return made;
    });
  };
  const tags = getLocaleCandidates(service, literals).filter(
    (tag): tag is string => typeof tag === "string",
  );
  const step = (made: readonly string[], left: number): void => {
    const next = [...new Set(made)].flatMap((tag) => bags.flatMap((bag) => record(tag, bag)));
    if (left > 1 && next.length > 0) step(next, left - 1);
  };
  step(tags, LOCALE_STEPS);
  return entries;
};

const RESOLVING = new Set(["NumberFormat", "PluralRules", "DurationFormat"]);

const EMPTY = Symbol("Empty");
type Decoded = string | number | boolean | typeof EMPTY | readonly Decoded[];

const decode = (value: Value): Decoded | undefined => {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (isModelValue(value)) return value.name === "Empty" ? EMPTY : undefined;
  const elements = getSequenceElements(value);
  if (elements === undefined) return undefined;
  const decoded: Decoded[] = [];
  for (const element of elements) {
    const inner = decode(element);
    if (inner === undefined) return undefined;
    decoded.push(inner);
  }
  return decoded;
};

const getList = (decoded: Decoded | undefined): readonly Decoded[] =>
  Array.isArray(decoded) ? decoded : [];

const getText = (decoded: Decoded | undefined) =>
  Array.isArray(decoded) && decoded.every((unit) => typeof unit === "number")
    ? decodeCodeUnits(decoded)
    : undefined;

const getOption = (decoded: Decoded | undefined) =>
  typeof decoded === "boolean" || typeof decoded === "number" ? decoded : getText(decoded);

const getDecodedNumber = (decoded: Decoded | undefined) => {
  const parts = getList(decoded);
  const text = getText(parts[1]);
  if (parts[0] !== "number" || text === undefined) return undefined;
  const value = parts[2] === true ? -0 : Number(text);
  return getNumberArgument(value) ===
    `<<"number", ${getUnitsOf(text)}, ${parts[2] === true ? "TRUE" : "FALSE"}>>`
    ? { value, key: getNumberArgument(value) }
    : undefined;
};

const getDecodedMathematical = (decoded: Decoded | undefined) => {
  const parts = getList(decoded);
  const text = getText(parts[1]);
  if (text === undefined) return undefined;
  if (parts[0] === "bigint" && /^-?\d+$/.test(text)) {
    return { value: BigInt(text), key: `<<"bigint", ${getUnitsOf(text)}>>` };
  }
  if (parts[0] === "string") return { value: text, key: `<<"string", ${getUnitsOf(text)}>>` };
  return getDecodedNumber(decoded);
};

const getDurationArgument = (decoded: Decoded | undefined) => {
  const parts = getList(decoded);
  const fields = getList(parts[1]).map(getText);
  if (parts[0] !== "duration" || fields.length !== DURATION_FIELDS.length) return undefined;
  const values = fields.map((field) =>
    field !== undefined && /^-?\d+$/.test(field) && Number.isSafeInteger(Number(field))
      ? Number(field)
      : undefined,
  );
  if (values.some((value) => value === undefined)) return undefined;
  const value = Object.fromEntries(DURATION_FIELDS.map((field, index) => [field, values[index]]));
  const key = getDurationKey(value);
  return key === undefined ? undefined : { value, key };
};

const getBag = (keys: readonly string[], values: readonly Decoded[]) =>
  Object.fromEntries(
    keys.flatMap((key, index) => {
      const value = getOption(values[index]);
      return value === undefined
        ? []
        : [[key, value === "false" && key === "useGrouping" ? false : value]];
    }),
  );

const DIGIT_OPTIONS = [
  "minimumFractionDigits",
  "maximumFractionDigits",
  "minimumSignificantDigits",
  "maximumSignificantDigits",
];

const getWithout = (bag: Record<string, unknown>, keys: readonly string[]) =>
  Object.fromEntries(Object.entries(bag).filter((entry) => !keys.includes(entry[0])));

const getResolvingBags = (bag: Record<string, unknown>) => [
  getWithout(bag, [...DIGIT_OPTIONS, "roundingPriority"]),
  getWithout(bag, ["minimumSignificantDigits", "maximumSignificantDigits"]),
  getWithout(bag, ["minimumFractionDigits", "maximumFractionDigits"]),
  bag,
];

const getConfigBags = (name: string, config: readonly Decoded[]) => {
  const matcher = getText(config[1]);
  if (name === "NumberFormat") {
    return getResolvingBags({
      localeMatcher: matcher,
      ...getBag(["numberingSystem"], [config[2]]),
      ...getBag(NUMBER_FORMAT_SLOTS, getList(config[3])),
    });
  }
  if (name === "PluralRules") {
    return getResolvingBags({
      localeMatcher: matcher,
      ...getBag(PLURAL_RULES_SLOTS, getList(config[2])),
    });
  }
  if (name === "DurationFormat") {
    return [
      {
        ...getBag(["localeMatcher", "numberingSystem", "style"], config.slice(1, 4)),
        ...getBag(
          DURATION_FIELDS.flatMap((field) => [field, `${field}Display`]),
          getList(config[4]),
        ),
        ...getBag(["fractionalDigits"], [config[5]]),
      },
    ];
  }
  const service = SERVICES.find((candidate) => candidate.name === name);
  return service === undefined ? [] : [getBag(Object.keys(service.options), getList(config[1]))];
};

type Constructed = { kind: "object"; object: LocaleInformation } | { kind: "error"; error: string };

const getConstructed = (
  name: string,
  requested: string[],
  bag: Record<string, unknown>,
): Constructed => {
  const Constructor: LocaleConstructor = Reflect.get(Intl, name);
  try {
    return { kind: "object", object: new Constructor(requested, bag) };
  } catch (error) {
    return {
      kind: "error",
      error: `[found |-> "error", error |-> "${error instanceof Error ? error.name : "Error"}"]`,
    };
  }
};

const getOptionsAnswer = (object: LocaleInformation) => {
  const pairs = Object.entries({ ...object.resolvedOptions() }).map((entry) => [
    entry[0],
    getJsTlaValue(entry[1]),
  ]);
  return pairs.some((pair) => pair[1] === undefined)
    ? undefined
    : `[found |-> "options", pairs |-> <<${pairs.map((entry) => `<<${getUnitsOf(String(entry[0]))}, ${entry[1]}>>`).join(", ")}>>]`;
};

const getPartsAnswer = (object: object, method: string, args: unknown[]) =>
  getAnswer(() => {
    const parts: unknown = Reflect.apply(Reflect.get(object, method), object, args);
    return Array.isArray(parts) ? getParts(parts) : undefined;
  });

const getServiceMethod = (
  name: string,
  object: LocaleInformation,
  method: string,
  args: readonly Decoded[],
  timeZone: string,
): { args: string; answer: string | undefined } | undefined => {
  if (method === "resolvedOptions" && args.length === 0) {
    return { args: "<<>>", answer: getOptionsAnswer(object) };
  }
  if (name === "DurationFormat" && method === "construct" && args.length === 0) {
    return { args: "<<>>", answer: `[found |-> "value", value |-> True]` };
  }
  if (name === "NumberFormat" && method === "formatToParts" && args.length === 1) {
    const value = getDecodedMathematical(args[0]);
    return value === undefined
      ? undefined
      : { args: `<<${value.key}>>`, answer: getPartsAnswer(object, method, [value.value]) };
  }
  if (
    (name === "NumberFormat" || (name === "DateTimeFormat" && timeZone === "UTC")) &&
    method === "formatRangeToParts" &&
    args.length === 2
  ) {
    const getKey = name === "NumberFormat" ? getDecodedMathematical : getDecodedNumber;
    const start = getKey(args[0]);
    const end = getKey(args[1]);
    return start === undefined || end === undefined
      ? undefined
      : {
          args: `<<${start.key}, ${end.key}>>`,
          answer: getPartsAnswer(object, method, [start.value, end.value]),
        };
  }
  if (
    name === "DateTimeFormat" &&
    method === "formatToParts" &&
    args.length === 1 &&
    timeZone === "UTC"
  ) {
    const time = getDecodedNumber(args[0]);
    return time === undefined
      ? undefined
      : { args: `<<${time.key}>>`, answer: getPartsAnswer(object, method, [time.value]) };
  }
  if (name === "PluralRules" && (method === "select" || method === "selectRange")) {
    const values = args.map(getDecodedNumber);
    if (values.length !== (method === "select" ? 1 : 2)) return undefined;
    const keys = values.flatMap((value) => (value === undefined ? [] : [value]));
    return keys.length === values.length
      ? {
          args: `<<${keys.map((value) => value.key).join(", ")}>>`,
          answer: getAnswer(() =>
            getValue(
              Reflect.apply(
                Reflect.get(object, method),
                object,
                keys.map((value) => value.value),
              ),
            ),
          ),
        }
      : undefined;
  }
  if (name === "ListFormat" && method === "formatToParts" && args.length === 1) {
    const list = getList(args[0]).map(getText);
    const texts = list.flatMap((item) => (item === undefined ? [] : [item]));
    return texts.length === list.length
      ? {
          args: `<<<<${texts.map(getUnitsOf).join(", ")}>>>>`,
          answer: getPartsAnswer(object, method, [texts]),
        }
      : undefined;
  }
  if (name === "RelativeTimeFormat" && method === "formatToParts" && args.length === 2) {
    const value = getDecodedNumber(args[0]);
    const unit = getText(args[1]);
    return value !== undefined && unit !== undefined
      ? {
          args: `<<${value.key}, ${getUnitsOf(unit)}>>`,
          answer: getPartsAnswer(object, method, [value.value, unit]),
        }
      : undefined;
  }
  if (object instanceof Intl.DisplayNames && method === "of" && args.length === 1) {
    const code = getText(args[0]);
    return code === undefined
      ? undefined
      : { args: `<<${getUnitsOf(code)}>>`, answer: getAnswer(() => getValue(object.of(code))) };
  }
  if (name === "DurationFormat" && method === "formatToParts" && args.length === 1) {
    const duration = getDurationArgument(args[0]);
    return duration === undefined
      ? undefined
      : { args: `<<${duration.key}>>`, answer: getPartsAnswer(object, method, [duration.value]) };
  }
  if (object instanceof Intl.Segmenter && method === "segment" && args.length === 1) {
    const text = getText(args[0]);
    if (text === undefined) return undefined;
    return { args: `<<${getUnitsOf(text)}>>`, answer: getSegments(object, text) };
  }
  return undefined;
};

const getServiceAnswer = (
  name: string,
  config: readonly Decoded[],
  method: string,
  args: readonly Decoded[],
  isKey: (text: string) => boolean,
  timeZone: string,
) => {
  const requested = getList(config[0]).map(getText);
  if (requested.some((tag) => tag === undefined)) return undefined;
  const tags = requested.flatMap((tag) => (tag === undefined ? [] : [tag]));
  const units = tags.map(getUnitsOf).join(", ");
  const service = SERVICES.find((candidate) => candidate.name === name);
  if (service === undefined) return undefined;
  for (const bag of getConfigBags(name, config)) {
    const constructed = getConstructed(name, tags, bag);
    const read =
      constructed.kind === "object"
        ? RESOLVING.has(name)
          ? service.getConfig(bag, { ...constructed.object.resolvedOptions() })
          : getRead(service, bag)
        : name === "DurationFormat"
          ? service.getConfig(bag, {})
          : undefined;
    if (read === undefined) continue;
    const key = (methodArgs: string) =>
      `<<"${name}", <<<<${units}>>, ${read}>>, "${method}", ${methodArgs}>>`;
    if (constructed.kind === "error" && isKey(key("<<>>"))) {
      return { key: key("<<>>"), answer: method === "construct" ? constructed.error : undefined };
    }
    const found =
      constructed.kind === "object"
        ? getServiceMethod(name, constructed.object, method, args, timeZone)
        : undefined;
    if (found !== undefined && isKey(key(found.args)))
      return { key: key(found.args), answer: found.answer };
  }
  return undefined;
};

const getLocaleKeyAnswer = (config: readonly Decoded[], method: string) => {
  const tag = getText(config[0]);
  if (tag === undefined) return undefined;
  const bag = getBag(Object.keys(LOCALE_OPTIONS), getList(config[1]));
  const constructed = getLocaleConstruct(tag, bag);
  const answer =
    constructed.kind === "locale"
      ? getLocaleAnswer(constructed.locale, method)
      : method === "construct"
        ? constructed.error
        : undefined;
  return { key: `<<"Locale", ${getLocaleConfig(tag, bag)}, "${method}", <<>>>>`, answer };
};

const getDecodedAnswer = (
  key: readonly Decoded[],
  isKey: (text: string) => boolean,
  timeZone: string,
): { key: string; answer: string | undefined } | undefined => {
  const name = key[0];
  if (name === "currencyDigits") {
    const code = getText(key[1]);
    return code === undefined || !/^[A-Z]{3}$/.test(code)
      ? undefined
      : {
          key: `<<"currencyDigits", ${getUnitsOf(code)}>>`,
          answer: `[found |-> "digits", digits |-> ${new Intl.NumberFormat("en", { style: "currency", currency: code }).resolvedOptions().maximumFractionDigits}]`,
        };
  }
  const config = getList(key[1]);
  const method = key[2];
  const args = getList(key[3]);
  if (key.length !== 4 || typeof name !== "string" || typeof method !== "string") return undefined;
  if (name === "Locale") return getLocaleKeyAnswer(config, method);
  if (name === "String" && (method === "toLocaleLowerCase" || method === "toLocaleUpperCase")) {
    const tags = getList(config[0]).map(getText);
    const text = getText(args[0]);
    if (text === undefined || tags.length === 0 || tags.some((tag) => tag === undefined))
      return undefined;
    return {
      key: `<<"String", <<<<${tags.map((tag) => getUnitsOf(tag ?? "")).join(", ")}>>>>, "${method}", <<${getUnitsOf(text)}>>>>`,
      answer: getValue(Reflect.apply(Reflect.get(String.prototype, method), text, [tags])),
    };
  }
  if (name === "Date" && DATE_METHODS.includes(method) && timeZone === "UTC") {
    const service = SERVICES.find((candidate) => candidate.name === "DateTimeFormat");
    const tags = getList(config[0]).map(getText);
    const time = getDecodedNumber(args[0]);
    if (service === undefined || time === undefined || tags.some((tag) => tag === undefined))
      return undefined;
    const bag = getBag(Object.keys(service.options), getList(config[1]));
    const read = getRead(service, bag);
    return read === undefined
      ? undefined
      : {
          key: `<<"Date", <<<<${tags.map((tag) => getUnitsOf(tag ?? "")).join(", ")}>>, ${read}>>, "${method}", <<${time.key}>>>>`,
          answer: getAnswer(() =>
            getValue(
              Reflect.apply(Reflect.get(Date.prototype, method), new Date(time.value), [tags, bag]),
            ),
          ),
        };
  }
  if (name === "Intl" && method === "supportedValuesOf") {
    const asked = getText(args[0]);
    return asked === undefined
      ? undefined
      : {
          key: `<<"Intl", <<>>, "supportedValuesOf", <<${getUnitsOf(asked)}>>>>`,
          answer: getAnswer(() =>
            getArray(Reflect.apply(Reflect.get(Intl, "supportedValuesOf"), Intl, [asked])),
          ),
        };
  }
  return getServiceAnswer(name, config, method, args, isKey, timeZone);
};

const getSpacelessText = (text: string) => text.replaceAll(/\s/g, "");

export const getIntlAnswer = (key: Value, timeZone: string) => {
  const decoded = decode(key);
  const text = getSpacelessText(formatValue(key));
  const isKey = (made: string) => getSpacelessText(made) === text;
  const found = Array.isArray(decoded) ? getDecodedAnswer(decoded, isKey, timeZone) : undefined;
  return found !== undefined && isKey(found.key) ? found.answer : undefined;
};

const MAX_CURRENCY_DIGITS_CACHE = 2048;
const currencyDigitsCache = new Map<string, number>();

const getCurrencyDigits = (code: string): number => {
  const upper = code.toUpperCase();
  const cached = currencyDigitsCache.get(upper);
  if (cached !== undefined) return cached;
  const digits =
    new Intl.NumberFormat("en", { style: "currency", currency: upper }).resolvedOptions()
      .maximumFractionDigits ?? 2;
  if (currencyDigitsCache.size < MAX_CURRENCY_DIGITS_CACHE) {
    currencyDigitsCache.set(upper, digits);
  }
  return digits;
};

const MAX_SUPPORTED_LOCALE_CACHE = 512;
const unsupportedLocaleCache = new Map<string, boolean>();

interface CachedConstructedService {
  readonly kind: "object" | "error";
  readonly object?: object;
  readonly read?: string;
  readonly resolvedEntry?: string;
  readonly errorName?: string;
}

const MAX_CONSTRUCTED_SERVICE_CACHE = 512;
const constructedServiceCache = new Map<string, CachedConstructedService>();
const formatToPartsCache = new WeakMap<object, Map<string, string | undefined>>();

const getCachedFormatToParts = (format: RangeFormat, key: string, value: unknown) => {
  let cache = formatToPartsCache.get(format);
  if (cache === undefined) {
    cache = new Map();
    formatToPartsCache.set(format, cache);
  }
  if (cache.has(key)) return cache.get(key);
  const result = getParts(format.formatToParts(value));
  if (cache.size < 2048) cache.set(key, result);
  return result;
};

const getBagCacheKey = (bag: Record<string, unknown>): string => {
  const keys = Object.keys(bag);
  if (keys.length === 0) return "";
  let out = "";
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const v = bag[k];
    out += `${k}=${typeof v}:${String(v)}\0`;
  }
  return out;
};

export const getHostIntl = (
  sourceFiles:
    | readonly ts.SourceFile[]
    | (() => readonly ts.SourceFile[])
    | readonly IntlSourceInput[],
  words: ReadonlySet<string>,
  learned: readonly Value[],
  timeZone: string,
) => {
  const entries = new Map<string, string>();
  const services = SERVICES.filter((service) =>
    [service.name, ...service.callers].some((word) => words.has(word)),
  );
  const isNamed = [
    "Locale",
    "toLocaleLowerCase",
    "toLocaleUpperCase",
    "toLocaleDateString",
    "toLocaleTimeString",
  ].some((word) => words.has(word));
  const isLocaleRead = ["Intl", "toLocaleString", "localeCompare"].some((word) => words.has(word));
  const literals =
    services.length === 0 && !isNamed && !isLocaleRead
      ? getLiterals([])
      : typeof sourceFiles === "function"
        ? getLiterals(sourceFiles())
        : sourceFiles.length > 0 && "getSourceFile" in sourceFiles[0]
          ? getLiteralsFromInputs(sourceFiles as readonly IntlSourceInput[])
          : getLiterals(sourceFiles as readonly ts.SourceFile[]);
  const defaultLocales = new Map<string, Set<string>>();
  const hostTimeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  for (const service of services) {
    if (service.name === "NumberFormat") {
      for (const text of literals.strings) {
        if (!/^[A-Za-z]{3}$/.test(text)) continue;
        const upper = text.toUpperCase();
        const digits = getCurrencyDigits(upper);
        entries.set(
          `<<"currencyDigits", ${getUnitsOf(upper)}>>`,
          `[found |-> "digits", digits |-> ${digits}]`,
        );
      }
    }
    const configs = new Map<string, object>();
    const Constructor: LocaleConstructor = Reflect.get(Intl, service.name);
    const bags = getBags(service, literals);
    const isResolving = RESOLVING.has(service.name);
    const reads = bags.map((bag) => (isResolving ? undefined : getRead(service, bag)));
    const bagKeys = bags.map(getBagCacheKey);
    for (const locales of getLocaleCandidates(service, literals)) {
      const requested = getCanonical(locales);
      if (requested === undefined) continue;
      const units = requested.map(getUnitsOf).join(", ");
      const requestedKey = requested.join(",");
      // V8 resolves locales that neither matcher supports to its default, as it resolves none.
      if (requested.length > 0) {
        const supportKey = `${service.name}\0${requestedKey}`;
        let isUnsupported = unsupportedLocaleCache.get(supportKey);
        if (isUnsupported === undefined) {
          isUnsupported = ["best fit", "lookup"].every(
            (localeMatcher) =>
              Constructor.supportedLocalesOf(locales, { localeMatcher }).length === 0,
          );
          if (unsupportedLocaleCache.size < MAX_SUPPORTED_LOCALE_CACHE) {
            unsupportedLocaleCache.set(supportKey, isUnsupported);
          }
        }
        if (isUnsupported) {
          defaultLocales.set(
            service.name,
            (defaultLocales.get(service.name) ?? new Set()).add(`<<${units}>>`),
          );
          continue;
        }
      }
      for (const [position, bag] of bags.entries()) {
        if (
          !isResolving &&
          (reads[position] === undefined || configs.has(`<<<<${units}>>, ${reads[position]}>>`))
        ) {
          continue;
        }
        const constructKey = `${hostTimeZone}\0${service.name}\0${requestedKey}\0${bagKeys[position]}`;
        let cachedConstruct = constructedServiceCache.get(constructKey);
        if (cachedConstruct === undefined) {
          let object: LocaleInformation | undefined;
          let errorName: string | undefined;
          try {
            object = new Constructor(locales, bag);
          } catch (error) {
            errorName = error instanceof Error ? error.name : "Error";
          }
          if (object === undefined) {
            cachedConstruct = { kind: "error", errorName };
          } else {
            const resolved = { ...object.resolvedOptions() };
            const pairs = Object.entries(resolved).map((entry) => [
              entry[0],
              getJsTlaValue(entry[1]),
            ]);
            const read = pairs.some((pair) => pair[1] === undefined)
              ? undefined
              : isResolving
                ? service.getConfig(bag, resolved)
                : reads[position];
            cachedConstruct = {
              kind: "object",
              object,
              read,
              resolvedEntry:
                read === undefined
                  ? undefined
                  : `[found |-> "options", pairs |-> <<${pairs.map((entry) => `<<${getUnitsOf(String(entry[0]))}, ${entry[1]}>>`).join(", ")}>>]`,
            };
          }
          if (constructedServiceCache.size >= MAX_CONSTRUCTED_SERVICE_CACHE) {
            const oldest = constructedServiceCache.keys().next().value;
            if (oldest !== undefined) constructedServiceCache.delete(oldest);
          }
          constructedServiceCache.set(constructKey, cachedConstruct);
        }
        if (cachedConstruct.kind === "error") {
          if (service.name === "DurationFormat") {
            entries.set(
              `<<"${service.name}", <<<<${units}>>, ${service.getConfig(bag, {})}>>, "construct", <<>>>>`,
              `[found |-> "error", error |-> "${cachedConstruct.errorName ?? "Error"}"]`,
            );
          }
          continue;
        }
        const read = cachedConstruct.read;
        const resolvedEntry = cachedConstruct.resolvedEntry;
        const object = cachedConstruct.object;
        if (read === undefined || resolvedEntry === undefined || object === undefined) continue;
        const config = `<<<<${units}>>, ${read}>>`;
        if (configs.has(config)) continue;
        configs.set(config, object);
        if (service.name === "DurationFormat") {
          entries.set(
            `<<"${service.name}", ${config}, "construct", <<>>>>`,
            `[found |-> "value", value |-> True]`,
          );
        }
        entries.set(`<<"${service.name}", ${config}, "resolvedOptions", <<>>>>`, resolvedEntry);
      }
    }
    const isAnswering = service.name !== "DateTimeFormat" || hostTimeZone === "UTC";
    for (const [config, object] of isAnswering ? configs : []) {
      if (entries.size >= MOST_ENTRIES) break;
      const answers = service.getMethods(object, literals, words, MOST_ENTRIES - entries.size);
      if (answers === undefined || entries.size + answers.size > MOST_ENTRIES) continue;
      for (const [key, answer] of answers) {
        if (answer !== undefined) entries.set(`<<"${service.name}", ${config}, ${key}>>`, answer);
      }
    }
  }
  if (words.has("Locale")) {
    for (const [key, answer] of getLocaleEntries(literals)) entries.set(key, answer);
  }
  for (const method of ["toLocaleLowerCase", "toLocaleUpperCase"]) {
    if (!words.has(method)) continue;
    const named = getLocaleCandidates({ name: method, callers: [] }, literals);
    for (const locales of named) {
      const requested = getCanonical(locales);
      if (requested === undefined || requested.length === 0) continue;
      for (const text of [...literals.strings].filter((string) => string.length <= 200)) {
        if (entries.size > MOST_ENTRIES) break;
        const answer = getValue(
          Reflect.apply(Reflect.get(String.prototype, method), text, [locales]),
        );
        if (answer !== undefined && entries.size <= MOST_ENTRIES) {
          entries.set(
            `<<"String", <<<<${requested.map(getUnitsOf).join(", ")}>>>>, "${method}", <<${getUnitsOf(text)}>>>>`,
            answer,
          );
        }
      }
    }
  }
  for (const [key, answer] of getDateEntries(literals, words)) entries.set(key, answer);
  if (words.has("supportedValuesOf")) {
    for (const key of [
      "calendar",
      "collation",
      "currency",
      "numberingSystem",
      "timeZone",
      "unit",
    ]) {
      const answer = getArray(Reflect.apply(Reflect.get(Intl, "supportedValuesOf"), Intl, [key]));
      if (answer !== undefined) {
        entries.set(`<<"Intl", <<>>, "supportedValuesOf", <<${getUnitsOf(key)}>>>>`, answer);
      }
    }
  }
  if (words.has("toLocaleString") && literals.temporals.size > 0) {
    for (const [key, answer] of getTemporalEntries(literals)) entries.set(key, answer);
  }
  const learnedEntries = new Map(
    learned.map((key) => [
      formatValue(key),
      getIntlAnswer(key, timeZone) ?? `[found |-> "unknown"]`,
    ]),
  );
  const counts = new Map<string, number>();
  const count = (part: string) => counts.set(part, (counts.get(part) ?? 0) + 1);
  for (const [key, answer] of [...entries, ...learnedEntries]) {
    for (const tuple of key.match(REPEATED_TUPLE) ?? []) count(tuple);
    if (answer.length >= SHARED_LENGTH) count(answer);
  }
  const parts = new Map(
    [...counts]
      .filter((entry) => entry[1] > 1)
      .map((entry, index) => [entry[0], `IntlShared${index + 1}`] as const),
  );
  const getShared = (made: ReadonlyMap<string, string>) =>
    [...made].map(
      (entry) =>
        [
          entry[0].replace(REPEATED_TUPLE, (tuple) => parts.get(tuple) ?? tuple),
          parts.get(entry[1]) ?? entry[1],
        ] as const,
    );
  const getTables = (made: ReadonlyMap<string, string>, name: string) => {
    const shared = getShared(made);
    return Array.from({ length: Math.ceil(shared.length / TABLE_SIZE) }, (_value, index) => ({
      name: `${name}${index + 1}`,
      entries: shared.slice(index * TABLE_SIZE, (index + 1) * TABLE_SIZE),
    }));
  };
  const tables = getTables(entries, "IntlTable");
  const learnedTables = getTables(learnedEntries, "IntlLearned");
  const strings = new Set(
    [...entries.values()].flatMap((answer) =>
      [...answer.matchAll(/Str\(<<([\d, ]*)>>\)/g)].map((match) => parsePrintedUnits(match[1])),
    ),
  );
  const tableKey = defaultLocales.size === 0 ? "key" : "read";
  const definitions = [
    ...[...parts].map((entry) => ({
      name: entry[1],
      arity: 0,
      text: `${entry[1]} == ${entry[0]}`,
    })),
    ...[...tables, ...learnedTables].map((table) => ({
      name: table.name,
      arity: 0,
      text: `${table.name} ==\n  ${joinInHalves(
        table.entries.map((entry) => `(${entry[0]} :> ${entry[1]})`),
        (left, right) => `(${left}\n  @@ ${right})`,
      )}`,
    })),
    ...(defaultLocales.size === 0
      ? []
      : [
          {
            name: "IntlDefaultLocales",
            arity: 0,
            text: `IntlDefaultLocales ==\n  [${[...defaultLocales].map((entry) => `${entry[0]} |-> {${[...entry[1]].join(", ")}}`).join(",\n   ")}]`,
          },
        ]),
    {
      name: "HostIntl",
      arity: 1,
      text:
        tables.length + learnedTables.length === 0
          ? `HostIntl(key) == [found |-> "unknown"]`
          : `HostIntl(key) ==\n  ${defaultLocales.size === 0 ? "" : "LET read == IF Len(key) = 4 /\\ key[1] \\in DOMAIN IntlDefaultLocales /\\ key[2][1] \\in IntlDefaultLocales[key[1]]\n              THEN [key EXCEPT ![2][1] = <<>>]\n              ELSE key\n  IN "}CASE ${[...tables.map((table) => `${tableKey} \\in DOMAIN ${table.name} -> ${table.name}[${tableKey}]`), ...learnedTables.map((table) => `key \\in DOMAIN ${table.name} -> ${table.name}[key]`), `OTHER -> [found |-> "unknown"]`].join("\n    [] ")}`,
    },
  ];
  return { definitions, strings, literals: new Set([...literals.strings, ...literals.tags]) };
};
