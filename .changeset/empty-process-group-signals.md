---
"@effect/platform-node-shared": patch
---

Stop probing and signalling a detached child's process group once it has been found empty after the child exited, since its ID may have been reused by an unrelated process group.
