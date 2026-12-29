---
"effect": patch
---

Normalize Windows working directories to POSIX paths in `Path.layer` `resolve` while preserving backslashes in user inputs, and fall back to `/` when `process.cwd` is unavailable.
