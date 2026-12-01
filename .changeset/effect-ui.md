---
"effect": minor
"@effect/ui-devtools": minor
"@effect/ui-native": minor
"@effect/ui-opentui": minor
---

Add `effect/ui`, a UI library built on Effect, moved here from the Effect-TS/ui repository. Its API is unstable and may change in minor releases.

- `effect/ui`: components, views, commands, queries and routing.
- `effect/ui/html`: the DOM host, server rendering, hydration and Vite plugins.
- `effect/ui/kit`: headless, accessible components such as Dialog, Menu, Select and Tabs.
- `effect/ui/testing` and `effect/ui/html/testing`: test hosts and helpers.

Add three packages alongside it:

- `@effect/ui-devtools`: an inspector, overlay and MCP server for an app's message log.
- `@effect/ui-native` (experimental): a React Native host, without React.
- `@effect/ui-opentui` (experimental): an OpenTUI terminal host.
