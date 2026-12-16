import { describe, it } from "@effect/vitest"
import { Result } from "effect"
import { Assert } from "effect/testing"
import { MarkdownParser } from "effect/ui/html"
import { readFileSync } from "node:fs"
import { Frontmatter, Islands } from "./Island.ts"
import { fromDocument } from "./Prompt.ts"

const document = Result.getOrThrow(
  MarkdownParser.parseMarkdown(
    readFileSync(new URL("../article.md", import.meta.url), "utf8"),
    { islands: Islands, frontmatter: Frontmatter }
  )
)

const prompts = fromDocument(document)

describe("Prompt", () => {
  it("finds the article's prompts", () => {
    Assert.greaterThan(prompts.length, 1)
  })

  it("gives every prompt a tab of its own", () => {
    const labels = prompts.map((prompt) => prompt.label)
    Assert.equals(labels, [...new Set(labels)])
  })

  it("points every prompt at the article", () => {
    Assert.equals(
      prompts.filter((prompt) => !prompt.prompt.includes("$URL")),
      []
    )
  })
})
