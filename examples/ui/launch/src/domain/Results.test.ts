import { describe, it } from "@effect/vitest"
import { Assert } from "effect/testing"
import { readFileSync } from "node:fs"
import { format, type Framework, load, summary, value } from "./Results.ts"

describe("benchmark results", () => {
  it("are the figures the article quotes", () => {
    const article = readFileSync(
      new URL("../article.md", import.meta.url),
      "utf8"
    )
    const paragraph = article.split("\n").find((line) =>
      line.startsWith("In [js-framework-benchmark]")
    )!
    const multiple = (framework: Framework) =>
      summary.find((entry) => entry.framework === framework)!.multiple
        .toFixed(2)
    const figure = (benchmark: string) => {
      const row = load.find((row) => row.benchmark === benchmark)!
      return format(value(row, "effect-ui"))
    }
    Assert.equals(
      Array.from(
        paragraph.matchAll(/(\d+(?:\.\d+)?)(?:×| ms| MB)/g),
        (match) => match[1]
      ),
      [
        multiple("effect-ui"),
        figure("43_first-paint"),
        figure("22_run-memory")
      ]
    )
  })
})
