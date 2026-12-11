import { MasonPostcss } from "@effect/ui-nativescript/node"
import { createRequire } from "node:module"
import postcss, { type AcceptedPlugin, type AtRule, parse } from "postcss"
import { describe, expect, it } from "vitest"

const nsTailwind = createRequire(import.meta.url)("@nativescript/tailwind") as AcceptedPlugin

/** Real Tailwind v4 and `@nativescript/tailwind`, scanning only `classes`. */
const compile = async (classes: string, css = ""): Promise<string> => {
  const input = [
    "@import 'tailwindcss/theme.css';",
    "@import 'tailwindcss/utilities.css' source(none);",
    `@source inline(${JSON.stringify(classes)});`,
    css
  ].join("\n")
  const result = await postcss(MasonPostcss.plugins({ projectRoot: import.meta.dirname })).process(input, {
    from: `${import.meta.dirname}/fixture.css`
  })
  return result.css
}

/** Only the mason step and `@nativescript/tailwind`, on hand-written CSS. */
const transform = async (css: string): Promise<string> => {
  const result = await postcss([MasonPostcss.plugin({ nsTailwind })]).process(css, { from: undefined })
  return result.css
}

/** Declarations of every rule whose selector is exactly `selector`, in order. */
const declarations = (css: string, selector: string, media?: string): Array<Record<string, string>> => {
  const out: Array<Record<string, string>> = []
  parse(css).walkRules((rule) => {
    if (rule.selector !== selector) return
    const parent = rule.parent
    const inMedia = parent?.type === "atrule" ? (parent as AtRule).params : undefined
    if (inMedia !== media) return
    const decls: Record<string, string> = {}
    rule.each((node) => {
      if (node.type === "decl") decls[node.prop] = node.value
    })
    out.push(decls)
  })
  return out
}

describe("MasonPostcss: nesting", () => {
  it("flattens nested rules so the rules after them survive", async () => {
    const css = await transform(`
      .trigger { padding: 8px; .inner { color: #ef4444; } }
      .after { background-color: #16a34a; color: #ffffff; }
    `)
    expect(css).not.toMatch(/\{[^}]*\{/)
    expect(declarations(css, ".trigger .inner")).toEqual([{ color: "#ef4444" }])
    expect(declarations(css, ".after")).toEqual([{ "background-color": "#16a34a", color: "#ffffff" }])
  })

  it("flattens Tailwind's nested @supports and stacked-variant @media", async () => {
    const css = await compile("bg-black/50 sm:max-md:p-2")
    expect(css).not.toMatch(/@supports/)
    expect(css).not.toMatch(/\{[^}]*\{[^}]*\{/)
    expect(declarations(css, ".bg-black\\/50")[0]).toEqual({ "background-color": "rgba(0, 0, 0, 0.5)" })
    expect(declarations(css, ".sm\\:max-md\\:p-2", "(min-width: 640) and (max-width: 767.5)")).toHaveLength(1)
  })

  it("flattens 3-deep stacked @media variants and converts single-side logical properties", async () => {
    const css = await compile("dark:sm:max-md:p-2 ps-4 me-2")
    expect(
      declarations(
        css,
        ".dark\\:sm\\:max-md\\:p-2",
        "(prefers-color-scheme: dark) and (min-width: 640) and (max-width: 767.5)"
      )
    ).toHaveLength(1)
    expect(declarations(css, ".ps-4")[0]).toHaveProperty("padding-left")
    expect(declarations(css, ".me-2")[0]).toHaveProperty("margin-right")
  })
})

describe("MasonPostcss: colors", () => {
  it("converts oklch() in rules and theme variables to hex", async () => {
    const css = await transform(".lime { background-color: oklch(0.88 0.2 125); }")
    expect(declarations(css, ".lime")).toEqual([{ "background-color": "#baed3f" }])

    const tw = await compile("bg-lime-300")
    expect(tw).toMatch(/--color-lime-300: #bbf451;/)
    expect(tw).not.toMatch(/oklch\(/)
  })

  it("resolves Tailwind's sRGB color-mix() fallback and leaves var() mixes to the runtime", async () => {
    const css = await compile("text-white/80")
    const rules = declarations(css, ".text-white\\/80")
    expect(rules[0]).toEqual({ color: "rgba(255, 255, 255, 0.8)" })
    expect(rules[1]).toEqual({ color: "color-mix(in oklab, var(--color-white) 80%, transparent)" })
  })
})

describe("MasonPostcss: line-height", () => {
  it("gives leading-8 a 32px line box instead of a 32x multiplier", async () => {
    const css = await compile("text-2xl leading-8")
    expect(declarations(css, ".leading-8")).toEqual([{ "--tw-leading": "32px", "line-height": "32px" }])
  })

  it("keeps text-* line heights as unitless multipliers that defer to --tw-leading", async () => {
    const css = await compile("text-2xl leading-8 text-sm/6")
    expect(declarations(css, ".text-2xl")[0]).toMatchObject({
      "line-height": "var(--tw-leading, var(--text-2xl--line-height))"
    })
    expect(css).toMatch(/--text-2xl--line-height: calc\(2 \/ 1\.5\);/)
    expect(declarations(css, ".text-sm\\/6")[0]).toMatchObject({ "line-height": "24px" })
    // A leading-* utility comes after text-* so it wins when both are set directly.
    expect(css.indexOf(".leading-8 {")).toBeGreaterThan(css.indexOf(".text-2xl {"))
  })

  it("keeps em line heights for MasonKit instead of @nativescript/tailwind's bare number", async () => {
    const css = await transform(".a { line-height: 1.5em; } .b { line-height: 2rem; }")
    expect(declarations(css, ".a")).toEqual([{ "line-height": "1.5em" }])
    expect(declarations(css, ".b")).toEqual([{ "line-height": "32px" }])
  })
})

describe("MasonPostcss: @media", () => {
  it("keeps md:hidden / md:flex under a min-width query core evaluates", async () => {
    const css = await compile("md:hidden hidden md:flex max-md:flex")
    expect(declarations(css, ".hidden")).toEqual([{ display: "none" }])
    expect(declarations(css, ".md\\:hidden", "(min-width: 768)")).toEqual([{ display: "none" }])
    expect(declarations(css, ".md\\:flex", "(min-width: 768)")).toEqual([{ display: "flex" }])
    expect(declarations(css, ".max-md\\:flex", "(max-width: 767.5)")).toEqual([{ display: "flex" }])
    expect(css).not.toMatch(/width\s*[<>]/)
  })

  it("drops queries core cannot evaluate and keeps prefers-color-scheme", async () => {
    const css = await compile("hover:bg-blue-500 dark:bg-red-500")
    expect(css).not.toMatch(/hover/)
    expect(declarations(css, ".dark\\:bg-red-500", "(prefers-color-scheme: dark)")).toHaveLength(1)
  })
})

describe("MasonPostcss: declarations @nativescript/tailwind deletes", () => {
  it("restores MasonKit layout props and viewport-unit values", async () => {
    const css = await compile("grow min-h-screen min-w-max gap-4 grid-cols-3 max-w-md")
    expect(declarations(css, ".grow")).toEqual([{ "flex-grow": "1" }])
    expect(declarations(css, ".min-h-screen")).toEqual([{ "min-height": "100vh" }])
    expect(declarations(css, ".min-w-max")).toEqual([{ "min-width": "max-content" }])
    expect(declarations(css, ".gap-4")).toEqual([{ gap: "16" }])
    expect(declarations(css, ".grid-cols-3")).toEqual([{ "grid-template-columns": "1fr 1fr 1fr" }])
    expect(declarations(css, ".max-w-md")).toEqual([{ "max-width": "var(--container-md)" }])
    expect(css).not.toMatch(/--ns-mason-keep-/)
  })

  it("rewrites inline-flex, dynamic viewport units and sticky", async () => {
    const css = await compile("inline-flex inline-grid inline-block h-dvh min-h-svh sticky fixed")
    expect(declarations(css, ".inline-flex")).toEqual([{ display: "flex" }])
    expect(declarations(css, ".inline-grid")).toEqual([{ display: "grid" }])
    expect(declarations(css, ".inline-block")).toEqual([{ display: "inline-block" }])
    expect(declarations(css, ".h-dvh")).toEqual([{ height: "100vh" }])
    expect(declarations(css, ".min-h-svh")).toEqual([{ "min-height": "100vh" }])
    expect(declarations(css, ".sticky")).toEqual([{ position: "relative" }])
    expect(declarations(css, ".fixed")).toEqual([{ position: "absolute" }])
  })

  it("splits single-value logical axis shorthands into physical sides", async () => {
    const css = await compile("px-4 py-2 mx-auto inset-x-0")
    expect(declarations(css, ".px-4")).toEqual([
      { "padding-left": "calc(var(--spacing) * 4)", "padding-right": "calc(var(--spacing) * 4)" }
    ])
    expect(declarations(css, ".py-2")).toEqual([
      { "padding-top": "calc(var(--spacing) * 2)", "padding-bottom": "calc(var(--spacing) * 2)" }
    ])
    expect(declarations(css, ".mx-auto")).toEqual([{ "margin-left": "auto", "margin-right": "auto" }])
    expect(declarations(css, ".inset-x-0")).toEqual([{ left: "0px", right: "0px" }])
  })

  it("honors a custom --spacing scale in restored declarations", async () => {
    const css = await compile("gap-4", "@theme { --spacing: 0.5rem; }")
    expect(declarations(css, ".gap-4")).toEqual([{ gap: "32" }])
  })

  it("leaves Tailwind out of the chain when tailwind is false", () => {
    expect(MasonPostcss.plugins({ projectRoot: import.meta.dirname, tailwind: false })).toHaveLength(1)
  })
})
