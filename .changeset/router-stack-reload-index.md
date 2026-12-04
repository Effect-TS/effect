---
"effect": patch
---

Fix `RouterStack.follow` retaining popped screens when the app mounts on a browser history entry with a non-zero index. Each stack entry now records its optional history `index` so navigation trims and matches entries by history position.
