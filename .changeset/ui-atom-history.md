---
"effect": patch
"@effect/ui-devtools": patch
---

Record `UiAtom` reads for DevTools time travel and `Story.fromLog` replay even when the reader has no `onChange` handler.

- Wire version 3 adds `SharedBound`, `SharedChanged` and `SharedReleased`. Update exhaustive message log handlers to handle these entries.
- In Story and Scene, acknowledge events and sends before changing an existing value with `.shared()`.
