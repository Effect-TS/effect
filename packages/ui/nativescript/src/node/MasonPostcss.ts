/**
 * PostCSS pipeline that turns Tailwind v4 and modern web CSS into stylesheets
 * that NativeScript core and MasonKit apply.
 *
 * **Details**
 *
 * Node-only, for the bundler config at build time: it loads
 * `@tailwindcss/postcss` and `@nativescript/tailwind` from the app with
 * `node:module`, so app code must not import it. The value rewrites it
 * applies to each declaration also run on device for inline `style` props,
 * so stylesheet rules and inline styles reach MasonKit in the same form.
 *
 * Install `postcss`, `postcss-nesting`, `@tailwindcss/postcss` and
 * `@nativescript/tailwind` in the app.
 *
 * **Example** (Configuring Vite)
 *
 * ```ts
 * // vite.config.ts
 * import { MasonPostcss } from "@effect/ui-nativescript/node"
 * import { defineConfig } from "vite"
 *
 * export default defineConfig({
 *   css: { postcss: { plugins: MasonPostcss.plugins({ projectRoot: import.meta.dirname }) } }
 * })
 * ```
 *
 * @stability experimental
 * @since 4.2.0
 */
import * as Module from "node:module"
import * as Path from "node:path"
import type { AcceptedPlugin, AtRule, ChildNode, Container, Declaration, Plugin, Root } from "postcss"
import {
  convertMediaQuery,
  DEFAULT_SPACING,
  normalizeMasonDeclaration,
  resolveRem,
  resolveSpacingCalc
} from "../internal/styleValues.ts"

/**
 * Options accepted by {@link plugins}.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Options {
  /**
   * Directory `@tailwindcss/postcss` and `@nativescript/tailwind` are
   * resolved from: the app's own copies. Defaults to `process.cwd()`.
   */
  readonly projectRoot?: string | undefined
  /**
   * Options for `@tailwindcss/postcss`, or `false` to leave Tailwind out of
   * the chain. `optimize` is always off: its Lightning CSS pass appends `px`
   * to the unitless lengths NativeScript reads as DIPs.
   */
  readonly tailwind?: Readonly<Record<string, unknown>> | false | undefined
}

/**
 * Options accepted by {@link plugin}.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface PluginOptions {
  /**
   * The `@nativescript/tailwind` PostCSS plugin, run between the steps that
   * guard declarations it would delete. `null` skips it.
   */
  readonly nsTailwind: AcceptedPlugin | null
}

/**
 * Returns the full chain for a NativeScript and MasonKit app:
 * `@tailwindcss/postcss` followed by {@link plugin}, with
 * `@nativescript/tailwind` loaded from the app.
 *
 * **Details**
 *
 * Keep the chain last in the PostCSS plugin list. When the app has no
 * `@tailwindcss/postcss` of its own, the copy `@nativescript/tailwind`
 * depends on is used.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const plugins = (options: Options = {}): Array<AcceptedPlugin> => {
  const appRequire = Module.createRequire(Path.join(options.projectRoot ?? process.cwd(), "package.json"))
  const nsTailwind = appRequire("@nativescript/tailwind") as AcceptedPlugin
  const chain: Array<AcceptedPlugin> = []
  if (options.tailwind !== false) {
    const tailwind = loadTailwindPostcss(appRequire)
    chain.push(tailwind({ ...options.tailwind, optimize: false }))
  }
  chain.push(plugin({ nsTailwind }))
  return chain
}

type TailwindPostcss = (options: Record<string, unknown>) => AcceptedPlugin

const loadTailwindPostcss = (appRequire: NodeJS.Require): TailwindPostcss => {
  const unwrap = (mod: unknown) => ((mod as { default?: TailwindPostcss }).default ?? mod) as TailwindPostcss
  try {
    return unwrap(appRequire("@tailwindcss/postcss"))
  } catch (error) {
    const viaNsTailwind = Module.createRequire(appRequire.resolve("@nativescript/tailwind"))
    try {
      return unwrap(viaNsTailwind("@tailwindcss/postcss"))
    } catch {
      throw error
    }
  }
}

const MEDIA_STASH = "ns-mason-media"
const KEEP = "--ns-mason-keep-"
const KEEP_MARK = "nsMasonKeep"
/** Renamed past `@nativescript/tailwind`, which drops rules using them; MasonKit matches them. */
const PSEUDO_ALIASES: ReadonlyArray<readonly [string, string]> = [
  [":hover", ":-ns-mason-hover"],
  [":focus-within", ":-ns-mason-focus-within"]
]
/**
 * Declarations whose value must reach the app exactly as normalized here:
 * `@nativescript/tailwind` rewrites `em`/`rem` to bare numbers, which a
 * `line-height` would read as a font-size multiplier.
 */
const VALUE_PROTECTED: ReadonlySet<string> = new Set(["line-height", "--tw-leading"])

interface OriginalDeclaration {
  readonly prop: string
  readonly value: string
  readonly important: boolean
}

/**
 * Returns the PostCSS plugin that runs after `@tailwindcss/postcss`.
 *
 * **Details**
 *
 * In order, the plugin:
 *
 * 1. flattens CSS nesting, since core's parser drops everything after a
 *    nested rule;
 * 2. rewrites values MasonKit and core can't read, and splits single-value
 *    logical axis shorthands (`padding-inline`, `margin-block`, ...) into
 *    physical sides;
 * 3. converts `@media` preludes to what core evaluates and drops the rest;
 * 4. runs `@nativescript/tailwind`, restoring every declaration and `@media`
 *    rule it deletes (MasonKit supports far more CSS than core), and keeping
 *    `line-height` values exactly as normalized.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const plugin = (options: PluginOptions): Plugin => {
  const { nsTailwind } = options
  return {
    postcssPlugin: "effect-ui-nativescript-mason",
    async Once(root, { postcss, result }) {
      const run = async (chain: Array<AcceptedPlugin>) => {
        const nested = await postcss(chain).process(root, { from: result.opts.from })
        result.messages.push(...nested.messages)
      }

      const { default: postcssNesting } = await import("postcss-nesting")
      await run([postcssNesting()])
      const spacing = themeSpacing(root)
      root.walkDecls((decl) => {
        decl.value = normalizeMasonDeclaration(decl.prop, decl.value, { spacing })
        splitLogicalAxis(decl)
      })
      stashMedia(root)
      if (nsTailwind) {
        const originals = guardBefore(root)
        await run([nsTailwind])
        guardAfter(root, originals, spacing)
      }
      restoreMedia(root)
    }
  }
}

/**
 * Tailwind's `px-*`/`py-*`/`mx-*`/`inset-x-*` emit logical axis shorthands,
 * which core doesn't know (only MasonKit registers them). With one value they
 * mean the same on both sides in horizontal writing, so physical longhands
 * work on every view.
 */
const LOGICAL_AXES: Readonly<Record<string, readonly [string, string]>> = {
  "padding-inline": ["padding-left", "padding-right"],
  "padding-block": ["padding-top", "padding-bottom"],
  "margin-inline": ["margin-left", "margin-right"],
  "margin-block": ["margin-top", "margin-bottom"],
  "inset-inline": ["left", "right"],
  "inset-block": ["top", "bottom"]
}

const LOGICAL_SIDES: Readonly<Record<string, string>> = {
  "padding-inline-start": "padding-left",
  "padding-inline-end": "padding-right",
  "padding-block-start": "padding-top",
  "padding-block-end": "padding-bottom",
  "margin-inline-start": "margin-left",
  "margin-inline-end": "margin-right",
  "margin-block-start": "margin-top",
  "margin-block-end": "margin-bottom",
  "inset-inline-start": "left",
  "inset-inline-end": "right",
  "inset-block-start": "top",
  "inset-block-end": "bottom"
}

const splitTopLevelTokens = (value: string): Array<string> => {
  const tokens: Array<string> = []
  let depth = 0
  let start = 0
  const trimmed = value.trim()
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!
    if (ch === "(") depth++
    else if (ch === ")") depth = Math.max(0, depth - 1)
    else if (depth === 0 && /\s/.test(ch)) {
      if (i > start) tokens.push(trimmed.slice(start, i))
      start = i + 1
    }
  }
  if (start < trimmed.length) tokens.push(trimmed.slice(start))
  return tokens
}

const splitLogicalAxis = (decl: Declaration): void => {
  const single = LOGICAL_SIDES[decl.prop]
  if (single !== undefined) {
    decl.prop = single
    return
  }
  const sides = LOGICAL_AXES[decl.prop]
  if (!sides) return
  const parts = splitTopLevelTokens(decl.value)
  if (parts.length === 1) {
    decl.cloneBefore({ prop: sides[0] })
    decl.prop = sides[1]
  } else if (parts.length === 2) {
    decl.cloneBefore({ prop: sides[0], value: parts[0]! })
    decl.prop = sides[1]
    decl.value = parts[1]!
  }
}

/** CSS px per `var(--spacing)` step, from the theme's root `--spacing`. */
const themeSpacing = (root: Root): number => {
  let spacing = DEFAULT_SPACING
  root.walkDecls("--spacing", (decl) => {
    const parent = decl.parent
    if (parent?.type !== "rule" || !/:root|:host/.test((parent as { selector?: string }).selector ?? "")) return
    const m = /^\s*(\d+\.?\d*|\.\d+)(rem|px)?\s*$/.exec(decl.value)
    if (m) {
      spacing = m[2] === "rem" ? Number(m[1]) * 16 : Number(m[1])
      return false
    }
    return undefined
  })
  return spacing
}

const stashMedia = (root: Root): void => {
  root.walkAtRules("media", (rule) => {
    const params = convertMediaQuery(rule.params)
    if (params === null) {
      rule.remove()
      return
    }
    rule.params = params
    rule.name = MEDIA_STASH
  })
  // Stacked Tailwind variants (`dark:sm:max-md:`) nest queries arbitrarily deep;
  // flatten until fixpoint so core receives a single combined @media rule.
  const simple = (params: string) => !params.includes(",") && params.startsWith("(")
  let changed = true
  while (changed) {
    changed = false
    root.walkAtRules(MEDIA_STASH, (rule) => {
      const child = rule.nodes?.length === 1 ? rule.nodes[0] : undefined
      if (child?.type !== "atrule" || child.name !== MEDIA_STASH) return
      if (!simple(rule.params) || !simple(child.params)) return
      rule.params = `${rule.params} and ${child.params}`
      child.replaceWith(child.nodes ?? [])
      changed = true
    })
  }
}

const restoreMedia = (root: Root): void => {
  root.walkAtRules(MEDIA_STASH, (rule: AtRule) => {
    if (!rule.nodes || rule.nodes.length === 0) {
      rule.remove()
      return
    }
    rule.name = "media"
  })
}

const marks = (node: ChildNode): Record<string, unknown> => node.raws as Record<string, unknown>

/**
 * Pairs each declaration with a `--ns-mason-keep-N` sibling; custom
 * properties survive `@nativescript/tailwind`, so the sibling marks where a
 * deleted declaration belongs.
 */
const guardBefore = (root: Root): Map<string, OriginalDeclaration> => {
  const originals = new Map<string, OriginalDeclaration>()
  let id = 0
  root.walkDecls((decl) => {
    if (decl.prop.startsWith("--") && !VALUE_PROTECTED.has(decl.prop)) return
    const key = String(id++)
    originals.set(key, { prop: decl.prop, value: decl.value, important: decl.important === true })
    decl.cloneAfter({ prop: KEEP + key, value: "0", important: false })
    marks(decl)[KEEP_MARK] = key
  })
  root.walkRules((rule) => {
    for (const [pseudo, alias] of PSEUDO_ALIASES) {
      if (rule.selector.includes(pseudo)) rule.selector = rule.selector.split(pseudo).join(alias)
    }
  })
  return originals
}

const guardAfter = (root: Root, originals: Map<string, OriginalDeclaration>, spacing: number): void => {
  root.walkDecls((decl) => {
    if (!decl.prop.startsWith(KEEP)) return
    const key = decl.prop.slice(KEEP.length)
    const original = originals.get(key)
    const parent = decl.parent as Container | undefined
    if (!original || !parent) {
      decl.remove()
      return
    }
    const kept = parent.nodes?.find(
      (node): node is Declaration => node !== decl && node.type === "decl" && marks(node)[KEEP_MARK] === key
    ) ?? parent.nodes?.find(
      (node): node is Declaration =>
        node !== decl &&
        node.type === "decl" &&
        marks(node)[KEEP_MARK] === undefined &&
        node.prop === original.prop
    )
    if (kept) {
      if (VALUE_PROTECTED.has(original.prop)) kept.value = original.value
      delete marks(kept)[KEEP_MARK]
      decl.remove()
      return
    }
    decl.replaceWith(
      decl.clone({
        prop: original.prop,
        value: restoredValue(original.prop, original.value, spacing),
        important: original.important
      })
    )
  })
  root.walkRules((rule) => {
    for (const [pseudo, alias] of PSEUDO_ALIASES) {
      if (rule.selector.includes(alias)) rule.selector = rule.selector.split(alias).join(pseudo)
    }
  })
}

/**
 * A declaration `@nativescript/tailwind` deleted gets the unit handling it
 * applies to the ones it keeps: spacing steps and `rem` become unitless CSS px.
 */
const restoredValue = (prop: string, value: string, spacing: number): string => {
  if (VALUE_PROTECTED.has(prop)) return value
  let v = resolveRem(resolveSpacingCalc(value, spacing))
  // Tailwind's `repeat(N, minmax(0, 1fr))` as the plain track list MasonKit parses.
  if (prop === "grid-template-columns" || prop === "grid-template-rows") {
    v = v.replace(
      /repeat\(\s*(\d+)\s*,\s*minmax\(\s*0\s*,\s*1fr\s*\)\s*\)/g,
      (_, count: string) => Array.from({ length: Number(count) }, () => "1fr").join(" ")
    )
  }
  return v
}
