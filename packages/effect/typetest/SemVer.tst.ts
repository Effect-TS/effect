import type { Array as Arr, Result } from "effect"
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
    const versions: ReadonlyArray<SemVer.SemVer> = [version]

    if (SemVer.isPrerelease(version)) {
      expect(version).type.toBe<SemVer.Prerelease>()
      expect(version.prerelease).type.toBe<Arr.NonEmptyReadonlyArray<string | number>>()
      expect(version.prerelease[0]).type.toBe<string | number>()
    } else {
      expect(version).type.toBe<SemVer.Release>()
      expect(version.prerelease).type.toBe<readonly []>()
    }

    if (SemVer.isRelease(version)) {
      expect(version).type.toBe<SemVer.Release>()
    } else {
      expect(version).type.toBe<SemVer.Prerelease>()
    }

    expect(versions.filter(SemVer.isRelease)).type.toBe<Array<SemVer.Release>>()
    expect(versions.filter(SemVer.isPrerelease)).type.toBe<Array<SemVer.Prerelease>>()
  })

  it("narrows make and withPrerelease based on prerelease input", () => {
    const version = SemVer.parseUnsafe("1.2.3")
    const components = {} as SemVer.Components
    const dynamicIds: ReadonlyArray<string | number> = []

    const core: Pick<SemVer.Components, "major" | "minor" | "patch"> = { major: 1, minor: 2, patch: 3 }
    const rel = SemVer.make({ major: 1, minor: 2, patch: 3, prerelease: [] })
    const pre = SemVer.make({ major: 1, minor: 2, patch: 3, prerelease: ["rc", 1] })

    expect(rel).type.toBe<SemVer.Release>()
    expect(SemVer.make({ major: 1, minor: 2, patch: 3, prerelease: undefined })).type.toBe<SemVer.Release>()
    // A widened value may still carry `prerelease` at runtime
    expect(SemVer.make(core)).type.toBe<SemVer.SemVer>()
    expect(pre).type.toBe<SemVer.Prerelease>()
    expect(SemVer.make(components)).type.toBe<SemVer.SemVer>()
    expect(SemVer.make({ ...rel, patch: 4 })).type.toBe<SemVer.Release>()
    expect(SemVer.make({ ...pre, prerelease: [] })).type.toBe<SemVer.Release>()

    expect(SemVer.withPrerelease(version, [])).type.toBe<SemVer.Release>()
    expect(pipe(version, SemVer.withPrerelease([]))).type.toBe<SemVer.Release>()
    expect(SemVer.withPrerelease(version, ["rc", 1])).type.toBe<SemVer.Prerelease>()
    expect(SemVer.withPrerelease(version, dynamicIds)).type.toBe<SemVer.SemVer>()
  })

  it("returns precise variants from release, bump helpers, withBuild, and ordering", () => {
    const version = SemVer.parseUnsafe("1.2.3")
    const rel = SemVer.release(version)
    const pre = SemVer.bumpPrerelease(version)
    const coreType = "minor" as "major" | "minor" | "patch"
    const preType = "prerelease" as "premajor" | "preminor" | "prepatch" | "prerelease"
    const releaseType = "minor" as SemVer.ReleaseType

    expect(rel).type.toBe<SemVer.Release>()
    expect(SemVer.bumpMajor(version)).type.toBe<SemVer.Release>()
    expect(SemVer.bumpMinor(version)).type.toBe<SemVer.Release>()
    expect(SemVer.bumpPatch(version)).type.toBe<SemVer.Release>()

    expect(pre).type.toBe<SemVer.Prerelease>()
    expect(SemVer.bumpPremajor(version)).type.toBe<SemVer.Prerelease>()
    expect(SemVer.bumpPreminor(version)).type.toBe<SemVer.Prerelease>()
    expect(SemVer.bumpPrepatch(version)).type.toBe<SemVer.Prerelease>()

    expect(SemVer.bump(version, coreType)).type.toBe<SemVer.Release>()
    expect(pipe(version, SemVer.bump(preType))).type.toBe<SemVer.Prerelease>()
    expect(SemVer.bump(version, releaseType)).type.toBe<SemVer.SemVer>()

    expect(SemVer.withBuild(rel, ["001"])).type.toBe<SemVer.Release>()
    expect(pipe(pre, SemVer.withBuild(["001"]))).type.toBe<SemVer.Prerelease>()

    expect(SemVer.min(rel, rel)).type.toBe<SemVer.Release>()
    expect(SemVer.max(rel, rel)).type.toBe<SemVer.Release>()
    expect(SemVer.max(rel, pre)).type.toBe<SemVer.SemVer>()
    expect(SemVer.clamp(rel, { minimum: rel, maximum: rel })).type.toBe<SemVer.Release>()
  })
})
