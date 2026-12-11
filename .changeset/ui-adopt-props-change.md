---
"effect": patch
---

An `effect/ui` instance with `onPropsChange` that hydrates, restores from history, or hot reloads under props other than the ones its Model was saved under now gets `onPropsChange`'s message before its first render. Such components save their props in the page state and history, unless the props hold a `Schema.Redacted`.
