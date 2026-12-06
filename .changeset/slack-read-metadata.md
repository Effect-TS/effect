---
"@effect/chat-slack": patch
---

Add `SlackChat.findPosts` and `SlackChat.metadata` to find a post stamped through `withPostOptions({ metadata })` after an `uncertain` failure. `fetchMessage` and `history` now request `include_all_metadata`. Hand-written `SlackChat` service implementations must now provide `findPosts`.
