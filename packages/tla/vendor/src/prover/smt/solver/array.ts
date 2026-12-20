// Shrinking an array by setting its length takes V8's slow path, many times slower than pop.
export const shrink = <T>(values: T[], size: number) => {
  if (values.length > size) values.length = size;
};

// Writing far past an array's end turns it into a dictionary in V8, so this fills the gap first.
export const setAt = <T>(values: (T | undefined)[], index: number, value: T | undefined) => {
  while (values.length < index) values.push(undefined);
  values[index] = value;
};

interface TypedArray {
  readonly length: number;
  set(values: this): void;
}

export const grow = <Grown extends TypedArray>(
  array: Grown,
  ArrayType: new (length: number) => Grown,
) => {
  const grown = new ArrayType(2 * array.length);
  grown.set(array);
  return grown;
};
