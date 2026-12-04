---
"effect": patch
"@effect/chat-slack": patch
"@effect/chat-discord": patch
"@effect/chat-teams": patch
"@effect/chat-telegram": patch
"@effect/chat-whatsapp": patch
---

Add a `key` option to chat posts and `ChatMarkdown`, read back as `ChatMessage.key` on Slack, so a post that failed `uncertain` can be found in `history`.

Third-party adapters must refuse a keyed post with `ChatAdapter.checkKey`, or they fail the new `unsupported/postKey` conformance rule.
