import ts from "@typescript/typescript6";
import { resolveImport } from "../common-js";
import { isTypeReference, skipCasts } from "../context";
import type { ProgramSystem } from "../system";
import {
  apply,
  codeUnits,
  type CodeNode,
  defineOperator,
  numeral,
  parenthesized,
  recordOf,
  setOf,
  string,
} from "./code-store";
import type { CodeDefinition } from "./code-tree";
import {
  areModuleUnitsEnabled,
  hashString,
  loadCachedDomTablesJson,
  saveCachedDomTablesJson,
  UNIT_FORMAT_VERSION,
} from "./module-unit";

export interface ReactProject {
  isReactJsx: boolean;
  isMountable: boolean;
}

export const DOM_MODULE = "tla-ts:dom";

export const DRIVER = {
  render: "$tlaTsRender",
  renderHook: "$tlaTsRenderHook",
  mount: "$tlaTsMount",
  events: "$tlaTsEvents",
  fire: "$tlaTsFire",
  view: "$tlaTsView",
  timed: "$tlaTsTimed",
};

const NAMESPACES = [
  {
    uri: "http://www.w3.org/1999/xhtml",
    element: "HTMLElement",
    tagMaps: ["HTMLElementTagNameMap", "HTMLElementDeprecatedTagNameMap"],
  },
  { uri: "http://www.w3.org/2000/svg", element: "SVGElement", tagMaps: ["SVGElementTagNameMap"] },
  {
    uri: "http://www.w3.org/1998/Math/MathML",
    element: "MathMLElement",
    tagMaps: ["MathMLElementTagNameMap"],
  },
];

export interface DomTables {
  readonly kinds: ReadonlyMap<string, ReadonlySet<string>>;
  readonly members: ReadonlyMap<string, ReadonlySet<string>>;
  readonly optional: ReadonlySet<string>;
  readonly initials: readonly number[];
}

const isDomIdentStart = (code: number) =>
  (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 36;

const isDomIdentPart = (code: number) => isDomIdentStart(code) || (code >= 48 && code <= 57);

const skipDomTrivia = (text: string, position: number, limit: number): number => {
  let index = position;
  while (index < limit) {
    const code = text.charCodeAt(index);
    if (code === 32 || code === 9 || code === 10 || code === 13 || code === 0xfeff) {
      index++;
      continue;
    }
    if (code === 47 && index + 1 < limit) {
      const next = text.charCodeAt(index + 1);
      if (next === 47) {
        const newline = text.indexOf("\n", index + 2);
        index = newline === -1 || newline >= limit ? limit : newline + 1;
        continue;
      }
      if (next === 42) {
        const close = text.indexOf("*/", index + 2);
        index = close === -1 || close + 2 > limit ? limit : close + 2;
        continue;
      }
    }
    break;
  }
  return index;
};

const skipDomBalanced = (
  text: string,
  position: number,
  limit: number,
  open: number,
  close: number,
): number => {
  let depth = 1;
  let index = position + 1;
  while (index < limit && depth > 0) {
    const code = text.charCodeAt(index);
    if (code === open) {
      depth++;
      index++;
    } else if (code === close) {
      depth--;
      index++;
    } else if (code === 34 || code === 39 || code === 96) {
      index++;
      while (index < limit && text.charCodeAt(index) !== code) {
        if (text.charCodeAt(index) === 92) index++;
        index++;
      }
      index++;
    } else if (code === 47 && index + 1 < limit) {
      const next = text.charCodeAt(index + 1);
      if (next === 47) {
        const newline = text.indexOf("\n", index + 2);
        index = newline === -1 || newline >= limit ? limit : newline + 1;
      } else if (next === 42) {
        const end = text.indexOf("*/", index + 2);
        index = end === -1 || end + 2 > limit ? limit : end + 2;
      } else {
        index++;
      }
    } else {
      index++;
    }
  }
  return index;
};

const readDomIdentEnd = (text: string, position: number, limit: number): number => {
  let index = position;
  if (index < limit && isDomIdentStart(text.charCodeAt(index))) {
    index++;
    while (index < limit && isDomIdentPart(text.charCodeAt(index))) index++;
  }
  return index;
};

const skipDomStatement = (
  text: string,
  position: number,
  limit: number,
  shouldStopAtBrace: boolean,
): number => {
  let index = position;
  while (index < limit) {
    const code = text.charCodeAt(index);
    if (code === 59) return index + 1;
    if (code === 123) {
      index = skipDomBalanced(text, index, limit, 123, 125);
      if (shouldStopAtBrace) return index;
    } else if (code === 40) {
      index = skipDomBalanced(text, index, limit, 40, 41);
    } else if (code === 91) {
      index = skipDomBalanced(text, index, limit, 91, 93);
    } else if (code === 34 || code === 39 || code === 96) {
      index++;
      while (index < limit && text.charCodeAt(index) !== code) {
        if (text.charCodeAt(index) === 92) index++;
        index++;
      }
      index++;
    } else if (code === 47 && index + 1 < limit) {
      const next = text.charCodeAt(index + 1);
      if (next === 47) {
        const newline = text.indexOf("\n", index + 2);
        index = newline === -1 || newline >= limit ? limit : newline + 1;
      } else if (next === 42) {
        const end = text.indexOf("*/", index + 2);
        index = end === -1 || end + 2 > limit ? limit : end + 2;
      } else {
        index++;
      }
    } else {
      index++;
    }
  }
  return index;
};

interface SerializedDomTables {
  kinds: [string, string[]][];
  members: [string, string[]][];
  optional: string[];
  initials: number[];
}

export const getDomTablesFromText = (text: string): DomTables => {
  let domCacheKey: string | undefined;
  if (areModuleUnitsEnabled() && text.length >= 4096) {
    domCacheKey = hashString(`dom\0${UNIT_FORMAT_VERSION}\0${text}`);
    const cached = loadCachedDomTablesJson(domCacheKey);
    if (cached !== undefined) {
      try {
        const parsed = JSON.parse(cached) as SerializedDomTables;
        return {
          kinds: new Map(parsed.kinds.map(([k, v]) => [k, new Set(v)])),
          members: new Map(parsed.members.map(([k, v]) => [k, new Set(v)])),
          optional: new Set(parsed.optional),
          initials: parsed.initials,
        };
      } catch {
        // Recompute on corrupt cache file.
      }
    }
  }
  const length = text.length;
  const bodySpans = new Map<string, number[]>();
  const heritage = new Map<string, string[]>();
  const globals = new Set<string>();
  let position = 0;
  while (position < length) {
    position = skipDomTrivia(text, position, length);
    if (position >= length) break;
    const code = text.charCodeAt(position);
    if (code === 59) {
      position++;
      continue;
    }
    if (!isDomIdentStart(code)) {
      if (code === 123) {
        position = skipDomBalanced(text, position, length, 123, 125);
        continue;
      }
      position++;
      continue;
    }
    let end = readDomIdentEnd(text, position, length);
    let word = text.slice(position, end);
    position = end;
    while (
      word === "declare" ||
      word === "export" ||
      word === "abstract" ||
      word === "async" ||
      word === "default"
    ) {
      position = skipDomTrivia(text, position, length);
      end = readDomIdentEnd(text, position, length);
      word = text.slice(position, end);
      position = end;
    }
    if (word === "interface") {
      position = skipDomTrivia(text, position, length);
      end = readDomIdentEnd(text, position, length);
      const interfaceName = text.slice(position, end);
      position = skipDomTrivia(text, end, length);
      if (position < length && text.charCodeAt(position) === 60) {
        position = skipDomBalanced(text, position, length, 60, 62);
        position = skipDomTrivia(text, position, length);
      }
      if (position < length && isDomIdentStart(text.charCodeAt(position))) {
        const keywordEnd = readDomIdentEnd(text, position, length);
        if (text.slice(position, keywordEnd) === "extends") {
          position = skipDomTrivia(text, keywordEnd, length);
          let parents = heritage.get(interfaceName);
          for (;;) {
            const parentEnd = readDomIdentEnd(text, position, length);
            const parentName = text.slice(position, parentEnd);
            position = skipDomTrivia(text, parentEnd, length);
            let isQualified = false;
            while (position < length && text.charCodeAt(position) === 46) {
              isQualified = true;
              position = skipDomTrivia(text, position + 1, length);
              position = skipDomTrivia(text, readDomIdentEnd(text, position, length), length);
            }
            if (!isQualified && parentName.length > 0) {
              if (parents === undefined) {
                parents = [];
                heritage.set(interfaceName, parents);
              }
              parents.push(parentName);
            }
            if (position < length && text.charCodeAt(position) === 60) {
              position = skipDomBalanced(text, position, length, 60, 62);
              position = skipDomTrivia(text, position, length);
            }
            if (position < length && text.charCodeAt(position) === 44) {
              position = skipDomTrivia(text, position + 1, length);
              continue;
            }
            break;
          }
        }
      }
      if (position < length && text.charCodeAt(position) === 123) {
        const bodyStart = position + 1;
        position = skipDomBalanced(text, position, length, 123, 125);
        const bodyEnd = position - 1;
        let spans = bodySpans.get(interfaceName);
        if (spans === undefined) {
          spans = [];
          bodySpans.set(interfaceName, spans);
        }
        spans.push(bodyStart, bodyEnd);
      }
    } else if (word === "var" || word === "let" || word === "const") {
      for (;;) {
        position = skipDomTrivia(text, position, length);
        end = readDomIdentEnd(text, position, length);
        if (end > position) {
          globals.add(text.slice(position, end));
          position = end;
        }
        let hasMore = false;
        while (position < length) {
          const scanCode = text.charCodeAt(position);
          if (scanCode === 59) {
            position++;
            break;
          }
          if (scanCode === 44) {
            position++;
            hasMore = true;
            break;
          }
          if (scanCode === 123) position = skipDomBalanced(text, position, length, 123, 125);
          else if (scanCode === 40) position = skipDomBalanced(text, position, length, 40, 41);
          else if (scanCode === 91) position = skipDomBalanced(text, position, length, 91, 93);
          else if (scanCode === 60) position = skipDomBalanced(text, position, length, 60, 62);
          else if (scanCode === 34 || scanCode === 39 || scanCode === 96) {
            position++;
            while (position < length && text.charCodeAt(position) !== scanCode) {
              if (text.charCodeAt(position) === 92) position++;
              position++;
            }
            position++;
          } else if (scanCode === 47 && position + 1 < length) {
            const next = text.charCodeAt(position + 1);
            if (next === 47) {
              const newline = text.indexOf("\n", position + 2);
              position = newline === -1 ? length : newline + 1;
            } else if (next === 42) {
              const commentEnd = text.indexOf("*/", position + 2);
              position = commentEnd === -1 ? length : commentEnd + 2;
            } else {
              position++;
            }
          } else {
            position++;
          }
        }
        if (!hasMore) break;
      }
    } else if (word === "function") {
      position = skipDomTrivia(text, position, length);
      end = readDomIdentEnd(text, position, length);
      if (end > position) {
        globals.add(text.slice(position, end));
        position = end;
      }
      position = skipDomStatement(text, position, length, true);
    } else {
      const shouldStopAtBrace =
        word === "namespace" || word === "module" || word === "class" || word === "enum";
      position = skipDomStatement(text, position, length, shouldStopAtBrace);
    }
  }

  let hasEscapedString = false;
  const scanInterfaceMembers = (
    name: string,
    onMember: (
      memberName: string,
      isStringName: boolean,
      isOptional: boolean,
      afterPos: number,
      limit: number,
    ) => void,
  ) => {
    const spans = bodySpans.get(name);
    if (spans === undefined) return;
    for (let spanIndex = 0; spanIndex < spans.length; spanIndex += 2) {
      let cursor = spans[spanIndex];
      const limit = spans[spanIndex + 1];
      while (cursor < limit) {
        cursor = skipDomTrivia(text, cursor, limit);
        if (cursor >= limit) break;
        const memberCode = text.charCodeAt(cursor);
        if (memberCode === 59) {
          cursor++;
          continue;
        }
        let memberName: string | undefined;
        let isStringName = false;
        if (memberCode === 34 || memberCode === 39) {
          const start = cursor + 1;
          cursor++;
          while (cursor < limit && text.charCodeAt(cursor) !== memberCode) {
            if (text.charCodeAt(cursor) === 92) {
              hasEscapedString = true;
              return;
            }
            cursor++;
          }
          memberName = text.slice(start, cursor);
          isStringName = true;
          cursor = skipDomTrivia(text, cursor + 1, limit);
        } else if (isDomIdentStart(memberCode)) {
          let wordEnd = readDomIdentEnd(text, cursor, limit);
          const word = text.slice(cursor, wordEnd);
          cursor = skipDomTrivia(text, wordEnd, limit);
          if ((word === "readonly" || word === "get" || word === "set") && cursor < limit) {
            const nextCode = text.charCodeAt(cursor);
            if (isDomIdentStart(nextCode)) {
              wordEnd = readDomIdentEnd(text, cursor, limit);
              memberName = text.slice(cursor, wordEnd);
              cursor = skipDomTrivia(text, wordEnd, limit);
            } else if (nextCode === 34 || nextCode === 39) {
              const start = cursor + 1;
              cursor++;
              while (cursor < limit && text.charCodeAt(cursor) !== nextCode) {
                if (text.charCodeAt(cursor) === 92) {
                  hasEscapedString = true;
                  return;
                }
                cursor++;
              }
              memberName = text.slice(start, cursor);
              isStringName = true;
              cursor = skipDomTrivia(text, cursor + 1, limit);
            } else if (nextCode !== 91) {
              memberName = word;
            }
          } else if (!(
            word === "new" &&
            cursor < limit &&
            (text.charCodeAt(cursor) === 40 || text.charCodeAt(cursor) === 60)
          )) {
            memberName = word;
          }
        }
        if (memberName !== undefined) {
          let isOptional = false;
          if (cursor < limit && text.charCodeAt(cursor) === 63) {
            isOptional = true;
            cursor = skipDomTrivia(text, cursor + 1, limit);
          }
          onMember(memberName, isStringName, isOptional, cursor, limit);
        }
        cursor = skipDomStatement(text, cursor, limit, false);
      }
    }
  };

  const ancestorsByInterface = new Map<string, Set<string>>();
  const getAncestors = (name: string): Set<string> => {
    const known = ancestorsByInterface.get(name);
    if (known !== undefined) return known;
    const found = new Set<string>();
    const pending = [name];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      if (found.has(next)) continue;
      const resolved = ancestorsByInterface.get(next);
      if (resolved !== undefined) {
        for (const item of resolved) found.add(item);
        continue;
      }
      found.add(next);
      const parents = heritage.get(next);
      if (parents === undefined) continue;
      for (let parentIndex = 0; parentIndex < parents.length; parentIndex++) {
        pending.push(parents[parentIndex]);
      }
    }
    ancestorsByInterface.set(name, found);
    return found;
  };

  const nodeKinds = new Map<string, Set<string>>([
    ["#text", getAncestors("Text")],
    ["#comment", getAncestors("Comment")],
    ["#document", getAncestors("Document")],
    ["", getAncestors("Element")],
  ]);
  for (let nsIndex = 0; nsIndex < NAMESPACES.length; nsIndex++) {
    const namespace = NAMESPACES[nsIndex];
    nodeKinds.set(namespace.uri, getAncestors(namespace.element));
    const tagTypes = new Map<string, string>();
    for (let tmIndex = 0; tmIndex < namespace.tagMaps.length; tmIndex++) {
      scanInterfaceMembers(
        namespace.tagMaps[tmIndex],
        (memberName, isStringName, _isOptional, afterPos, limit) => {
          if (isStringName && afterPos < limit && text.charCodeAt(afterPos) === 58) {
            let typePos = skipDomTrivia(text, afterPos + 1, limit);
            if (typePos < limit && isDomIdentStart(text.charCodeAt(typePos))) {
              const typeEnd = readDomIdentEnd(text, typePos, limit);
              const typeName = text.slice(typePos, typeEnd);
              typePos = skipDomTrivia(text, typeEnd, limit);
              if (typePos >= limit || text.charCodeAt(typePos) === 59) {
                tagTypes.set(memberName, typeName);
              }
            }
          }
        },
      );
    }
    const prefix = `${namespace.uri} `;
    for (const [tagName, typeName] of tagTypes) {
      nodeKinds.set(prefix + tagName, getAncestors(typeName));
    }
  }
  const allNodeOwners = new Set<string>();
  for (const names of nodeKinds.values()) {
    for (const name of names) allNodeOwners.add(name);
  }
  const windowOwners = new Set<string>(getAncestors("Window"));
  windowOwners.add("window");
  const kinds = new Map<string, Set<string>>(nodeKinds);
  kinds.set("#node", allNodeOwners);
  kinds.set("window", windowOwners);
  kinds.set("Event", getAncestors("Event"));
  kinds.set("ErrorEvent", getAncestors("ErrorEvent"));
  const ownerSet = new Set<string>();
  for (const names of kinds.values()) {
    for (const name of names) ownerSet.add(name);
  }
  const members = new Map<string, Set<string>>();
  const optional = new Set<string>();
  const seenAscii = new Uint32Array(4);
  const initials: number[] = [];
  const addInitial = (code: number) => {
    if (code < 128) {
      const word = code >>> 5;
      const bit = 1 << (code & 31);
      if ((seenAscii[word] & bit) === 0) {
        seenAscii[word] |= bit;
        initials.push(code);
      }
      return;
    }
    if (!initials.includes(code)) initials.push(code);
  };
  for (const owner of ownerSet) {
    if (owner === "window") {
      members.set(owner, globals);
      for (const name of globals) addInitial(name.charCodeAt(0));
      continue;
    }
    const memberNames = new Set<string>();
    scanInterfaceMembers(owner, (memberName, _isStringName, isOptional) => {
      memberNames.add(memberName);
      addInitial(memberName.charCodeAt(0));
      if (isOptional) optional.add(memberName);
    });
    members.set(owner, memberNames);
  }
  const result: DomTables = hasEscapedString
    ? getDomTables(
        ts.createSourceFile(
          "lib.dom.d.ts",
          text,
          {
            languageVersion: ts.ScriptTarget.ESNext,
            jsDocParsingMode: ts.JSDocParsingMode.ParseNone,
          },
          true,
        ),
      )
    : { kinds, members, optional, initials };
  if (domCacheKey !== undefined) {
    const serialized: SerializedDomTables = {
      kinds: [...result.kinds.entries()].map(([k, v]) => [k, [...v]]),
      members: [...result.members.entries()].map(([k, v]) => [k, [...v]]),
      optional: [...result.optional],
      initials: [...result.initials],
    };
    saveCachedDomTablesJson(domCacheKey, JSON.stringify(serialized));
  }
  return result;
};

export const getDomTables = (declarations: ts.SourceFile): DomTables => {
  const interfaces = new Map<string, ts.InterfaceDeclaration[]>();
  const globals = new Set<string>();
  for (let index = 0; index < declarations.statements.length; index++) {
    const statement = declarations.statements[index];
    if (ts.isInterfaceDeclaration(statement)) {
      const name = statement.name.text;
      const list = interfaces.get(name);
      if (list === undefined) interfaces.set(name, [statement]);
      else list.push(statement);
    } else if (ts.isVariableStatement(statement)) {
      const decls = statement.declarationList.declarations;
      for (let declIndex = 0; declIndex < decls.length; declIndex++) {
        const name = decls[declIndex].name;
        if (ts.isIdentifier(name)) globals.add(name.text);
      }
    } else if (ts.isFunctionDeclaration(statement) && statement.name !== undefined) {
      globals.add(statement.name.text);
    }
  }
  const heritage = new Map<string, string[]>();
  for (const [name, decls] of interfaces) {
    const parents: string[] = [];
    for (let declIndex = 0; declIndex < decls.length; declIndex++) {
      const clauses = decls[declIndex].heritageClauses;
      if (clauses === undefined) continue;
      for (let clauseIndex = 0; clauseIndex < clauses.length; clauseIndex++) {
        const types = clauses[clauseIndex].types;
        for (let typeIndex = 0; typeIndex < types.length; typeIndex++) {
          const expression = types[typeIndex].expression;
          if (ts.isIdentifier(expression)) parents.push(expression.text);
        }
      }
    }
    if (parents.length > 0) heritage.set(name, parents);
  }
  const ancestorsByInterface = new Map<string, Set<string>>();
  const getAncestors = (name: string): Set<string> => {
    const known = ancestorsByInterface.get(name);
    if (known !== undefined) return known;
    const found = new Set<string>();
    const pending = [name];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      if (found.has(next)) continue;
      const resolved = ancestorsByInterface.get(next);
      if (resolved !== undefined) {
        for (const item of resolved) found.add(item);
        continue;
      }
      found.add(next);
      const parents = heritage.get(next);
      if (parents === undefined) continue;
      for (let parentIndex = 0; parentIndex < parents.length; parentIndex++) {
        pending.push(parents[parentIndex]);
      }
    }
    ancestorsByInterface.set(name, found);
    return found;
  };
  const nodeKinds = new Map<string, Set<string>>([
    ["#text", getAncestors("Text")],
    ["#comment", getAncestors("Comment")],
    ["#document", getAncestors("Document")],
    ["", getAncestors("Element")],
  ]);
  for (let nsIndex = 0; nsIndex < NAMESPACES.length; nsIndex++) {
    const namespace = NAMESPACES[nsIndex];
    nodeKinds.set(namespace.uri, getAncestors(namespace.element));
    const tagTypes = new Map<string, string>();
    for (let tmIndex = 0; tmIndex < namespace.tagMaps.length; tmIndex++) {
      const decls = interfaces.get(namespace.tagMaps[tmIndex]);
      if (decls === undefined) continue;
      for (let dIndex = 0; dIndex < decls.length; dIndex++) {
        const members = decls[dIndex].members;
        for (let mIndex = 0; mIndex < members.length; mIndex++) {
          const member = members[mIndex];
          if (
            ts.isPropertySignature(member) &&
            ts.isStringLiteral(member.name) &&
            member.type !== undefined &&
            ts.isTypeReferenceNode(member.type) &&
            ts.isIdentifier(member.type.typeName)
          ) {
            tagTypes.set(member.name.text, member.type.typeName.text);
          }
        }
      }
    }
    const prefix = `${namespace.uri} `;
    for (const [tagName, typeName] of tagTypes) {
      nodeKinds.set(prefix + tagName, getAncestors(typeName));
    }
  }
  const allNodeOwners = new Set<string>();
  for (const names of nodeKinds.values()) {
    for (const name of names) allNodeOwners.add(name);
  }
  const windowOwners = new Set<string>(getAncestors("Window"));
  windowOwners.add("window");
  const kinds = new Map<string, Set<string>>(nodeKinds);
  kinds.set("#node", allNodeOwners);
  kinds.set("window", windowOwners);
  kinds.set("Event", getAncestors("Event"));
  kinds.set("ErrorEvent", getAncestors("ErrorEvent"));
  const ownerSet = new Set<string>();
  for (const names of kinds.values()) {
    for (const name of names) ownerSet.add(name);
  }
  const members = new Map<string, Set<string>>();
  const optional = new Set<string>();
  const seenAscii = new Uint8Array(128);
  const initials: number[] = [];
  const addInitial = (code: number) => {
    if (code < 128) {
      if (seenAscii[code] === 0) {
        seenAscii[code] = 1;
        initials.push(code);
      }
      return;
    }
    if (!initials.includes(code)) initials.push(code);
  };
  for (const owner of ownerSet) {
    if (owner === "window") {
      members.set(owner, globals);
      for (const name of globals) addInitial(name.charCodeAt(0));
      continue;
    }
    const memberNames = new Set<string>();
    const decls = interfaces.get(owner);
    if (decls !== undefined) {
      for (let dIndex = 0; dIndex < decls.length; dIndex++) {
        const declMembers = decls[dIndex].members;
        for (let mIndex = 0; mIndex < declMembers.length; mIndex++) {
          const member = declMembers[mIndex];
          if (
            member.name !== undefined &&
            (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name))
          ) {
            const name = member.name.text;
            memberNames.add(name);
            addInitial(name.charCodeAt(0));
            if (member.questionToken !== undefined) optional.add(name);
          }
        }
      }
    }
    members.set(owner, memberNames);
  }
  return { kinds, members, optional, initials };
};

const combineBalanced = (items: readonly CodeNode[], start: number, end: number): CodeNode => {
  if (end - start === 1) return items[start];
  const mid = (start + end) >>> 1;
  return apply("@@", [combineBalanced(items, start, mid), combineBalanced(items, mid, end)]);
};

export const buildDomDefinitions = (tables: DomTables): CodeDefinition[] => {
  const memberFields: [string, CodeNode][] = [];
  for (const [owner, memberNames] of tables.members) {
    const elements: CodeNode[] = [];
    for (const name of memberNames) elements.push(codeUnits(name));
    memberFields.push([owner, setOf(elements)]);
  }
  const kindEntries: CodeNode[] = [];
  for (const [kind, owners] of tables.kinds) {
    const ownerNodes: CodeNode[] = [];
    for (const name of owners) ownerNodes.push(string(name));
    kindEntries.push(parenthesized(apply(":>", [codeUnits(kind), setOf(ownerNodes)])));
  }
  const initialNodes: CodeNode[] = [];
  for (let index = 0; index < tables.initials.length; index++) {
    initialNodes.push(numeral(tables.initials[index]));
  }
  const optionalNodes: CodeNode[] = [];
  for (const name of tables.optional) optionalNodes.push(codeUnits(name));
  return [
    {
      name: "HostDomMembers",
      arity: 0,
      code: defineOperator("HostDomMembers", [], recordOf(memberFields)),
    },
    {
      name: "HostDomKinds",
      arity: 0,
      code: defineOperator("HostDomKinds", [], combineBalanced(kindEntries, 0, kindEntries.length)),
    },
    {
      name: "HostDomInitials",
      arity: 0,
      code: defineOperator("HostDomInitials", [], setOf(initialNodes)),
    },
    {
      name: "HostDomOptional",
      arity: 0,
      code: defineOperator("HostDomOptional", [], setOf(optionalNodes)),
    },
    {
      name: "HostDomOwners",
      arity: 3,
      text: `HostDomOwners(kind, fallback, key) ==
  LET owners == IF kind \\in DOMAIN HostDomKinds THEN HostDomKinds[kind]
                ELSE IF fallback \\in DOMAIN HostDomKinds THEN HostDomKinds[fallback]
                ELSE HostDomKinds[<<>>]
      found == {owner \\in owners :
                  IF IsRandomString(key)
                  THEN (LeadUnits(key) = <<>> \\/ Head(LeadUnits(key)) \\in HostDomInitials) /\\
                       \\E member \\in HostDomMembers[owner] : ~RandomKeyDistinct(Str(member), key)
                  ELSE key.value \\in HostDomMembers[owner]}
  IN {[name |-> owner, isOptional |-> key.value \\in HostDomOptional] : owner \\in found}`,
    },
  ];
};

export const DOM_MODEL = `const setOwn = (object, fields) => {
  for (const key of Object.keys(fields)) {
    Reflect.defineProperty(object, key, { value: fields[key], writable: true, enumerable: true, configurable: true });
  }
};

class Node {
  constructor(nodeType, nodeName, ownerDocument, nodeValue) {
    setOwn(this, { nodeType, nodeName, ownerDocument, nodeValue, childNodes: [], parentNode: null, listeners: [] });
  }
  get firstChild() {
    return this.childNodes[0] ?? null;
  }
  get lastChild() {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }
  get nextSibling() {
    const siblings = this.parentNode === null ? [] : this.parentNode.childNodes;
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }
  get textContent() {
    return this.nodeType === 3 || this.nodeType === 8
      ? this.nodeValue
      : this.childNodes.map((child) => (child.nodeType === 8 ? "" : child.textContent)).join("");
  }
  set textContent(text) {
    if (this.nodeType === 3 || this.nodeType === 8) this.nodeValue = text;
    else {
      for (const child of this.childNodes) child.parentNode = null;
      this.childNodes = [];
      if (text !== "") this.appendChild(this.ownerDocument.createTextNode(text));
    }
  }
  get data() {
    return this.nodeValue;
  }
  set data(text) {
    this.nodeValue = text;
  }
  getRootNode(options) {
    if (options !== undefined) return getMissing(this, "getRootNode");
    return this.parentNode === null ? this : this.parentNode.getRootNode();
  }
  appendChild(child) {
    return this.insertBefore(child, null);
  }
  insertBefore(child, before) {
    if (child.parentNode !== null) child.parentNode.removeChild(child);
    const index = before === null ? this.childNodes.length : this.childNodes.indexOf(before);
    this.childNodes.splice(index, 0, child);
    child.parentNode = this;
    return child;
  }
  removeChild(child) {
    this.childNodes.splice(this.childNodes.indexOf(child), 1);
    child.parentNode = null;
    return child;
  }
  addEventListener(type, listener, options) {
    const capture = options === true || (typeof options === "object" && options.capture === true);
    this.listeners.push({ type, listener, capture });
  }
  removeEventListener(type, listener, options) {
    const capture = options === true || (typeof options === "object" && options.capture === true);
    this.listeners = this.listeners.filter(
      (entry) => entry.type !== type || entry.listener !== listener || entry.capture !== capture,
    );
  }
  dispatchEvent(event) {
    if (event === null || typeof event !== "object" || event.isInitialized !== true) return getMissing(this, "dispatchEvent");
    setOwn(event, { target: this, srcElement: this });
    return !runListeners(event, true).defaultPrevented;
  }
}

const nodeMissing = process.getBuiltinModule("tla-ts:dom", "node") ?? Object.prototype;
Object.setPrototypeOf(Node.prototype, nodeMissing);
const getMissing = (node, key) => Reflect.get(nodeMissing, key, node);
const setMissing = (node, key, value) => Reflect.set(nodeMissing, key, value, node);

const HTML = "http://www.w3.org/1999/xhtml";

const getAttributeName = (element, name) =>
  element.namespaceURI === HTML ? name.replace(/[A-Z]/g, (letter) => letter.toLowerCase()) : name;

class Element extends Node {
  constructor(tagName, ownerDocument, namespaceURI) {
    super(1, tagName.toUpperCase(), ownerDocument, null);
    setOwn(this, { tagName: tagName.toUpperCase(), localName: tagName, namespaceURI, attributes: new Map(), style: {} });
    if (this.tagName === "INPUT") setOwn(this, { type: "text", value: "", checked: false });
    if (this.tagName === "TEXTAREA") setOwn(this, { type: "textarea", rawValue: "", isDirty: false });
    if (this.tagName === "SELECT") setOwn(this, { value: "" });
  }
  setAttribute(name, value) {
    this.attributes.set(getAttributeName(this, name), String(value));
  }
  removeAttribute(name) {
    this.attributes.delete(getAttributeName(this, name));
  }
  getAttribute(name) {
    return this.attributes.get(getAttributeName(this, name)) ?? null;
  }
  hasAttribute(name) {
    return this.attributes.has(getAttributeName(this, name));
  }
  get contentEditable() {
    if (this.namespaceURI !== HTML) return getMissing(this, "contentEditable");
    const value = this.getAttribute("contenteditable")?.toLowerCase();
    return value === "" || value === "true" ? "true" : value === "false" || value === "plaintext-only" ? value : "inherit";
  }
  set contentEditable(value) {
    setMissing(this, "contentEditable", value);
  }
  get value() {
    if (this.tagName !== "TEXTAREA") return getMissing(this, "value");
    return (this.isDirty ? this.rawValue : this.textContent).replace(/\\r\\n?/g, "\\n");
  }
  set value(value) {
    if (this.tagName !== "TEXTAREA") setMissing(this, "value", value);
    else setOwn(this, { rawValue: value === null ? "" : String(value), isDirty: true });
  }
  get defaultValue() {
    return this.tagName === "INPUT"
      ? (this.getAttribute("value") ?? "")
      : this.tagName === "TEXTAREA"
        ? this.textContent
        : getMissing(this, "defaultValue");
  }
  set defaultValue(value) {
    if (this.tagName === "TEXTAREA") this.textContent = String(value);
    else if (this.tagName !== "INPUT" || String(value) !== this.value) setMissing(this, "defaultValue", value);
    else this.setAttribute("value", value);
  }
  get defaultChecked() {
    return this.tagName === "INPUT" ? this.hasAttribute("checked") : getMissing(this, "defaultChecked");
  }
  set defaultChecked(value) {
    if (this.tagName !== "INPUT" || Boolean(value) !== this.checked) setMissing(this, "defaultChecked", value);
    else if (value) this.setAttribute("checked", "");
    else this.removeAttribute("checked");
  }
  get name() {
    return this.tagName === "INPUT" ? (this.getAttribute("name") ?? "") : getMissing(this, "name");
  }
  set name(value) {
    if (this.tagName === "INPUT") this.setAttribute("name", value);
    else setMissing(this, "name", value);
  }
  get onclick() {
    return this.listeners.find((entry) => "handler" in entry)?.handler ?? null;
  }
  set onclick(value) {
    const entry = this.listeners.find((other) => "handler" in other);
    if (value === null || (typeof value !== "object" && typeof value !== "function")) {
      this.listeners = this.listeners.filter((other) => other !== entry);
    } else if (entry !== undefined) entry.handler = value;
    else {
      const added = {
        type: "click",
        capture: false,
        handler: value,
        listener: (event) => {
          if (typeof added.handler === "function" && added.handler.call(this, event) === false) event.preventDefault();
        },
      };
      this.listeners.push(added);
    }
  }
}

const windowMissing = process.getBuiltinModule("tla-ts:dom", "window") ?? Object.prototype;
const frames = {
  requestAnimationFrame(_callback) {
    return windowMissing.requestAnimationFrame;
  },
  cancelAnimationFrame(_handle) {
    return windowMissing.cancelAnimationFrame;
  },
};

class Document extends Node {
  constructor() {
    super(9, "#document", null, null);
    const view = {
      document: this,
      event: undefined,
      HTMLIFrameElement: class HTMLIFrameElement {},
      listeners: [],
      addEventListener: Node.prototype.addEventListener,
      removeEventListener: Node.prototype.removeEventListener,
      dispatchEvent: Node.prototype.dispatchEvent,
      ...frames,
      get self() {
        return view;
      },
      set self(value) {
        Reflect.set(windowMissing, "self", value, view);
      },
      get top() {
        return view;
      },
    };
    Object.setPrototypeOf(view, windowMissing);
    setOwn(this, {
      oninput: null,
      defaultView: view,
      documentElement: this.createElement("html"),
      body: this.createElement("body"),
    });
    this.appendChild(this.documentElement);
    this.documentElement.appendChild(this.body);
  }
  get activeElement() {
    return this.body;
  }
  createElement(tagName) {
    return new Element(tagName.toLowerCase(), this, HTML);
  }
  createElementNS(namespaceURI, tagName) {
    return new Element(tagName, this, namespaceURI);
  }
  createTextNode(text) {
    return new Node(3, "#text", this, text);
  }
  createComment(text) {
    return new Node(8, "#comment", this, text);
  }
  createEvent(name) {
    if (!["event", "events", "htmlevents"].includes(String(name).toLowerCase())) return getMissing(this, "createEvent");
    const event = Object.create(eventMissing);
    setOwn(event, {
      type: "",
      bubbles: false,
      cancelable: false,
      defaultPrevented: false,
      isPropagationStopped: false,
      isInitialized: false,
      isTrusted: false,
      target: null,
      srcElement: null,
      currentTarget: null,
      eventPhase: 0,
      initEvent(type, bubbles = false, cancelable = false) {
        setOwn(this, { type: String(type), bubbles: Boolean(bubbles), cancelable: Boolean(cancelable), isInitialized: true });
      },
      stopPropagation() {
        this.isPropagationStopped = true;
      },
      preventDefault() {
        if (this.cancelable) this.defaultPrevented = true;
      },
    });
    return event;
  }
}

const eventMissing = process.getBuiltinModule("tla-ts:dom", "Event") ?? Object.prototype;
const errorEventMissing = process.getBuiltinModule("tla-ts:dom", "ErrorEvent") ?? Object.prototype;

const document = new Document();
const window = document.defaultView;
const reported = [];
const reportException = (error) => {
  const event = Object.create(errorEventMissing);
  setOwn(event, {
    type: "error",
    error,
    bubbles: false,
    cancelable: true,
    defaultPrevented: false,
    isPropagationStopped: false,
    isTrusted: true,
    target: window,
    srcElement: window,
    currentTarget: null,
    eventPhase: 0,
    stopPropagation() {
      this.isPropagationStopped = true;
    },
    preventDefault() {
      this.defaultPrevented = true;
    },
  });
  if (!runListeners(event, false).defaultPrevented) reported.push(error);
};
Object.assign(globalThis, {
  ...frames,
  window,
  document,
  reportError: reportException,
});
Object.setPrototypeOf(globalThis, windowMissing);

let isTimed = false;
for (const name of ["setTimeout", "setInterval"]) {
  globalThis[name] = new Proxy(globalThis[name], {
    apply(target, self, args) {
      isTimed = true;
      return Reflect.apply(target, self, args);
    },
  });
}

export const takeTimed = () => {
  const wasTimed = isTimed;
  isTimed = false;
  return wasTimed;
};

export const rethrow = () => {
  if (reported.length === 0) return;
  const error = reported[0];
  reported.length = 0;
  throw error;
};

const getElements = (node) =>
  node.childNodes.flatMap((child) => (child.nodeType === 1 ? [child, ...getElements(child)] : []));

const getRendered = () => document.body.childNodes.flatMap(getElements);

const isInLink = (node) =>
  node.nodeType === 1 && ((node.tagName === "A" && node.hasAttribute("href")) || isInLink(node.parentNode));

const CHANGED = ["", "a", "b"];

export const getEvents = () =>
  getRendered().flatMap((element, index) => {
    const label = \`\${element.tagName.toLowerCase()} \${index + 1}\`;
    if (element.hasAttribute("disabled") || isInLink(element)) return [];
    const isTyped =
      element.tagName === "TEXTAREA" ||
      (element.tagName === "INPUT" &&
        !["button", "checkbox", "radio", "reset", "submit"].includes(element.type));
    const values =
      element.tagName === "SELECT"
        ? getElements(element).flatMap((option) =>
            option.tagName === "OPTION"
              ? [option.getAttribute("value") ?? option.textContent.replace(/[\\t\\n\\f\\r ]+/g, " ").replace(/^ | $/g, "")]
              : [],
          )
        : isTyped
          ? CHANGED
          : [];
    return [
      ["click", label, ""],
      ...(element.tagName === "FORM" ? [["submit", label, ""]] : []),
      ...values.flatMap((value) => (value === element.value ? [] : [["change", label, value]])),
    ];
  });

const runListeners = (event, isReported) => {
  const path = [];
  for (let node = event.target; node !== null && node !== undefined; node = node.parentNode) path.push(node);
  const run = (node, phase, isCapture) => {
    event.currentTarget = node;
    event.eventPhase = phase;
    for (const entry of node.listeners) {
      if (entry.type !== event.type || entry.capture !== isCapture) continue;
      if (!isReported) entry.listener(event);
      else {
        try {
          entry.listener(event);
        } catch (error) {
          reportException(error);
        }
      }
    }
  };
  const previous = window.event;
  window.event = event;
  for (let index = path.length - 1; index > 0 && !event.isPropagationStopped; index -= 1)
    run(path[index], 1, true);
  if (!event.isPropagationStopped) run(event.target, 2, true);
  if (!event.isPropagationStopped) run(event.target, 2, false);
  for (let index = 1; index < path.length && event.bubbles && !event.isPropagationStopped; index += 1)
    run(path[index], 3, false);
  window.event = previous;
  return event;
};

const dispatch = (target, type) =>
  runListeners({
    type,
    target,
    srcElement: target,
    bubbles: true,
    cancelable: true,
    defaultPrevented: false,
    isPropagationStopped: false,
    timeStamp: 0,
    isTrusted: true,
    eventPhase: 0,
    currentTarget: null,
    stopPropagation() {
      this.isPropagationStopped = true;
    },
    preventDefault() {
      this.defaultPrevented = true;
    },
  }, false);

export const fire = (kind, label, value) => {
  const element = getRendered()[Number(label.slice(label.lastIndexOf(" ") + 1)) - 1];
  if (kind === "change") {
    if (element.tagName === "TEXTAREA") Reflect.set(Element.prototype, "value", value, element);
    else element.value = value;
    dispatch(element, element.tagName === "SELECT" ? "change" : "input");
  } else if (kind === "click" && element.tagName === "INPUT" && (element.type === "checkbox" || element.type === "radio")) {
    const wasChecked = element.checked === true;
    element.checked = element.type === "radio" || !wasChecked;
    if (dispatch(element, "click").defaultPrevented) element.checked = wasChecked;
  } else dispatch(element, kind);
};

const getText = (text) =>
  text.replace(/[^ -~]/g, (character) => \`\\\\u\${character.charCodeAt(0).toString(16).padStart(4, "0")}\`);

const getHtml = (node) =>
  node.nodeType === 3
    ? getText(node.nodeValue)
    : node.nodeType === 1
      ? \`<\${node.tagName.toLowerCase()}>\${node.childNodes.map(getHtml).join("")}</\${node.tagName.toLowerCase()}>\`
      : "";

export const getRenderedHtml = () => document.body.childNodes.map((container) => container.childNodes.map(getHtml).join("")).join("");
`;

const REACT_RUNTIMES = new Set(["react/jsx-runtime", "react/jsx-dev-runtime"]);

const getSpecifiers = (statement: ts.Statement) =>
  ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)
    ? [statement.moduleSpecifier.text]
    : ts.isVariableStatement(statement)
      ? statement.declarationList.declarations.flatMap((declaration) => {
          const initializer =
            declaration.initializer === undefined ? undefined : skipCasts(declaration.initializer);
          return initializer !== undefined &&
            ts.isCallExpression(initializer) &&
            ts.isIdentifier(initializer.expression) &&
            initializer.expression.text === "require" &&
            initializer.arguments.length === 1 &&
            ts.isStringLiteral(initializer.arguments[0])
            ? [initializer.arguments[0].text]
            : [];
        })
      : [];

export const getReactProject = (
  compiled: ts.SourceFile,
  fileName: string,
  isCommonJs: boolean,
  system: ProgramSystem,
): ReactProject => {
  const runtimes = compiled.statements
    .flatMap(getSpecifiers)
    .filter((specifier) => /\/jsx(?:-dev)?-runtime$/.test(specifier));
  return {
    isReactJsx:
      runtimes.every((runtime) => REACT_RUNTIMES.has(runtime)) &&
      (runtimes.length > 0 || !/\.[cm]?[jt]sx$/.test(fileName)),
    isMountable:
      !isCommonJs &&
      ["react", "react-dom", "react-dom/client", "react-dom/server"].every(
        (specifier) => resolveImport(system, specifier, fileName) !== undefined,
      ),
  };
};

export const DRIVER_IMPORT = `import { fire as $tlaTsDomFire, getEvents as $tlaTsDomEvents, getRenderedHtml as $tlaTsDomHtml, rethrow as $tlaTsRethrow, takeTimed as $tlaTsTakeTimed } from ${JSON.stringify(DOM_MODULE)}; `;

export const DRIVER_CODE = `import { createElement as $tlaTsCreateElement } from "react";
import { flushSync as $tlaTsFlushSync } from "react-dom";
import { createRoot as $tlaTsCreateRoot } from "react-dom/client";
import { renderToString as $tlaTsRenderToString } from "react-dom/server";
const ${DRIVER.render} = (component, props) => $tlaTsRenderToString($tlaTsCreateElement(component, props));
const ${DRIVER.renderHook} = (hook, ...args) => {
  let result;
  $tlaTsRenderToString(
    $tlaTsCreateElement(() => {
      result = hook(...args);
      return null;
    }),
  );
  return result;
};
let $tlaTsEvent = "";
const $tlaTsShow = (value) => {
  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
};
const ${DRIVER.mount} = (component, props) => {
  $tlaTsEvent = \`mount \${component.name}\${props === undefined ? "" : \` \${$tlaTsShow(props)}\`}\`;
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = $tlaTsCreateRoot(container);
  try {
    $tlaTsFlushSync(() => root.render($tlaTsCreateElement(component, props)));
  } finally {
    $tlaTsRethrow();
  }
  return $tlaTsTakeTimed();
};
const ${DRIVER.events} = () => $tlaTsDomEvents();
const ${DRIVER.fire} = (kind, label, value) => {
  $tlaTsEvent = kind === "change" ? \`change \${label} \${JSON.stringify(value)}\` : \`\${kind} \${label}\`;
  try {
    $tlaTsFlushSync(() => $tlaTsDomFire(kind, label, value));
  } finally {
    $tlaTsRethrow();
  }
  return $tlaTsTakeTimed();
};
const ${DRIVER.view} = () => [$tlaTsEvent, $tlaTsDomHtml()];
const ${DRIVER.timed} = () => $tlaTsTakeTimed();`;

const getReturned = (body: ts.ConciseBody): ts.Expression[] => {
  if (!ts.isBlock(body)) return [body];
  const returned: ts.Expression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isReturnStatement(node) && node.expression !== undefined) returned.push(node.expression);
    else if (!ts.isFunctionLike(node)) ts.forEachChild(node, visit);
  };
  visit(body);
  return returned;
};

const isJsx = (node: ts.Expression): boolean => {
  const inner = skipCasts(node);
  return (
    ts.isJsxElement(inner) ||
    ts.isJsxSelfClosingElement(inner) ||
    ts.isJsxFragment(inner) ||
    (ts.isConditionalExpression(inner) && (isJsx(inner.whenTrue) || isJsx(inner.whenFalse))) ||
    (ts.isBinaryExpression(inner) &&
      [
        ts.SyntaxKind.AmpersandAmpersandToken,
        ts.SyntaxKind.BarBarToken,
        ts.SyntaxKind.QuestionQuestionToken,
      ].includes(inner.operatorToken.kind) &&
      (isJsx(inner.left) || isJsx(inner.right)))
  );
};

const getExported = (checker: ts.TypeChecker, symbol: ts.Symbol | undefined, name: string) =>
  symbol === undefined
    ? undefined
    : checker.getExportsOfModule(symbol).find((member) => member.name === name);

export const createComponentReader = (checker: ts.TypeChecker, sourceFile: ts.SourceFile) => {
  const found = checker.resolveName("React", sourceFile, ts.SymbolFlags.Namespace, false);
  const react =
    found !== undefined && found.flags & ts.SymbolFlags.Alias
      ? checker.getAliasedSymbol(found)
      : found;
  const node = getExported(checker, react, "ReactNode");
  const element = getExported(checker, getExported(checker, react, "JSX"), "Element");
  const types =
    node === undefined || element === undefined
      ? undefined
      : {
          node: checker.getDeclaredTypeOfSymbol(node),
          element: checker.getDeclaredTypeOfSymbol(element),
        };
  const isProps = (type: ts.Type): boolean =>
    type.isUnion() || type.isIntersection()
      ? type.types.every(isProps)
      : (type.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)) !== 0 ||
        ((type.flags & ts.TypeFlags.Object) !== 0 &&
          !checker.isArrayType(type) &&
          !checker.isTupleType(type) &&
          type.getCallSignatures().length === 0);
  const holdsElement = (type: ts.Type): boolean =>
    types !== undefined &&
    (type.isUnion()
      ? type.types.some(holdsElement)
      : (type.flags & ts.TypeFlags.Any) === 0 &&
        (checker.isTypeAssignableTo(type, types.element) ||
          ((checker.isArrayType(type) || checker.isTupleType(type)) &&
            isTypeReference(type) &&
            checker.getTypeArguments(type).some(holdsElement))));
  return (parameters: readonly ts.Type[], returned: ts.Type, body: ts.ConciseBody) =>
    parameters.length <= 1 &&
    parameters.every(isProps) &&
    (types === undefined
      ? (returned.flags & ts.TypeFlags.Any) !== 0 && getReturned(body).some(isJsx)
      : (returned.flags & ts.TypeFlags.Any) === 0 &&
        checker.isTypeAssignableTo(returned, types.node) &&
        holdsElement(returned));
};
