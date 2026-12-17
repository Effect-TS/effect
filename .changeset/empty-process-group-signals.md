---
"@effect/platform-node-shared": patch
---

Stop probing and signalling a detached child's process group, or its leader, once the group has been found empty, since its ID may have been reused by an unrelated process group.
