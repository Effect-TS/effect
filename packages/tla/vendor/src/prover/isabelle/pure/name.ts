const explodeSymbols = (text: string): string[] => text.match(/\\<\^?[A-Za-z0-9_']*>|[^]/gu) ?? [];

const isRawSymbolic = (symbol: string) => symbol.startsWith("\\<") && !symbol.startsWith("\\<^");

const isQuasi = (symbol: string) => symbol === "_" || symbol === "'";

const isSymbolicEnd = (reversed: readonly string[]): boolean => {
  if (reversed.length === 0) return false;
  if (reversed.length > 1 && reversed[1] === "\\<^sub>") return true;
  if (reversed[0] === "'") return isSymbolicEnd(reversed.slice(1));
  return isRawSymbolic(reversed[0]);
};

const isPlainAscii = (text: string): boolean => {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code >= 128 || code === 92) return false;
  }
  return true;
};

export const bumpInit = (text: string) => {
  if (isPlainAscii(text)) return `${text}a`;
  return isSymbolicEnd(explodeSymbols(text).reverse()) ? `${text}'` : `${text}a`;
};

export const bumpString = (text: string) => {
  if (isPlainAscii(text)) {
    let suffixStart = text.length;
    while (suffixStart > 0) {
      const code = text.charCodeAt(suffixStart - 1);
      if (code !== 95 && code !== 39) break;
      suffixStart -= 1;
    }
    const suffix = suffixStart === text.length ? "" : text.slice(suffixStart);
    if (suffixStart === 0) return `a${suffix}`;
    let pos = suffixStart - 1;
    let trailingA = "";
    while (pos >= 0 && text.charCodeAt(pos) === 122) {
      trailingA += "a";
      pos -= 1;
    }
    if (pos < 0) return `a${trailingA}${suffix}`;
    const code = text.charCodeAt(pos);
    if (code >= 97 && code < 122) {
      return `${text.slice(0, pos)}${String.fromCharCode(code + 1)}${trailingA}${suffix}`;
    }
    return `${text.slice(0, pos + 1)}a${trailingA}${suffix}`;
  }
  const symbols = explodeSymbols(text);
  let suffixStart = symbols.length;
  while (suffixStart > 0 && isQuasi(symbols[suffixStart - 1])) suffixStart -= 1;
  const reversed = symbols.slice(0, suffixStart).reverse();
  const bump = (rest: readonly string[]): string[] => {
    if (rest.length === 0) return ["a"];
    if (rest[0] === "z") return ["a", ...bump(rest.slice(1))];
    const code = rest[0].length === 1 ? rest[0].charCodeAt(0) : -1;
    return code >= 97 && code < 122
      ? [String.fromCharCode(code + 1), ...rest.slice(1)]
      : ["a", ...rest];
  };
  const bumped = isSymbolicEnd(reversed) ? ["'", ...reversed] : bump(reversed);
  return [...bumped.reverse(), ...symbols.slice(suffixStart)].join("");
};

const cleanIndex = (name: string): [string, number] => {
  let end = name.length;
  while (end > 0 && name.charCodeAt(end - 1) === 95) end -= 1;
  return end === name.length ? [name, 0] : [name.slice(0, end), name.length - end];
};

export const cleanName = (name: string) => {
  let end = name.length;
  while (end > 0 && name.charCodeAt(end - 1) === 95) end -= 1;
  return end === name.length ? name : name.slice(0, end);
};

export type NameContext = ReadonlyMap<string, string | undefined>;

export const declareName = (name: string, context: NameContext): NameContext => {
  const clean = cleanName(name);
  if (context.has(clean)) return context;
  return new Map(context).set(clean, undefined);
};

export const emptyNameContext: NameContext = new Map([
  ["", undefined],
  ["'", undefined],
]);

export const makeNameContext = (names: readonly string[]): NameContext => {
  if (names.length === 0) return emptyNameContext;
  const context = new Map<string, string | undefined>([
    ["", undefined],
    ["'", undefined],
  ]);
  for (let index = 0; index < names.length; index += 1) {
    const clean = cleanName(names[index]);
    if (!context.has(clean)) context.set(clean, undefined);
  }
  return context;
};

export const variantName = (name: string, context: NameContext): [string, NameContext] => {
  const [base, count] = cleanIndex(name);
  if (!context.has(base)) return [base + "_".repeat(count), declareName(base, context)];
  const initial = bumpInit(base);
  let current = initial;
  while (context.has(current)) current = bumpString(context.get(current) ?? current);
  const cleanInitial = cleanName(initial);
  const cleanCurrent = cleanName(current);
  const next = new Map(context);
  if (cleanInitial !== cleanCurrent) next.set(cleanInitial, cleanCurrent);
  if (!next.has(cleanCurrent)) next.set(cleanCurrent, undefined);
  return [current + "_".repeat(count), next];
};

export const variantList = (used: readonly string[], names: readonly string[]): string[] => {
  const context = new Map<string, string | undefined>([
    ["", undefined],
    ["'", undefined],
  ]);
  for (let index = 0; index < used.length; index += 1) {
    const clean = cleanName(used[index]);
    if (!context.has(clean)) context.set(clean, undefined);
  }
  const result: string[] = [];
  for (let index = 0; index < names.length; index += 1) {
    const [base, count] = cleanIndex(names[index]);
    if (!context.has(base)) {
      context.set(base, undefined);
      result.push(count === 0 ? base : base + "_".repeat(count));
    } else {
      const initial = bumpInit(base);
      let current = initial;
      while (context.has(current)) current = bumpString(context.get(current) ?? current);
      const cleanInitial = cleanName(initial);
      const cleanCurrent = cleanName(current);
      if (cleanInitial !== cleanCurrent) context.set(cleanInitial, cleanCurrent);
      if (!context.has(cleanCurrent)) context.set(cleanCurrent, undefined);
      result.push(count === 0 ? current : current + "_".repeat(count));
    }
  }
  return result;
};

export const isBoundName = (name: string) => name.length > 0 && name.charCodeAt(0) === 58;

const BOUND_NAMES: readonly string[] = Array.from(
  { length: 256 },
  (_value, index) => `:${String(index).padStart(3, "0")}`,
);

export const boundName = (index: number) =>
  index >= 0 && index < 256 ? BOUND_NAMES[index] : `:${String(index).padStart(3, "0")}`;
