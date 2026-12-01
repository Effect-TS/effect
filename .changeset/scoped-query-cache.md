---
"effect": patch
---

Scope `Query.layer()` provided through `Component.provide` to that component and its subtree, so changing a keyed provide's key disposes the old cache, interrupts its in-flight fetches, and starts fresh while components outside keep the mount's default cache.
