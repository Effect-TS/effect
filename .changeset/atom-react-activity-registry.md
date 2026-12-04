---
"@effect/atom-react": patch
---

Keep `RegistryProvider` registries live while hidden under React `Activity`, disposing them only after actual unmount.
