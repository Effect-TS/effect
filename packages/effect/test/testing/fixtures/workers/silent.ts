// The entry of a worker that never launches the runner: it stays alive and
// never completes the handshake with its host
setInterval(() => {}, 60_000)
