---
"effect": patch
---

Fix `Schema.encodeKeys` so field decoding errors point to the input key (for example, `page_size` instead of `limit`), preserving the rest of the nested path.
