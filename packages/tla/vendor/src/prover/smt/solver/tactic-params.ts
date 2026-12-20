import { Rational } from "./rational";

export type TacticParam = boolean | number | string;

export type TacticParams = ReadonlyMap<string, TacticParam>;

export const UINT_MAX = 4294967295;

export const getBool = (params: TacticParams, name: string, isDefaultTrue: boolean) => {
  const value = params.get(name);
  return typeof value === "boolean" ? value : isDefaultTrue;
};

export const getUint = (params: TacticParams, name: string, defaultValue: number) => {
  const value = params.get(name);
  return typeof value === "number" ? value : defaultValue;
};

export const getNumeral = (params: TacticParams, name: string, defaultValue: string) => {
  const value = params.get(name);
  return Rational.fromDecimal(typeof value === "string" ? value : defaultValue);
};

export const getSatParams = (parameters: ReadonlyMap<string, string>) =>
  new Map(
    [...parameters]
      .filter((entry) => entry[0].startsWith("sat."))
      .map((entry) => {
        const value = entry[1];
        const number = Number(value);
        return [
          entry[0].slice(4),
          value === "true"
            ? true
            : value === "false"
              ? false
              : Number.isNaN(number)
                ? value
                : number,
        ];
      }),
  );
