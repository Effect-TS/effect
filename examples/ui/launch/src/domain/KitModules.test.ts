import { describe, it } from "@effect/vitest"
import { Assert } from "effect/testing"
import { readdirSync, readFileSync } from "node:fs"
import { modules } from "./KitModules.ts"

const kit = new URL("./", import.meta.resolve("effect/ui/kit"))

const app = new URL("../", import.meta.url)

const article = readFileSync(new URL("article.md", app), "utf8")

describe("kit components", () => {
  it("lists every module of the kit", () => {
    const sourceModules = readdirSync(kit)
      .filter((file) => file.endsWith(".ts") && file !== "index.ts")
      .map((file) => file.slice(0, -".ts".length))
    Assert.equals(
      [...modules].sort(),
      sourceModules.sort()
    )
  })

  it("is counted correctly in the article", () => {
    Assert.includes(article, `${modules.length} modules`)
  })
})
