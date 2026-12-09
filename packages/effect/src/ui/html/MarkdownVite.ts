/**
 * A Vite plugin that compiles imported `.md` files at build time into
 * document modules, so no parser ships to the browser.
 *
 * Each module's default export is the encoded document; decode it with
 * `Markdown.decodeDocument` and render it with `Markdown.view`. Each module
 * also exports `frontmatter`: the checked raw string fields when a
 * `frontmatter` schema applies to the file and it has a frontmatter block, or
 * `undefined` otherwise. Decode those strings with the same schema when fields
 * transform past strings. One schema can apply to every file, or rules can
 * choose one by path. Source outside the vocabulary fails the build with the
 * construct and its line.
 *
 * Add `effect/ui/html/MarkdownContent` to `compilerOptions.types` for the
 * `*.md` module types.
 *
 * **Example** (Configuring the plugin)
 *
 * ```ts import.meta.vitest
 * import { markdown } from "effect/ui/html/MarkdownVite"
 * import { Schema } from "effect"
 *
 * // vite.config.ts: export default { plugins: [plugin] }
 * const plugin = markdown({
 *   frontmatter: Schema.Struct({ title: Schema.String }),
 *   islands: { Counter: Schema.Struct({ label: Schema.optionalKey(Schema.String) }) }
 * })
 *
 * const compiled = plugin.transform("---\ntitle: Hello\n---\n\n::Counter", "/posts/hello.md")
 * compiled?.code.split("\n")[1] // => 'export const frontmatter = {"title":"Hello"}'
 * ```
 *
 * @stability experimental
 * @since 4.2.0
 */
import * as path from "node:path"
import { constant } from "../../Function.ts"
import * as PathFilter from "../../PathFilter.ts"
import { parseDocument } from "./internal/markdown.ts"
import * as Markdown from "./Markdown.ts"
import * as MarkdownParser from "./MarkdownParser.ts"

/**
 * Configures the shared island vocabulary and frontmatter validation for
 * `markdown`. Pass one frontmatter schema for all files or an ordered list
 * of rules to choose a schema by path.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Options {
  readonly islands?: Markdown.IslandDefinitions | undefined
  readonly inlineIslands?: Markdown.IslandDefinitions | undefined
  readonly frontmatter?:
    | MarkdownParser.FrontmatterDefinition
    | ReadonlyArray<FrontmatterRule>
    | undefined
}

/**
 * Associates a frontmatter schema with the paths selected by `files`.
 *
 * **Details**
 *
 * `files` takes the same input as `FileSystem.glob` and is matched against
 * `/`-separated paths relative to Vite's root, so `"src/content/blog/**"`
 * selects `<root>/src/content/blog/post.md`. A leading `!` excludes paths,
 * and patterns can't start with `/` or contain `..`.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface FrontmatterRule {
  readonly files: PathFilter.Input
  readonly schema: MarkdownParser.FrontmatterDefinition
}

/**
 * The subset of a Vite plugin that `markdown` returns. It is assignable to
 * Vite's `Plugin` without importing `vite`.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Plugin {
  readonly name: string
  readonly configResolved: (config: { readonly root: string }) => void
  readonly transform: (
    source: string,
    id: string
  ) => TransformResult | undefined
}

/**
 * The module code a `.md` file compiles to.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface TransformResult {
  readonly code: string
  readonly map: null
}

/**
 * Creates the Vite plugin. It transforms module ids ending in `.md` and
 * leaves every other module untouched. Options are checked once, here.
 *
 * **Details**
 *
 * The first rule that selects a file supplies its frontmatter schema. Add a
 * trailing `{ files: "**", schema }` as a fallback for paths that pattern
 * matches. Rules cannot select files outside Vite's root.
 *
 * An unmatched file with a frontmatter block fails the build. Files without
 * a block export `frontmatter = undefined`, even when a rule selects them.
 *
 * **Example** (Choosing a frontmatter schema by path)
 *
 * ```ts import.meta.vitest
 * import { markdown } from "effect/ui/html/MarkdownVite"
 * import { Schema } from "effect"
 *
 * const plugin = markdown({
 *   frontmatter: [
 *     {
 *       files: ["src/content/blog/**", "!**\/README.md"],
 *       schema: Schema.Struct({ title: Schema.String, date: Schema.String })
 *     },
 *     { files: "**", schema: Schema.Struct({ title: Schema.String }) }
 *   ]
 * })
 * plugin.configResolved({ root: "/site" })
 *
 * const compiled = plugin.transform("---\ntitle: About\n---", "/site/src/content/blog/README.md")
 * compiled?.code.split("\n")[1] // => 'export const frontmatter = {"title":"About"}'
 * ```
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const markdown = (options: Options = {}): Plugin => {
  const { frontmatter, inlineIslands, islands } = options
  MarkdownParser.parseMarkdown("", { islands, inlineIslands })
  const schemaFor: (root: string, id: string) => SelectedFrontmatter = isRules(frontmatter)
    ? selectByPath(frontmatter)
    : constant({ frontmatter: checked(frontmatter) })
  let root = path.resolve()
  return {
    name: "effect-ui-markdown",
    configResolved(config) {
      root = config.root
    },
    transform(source, id) {
      if (!id.endsWith(".md")) {
        return undefined
      }
      const { document, problems, rawFrontmatter } = parseDocument(source, {
        islands,
        inlineIslands,
        ...schemaFor(root, id)
      })
      if (problems.length > 0) {
        throw new MarkdownParser.ParseError(problems[0])
      }
      const fields = rawFrontmatter === undefined ? "undefined" : JSON.stringify(rawFrontmatter)
      return {
        code: `export default ${
          JSON.stringify(Markdown.encodeDocument(document))
        }\nexport const frontmatter = ${fields}\n`,
        map: null
      }
    }
  }
}

interface SelectedFrontmatter {
  readonly frontmatter: MarkdownParser.FrontmatterDefinition | undefined
  readonly missingFrontmatterMessage?: string | undefined
}

const isRules = (
  frontmatter: Options["frontmatter"]
): frontmatter is ReadonlyArray<FrontmatterRule> => Array.isArray(frontmatter)

const checked = (
  schema: MarkdownParser.FrontmatterDefinition | undefined
): MarkdownParser.FrontmatterDefinition | undefined => {
  MarkdownParser.parseMarkdown("", { frontmatter: schema })
  return schema
}

const selectByPath = (rules: ReadonlyArray<FrontmatterRule>) => {
  const compiled = rules.map((rule) => {
    if (rule.schema === undefined) {
      throw new Error(
        "Each `frontmatter` rule must have a `schema`: a Schema struct describing the frontmatter fields."
      )
    }
    return { filter: PathFilter.fromInput(rule.files), schema: checked(rule.schema) }
  })
  return (root: string, id: string): SelectedFrontmatter => {
    const relative = path.relative(root, id).split(path.sep).join("/")
    const inside = !relative.startsWith("../") && !path.isAbsolute(relative)
    const schema = inside
      ? compiled.find((rule) => !PathFilter.excludes(rule.filter, relative))?.schema
      : undefined
    if (schema !== undefined) {
      return { frontmatter: schema }
    }
    return {
      frontmatter: undefined,
      missingFrontmatterMessage: inside
        ? `No \`frontmatter\` rule selects "${relative}", so its frontmatter block (line 1) can't be checked. Add a rule for the file or remove the block.`
        : `"${id}" is outside the Vite root "${root}", and \`frontmatter\` rules only select files under the root, so its frontmatter block (line 1) can't be checked.`
    }
  }
}
