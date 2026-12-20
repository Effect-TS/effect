const RESERVED = new Set([
  "ACTION",
  "ASSUME",
  "ASSUMPTION",
  "AXIOM",
  "BOOLEAN",
  "BY",
  "CASE",
  "CHOOSE",
  "CONSTANT",
  "CONSTANTS",
  "COROLLARY",
  "DEF",
  "DEFINE",
  "DEFS",
  "DOMAIN",
  "ELSE",
  "ENABLED",
  "EXCEPT",
  "EXTENDS",
  "FALSE",
  "HAVE",
  "HIDE",
  "IF",
  "IN",
  "INSTANCE",
  "LAMBDA",
  "LEMMA",
  "LET",
  "LOCAL",
  "MODULE",
  "NEW",
  "OBVIOUS",
  "OMITTED",
  "ONLY",
  "OTHER",
  "PICK",
  "PROOF",
  "PROPOSITION",
  "PROVE",
  "QED",
  "RECURSIVE",
  "SF_",
  "STATE",
  "STRING",
  "SUBSET",
  "SUFFICES",
  "TAKE",
  "TEMPORAL",
  "THEN",
  "THEOREM",
  "TRUE",
  "UNCHANGED",
  "UNION",
  "USE",
  "VARIABLE",
  "VARIABLES",
  "WF_",
  "WITH",
  "WITNESS",
  "Nat",
  "Int",
  "Seq",
  "Len",
  "Append",
  "Head",
  "Tail",
  "SubSeq",
  "SelectSeq",
  "Cardinality",
  "IsFiniteSet",
  "Print",
  "PrintT",
  "Assert",
  "JavaTime",
  "TLCGet",
  "TLCSet",
  "Permutations",
  "SortSeq",
  "RandomElement",
  "Any",
  "ToString",
  "TLCEval",
  "Init",
  "Next",
  "Spec",
  "vars",
  "Ref",
  "Big",
  "Limbs",
  "BuiltIns",
  "UsedBuiltIns",
  "ConstantFunctions",
  "UsedConstantFunctions",
  "SourceTexts",
  "UsedSourceTexts",
  "Null",
  "Undefined",
  "Unresolvable",
  "Perms",
  "Rem",
  "Quot",
]);

export interface Names {
  getFresh: (base: string) => string;
  getFreshIndex: (base: string) => number;
}

const getNameBase = (base: string) => {
  const sanitized = base.replace(/[^A-Za-z0-9_]/g, "_");
  return /^[A-Za-z_]/.test(sanitized) && /[A-Za-z]/.test(sanitized) ? sanitized : `v${sanitized}`;
};

const getNumberedName = (name: string, index: number) => (index === 0 ? name : `${name}_${index}`);

export const getFreshName = (base: string, index: number) =>
  getNumberedName(getNameBase(base), index);

export const createNames = (reserved: ReadonlySet<string>): Names => {
  const nextIndices = new Map<string, number>();
  const isUsed = (candidate: string, index: number) => {
    const numbered = index === 0 ? /^(.+)_([1-9]\d*)$/.exec(candidate) : null;
    return (
      nextIndices.has(candidate) ||
      (numbered !== null && (nextIndices.get(numbered[1]) ?? 0) > Number(numbered[2]))
    );
  };
  const getIndex = (name: string, index: number): number => {
    const candidate = getNumberedName(name, index);
    return isUsed(candidate, index) || RESERVED.has(candidate) || reserved.has(candidate)
      ? getIndex(name, index + 1)
      : index;
  };
  const takeIndex = (name: string) => {
    const index = getIndex(name, nextIndices.get(name) ?? 0);
    nextIndices.set(name, index + 1);
    return index;
  };
  return {
    getFresh: (base) => {
      const name = getNameBase(base);
      return getNumberedName(name, takeIndex(name));
    },
    getFreshIndex: (base) => takeIndex(getNameBase(base)),
  };
};
