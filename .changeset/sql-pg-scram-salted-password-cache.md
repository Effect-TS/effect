---
"@effect/sql-pg": patch
---

Reuse SCRAM-SHA-256 salted passwords across connections sharing a static `Redacted` password or URL when the server salt and iteration count match. Each connection still generates its own client proof and verifies the server signature.
