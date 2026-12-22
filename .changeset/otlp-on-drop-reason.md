---
"effect": minor
---

The OTLP `onDrop` callback now receives `{ count, reason }` and also reports items dropped after a failed export or at shutdown.

- Replace `onDrop: (count) => ...` with `onDrop: ({ count }) => ...`.
- To keep counting only queue overflow, check `reason === "overflow"`. The other reasons are `"disabled"` and `"shutdown"`.
