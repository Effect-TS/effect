import type { RefVector } from "../ref-vector";

export const removeDuplicateTails = (tail: RefVector, isNegated: boolean[]) => {
  const seen = [new Set<number>(), new Set<number>()];
  let index = 0;
  while (index < tail.size) {
    const set = seen[isNegated[index] ? 1 : 0];
    if (!set.has(tail.items[index])) {
      set.add(tail.items[index]);
      index++;
      continue;
    }
    if (index !== tail.size - 1) {
      tail.set(index, tail.items[tail.size - 1]);
      isNegated[index] = isNegated[isNegated.length - 1];
    }
    tail.pop();
    isNegated.pop();
  }
};
