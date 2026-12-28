// The entry of a real worker (`NodeTestWorker.layerRunner`). It imports the
// repository's resolver first (`scripts/etest-resolve.ts`), which resolves the
// imports after it.
// oxlint-disable-next-line no-unassigned-import
import "../../../../scripts/etest-resolve.ts"

const NodeRuntime = await import("@effect/platform-node/NodeRuntime")
const NodeTestWorker = await import("@effect/platform-node/NodeTestWorker")
const Layer = await import("effect/Layer")

Layer.launch(NodeTestWorker.layerRunner).pipe(NodeRuntime.runMain)
