---
"@effect/platform-node-shared": patch
---

Fall back to `fs.realpath` when `fs.realpath.native` fails with `EUNKNOWN` on Windows.
