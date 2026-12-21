---
"@effect/platform-bun": patch
"effect": patch
---

Speed up `BunHttpServer` request dispatch and `FindMyWay` static route matching:

- Return responses synchronously from `BunHttpServer` when the request fiber completes synchronously, avoiding per-request `Promise` allocation and `AbortSignal` listener registration (and remove the abort listener on async resolution).
- Check `FindMyWay`'s static route table directly before the character-by-character normalization scan, and short-circuit `queryString.parse("")` on empty query strings.
