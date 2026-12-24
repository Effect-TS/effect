---
"effect": patch
---

Fix `Cron.next` around a spring-forward gap. A skipped wall time that resolves after the input is no longer dropped when the input is shortly after the gap, and a real match just after the gap is no longer passed over for a skipped wall time that resolves later.
