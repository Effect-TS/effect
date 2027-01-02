---
"effect": patch
---

Fix closing a `Pool` releasing a newly acquired item while a borrower was still using it, leaking items when it closed while being made or just after an acquisition failed, and hanging when closed by the release of an invalidated item.
