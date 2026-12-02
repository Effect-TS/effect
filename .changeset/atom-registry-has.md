---
"effect": patch
---

Add `AtomRegistry.has` to check whether a registry holds a staged or initialized value for an atom or serialization key without evaluating it. `Atom.withServerValue` callbacks now receive `get.registry` via `ServerValueContext` and `self` as a second argument.
