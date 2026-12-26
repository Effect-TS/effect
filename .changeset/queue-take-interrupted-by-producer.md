---
"effect": patch
---

Fix `Queue` takes losing messages when a producer they unblock interrupts the taking fiber.
