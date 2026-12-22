import * as Context from "../../Context.ts"
import type * as Snowflake from "../Snowflake.ts"

/**
 * Called on the sending runner once a persisted request is stored, with the id
 * it is stored under. For a duplicate, that is the id of the original request.
 */
export const RequestPersisted = Context.Reference<
  ((requestId: Snowflake.Snowflake) => void) | undefined
>("effect/cluster/Runners/RequestPersisted", { defaultValue: () => undefined })
