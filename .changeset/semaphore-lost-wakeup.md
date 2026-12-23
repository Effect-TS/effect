---
"effect": patch
---

Fix a lost wakeup in `Semaphore` that could leave a smaller request waiting despite enough free permits after a non-blocking acquisition.
