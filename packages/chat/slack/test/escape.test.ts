import { escape } from "@effect/chat-slack/internal/escape"
import { describe, it } from "@effect/vitest"
import { Assert } from "effect/testing"

const sent = (text: string, notify = {}) => escape(text, notify, { flush: true }).sent

describe("escape", () => {
  it("escapes < outside code only", () => {
    Assert.strictEquals(sent("a <@U1> b"), "a &lt;@U1> b")
    Assert.strictEquals(sent("`<@U1>` and ``x <!here> y``"), "`<@U1>` and ``x <!here> y``")
    Assert.strictEquals(sent("```\n<@U1>\n```\n<@U1>"), "```\n<@U1>\n```\n&lt;@U1>")
    Assert.strictEquals(sent("~~~ts\nif (a < b) {}\n~~~"), "~~~ts\nif (a < b) {}\n~~~")
    Assert.strictEquals(sent("a `b < c"), "a `b &lt; c")
    Assert.strictEquals(sent("\\<@U1>"), "\\&lt;@U1>")
  })

  it("keeps the tokens the notify options allow", () => {
    const notify = { users: ["U1"], groups: ["S1"], broadcast: true }
    Assert.strictEquals(
      sent("<@U1> <@U2> <!subteam^S1> <!subteam^S2> <!here>", notify),
      "<@U1> &lt;@U2> <!subteam^S1> &lt;!subteam^S2> <!here>"
    )
    Assert.strictEquals(sent("<@U1|name>", { users: ["U1"] }), "<@U1|name>")
    Assert.strictEquals(sent("<!channel>", {}), "&lt;!channel>")
  })
})
