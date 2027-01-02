---
"effect": patch
---

Fix closing a `Pool` releasing a newly acquired item while a borrower was still using it, and leaking items when it closed during an acquisition.
