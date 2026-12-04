import { HttpRouter, HttpServerResponse } from "effect/http"

export default HttpRouter.add("GET", "/api/status", HttpServerResponse.text("ok"))
