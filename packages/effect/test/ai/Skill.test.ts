import { describe, it } from "@effect/vitest"
import * as Skill from "effect/ai/Skill"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { Assert } from "effect/testing"

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

describe("Skill", () => {
  it("validates frontmatter and file paths on construction", () => {
    const skill = Skill.make({
      frontmatter: { name: "refunds", description: "Process customer refunds" },
      instructions: "Read references/policy.md before issuing a refund."
    })
    Assert.instanceOf(skill, Skill.Skill)
    Assert.equals(skill.files, {})

    Assert.throws(() =>
      Skill.make({
        frontmatter: { name: "Bad_Name", description: "Process customer refunds" },
        instructions: ""
      })
    )

    Assert.throws(() =>
      Skill.make({
        frontmatter: { name: "refunds", description: "Process customer refunds", revision: 1n as any },
        instructions: ""
      })
    )

    for (const path of ["../secret.txt", "C:/notes.txt", "SKILL.md"]) {
      Assert.throws(() =>
        Skill.make({
          frontmatter: { name: "refunds", description: "Process customer refunds" },
          instructions: "",
          files: { [path]: "secret" }
        })
      )
    }
  })

  it.effect("round-trips through toFiles and fromFiles, and rejects invalid file bundles", () =>
    Effect.gen(function*() {
      const inputFiles: Record<string, string | Uint8Array> = {
        "references/policy.md": "Refunds over $100 require approval.",
        "assets/logo.png": PNG
      }
      Object.defineProperty(inputFiles, "__proto__", {
        value: "proto-file",
        enumerable: true,
        writable: true,
        configurable: true
      })
      const skill = Skill.make({
        frontmatter: {
          name: "refunds",
          description: "yes: it's #1",
          metadata: { version: "1.0" },
          "#note": "retain"
        },
        instructions: "Read references/policy.md before issuing a refund.",
        files: inputFiles
      })

      const roundTripped = yield* Skill.fromFiles(Skill.toFiles(skill))
      Assert.equals(roundTripped, skill)
      Assert.isTrue(Object.hasOwn(roundTripped.files, "__proto__"))

      const missingSkillMd = yield* Effect.flip(Skill.fromFiles({ "references/policy.md": "orphan" }))
      Assert.isTrue(Cause.isIllegalArgumentError(missingSkillMd))

      const badFrontmatter = yield* Effect.flip(
        Skill.fromFiles({ "SKILL.md": "---\nname: Bad_Name\ndescription: bad\n---\n\nBody" })
      )
      Assert.isTrue(Cause.isIllegalArgumentError(badFrontmatter))

      const malformedYaml = yield* Effect.flip(
        Skill.fromFiles({ "SKILL.md": "---\nname: [unclosed\n---\n\nBody" })
      )
      Assert.strictEquals(malformedYaml.message, "SKILL.md is missing valid YAML frontmatter")
    }))

  it.effect("round-trips text and binary files through JSON", () =>
    Effect.gen(function*() {
      const skill = Skill.make({
        frontmatter: { name: "refunds", description: "Process customer refunds" },
        instructions: "Read references/policy.md before issuing a refund.",
        files: {
          "references/policy.md": "Refunds over $100 require approval.",
          "assets/logo.png": PNG
        }
      })

      const codec = Schema.fromJsonString(Schema.toCodecJson(Skill.Skill))
      const encoded = yield* Schema.encodeEffect(codec)(skill)
      const decoded = yield* Schema.decodeUnknownEffect(codec)(encoded)

      Assert.instanceOf(decoded, Skill.Skill)
      Assert.instanceOf(decoded.files["assets/logo.png"], Uint8Array)
      Assert.equals(decoded, skill)
    }))
})
