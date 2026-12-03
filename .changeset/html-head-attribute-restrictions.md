---
"effect": patch
---

`HtmlHead.link` now omits `nonce` and event attributes supplied through extra runtime keys. The `html.data` and `body.data` records now emit only valid `data-*` attributes, excluding the host-managed `data-eui` marker.
