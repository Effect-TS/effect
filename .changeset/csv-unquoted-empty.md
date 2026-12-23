---
"effect": patch
---

Add `unquotedEmptyAsNull` to `Csv.decode` and `Csv.decodeString` to decode unquoted empty cells as `null` while preserving quoted empty strings.
