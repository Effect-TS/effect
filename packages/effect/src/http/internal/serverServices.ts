// RPC transports need these keys to register routes and read requests.
// Keep them independent of the routing and request body implementations.
import * as Context from "../../Context.ts"
import type * as Router from "../HttpRouter.ts"
import type * as Request from "../HttpServerRequest.ts"

/** @internal */
export const HttpRouter = Context.Service<Router.HttpRouter>("effect/http/HttpRouter")

/** @internal */
export const HttpServerRequest = Context.Service<Request.HttpServerRequest>("effect/http/HttpServerRequest")
