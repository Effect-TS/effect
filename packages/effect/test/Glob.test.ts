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
  { pattern: "[{a,b}]", matches: ["{", ",", "}", "a", "b"], rejects: ["[a]", "c"] },
  { pattern: "[]{a,b}]", matches: ["]", "{", "b"], rejects: ["[]a]", "c"] },
  { pattern: "{[,]x,b}", matches: [",x", "b"], rejects: ["[", "]x"] },
  {
    pattern: "dist/api{1..3}.js",
    matches: ["dist/api1.js", "dist/api2.js", "dist/api3.js"],
    rejects: ["dist/api4.js"]
  },
  { pattern: "{3..1}{0..1}", matches: ["30", "21", "10"], rejects: ["40", "02", "{3..1}{0..1}"] },
  { pattern: "{7..7}.{js,ts}", matches: ["7.js", "7.ts"], rejects: ["{7..7}.js"] },
  { pattern: "{a,{8..10}}", matches: ["a", "8", "9", "10"], rejects: ["7", "11"] },
  { pattern: "{-1..1}", matches: ["{-1..1}"], rejects: ["0"] },
  { pattern: "{01..03}", matches: ["{01..03}"], rejects: ["02", "2"] },
  { pattern: "{1..5..2}", matches: ["{1..5..2}"], rejects: ["3"] },
  { pattern: "{a..c}", matches: ["{a..c}"], rejects: ["b"] },
  { pattern: "{1\\..3}", matches: ["{1..3}"], rejects: ["2"] },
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
      assertTrue(Glob.match(Glob.make("{1..100}{1..100}"), "100100"))
      const ranges = "{1..101}{1..100}"
      assertFalse(Glob.match(Glob.make(ranges), "11"))
      assertTrue(Glob.match(Glob.make(ranges), ranges))
      const huge = `{0..${Number.MAX_SAFE_INTEGER}}`
      assertTrue(Glob.match(Glob.make(huge), huge))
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

    it("matches braces literally when they nest more than 64 groups deep", () => {
      const wrap = (depth: number, body: string) => "{a,".repeat(depth) + body + "}".repeat(depth)
      for (const body of ["{1,2,3}", "{1..3}"]) {
        assertTrue(Glob.match(Glob.make(wrap(63, body)), "2"))
        const pattern = wrap(64, body)
        assertFalse(Glob.match(Glob.make(pattern), "2"))
        assertTrue(Glob.match(Glob.make(pattern), pattern))
      }
    })
  })

  it("escape makes special characters literal", () => {
    const input = "a*b?c[d]{e,f}\\g"
    const glob = Glob.make(Glob.escape(input))
    assertTrue(Glob.match(glob, input))
    assertFalse(Glob.match(glob, "axbxcdeg"))
  })
})
