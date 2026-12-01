---
"effect": patch
---

In development, `effect/ui` reports `Command.InterruptedByRemount` when a child holding running Commands unmounts and is mounted again in the same flush, and `TestHost.settle` fails on it.
