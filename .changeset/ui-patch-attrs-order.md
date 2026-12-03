---
"effect": patch
---

Set added and updated attributes before removing dropped ones when patching UI elements so swapping focusable attributes such as `href` and `tabindex` does not momentarily blur the element.
