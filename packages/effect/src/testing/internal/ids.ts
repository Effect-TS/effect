/** @internal */
import * as Digest from "../../crypto/Digest.ts"

const encoder = new TextEncoder()

/**
 * What the id of a spec of a file is the hash of: its labels, from the root
 * down, or, for a spec without a label (a suite, or a dynamic spec until it is
 * made), the path of its parent and its position among the children of the
 * parent without a label. A spec at the root without a label has the path `[]`.
 *
 * @internal
 */
export type Path = ReadonlyArray<string | number>

/**
 * The id of a spec of a file: the MD5 of `JSON.stringify(path)`, cut to 16
 * hex characters.
 *
 * @internal
 */
export const idOf = (path: Path): string => idFromKey(JSON.stringify(path))

/** @internal */
export const idFromKey = (key: string): string => {
  const digest = Digest.digestSync(Digest.md5, encoder.encode(key))
  let hex = ""
  for (let index = 0; index < 8; index++) hex += digest[index].toString(16).padStart(2, "0")
  return hex
}

/**
 * The id of a spec at the root without a label.
 *
 * @internal
 */
export const rootId: string = idOf([])
