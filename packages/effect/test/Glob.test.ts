import { describe, it } from "@effect/vitest"
import { assertFalse, assertTrue } from "@effect/vitest/utils"
import { Glob } from "effect"

const cases: ReadonlyArray<{
  readonly pattern: string
  readonly dot?: boolean
  readonly matches: ReadonlyArray<string>
  readonly rejects: ReadonlyArray<string>
}> = [
  { pattern: "a.ts", matches: ["a.ts", "./a.ts"], rejects: ["b.ts", "dir/a.ts"] },
  { pattern: "*.ts", matches: ["a.ts", "a.b.ts"], rejects: [".a.ts", "dir/a.ts", "a.js"] },
  { pattern: "?.ts", matches: ["a.ts"], rejects: ["ab.ts", ".ts"] },
  { pattern: "**/*.ts", matches: ["a.ts", "a/b/c.ts"], rejects: [".a.ts", "a/.b/c.ts"] },
  { pattern: "a/**", matches: ["a", "a/b/c"], rejects: ["ab"] },
  { pattern: "a/**/b", matches: ["a/b", "a/x/y/b"], rejects: ["a/x"] },
  { pattern: ".*", matches: [".env"], rejects: ["env", ".", ".."] },
  { pattern: "*", dot: true, matches: [".env", "a"], rejects: [".", "..", "a/b"] },
  { pattern: "[!a-c]x", matches: ["dx"], rejects: ["ax", "/x"] },
  { pattern: "[[:digit:]]x", matches: ["1x"], rejects: ["ax"] },
  { pattern: "[😀-😂]x", matches: ["😁x"], rejects: ["😃x"] },
  { pattern: "{a,{b,c}d}", matches: ["a", "bd", "cd"], rejects: ["b", "d"] },
  { pattern: "{a,b/c}/x", matches: ["a/x", "b/c/x"], rejects: ["b/x"] },
  { pattern: "{a}", matches: ["{a}"], rejects: ["a"] },
  {
    pattern: "dist/api{1..3}.js",
    matches: ["dist/api1.js", "dist/api2.js", "dist/api3.js"],
    rejects: ["dist/api0.js", "dist/api4.js", "dist/api{1..3}.js"]
  },
  { pattern: "api{3..1}.js", matches: ["api3.js", "api2.js", "api1.js"], rejects: ["api0.js", "api4.js"] },
  { pattern: "{0..2}", matches: ["0", "1", "2"], rejects: ["00", "3"] },
  { pattern: "{x{1..2},y}", matches: ["x1", "x2", "y"], rejects: ["x3", "x"] },
  { pattern: "{1..2}{a,b}", matches: ["1a", "1b", "2a", "2b"], rejects: ["3a", "1c"] },
  { pattern: "{01..3}", matches: ["{01..3}"], rejects: ["1", "01", "2"] },
  { pattern: "{1..03}", matches: ["{1..03}"], rejects: ["2", "02"] },
  { pattern: "{-1..2}", matches: ["{-1..2}"], rejects: ["-1", "0", "1"] },
  { pattern: "{1..5..2}", matches: ["{1..5..2}"], rejects: ["1", "3", "5"] },
  { pattern: "{a..c}", matches: ["{a..c}"], rejects: ["a", "b", "c"] },
  { pattern: "[{1..3}]", matches: ["{", "1", ".", "3", "}"], rejects: ["2", "c"] },
  { pattern: "\\{1..3}", matches: ["{1..3}"], rejects: ["2"] },
  { pattern: "[{a,b}]", matches: ["{", ",", "}", "a", "b"], rejects: ["[a]", "c"] },
  { pattern: "[]{a,b}]", matches: ["]", "{", "b"], rejects: ["[]a]", "c"] },
  { pattern: "{[,]x,b}", matches: [",x", "b"], rejects: ["[", "]x"] },
  { pattern: "[ab", matches: ["[ab"], rejects: ["a"] },
  { pattern: "\\*.ts", matches: ["*.ts"], rejects: ["a.ts"] },
  { pattern: "!(a)", matches: ["!(a)"], rejects: ["b"] },
  { pattern: "dir/", matches: ["dir/"], rejects: ["dir", "dir/a"] },
  { pattern: "a/.", matches: ["a/"], rejects: ["a"] },
  { pattern: "**/.", matches: [], rejects: ["a", "a/", "a/b"] },
  { pattern: "**/..", matches: [], rejects: ["..", "a/.."] },
  { pattern: "/abs/*.ts", matches: ["/abs/a.ts"], rejects: ["abs/a.ts"] },
  { pattern: "C:/x/*", matches: ["C:/x/a"], rejects: ["x/a"] },
  { pattern: "//server/share/*", matches: [], rejects: ["//server/share/a", "/server/share/a"] },
  { pattern: "/server/share/*", matches: ["/server/share/a"], rejects: ["//server/share/a"] },
  { pattern: "**", matches: ["a/b"], rejects: ["/a", "C:/a"] }
]

describe("Glob", () => {
  describe("match", () => {
    for (const { dot, matches, pattern, rejects } of cases) {
      it(`${pattern}${dot ? " (dot)" : ""}`, () => {
        const glob = Glob.make(pattern, { dot })
        for (const path of matches) {
          assertTrue(Glob.match(glob, path), `expected ${pattern} to match ${path}`)
        }
        for (const path of rejects) {
          assertFalse(Glob.match(glob, path), `expected ${pattern} not to match ${path}`)
        }
      })
    }

    it("matches braces literally when they expand to more than 10,000 alternatives", () => {
      assertTrue(Glob.match(Glob.make("{a,b}".repeat(13)), "b".repeat(13)))
      const pattern = "{a,b}".repeat(20)
      const glob = Glob.make(pattern)
      assertFalse(Glob.match(glob, "a".repeat(20)))
      assertTrue(Glob.match(glob, pattern))
    })

    it("counts numeric brace ranges against the 10,000-alternative limit", () => {
      const atLimit = Glob.make("{0..9999}")
      assertTrue(Glob.match(atLimit, "0"))
      assertTrue(Glob.match(atLimit, "9999"))
      assertFalse(Glob.match(atLimit, "{0..9999}"))
      for (const pattern of ["{0..10000}", "{0..5000}{a,b}", "{0..99999999999999999999}"]) {
        const glob = Glob.make(pattern)
        assertTrue(Glob.match(glob, pattern))
        assertFalse(Glob.match(glob, "0"))
        assertFalse(Glob.match(glob, "0a"))
      }
    })

    it("matches repeated wildcards without exponential backtracking", () => {
      const glob = Glob.make("*a".repeat(15) + "b")
      const start = performance.now()
      assertFalse(Glob.match(glob, "a".repeat(30)))
      assertTrue(performance.now() - start < 500)
    })

    it("compiles adversarial patterns without overflowing", () => {
      const brackets = "[{".repeat(20_000)
      assertTrue(Glob.match(Glob.make(brackets), brackets))
      const nested = "{a,".repeat(100) + "b" + "}".repeat(100)
      assertTrue(Glob.match(Glob.make(nested), nested))
    })
  })

  it("escape makes special characters literal", () => {
    const input = "a*b?c[d]{e,f}\\g"
    const glob = Glob.make(Glob.escape(input))
    assertTrue(Glob.match(glob, input))
    assertFalse(Glob.match(glob, "axbxcdeg"))
  })
})
