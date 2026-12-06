---
"@effect/atom-react": patch
---

Keep `RegistryProvider` registries live while hidden under React `Activity` to prevent disposed-registry errors on reveal. Registries are still disposed after unmount.
