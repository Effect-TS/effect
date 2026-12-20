import { TlaIsabelleError } from "../../../errors";
import type { Typ } from "./term";

export type TypargPosition = readonly number[];

export const typargsOf = (type: Typ): TypargPosition[] => {
  const found = new Map<string, TypargPosition>();
  const visit = (current: Typ, path: readonly number[]) => {
    if (current.kind === "Type")
      for (const [index, arg] of current.args.entries()) visit(arg, [...path, index]);
    else if (current.kind === "TVar" && !found.has(`${current.name}.${current.index}`))
      found.set(`${current.name}.${current.index}`, path);
  };
  visit(type, []);
  return [...found.values()];
};

export const typargs = (positions: readonly TypargPosition[], type: Typ): Typ[] =>
  positions.map((path) =>
    path.reduce((current, index) => {
      if (current.kind !== "Type" || index >= current.args.length)
        throw new TlaIsabelleError("TYPE", "Consts.typargs: subscript");
      return current.args[index];
    }, type),
  );
