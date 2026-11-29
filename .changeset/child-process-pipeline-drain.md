---
"@effect/platform-node-shared": patch
"@effect/platform-deno": patch
---

Fix `ChildProcess.pipeTo` pipelines hanging when an earlier stage writes a lot of output that is not piped to the next stage; that output is now discarded.
