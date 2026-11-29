---
"@effect/platform-node-shared": patch
"@effect/platform-deno": patch
---

Fix `ChildProcess.pipeTo` pipelines hanging when an earlier stage fills an output pipe that is not forwarded to the next stage. A `Sink` on such an output now receives its bytes, and a sink failure fails the pipeline's exit code.
