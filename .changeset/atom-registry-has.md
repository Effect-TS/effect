---
"effect": patch
---

Add `AtomRegistry.has` to check for a staged or initialized value by atom or serialization key without evaluating the atom. Use `get.registry` and `self` in `Atom.withServerValue` callbacks to check availability before reading.
