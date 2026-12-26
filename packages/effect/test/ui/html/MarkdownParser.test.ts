import { assert, describe, expect, it } from "@effect/vitest"
import { deepStrictEqual } from "@effect/vitest/utils"
import { DateTime, Effect, Option, Result, Schema } from "effect"
import { Yaml } from "effect/encoding"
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

    expect(
      parseMarkdown(
        lines(
          "Some ~~loss~~.",
          "",
          "| Stock | Speed |",
          "| :--- | ---: |",
          "| Portra | 400 |",
          "| Ektar | 100 |"
        )
      ).blocks
    ).toStrictEqual([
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
    ])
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

    expect(document.blocks).toStrictEqual([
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

    expect(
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
      ).blocks
    ).toStrictEqual([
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
    ])
  })

  it("reads island attributes with spaces around =, merged classes, and literal backslashes", () => {
    const Counter = Schema.Struct({
      label: Schema.optionalKey(Schema.String),
      step: Schema.optionalKey(Schema.String),
      class: Schema.optionalKey(Schema.String)
    })

    expect(
      parseMarkdown(
        "::Counter{label = \"C:\\dir &amp; more\" step= '2' .wide class=tall}",
        { islands: { Counter } }
      )
        .blocks
    ).toStrictEqual([
      {
        _tag: "Island",
        name: "Counter",
        attributes: { label: "C:\\dir & more", step: "2", class: "wide tall" },
        blocks: []
      }
    ])
  })

  it("rejects malformed island attribute blocks", () => {
    expect(() => parseMarkdown("::Counter{label=}")).toThrowError(
      "Malformed attributes {label=} on island \"Counter\" (line 1). Write each attribute as name=\"value\", separated by spaces."
    )
    expect(() => parseMarkdown("::Counter{a=\"x\"b=\"y\"}")).toThrowError(
      /Malformed attributes/
    )
  })

  it("accepts island names with repeated - or _ and an empty leaf label", () => {
    expect(parseMarkdown(lines("::film--strip[]", "", "::film__strip")).blocks)
      .toStrictEqual([
        { _tag: "Island", name: "film--strip", attributes: {}, blocks: [] },
        { _tag: "Island", name: "film__strip", attributes: {}, blocks: [] }
      ])
  })

  it("ends a bare URL before a trailing entity-like reference", () => {
    expect(parseMarkdown("www.google.com/search?q=commonmark&hl;").blocks)
      .toStrictEqual([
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
    expect(paragraph("x@b.co")).toStrictEqual({
      _tag: "Paragraph",
      content: [{
        _tag: "Link",
        url: "mailto:x@b.co",
        title: Option.none(),
        content: [{ _tag: "Text", value: "x@b.co" }]
      }]
    })
    for (const source of ["x\\@b.co", "x&#64;b.co"]) {
      expect(paragraph(source)).toStrictEqual({
        _tag: "Paragraph",
        content: [{ _tag: "Text", value: "x@b.co" }]
      })
    }
  })

  it("ignores a reference definition whose URL has unbalanced parentheses", () => {
    const link = (value: string) => ({
      _tag: "Link" as const,
      url: "/right(1))",
      title: Option.none(),
      content: [{ _tag: "Text" as const, value }]
    })

    assert.deepStrictEqual(parseMarkdown(lines("[map][id]", "", "[id]: /wrong)", "", "[id]: /right(1)\\)")).blocks, [
      { _tag: "Paragraph", content: [link("map")] },
      { _tag: "Paragraph", content: [link("id"), { _tag: "Text", value: ": /wrong)" }] }
    ])
  })

  it("splits a table cell after an escaped backslash and ends the table at an indented line", () => {
    expect(
      parseMarkdown(lines("| a | b |", "| - | - |", "| x\\\\| y |", "    code"))
        .blocks
    ).toStrictEqual([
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
    ])
  })

  it("pads short table body rows with empty cells and drops excess cells", () => {
    const source = lines(
      "| a | b | c |",
      "| :--- | :---: | ---: |",
      "| 1 |",
      "| 1 | 2 | 3 | 4 |"
    )
    const text = (value: string): ReadonlyArray<Markdown.Inline> => [{ _tag: "Text", value }]
    const expected: ReadonlyArray<Markdown.Block> = [
      {
        _tag: "Table",
        alignments: ["Left", "Center", "Right"],
        headerRow: {
          _tag: "TableRow",
          cells: [
            { _tag: "TableCell", content: text("a") },
            { _tag: "TableCell", content: text("b") },
            { _tag: "TableCell", content: text("c") }
          ]
        },
        bodyRows: [
          {
            _tag: "TableRow",
            cells: [
              { _tag: "TableCell", content: text("1") },
              { _tag: "TableCell", content: [] },
              { _tag: "TableCell", content: [] }
            ]
          },
          {
            _tag: "TableRow",
            cells: [
              { _tag: "TableCell", content: text("1") },
              { _tag: "TableCell", content: text("2") },
              { _tag: "TableCell", content: text("3") }
            ]
          }
        ]
      }
    ]

    assert.deepStrictEqual(parseMarkdown(source).blocks, expected)
    assert.deepStrictEqual(parseMarkdownLenient(source).document.blocks, expected)
  })

  it("ends a table at the row that exceeds the document's padding limit", () => {
    // Each body row is missing 999 cells, so 65 rows fit in the limit of 65,536.
    const table = lines("|a".repeat(1000), "|-".repeat(1000), ...Array<string>(40).fill("| x |"))
    const { document, problems } = parseMarkdownLenient(lines(table, "", table))

    assert.deepStrictEqual(
      document.blocks.map((block) => block._tag === "Table" ? block.bodyRows.length : block),
      [40, 25, {
        _tag: "Paragraph",
        content: [{ _tag: "Text", value: Array<string>(15).fill("| x |").join("\n") }]
      }]
    )
    assert.deepStrictEqual(problems.map((problem) => problem.line), [71])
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

    expect(Markdown.decodeDocument(wire)).toStrictEqual(document)
  })

  it("rejects non-Struct island definitions", () => {
    const message = "Island \"Counter\" in the Markdown options must map to a Schema struct describing its attributes."

    expect(() =>
      parseMarkdown(
        "::Counter",
        { islands: { Counter: ["label"] } } as unknown as MarkdownParser.Options
      )
    )
      .toThrowError(message)
    expect(() =>
      parseMarkdown(
        "::Counter",
        {
          islands: { Counter: Schema.String }
        } as unknown as MarkdownParser.Options
      )
    ).toThrowError(message)
  })

  it("rejects island names missing from the declared islands", () => {
    expect(() =>
      parseMarkdown("::Conuter", {
        islands: { Counter: Schema.Struct({}), Note: Schema.Struct({}) }
      })
    )
      .toThrowError(
        "Unknown island \"Conuter\" (line 1). Allowed islands: Counter, Note."
      )
  })

  it("rejects unknown island attributes", () => {
    expect(() =>
      parseMarkdown("::Counter{labl=\"Clicks\"}", {
        islands: {
          Counter: Schema.Struct({ label: Schema.optionalKey(Schema.String) })
        }
      })
    ).toThrowError(
      "Unknown attribute \"labl\" for island \"Counter\" (line 1). Allowed attributes: label."
    )
    expect(() =>
      parseMarkdown(lines(":::Note{tone=\"calm\"}", "Prose.", ":::"), {
        islands: { Note: Schema.Struct({}) }
      })
    ).toThrowError(
      "Unknown attribute \"tone\" for island \"Note\" (line 1). It takes no attributes."
    )
  })

  it("rejects attribute values outside the island schema", () => {
    expect(() =>
      parseMarkdown("::Counter", {
        islands: { Counter: Schema.Struct({ label: Schema.String }) }
      })
    )
      .toThrowError(/Invalid attributes for island "Counter" \(line 1\)/)
  })

  it("validates inline islands against the inline islands only", () => {
    const islands = { Callout: Schema.Struct({}) }
    const inlineIslands = { ZombieTooltip: Schema.Struct({ zombie: Schema.String }) }

    expect(() => parseMarkdown("Kill the :Zombie{} first.", { islands, inlineIslands }))
      .toThrowError("Unknown inline island \"Zombie\" (line 1). Allowed inline islands: ZombieTooltip.")
    expect(() => parseMarkdown("A :Callout[note] here.", { islands, inlineIslands }))
      .toThrowError(/Unknown inline island "Callout" \(line 1\).*`::Callout`/)
    for (const source of ["A :ZombieTooltip{zombie=\"x}.", "A :ZombieTooltip[a]{zombie=\"x}."]) {
      expect(() => parseMarkdown(source, { inlineIslands })).toThrowError(/Malformed attributes/)
    }
    expect(() => parseMarkdown("Press :Kbd{} now.", { islands }))
      .toThrowError(/Unknown inline island "Kbd"/)
  })

  it("rejects a block island written in inline position", () => {
    expect(() =>
      parseMarkdown(lines("| Enemy | Weakness |", "| --- | --- |", "| ::ZombieTooltip{zombie=\"mangler\"} | Fire |"))
    ).toThrowError(/"ZombieTooltip".*\(line 3\).*own line.*`:ZombieTooltip\{/)
    expect(parseMarkdown("Style ::before and call std::vector{1}.").blocks).toStrictEqual([
      {
        _tag: "Paragraph",
        content: [{ _tag: "Text", value: "Style ::before and call std::vector{1}." }]
      }
    ])
  })

  it("keeps a bare :name in prose as text", () => {
    expect(parseMarkdown("Meet at 10:30, see :Counter.").blocks).toStrictEqual([
      {
        _tag: "Paragraph",
        content: [{ _tag: "Text", value: "Meet at 10:30, see :Counter." }]
      }
    ])
  })

  it("rejects a line holding only :Name as a mistyped island", () => {
    for (const line of [":Counter", "  :Counter", "\t:Counter"]) {
      expect(() => parseMarkdown(lines("Prose.", line))).toThrowError(
        /\(line 2\).*`::Counter`.*`:Counter\{\}`/
      )
    }
  })

  it("keeps a :name line inside a multiline code span", () => {
    expect(parseMarkdown(lines("Try `SELECT", ":name", "FROM users`.")).blocks)
      .toStrictEqual([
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

    expect(
      parseMarkdown(
        lines(
          "# :name",
          "",
          "| Param | Type |",
          "| - | - |",
          "| :name | string |"
        )
      ).blocks
    )
      .toStrictEqual([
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
      ])
  })

  it("rejects leaf directive labels", () => {
    expect(() => parseMarkdown("::Counter[Clicks while reading]")).toThrowError(
      /Leaf directive labels \(`::Name\[label\]`\) are not supported/
    )
  })

  it("rejects executable URL schemes in links and images", () => {
    expect(() => parseMarkdown("[click](javascript:alert(1))")).toThrowError(
      /Unsupported URL scheme in "javascript:alert\(1\)" \(line 1\)/
    )
    expect(() => parseMarkdown("[click](JaVaScRiPt:alert(1))")).toThrowError(
      /Unsupported URL scheme/
    )
    expect(() => parseMarkdown("[click](java&#9;script:alert(1))"))
      .toThrowError(/Unsupported URL scheme/)
    expect(() => parseMarkdown("![x](data:image/svg+xml,payload)"))
      .toThrowError(/Unsupported URL scheme/)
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

    expect(document.blocks).toHaveLength(1)
  })

  it("rejects YAML frontmatter when no frontmatter schema is configured", () => {
    expect(() => parseMarkdown(lines("---", "title: My Post", "---", "", "Prose."))).toThrowError(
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

    expect(parseMarkdown(source, options)).toStrictEqual(expected)
    expect(parseMarkdownLenient(source, options)).toStrictEqual({
      document: expected,
      frontmatter: Option.none(),
      problems: []
    })
  })

  it("keeps HTML comments in code literal and reports raw HTML after a comment at its line", () => {
    const { document, problems } = parseMarkdownLenient(
      lines("`<!-- span -->`", "```", "<!-- fenced -->", "```", "<!--", "note", "--><div>raw</div>")
    )
    expect(document.blocks).toStrictEqual([
      { _tag: "Paragraph", content: [{ _tag: "InlineCode", value: "<!-- span -->" }] },
      { _tag: "CodeBlock", language: Option.none(), meta: Option.none(), value: "<!-- fenced -->" },
      { _tag: "Paragraph", content: [{ _tag: "Text", value: "<div>raw</div>" }] }
    ])
    expect(problems.map((problem) => problem.line)).toStrictEqual([7])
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
      expect(error).toBeInstanceOf(MarkdownParser.ParseError)
      expect(error).toMatchObject({ _tag: "ParseError", line: 3 })
    }
  })

  it("rejects nesting past 100 levels, counting blocks and inlines together", () => {
    const emphasis = (depth: number) => "*a ".repeat(depth) + "x" + " a*".repeat(depth)
    const tooDeep = { _tag: "ParseError", line: 3, message: expect.stringContaining("more than 100 levels") }

    expect(() => parseMarkdown(">".repeat(100) + " :Badge{}")).not.toThrow()
    expect(() => parseMarkdown("- ".repeat(60) + emphasis(40))).not.toThrow()
    for (const deep of [">".repeat(101) + " x", ">".repeat(100) + " :Badge[x]", "- ".repeat(60) + emphasis(41)]) {
      expect(() => parseMarkdown(lines("Fine.", "", deep))).toThrowError(expect.objectContaining(tooDeep))
    }
  })

  it("normalizes line endings in text to \\n", () => {
    expect(parseMarkdown("one\r\ntwo\rthree").blocks).toStrictEqual([
      {
        _tag: "Paragraph",
        content: [{ _tag: "Text", value: "one\ntwo\nthree" }]
      }
    ])
  })

  it("keeps Unicode spaces in paragraphs and table cells", () => {
    const text = (value: string) => [{ _tag: "Text", value }]
    for (const space of ["\u00a0", "\u3000"]) {
      expect(parseMarkdown(lines(space, "", ` ${space}a${space} `, "", "| a |", "| - |", `| ${space} |`)).blocks)
        .toStrictEqual([
          { _tag: "Paragraph", content: text(space) },
          { _tag: "Paragraph", content: text(`${space}a${space}`) },
          {
            _tag: "Table",
            alignments: ["None"],
            headerRow: { _tag: "TableRow", cells: [{ _tag: "TableCell", content: text("a") }] },
            bodyRows: [{ _tag: "TableRow", cells: [{ _tag: "TableCell", content: text(space) }] }]
          }
        ])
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

    expect(frontmatter).toStrictEqual(
      Option.some({ title: "Colons: allowed", date: "2026-08-01" })
    )
    expect(document.blocks.map((block) => block._tag)).toStrictEqual([
      "Paragraph"
    ])
    expect(parseMarkdownWithFrontmatter("# Title", options).frontmatter)
      .toStrictEqual(Option.none())
  })

  it("strips a leading byte order mark before reading frontmatter and the first block", () => {
    const { document, frontmatter } = parseMarkdownWithFrontmatter(
      lines("\uFEFF---", "title: Notes", "---", "# Heading"),
      options
    )

    expect(frontmatter).toStrictEqual(Option.some({ title: "Notes" }))
    expect(document.blocks.map((block) => block._tag)).toStrictEqual([
      "Heading"
    ])
    expect(parseMarkdown("\uFEFF::Counter").blocks).toStrictEqual([
      { _tag: "Island", name: "Counter", attributes: {}, blocks: [] }
    ])
  })

  it("rejects entries that are not flat key: value pairs", () => {
    expect(() =>
      parseMarkdownWithFrontmatter(
        lines("---", "tags:", "  - one", "---"),
        options
      )
    ).toThrowError(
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

    expect(frontmatter).toStrictEqual(Option.some({ toString: "yes" }))
  })

  it("rejects duplicate fields", () => {
    expect(() =>
      parseMarkdownWithFrontmatter(
        lines("---", "title: One", "title: Two", "---"),
        options
      )
    ).toThrowError(
      /Duplicate frontmatter field "title"/
    )
  })

  it("rejects fields outside the schema, naming the offending line", () => {
    expect(() =>
      parseMarkdownWithFrontmatter(
        lines("---", "title: My Post", "author: Devin", "---"),
        options
      )
    )
      .toThrowError(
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
      expect(error.message).toBe("Unknown frontmatter field \"draft\" (line 3). Allowed fields: title.")
    }
  })

  it("rejects frontmatter values that fail the schema or miss required fields", () => {
    const strict: MarkdownParser.Options = {
      frontmatter: Schema.Struct({
        title: Schema.String,
        count: Schema.NumberFromString.check(Schema.isFinite())
      })
    }

    expect(() =>
      parseMarkdownWithFrontmatter(
        lines("---", "title: My Post", "count: not-a-number", "---"),
        strict
      )
    )
      .toThrowError(/Invalid frontmatter \(line 3\)/)
    expect(() =>
      parseMarkdownWithFrontmatter(
        lines("---", "date: 2026-08-01", "---"),
        options
      )
    ).toThrowError(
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

    expect(parseMarkdownWithFrontmatter(source, { frontmatter: Post }).frontmatter).toStrictEqual(expected)
    expect(parseMarkdownLenient(source, { frontmatter: Post })).toMatchObject({
      frontmatter: expected,
      problems: []
    })
    expect(parseMarkdownWithFrontmatter(lines("---", "---"), { frontmatter: Post }).frontmatter)
      .toStrictEqual(Option.some({ title: "Untitled", order: 0 }))

    const invalid = parseMarkdownLenient(
      lines("---", "title: Hello", "order: bad", "---", "", "# Heading"),
      { frontmatter: Post }
    )
    expect(invalid.frontmatter).toStrictEqual(Option.none())
    expect(invalid.document.blocks.map((block) => block._tag)).toStrictEqual(["Heading"])
    expect(invalid.problems.map((problem) => problem.line)).toStrictEqual([3])
  })

  it("returns the parse as a success and the first problem as a ParseError failure", () => {
    const Post = { frontmatter: Schema.Struct({ order: Schema.NumberFromString.check(Schema.isFinite()) }) }
    const valid = lines("---", "order: 3", "---", "", "Body.")
    const invalid = lines("---", "order: bad", "---", "", "<br>")
    const document = { blocks: [{ _tag: "Paragraph", content: [{ _tag: "Text", value: "Body." }] }] }

    expect(MarkdownParser.parseMarkdown(valid, Post)).toStrictEqual(Result.succeed(document))
    expect(MarkdownParser.parseMarkdownWithFrontmatter(valid, Post)).toStrictEqual(
      Result.succeed({ document, frontmatter: Option.some({ order: 3 }) })
    )
    const failures: ReadonlyArray<Result.Result<unknown, MarkdownParser.ParseError>> = [
      MarkdownParser.parseMarkdown(invalid, Post),
      MarkdownParser.parseMarkdownWithFrontmatter(invalid, Post)
    ]
    for (const result of failures) {
      const error = Option.getOrThrow(Result.getFailure(result))
      expect(error).toBeInstanceOf(MarkdownParser.ParseError)
      expect(error).toMatchObject({ _tag: "ParseError", line: 2 })
      expect(error.message).toMatch(/^Invalid frontmatter \(line 2\)/)
    }
  })

  it("reads frontmatter with parseFrontmatter and reports its errors by source line", () => {
    const options = {
      frontmatter: Schema.Struct({ tags: Schema.Array(Schema.String), order: Schema.Number }),
      parseFrontmatter: Yaml.parse
    }
    const parse = (...block: ReadonlyArray<string>) => parseMarkdownLenient(lines("---", ...block, "---"), options)

    assert.deepStrictEqual(
      parse("# Post", "tags:", "  - a", "  - b", "order: 3 # third").frontmatter,
      Option.some({ tags: ["a", "b"], order: 3 })
    )
    assert.strictEqual(parse("tags: [a]", "order: x").problems[0].line, 3)
    assert.match(parse("tags: [a]", "order").problems[0].message, /line 3/)
    assert.match(parse("- a").problems[0].message, /Expected a mapping/)
    assert.match(parse().problems[0].message, /Missing key/)
  })

  it("rejects a non-Struct frontmatter schema", () => {
    const malformed = {
      frontmatter: Schema.String
    } as unknown as MarkdownParser.Options

    expect(() => parseMarkdownWithFrontmatter("# Title", malformed))
      .toThrowError(
        "The `frontmatter` Markdown option must be a Schema struct describing the frontmatter fields."
      )
  })

  it("keeps body line numbers after the frontmatter block", () => {
    expect(() =>
      parseMarkdownWithFrontmatter(
        lines("---", "title: Post", "---", "", "<br>"),
        options
      )
    ).toThrowError(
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

    expect(document.blocks).toStrictEqual([
      { _tag: "ThematicBreak" },
      { _tag: "Heading", level: 2, content: [text("title: Notes")] },
      {
        _tag: "Table",
        alignments: ["None", "None"],
        headerRow: row("Step", "Note"),
        bodyRows: [row("7", "leak<br>drip")]
      },
      paragraph(text("[^a]: first")),
      { _tag: "Heading", level: 1, content: [emphasis("Title")] },
      paragraph(
        text("[^b]: second\n"),
        emphasis("See"),
        text(" "),
        { _tag: "Link", url: "/guide", title: Option.none(), content: [text("the guide")] },
        text(" and [^a].")
      ),
      paragraph(text("click <span title=\"a@example.com\">")),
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
    expect(frontmatter).toStrictEqual(Option.none())
    expect(problems.map((problem) => problem.line)).toStrictEqual([1, 7, 9, 14, 15, 17, 17, 19, 19, 21])
    expect(() => parseMarkdown(source, options)).toThrowError(problems[0].message)
    expect(() => Markdown.encodeDocument(document)).not.toThrow()
  })

  it("replaces disallowed URLs with their content without merging emails across edges", () => {
    const text = (value: string) => ({ _tag: "Text" as const, value })

    const { document, problems } = parseMarkdownLenient(
      lines(
        "Read [**the** guide](javascript:a), ![a *cat* a@b.com](data:b), <javascript:c>.",
        "cc[sam@example.com](javascript:d).uk a![](data:e)@b.co a[](javascript:f)@b.co",
        "[the *map*][bad]",
        "",
        "[bad]: javascript:g",
        "[unused]: javascript:h"
      )
    )

    assert.deepStrictEqual(document.blocks, [{
      _tag: "Paragraph",
      content: [
        text("Read "),
        { _tag: "Strong", content: [text("the")] },
        text(" guide, a cat a@b.com, javascript:c.\ncc"),
        {
          _tag: "Link",
          url: "mailto:sam@example.com",
          title: Option.none(),
          content: [text("sam@example.com")]
        },
        text(".uk a@b.co a@b.co\nthe "),
        { _tag: "Emphasis", content: [text("map")] }
      ]
    }])
    assert.deepStrictEqual(problems.map((problem) => problem.line), [1, 1, 1, 2, 2, 2, 3])
  })

  it("keeps references as text once their URLs exceed the document's limit", () => {
    const url = "/".padEnd(40_000, "a")
    const { document, problems } = parseMarkdownLenient(lines("[a]", "[*b*][a]", "", `[a]: ${url}`))

    assert.deepStrictEqual(document.blocks, [{
      _tag: "Paragraph",
      content: [
        { _tag: "Link", url, title: Option.none(), content: [{ _tag: "Text", value: "a" }] },
        { _tag: "Text", value: "\n[" },
        { _tag: "Emphasis", content: [{ _tag: "Text", value: "b" }] },
        { _tag: "Text", value: "][a]" }
      ]
    }])
    assert.deepStrictEqual(problems.map((problem) => problem.line), [2])
    assert.deepStrictEqual(
      parseMarkdownLenient(
        lines("---", `title: ${"a".repeat(45_000)}`, "---", "[a] [a]", "", `[a]: ${url}`),
        { frontmatter: Schema.Struct({ title: Schema.String }) }
      ).problems,
      []
    )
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
      deepStrictEqual<ReadonlyArray<object>>(parseMarkdownLenient(source).document.blocks, blocks)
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

    expect(document.blocks).toStrictEqual([
      paragraph(text("Fine.")),
      quotes,
      paragraph(text("*a ".repeat(1900)), emphasis, text(" a*".repeat(1900)))
    ])
    expect(problems.map((problem) => problem.line)).toStrictEqual([3, 5])
    expect(Markdown.decodeDocument(JSON.parse(JSON.stringify(Markdown.encodeDocument(document))))).toStrictEqual(
      document
    )
  })
})

describe("parseMarkdownWithPositions", () => {
  /** The tag and source text of each block and list item, parents first. */
  const located = (source: string, options?: MarkdownParser.Options) => {
    const { document, positions } = MarkdownParser.parseMarkdownWithPositions(source, options)
    const visit = (node: Markdown.Block | Markdown.ListItem): Array<readonly [string, string]> => {
      const position = positions.get(node)
      assert.isDefined(position)
      const children = node._tag === "List" ? node.items : "blocks" in node ? node.blocks : []
      return [[node._tag, source.slice(position.start, position.end)], ...children.flatMap(visit)]
    }
    const out = document.blocks.flatMap(visit)
    assert.strictEqual(positions.size, out.length)
    return out
  }

  it("locates blocks and list items at every level", () => {
    const cases: ReadonlyArray<readonly [string, ReadonlyArray<readonly [string, string]>]> = [
      ["  # A #  \n\nB\n===\n***", [["Heading", "# A #"], ["Heading", "B\n==="], ["ThematicBreak", "***"]]],
      ["a  \r\nb\r\rc\n\n", [["Paragraph", "a  \r\nb"], ["Paragraph", "c"]]],
      ["```ts\na\n\n```\n\n    b\n\n     c\n\n~~~\nd\n\n", [
        ["CodeBlock", "```ts\na\n\n```"],
        ["CodeBlock", "    b\n\n     c"],
        ["CodeBlock", "~~~\nd"]
      ]],
      ["- a\n\n  b\n- [x] c\n-\n\nd", [
        ["List", "- a\n\n  b\n- [x] c\n-"],
        ["ListItem", "- a\n\n  b"],
        ["Paragraph", "a"],
        ["Paragraph", "b"],
        ["ListItem", "- [x] c"],
        ["Paragraph", "c"],
        ["ListItem", "-"],
        ["Paragraph", "d"]
      ]],
      // The blank quote line belongs to the quote, not the list, and `c` continues the paragraph lazily.
      ["> - a\n>\n> b\nc", [
        ["Blockquote", "> - a\n>\n> b\nc"],
        ["List", "- a"],
        ["ListItem", "- a"],
        ["Paragraph", "a"],
        ["Paragraph", "b\nc"]
      ]],
      ["> a\n> | b |\n> | - |\n> | c |\n\nd", [
        ["Blockquote", "> a\n> | b |\n> | - |\n> | c |"],
        ["Paragraph", "a"],
        ["Table", "| b |\n> | - |\n> | c |"],
        ["Paragraph", "d"]
      ]],
      // A footnote definition stays as text, and a link definition is dropped.
      ["> [^a]: b\n> [c]: /d\n> e\n> ---\n> [f]: /g\n> h", [
        ["Blockquote", "> [^a]: b\n> [c]: /d\n> e\n> ---\n> [f]: /g\n> h"],
        ["Paragraph", "[^a]: b"],
        ["Heading", "e\n> ---"],
        ["Paragraph", "h"]
      ]],
      ["[a]: /b\n| c |\n| - |\n\n[^d]: e\n[f]:\n/g", [
        ["Table", "| c |\n| - |"],
        ["Paragraph", "[^d]: e"]
      ]],
      ["- a\n  <!-- b\n  c -->\n\n<!-- d --> e", [
        ["List", "- a\n  <!-- b\n  c -->"],
        ["ListItem", "- a\n  <!-- b\n  c -->"],
        ["Paragraph", "a"],
        ["Paragraph", "e"]
      ]],
      [":::A[b]{c=d}\n\ne\n\n:::\n::F", [
        ["Island", ":::A[b]{c=d}\n\ne\n\n:::"],
        ["Paragraph", "b"],
        ["Paragraph", "e"],
        ["Island", "::F"]
      ]]
    ]
    for (const [source, expected] of cases) {
      assert.deepStrictEqual(located(source), expected, JSON.stringify(source))
    }

    assert.deepStrictEqual(located(":::A\nb\n:::", { islands: {} }), [
      ["Paragraph", ":::A"],
      ["Paragraph", "b"],
      ["Paragraph", ":::"]
    ])
  })

  it("counts offsets from the original input and otherwise matches parseMarkdownLenient", () => {
    const source = "\uFEFF---\r\ntitle: Hi\r\n---\r\n\r\n# A\r\n\r\n<br>\r\n"
    const options = { frontmatter: Schema.Struct({ title: Schema.String }) }
    const { positions, ...parsed } = MarkdownParser.parseMarkdownWithPositions(source, options)

    assert.deepStrictEqual(parsed, parseMarkdownLenient(source, options))
    assert.deepStrictEqual(parsed.document.blocks.map((block) => positions.get(block)), [
      { start: 24, end: 27 },
      { start: 31, end: 35 }
    ])
  })
})
