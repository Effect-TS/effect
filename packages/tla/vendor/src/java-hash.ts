export const getJavaHashCode = (text: string): number => {
  let hash = 0;
  for (let index = 0; index < text.length; index++) {
    hash = (Math.imul(hash, 31) + text.charCodeAt(index)) | 0;
  }
  return hash;
};

export const getLongHash = (value: bigint) =>
  Number(BigInt.asIntN(32, value ^ (BigInt.asUintN(64, value) >> 32n)));

export const getHashMapCapacity = (size: number, initialCapacity = 16) => {
  let capacity = 1;
  while (capacity < initialCapacity) capacity *= 2;
  while (size > capacity * 0.75) capacity *= 2;
  return capacity;
};

export const getHashMapBucket = (hash: number, capacity: number) =>
  (hash ^ (hash >>> 16)) & (capacity - 1);

export const getHashMapOrder = <Key>(
  keys: Iterable<Key>,
  getHashCode: (key: Key) => number,
  initialCapacity = 16,
) => {
  const unique = [...new Set(keys)];
  const capacity = getHashMapCapacity(unique.length, initialCapacity);
  const buckets = unique.map((key) => getHashMapBucket(getHashCode(key), capacity));
  if (buckets.length < 2) return unique;
  const ends = new Uint32Array(capacity);
  for (let index = 0; index < buckets.length; index++) ends[buckets[index]]++;
  for (let bucket = 1; bucket < capacity; bucket++) ends[bucket] += ends[bucket - 1];
  const ordered: Key[] = [];
  ordered.length = unique.length;
  for (let index = unique.length - 1; index >= 0; index--) {
    const bucket = buckets[index];
    ordered[--ends[bucket]] = unique[index];
  }
  return ordered;
};
