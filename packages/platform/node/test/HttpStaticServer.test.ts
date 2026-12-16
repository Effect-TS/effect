import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import * as NodeHttpPlatform from "@effect/platform-node/NodeHttpPlatform"
import * as NodePathLayer from "@effect/platform-node/NodePath"
import { describe, it } from "@effect/vitest"
import { HttpRouter, HttpStaticServer } from "effect/http"
import * as Layer from "effect/Layer"
import { Assert } from "effect/testing"
import * as Fs from "node:fs"
import { copyFile, cp, mkdtemp, rm, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import * as NodePath from "node:path"
import { fileURLToPath } from "node:url"
import { vi } from "vitest"

vi.mock("node:fs", async (importOriginal) => {
  const original = await importOriginal<typeof Fs>()
  return { ...original, createReadStream: vi.fn(original.createReadStream) }
})

const fixturesRoot = fileURLToPath(new URL("./fixtures/http-static-server", import.meta.url))
const fixturesOutsideFile = fileURLToPath(new URL("./fixtures/http-static-server-outside.txt", import.meta.url))

const staticFilesLayer = Layer.mergeAll(
  NodePathLayer.layer,
  NodeFileSystem.layer,
  NodeHttpPlatform.layer
)

const makeHandler = (
  root: string,
  options: Omit<Parameters<typeof HttpStaticServer.layer>[0], "root"> = {}
) =>
  HttpRouter.toWebHandler(
    HttpStaticServer.layer({
      root,
      ...options
    }).pipe(Layer.provideMerge(staticFilesLayer)),
    { disableLogger: true }
  )

const withStaticFiles = async (
  run: (context: {
    readonly handler: (request: Request) => Promise<Response>
    readonly root: string
    readonly outsideFile: string
  }) => Promise<void>,
  options: Omit<Parameters<typeof HttpStaticServer.layer>[0], "root"> = {}
) => {
  const temporaryRoot = await mkdtemp(NodePath.join(tmpdir(), "effect-http-static-server-"))
  const root = NodePath.join(temporaryRoot, "root")
  const outsideFile = NodePath.join(temporaryRoot, NodePath.basename(fixturesOutsideFile))

  await Promise.all([
    cp(fixturesRoot, root, { recursive: true }),
    copyFile(fixturesOutsideFile, outsideFile)
  ])

  const { handler, dispose } = makeHandler(root, options)
  try {
    await run({ handler, root, outsideFile })
  } finally {
    await dispose()
    await rm(temporaryRoot, { recursive: true, force: true })
  }
}

describe("HttpStaticServer", { concurrent: false }, () => {
  it("serves files with expected content type and body", async () => {
    await withStaticFiles(async ({ handler }) => {
      const response = await handler(new Request("http://localhost/hello.txt"))
      Assert.strictEquals(response.status, 200)
      Assert.strictEquals(response.headers.get("content-type"), "text/plain; charset=utf-8")
      Assert.strictEquals((await response.text()).trimEnd(), "hello static file")
    })
  })

  it("serves default index file for directory paths", async () => {
    await withStaticFiles(async ({ handler }) => {
      const response = await handler(new Request("http://localhost/guide/"))
      Assert.strictEquals(response.status, 200)
      Assert.strictEquals(response.headers.get("content-type"), "text/html; charset=utf-8")
      Assert.strictEquals((await response.text()).trimEnd(), "<html><body>guide index</body></html>")
    })
  })

  for (const prefix of ["", "/static"]) {
    it(`redirects directory URLs with their query string under ${prefix || "/"}`, async () => {
      await withStaticFiles(async ({ handler }) => {
        const response = await handler(new Request(`http://localhost${prefix}/guide?x=1&next=%2Fdocs`))
        Assert.strictEquals(response.status, 301)
        Assert.strictEquals(response.headers.get("location"), `${prefix}/guide/?x=1&next=%2Fdocs`)

        const index = await handler(
          new Request(new URL(response.headers.get("location")!, "http://localhost"))
        )
        Assert.strictEquals(index.status, 200)
        Assert.isNull(index.headers.get("location"))
        Assert.strictEquals((await index.text()).trimEnd(), "<html><body>guide index</body></html>")
      }, { prefix: prefix || undefined })
    })
  }

  it("supports custom index file and disabled index fallback", async () => {
    await withStaticFiles(async ({ handler }) => {
      const response = await handler(new Request("http://localhost/custom/"))
      Assert.strictEquals(response.status, 200)
      Assert.strictEquals((await response.text()).trimEnd(), "<html><body>custom home</body></html>")
    }, { index: "home.html" })

    await withStaticFiles(async ({ handler }) => {
      const response = await handler(new Request("http://localhost/custom"))
      Assert.strictEquals(response.status, 404)
    }, { index: undefined })
  })

  it("returns 304 for If-None-Match exact, weak, and wildcard", async () => {
    await withStaticFiles(async ({ handler }) => {
      const warmup = await handler(new Request("http://localhost/conditional.txt"))
      const etag = warmup.headers.get("etag")
      Assert.notStrictEquals(etag, null)
      if (etag === null) {
        throw new Error("missing etag")
      }
      const weakComparable = etag.startsWith("W/") ? etag.slice(2) : `W/${etag}`

      const exact = await handler(
        new Request("http://localhost/conditional.txt", { headers: { "If-None-Match": etag } })
      )
      const weak = await handler(
        new Request("http://localhost/conditional.txt", { headers: { "If-None-Match": weakComparable } })
      )
      const any = await handler(new Request("http://localhost/conditional.txt", { headers: { "If-None-Match": "*" } }))

      Assert.equals([exact.status, weak.status, any.status], [304, 304, 304])
      Assert.strictEquals(exact.headers.get("etag"), etag)
      Assert.strictEquals(exact.headers.get("cache-control"), "public, max-age=60")
      Assert.isNull(exact.headers.get("content-type"))
      Assert.isNull(exact.headers.get("content-length"))
    }, { cacheControl: "public, max-age=60" })
  })

  it("returns 304 for If-Modified-Since and 200 when file changed", async () => {
    await withStaticFiles(async ({ handler, root }) => {
      const first = await handler(new Request("http://localhost/conditional.txt"))
      const lastModified = first.headers.get("last-modified")
      Assert.notStrictEquals(lastModified, null)
      if (lastModified === null) {
        throw new Error("missing last-modified")
      }

      const notModified = await handler(
        new Request("http://localhost/conditional.txt", {
          headers: {
            "If-Modified-Since": lastModified
          }
        })
      )
      Assert.strictEquals(notModified.status, 304)

      const conditionalFile = NodePath.join(root, "conditional.txt")
      await writeFile(conditionalFile, "updated conditional body")
      const updatedTime = new Date(Date.now() + 10_000)
      await utimes(conditionalFile, updatedTime, updatedTime)

      const modified = await handler(
        new Request("http://localhost/conditional.txt", {
          headers: {
            "If-Modified-Since": lastModified
          }
        })
      )
      Assert.strictEquals(modified.status, 200)
      Assert.strictEquals(await modified.text(), "updated conditional body")
    })
  })

  it("honors Range only for a matching strong If-Range ETag", async () => {
    await withStaticFiles(async ({ handler, root }) => {
      const first = await handler(new Request("http://localhost/range.txt"))
      const etag = first.headers.get("etag")!
      Assert.isFalse(etag.startsWith("W/"))
      const fullBody = await first.text()
      vi.mocked(Fs.createReadStream).mockClear()

      const matching = await handler(
        new Request("http://localhost/range.txt", {
          headers: { Range: "bytes=0-10", "If-Range": etag }
        })
      )
      Assert.strictEquals(matching.status, 206)
      Assert.strictEquals(matching.headers.get("content-range"), `bytes 0-10/${fullBody.length}`)
      Assert.strictEquals(await matching.text(), "0123456789a")
      // Only the selected range acquires a source, not the discarded full response.
      Assert.equals(vi.mocked(Fs.createReadStream).mock.calls, [[NodePath.join(root, "range.txt"), {
        start: 0,
        end: 10
      }]])

      // Weak tags and Last-Modified dates never match: filesystem metadata
      // cannot prove a date is a strong validator.
      for (const ifRange of [`W/${etag}`, first.headers.get("last-modified")!]) {
        const response = await handler(
          new Request("http://localhost/range.txt", {
            headers: { Range: "bytes=0-10", "If-Range": ifRange }
          })
        )
        Assert.strictEquals(response.status, 200)
        Assert.isNull(response.headers.get("content-range"))
        Assert.strictEquals(await response.text(), fullBody)
      }
    })
  })

  it.each(["bytes=10-", "bytes=100-200"])(
    "returns the full changed file for a stale If-Range ETag with Range %s",
    async (range) => {
      await withStaticFiles(async ({ handler, root }) => {
        const first = await handler(new Request("http://localhost/range.txt"))
        const etag = first.headers.get("etag")!
        await first.text()
        const updatedBody = "NEW-NEW-NEW-NEW-NEW-NEW-"
        await writeFile(NodePath.join(root, "range.txt"), updatedBody)
        const resumed = await handler(
          new Request("http://localhost/range.txt", {
            headers: { Range: range, "If-Range": etag }
          })
        )
        Assert.strictEquals(resumed.status, 200)
        Assert.isNull(resumed.headers.get("content-range"))
        Assert.strictEquals(resumed.headers.get("content-length"), String(updatedBody.length))
        Assert.notStrictEquals(resumed.headers.get("etag"), etag)
        Assert.strictEquals(await resumed.text(), updatedBody)
      })
    }
  )

  it("handles range requests for valid, invalid, and malformed headers", async () => {
    await withStaticFiles(async ({ handler }) => {
      const full = await handler(new Request("http://localhost/range.txt"))
      const etag = full.headers.get("etag")!
      const fullBody = await full.text()
      const fileSize = fullBody.length

      const first = await handler(new Request("http://localhost/range.txt", { headers: { Range: "bytes=0-10" } }))
      Assert.strictEquals(first.status, 206)
      Assert.strictEquals(first.headers.get("content-range"), `bytes 0-10/${fileSize}`)
      Assert.strictEquals(await first.text(), "0123456789a")

      const openEnded = await handler(new Request("http://localhost/range.txt", { headers: { Range: "bytes=5-" } }))
      Assert.strictEquals(openEnded.status, 206)
      Assert.strictEquals(openEnded.headers.get("content-range"), `bytes 5-${fileSize - 1}/${fileSize}`)
      Assert.strictEquals(await openEnded.text(), fullBody.slice(5))

      const suffix = await handler(new Request("http://localhost/range.txt", { headers: { Range: "bytes=-10" } }))
      Assert.strictEquals(suffix.status, 206)
      Assert.strictEquals(suffix.headers.get("content-range"), `bytes ${fileSize - 10}-${fileSize - 1}/${fileSize}`)
      Assert.strictEquals(await suffix.text(), fullBody.slice(-10))

      vi.mocked(Fs.createReadStream).mockClear()
      const invalid = await handler(
        new Request("http://localhost/range.txt", {
          headers: { Range: "bytes=100-200", "If-Range": etag }
        })
      )
      Assert.strictEquals(invalid.status, 416)
      Assert.strictEquals(invalid.headers.get("content-range"), `bytes */${fileSize}`)
      Assert.strictEquals(await invalid.text(), "")
      Assert.equals(vi.mocked(Fs.createReadStream).mock.calls, [])

      const malformed = await handler(new Request("http://localhost/range.txt", { headers: { Range: "bytes=abc" } }))
      Assert.strictEquals(malformed.status, 200)
      Assert.strictEquals(await malformed.text(), fullBody)
    })
  })

  const unsafeRangeInteger = (BigInt(Number.MAX_SAFE_INTEGER) + BigInt(1)).toString()

  it.each([
    `bytes=${unsafeRangeInteger}-`,
    `bytes=${unsafeRangeInteger}-${unsafeRangeInteger}`
  ])("returns 416 for a range start above Number.MAX_SAFE_INTEGER: %s", async (range) => {
    await withStaticFiles(async ({ handler }) => {
      const fullBody = await handler(new Request("http://localhost/range.txt")).then((response) => response.text())
      const response = await handler(
        new Request("http://localhost/range.txt", { headers: { Range: range } })
      )

      Assert.strictEquals(response.status, 416)
      Assert.strictEquals(response.headers.get("content-range"), `bytes */${fullBody.length}`)
      Assert.strictEquals(await response.text(), "")
    })
  })

  it.each([
    `bytes=0-${unsafeRangeInteger}`,
    `bytes=-${unsafeRangeInteger}`
  ])("returns the whole file as 206 for range ends and suffixes above Number.MAX_SAFE_INTEGER: %s", async (range) => {
    await withStaticFiles(async ({ handler }) => {
      const fullBody = await handler(new Request("http://localhost/range.txt")).then((response) => response.text())
      const response = await handler(new Request("http://localhost/range.txt", { headers: { Range: range } }))

      Assert.strictEquals(response.status, 206)
      Assert.strictEquals(response.headers.get("content-range"), `bytes 0-${fullBody.length - 1}/${fullBody.length}`)
      Assert.strictEquals(response.headers.get("content-length"), String(fullBody.length))
      Assert.strictEquals(await response.text(), fullBody)
    })
  })

  it("clamps a range end above Number.MAX_SAFE_INTEGER while preserving a nonzero start", async () => {
    await withStaticFiles(async ({ handler }) => {
      const fullBody = await handler(new Request("http://localhost/range.txt")).then((response) => response.text())
      const response = await handler(
        new Request("http://localhost/range.txt", { headers: { Range: `bytes=5-${unsafeRangeInteger}` } })
      )

      Assert.strictEquals(response.status, 206)
      Assert.strictEquals(response.headers.get("content-range"), `bytes 5-${fullBody.length - 1}/${fullBody.length}`)
      Assert.strictEquals(response.headers.get("content-length"), String(fullBody.length - 5))
      Assert.strictEquals(await response.text(), fullBody.slice(5))
    })
  })

  it("handles SPA fallback for html accept and missing routes", async () => {
    await withStaticFiles(async ({ handler }) => {
      const htmlFallback = await handler(new Request("http://localhost/missing", { headers: { accept: "text/html" } }))
      Assert.strictEquals(htmlFallback.status, 200)
      Assert.strictEquals((await htmlFallback.text()).trimEnd(), "<html><body>root index</body></html>")

      const withExtension = await handler(
        new Request("http://localhost/missing.js", { headers: { accept: "text/html" } })
      )
      Assert.strictEquals(withExtension.status, 404)

      const withoutHtmlAccept = await handler(
        new Request("http://localhost/missing", { headers: { accept: "application/json" } })
      )
      Assert.strictEquals(withoutHtmlAccept.status, 404)
    }, { spa: true, index: "index.html" })
  })

  it("rejects directory traversal attempts", async () => {
    await withStaticFiles(async ({ handler, outsideFile }) => {
      const plainTraversal = await handler(new Request("http://localhost/../../../etc/passwd"))
      const encodedTraversal = await handler(new Request("http://localhost/..%2F..%2Fetc%2Fpasswd"))
      const encodedExistingParentFileTraversal = await handler(
        new Request(`http://localhost/..%2F${encodeURIComponent(NodePath.basename(outsideFile))}`)
      )

      Assert.equals([
        plainTraversal.status,
        encodedTraversal.status,
        encodedExistingParentFileTraversal.status
      ], [
        404,
        404,
        404
      ])
    })
  })

  it("rejects null bytes and malformed uri encoding", async () => {
    await withStaticFiles(async ({ handler }) => {
      const nullByte = await handler(new Request("http://localhost/null%00byte.txt"))
      const malformed = await handler(new Request("http://localhost/%E0%A4%A"))

      Assert.equals([nullByte.status, malformed.status], [404, 404])
    })
  })

  it("applies custom mime types and cache-control", async () => {
    await withStaticFiles(async ({ handler }) => {
      const response = await handler(new Request("http://localhost/hello.txt"))
      Assert.strictEquals(response.status, 200)
      Assert.strictEquals(response.headers.get("content-type"), "application/x-custom-text")
      Assert.strictEquals(response.headers.get("cache-control"), "public, max-age=120")
    }, {
      cacheControl: "public, max-age=120",
      mimeTypes: {
        txt: "application/x-custom-text"
      }
    })
  })

  it("uses application/octet-stream for unknown extension and 404 for missing file", async () => {
    await withStaticFiles(async ({ handler }) => {
      const unknown = await handler(new Request("http://localhost/file.binx"))
      Assert.strictEquals(unknown.status, 200)
      Assert.strictEquals(unknown.headers.get("content-type"), "application/octet-stream")

      const missing = await handler(new Request("http://localhost/does-not-exist.txt"))
      Assert.strictEquals(missing.status, 404)
    })
  })
})
