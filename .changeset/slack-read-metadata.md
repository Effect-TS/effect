---
"@effect/chat-slack": patch
---

Read message metadata back with `SlackChat.metadata`: `fetchMessage` and `history` now request `include_all_metadata`, so a post stamped through `withPostOptions({ metadata })` can be found after an `uncertain` failure.
