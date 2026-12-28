export interface Recipe {
  readonly seed: string | number
  readonly attempt: number
  readonly size: number
  readonly path: ReadonlyArray<number>
  readonly failureTag: string
  readonly choices?: ReadonlyArray<number> | undefined
}

// A small token can still ask a lazy shrink stream to walk billions of candidates.
export const maxPulls = 100_000

export const maxChoices = 1024
const maxBytes = 65536
const maxDepth = 4096

export const encode = (recipe: Recipe): string =>
  JSON.stringify({ version: recipe.choices === undefined ? 1 : 2, ...recipe })

// Only export recipes that this decoder accepts, including the final UTF-8 envelope.
export const tryEncode = (recipe: Recipe): string | null => {
  if (recipe.path.length > maxDepth || (typeof recipe.seed === "string" && recipe.seed.length > maxBytes)) return null
  const text = encode(recipe)
  return typeof decode(text) === "string" ? null : text
}

const natural = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0

export const parse = (text: string): { value: unknown } | "InvalidReplay" | "ReplayLimit" => {
  if (typeof text !== "string") return "InvalidReplay"
  if (text.length > maxBytes || new TextEncoder().encode(text).length > maxBytes) return "ReplayLimit"
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return "InvalidReplay"
  }
  return { value }
}

export const decode = (text: string) => {
  const parsed = parse(text)
  return typeof parsed === "string" ? parsed : decodeFields(parsed.value)
}

export const decodeFields = (input: unknown): Recipe | "InvalidReplay" | "UnsupportedVersion" | "ReplayLimit" => {
  let value = input
  // Legacy tuples start with a seed discriminator, not a version number.
  if (Array.isArray(value)) {
    const [kind, raw, attempt, size, path, failureTag] = value
    if (value.length !== 6 || (kind !== 0 && kind !== 1) || typeof raw !== "string") return "InvalidReplay"
    const seed = kind === 0 ? Number(raw) : raw
    if (String(seed) !== raw) return "InvalidReplay"
    value = { version: 1, seed, attempt, size, path, failureTag }
  }
  if (typeof value !== "object" || value === null || !("version" in value)) return "InvalidReplay"
  if (value.version !== 1 && value.version !== 2) return "UnsupportedVersion"
  let choices: ReadonlyArray<number> | undefined
  if (value.version === 2) {
    if (!("choices" in value) || !Array.isArray(value.choices) || !value.choices.length) return "InvalidReplay"
    if (value.choices.length > maxChoices) return "ReplayLimit"
    if (!value.choices.every((n) => natural(n) && n <= 0xffffffff)) return "InvalidReplay"
    choices = value.choices
  }
  if (
    Object.keys(value).length !== 6 + Number(!!choices) || !("seed" in value) ||
    !("attempt" in value) ||
    !("size" in value) || !("path" in value) || !("failureTag" in value)
  ) return "InvalidReplay"
  const { seed, attempt, size, path, failureTag } = value
  if (
    (typeof seed !== "string" && (typeof seed !== "number" || !Number.isFinite(seed))) ||
    !natural(attempt) || !natural(size) || !Array.isArray(path) ||
    typeof failureTag !== "string" || failureTag.length === 0
  ) return "InvalidReplay"
  if (size > 100_000 || path.length > maxDepth) return "ReplayLimit"
  let remaining = maxPulls
  for (const index of path) {
    if (!natural(index)) return "InvalidReplay"
    remaining -= index + 1
    if (remaining < 0) return "ReplayLimit"
  }
  return { seed, attempt, size, path, failureTag, ...(choices ? { choices } : {}) }
}
