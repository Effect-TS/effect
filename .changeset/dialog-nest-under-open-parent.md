---
"effect": patch
---

Fix a `Dialog` or `Drawer` drawn under a closed `Dialog` or `Drawer`, such as one wrapping the app shell, losing its backdrop. It now nests only while a dialog above it is open, and a `Drawer` with `nested: false` is no longer counted by its parent.
