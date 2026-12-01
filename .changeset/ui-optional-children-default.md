---
"effect": patch
---

Document that an optional children option in `effect/ui` needs a default, `C extends View.Children<Msg> = []`, so a call that leaves it out does not make the component's requirement `any`.
