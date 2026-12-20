import { getUnitsOf } from "./units";
import {
  apply,
  caseOf,
  codeUnits,
  defineOperator,
  onLine,
  recordOf,
  setOf,
  string,
  withInnerLines,
  type CodeNode,
} from "./code-store";
import type { CodeDefinition } from "./code-tree";
import type { HostLocale, HostRealm } from "./realm";

export const LOCALE_METHODS = [
  "toLocaleString",
  "toLocaleDateString",
  "toLocaleTimeString",
  "localeCompare",
];

const TAILORED_CASING = new Set(["az", "el", "hy", "lt", "tr"]);

export const getHostRealmFacts = (realm: HostRealm) =>
  `HostRealmFact(name) ==
  CASE name = "isUtc" -> ${realm.timeZone === "UTC" ? "TRUE" : "FALSE"}
    [] name = "zoneName" -> <<${Array.from(realm.zoneName, (character) => character.charCodeAt(0)).join(", ")}>>
    [] name = "tailorsCase" -> ${TAILORED_CASING.has(new Intl.Locale(realm.locale).language) ? "TRUE" : "FALSE"}`;

export const getLocaleEntry = (locale: HostLocale | undefined) =>
  locale === undefined
    ? recordOf([["found", string("invalid")]])
    : recordOf([
        ["found", string("locale")],
        ["canonical", codeUnits(locale.canonical)],
        ["lookup", setOf(locale.lookup.map(string))],
        ["bestFit", setOf(locale.bestFit.map(string))],
        ["differs", setOf(locale.differs.map(string))],
      ]);

export const getHostLocale = (
  text: string,
  words: ReadonlySet<string>,
  answers: ReadonlySet<string>,
  literals: ReadonlySet<string>,
  realm: HostRealm,
  learned: readonly string[],
): Pick<CodeDefinition, "code" | "text"> => {
  if (
    learned.length === 0 &&
    !["Intl", "toLocaleString", "localeCompare", "toLocaleLowerCase", "toLocaleUpperCase"].some(
      (word) => words.has(word),
    )
  )
    return { text: `HostLocale(tag) == [found |-> "unknown"]` };
  const recorded = new Map(realm.recordedLocales.map((entry) => [entry.tag, entry]));
  const tags = [
    ...new Set([
      ...[...text.matchAll(/["'`]([A-Za-z0-9_-]{1,60})["'`]/g)].map((match) => match[1]),
      ...[...literals].filter((literal) => literal.length <= 60),
      realm.locale,
      ...[...answers].filter((answer) => /^[A-Za-z0-9-]{2,60}$/.test(answer)),
      ...learned,
    ]),
  ].filter((tag) => realm.getLocale !== undefined || recorded.has(tag));
  const entries = new Map<string, CodeNode>();
  for (const tag of tags) {
    const locale = realm.getLocale === undefined ? recorded.get(tag)?.locale : realm.getLocale(tag);
    const entry = getLocaleEntry(locale);
    entries.set(tag, entry);
    if (locale !== undefined && !entries.has(locale.canonical))
      entries.set(locale.canonical, entry);
  }
  return entries.size === 0
    ? { text: `HostLocale(tag) == [found |-> "unknown"]` }
    : {
        code: defineOperator(
          "HostLocale",
          ["tag"],
          onLine(
            withInnerLines(
              caseOf(
                [...entries].map(
                  (pair) => [apply("=", ["tag", codeUnits(pair[0])]), pair[1]] as const,
                ),
                recordOf([["found", string("unknown")]]),
              ),
              4,
            ),
            2,
          ),
        ),
      };
};

export { getUnitsOf };
