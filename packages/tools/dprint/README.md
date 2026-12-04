# @effect/dprint

A [dprint](https://dprint.dev) Wasm plugin that stacks method chains and groups imports before `dprint-plugin-typescript` formats the file.

- **Stacks method chains.** When two or more method calls follow the start of a chain, each one goes on its own line, so a pipeline or a view reads top to bottom.
- **Groups imports.** Imports are split into blank-line-separated groups: packages, `#` subpath aliases, parent imports, then sibling imports.

```ts
import { Array } from "effect"

import { Race } from "#domain"

import { titlebar } from "../titlebar.ts"

import { TellRoom } from "./commands.ts"

const view = h.div
  .class("room")
  .children(titlebar, TellRoom)
```

The formatting passes run in sandboxed Wasm and do not require Node.js.

## Requirements

dprint 0.58.0 or newer, and a plugin that formats the files, such as `dprint-plugin-typescript`. This plugin runs alongside that one instead of claiming the files itself. Older versions of dprint don't support that and would let it take TypeScript files away from the TypeScript plugin.

## Setup

List the plugin **before** `dprint-plugin-typescript`. Plugins run in the order of the `plugins` array, so the TypeScript plugin then indents the stacked chains and sorts the imports inside each group.

Pin a version from npm:

```json
{
  "plugins": [
    "npm:@effect/dprint@0.1.0",
    "npm:@dprint/typescript@0.102.0"
  ]
}
```

`dprint config update` bumps the pinned version.

Or install both plugins as dev dependencies:

```sh
npm install --save-dev @effect/dprint @dprint/typescript
```

Then leave the versions out, so dprint loads both from `node_modules`:

```json
{
  "plugins": [
    "npm:@effect/dprint",
    "npm:@dprint/typescript"
  ]
}
```

Or load it from the GitHub release:

```json
{
  "plugins": [
    "https://github.com/Effect-TS/effect/releases/download/@effect/dprint@0.1.0/plugin.wasm",
    "https://plugins.dprint.dev/typescript-0.102.0.wasm"
  ]
}
```

## Configuration

Configure the plugin under the `effect` key.

| Key            | Type             | Default | Meaning                                                                |
| -------------- | ---------------- | ------- | ---------------------------------------------------------------------- |
| `stackChains`  | boolean          | `true`  | Stack method chains.                                                   |
| `importGroups` | boolean or array | `true`  | Group imports. `true` uses the default groups, an array sets your own. |

The plugin formats `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs` and `.cjs` files. Use dprint's `associations` to choose which files it formats, and `overrides` to turn a pass off for some of them. For example, to stack chains everywhere except in tests:

```json
{
  "effect": {
    "overrides": { "files": ["**/*.test.{ts,tsx}"], "stackChains": false }
  }
}
```

To run the plugin only on one folder, exclude everything and then include that folder, since the last matching pattern wins:

```json
{
  "effect": {
    "associations": ["!**/*", "src/ui/**/*.{ts,tsx}"]
  }
}
```

### Import groups

`importGroups` is an ordered list of groups, and each group is a pattern or an array of patterns. The default is:

```json
{
  "effect": {
    "importGroups": ["*", "#*", ["..", "../*"], [".", "./*"]]
  }
}
```

- `*` matches any characters, including `/`. Every other character matches itself.
- An import goes to the group of the matching pattern with the most characters other than `*`. For example, `"#domain"` matches `#*` more specifically than `*`.
- When matching patterns have the same number of literal characters, the earlier group wins.
- The list must contain a bare `*`, so every import has a group.

To put Effect packages in a group of their own after other packages:

```json
{
  "effect": {
    "importGroups": ["*", ["effect", "effect/*", "@effect/*"], "#*", ["..", "../*"], [".", "./*"]]
  }
}
```

The plugin moves imports between groups but keeps their order inside a group. Sorting is left to `dprint-plugin-typescript`, which sorts each blank-line-separated group on its own.

Only imports that bind something are grouped. A side-effect import such as `import "./styles.css"`, or any other statement, ends a run of imports, and no import moves past it. Comments above an import move with it, and so does a comment at the end of its line. Comments above the first import, such as a license header, stay at the top. When a line comment sits directly above the first import, that import stays first too, because comments like `// @ts-expect-error` apply to the line below them.
