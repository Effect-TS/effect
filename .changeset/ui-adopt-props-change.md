---
"effect": patch
---

An `effect/ui` instance with `onPropsChange` that hydrates, restores from history, or hot reloads under props other than those its Model was saved under now gets `onPropsChange`'s message before its first render. Props that hold a `Schema.Redacted` are omitted silently. If props fail to encode to JSON synchronously, the component warns once and saves the Model without props. The instance skips the comparison if props are missing or fail to decode synchronously.
