import {
  convertMediaQuery,
  convertModernColor,
  normalizeLineHeight,
  normalizeMasonDeclaration
} from "@effect/ui-nativescript/internal/styleValues"
import { describe, expect, it } from "vitest"

// In-gamut expectations match @csstools/css-color-parser (what @nativescript/core's
// Color uses) and Lightning CSS. Out-of-gamut ones follow the CSS Color 4 OKLCH
// binary-search gamut map (@csstools/color-helpers `mapGamut`).
describe("convertModernColor", () => {
  it.each([
    ["oklch(0.88 0.2 125)", "#baed3f"],
    ["oklch(63.7% 0.237 25.331)", "#fb2c36"],
    ["oklch(89.7% 0.196 126.665)", "#bbf451"],
    ["oklch(0.5 0.1 250 / 0.5)", "rgba(50, 102, 154, 0.5)"],
    ["oklch(0.7 none 120)", "#9e9e9e"],
    ["oklch(1 0.3 120)", "#ffffff"],
    ["oklab(0.5 0.1 -0.1)", "#81459a"],
    ["oklab(62.8% 0.225 0.126)", "#ff0000"],
    ["lab(50% 40 59.5)", "#bf5700"],
    ["lch(52.2% 72.2 50)", "#cd561a"],
    ["color(srgb 1 0.5 0)", "#ff8000"],
    ["rgb(0 0 0 / 0.1)", "rgba(0, 0, 0, 0.1)"],
    ["hsl(120 50% 50%)", "#40bf40"]
  ])("%s → %s", (input, expected) => {
    expect(convertModernColor(input)).toBe(expected)
  })

  it("gamut-maps out-of-sRGB colours by reducing OKLCH chroma", () => {
    expect(convertModernColor("oklch(0.623 0.214 259.815)")).toBe("#2b7fff")
  })

  it.each([
    ["color-mix(in oklab, #000 50%, transparent)", "rgba(0, 0, 0, 0.5)"],
    ["color-mix(in srgb, #fff 80%, transparent)", "rgba(255, 255, 255, 0.8)"],
    ["color-mix(in srgb, #ff0000 30%, #0000ff)", "#4d00b3"],
    ["color-mix(in oklab, #ff0000 20%, #0000ff 20%)", "rgba(140, 83, 162, 0.4)"],
    ["color-mix(in oklch, white 40%, oklch(0.5 0.2 30))", "#df8071"],
    ["color-mix(in lch longer hue, oklch(0.7 0.1 30), oklch(0.7 0.1 90))", "#3caada"]
  ])("%s → %s", (input, expected) => {
    expect(convertModernColor(input)).toBe(expected)
  })

  it("converts colours inside larger values", () => {
    expect(convertModernColor("0 1px 3px 0 var(--tw-shadow-color, oklch(0 0 0 / 0.1))")).toBe(
      "0 1px 3px 0 var(--tw-shadow-color, rgba(0, 0, 0, 0.1))"
    )
    expect(convertModernColor("linear-gradient(to right, oklch(0.88 0.2 125) 0%, lab(50% 40 59.5))")).toBe(
      "linear-gradient(to right, #baed3f 0%, #bf5700)"
    )
  })

  it("leaves what it cannot resolve statically, converting nested colours only", () => {
    expect(convertModernColor("color-mix(in oklab, var(--color-black) 50%, transparent)")).toBe(
      "color-mix(in oklab, var(--color-black) 50%, transparent)"
    )
    expect(convertModernColor("color-mix(in oklab, var(--x) 40%, oklch(0.88 0.2 125))")).toBe(
      "color-mix(in oklab, var(--x) 40%, #baed3f)"
    )
    expect(convertModernColor("oklch(from red l c h)")).toBe("oklch(from red l c h)")
    expect(convertModernColor("color(display-p3 1 0 0)")).toBe("color(display-p3 1 0 0)")
    expect(convertModernColor("rgba(0, 0, 0, 0.5)")).toBe("rgba(0, 0, 0, 0.5)")
    expect(convertModernColor("#16a34a")).toBe("#16a34a")
    expect(convertModernColor("oklch(0.5 0.1")).toBe("oklch(0.5 0.1")
  })
})

describe("normalizeLineHeight", () => {
  it.each([
    ["calc(var(--spacing) * 8)", "32px"],
    ["2rem", "32px"],
    ["150%", "1.5"],
    ["1.5", "1.5"],
    ["24px", "24px"],
    ["1.2em", "1.2em"],
    ["var(--tw-leading, var(--text-2xl--line-height))", "var(--tw-leading, var(--text-2xl--line-height))"]
  ])("%s → %s", (input, expected) => {
    expect(normalizeLineHeight(input)).toBe(expected)
  })

  it("uses the given spacing scale", () => {
    expect(normalizeLineHeight("calc(var(--spacing) * 8)", 5)).toBe("40px")
  })
})

describe("normalizeMasonDeclaration", () => {
  it.each([
    ["display", "inline-flex", "flex"],
    ["display", "inline-grid", "grid"],
    ["display", "inline-block", "inline-block"],
    ["position", "sticky", "relative"],
    ["position", "-webkit-sticky", "relative"],
    ["position", "fixed", "absolute"],
    ["position", "absolute", "absolute"],
    ["height", "85dvh", "85vh"],
    ["max-height", "calc(100svh - 2rem)", "calc(100vh - 2rem)"],
    ["width", "50lvw", "50vw"],
    ["line-height", "calc(var(--spacing) * 8)", "32px"],
    ["--tw-leading", "calc(var(--spacing) * 6)", "24px"],
    ["background-color", "oklch(0.88 0.2 125)", "#baed3f"],
    ["--color-lime-300", "oklch(89.7% 0.196 126.665)", "#bbf451"],
    ["color", "#ffffff", "#ffffff"]
  ])("%s: %s → %s", (prop, value, expected) => {
    expect(normalizeMasonDeclaration(prop, value)).toBe(expected)
  })
})

describe("convertMediaQuery", () => {
  it.each([
    ["(width >= 48rem)", "(min-width: 768)"],
    ["(width < 48rem)", "(max-width: 767.5)"],
    ["(48rem <= width)", "(min-width: 768)"],
    ["(width > 600px)", "(min-width: 600.5)"],
    ["(40rem <= width < 48rem)", "(min-width: 640) and (max-width: 767.5)"],
    ["(width >= 40rem) and (width < 48rem)", "(min-width: 640) and (max-width: 767.5)"],
    ["only screen and (min-width: 768px)", "only screen and (min-width: 768)"],
    ["(min-width: 30em)", "(min-width: 480)"],
    ["not (width >= 48rem)", "not all and (min-width: 768)"],
    ["(prefers-color-scheme: dark)", "(prefers-color-scheme: dark)"],
    ["(orientation: landscape), (hover: hover)", "(orientation: landscape)"],
    ["print", "print"]
  ])("%s → %s", (input, expected) => {
    expect(convertMediaQuery(input)).toBe(expected)
  })

  it.each([
    "(hover: hover)",
    "(prefers-reduced-motion: reduce)",
    "tv",
    "screen and",
    "(width >= 48rem) or (height > 1px)",
    "(width >= 50vw)"
  ])(
    "drops %s",
    (input) => {
      expect(convertMediaQuery(input)).toBeNull()
    }
  )
})
