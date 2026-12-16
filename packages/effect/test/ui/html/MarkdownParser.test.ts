import { describe, expect, it } from "@effect/vitest"
import { DateTime, Effect, Option, Result, Schema } from "effect"
import { Assert } from "effect/testing"
import { Markdown, MarkdownParser } from "effect/ui/html"

const { parseMarkdownLenient } = MarkdownParser

const parseMarkdown = (source: string, options?: MarkdownParser.Options) =>
  Result.getOrThrow(MarkdownParser.parseMarkdown(source, options))

const parseMarkdownWithFrontmatter = <
  F extends MarkdownParser.FrontmatterDefinition | undefined = undefined
>(
  source: string,
  options?: MarkdownParser.Options<F>
) => Result.getOrThrow(MarkdownParser.parseMarkdownWithFrontmatter(source, options))

const lines = (...sourceLines: ReadonlyArray<string>): string => sourceLines.join("\n")

describe("parseMarkdown", { concurrent: false }, () => {
  it("parses GFM strikethrough and tables with column alignments", () => {
    const row = (...cells: ReadonlyArray<string>) => ({
      _tag: "TableRow",
      cells: cells.map((value) => ({
        _tag: "TableCell",
        content: [{ _tag: "Text", value }]
      }))
    })

    Assert.equals<unknown>(
      parseMarkdown(
        lines(
          "Some ~~loss~~.",
          "",
          "| Stock | Speed |",
          "| :--- | ---: |",
          "| Portra | 400 |",
          "| Ektar | 100 |"
        )
      ).blocks,
      [
        {
          _tag: "Paragraph",
          content: [
            { _tag: "Text", value: "Some " },
            { _tag: "Strikethrough", content: [{ _tag: "Text", value: "loss" }] },
            { _tag: "Text", value: "." }
          ]
        },
        {
          _tag: "Table",
          alignments: ["Left", "Right"],
          headerRow: row("Stock", "Speed"),
          bodyRows: [row("Portra", "400"), row("Ektar", "100")]
        }
      ]
    )
  })

  it("parses leaf and container islands and validates declared island attributes", () => {
    const document = parseMarkdown(
      lines(
        "::Counter{label=\"Clicks\"}",
        "",
        ":::Note",
        "Nested *prose* inside.",
        ":::"
      ),
      {
        islands: {
          Counter: Schema.Struct({ label: Schema.optionalKey(Schema.String) }),
          Note: Schema.Struct({})
        }
      }
    )

    Assert.equals(document.blocks, [
      {
        _tag: "Island",
        name: "Counter",
        attributes: { label: "Clicks" },
        blocks: []
      },
      {
        _tag: "Island",
        name: "Note",
        attributes: {},
        blocks: [
          {
            _tag: "Paragraph",
            content: [
              { _tag: "Text", value: "Nested " },
              { _tag: "Emphasis", content: [{ _tag: "Text", value: "prose" }] },
              { _tag: "Text", value: " inside." }
            ]
          }
        ]
      }
    ])
  })

  it("parses inline islands with phrasing labels wherever inline content is parsed", () => {
    const text = (value: string) => ({ _tag: "Text", value })
    const island = (
      name: string,
      attributes: Record<string, string>,
      ...content: ReadonlyArray<object>
    ) => ({ _tag: "InlineIsland", name, attributes, content })
    const cell = (...content: ReadonlyArray<object>) => ({ _tag: "TableCell", content })
    const url = (value: string) => ({ _tag: "Link", url: value, title: Option.none(), content: [text(value)] })

    Assert.equals<unknown>(
      parseMarkdown(
        lines(
          "Kill the :ZombieTooltip{zombie=\"mangler\"} first, hold :Kbd[**Shift**], [see :Kbd[F1]](/help) ![press :Kbd[Esc]](/esc.png).",
          "",
          "| Enemy | Weakness |",
          "| --- | --- |",
          "| :ZombieTooltip[the *mangler*]{zombie=\"mangler\"} | Fire |",
          "",
          ":Kbd[https://example.com/?f[a[b]]=1]{}"
        ),
        {
          inlineIslands: {
            ZombieTooltip: Schema.Struct({ zombie: Schema.String }),
            Kbd: Schema.Struct({})
          }
        }
      ).blocks,
      [
        {
          _tag: "Paragraph",
          content: [
            text("Kill the "),
            island("ZombieTooltip", { zombie: "mangler" }),
            text(" first, hold "),
            island("Kbd", {}, { _tag: "Strong", content: [text("Shift")] }),
            text(", "),
            {
              _tag: "Link",
              url: "/help",
              title: Option.none(),
              content: [text("see "), island("Kbd", {}, text("F1"))]
            },
            text(" "),
            { _tag: "Image", url: "/esc.png", alt: "press Esc", title: Option.none() },
            text(".")
          ]
        },
        {
          _tag: "Table",
          alignments: ["None", "None"],
          headerRow: { _tag: "TableRow", cells: [cell(text("Enemy")), cell(text("Weakness"))] },
          bodyRows: [{
            _tag: "TableRow",
            cells: [
              cell(
                island(
                  "ZombieTooltip",
                  { zombie: "mangler" },
                  text("the "),
                  { _tag: "Emphasis", content: [text("mangler")] }
                )
              ),
              cell(text("Fire"))
            ]
          }]
        },
        {
          _tag: "Paragraph",
          content: [island("Kbd", {}, url("https://example.com/?f[a[b]]=1"))]
        }
      ]
    )
  })

  it("reads island attributes with spaces around =, merged classes, and literal backslashes", () => {
    const Counter = Schema.Struct({
      label: Schema.optionalKey(Schema.String),
      step: Schema.optionalKey(Schema.String),
      class: Schema.optionalKey(Schema.String)
    })

    Assert.equals(
      parseMarkdown(
        "::Counter{label = \"C:\\dir &amp; more\" step= '2' .wide class=tall}",
        { islands: { Counter } }
      )
        .blocks,
      [
        {
          _tag: "Island",
          name: "Counter",
          attributes: { label: "C:\\dir & more", step: "2", class: "wide tall" },
          blocks: []
        }
      ]
    )
  })

  it("rejects malformed island attribute blocks", () => {
    Assert.includes(
      Assert.throws(() => parseMarkdown("::Counter{label=}"), Error).message,
      "Malformed attributes {label=} on island \"Counter\" (line 1). Write each attribute as name=\"value\", separated by spaces."
    )
    Assert.match(Assert.throws(() => parseMarkdown("::Counter{a=\"x\"b=\"y\"}"), Error).message, /Malformed attributes/)
  })

  it("accepts island names with repeated - or _ and an empty leaf label", () => {
    Assert.equals(parseMarkdown(lines("::film--strip[]", "", "::film__strip")).blocks, [
      { _tag: "Island", name: "film--strip", attributes: {}, blocks: [] },
      { _tag: "Island", name: "film__strip", attributes: {}, blocks: [] }
    ])
  })

  it("ends a bare URL before a trailing entity-like reference", () => {
    Assert.equals(parseMarkdown("www.google.com/search?q=commonmark&hl;").blocks, [
      {
        _tag: "Paragraph",
        content: [
          {
            _tag: "Link",
            url: "http://www.google.com/search?q=commonmark",
            title: Option.none(),
            content: [{
              _tag: "Text",
              value: "www.google.com/search?q=commonmark"
            }]
          },
          { _tag: "Text", value: "&hl;" }
        ]
      }
    ])
  })

  it("links a bare email unless its @ is escaped", () => {
    const paragraph = (source: string) => parseMarkdown(source).blocks[0]
    Assert.equals(paragraph("x@b.co"), {
      _tag: "Paragraph",
      content: [{
        _tag: "Link",
        url: "mailto:x@b.co",
        title: Option.none(),
        content: [{ _tag: "Text", value: "x@b.co" }]
      }]
    })
    for (const source of ["x\\@b.co", "x&#64;b.co"]) {
      Assert.equals(paragraph(source), {
        _tag: "Paragraph",
        content: [{ _tag: "Text", value: "x@b.co" }]
      })
    }
  })

  it("splits a table cell after an escaped backslash and ends the table at an indented line", () => {
    Assert.equals(
      parseMarkdown(lines("| a | b |", "| - | - |", "| x\\\\| y |", "    code"))
        .blocks,
      [
        {
          _tag: "Table",
          alignments: ["None", "None"],
          headerRow: {
            _tag: "TableRow",
            cells: [{
              _tag: "TableCell",
              content: [{ _tag: "Text", value: "a" }]
            }, {
              _tag: "TableCell",
              content: [{ _tag: "Text", value: "b" }]
            }]
          },
          bodyRows: [{
            _tag: "TableRow",
            cells: [{
              _tag: "TableCell",
              content: [{ _tag: "Text", value: "x\\" }]
            }, {
              _tag: "TableCell",
              content: [{ _tag: "Text", value: "y" }]
            }]
          }]
        },
        {
          _tag: "CodeBlock",
          language: Option.none(),
          meta: Option.none(),
          value: "code"
        }
      ]
    )
  })

  it("round-trips through the JSON wire form", () => {
    const document = parseMarkdown(
      lines(
        "# Title",
        "",
        "Prose with a [link](https://example.com) and :Kbd[*Shift*]{size=\"s\"}.",
        "",
        "3. starts at three",
        "",
        "::Counter{label=\"Clicks\"}"
      )
    )
    const wire: unknown = JSON.parse(
      JSON.stringify(Markdown.encodeDocument(document))
    )

    Assert.equals(Markdown.decodeDocument(wire), document)
  })

  it("rejects non-Struct island definitions", () => {
    const message = "Island \"Counter\" in the Markdown options must map to a Schema struct describing its attributes."

    Assert.includes(
      Assert.throws(() =>
        parseMarkdown(
          "::Counter",
          { islands: { Counter: ["label"] } } as unknown as MarkdownParser.Options
        ), Error).message,
      message
    )
    Assert.includes(
      Assert.throws(() =>
        parseMarkdown(
          "::Counter",
          {
            islands: { Counter: Schema.String }
          } as unknown as MarkdownParser.Options
        ), Error).message,
      message
    )
  })

  it("rejects island names missing from the declared islands", () => {
    Assert.includes(
      Assert.throws(() =>
        parseMarkdown("::Conuter", {
          islands: { Counter: Schema.Struct({}), Note: Schema.Struct({}) }
        }), Error).message,
      "Unknown island \"Conuter\" (line 1). Allowed islands: Counter, Note."
    )
  })

  it("rejects unknown island attributes", () => {
    Assert.includes(
      Assert.throws(() =>
        parseMarkdown("::Counter{labl=\"Clicks\"}", {
          islands: {
            Counter: Schema.Struct({ label: Schema.optionalKey(Schema.String) })
          }
        }), Error).message,
      "Unknown attribute \"labl\" for island \"Counter\" (line 1). Allowed attributes: label."
    )
    Assert.includes(
      Assert.throws(() =>
        parseMarkdown(lines(":::Note{tone=\"calm\"}", "Prose.", ":::"), {
          islands: { Note: Schema.Struct({}) }
        }), Error).message,
      "Unknown attribute \"tone\" for island \"Note\" (line 1). It takes no attributes."
    )
  })

  it("rejects attribute values outside the island schema", () => {
    Assert.match(
      Assert.throws(() =>
        parseMarkdown("::Counter", {
          islands: { Counter: Schema.Struct({ label: Schema.String }) }
        }), Error).message,
      /Invalid attributes for island "Counter" \(line 1\)/
    )
  })

  it("validates inline islands against the inline islands only", () => {
    const islands = { Callout: Schema.Struct({}) }
    const inlineIslands = { ZombieTooltip: Schema.Struct({ zombie: Schema.String }) }

    Assert.includes(
      Assert.throws(() => parseMarkdown("Kill the :Zombie{} first.", { islands, inlineIslands }), Error).message,
      "Unknown inline island \"Zombie\" (line 1). Allowed inline islands: ZombieTooltip."
    )
    Assert.match(
      Assert.throws(() => parseMarkdown("A :Callout[note] here.", { islands, inlineIslands }), Error).message,
      /Unknown inline island "Callout" \(line 1\).*`::Callout`/
    )
    for (const source of ["A :ZombieTooltip{zombie=\"x}.", "A :ZombieTooltip[a]{zombie=\"x}."]) {
      Assert.match(Assert.throws(() => parseMarkdown(source, { inlineIslands }), Error).message, /Malformed attributes/)
    }
    Assert.match(
      Assert.throws(() => parseMarkdown("Press :Kbd{} now.", { islands }), Error).message,
      /Unknown inline island "Kbd"/
    )
  })

  it("rejects a block island written in inline position", () => {
    Assert.match(
      Assert.throws(
        () =>
          parseMarkdown(
            lines("| Enemy | Weakness |", "| --- | --- |", "| ::ZombieTooltip{zombie=\"mangler\"} | Fire |")
          ),
        Error
      ).message,
      /"ZombieTooltip".*\(line 3\).*own line.*`:ZombieTooltip\{/
    )
    Assert.equals(parseMarkdown("Style ::before and call std::vector{1}.").blocks, [
      {
        _tag: "Paragraph",
        content: [{ _tag: "Text", value: "Style ::before and call std::vector{1}." }]
      }
    ])
  })

  it("keeps a bare :name in prose as text", () => {
    Assert.equals(parseMarkdown("Meet at 10:30, see :Counter.").blocks, [
      {
        _tag: "Paragraph",
        content: [{ _tag: "Text", value: "Meet at 10:30, see :Counter." }]
      }
    ])
  })

  it("rejects a line holding only :Name as a mistyped island", () => {
    for (const line of [":Counter", "  :Counter", "\t:Counter"]) {
      Assert.match(
        Assert.throws(() => parseMarkdown(lines("Prose.", line)), Error).message,
        /\(line 2\).*`::Counter`.*`:Counter\{\}`/
      )
    }
  })

  it("keeps a :name line inside a multiline code span", () => {
    Assert.equals(parseMarkdown(lines("Try `SELECT", ":name", "FROM users`.")).blocks, [
      {
        _tag: "Paragraph",
        content: [
          { _tag: "Text", value: "Try " },
          { _tag: "InlineCode", value: "SELECT :name FROM users" },
          { _tag: "Text", value: "." }
        ]
      }
    ])
  })

  it("keeps a literal :name heading or table cell as text", () => {
    const text = (value: string) => [{ _tag: "Text", value }]

    Assert.equals<unknown>(
      parseMarkdown(
        lines(
          "# :name",
          "",
          "| Param | Type |",
          "| - | - |",
          "| :name | string |"
        )
      ).blocks,
      [
        { _tag: "Heading", level: 1, content: text(":name") },
        {
          _tag: "Table",
          alignments: ["None", "None"],
          headerRow: {
            _tag: "TableRow",
            cells: [{ _tag: "TableCell", content: text("Param") }, {
              _tag: "TableCell",
              content: text("Type")
            }]
          },
          bodyRows: [{
            _tag: "TableRow",
            cells: [{ _tag: "TableCell", content: text(":name") }, {
              _tag: "TableCell",
              content: text("string")
            }]
          }]
        }
      ]
    )
  })

  it("rejects leaf directive labels", () => {
    Assert.match(
      Assert.throws(() => parseMarkdown("::Counter[Clicks while reading]"), Error).message,
      /Leaf directive labels \(`::Name\[label\]`\) are not supported/
    )
  })

  it("rejects executable URL schemes in links and images", () => {
    Assert.match(
      Assert.throws(() => parseMarkdown("[click](javascript:alert(1))"), Error).message,
      /Unsupported URL scheme in "javascript:alert\(1\)" \(line 1\)/
    )
    Assert.match(
      Assert.throws(() => parseMarkdown("[click](JaVaScRiPt:alert(1))"), Error).message,
      /Unsupported URL scheme/
    )
    Assert.match(
      Assert.throws(() => parseMarkdown("[click](java&#9;script:alert(1))"), Error).message,
      /Unsupported URL scheme/
    )
    Assert.match(
      Assert.throws(() => parseMarkdown("![x](data:image/svg+xml,payload)"), Error).message,
      /Unsupported URL scheme/
    )
  })

  it("accepts relative, fragment, and allowlisted absolute URLs", () => {
    const document = parseMarkdown(
      lines(
        "[relative](./posts)",
        "[fragment](#the-fold)",
        "[absolute](https://example.com)",
        "[email](mailto:devin@example.com)"
      )
    )

    Assert.strictEquals(document.blocks.length, 1)
  })

  it("rejects YAML frontmatter when no frontmatter schema is configured", () => {
    Assert.match(
      Assert.throws(() => parseMarkdown(lines("---", "title: My Post", "---", "", "Prose.")), Error).message,
      /Frontmatter is not supported/
    )
  })

  it("drops block and inline HTML comments, including island fences inside them", () => {
    const options = { islands: { Note: Schema.Struct({}) } }
    const source = lines(
      ":::Note",
      "<!--",
      ":::",
      "-->",
      "- <!-- unclosed",
      ":::",
      ":::Note",
      "<!-- note -->:::",
      "Before<!-- note --> after."
    )
    const expected = parseMarkdown(lines(":::Note", "-", ":::", ":::Note", ":::", "Before after."), options)

    Assert.equals(parseMarkdown(source, options), expected)
    Assert.equals(parseMarkdownLenient(source, options), {
      document: expected,
      frontmatter: Option.none(),
      problems: []
    })
  })

  it("keeps HTML comments in code literal and reports raw HTML after a comment at its line", () => {
    const { document, problems } = parseMarkdownLenient(
      lines("`<!-- span -->`", "```", "<!-- fenced -->", "```", "<!--", "note", "--><div>raw</div>")
    )
    Assert.equals(document.blocks, [
      { _tag: "Paragraph", content: [{ _tag: "InlineCode", value: "<!-- span -->" }] },
      { _tag: "CodeBlock", language: Option.none(), meta: Option.none(), value: "<!-- fenced -->" },
      { _tag: "Paragraph", content: [{ _tag: "Text", value: "<div>raw</div>" }] }
    ])
    Assert.equals(problems.map((problem) => problem.line), [7])
  })

  it("reports the earliest problem with its line as a ParseError", () => {
    try {
      parseMarkdown(
        lines(
          "Fine.",
          "",
          "<b>bold</b> and [x](javascript:void)",
          "",
          "- [ ] task"
        )
      )
      expect.unreachable()
    } catch (error) {
      Assert.instanceOf(error, MarkdownParser.ParseError)
      expect(error).toMatchObject({ _tag: "ParseError", line: 3 })
    }
  })

  it("rejects nesting past 100 levels, counting blocks and inlines together", () => {
    const emphasis = (depth: number) => "*a ".repeat(depth) + "x" + " a*".repeat(depth)
    const tooDeep = { _tag: "ParseError", line: 3, message: expect.stringContaining("more than 100 levels") }

    Assert.doesNotThrow(() => parseMarkdown(">".repeat(100) + " :Badge{}"))
    Assert.doesNotThrow(() => parseMarkdown("- ".repeat(60) + emphasis(40)))
    for (const deep of [">".repeat(101) + " x", ">".repeat(100) + " :Badge[x]", "- ".repeat(60) + emphasis(41)]) {
      expect(() => parseMarkdown(lines("Fine.", "", deep))).toThrowError(expect.objectContaining(tooDeep))
    }
  })

  it("normalizes line endings in text to \\n", () => {
    Assert.equals(parseMarkdown("one\r\ntwo\rthree").blocks, [
      {
        _tag: "Paragraph",
        content: [{ _tag: "Text", value: "one\ntwo\nthree" }]
      }
    ])
  })

  it("keeps Unicode spaces in paragraphs and table cells", () => {
    const text = (value: string) => [{ _tag: "Text", value }]
    for (const space of ["\u00a0", "\u3000"]) {
      Assert.equals<unknown>(
        parseMarkdown(lines(space, "", ` ${space}a${space} `, "", "| a |", "| - |", `| ${space} |`)).blocks,
        [
          { _tag: "Paragraph", content: text(space) },
          { _tag: "Paragraph", content: text(`${space}a${space}`) },
          {
            _tag: "Table",
            alignments: ["None"],
            headerRow: { _tag: "TableRow", cells: [{ _tag: "TableCell", content: text("a") }] },
            bodyRows: [{ _tag: "TableRow", cells: [{ _tag: "TableCell", content: text(space) }] }]
          }
        ]
      )
    }
  })
})

describe("parseMarkdownWithFrontmatter", { concurrent: false }, () => {
  const options: MarkdownParser.Options = {
    frontmatter: Schema.Struct({
      title: Schema.String,
      date: Schema.optionalKey(Schema.String)
    })
  }

  it("extracts validated frontmatter fields, strips surrounding quotes, and returns None when absent", () => {
    const { document, frontmatter } = parseMarkdownWithFrontmatter(
      lines(
        "---",
        "title: \"Colons: allowed\"",
        "date: 2026-08-01",
        "---",
        "",
        "Prose."
      ),
      options
    )

    Assert.equals(frontmatter, Option.some({ title: "Colons: allowed", date: "2026-08-01" }))
    Assert.equals(document.blocks.map((block) => block._tag), [
      "Paragraph"
    ])
    Assert.equals(parseMarkdownWithFrontmatter("# Title", options).frontmatter, Option.none())
  })

  it("strips a leading byte order mark before reading frontmatter and the first block", () => {
    const { document, frontmatter } = parseMarkdownWithFrontmatter(
      lines("\uFEFF---", "title: Notes", "---", "# Heading"),
      options
    )

    Assert.equals(frontmatter, Option.some({ title: "Notes" }))
    Assert.equals(document.blocks.map((block) => block._tag), [
      "Heading"
    ])
    Assert.equals(parseMarkdown("\uFEFF::Counter").blocks, [
      { _tag: "Island", name: "Counter", attributes: {}, blocks: [] }
    ])
  })

  it("rejects entries that are not flat key: value pairs", () => {
    Assert.match(
      Assert.throws(() =>
        parseMarkdownWithFrontmatter(
          lines("---", "tags:", "  - one", "---"),
          options
        ), Error).message,
      /flat `key: value` pairs/
    )
  })

  it("parses field names shared with Object.prototype members", () => {
    const { frontmatter } = parseMarkdownWithFrontmatter(
      lines("---", "toString: yes", "---"),
      {
        frontmatter: Schema.Struct({ toString: Schema.String })
      }
    )

    Assert.equals(frontmatter, Option.some({ toString: "yes" }))
  })

  it("rejects duplicate fields", () => {
    Assert.match(
      Assert.throws(() =>
        parseMarkdownWithFrontmatter(
          lines("---", "title: One", "title: Two", "---"),
          options
        ), Error).message,
      /Duplicate frontmatter field "title"/
    )
  })

  it("rejects fields outside the schema, naming the offending line", () => {
    Assert.match(
      Assert.throws(() =>
        parseMarkdownWithFrontmatter(
          lines("---", "title: My Post", "author: Devin", "---"),
          options
        ), Error).message,
      /Unknown frontmatter field "author" \(line 3\)\. Allowed fields: title, date\./
    )

    const NonEnumerable = Schema.Struct(
      Object.defineProperty({ title: Schema.String }, "draft", {
        value: Schema.NumberFromString.check(Schema.isFinite())
      })
    )
    const source = lines("---", "title: A", "draft: bad", "---")
    const results: ReadonlyArray<Result.Result<unknown, MarkdownParser.ParseError>> = [
      MarkdownParser.parseMarkdown(source, { frontmatter: NonEnumerable }),
      MarkdownParser.parseMarkdownWithFrontmatter(source, { frontmatter: NonEnumerable })
    ]
    for (const result of results) {
      const error = Option.getOrThrow(Result.getFailure(result))
      expect(error).toMatchObject({ _tag: "ParseError", line: 3 })
      Assert.strictEquals(error.message, "Unknown frontmatter field \"draft\" (line 3). Allowed fields: title.")
    }
  })

  it("rejects frontmatter values that fail the schema or miss required fields", () => {
    const strict: MarkdownParser.Options = {
      frontmatter: Schema.Struct({
        title: Schema.String,
        count: Schema.NumberFromString.check(Schema.isFinite())
      })
    }

    Assert.match(
      Assert.throws(() =>
        parseMarkdownWithFrontmatter(
          lines("---", "title: My Post", "count: not-a-number", "---"),
          strict
        ), Error).message,
      /Invalid frontmatter \(line 3\)/
    )
    Assert.match(
      Assert.throws(() =>
        parseMarkdownWithFrontmatter(
          lines("---", "date: 2026-08-01", "---"),
          options
        ), Error).message,
      /Invalid frontmatter/
    )
  })

  it("decodes frontmatter transformations and defaults in strict and lenient parsing", () => {
    const Post = Schema.Struct({
      title: Schema.Trim.pipe(Schema.withDecodingDefaultKey(Effect.succeed("Untitled"))),
      order: Schema.NumberFromString.check(Schema.isFinite()).pipe(
        Schema.withDecodingDefault(Effect.succeed("0"))
      ),
      published: Schema.optionalKey(Schema.DateTimeUtcFromString)
    })
    const source = lines("---", "title: \"  Hello  \"", "order: 3", "published: 2026-08-01", "---", "", "Body.")
    const expected = Option.some({
      title: "Hello",
      order: 3,
      published: DateTime.makeUnsafe("2026-08-01")
    })

    Assert.equals(parseMarkdownWithFrontmatter(source, { frontmatter: Post }).frontmatter, expected)
    expect(parseMarkdownLenient(source, { frontmatter: Post })).toMatchObject({
      frontmatter: expected,
      problems: []
    })
    Assert.equals(
      parseMarkdownWithFrontmatter(lines("---", "---"), { frontmatter: Post }).frontmatter,
      Option.some({ title: "Untitled", order: 0 })
    )

    const invalid = parseMarkdownLenient(
      lines("---", "title: Hello", "order: bad", "---", "", "# Heading"),
      { frontmatter: Post }
    )
    Assert.equals(invalid.frontmatter, Option.none())
    Assert.equals(invalid.document.blocks.map((block) => block._tag), ["Heading"])
    Assert.equals(invalid.problems.map((problem) => problem.line), [3])
  })

  it("returns the parse as a success and the first problem as a ParseError failure", () => {
    const Post = { frontmatter: Schema.Struct({ order: Schema.NumberFromString.check(Schema.isFinite()) }) }
    const valid = lines("---", "order: 3", "---", "", "Body.")
    const invalid = lines("---", "order: bad", "---", "", "<br>")
    const document = { blocks: [{ _tag: "Paragraph", content: [{ _tag: "Text", value: "Body." }] }] }

    Assert.equals<unknown>(MarkdownParser.parseMarkdown(valid, Post), Result.succeed(document))
    Assert.equals<unknown>(
      MarkdownParser.parseMarkdownWithFrontmatter(valid, Post),
      Result.succeed({ document, frontmatter: Option.some({ order: 3 }) })
    )
    const failures: ReadonlyArray<Result.Result<unknown, MarkdownParser.ParseError>> = [
      MarkdownParser.parseMarkdown(invalid, Post),
      MarkdownParser.parseMarkdownWithFrontmatter(invalid, Post)
    ]
    for (const result of failures) {
      const error = Option.getOrThrow(Result.getFailure(result))
      Assert.instanceOf(error, MarkdownParser.ParseError)
      expect(error).toMatchObject({ _tag: "ParseError", line: 2 })
      Assert.match(error.message, /^Invalid frontmatter \(line 2\)/)
    }
  })

  it("rejects a non-Struct frontmatter schema", () => {
    const malformed = {
      frontmatter: Schema.String
    } as unknown as MarkdownParser.Options

    Assert.includes(
      Assert.throws(() => parseMarkdownWithFrontmatter("# Title", malformed), Error).message,
      "The `frontmatter` Markdown option must be a Schema struct describing the frontmatter fields."
    )
  })

  it("keeps body line numbers after the frontmatter block", () => {
    Assert.match(
      Assert.throws(() =>
        parseMarkdownWithFrontmatter(
          lines("---", "title: Post", "---", "", "<br>"),
          options
        ), Error).message,
      /\(line 5\)/
    )
  })
})

describe("parseMarkdownLenient", { concurrent: false }, () => {
  it("keeps unsupported constructs as source text and reports each one by line", () => {
    const source = lines(
      "---",
      "title: Notes",
      "---",
      "",
      "| Step | Note |",
      "| - | - |",
      "| 7 | leak<br>drip |",
      "",
      "[^a]: first",
      "[guide]: /guide",
      "*Title*",
      "===",
      "",
      "[^b]: second",
      "*See* [the guide][guide] and [^a].",
      "",
      "[click](javascript:alert(1)) <span title=\"a@example.com\">",
      "",
      ":a{title=\"} **in**\"} :b[x [y] **in**] *out* https://b.com",
      "",
      ":::Callout",
      "Stay *calm*.",
      ":::"
    )
    const options: MarkdownParser.Options = { islands: { Note: Schema.Struct({}) } }
    const text = (value: string) => ({ _tag: "Text", value })
    const emphasis = (value: string) => ({ _tag: "Emphasis", content: [text(value)] })
    const paragraph = (...content: ReadonlyArray<object>) => ({ _tag: "Paragraph", content })
    const row = (...cells: ReadonlyArray<string>) => ({
      _tag: "TableRow",
      cells: cells.map((value) => ({ _tag: "TableCell", content: [text(value)] }))
    })

    const { document, frontmatter, problems } = parseMarkdownLenient(source, options)

    Assert.equals<unknown>(document.blocks, [
      { _tag: "ThematicBreak" },
      { _tag: "Heading", level: 2, content: [text("title: Notes")] },
      {
        _tag: "Table",
        alignments: ["None", "None"],
        headerRow: row("Step", "Note"),
        bodyRows: [row("7", "leak<br>drip")]
      },
      paragraph(text("[^a]: first\n[guide]: /guide")),
      { _tag: "Heading", level: 1, content: [emphasis("Title")] },
      paragraph(text("[^b]: second\n"), emphasis("See"), text(" [the guide][guide] and [^a].")),
      paragraph(text("[click](javascript:alert(1)) <span title=\"a@example.com\">")),
      paragraph(
        text(":a{title=\"} **in**\"} :b[x [y] **in**] "),
        emphasis("out"),
        text(" "),
        {
          _tag: "Link",
          url: "https://b.com",
          title: Option.none(),
          content: [text("https://b.com")]
        }
      ),
      paragraph(text(":::Callout")),
      paragraph(text("Stay "), emphasis("calm"), text(".")),
      paragraph(text(":::"))
    ])
    Assert.equals(frontmatter, Option.none())
    Assert.equals(problems.map((problem) => problem.line), [1, 7, 9, 10, 14, 15, 15, 17, 17, 19, 19, 21])
    Assert.includes(Assert.throws(() => parseMarkdown(source, options), Error).message, problems[0].message)
    Assert.doesNotThrow(() => Markdown.encodeDocument(document))
  })

  // A quadratic regression exceeds the default timeout. Each family gets its own
  // budget, which keeps headroom on loaded CI runners and names the regressing family.
  describe("parses long runs of one construct in linear time", () => {
    const n = 200_000
    const text = (value: string) => ({ _tag: "Text", value })
    const link = (url: string, ...content: ReadonlyArray<object>) => ({
      _tag: "Link",
      url,
      title: Option.none(),
      content
    })
    const repeat = (count: number, ...nodes: ReadonlyArray<object>) => Array.from({ length: count }, () => nodes).flat()
    const paragraph = (content: ReadonlyArray<object>) => [{ _tag: "Paragraph", content }]
    const spaces = " ".repeat(n)
    // expect(...).toStrictEqual costs more than parsing documents this large.
    const expectBlocks = (source: string, blocks: ReadonlyArray<object>) =>
      Assert.equals<ReadonlyArray<object>>(parseMarkdownLenient(source).document.blocks, blocks)
    const expectProse = (source: string) => expectBlocks(source, paragraph([text(source)]))
    // Catch repeated scans of open brackets and emphasis delimiters for each link.
    const open = "[".repeat(2 * n)
    const stars = "*a ".repeat(n / 2)

    it("block runs and nested lists", () => {
      expectProse("a".repeat(n))
      expectBlocks("# a" + spaces + "b", [{ _tag: "Heading", level: 1, content: [text("a" + spaces + "b")] }])
      expectBlocks("    a" + "\n".repeat(n) + "    b", [
        { _tag: "CodeBlock", language: Option.none(), meta: Option.none(), value: "a" + "\n".repeat(n) + "b" }
      ])
      expectProse("a\n-|-" + spaces + "x")
      expectProse("a|b|c\n-|-\n".repeat(n / 10) + "end")
      // Catch repeated indentation scans across nested list items.
      const lists = Array.from({ length: 99 }, (_, depth) => "  ".repeat(depth) + "-").join("\n")
      let nested: ReadonlyArray<object> = paragraph([text("a" + "\nb".repeat(1500))])
      for (let depth = 0; depth < 99; depth++) {
        nested = [{
          _tag: "List",
          isOrdered: false,
          startNumber: Option.none(),
          items: [{ _tag: "ListItem", checked: Option.none(), blocks: nested }]
        }]
      }
      expectBlocks(lists + " a" + ("\n" + " ".repeat(4000) + "b").repeat(1500), nested)
    })

    it("autolinks", () => {
      expectProse("www._".repeat(n / 5) + "x")
      expectProse("awww.".repeat(n / 5))
      expectBlocks("www.a" + ";".repeat(n), paragraph([link("http://www.a", text("www.a")), text(";".repeat(n))]))
      expectBlocks(
        open + "http://a<".repeat(n / 20),
        paragraph([text(open), ...repeat(n / 20, link("http://a", text("http://a")), text("<"))])
      )
    })

    it("brackets and emphasis", () => {
      expectBlocks(open + "[a](u)".repeat(n / 20), paragraph([text(open), ...repeat(n / 20, link("u", text("a")))]))
      expectBlocks(stars + "[](u)".repeat(n / 4), paragraph([text(stars), ...repeat(n / 4, link("u"))]))
      expectProse("[a](b".repeat(n / 5))
    })

    it("HTML and islands", () => {
      expectProse("x " + "<!--<?<![CDATA[<!a".repeat(n / 8))
      expectProse("x <br>\n".repeat(n / 7) + "x")
      expectProse(":a{".repeat(n / 3))
      expectProse("x ::a{".repeat(n / 6) + "\"}")
    })
  })

  it("keeps nesting past 100 levels as text, reports its line, and round-trips the document", () => {
    const text = (value: string) => ({ _tag: "Text", value })
    const paragraph = (...content: ReadonlyArray<object>) => ({ _tag: "Paragraph", content })
    let quotes: object = paragraph(text(">".repeat(1900) + " x"))
    let emphasis: object = { _tag: "Emphasis", content: [text("a x a")] }
    for (let depth = 1; depth < 100; depth++) {
      emphasis = { _tag: "Emphasis", content: [text("a "), emphasis, text(" a")] }
    }
    for (let depth = 0; depth < 100; depth++) {
      quotes = { _tag: "Blockquote", blocks: [quotes] }
    }

    const { document, problems } = parseMarkdownLenient(
      lines(
        "Fine.",
        "",
        ">".repeat(2000) + " x",
        "",
        "*a ".repeat(2000) + "x" + " a*".repeat(2000)
      )
    )

    Assert.equals<unknown>(document.blocks, [
      paragraph(text("Fine.")),
      quotes,
      paragraph(text("*a ".repeat(1900)), emphasis, text(" a*".repeat(1900)))
    ])
    Assert.equals(problems.map((problem) => problem.line), [3, 5])
    Assert.equals(Markdown.decodeDocument(JSON.parse(JSON.stringify(Markdown.encodeDocument(document)))), document)
  })
})
