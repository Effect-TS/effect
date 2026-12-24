---
"effect": patch
---

Fix closing a `Pool` releasing a newly acquired item while a borrower was still using it, and skipping the cleanup of an acquisition that had just failed.
