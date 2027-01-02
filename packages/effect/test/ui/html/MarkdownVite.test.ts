import { assert, describe, expect, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { Yaml } from "effect/encoding"
import { Markdown, MarkdownParser } from "effect/ui/html"
import type * as MarkdownVite from "effect/ui/html/MarkdownVite"
import { markdown } from "effect/ui/html/MarkdownVite"
import * as path from "node:path"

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
  it("compiles .md modules into a decodable encoded default export", async () => {
    const result = await transform("# Title", "/site/src/content/about.md")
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

  it("shares canonical CSS across blocks and rebuilds when the source changes", async () => {
    let calls = 0
    const plugin = markdown({
      highlight: async ({ value }) => {
        calls++
        return [[[value[0], "owned"], [
          value.slice(1),
          calls === 1
            ? { color: "red", "font-weight": "bold", background: undefined }
            : { "font-weight": "bold", color: "red" }
        ]]]
      }
    })
    const source = lines("```", "ab", "```", "", "```", "cd", "```")
    const compile = (text: string) => plugin.transform(text, "post.md")
    const [first, second] = await Promise.all([compile(source), compile(source)])
    assert.strictEqual(calls, 2)
    assert.deepStrictEqual(first, second)
    const imports = Array.from(first!.code.matchAll(/import "([^"]+)"/g))
    assert.lengthOf(imports, 1)
    const fresh = markdown()
    const css = fresh.load(fresh.resolveId(imports[0][1])!)!
    assert.match(css, /^\.[\w-]+\{color:red;font-weight:bold\}$/)
    assert.include(first!.code, JSON.stringify(["owned", css.slice(1, css.indexOf("{"))]))
    await compile(source.replace("ab", "ef"))
    assert.strictEqual(calls, 4)
  })

  it("fails the build if highlighting changes the text", async () => {
    const plugin = markdown({ highlight: () => [[["other", "keyword"]]] })
    await expect(plugin.transform("```\ncode\n```", "post.md")).rejects.toThrow(/Highlighted text/)
  })

  it("emits validated frontmatter as a named export", async () => {
    const options: MarkdownParser.Options = {
      frontmatter: Schema.Struct({ title: Schema.String })
    }

    expect(
      (await transform(
        lines("---", "title: My Post", "---", "", "# Title"),
        "/site/src/content/post.md",
        options
      ))?.code
    )
      .toContain("export const frontmatter = {\"title\":\"My Post\"}")
    expect((await transform("# Title", "/site/src/content/about.md", options))?.code)
      .toContain(
        "export const frontmatter = undefined"
      )
  })

  it("validates transforming frontmatter schemas and emits JSON-safe raw string fields", async () => {
    const Page = Schema.Struct({
      title: Schema.String,
      order: Schema.NumberFromString.check(Schema.isFinite()),
      id: Schema.BigIntFromString,
      draft: Schema.BooleanLiterals.pipe(
        Schema.withDecodingDefaultKey(Effect.succeed("false"))
      )
    })
    const plugin = markdown({ frontmatter: Page })
    const compiled = await plugin.transform(
      lines("---", "title: Hello", "order: 3", "id: 9007199254740993", "---", "", "# Hello"),
      "/site/src/content/hello.md"
    )

    expect(compiled?.code.split("\n")[1]).toBe(
      "export const frontmatter = {\"title\":\"Hello\",\"order\":\"3\",\"id\":\"9007199254740993\"}"
    )
    await expect(
      plugin.transform(
        lines("---", "title: Hello", "order: bad", "id: 1", "---"),
        "/site/src/content/bad.md"
      )
    ).rejects.toThrowError(/Invalid frontmatter \(line 3\)/)
    const NonEnumerable = Schema.Struct(
      Object.defineProperty({ title: Schema.String }, "draft", {
        value: Schema.NumberFromString.check(Schema.isFinite())
      })
    )
    await expect(
      markdown({ frontmatter: NonEnumerable }).transform(
        lines("---", "title: A", "draft: bad", "---"),
        "/site/src/content/non-enum.md"
      )
    ).rejects.toThrowError("Unknown frontmatter field \"draft\" (line 3). Allowed fields: title.")
  })

  it("emits the values parseFrontmatter returns", async () => {
    const frontmatter = Schema.Struct({ tags: Schema.Array(Schema.String), order: Schema.Number })
    const source = lines("---", "tags:", "  - a", "order: 3", "---")

    for (const rules of [frontmatter, [{ files: "**", schema: frontmatter }]]) {
      expect(
        (await markdown({ frontmatter: rules, parseFrontmatter: Yaml.parse }).transform(
          source,
          path.resolve("post.md")
        ))?.code
      )
        .toContain("export const frontmatter = {\"tags\":[\"a\"],\"order\":3}")
    }
  })

  it("emits positions when asked to", async () => {
    expect((await transform("# Title", "/site/src/content/about.md", { positions: true }))?.code)
      .toContain("\"position\":{\"start\":{\"line\":1,\"offset\":0},\"end\":{\"line\":1,\"offset\":7}}")
  })

  it("leaves non-markdown modules untouched", () => {
    expect(transform("# Title", "/site/src/main.ts")).toBeUndefined()
    expect(transform("# Title", "/site/src/content/about.md.bak"))
      .toBeUndefined()
  })

  it("fails the build on source outside the vocabulary", async () => {
    await expect(transform("::Conuter", "/site/src/content/post.md")).rejects.toThrowError(
      "Unknown island \"Conuter\" (line 1). Allowed islands: Counter."
    )
    await expect(
      markdown({ inlineIslands: { Kbd: Schema.Struct({}) } })
        .transform("Press :Kbd{x=\"1\"}.", "/site/src/content/post.md")
    ).rejects.toThrowError(/Unknown attribute "x" for inline island "Kbd"/)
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

    it("checks each file against the first rule that selects its root-relative path", async () => {
      const site = plugin([
        { files: ["src/content/blog/**", "!**/README.md"], schema: Blog },
        { files: "**", schema: Docs }
      ])

      await expect(
        site.transform(
          lines("---", "title: Example", "sidebar: Getting started", "---", "", "Example post."),
          "/site/src/content/blog/example.md"
        )
      ).rejects.toThrowError("Unknown frontmatter field \"sidebar\" (line 3). Allowed fields: title, date.")
      expect(
        (await site.transform(
          lines("---", "title: Blog", "sidebar: About", "---"),
          "/site/src/content/blog/README.md"
        ))?.code
      ).toContain("export const frontmatter = {\"title\":\"Blog\",\"sidebar\":\"About\"}")
    })

    it("fails the build only when a file no rule selects has a frontmatter block", async () => {
      const site = plugin([{ files: "src/content/blog/**", schema: Blog }])

      expect((await site.transform("# Notes", "/site/src/notes/draft.md"))?.code)
        .toContain("export const frontmatter = undefined")
      await expect(site.transform(lines("---", "title: Notes", "---"), "/site/src/notes/draft.md")).rejects
        .toThrowError(/src\/notes\/draft\.md/)
      await expect(site.transform(lines("---", "title: Shared", "---"), "/shared/docs/intro.md")).rejects.toThrowError(
        MarkdownParser.ParseError
      )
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
