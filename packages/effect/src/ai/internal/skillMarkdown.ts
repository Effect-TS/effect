/**
 * Reads the `SKILL.md` format shared by standalone and MCP skills.
 */
import * as Yaml from "../../encoding/Yaml.ts"
import * as Predicate from "../../Predicate.ts"
import * as Result from "../../Result.ts"

const FRONTMATTER = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/

const missing = "SKILL.md must begin with YAML frontmatter holding a mapping"

/**
 * Splits a `SKILL.md` into its frontmatter and instructions, or fails with the
 * reason it has no usable frontmatter.
 *
 * @internal
 */
export const parse = (
  markdown: string
): Result.Result<{ readonly frontmatter: Record<string, unknown>; readonly instructions: string }, string> => {
  const match = FRONTMATTER.exec(markdown)
  if (match === null) return Result.fail(missing)
  // Keep the opening fence, a YAML document marker, so errors name lines of the file.
  const parsed = Yaml.parse(`---\n${match[1]}`)
  if (Result.isFailure(parsed)) {
    return Result.fail(`SKILL.md has invalid YAML frontmatter: ${parsed.failure.message}`)
  }
  if (!Predicate.isObject(parsed.success)) return Result.fail(missing)
  try {
    return Result.succeed({
      // Keep only what JSON carries: `.inf` and `.nan` become `null`.
      frontmatter: JSON.parse(JSON.stringify(parsed.success)),
      instructions: markdown.slice(match[0].length).replace(/^\r?\n/, "")
    })
  } catch {
    return Result.fail("SKILL.md frontmatter cannot be converted to JSON")
  }
}
