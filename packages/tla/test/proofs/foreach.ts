import type { Coordinator } from "./coordinator.ts"
import { hasMapperTerminalGuard } from "./coordinator.ts"

// This is the mapper contract for Effect.forEach. The mapper may complete a
// live sibling before returning the current effect. The coordinator must then
// account for the returned effect without forking after terminal state.
export const forEachMapperProof = (nodes: Coordinator) => {
  const guard = hasMapperTerminalGuard(nodes)
  return `
    let terminal = 0
    let failures = 0
    let forked = false

    // The mapper completes a previously admitted sibling while producing the
    // next effect. This is an allowed mapper interaction.
    export function mapperFailsSibling() {
      terminal = 1
      failures = 1
    }

    // The mapper then returns a failing effect. The source guard determines
    // whether this effect is recorded or incorrectly forked after failure.
    export function mapperReturnsFailure() {
      if (terminal === 1) {
        if (${guard}) failures = 2
        else forked = true
      }
    }

    export function preservesMapperFailure(): boolean {
      return !forked
    }
  `
}
