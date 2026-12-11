---
"effect": patch
---

An `effect/ui` instance with `onPropsChange` that hydrates, restores from history, or hot reloads under props other than those its Model was saved under now gets `onPropsChange`'s message before its first render. Such components save their props with their Model unless the props hold a `Schema.Redacted`.
