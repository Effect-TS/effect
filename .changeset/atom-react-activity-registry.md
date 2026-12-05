---
"@effect/atom-react": patch
---

Keep the registry available when React Activity hides a RegistryProvider. Atom idle cleanup is unchanged, and the provider still disposes its registry after unmount.
