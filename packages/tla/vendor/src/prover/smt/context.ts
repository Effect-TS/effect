import { formatName } from "./format";

interface LetScope {
  depth: number;
  names: number[];
}

const getLetNames = (tokens: string[], start: number) => {
  const names: number[] = [];
  let position = start;
  let depth = 0;
  do {
    const token = tokens[position];
    if (token === "(") {
      depth++;
      if (depth === 2) names.push(position + 1);
    } else if (token === ")") {
      depth--;
    }
    position++;
  } while (depth > 0);
  return { names, end: position - 1 };
};

export interface Identifier {
  base: string;
  salt: number;
  name: string;
}

const getSaltedName = (base: string, salt: number) => (salt === 0 ? base : `${base}_${salt}`);

export const createContext = () => {
  const salts = new Map<string, number>();
  const names = new Set<string>();
  const adjoin = (raw: string): Identifier => {
    const base = formatName(raw);
    let salt = (salts.get(base) ?? -1) + 1;
    let name = getSaltedName(base, salt);
    while (names.has(name)) {
      salt++;
      name = getSaltedName(base, salt);
    }
    return { base, salt, name };
  };
  const enter = (identifier: Identifier) => {
    const previous = salts.get(identifier.base);
    salts.set(identifier.base, identifier.salt);
    names.add(identifier.name);
    return () => {
      names.delete(identifier.name);
      if (previous === undefined) salts.delete(identifier.base);
      else salts.set(identifier.base, previous);
    };
  };
  return { names, salts, adjoin, enter };
};

const isWhitespaceCode = (code: number) =>
  code === 32 || code === 9 || code === 10 || code === 13 || code === 12 || code === 11;

const stripSuffix = (raw: string): string => {
  const hash = raw.lastIndexOf("#");
  if (hash === -1 || hash === raw.length - 1) return raw;
  for (let i = hash + 1; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (c < 48 || c > 57) return raw;
  }
  let end = hash;
  const colon = raw.lastIndexOf(":", hash - 1);
  if (colon !== -1 && colon < hash - 1) {
    let isAllWord = true;
    for (let i = colon + 1; i < hash; i++) {
      const c = raw.charCodeAt(i);
      if (!((c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95)) {
        isAllWord = false;
        break;
      }
    }
    if (isAllWord) end = colon;
  }
  return raw.slice(0, end);
};

export const createPrinter = (declared: Map<string, Identifier>) => {
  const context = createContext();
  const names = context.names;
  const salts = context.salts;
  const tokTexts: string[] = [];
  const tokStarts: number[] = [];
  const tokEnds: number[] = [];
  const scopeDepths: number[] = [];
  const scopeExitStarts: number[] = [];
  const exitNames: string[] = [];
  const exitBases: string[] = [];
  const exitPrevSalts: (number | undefined)[] = [];
  const exitStacks: string[][] = [];

  return (line: string) => {
    if (line.startsWith("(declare-fun ")) {
      let end = 13;
      const len = line.length;
      while (end < len && !isWhitespaceCode(line.charCodeAt(end))) end++;
      if (end > 13) {
        const declaration = line.slice(13, end);
        const identifier = declared.get(declaration);
        if (identifier) {
          salts.set(identifier.base, identifier.salt);
          names.add(identifier.name);
        } else {
          names.add(declaration);
        }
        return line;
      }
    }
    if (!line.includes("forall") && !line.includes("exists") && !line.includes("let")) {
      return line;
    }
    tokTexts.length = 0;
    tokStarts.length = 0;
    tokEnds.length = 0;
    const len = line.length;
    let i = 0;
    while (i < len) {
      const c = line.charCodeAt(i);
      if (isWhitespaceCode(c)) {
        i++;
        continue;
      }
      if (c === 40) {
        tokTexts.push("(");
        tokStarts.push(i);
        tokEnds.push(++i);
        continue;
      }
      if (c === 41) {
        tokTexts.push(")");
        tokStarts.push(i);
        tokEnds.push(++i);
        continue;
      }
      if (c === 124) {
        const start = i;
        const close = line.indexOf("|", i + 1);
        if (close !== -1) {
          i = close + 1;
          tokTexts.push(line.slice(start, i));
          tokStarts.push(start);
          tokEnds.push(i);
          continue;
        }
        i++;
        continue;
      }
      const start = i++;
      while (i < len) {
        const ch = line.charCodeAt(i);
        if (isWhitespaceCode(ch) || ch === 40 || ch === 41 || ch === 124) break;
        i++;
      }
      tokTexts.push(line.slice(start, i));
      tokStarts.push(start);
      tokEnds.push(i);
    }

    const tokCount = tokTexts.length;
    const replacements = new Map<number, string>();
    const renames = new Map<string, string[]>();
    scopeDepths.length = 0;
    scopeExitStarts.length = 0;
    exitNames.length = 0;
    exitBases.length = 0;
    exitPrevSalts.length = 0;
    exitStacks.length = 0;
    let lets: Map<number, LetScope> | undefined;

    const bindName = (index: number) => {
      const raw = tokTexts[index];
      const identifier = context.adjoin(stripSuffix(raw));
      let stack = renames.get(raw);
      if (stack === undefined) {
        stack = [identifier.name];
        renames.set(raw, stack);
      } else {
        stack.push(identifier.name);
      }
      const prevSalt = salts.get(identifier.base);
      salts.set(identifier.base, identifier.salt);
      names.add(identifier.name);
      exitNames.push(identifier.name);
      exitBases.push(identifier.base);
      exitPrevSalts.push(prevSalt);
      exitStacks.push(stack);
      replacements.set(index, identifier.name);
    };

    let position = 0;
    let depth = 0;
    while (position < tokCount) {
      const token = tokTexts[position];
      if (token === "(") {
        const nextTok = tokTexts[position + 1];
        if (nextTok === "let") {
          const found = getLetNames(tokTexts, position + 2);
          if (lets === undefined) lets = new Map();
          lets.set(found.end, { depth: depth + 1, names: found.names });
        } else if (
          (nextTok === "forall" || nextTok === "exists") &&
          tokTexts[position + 2] === "("
        ) {
          depth++;
          scopeDepths.push(depth);
          scopeExitStarts.push(exitNames.length);
          position += 3;
          while (tokTexts[position] === "(") {
            bindName(position + 1);
            position += 4;
          }
          position++;
          continue;
        }
        depth++;
      } else if (token === ")") {
        const topIdx = scopeDepths.length - 1;
        if (topIdx >= 0 && scopeDepths[topIdx] === depth) {
          scopeDepths.pop();
          const exitStart = scopeExitStarts.pop() ?? 0;
          for (let e = exitNames.length - 1; e >= exitStart; e--) {
            exitStacks[e].pop();
            names.delete(exitNames[e]);
            const prev = exitPrevSalts[e];
            if (prev === undefined) salts.delete(exitBases[e]);
            else salts.set(exitBases[e], prev);
          }
          exitNames.length = exitStart;
          exitBases.length = exitStart;
          exitPrevSalts.length = exitStart;
          exitStacks.length = exitStart;
        }
        depth--;
      } else {
        const renameStack = renames.get(token);
        if (renameStack !== undefined && renameStack.length > 0) {
          replacements.set(position, renameStack[renameStack.length - 1]);
        }
      }
      if (lets !== undefined) {
        const letScope = lets.get(position);
        if (letScope !== undefined) {
          scopeDepths.push(letScope.depth);
          scopeExitStarts.push(exitNames.length);
          for (let idx = letScope.names.length - 1; idx >= 0; idx--) {
            bindName(letScope.names[idx]);
          }
        }
      }
      position++;
    }
    if (replacements.size === 0) return line;
    let out = "";
    let lastEnd = 0;
    for (let idx = 0; idx < tokCount; idx++) {
      const rep = replacements.get(idx);
      if (rep !== undefined) {
        out += line.slice(lastEnd, tokStarts[idx]) + rep;
        lastEnd = tokEnds[idx];
      }
    }
    return out + line.slice(lastEnd);
  };
};
