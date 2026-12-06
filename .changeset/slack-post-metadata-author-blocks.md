---
"@effect/chat-slack": patch
---

Add `metadata`, `author`, and `blocks` to `SlackChat.withPostOptions`, and expose `SlackChat.botId` to recognize the app's own custom-author posts as `isSelf`. Hand-written `SlackChat` service implementations must now provide `botId`; use `Effect.succeed(undefined)` when no bot ID is available.
