---
"effect": patch
---

Fix `PubSub.takeBetween` losing the messages it has collected when interrupted before reaching its minimum, and interrupted `PubSub` takes losing a message published before their fiber finishes.
