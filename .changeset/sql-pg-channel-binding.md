---
"@effect/sql-pg": patch
---

Support SCRAM channel binding through `channelBinding` and the URL's `channel_binding`, enforcing `require` instead of ignoring it. The default is `prefer`; set `disable` if you connect through a trusted proxy that terminates TLS but forwards the server's `SCRAM-SHA-256-PLUS` offer.
