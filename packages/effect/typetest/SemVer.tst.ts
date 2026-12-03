import type { Result } from "effect"
import { pipe, SemVer } from "effect"
import { describe, expect, it } from "tstyche"

describe("SemVer", () => {
  it("Input accepts only well-formed version string literals", () => {
    expect("1.2.3").type.toBeAssignableTo<SemVer.Input>()
    expect("1.0.0-rc.1+build.5").type.toBeAssignableTo<SemVer.Input>()
    expect("1.2").type.not.toBeAssignableTo<SemVer.Input>()
    expect("v1.2.3").type.not.toBeAssignableTo<SemVer.Input>()
    expect("01.2.3").type.not.toBeAssignableTo<SemVer.Input>()
    expect("1e3.0.0").type.not.toBeAssignableTo<SemVer.Input>()
    expect("1.2.x").type.not.toBeAssignableTo<SemVer.Input>()
    expect<string>().type.not.toBeAssignableTo<SemVer.Input>()
  })

  it("Input accepts versions and components", () => {
    expect(SemVer.parseUnsafe("1.2.3")).type.toBeAssignableTo<SemVer.Input>()
    expect({ major: 1, minor: 2, patch: 3, prerelease: ["rc", 1] }).type.toBeAssignableTo<SemVer.Input>()
    expect({ major: 1, minor: 2 }).type.not.toBeAssignableTo<SemVer.Input>()
    expect(SemVer.fromInput("1.2.3")).type.toBe<Result.Result<SemVer.SemVer, SemVer.SemVerError>>()
  })

  it("narrows between Release and Prerelease via guards", () => {
    const version = SemVer.parseUnsafe("1.2.3")

    if (SemVer.isPrerelease(version)) {
      expect(version).type.toBe<SemVer.Prerelease>()
    } else {
      expect(version).type.toBe<SemVer.Release>()
    }
    expect([version].filter(SemVer.isRelease)).type.toBe<Array<SemVer.Release>>()
  })

  it("narrows make and withPrerelease based on prerelease input", () => {
    const version = SemVer.parseUnsafe("1.2.3")
    const core: Pick<SemVer.Components, "major" | "minor" | "patch"> = { major: 1, minor: 2, patch: 3 }
    const dynamicIds: ReadonlyArray<string | number> = []
    const rel = SemVer.make({ major: 1, minor: 2, patch: 3, prerelease: [] })

    expect(rel).type.toBe<SemVer.Release>()
    expect(SemVer.make({ major: 1, minor: 2, patch: 3, prerelease: undefined })).type.toBe<SemVer.Release>()
    expect(SemVer.make({ ...rel, patch: 4 })).type.toBe<SemVer.Release>()
    expect(SemVer.make({ major: 1, minor: 2, patch: 3, prerelease: ["rc", 1] })).type.toBe<SemVer.Prerelease>()
    // A widened value may still carry `prerelease` at runtime
    expect(SemVer.make(core)).type.toBe<SemVer.SemVer>()

    expect(pipe(version, SemVer.withPrerelease([]))).type.toBe<SemVer.Release>()
    expect(SemVer.withPrerelease(version, ["rc", 1])).type.toBe<SemVer.Prerelease>()
    expect(SemVer.withPrerelease(version, dynamicIds)).type.toBe<SemVer.SemVer>()
  })

  it("returns precise variants from release, bump helpers, withBuild, and ordering", () => {
    const version = SemVer.parseUnsafe("1.2.3")
    const rel = SemVer.release(version)
    const pre = SemVer.bumpPrerelease(version)

    expect(rel).type.toBe<SemVer.Release>()
    expect(SemVer.bumpMajor(version)).type.toBe<SemVer.Release>()
    expect(pre).type.toBe<SemVer.Prerelease>()

    expect(SemVer.bump(version, "minor" as "major" | "minor" | "patch")).type.toBe<SemVer.Release>()
    expect(pipe(version, SemVer.bump("premajor" as "premajor" | "prerelease"))).type.toBe<SemVer.Prerelease>()
    expect(SemVer.bump(version, "minor" as SemVer.ReleaseType)).type.toBe<SemVer.SemVer>()

    expect(SemVer.withBuild(rel, ["001"])).type.toBe<SemVer.Release>()
    expect(pipe(pre, SemVer.withBuild(["001"]))).type.toBe<SemVer.Prerelease>()

    expect(SemVer.max(rel, rel)).type.toBe<SemVer.Release>()
    expect(SemVer.clamp(rel, { minimum: rel, maximum: rel })).type.toBe<SemVer.Release>()
  })
})
