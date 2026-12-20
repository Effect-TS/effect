export declare enum BoolVar {
  True = 0,
}

export declare enum Literal {
  True = 0,
  False = 1,
}

export const TRUE_BOOL_VAR: BoolVar = 0;
export const TRUE_LITERAL: Literal = 0;
export const FALSE_LITERAL: Literal = 1;

export const toBoolVar = (index: number): BoolVar => index;

export const mkLiteral = (boolVar: BoolVar, isNegated = false): Literal =>
  boolVar * 2 + (isNegated ? 1 : 0);

export const negate = (literal: Literal): Literal => literal ^ 1;

export const getVar = (literal: Literal): BoolVar => literal >> 1;

export const isNegated = (literal: Literal) => (literal & 1) === 1;
