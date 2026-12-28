import { parentPort } from "node:worker_threads"

const send = (message: unknown) => parentPort === null ? process.send?.(message) : parentPort.postMessage(message)

// This is data, not the worker-runner readiness frame.
send([1, { _tag: "Pong" }])
setInterval(() => {}, 60_000)
