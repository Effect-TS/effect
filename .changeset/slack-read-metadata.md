---
"@effect/chat-slack": patch
---

Add `SlackChat.findPosts` and `SlackChat.metadata` to find a post stamped with `withPostOptions({ metadata })` after an `uncertain` failure; `fetchMessage` and `history` now request `include_all_metadata`. Hand-written `SlackChat` services must now provide `findPosts`.
