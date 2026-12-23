import { describe, expect, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { Markdown, MarkdownParser } from "effect/ui/html"
import type * as MarkdownVite from "effect/ui/html/MarkdownVite"
import { markdown } from "effect/ui/html/MarkdownVite"

const lines = (...sourceLines: ReadonlyArray<string>): string => sourceLines.join("\n")

const transform = (
  source: string,
  id: string,
  options: MarkdownParser.Options = {
    islands: {
      Counter: Schema.Struct({ label: Schema.optionalKey(Schema.String) })
    }
  }
) => markdown(options).transform(source, id)

describe("markdown", () => {
  it("compiles .md modules into a decodable encoded default export", () => {
    const result = transform("# Title", "/site/src/content/about.md")
    if (result === undefined) {
      throw new Error("Expected the transform to compile the .md module")
    }
    expect(result.code.startsWith("export default ")).toBe(true)

    const [documentLine = ""] = result.code.split("\n")
    const wire: unknown = JSON.parse(
      documentLine.slice("export default ".length)
    )
    expect(Markdown.decodeDocument(wire).blocks.map((block) => block._tag))
      .toStrictEqual(["Heading"])
    expect(result.code).toContain("export const frontmatter = undefined")
  })

  it("emits validated frontmatter as a named export", () => {
    const options: MarkdownParser.Options = {
      frontmatter: Schema.Struct({ title: Schema.String })
    }

    expect(
      transform(
        lines("---", "title: My Post", "---", "", "# Title"),
        "/site/src/content/post.md",
        options
      )?.code
    )
      .toContain("export const frontmatter = {\"title\":\"My Post\"}")
    expect(transform("# Title", "/site/src/content/about.md", options)?.code)
      .toContain(
        "export const frontmatter = undefined"
      )
  })

  it("emits list and nested frontmatter fields read as YAML", () => {
    const options: MarkdownParser.Options = {
      frontmatter: Schema.Struct({
        title: Schema.String,
        tags: Schema.Array(Schema.String),
        author: Schema.Struct({ name: Schema.String })
      })
    }

    expect(
      transform(
        lines("---", "title: My Post", "tags:", "  - effect", "  - ui", "author: {name: Ada}", "---", "", "# Title"),
        "/site/src/content/post.md",
        options
      )?.code.split("\n")[1]
    ).toBe(
      "export const frontmatter = {\"title\":\"My Post\",\"tags\":[\"effect\",\"ui\"],\"author\":{\"name\":\"Ada\"}}"
    )
    expect(() =>
      transform(
        lines("---", "title: My Post", "tags: [effect", "---"),
        "/site/src/content/bad.md",
        options
      )
    ).toThrowError(/^Invalid frontmatter \(line 3\)\./)
  })

  it("validates transforming frontmatter schemas and emits JSON-safe raw string fields", () => {
    const Page = Schema.Struct({
      title: Schema.String,
      order: Schema.NumberFromString.check(Schema.isFinite()),
      id: Schema.BigIntFromString,
      draft: Schema.BooleanLiterals.pipe(
        Schema.withDecodingDefaultKey(Effect.succeed("false"))
      )
    })
    const plugin = markdown({ frontmatter: Page })
    const compiled = plugin.transform(
      lines("---", "title: Hello", "order: 3", "id: 9007199254740993", "---", "", "# Hello"),
      "/site/src/content/hello.md"
    )

    expect(compiled?.code.split("\n")[1]).toBe(
      "export const frontmatter = {\"title\":\"Hello\",\"order\":\"3\",\"id\":\"9007199254740993\"}"
    )
    expect(() =>
      plugin.transform(
        lines("---", "title: Hello", "order: bad", "id: 1", "---"),
        "/site/src/content/bad.md"
      )
    ).toThrowError(/Invalid frontmatter \(line 3\)/)
    const NonEnumerable = Schema.Struct(
      Object.defineProperty({ title: Schema.String }, "draft", {
        value: Schema.NumberFromString.check(Schema.isFinite())
      })
    )
    expect(() =>
      markdown({ frontmatter: NonEnumerable }).transform(
        lines("---", "title: A", "draft: bad", "---"),
        "/site/src/content/non-enum.md"
      )
    ).toThrowError("Unknown frontmatter field \"draft\" (line 3). Allowed fields: title.")
  })

  it("leaves non-markdown modules untouched", () => {
    expect(transform("# Title", "/site/src/main.ts")).toBeUndefined()
    expect(transform("# Title", "/site/src/content/about.md.bak"))
      .toBeUndefined()
  })

  it("fails the build on source outside the vocabulary", () => {
    expect(() => transform("::Conuter", "/site/src/content/post.md"))
      .toThrowError(
        "Unknown island \"Conuter\" (line 1). Allowed islands: Counter."
      )
    expect(() =>
      markdown({ inlineIslands: { Kbd: Schema.Struct({}) } })
        .transform("Press :Kbd{x=\"1\"}.", "/site/src/content/post.md")
    ).toThrowError(/Unknown attribute "x" for inline island "Kbd"/)
  })

  it("checks its options when the plugin is created", () => {
    const malformed = {
      frontmatter: Schema.String
    } as unknown as MarkdownParser.Options

    expect(() => markdown(malformed)).toThrowError(/must be a Schema struct/)
    expect(() => markdown({ inlineIslands: { Kbd: Schema.String } } as unknown as MarkdownVite.Options)).toThrowError(
      /must map to a Schema struct/
    )
  })

  describe("per-path frontmatter", () => {
    const Blog = Schema.Struct({ title: Schema.String, date: Schema.String })
    const Docs = Schema.Struct({ title: Schema.String, sidebar: Schema.optionalKey(Schema.String) })

    const plugin = (frontmatter: MarkdownVite.Options["frontmatter"]) => {
      const created = markdown({ frontmatter })
      created.configResolved({ root: "/site" })
      return created
    }

    it("checks each file against the first rule that selects its root-relative path", () => {
      const site = plugin([
        { files: ["src/content/blog/**", "!**/README.md"], schema: Blog },
        { files: "**", schema: Docs }
      ])

      expect(() =>
        site.transform(
          lines("---", "title: Example", "sidebar: Getting started", "---", "", "Example post."),
          "/site/src/content/blog/example.md"
        )
      ).toThrowError("Unknown frontmatter field \"sidebar\" (line 3). Allowed fields: title, date.")
      expect(
        site.transform(
          lines("---", "title: Blog", "sidebar: About", "---"),
          "/site/src/content/blog/README.md"
        )?.code
      ).toContain("export const frontmatter = {\"title\":\"Blog\",\"sidebar\":\"About\"}")
    })

    it("fails the build only when a file no rule selects has a frontmatter block", () => {
      const site = plugin([{ files: "src/content/blog/**", schema: Blog }])

      expect(site.transform("# Notes", "/site/src/notes/draft.md")?.code)
        .toContain("export const frontmatter = undefined")
      expect(() => site.transform(lines("---", "title: Notes", "---"), "/site/src/notes/draft.md"))
        .toThrowError(/src\/notes\/draft\.md/)
      expect(() => site.transform(lines("---", "title: Shared", "---"), "/shared/docs/intro.md"))
        .toThrowError(MarkdownParser.ParseError)
    })

    it("checks its rules when the plugin is created", () => {
      expect(() => markdown({ frontmatter: [{ files: "/src/content/blog/**", schema: Blog }] }))
        .toThrowError(/must be relative/)
      expect(() =>
        markdown({
          frontmatter: [{ files: "**", schema: Schema.String }]
        } as unknown as MarkdownVite.Options)
      ).toThrowError(/must be a Schema struct/)
      expect(() =>
        markdown({
          frontmatter: [{ files: "src/content/blog/**" }, { files: "**", schema: Docs }]
        } as unknown as MarkdownVite.Options)
      ).toThrowError(/must have a `schema`/)
    })
  })
})
