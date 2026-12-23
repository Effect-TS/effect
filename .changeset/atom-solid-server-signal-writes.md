---
"@effect/atom-solid": patch
---

Fix `useAtomValue`, `useAtom` and `useAtomRef` triggering Solid's `SERVER_WRITE` warning when an atom changes during a server render.

`@solidjs/web` is now a peer dependency. Install it alongside `solid-js` if your app does not already use it.
