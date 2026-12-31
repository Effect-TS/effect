---
"effect": patch
---

Add `clearOnInvalidate` for idle Effect UI queries, prevent `Router` from restoring invalidated query results from history, and refetch a query whose entry expired before an older Command wrote to it.
