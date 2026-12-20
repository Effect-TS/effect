const reverseRange = (values: Int32Array, start: number, end: number) => {
  for (let left = start, right = end - 1; left < right; left++, right--) {
    const value = values[left];
    values[left] = values[right];
    values[right] = value;
  }
};

export const advancePermutation = (order: Int32Array, start: number, end: number) => {
  let pivot = end - 2;
  while (pivot >= start && order[pivot] > order[pivot + 1]) pivot--;
  if (pivot < start) {
    reverseRange(order, start, end);
    return false;
  }
  let successor = end - 1;
  while (order[successor] < order[pivot]) successor--;
  const atom = order[pivot];
  order[pivot] = order[successor];
  order[successor] = atom;
  reverseRange(order, pivot + 1, end);
  return true;
};
