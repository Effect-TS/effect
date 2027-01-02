import { markdown } from "effect/ui/html/MarkdownVite"
import { codeToTokens } from "shiki"
import { GuideFrontmatter, GuideInlineIslands, GuideIslands } from "./guides.ts"

// Install Shiki as a dev dependency. Only the Vite config imports it.
export default {
  // Include styles from lazily imported guides in the initial stylesheet.
  build: { cssCodeSplit: false },
  plugins: [
    markdown({
      islands: GuideIslands,
      inlineIslands: GuideInlineIslands,
      frontmatter: GuideFrontmatter,
      async highlight({ language, value }) {
        if (language._tag === "None" || language.value !== "ts") return
        const { fg, tokens } = await codeToTokens(value, { lang: "ts", theme: "github-light" })
        // Let plain text inherit the theme foreground from <pre>. Passing
        // htmlStyle in dual-theme mode would also style whitespace and
        // include --shiki-* properties, wrapping most tokens in spans.
        return tokens.map((line) =>
          line.map(({ color, content }) => [content, color?.toLowerCase() === fg?.toLowerCase() ? "" : { color }])
        )
      }
    })
  ]
}
