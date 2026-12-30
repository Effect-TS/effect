---
"@effect/ui-native": patch
---

Inline `EXPO_PUBLIC_*` environment variables when pre-bundling with `NativeMetro.withEffectUi` so release builds do not leave them undefined.
