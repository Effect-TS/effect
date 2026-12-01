# Other Effect UI hosts and devtools

The browser host ships in `effect`. Terminal, native, Three.js and devtools
support are separate packages, and one component's logic can run on several
hosts.

- `@effect/ui-opentui`: terminal apps on OpenTUI (`packages/ui/opentui/README.md`).
- `@effect/ui-native`: React Native apps through Fabric, without React (`packages/ui/native/README.md`).
- `@effect/ui-three`: Three.js scene graphs written as components, rendered into a scene you own (`packages/ui/three/README.md`).
- `@effect/ui-devtools`: an in-page inspector and MCP server for an app's message log (`packages/ui/devtools/README.md`). Unrelated to the `effect/devtools` module.

- **[Sharing a component across hosts](./10_sharing-logic.ts)**:
  Write logic once with `.logic(...)` and finish it with `Html.component` and
  `OpenTui.component`.
