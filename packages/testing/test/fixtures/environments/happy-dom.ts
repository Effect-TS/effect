import type { WorkerEntry } from "@effect/testing"
import { layer } from "@effect/testing/HappyDom"

export default layer({ url: "http://example.test/page" }) satisfies WorkerEntry.Environment
