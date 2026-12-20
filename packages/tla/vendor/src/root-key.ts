import type { Environment } from "./evaluate";

// SANY names an operator by the first of its synonyms, so TLC's defns holds \leq where tla-ts's lexer writes <=.
const SANY_NAMES = new Map([
  ["<=", "\\leq"],
  [">=", "\\geq"],
]);

export const getSanyName = (name: string) => SANY_NAMES.get(name) ?? name;

// Deviation from TLC: SpecProcessor#processModuleOverrides puts a standard module's Java override over a root definition of the same name.
export const getRootKey = (name: string, environment: Environment) =>
  environment.rootKeys.get(name) ?? name;
