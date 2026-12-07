---
"effect": patch
---

Fix document shortcuts taking Space, Enter and the arrow keys from the focused control: `HtmlSubscription.shortcuts` and `keySequences` rows now skip a key the focused button, link, checkbox, tab, option or composite widget uses, including the kit's `ToggleGroup`, `NavigationLinks` and `NavigationMenu`, unless the row sets `whileOnControl: true`. Document key payloads report this as `controlKey`.
