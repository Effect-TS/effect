---
"effect": patch
---

Allow `Story.fromLog` in `effect/ui/testing` to accept `Component.Mountable.Any` (such as `entry.component` from a `MessageLog.Mounted` entry) without a cast, returning `Story.Replay<unknown, unknown, unknown>` while preserving inference for concrete components.
