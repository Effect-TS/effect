---
"@effect/platform-cloudflare": patch
---

Suspend persisted, interruptible Cloudflare entity streams after 5 minutes without a chunk acknowledgement, allowing the Durable Object to hibernate. Acknowledging or retrying resumes the stream from storage without cancelling the request.
