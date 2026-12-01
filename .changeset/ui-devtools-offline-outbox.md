---
"effect": patch
---

Scope the `MessageLog.socket` outbound queue to each open connection so frames are not retained beyond the replay buffer while disconnected or after a sender defect.
