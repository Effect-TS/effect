---
"effect": minor
"@effect/platform-browser": minor
"@effect/ai-amazon-bedrock": patch
"@effect/ai-anthropic": patch
"@effect/ai-cloudflare": patch
"@effect/ai-openai": patch
"@effect/ai-openai-compat": patch
"@effect/ai-openrouter": patch
"@effect/ai-typesafe": patch
"@effect/chat-discord": patch
"@effect/platform-node": patch
"@effect/ui-native": patch
---

Add `HttpClient.SuppressRedirects` to stop HTTP clients from following redirects, and drop the `dpop` header on every redirect `HttpClient.followRedirects` follows.

### Breaking changes

- `HttpClientError.RequestError` has two new members, `UnsupportedError` and `RedirectError`. Add both cases to exhaustive matches over the reasons of `HttpClientError`, `HttpApiClientError` and `AiError.NetworkError`.
- HTTP upgrade requests over `fetch` and `XMLHttpRequest` fail with `UnsupportedError` instead of `TransportError`, so `HttpClient.retryTransient` no longer retries them.
