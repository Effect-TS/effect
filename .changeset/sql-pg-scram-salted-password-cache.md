---
"@effect/sql-pg": patch
---

Reuse the SCRAM-SHA-256 salted password across connections sharing a static `Redacted` password or URL, avoiding repeated PBKDF2 derivation while keeping full per-connection proof and server verification.
