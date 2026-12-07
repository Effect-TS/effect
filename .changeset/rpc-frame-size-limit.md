---
"effect": patch
---

RPC senders now fail oversized requests or replies with `MaxBufferSizeExceeded`, and socket receivers log oversized frames and close the connection, failing pending calls. Strict JSON-RPC clients now fail every pending request on an error response with a null `id`.
