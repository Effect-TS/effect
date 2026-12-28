/**
 * Explicit host storage for regression cases and a separate exploration corpus.
 * A project reads its regressions on discovery. Only an explicit save writes.
 *
 * @stability unstable
 * @since 4.3.0
 */
import * as Data from "../../Data.ts"
import * as Effect from "../../Effect.ts"
import * as FileSystem from "../../FileSystem.ts"
import * as Path from "../../Path.ts"
import * as Schema from "../../Schema.ts"
import * as Stream from "../../Stream.ts"
import * as Recipe from "../internal/checkRecipe.ts"
import * as CheckReplay from "../internal/checkReplay.ts"
import * as Internal from "../internal/regression.ts"

/**
 * A reduced generation recipe or a portable example decoded by test code.
 * The enclosing store supplies the project. File paths are configuration-relative.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const Case = Internal.Case

/**
 * A decoded regression case containing a generation recipe or portable example.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export type Case = typeof Case.Type

/**
 * Select a dedicated directory relative to the configuration root per project.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Store {
  readonly root: string
  readonly project: string
  readonly directory: string
  readonly readOnly?: boolean | undefined
}

/**
 * A manifest is invalid or incompatible with the selected project.
 *
 * @stability unstable
 * @category errors
 * @since 4.3.0
 */
export class InvalidManifest extends Data.TaggedError("InvalidManifest")<{ readonly file: string }> {
  override get message() {
    return "Invalid or incompatible regression manifest at " + this.file
  }
}

const manifest = Schema.Struct({
  version: Schema.Literal(1),
  project: Schema.NonEmptyString,
  cases: Internal.Cases
})
const parse = Schema.decodeUnknownSync(manifest, { onExcessProperty: "error" })
const encoder = new TextEncoder()
const maxBytes = 1024 * 1024

const normalize = (item: Case): Case => {
  if ("example" in item) return item
  const data = Recipe.decode(item.recipe)
  if (typeof data === "string") throw new Error(data)
  // The assertion's old outcome is irrelevant to a regression.
  const recipe = Recipe.tryEncode({ ...data, failureTag: "case" })
  if (recipe === null) throw new Error("ReplayLimit")
  return { ...item, recipe }
}

const validate = (project: string, raw: unknown) => {
  const text = Internal.canonical(raw)
  if (encoder.encode(text).length > maxBytes) throw new Error("regression manifest exceeds 1 MiB")
  const decoded = parse(raw)
  if (decoded.project !== project) throw new Error("regression project mismatch")
  const unique = new Map<string, Case>()
  for (const item of decoded.cases) {
    const entry = normalize(item)
    const key = Internal.canonical(entry)
    if (encoder.encode(key).length > 131072) throw new Error("regression case exceeds 128 KiB")
    unique.set(key, entry)
  }
  return Array.from(unique.keys()).sort().map((key) => unique.get(key)!)
}

/**
 * Imports an exact replay token as a regression. Rerun the check to replace
 * tokens without version 3 replay evidence, including version 2 tokens.
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const fromToken = (project: string, token: string) =>
  Effect.try(() => {
    const target = CheckReplay.decode(token)
    if (typeof target === "string") throw new Error(target)
    if (target.project !== project) throw new Error("replay project mismatch")
    const { kind, name, revision, inputHash } = target.check
    if (!inputHash || target.check.evidence !== CheckReplay.evidenceVersion) {
      throw new Error("rerun this check to obtain current replay evidence")
    }
    return normalize({
      _tag: "Recipe",
      file: target.file,
      id: target.id,
      kind,
      ...(name === undefined ? {} : { name }),
      ...(revision === undefined ? {} : { revision }),
      inputHash,
      recipe: target.recipe
    })
  })

type Collection = "regressions" | "campaign"

const locate = Effect.fnUntraced(function*(store: Store, collection: Collection, write: boolean) {
  if (collection !== "regressions" && collection !== "campaign") {
    return yield* Effect.fail(new Error("Unknown case collection"))
  }
  if (write && store.readOnly) return yield* Effect.fail(new Error("regression store is read-only"))
  if (!Internal.relative(store.directory)) return yield* Effect.fail(new Error("invalid regression directory"))
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const stat = (name: string) =>
    fs.lstat(name).pipe(
      Effect.catchIf((e) => e.reason._tag === "NotFound", () => Effect.succeed(undefined))
    )
  let dir = path.resolve(store.root)
  for (const part of store.directory.split("/")) {
    dir = path.join(dir, part)
    const info = yield* stat(dir)
    if (info && info.type !== "Directory") return yield* Effect.fail(new Error("unsafe regression directory"))
    if (!info && write) yield* fs.makeDirectory(dir)
  }
  const file = path.join(dir, collection + ".json")
  const info = yield* stat(file)
  if (info && info.type !== "File") return yield* Effect.fail(new Error("unsafe regression file"))
  return { fs, dir, file }
})

const read = Effect.fnUntraced(function*(store: Store, collection: Collection) {
  const { fs, file } = yield* locate(store, collection, false)
  const bytes = yield* fs.stream(file, { bytesToRead: maxBytes + 1 }).pipe(
    Stream.mkUint8Array,
    Effect.catchIf((e) => e.reason._tag === "NotFound", () => Effect.succeed(undefined))
  )
  if (bytes === undefined) return []
  return yield* Effect.try({
    try: () => {
      if (bytes.byteLength > maxBytes) throw new Error("oversized manifest")
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
      return validate(store.project, JSON.parse(text))
    },
    catch: () => new InvalidManifest({ file })
  })
})

/**
 * Reads a collection in stable order. Reading a missing store creates nothing.
 * Invalid UTF-8 or more than 1 MiB on disk fails with `InvalidManifest`.
 *
 * @stability unstable
 * @category storage
 * @since 4.3.0
 */
export const load = (store: Store, collection: Collection = "regressions") => read(store, collection)

const update = <E, R>(
  store: Store,
  collection: Collection,
  merge: (existing: Array<Case>) => Effect.Effect<ReadonlyArray<Case>, E, R>
) =>
  Effect.scoped(Effect.gen(function*() {
    const { fs, dir, file } = yield* locate(store, collection, true)
    // Fail a competing host writer rather than losing its update. Readers
    // always see a complete manifest, even during cancellation.
    const lock = file + ".lock"
    yield* Effect.acquireRelease(fs.makeDirectory(lock), () => Effect.orDie(fs.remove(lock, { recursive: true })))
    const current = yield* read(store, collection)
    const merged = yield* merge(current)
    const data = yield* Effect.try(() => {
      const manifest = { version: 1, project: store.project, cases: merged }
      const cases = validate(store.project, manifest)
      const text = Internal.canonical({ ...manifest, cases }) + "\n"
      if (encoder.encode(text).length > maxBytes) throw new Error("manifest full")
      return { cases, text }
    })
    if (Internal.canonical(current) !== Internal.canonical(data.cases)) {
      const tmp = yield* fs.makeTempFileScoped({ directory: dir, prefix: ".cases-" })
      yield* fs.writeFileString(tmp, data.text)
      yield* fs.rename(tmp, file)
    }
    return data.cases
  }))

/**
 * Imports or promotes explicit cases without evicting existing regressions.
 *
 * **Gotchas**
 *
 * A killed writer or failed lock removal can leave a `.lock` directory even
 * after the manifest has been replaced. Check that no writer is active before
 * manually removing a stale lock.
 *
 * @stability unstable
 * @category storage
 * @since 4.3.0
 */
export const save = (store: Store, cases: ReadonlyArray<Case>) =>
  update(store, "regressions", (existing) =>
    Effect.try(() => {
      // Deduplicate before enforcing the combined limits so that promoting an
      // existing case is idempotent even when the store is full.
      const incoming = validate(store.project, { version: 1, project: store.project, cases })
      const unique = new Map<string, Case>()
      for (const item of [...existing, ...incoming]) unique.set(Internal.canonical(item), item)
      return Array.from(unique.values())
    }))

/**
 * Re-evaluate passing inputs under the current search strategy, including
 * imports and existing representatives. Return no features for a failed or
 * uninteresting case. Smaller encoded cases get first choice of each feature.
 * Only cases are persisted, never coverage claims from another campaign.
 *
 * @stability unstable
 * @category storage
 * @since 4.3.0
 */
export const saveCampaign = <E, R>(
  store: Store,
  incoming: ReadonlyArray<Case>,
  measure: (item: Case) => Effect.Effect<ReadonlyArray<string>, E, R>
) =>
  update(store, "campaign", (existing) =>
    Effect.gen(function*() {
      const imported = yield* Effect.try(() =>
        validate(store.project, { version: 1, project: store.project, cases: incoming })
      )
      const candidates = new Map<string, Case>()
      for (const item of [...existing, ...imported]) candidates.set(Internal.canonical(item), item)
      const ordered = Array.from(candidates, ([key, item]) => ({ key, item, size: encoder.encode(key).length }))
      ordered.sort((a, b) => a.size - b.size || (a.key < b.key ? -1 : 1))
      const features = new Set<string>()
      const retained: Array<Case> = []
      let bytes = maxBytes -
        encoder.encode(Internal.canonical({ version: 1, project: store.project, cases: [] })).length - 1
      for (const { item, size } of ordered) {
        const observed = yield* measure(item)
        if (
          features.size === 4096 || retained.length === 256 || size + 1 > bytes ||
          !observed.some((key) => !features.has(key))
        ) continue
        retained.push(item)
        bytes -= size + 1
        for (const key of observed) {
          if (features.size === 4096) break
          features.add(key)
        }
      }
      return retained
    }))
