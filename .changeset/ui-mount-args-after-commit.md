---
"effect": patch
---

Deliver updated Mount arguments after the host commits the render so callbacks can read the corresponding DOM. Mounts configured with `beforeCommit` receive updates before the host commit, after rendering.
