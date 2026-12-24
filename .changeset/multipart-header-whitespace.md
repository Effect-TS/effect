---
"effect": patch
---

Fix `MultipartParser` keeping the whitespace before a part's header value when a chunk ends right after the header's colon.
