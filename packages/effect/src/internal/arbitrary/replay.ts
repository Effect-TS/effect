export interface Recipe {
  readonly seed: string | number
  readonly attempt: number
  readonly size: number
  readonly path: ReadonlyArray<number>
  readonly failureTag: string
}

// A small token can still ask a lazy shrink stream to walk billions of candidates.
export const maxPulls = 100_000

const maxBytes = 65536
const maxDepth = 4096

// Only export recipes that this decoder accepts, including the final UTF-8 envelope.
export const tryEncode = (recipe: Recipe): string | null => {
  if (recipe.path.length > maxDepth || (typeof recipe.seed === "string" && recipe.seed.length > maxBytes)) return null
  const text = JSON.stringify({ version: 1, ...recipe })
  return typeof decode(text) === "string" ? null : text
}

const natural = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0

export const decode = (text: string): Recipe | "InvalidReplay" | "UnsupportedVersion" | "ReplayLimit" => {
  if (typeof text !== "string") return "InvalidReplay"
  if (text.length > maxBytes || new TextEncoder().encode(text).length > maxBytes) return "ReplayLimit"
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return "InvalidReplay"
  }
  // Legacy tuples start with a seed discriminator, not a version number.
  if (Array.isArray(value)) {
    const [kind, raw, attempt, size, path, failureTag] = value
    if (value.length !== 6 || (kind !== 0 && kind !== 1) || typeof raw !== "string") return "InvalidReplay"
    const seed = kind === 0 ? Number(raw) : raw
    if (String(seed) !== raw) return "InvalidReplay"
    value = { version: 1, seed, attempt, size, path, failureTag }
  }
  if (typeof value !== "object" || value === null || !("version" in value)) return "InvalidReplay"
  if (value.version !== 1) return "UnsupportedVersion"
  if (
    Object.keys(value).length !== 6 || !("seed" in value) ||
    !("attempt" in value) ||
    !("size" in value) || !("path" in value) || !("failureTag" in value)
  ) return "InvalidReplay"
  const { seed, attempt, size, path, failureTag } = value
  if (
    (typeof seed !== "string" && (typeof seed !== "number" || !Number.isFinite(seed))) ||
    !natural(attempt) || !natural(size) || !Array.isArray(path) ||
    (failureTag !== "ReturnedFalse" && failureTag !== "PropertyError")
  ) return "InvalidReplay"
  if (size > 100_000 || path.length > maxDepth) return "ReplayLimit"
  let remaining = maxPulls
  for (const index of path) {
    if (!natural(index)) return "InvalidReplay"
    remaining -= index + 1
    if (remaining < 0) return "ReplayLimit"
  }
  return { seed, attempt, size, path, failureTag }
}
