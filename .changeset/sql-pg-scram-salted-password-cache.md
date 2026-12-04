---
"@effect/sql-pg": patch
---

Cache the SCRAM-SHA-256 salted password per pool for static passwords, avoiding repeated PBKDF2 derivation across connections while keeping full per-connection proof and server verification.
