import { describe, it } from "@effect/vitest"
import { Array, Order, Result } from "effect"
import { Assert } from "effect/testing"
import { type Markdown, MarkdownParser } from "effect/ui/html"
import { readFileSync } from "node:fs"
import { fromItem, labels } from "./Feature.ts"
import { Frontmatter, Islands } from "./Island.ts"

const document = Result.getOrThrow(
  MarkdownParser.parseMarkdown(
    readFileSync(new URL("../article.md", import.meta.url), "utf8"),
    { islands: Islands, frontmatter: Frontmatter }
  )
)

// The article's lists, with the ones inside an island.
const listsIn = (
  blocks: ReadonlyArray<Markdown.Block>
): ReadonlyArray<Markdown.List> =>
  blocks.flatMap((block) =>
    block._tag === "List"
      ? [block]
      : block._tag === "Island"
      ? listsIn(block.blocks)
      : []
  )

const lists = listsIn(document.blocks)

describe("Feature", () => {
  it("lays every bullet of a list out the same way", () => {
    const mixed = lists.filter((list) =>
      new Set(list.items.map((item) => fromItem(item)?.layout)).size >
        1
    )
    Assert.equals(mixed, [])
  })

  it("draws a list with icons only when every bullet has one", () => {
    const mixed = lists.filter((list) => {
      const cards = list.items.filter((item) => fromItem(item) !== undefined)
      return cards.length > 0 && cards.length < list.items.length
    })
    Assert.equals(mixed, [])
  })

  it("has a bullet in the article for every icon it lists", () => {
    const titles = lists.flatMap((list) =>
      list.items.flatMap((item) => fromItem(item)?.title ?? [])
    )
    Assert.equals(
      Array.sort(titles, Order.String),
      Array.sort(labels, Order.String)
    )
  })

  it("reads the label and leaves the description without it", () => {
    const feature = lists.flatMap((list) =>
      list.items.flatMap((item) => fromItem(item) ?? [])
    ).find(({ title }) => title === "Code splitting")
    Assert.strictEquals(feature?.icon, "split")
    const first = feature?.description[0]
    Assert.isTrue(
      first?._tag === "Text" &&
        first.value.startsWith("Load a Component")
    )
  })
})
