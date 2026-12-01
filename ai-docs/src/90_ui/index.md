## Building user interfaces with `effect/ui`

`effect/ui` is a frontend framework built on Effect. A component is Schemas
for its props, Model, messages and events, plus pure `init`, `update` and
`view` functions. Side effects are Commands, Subscriptions and mounts that
the runtime runs, data comes from queries, and an app is wired together with
Layers. Every `effect/ui` module is marked `@stability unstable`.

- `effect/ui`: components, Commands, queries, routing, validation and shared state.
- `effect/ui/html`: HTML elements, the browser host and router, server rendering.
- `effect/ui/kit`: unstyled, accessible components such as `Dialog` and `Select`.
- `effect/ui/testing` and `effect/ui/html/testing`: `Story`, `Scene` and `Play`.

Effect UI requires `strict` and `exactOptionalPropertyTypes` in
`tsconfig.json`. Without `exactOptionalPropertyTypes`, some component types
are inferred too widely and mounting them fails to type-check.

The examples below share one notes app in `ai-docs/src/90_ui/fixtures`, laid
out as it would be under `src/` in a real app. Read an example, then the
fixtures it imports.
