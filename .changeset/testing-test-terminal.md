---
"effect": patch
---

Add `TestTerminal` to `effect/testing` for scripting terminal input and capturing displayed text. By default, `Prompt.run` fails with `Terminal.QuitError` if it still needs input when the script runs out.
