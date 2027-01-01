---
"effect": patch
---

Judge SSR adoption in the commit where a `Waiting` instance adopts its nodes under `Component.provide`, avoiding false rebuilt reports when a child removes a node on start.
