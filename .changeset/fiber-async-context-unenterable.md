---
"effect": patch
---

Resume fibers whose captured async context can no longer be entered, such as a context from an ended Cloudflare Workers request, instead of leaving them suspended.
