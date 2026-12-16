import { describe, it } from "@effect/vitest"
import * as Mime from "effect/http/Mime"
import { Assert } from "effect/testing"

describe("Mime", () => {
  it("looks up common static file types", () => {
    Assert.some(Mime.getType("index.html"), "text/html")
    Assert.some(Mime.getType("styles.css"), "text/css")
    Assert.some(Mime.getType("app.js"), "text/javascript")
    Assert.some(Mime.getType("image.png"), "image/png")
    Assert.some(Mime.getType("document.pdf"), "application/pdf")
    Assert.some(Mime.getType("font.woff2"), "font/woff2")
  })

  it("looks up standard MIME types", () => {
    Assert.some(Mime.getType("feed.atom"), "application/atom+xml")
    Assert.some(Mime.getType("archive.jar"), "application/java-archive")
    Assert.some(Mime.getType("calendar.ics"), "text/calendar")
    Assert.some(Mime.getType("model.glb"), "model/gltf-binary")
  })

  it("looks up script source types", () => {
    Assert.some(Mime.getType("scripts/check.py"), "text/x-python")
    Assert.some(Mime.getType("scripts/check.sh"), "text/x-shellscript")
  })

  it("returns none for unknown and missing extensions", () => {
    Assert.isNone(Mime.getType("file.unknown"))
    Assert.isNone(Mime.getType("/directory/file"))
  })

  it("handles extensions case-insensitively", () => {
    Assert.some(Mime.getType("/directory/INDEX.HTML"), "text/html")
    Assert.some(Mime.getType("PHOTO.JpEg"), "image/jpeg")
  })

  it("exposes reverse lookups at the module level", () => {
    Assert.some(Mime.getExtension("text/html; charset=utf-8"), "html")
    Assert.some(Mime.getAllExtensions("text/html"), new Set(["html", "htm", "shtml"]))
    Assert.some(Mime.getAllExtensions("text/html; charset=utf-8"), new Set(["html", "htm", "shtml"]))
  })
})
