---
"effect": patch
---

Fix `Queue` takes losing their messages when a producer they unblock interrupts the taking fiber.
