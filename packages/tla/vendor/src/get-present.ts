import { TlaInvariantError } from "./errors";

export const getPresent = <Present>(value: Present | null | undefined): Present => {
  if (value === undefined || value === null)
    throw new TlaInvariantError("A value that must be present is missing");
  return value;
};
