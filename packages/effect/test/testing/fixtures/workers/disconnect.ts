// Complete the handshake and lose IPC with the first request outstanding.
process.once("message", () => process.disconnect?.())
process.send?.([0])
setTimeout(() => process.exit(0), 10_000)
