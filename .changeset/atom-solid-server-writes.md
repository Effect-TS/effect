---
"@effect/atom-solid": patch
---

Fix `useAtomValue`, `useAtom` and `useAtomRef` triggering Solid's `SERVER_WRITE` warning when an atom changes during a server render.
