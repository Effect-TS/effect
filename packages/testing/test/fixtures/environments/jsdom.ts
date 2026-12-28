import type { WorkerEntry } from "@effect/testing"
import { layer } from "@effect/testing/Jsdom"

export default layer({ url: "http://example.test/page" }) satisfies WorkerEntry.Environment
