import { describe, it } from "@effect/vitest"
import { Equal, Hash, type Result, Schema } from "effect"
import * as Host from "effect/net/Host"
import * as NetAddress from "effect/net/NetAddress"
import { Assert } from "effect/testing"

const success = <A>(result: Result.Result<A, unknown>): A => {
  Assert.isSuccess(result, "expected Success")
  return result.success
}

const failure = <E>(result: Result.Result<unknown, E>): E => {
  Assert.isFailure(result, "expected Failure")
  return result.failure
}

describe("Host", () => {
  it("normalizes domain names", () => {
    Assert.strictEquals(success(Host.domainNameFromString("Example.COM.")), "example.com.")
    Assert.strictEquals(success(Host.domainNameFromString("_pg._tcp.DB.internal")), "_pg._tcp.db.internal")
    Assert.strictEquals(success(Host.domainNameFromString("Bücher.Example")), "xn--bcher-kva.example")
    Assert.strictEquals(success(Host.domainNameFromString("=\u0338.example")), "xn--1ch.example")
  })

  it("makes domain names fully qualified", () => {
    for (const input of ["example.com", "example.com.", "."]) {
      const name = Host.toFullyQualified(Host.domainNameFromStringUnsafe(input))
      Assert.strictEquals(name, input.endsWith(".") ? input : `${input}.`)
      Assert.isTrue(Host.isFullyQualified(name))
    }
  })

  it("makes domain names relative", () => {
    for (const [input, expected] of [["example.com.", "example.com"], ["example.com", "example.com"], [".", "."]]) {
      Assert.strictEquals(Host.toRelative(Host.domainNameFromStringUnsafe(input)), expected)
    }
  })

  it("rejects malformed domain names", () => {
    for (const input of ["", "a..b", "-bad.com", "a b.com", "1.2.3.4", `${"a".repeat(64)}.com`, "xn--a.\u212A"]) {
      failure(Host.domainNameFromString(input))
    }
  })

  it("parses hosts", () => {
    Assert.isTrue(NetAddress.isIpv4Address(success(Host.hostFromString("10.0.0.5"))))
    Assert.strictEquals<unknown>(success(Host.hostFromString("FE80:0::1%eth0")), "fe80::1%eth0")
    Assert.strictEquals<unknown>(success(Host.hostFromString("DB.internal")), "db.internal")
    failure(Host.hostFromString("10.0.0.1%eth0"))
  })

  it("parses and formats endpoints", () => {
    for (
      const [input, expected] of [
        ["DB.internal:5432", "db.internal:5432"],
        ["[2001:DB8::1]:443", "[2001:db8::1]:443"],
        ["[fe80::1%eth0]:80", "[fe80::1%eth0]:80"]
      ] as const
    ) {
      Assert.strictEquals(Host.formatHostPort(success(Host.hostPortFromString(input))), expected)
    }
    for (const input of ["example.com", "example.com:65536", "::1:80", "[example.com]:80"]) {
      failure(Host.hostPortFromString(input))
    }
  })

  it("implements equality and hashing for endpoints", () => {
    const a = success(Host.hostPortFromString("example.com:80"))
    const b = success(Host.hostPortFromString("EXAMPLE.com:80"))
    Assert.isTrue(Equal.equals(a, b))
    Assert.strictEquals(Hash.hash(a), Hash.hash(b))
    Assert.isFalse(Equal.equals(a, success(Host.hostPortFromString("example.com:81"))))
  })

  it("decodes and encodes schemas", () => {
    const host = Schema.decodeUnknownSync(Schema.HostFromString)("2001:DB8::1")
    Assert.strictEquals(Schema.encodeSync(Schema.HostFromString)(host), "2001:db8::1")
    const endpoint = Schema.decodeUnknownSync(Schema.HostPortFromString)("DB.internal:5432")
    Assert.strictEquals(Schema.encodeSync(Schema.HostPortFromString)(endpoint), "db.internal:5432")
    Assert.throws(() => Schema.decodeUnknownSync(Schema.Host)("DB.internal"))
  })
})

describe("fromInput", () => {
  it("parses strings and returns values unchanged", () => {
    const address = success(NetAddress.ipFromString("192.0.2.1"))
    const endpoint = success(Host.hostPortFromString("Example.COM:443"))

    Assert.strictEquals(success(Host.domainNameFromInput("Example.COM.")), "example.com.")
    Assert.strictEquals(Host.formatHost(success(Host.hostFromInput("DB.internal"))), "db.internal")
    Assert.isTrue(Equal.equals(success(Host.hostFromInput("192.0.2.1")), address))
    Assert.isTrue(Equal.equals(success(Host.hostPortFromInput("example.com:443")), endpoint))

    Assert.strictEquals(success(Host.hostFromInput(address)), address)
    Assert.strictEquals(success(Host.hostPortFromInput(endpoint)), endpoint)

    failure(Host.domainNameFromInput("bad name"))
    failure(Host.hostFromInput("bad name"))
    failure(Host.hostPortFromInput("example.com"))
  })

  it("converts IP address inputs and parts", () => {
    const address = success(NetAddress.ipFromString("192.0.2.1"))

    Assert.isTrue(Equal.equals(success(Host.hostFromInput([192, 0, 2, 1])), address))
    Assert.isTrue(Equal.equals(
      success(Host.hostPortFromInput({ host: "Example.COM", port: 443 })),
      success(Host.hostPortFromString("example.com:443"))
    ))
    Assert.isTrue(Equal.equals(
      success(Host.hostPortFromInput({ host: new Uint8Array([192, 0, 2, 1]), port: 53 })),
      success(Host.hostPortFromString("192.0.2.1:53"))
    ))

    failure(Host.hostFromInput(new Uint8Array(5)))
    failure(Host.hostPortFromInput({ host: "bad name", port: 443 }))
    failure(Host.hostPortFromInput({ host: "example.com", port: 65536 }))
  })

  it("has unsafe variants that throw on failure", () => {
    const endpoint = Host.hostPortFromStringUnsafe("example.com:443")
    Assert.strictEquals(Host.domainNameFromInputUnsafe("Example.COM"), "example.com")
    Assert.strictEquals(Host.formatHost(Host.hostFromInputUnsafe("DB.internal")), "db.internal")
    Assert.strictEquals(Host.hostPortFromInputUnsafe(endpoint), endpoint)
    Assert.throws(() => Host.domainNameFromInputUnsafe("bad name"))
    Assert.throws(() => Host.hostFromInputUnsafe("bad name"))
    Assert.throws(() => Host.hostPortFromInputUnsafe("example.com"))
  })
})

describe("parseHostsFile", () => {
  it("reads addresses and aliases", () => {
    const hosts = Host.parseHostsFile([
      "127.0.0.1   localhost",
      "::1         localhost ip6-localhost # loopback",
      "# 192.0.2.9 commented.example",
      "192.0.2.1   DB.Example.  db",
      "192.0.2.1   db",
      "fe80::1%eth0 router",
      "not-an-ip   ignored.example",
      "192.0.2.2   bad..name good.example",
      "192.0.2.3"
    ].join("\n"))
    Assert.equals(
      Object.fromEntries([...hosts].map(([name, addresses]) => [name, addresses.map(NetAddress.formatIp)])),
      {
        localhost: ["127.0.0.1", "::1"],
        "ip6-localhost": ["::1"],
        "db.example": ["192.0.2.1"],
        db: ["192.0.2.1"],
        "good.example": ["192.0.2.2"]
      }
    )
  })
})
