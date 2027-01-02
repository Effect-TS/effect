---
"effect": patch
---

Fix `PubSub.takeBetween` losing collected messages when interrupted before reaching its minimum, and interrupted takes losing a message that arrives around the interruption.
