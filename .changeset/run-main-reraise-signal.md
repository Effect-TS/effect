---
"@effect/platform-node-shared": patch
"@effect/platform-node": patch
"@effect/platform-bun": patch
"@effect/platform-deno": patch
---

Add a `reraiseSignal` option to `runMain` that terminates the process with the received `SIGINT` or `SIGTERM` after teardown, instead of exiting with a code.
