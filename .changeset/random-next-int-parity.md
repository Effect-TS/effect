---
"effect": patch
---

Fix `Random.nextInt` never returning even integers. About half of the `Random.nextInt` values for a given `Random.withSeed` seed are now one higher.
