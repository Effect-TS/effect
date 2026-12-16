import { describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { Assert } from "effect/testing"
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
    Assert.isTrue(result.code.startsWith("export default "))

    const [documentLine = ""] = result.code.split("\n")
    const wire: unknown = JSON.parse(
      documentLine.slice("export default ".length)
    )
    Assert.equals(Markdown.decodeDocument(wire).blocks.map((block) => block._tag), ["Heading"])
    Assert.includes(result.code, "export const frontmatter = undefined")
  })

  it("emits validated frontmatter as a named export", () => {
    const options: MarkdownParser.Options = {
      frontmatter: Schema.Struct({ title: Schema.String })
    }

    Assert.includes(
      transform(
        lines("---", "title: My Post", "---", "", "# Title"),
        "/site/src/content/post.md",
        options
      )?.code ?? "",
      "export const frontmatter = {\"title\":\"My Post\"}"
    )
    Assert.includes(
      transform("# Title", "/site/src/content/about.md", options)?.code ?? "",
      "export const frontmatter = undefined"
    )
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

    Assert.strictEquals(
      compiled?.code.split("\n")[1],
      "export const frontmatter = {\"title\":\"Hello\",\"order\":\"3\",\"id\":\"9007199254740993\"}"
    )
    Assert.match(
      Assert.throws(() =>
        plugin.transform(
          lines("---", "title: Hello", "order: bad", "id: 1", "---"),
          "/site/src/content/bad.md"
        ), Error).message,
      /Invalid frontmatter \(line 3\)/
    )
    const NonEnumerable = Schema.Struct(
      Object.defineProperty({ title: Schema.String }, "draft", {
        value: Schema.NumberFromString.check(Schema.isFinite())
      })
    )
    Assert.includes(
      Assert.throws(() =>
        markdown({ frontmatter: NonEnumerable }).transform(
          lines("---", "title: A", "draft: bad", "---"),
          "/site/src/content/non-enum.md"
        ), Error).message,
      "Unknown frontmatter field \"draft\" (line 3). Allowed fields: title."
    )
  })

  it("leaves non-markdown modules untouched", () => {
    Assert.isUndefined(transform("# Title", "/site/src/main.ts"))
    Assert.isUndefined(transform("# Title", "/site/src/content/about.md.bak"))
  })

  it("fails the build on source outside the vocabulary", () => {
    Assert.includes(
      Assert.throws(() => transform("::Conuter", "/site/src/content/post.md"), Error).message,
      "Unknown island \"Conuter\" (line 1). Allowed islands: Counter."
    )
    Assert.match(
      Assert.throws(() =>
        markdown({ inlineIslands: { Kbd: Schema.Struct({}) } })
          .transform("Press :Kbd{x=\"1\"}.", "/site/src/content/post.md"), Error).message,
      /Unknown attribute "x" for inline island "Kbd"/
    )
  })

  it("checks its options when the plugin is created", () => {
    const malformed = {
      frontmatter: Schema.String
    } as unknown as MarkdownParser.Options

    Assert.match(Assert.throws(() => markdown(malformed), Error).message, /must be a Schema struct/)
    Assert.match(
      Assert.throws(() => markdown({ inlineIslands: { Kbd: Schema.String } } as unknown as MarkdownVite.Options), Error)
        .message,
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

      Assert.includes(
        Assert.throws(() =>
          site.transform(
            lines("---", "title: Example", "sidebar: Getting started", "---", "", "Example post."),
            "/site/src/content/blog/example.md"
          ), Error).message,
        "Unknown frontmatter field \"sidebar\" (line 3). Allowed fields: title, date."
      )
      Assert.includes(
        site.transform(
          lines("---", "title: Blog", "sidebar: About", "---"),
          "/site/src/content/blog/README.md"
        )?.code ?? "",
        "export const frontmatter = {\"title\":\"Blog\",\"sidebar\":\"About\"}"
      )
    })

    it("fails the build only when a file no rule selects has a frontmatter block", () => {
      const site = plugin([{ files: "src/content/blog/**", schema: Blog }])

      Assert.includes(
        site.transform("# Notes", "/site/src/notes/draft.md")?.code ?? "",
        "export const frontmatter = undefined"
      )
      Assert.match(
        Assert.throws(() => site.transform(lines("---", "title: Notes", "---"), "/site/src/notes/draft.md"), Error)
          .message,
        /src\/notes\/draft\.md/
      )
      Assert.throws(
        () => site.transform(lines("---", "title: Shared", "---"), "/shared/docs/intro.md"),
        MarkdownParser.ParseError
      )
    })

    it("checks its rules when the plugin is created", () => {
      Assert.match(
        Assert.throws(() => markdown({ frontmatter: [{ files: "/src/content/blog/**", schema: Blog }] }), Error)
          .message,
        /must be relative/
      )
      Assert.match(
        Assert.throws(() =>
          markdown({
            frontmatter: [{ files: "**", schema: Schema.String }]
          } as unknown as MarkdownVite.Options), Error).message,
        /must be a Schema struct/
      )
      Assert.match(
        Assert.throws(() =>
          markdown({
            frontmatter: [{ files: "src/content/blog/**" }, { files: "**", schema: Docs }]
          } as unknown as MarkdownVite.Options), Error).message,
        /must have a `schema`/
      )
    })
  })
})
