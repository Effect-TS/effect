import type { Effect } from "effect"
import { HttpApi, type HttpApiClient, HttpApiGroup, HttpApiHtcpcp } from "effect/http-api"
import { describe, expect, it } from "tstyche"

const brew = HttpApiHtcpcp.brew("brew", "/darjeeling")
const discovery = HttpApiHtcpcp.root("BREW")("discover")
const api = HttpApi.make("Appliance").add(HttpApiGroup.make("pot").add(brew, discovery))
declare const client: HttpApiClient.ForApi<typeof api>
type BrewRequest = Parameters<typeof client.pot.brew>[0]

describe("HttpApiHtcpcp", () => {
  it("infers commands for the generated client and for the server handler", () => {
    type Command = "start" | "stop"
    type Payload =
      | { readonly beverage: "coffee"; readonly command: Command }
      | { readonly beverage: "tea"; readonly command: Command }
    expect<BrewRequest["payload"]>().type.toBe<Payload>()
    expect<typeof brew["~Request"]["payload"]>().type.toBe<Payload>()
  })

  it("infers bodyless tea discovery and its required Alternates header", () => {
    type Request = Parameters<typeof client.pot.discover>[0]
    expect<Extract<Request["payload"], { readonly beverage: "tea" }>>().type.toBe<{ readonly beverage: "tea" }>()
    type Response = Effect.Success<ReturnType<typeof client.pot.discover>>
    type Discovery = Extract<Response, { readonly _tag: "TeaDiscovery" }>
    expect<Discovery["headers"]["alternates"]>().type.toBe<string>()
  })
})
