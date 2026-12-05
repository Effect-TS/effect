---
"effect": patch
"@effect/chat-slack": patch
"@effect/chat-discord": patch
"@effect/chat-teams": patch
"@effect/chat-telegram": patch
"@effect/chat-whatsapp": patch
---

Add `key` to chat posts and `ChatMarkdown` so callers can find Slack messages in history after an uncertain failure; a history miss leaves delivery uncertain.
Third-party adapters must validate keys with `ChatAdapter.checkKey` before posting.
