import * as Context from "../../Context.ts"
import type * as Snowflake from "../Snowflake.ts"

/**
 * Ties every attempt of a call to one stored request. The sending runner sets
 * `requestId` once the request is stored; for a duplicate, that is the id of the
 * original request. Later attempts wait for that request's reply and never save
 * again, so they cannot start new work if the request has been deleted.
 */
export const StoredRequest = Context.Reference<
  { requestId: Snowflake.Snowflake | undefined } | undefined
>("effect/cluster/Runners/StoredRequest", { defaultValue: () => undefined })
