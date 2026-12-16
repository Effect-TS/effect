import { describe, it } from "@effect/vitest"
import { Result, Schema } from "effect"
import { Cookies } from "effect/http"
import { Assert, TestSchema } from "effect/testing"

describe("Cookies", () => {
  describe("makeCookie", () => {
    it("rejects cookie attribute delimiters in names, domains, and paths", () => {
      Assert.failure(
        Cookies.makeCookie("a; Domain=evil.com; b", "token"),
        Cookies.CookiesError.fromReason("InvalidCookieName")
      )
      Assert.failure(
        Cookies.makeCookie("session", "token", { domain: "legit.com; Domain=.parent.tld" }),
        Cookies.CookiesError.fromReason("InvalidCookieDomain")
      )
      Assert.failure(
        Cookies.makeCookie("session", "token", { path: "/; HttpOnly" }),
        Cookies.CookiesError.fromReason("InvalidCookiePath")
      )
    })

    it("accepts RFC 6265 token names and legitimate domains and paths", () => {
      for (const domain of ["sub.example.com", ".sub.example.com"]) {
        const cookie = Result.getOrThrow(
          Cookies.makeCookie("!#$%&'*+-.^_`|~", "token", {
            domain,
            path: "/some-path_with~chars/%20"
          })
        )

        Assert.strictEquals(
          Cookies.serializeCookie(cookie),
          `!#$%&'*+-.^_\`|~=token; Domain=${domain}; Path=/some-path_with~chars/%20`
        )
      }
    })
  })

  describe("fromSetCookie", () => {
    it("trims cookie pairs and ignores invalid cookie names", () => {
      const cookies = Cookies.fromSetCookie([
        "bad name=value",
        "session\t=\tabc",
        "encoded = %20abc%20"
      ])

      Assert.isNone(Cookies.get(cookies, "bad name"))
      Assert.some(Cookies.getValue(cookies, "session"), "abc")
      Assert.some(Cookies.getValue(cookies, "encoded"), " abc ")
    })

    it("ignores invalid Max-Age attributes", () => {
      Assert.equals(
        Cookies.toSetCookieHeaders(Cookies.fromSetCookie([
          "session=abc; Max-Age=0oops",
          "theme=dark; Max-Age=60; Max-Age=1.5"
        ])),
        ["session=abc", "theme=dark; Max-Age=60"]
      )
    })
  })

  describe("identity", () => {
    it("keeps same-name cookies with a different domain or path, in the order they were last set", () => {
      const cookies = Cookies.fromSetCookie([
        "session=a",
        "session=b; Domain=example.com",
        "session=c; Path=/",
        "session=d; Path=/API",
        "session=h; Path=/api",
        "0=zero",
        "Session=e",
        "session=f; Domain=.EXAMPLE.com",
        "session=g; Path=/"
      ])

      Assert.equals(Cookies.toSetCookieHeaders(cookies), [
        "session=a",
        "session=d; Path=/API",
        "session=h; Path=/api",
        "0=zero",
        "Session=e",
        "session=f; Domain=EXAMPLE.com",
        "session=g; Path=/"
      ])
      Assert.some(Cookies.get(cookies, "session"), Cookies.makeCookieUnsafe("session", "g", { path: "/" }))
      Assert.some(Cookies.getValue(cookies, "session"), "g")
      Assert.equals(Cookies.toRecord(cookies), { session: "g", Session: "e", "0": "zero" })
      Assert.strictEquals(Cookies.toCookieHeader(cookies), "session=g; 0=zero; Session=e")
      Assert.equals(Cookies.toSetCookieHeaders(Cookies.remove(cookies, "session")), ["0=zero", "Session=e"])
    })

    it("set, expireCookie and merge replace only the cookie with the same domain and path", () => {
      const cookies = Cookies.empty.pipe(
        Cookies.setUnsafe("theme", "light", { path: "/" }),
        Cookies.expireCookieUnsafe("session", { path: "/" }),
        Cookies.expireCookieUnsafe("session", { domain: "example.com", path: "/" }),
        Cookies.merge(Cookies.fromSetCookie(["theme=blue; Path=/", "theme=red; Path=/docs"]))
      )

      Assert.equals(Cookies.toSetCookieHeaders(cookies), [
        "session=; Max-Age=0; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT",
        "session=; Max-Age=0; Domain=example.com; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT",
        "theme=blue; Path=/",
        "theme=red; Path=/docs"
      ])
    })
  })

  describe("parseHeader", () => {
    it("unquotes values surrounded by whitespace", () => {
      Assert.equals(Cookies.parseHeader("a=\"1\" ; b= \"2\""), { a: "1", b: "2" })
    })
  })

  describe("toSetCookieHeaders", () => {
    const invalidCookie = {
      name: "session",
      value: "token",
      valueEncoded: "token",
      options: { domain: "legit.com; Domain=.evil.com" }
    } as unknown as Cookies.Cookie

    it("rejects invalid cookies supplied through fromIterable", () => {
      const cookies = Cookies.fromIterable([invalidCookie])

      Assert.match(Assert.throws(() => Cookies.toSetCookieHeaders(cookies), Error).message, /InvalidCookieDomain/)
    })

    it("rejects invalid cookies supplied through setCookie", () => {
      const cookies = Cookies.setCookie(Cookies.empty, invalidCookie)

      Assert.match(Assert.throws(() => Cookies.toSetCookieHeaders(cookies), Error).message, /InvalidCookieDomain/)
    })
  })

  it("expireCookie returns a Result with an expired Set-Cookie value", () => {
    Assert.success(
      Cookies.expireCookie(Cookies.empty, "session", { path: "/", secure: true }),
      Cookies.fromReadonlyRecord({
        session: Cookies.makeCookieUnsafe("session", "", {
          path: "/",
          secure: true,
          maxAge: 0,
          expires: new Date(0)
        })
      })
    )
  })

  it("expireCookieUnsafe adds an expired Set-Cookie value", () => {
    Assert.equals(
      Cookies.expireCookieUnsafe(Cookies.empty, "session", { path: "/", secure: true }),
      Cookies.fromReadonlyRecord({
        session: Cookies.makeCookieUnsafe("session", "", {
          path: "/",
          secure: true,
          maxAge: 0,
          expires: new Date(0)
        })
      })
    )
  })

  describe("Schema.Cookies", () => {
    it("serializerIso round trips an ordered array of scoped cookies", () => {
      const iso = Schema.toIso(Schema.Cookies)
      const values = [
        Cookies.makeCookieUnsafe("session", "root", { path: "/" }),
        Cookies.makeCookieUnsafe("0", "zero"),
        Cookies.makeCookieUnsafe("session", "api", { path: "/api" })
      ]
      const cookies = Cookies.fromIterable(values)
      Assert.equals(cookies.cookies, values)
      Assert.equals(iso.get(cookies), values)
      Assert.equals(Cookies.toSetCookieHeaders(iso.set(values)), [
        "session=root; Path=/",
        "0=zero",
        "session=api; Path=/api"
      ])
    })

    it("toCodecJson", async () => {
      const schema = Schema.Cookies
      const asserts = new TestSchema.Asserts(Schema.toCodecJson(Schema.toType(schema)))

      const encoding = asserts.encoding()

      await encoding.succeed(
        Cookies.fromSetCookie([
          "sessionId=abc123; Path=/; HttpOnly; Secure",
          "sessionId=api; Path=/api",
          "language=en; Domain=.example.com; SameSite=Lax"
        ]),
        [
          "sessionId=abc123; Path=/; HttpOnly; Secure",
          "sessionId=api; Path=/api",
          "language=en; Domain=example.com; SameSite=Lax"
        ]
      )
    })
  })

  it("RecordFromCookies converts cookies to decoded string values", () => {
    const cookies = Cookies.fromSetCookie(["session=abc", "theme=dark"])

    Assert.equals(Schema.decodeSync(Schema.RecordFromCookies)(cookies), {
      session: "abc",
      theme: "dark"
    })
    Assert.equals(
      Cookies.toSetCookieHeaders(
        Schema.encodeSync(Schema.RecordFromCookies)({ session: "abc", theme: "dark" })
      ),
      ["session=abc", "theme=dark"]
    )
  })

  it("get and getValue return Option", () => {
    const cookies = Cookies.fromSetCookie("session=abc; Path=/")
    Assert.isSome(Cookies.get(cookies, "session"))
    Assert.some(Cookies.getValue(cookies, "session"), "abc")
    Assert.isNone(Cookies.get(cookies, "missing"))
    Assert.isNone(Cookies.getValue(cookies, "missing"))
    Assert.isNone(Cookies.get(Cookies.empty, "constructor"))
  })

  it("identifies cookies errors", () => {
    Assert.isTrue(Cookies.isCookiesError(Cookies.CookiesError.fromReason("InvalidCookieName")))
    Assert.isFalse(Cookies.isCookiesError({ _tag: "CookiesError" }))
    Assert.isFalse(Cookies.isCookiesError(null))
  })

  describe("scoped storage", () => {
    const now = Date.parse("2026-10-20T00:00:00Z")
    const header = (jar: ReadonlyArray<Cookies.Cookie>, url: string) => Cookies.toRequestCookieHeader(jar, url, now)

    it("isolates host-only cookies without overwriting another host's session", () => {
      const api = Cookies.mergeIntoArray(
        [],
        "https://api.example.com/account",
        Cookies.fromSetCookie("session=secret"),
        now
      )
      Assert.strictEquals(header(api, "https://evil.example/hook"), undefined)

      const both = Cookies.mergeIntoArray(
        api,
        "https://evil.example/hook",
        Cookies.fromSetCookie("session=attacker"),
        now
      )
      Assert.strictEquals(header(both, "https://api.example.com/account"), "session=secret")
      Assert.strictEquals(header(both, "https://evil.example/hook"), "session=attacker")
      Assert.strictEquals(header(both, "https://sub.api.example.com/account"), undefined)
    })

    it("accepts matching Domain cookies but rejects foreign, single-label and IP domains", () => {
      const jar = Cookies.mergeIntoArray(
        [],
        "https://www.example.com/",
        Cookies.fromSetCookie("session=secret; Domain=example.com; Path=/"),
        now
      )
      Assert.strictEquals(header(jar, "https://api.example.com/"), "session=secret")
      Assert.strictEquals(header(jar, "https://example.com/"), "session=secret")
      Assert.strictEquals(header(jar, "https://notexample.com/"), undefined)

      for (
        const [url, domain] of [
          ["https://evil.example/", "bank.example"],
          ["https://notexample.com/", "example.com"],
          ["https://www.example.com/", "com"],
          ["http://127.0.0.1/", "127.0.0.1"]
        ]
      ) {
        const rejected = Cookies.mergeIntoArray(
          [],
          url,
          Cookies.fromSetCookie("session=secret; Domain=" + domain),
          now
        )
        Assert.isUndefined(header(rejected, url))
        Assert.strictEquals(header(rejected, "https://bank.example/"), undefined)
      }
    })

    it("normalizes leading dots and case in seeded cookie domains", () => {
      const seeded = [Cookies.makeCookieUnsafe("session", "secret", { domain: ".EXAMPLE.com", path: "/" })]
      for (
        const jar of [
          seeded,
          Cookies.mergeIntoArray([], "https://api.example.com/", Cookies.fromIterable(seeded), now)
        ]
      ) {
        Assert.equals(
          [
            Cookies.toRequestCookieHeader(jar, "https://example.com/", now),
            Cookies.toRequestCookieHeader(jar, "https://www.example.com/", now),
            Cookies.toRequestCookieHeader(jar, "https://notexample.com/", now)
          ],
          ["session=secret", "session=secret", undefined]
        )
      }
    })

    it("uses the response's default path and matches explicit paths on segment boundaries", () => {
      for (const cookie of ["session=secret", "session=secret; Path=/account"]) {
        const jar = Cookies.mergeIntoArray(
          [],
          "https://api.example.com/account/settings",
          Cookies.fromSetCookie(cookie),
          now
        )
        Assert.strictEquals(header(jar, "https://api.example.com/account"), "session=secret")
        Assert.strictEquals(header(jar, "https://api.example.com/account/other"), "session=secret")
        Assert.strictEquals(header(jar, "https://api.example.com/"), undefined)
        Assert.strictEquals(header(jar, "https://api.example.com/account2"), undefined)
      }
    })

    it("replaces a Domain cookie with a host-only cookie of the same name and path", () => {
      const domain = Cookies.mergeIntoArray(
        [],
        "https://example.com/",
        Cookies.fromSetCookie("session=domain; Domain=example.com; Path=/"),
        now
      )
      Assert.strictEquals(Cookies.toRequestCookieHeader(domain, "https://sub.example.com/", now), "session=domain")

      const replaced = Cookies.mergeIntoArray(
        domain,
        "https://example.com/",
        Cookies.fromSetCookie("session=host; Path=/"),
        now
      )
      Assert.strictEquals(Cookies.toRequestCookieHeader(replaced, "https://example.com/", now), "session=host")
      Assert.isUndefined(Cookies.toRequestCookieHeader(replaced, "https://sub.example.com/", now))
      Assert.strictEquals(Cookies.serializeCookie(replaced[0]), "session=host; Path=/")
    })

    it("serializes same-name cookies longest path first", () => {
      const root = Cookies.mergeIntoArray(
        [],
        "https://example.com/",
        Cookies.fromSetCookie("session=root; Path=/"),
        now
      )
      const jar = Cookies.mergeIntoArray(
        root,
        "https://example.com/account",
        Cookies.fromSetCookie("session=account; Path=/account"),
        now
      )
      Assert.strictEquals(
        Cookies.toRequestCookieHeader(jar, "https://example.com/account/settings", now),
        "session=account; session=root"
      )
    })

    it("sends Secure cookies only over HTTPS", () => {
      const jar = Cookies.mergeIntoArray(
        [],
        "https://api.example.com/",
        Cookies.fromSetCookie("session=secret; Secure"),
        now
      )
      Assert.strictEquals(header(jar, "https://api.example.com/"), "session=secret")
      Assert.strictEquals(header(jar, "http://api.example.com/"), undefined)
    })

    it("resolves default paths before replacing cookies in last-set order", () => {
      const cookies = Cookies.fromSetCookie(["session=1; Path=/a", "session=2", "session=3; Path=/a"])
      const jar = Cookies.mergeIntoArray([], "https://example.com/a/b", cookies, now)
      Assert.strictEquals(header(jar, "https://example.com/a/x"), "session=3")

      const withExpiry = Cookies.mergeIntoArray(
        [],
        "https://example.com/a/b",
        Cookies.fromSetCookie(["session=1; Path=/a", "session=; Max-Age=0", "session=3; Path=/a"]),
        now
      )
      Assert.strictEquals(header(withExpiry, "https://example.com/a/x"), "session=3")
    })

    it("deletes every scope of a cookie cleared in one response", () => {
      const url = "https://www.example.com/"
      const jar = Cookies.mergeIntoArray(
        [],
        url,
        Cookies.fromSetCookie(["session=host; Path=/", "session=domain; Domain=example.com; Path=/"]),
        now
      )
      Assert.strictEquals(header(jar, url), "session=host; session=domain")

      const cleared = Cookies.mergeIntoArray(
        jar,
        url,
        Cookies.fromSetCookie([
          "session=; Path=/; Max-Age=0",
          "session=; Domain=.example.com; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT"
        ]),
        now
      )
      Assert.equals(cleared, [])
    })

    it("deletes cookies with Max-Age=0 and does not send expired cookies", () => {
      const stored = Cookies.mergeIntoArray(
        [],
        "https://api.example.com/",
        Cookies.fromSetCookie("session=secret; Path=/"),
        now
      )
      Assert.strictEquals(header(stored, "https://api.example.com/"), "session=secret")
      const removed = Cookies.mergeIntoArray(
        stored,
        "https://api.example.com/",
        Cookies.fromSetCookie("session=; Path=/; Max-Age=0"),
        now
      )
      const expired = Cookies.mergeIntoArray(
        [],
        "https://api.example.com/",
        Cookies.fromSetCookie("session=secret; Expires=Mon, 01 Jan 2024 00:00:00 GMT"),
        now
      )
      Assert.strictEquals(header(removed, "https://api.example.com/"), undefined)
      Assert.strictEquals(header(expired, "https://api.example.com/"), undefined)
    })
  })
})
