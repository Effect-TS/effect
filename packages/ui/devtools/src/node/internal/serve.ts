import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer"
import * as Effect from "effect/Effect"
import * as HttpRouter from "effect/http/HttpRouter"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Layer from "effect/Layer"
import { readFile } from "node:fs/promises"
import { createServer } from "node:http"
import * as Control from "../../internal/control.ts"
import * as Mcp from "../../internal/mcp.ts"
import * as Server from "../../internal/server.ts"
import type { Options } from "../DevToolsServer.ts"

// This path resolves from both src/node/internal and dist/node/internal.
const viewerFile = new URL("../../../dist/viewer.html", import.meta.url)

const viewer = (size: number, fields: ReadonlyArray<string> | undefined) =>
  HttpRouter.add(
    "GET",
    "/",
    Effect.map(
      Effect.promise(() => readFile(viewerFile, "utf8").catch(() => undefined)),
      (html) =>
        html === undefined
          ? HttpServerResponse.text(
            "The DevTools page isn't built. Run `pnpm build-viewer` in @effect/ui-devtools.",
            { status: 404 }
          )
          : HttpServerResponse.html(
            html.replace(
              "<head>",
              () => "<head>" + Control.metaTag({ size, fields })
            )
          )
    )
  )

// The server's routes, for the HttpServer that `listener` provides.
export const app = (options: Options | undefined) =>
  Layer.unwrap(Effect.sync(() => {
    const size = Math.max(1, options?.size ?? 1_000)
    const { routes, server } = Server.make({
      size,
      dispatch: options?.dispatch ?? false,
      keep: Math.max(0, options?.keep ?? 5),
      fields: options?.fields
    })
    return HttpRouter.serve(
      Layer.mergeAll(routes, viewer(size, options?.fields), Mcp.layer(server)),
      {
        disableLogger: true,
        disableListenLog: true
      }
    )
  }))

export const listener = (options: Options | undefined) =>
  NodeHttpServer.layer(createServer, {
    port: options?.port ?? Control.defaultPort,
    host: "127.0.0.1"
  })
