---
"effect": patch
---

Fix `effect/ui` Query snapshots failing to encode while an optimistic patch is live when the query success schema contains transforming fields such as `Schema.DateFromString`. The patched value now bypasses the success schema only on the decode side (preserving the `PatchInvalid` tolerance); on encode it is encoded through the query success schema, so transformed fields serialize to their encoded side instead of handing decoded values such as `Date` to the JSON codec (which produced `Expected string at [2][0]["createdAt"]` and the "failed to encode ... placeholder" message).
