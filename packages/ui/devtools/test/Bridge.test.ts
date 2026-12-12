// @vitest-environment happy-dom
import { DevTools } from "@effect/ui-devtools"
import { afterEach, assert, describe, it } from "@effect/vitest"
import { Effect, Exit, Layer, Schema, Scope } from "effect"
import { UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { HtmlLocator } from "effect/ui/html/testing"
import { play } from "./fixtures/TwoEditors.ts"

const wait = (ms: number) => Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, ms)))
const token = "tok_live_9f2c"

describe("DevTools Bridge", { concurrent: false }, () => {
  afterEach(() => {
    delete (globalThis as Record<symbol, unknown>)[DevTools.bridgeKey]
    delete (window as unknown as Record<symbol, unknown>)[DevTools.bridgeKey]
    localStorage.clear()
    document.body.innerHTML = ""
  })

  it.live(
    "suppresses the overlay with panel: false, exposes Wire snapshots with redaction, and cleans up on close",
    () =>
      Effect.gen(function*() {
        const scope = yield* Scope.make()
        const services = yield* Layer.build(
          DevTools.layer({ panel: false, bridge: true })
        ).pipe(Scope.provide(scope))
        yield* play("open").pipe(
          Effect.provide(services),
          Scope.provide(scope)
        )
        yield* wait(20)

        assert.isNull(document.querySelector("iframe[data-effect-ui-devtools]"))

        const bridge = DevTools.readBridge()
        assert.isDefined(bridge)
        assert.isUndefined(bridge!.dispatch)

        const sessions = bridge!.sessions()
        assert.lengthOf(sessions, 1)

        const snapshot = bridge!.snapshot()
        assert.strictEqual(snapshot.session, sessions[0])
        assert.isAbove(snapshot.entryCount, 0)
        assert.isAbove(snapshot.lastSeq, 0)
        assert.deepStrictEqual(snapshot.failures, [])

        const serialized = JSON.stringify(snapshot)
        assert.notInclude(serialized, token)

        const editor = snapshot.instances.find((inst) => inst.path === "/Workspace/Editor[n2]")
        assert.isDefined(editor)
        assert.isTrue(editor!.mounted)
        assert.deepStrictEqual((editor!.props as { readonly token?: unknown })?.token, { "~redacted": true })

        const model = bridge!.model("/Workspace/Editor[n2]")
        assert.deepStrictEqual(model, editor!.model)

        const after = bridge!.entries({ afterSeq: snapshot.lastSeq })
        assert.lengthOf(after, 0)

        yield* Scope.close(scope, Exit.void)
        assert.isUndefined(DevTools.readBridge())
      }),
    30_000
  )

  it.live(
    "supports opt-in schema-validated dispatch and records failures",
    () =>
      Effect.gen(function*() {
        const Msg = UiSchema.TaggedEnum({
          Increment: {},
          Explode: {}
        })
        const Counter = Html.component({
          name: "BridgeCounter",
          model: Schema.Struct({ count: Schema.Number }),
          message: Msg
        }).make({
          init: () => ({ count: 0 }),
          update: {
            Increment: ($) => $.evolve({ count: (n) => n + 1 }),
            Explode: () => {
              throw new Error("boom in bridge")
            }
          },
          view: (h, model) =>
            h.div(
              h.p(String(model.count)),
              h.button.on("click", Msg.Explode()).children("Explode")
            )
        })

        const container = document.body.appendChild(document.createElement("div"))
        const services = yield* Layer.build(
          DevTools.layer({ panel: false, bridge: { dispatch: true } })
        )
        yield* Layer.build(
          BrowserHost.mount(Counter, {}, container)
        ).pipe(Effect.provide(services))
        yield* wait(20)

        const bridge = DevTools.readBridge()
        assert.isDefined(bridge)
        assert.isFunction(bridge!.dispatch)

        const root = bridge!.instances().find((inst) => inst.path === "/BridgeCounter")
        assert.isDefined(root)
        assert.deepStrictEqual(root!.model, { count: 0 })

        const outcome = yield* Effect.promise(() => bridge!.dispatch!(root!.instance, { _tag: "Increment" }))
        assert.strictEqual(outcome._tag, "Updated")
        yield* wait(20)
        assert.deepStrictEqual(bridge!.model("/BridgeCounter"), { count: 1 })

        const rejected = yield* Effect.exit(
          Effect.promise(() => bridge!.dispatch!(root!.instance, { _tag: "Invalid" }))
        )
        assert.isTrue(Exit.isFailure(rejected))

        HtmlLocator.click(HtmlLocator.getByRole(container, "button", { name: "Explode" }))
        yield* wait(20)

        const failures = bridge!.failures()
        assert.isAbove(failures.length, 0)
        assert.strictEqual(failures[0]!.kind, "Failed")
        assert.include(failures[0]!.message, "boom in bridge")
      }).pipe(Effect.scoped),
    30_000
  )
})
