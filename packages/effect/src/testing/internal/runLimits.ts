export const isPositiveLimit = (value: number): boolean => Number.isSafeInteger(value) && value > 0

// Direct callers already supply decoded values. Reject programming errors
// before starting a run or accepting work into a host's queue.
export const checkLimits = (maxWorkers: number | "unbounded", bail: number | undefined): void => {
  if (maxWorkers !== "unbounded" && !isPositiveLimit(maxWorkers)) {
    throw new RangeError("maxWorkers must be a positive safe integer or \"unbounded\"")
  }
  if (bail !== undefined && !isPositiveLimit(bail)) {
    throw new RangeError("bail must be a positive safe integer")
  }
}
