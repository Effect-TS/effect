---
"@effect/sql-pg": patch
---

Reuse the SCRAM-SHA-256 salted password across connections opened from the same config with a static password, avoiding repeated PBKDF2 derivation while keeping full per-connection proof and server verification.
