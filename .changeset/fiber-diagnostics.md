---
"effect": patch
---

Add the experimental `FiberDiagnostics` module, a `Supervisor` that keeps track of what the fibers of a program are doing. Install it with `Effect.withSupervisor` or `Supervisor.layer`, then list the live fibers, who forked them and what each one waits on with `snapshot`, count them and their changes with `stats`, wait for finishing fibers with `settle`, get called back once a program stops making progress with `watch`, and find defects nobody joined with `unjoinedDefects`.
