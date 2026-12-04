---
"effect": patch
---

Preserve inherited namespace bindings on elements collected by `Xml.elements` after decoding with `namespaces: "strict"`. Add `Xml.attribute` to read attributes by namespace URI and local name, and `Xml.resolveQName` to resolve qualified names in values; both require strict decoding.
