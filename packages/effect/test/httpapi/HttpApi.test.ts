import { describe, it } from "@effect/vitest"
import { Context } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api"
import { Assert } from "effect/testing"

describe("HttpApi", () => {
  it("stores the supplied identifier", () => {
    const api = HttpApi.make("Api")

    Assert.strictEquals(api.identifier, "Api")
  })

  it("initializes groups as a readonly record", () => {
    const api = HttpApi.make("Api")

    Assert.equals(api.groups, {})
  })

  it("stores __proto__ group and endpoint identifiers as own properties", () => {
    const group = HttpApiGroup.make("__proto__").add(
      HttpApiEndpoint.get("__proto__", "/proto")
    )
    const child = HttpApi.make("Child").add(group)
    const api = HttpApi.make("Api").addHttpApi(child)

    Assert.isTrue(Object.hasOwn(group.endpoints, "__proto__"))
    Assert.isTrue(Object.hasOwn(child.groups, "__proto__"))
    Assert.isTrue(Object.hasOwn(api.groups, "__proto__"))
    Assert.isTrue(Object.hasOwn(api.groups["__proto__"].endpoints, "__proto__"))

    const reflected: Array<string> = []
    HttpApi.reflect(api, {
      onGroup: ({ group }) => reflected.push(group.identifier),
      onEndpoint: ({ endpoint }) => reflected.push(endpoint.identifier)
    })
    Assert.equals(reflected, ["__proto__", "__proto__"])
  })

  it("does not mutate groups from the added API", () => {
    const group = HttpApiGroup.make("users").annotate(OpenApi.Title, "Users")
    const child = HttpApi.make("Child")
      .annotate(OpenApi.Description, "Child API")
      .add(group)
    const originalAnnotations = group.annotations

    const parent = HttpApi.make("Parent").addHttpApi(child)

    Assert.strictEquals(group.annotations, originalAnnotations)
    Assert.strictEquals(child.groups.users, group)
    Assert.notStrictEquals(parent.groups.users, group)
    Assert.strictEquals(Context.getUnsafe(parent.groups.users.annotations, OpenApi.Title), "Users")
    Assert.strictEquals(Context.getUnsafe(parent.groups.users.annotations, OpenApi.Description), "Child API")
  })

  it("does not add inherited groups", () => {
    const inherited = HttpApiGroup.make("inherited")
    const child = HttpApi.make("Child").add(HttpApiGroup.make("own"))
    Object.setPrototypeOf(child.groups, { inherited })

    const parent = HttpApi.make("Parent").addHttpApi(child)

    Assert.isTrue(Object.hasOwn(parent.groups, "own"))
    Assert.isFalse(Object.hasOwn(parent.groups, "inherited"))
  })

  it("keeps annotations from API variants isolated", () => {
    const group = HttpApiGroup.make("users").annotate(OpenApi.Title, "Users")
    const child = HttpApi.make("Child").add(group)
    const publicChild = child.annotate(OpenApi.Description, "Public API")
    const internalChild = child.annotate(OpenApi.Description, "Internal API")

    const publicParent = HttpApi.make("PublicParent").addHttpApi(publicChild)
    const internalParent = HttpApi.make("InternalParent").addHttpApi(internalChild)

    Assert.strictEquals(Context.getUnsafe(publicParent.groups.users.annotations, OpenApi.Description), "Public API")
    Assert.strictEquals(Context.getUnsafe(internalParent.groups.users.annotations, OpenApi.Description), "Internal API")
    Assert.notStrictEquals(publicParent.groups.users, internalParent.groups.users)

    const publicTag = OpenApi.fromApi(publicParent).tags.find((tag) => tag.name === "Users")
    const internalTag = OpenApi.fromApi(internalParent).tags.find((tag) => tag.name === "Users")
    Assert.defined(publicTag)
    Assert.defined(internalTag)
    Assert.strictEquals(publicTag.description, "Public API")
    Assert.strictEquals(internalTag.description, "Internal API")
  })

  it("preserves group annotation precedence", () => {
    const group = HttpApiGroup.make("users").annotate(OpenApi.Title, "Group title")
    const child = HttpApi.make("Child")
      .annotate(OpenApi.Title, "API title")
      .add(group)

    const parent = HttpApi.make("Parent").addHttpApi(child)

    Assert.strictEquals(Context.getUnsafe(parent.groups.users.annotations, OpenApi.Title), "Group title")
  })
})
