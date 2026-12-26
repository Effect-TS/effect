/**
 * A Vite plugin that compiles imported `.md` files at build time into
 * document modules, so no parser ships to the browser.
 *
 * Each module's default export is the encoded document; decode it with
 * `Markdown.decodeDocument` and render it with `Markdown.view`. Each module
 * also exports `frontmatter`: the checked fields before decoding when a
 * `frontmatter` schema applies to the file and it has a frontmatter block, or
 * `undefined` otherwise. The fields are strings unless `parseFrontmatter` is
 * set. Decode them with the same schema when it transforms them. One schema can
 * apply to every file, or rules can choose one by path. Source outside the
 * vocabulary fails the build with the construct and its line.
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
import * as PathFilter from "../../PathFilter.ts"
import { checkOptions, hasFrontmatter, parseDocument } from "./internal/markdown.ts"
import * as Markdown from "./Markdown.ts"
import * as MarkdownParser from "./MarkdownParser.ts"

/**
 * Configures the shared island vocabulary and frontmatter validation for
 * `markdown`. Pass one frontmatter schema for all files or an ordered list
 * of rules to choose a schema by path.
 *
 * **Details**
 *
 * `parseFrontmatter` replaces the flat `key: value` format for every file, as
 * in `MarkdownParser.Options`. It runs only at build time.
 *
 * `positions` adds the source position of every block and list item to the
 * emitted document, for example to link a section to its lines in a repository.
 *
 * **Gotchas**
 *
 * Parsed fields are emitted with `JSON.stringify`, so `parseFrontmatter`
 * should return only JSON values. A `Date`, for example, becomes a string.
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
  readonly positions?: boolean | undefined
  readonly parseFrontmatter?: MarkdownParser.Options["parseFrontmatter"]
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
  const { frontmatter, inlineIslands, islands, parseFrontmatter, positions } = options
  const rules = isRules(frontmatter)
  const staticOptions: MarkdownParser.Options = rules
    ? { islands, inlineIslands, parseFrontmatter, positions }
    : { islands, inlineIslands, parseFrontmatter, positions, frontmatter }
  checkOptions(staticOptions)
  const optionsFor = rules ? selectByPath(frontmatter, staticOptions) : undefined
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
      const { document, frontmatter: parsedFrontmatter, problems } = parseDocument(
        source,
        optionsFor === undefined ? staticOptions : optionsFor(root, source, id)
      )
      if (problems.length > 0) {
        throw new MarkdownParser.ParseError(problems[0])
      }
      const fields = parsedFrontmatter === undefined ? "undefined" : JSON.stringify(parsedFrontmatter.raw)
      return {
        code: `export default ${
          JSON.stringify(Markdown.encodeDocument(document))
        }\nexport const frontmatter = ${fields}\n`,
        map: null
      }
    }
  }
}

const isRules = (
  frontmatter: Options["frontmatter"]
): frontmatter is ReadonlyArray<FrontmatterRule> => Array.isArray(frontmatter)

const selectByPath = (
  rules: ReadonlyArray<FrontmatterRule>,
  baseOptions: MarkdownParser.Options
) => {
  const compiled = rules.map((rule) => {
    if (rule.schema === undefined) {
      throw new Error(
        "Each `frontmatter` rule must have a `schema`: a Schema struct describing the frontmatter fields."
      )
    }
    checkOptions({ frontmatter: rule.schema })
    return {
      filter: PathFilter.fromInput(rule.files),
      options: { ...baseOptions, frontmatter: rule.schema }
    }
  })
  return (root: string, source: string, id: string): MarkdownParser.Options => {
    const relative = path.relative(root, id).split(path.sep).join("/")
    const inside = !relative.startsWith("../") && !path.isAbsolute(relative)
    const matched = inside
      ? compiled.find((rule) => !PathFilter.excludes(rule.filter, relative))
      : undefined
    if (matched !== undefined) {
      return matched.options
    }
    if (hasFrontmatter(source)) {
      throw new MarkdownParser.ParseError({
        line: 1,
        message: inside
          ? `No \`frontmatter\` rule selects "${relative}", so its frontmatter block (line 1) can't be checked. Add a rule for the file or remove the block.`
          : `"${id}" is outside the Vite root "${root}", and \`frontmatter\` rules only select files under the root, so its frontmatter block (line 1) can't be checked.`
      })
    }
    return baseOptions
  }
}
