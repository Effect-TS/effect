import { describe, it } from "@effect/vitest"
import { Equal, Hash, Option, type Result, Schema } from "effect"
import * as NetAddress from "effect/net/NetAddress"
import { Assert } from "effect/testing"
import { Buffer } from "node:buffer"
import { inspect } from "node:util"

const success = <A>(result: Result.Result<A, unknown>): A => {
  Assert.isSuccess(result, "expected Success")
  return result.success
}

const failure = <E>(result: Result.Result<unknown, E>): E => {
  Assert.isFailure(result, "expected Failure")
  return result.failure
}

describe("NetAddress", () => {
  it("returns and checks address families", () => {
    const ipv4 = success(NetAddress.ipv4FromString("1.2.3.4"))
    const ipv6 = success(NetAddress.ipv6FromString("2001:db8::1"))
    Assert.strictEquals(NetAddress.familyOf(ipv4), "IPv4")
    Assert.strictEquals(NetAddress.familyOf(success(NetAddress.inetAddressFromString("[::1]:80"))), "IPv6")
    Assert.equals([ipv4, ipv6].filter(NetAddress.isFamily("IPv6")), [ipv6])
  })

  it("returns IP address widths", () => {
    Assert.strictEquals(NetAddress.width(success(NetAddress.ipv4FromString("1.2.3.4"))), 32)
    Assert.strictEquals(NetAddress.width(success(NetAddress.ipv6FromString("2001:db8::1"))), 128)
  })

  describe("IPv4", () => {
    it("parses strict dotted decimal", () => {
      Assert.strictEquals(NetAddress.formatIp(success(NetAddress.ipv4FromString("1.2.3.4"))), "1.2.3.4")
      Assert.equals(NetAddress.ipv4ToOctets(success(NetAddress.ipv4FromOctets([127, 0, 0, 1]))), [
        127,
        0,
        0,
        1
      ])
    })

    it("rejects malformed inputs", () => {
      for (
        const input of [
          "",
          "127.1",
          "127.0.0.1.2",
          ".1.2.3",
          "1..2.3",
          "-1.2.3.4",
          "+1.2.3.4",
          " 1.2.3.4",
          "01.2.3.4",
          "001.002.003.004",
          "0x7f.0.0.1",
          "256.0.0.1"
        ]
      ) {
        failure(NetAddress.ipv4FromString(input))
      }
      failure(NetAddress.ipv4FromOctets([0, 0, 0, 256]))
      failure(NetAddress.ipv4FromOctets([0, 0, 0, 1.5]))
    })
  })

  describe("IPv6", () => {
    const cases = [
      ["0:0:0:0:0:0:0:0", "::"],
      ["0:0:0:0:0:0:0:1", "::1"],
      ["2001:0DB8:0000:0000:0001:0000:0000:0001", "2001:db8::1:0:0:1"],
      ["2001:db8:0:1:0:0:0:1", "2001:db8:0:1::1"],
      ["2001:0:0:1:0:0:1:1", "2001::1:0:0:1:1"],
      ["::ffff:192.0.2.128", "::ffff:192.0.2.128"],
      ["::192.0.2.128", "::c000:280"],
      ["2001:db8::192.0.2.1", "2001:db8::c000:201"]
    ] as const

    it("uses canonical compression and embedded IPv4 policy", () => {
      for (const [input, expected] of cases) {
        const parsed = success(NetAddress.ipv6FromString(input))
        Assert.strictEquals(NetAddress.formatIp(parsed), expected)
        Assert.isTrue(Equal.equals(parsed, success(NetAddress.ipv6FromString(expected))))
      }
    })

    it("rejects malformed inputs", () => {
      for (
        const input of [
          "",
          ":",
          ":::1",
          "1::2::3",
          "1:2:3:4:5:6:7",
          "1:2:3:4:5:6:7:8:9",
          "1:2:3:4:5:6:7:8::",
          "1:2:3:4:5:6:7::8",
          "gggg::1",
          "[::1]",
          "fe80::1%1",
          "::ffff:999.1.1.1",
          "::ffff:192.000.2.1",
          "::ffff:1.2.3",
          "192.0.2.1::"
        ]
      ) {
        failure(NetAddress.ipv6FromString(input))
      }
      failure(NetAddress.ipv6FromSegments([0, 0, 0, 0, 0, 0, 0, 65536]))
    })

    it("round trips constructed numeric values", () => {
      const values = [
        success(NetAddress.ipv6FromSegments([0, 0, 0, 0, 0, 0, 0, 0])),
        success(NetAddress.ipv6FromSegments([0x2001, 0xdb8, 0, 1, 2, 3, 4, 5])),
        success(NetAddress.ipv6FromSegments([0xffff, 0xffff, 0xffff, 0xffff, 0xffff, 0xffff, 0xffff, 0xffff]))
      ]
      for (const value of values) {
        const encoded = NetAddress.formatIp(value)
        Assert.isTrue(Equal.equals(success(NetAddress.ipv6FromString(encoded)), value))
      }
    })

    it("uses numeric equality and hash laws", () => {
      const expanded = success(NetAddress.ipv6FromString("2001:db8:0:0:0:0:0:1"))
      const compressed = success(NetAddress.ipv6FromString("2001:db8::1"))
      Assert.isTrue(Equal.equals(expanded, compressed))
      Assert.strictEquals(Hash.hash(expanded), Hash.hash(compressed))
    })

    it("converts mapped IPv4 addresses", () => {
      const ipv4 = success(NetAddress.ipv4FromString("192.0.2.128"))
      const mapped = NetAddress.toIpv4Mapped(ipv4)
      Assert.isTrue(NetAddress.isIpv4Mapped(mapped))
      Assert.strictEquals(NetAddress.formatIp(mapped), "::ffff:192.0.2.128")
      Assert.isTrue(Equal.equals(Option.getOrThrow(NetAddress.fromIpv4Mapped(mapped)), ipv4))
      Assert.isNone(NetAddress.fromIpv4Mapped(success(NetAddress.ipv6FromString("::1"))))
      Assert.isTrue(Equal.equals(NetAddress.toCanonical(mapped), ipv4))
      Assert.isTrue(Equal.equals(NetAddress.toCanonical(ipv4), ipv4))
    })

    it("returns IPv6 octets", () => {
      Assert.equals(NetAddress.ipv6ToOctets(success(NetAddress.ipv6FromString("2001:db8::1"))), [
        0x20,
        0x01,
        0x0d,
        0xb8,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        1
      ])
      Assert.strictEquals(
        NetAddress.formatIp(NetAddress.ipv6FromBytesUnsafe(new Uint8Array(16))),
        "::"
      )
      Assert.strictEquals(
        NetAddress.formatIp(NetAddress.ipv4FromBytesUnsafe(new Uint8Array([127, 0, 0, 1]))),
        "127.0.0.1"
      )
    })
  })

  describe("MAC", () => {
    it("parses and canonically formats six octets", () => {
      const address = success(NetAddress.macAddressFromString("02:0A:0b:0C:0d:0E"))
      Assert.strictEquals(NetAddress.formatMacAddress(address), "02:0a:0b:0c:0d:0e")
      const octets = NetAddress.macAddressToOctets(address)
      Assert.equals(octets, [2, 10, 11, 12, 13, 14])
      Reflect.set(octets, 0, 0xff)
      Assert.strictEquals(NetAddress.formatMacAddress(address), "02:0a:0b:0c:0d:0e")
      Assert.isTrue(NetAddress.isMacAddress(address))
      Assert.isTrue(Equal.equals(address, success(NetAddress.macAddressFromOctets([2, 10, 11, 12, 13, 14]))))
      Assert.strictEquals(Hash.hash(address), Hash.hash(success(NetAddress.macAddressFromString("02:0a:0b:0c:0d:0e"))))
    })

    it("rejects malformed inputs and invalid octets", () => {
      for (
        const input of [
          "",
          "00:11:22:33:44",
          "00:11:22:33:44:55:66",
          "0:11:22:33:44:55",
          "00-11-22-33-44-55",
          "0011.2233.4455",
          "gg:11:22:33:44:55"
        ]
      ) {
        failure(NetAddress.macAddressFromString(input))
      }
      failure(NetAddress.macAddressFromOctets([0, 0, 0, 0, 0, 256]))
      failure(NetAddress.macAddressFromOctets([0, 0, 0, 0, 0, 1.5]))
      Assert.throws(() => NetAddress.macAddressFromStringUnsafe("invalid"))
    })

    it("classifies address bits", () => {
      const mac = (text: string) => success(NetAddress.macAddressFromString(text))
      Assert.isTrue(NetAddress.isMacBroadcast(mac("ff:ff:ff:ff:ff:ff")))
      Assert.isTrue(NetAddress.isMacMulticast(mac("01:00:5e:00:00:01")))
      Assert.isFalse(NetAddress.isMacUnicast(mac("01:00:5e:00:00:01")))
      Assert.isTrue(NetAddress.isMacUnicast(mac("00:00:5e:00:53:01")))
      Assert.isTrue(NetAddress.isMacLocallyAdministered(mac("02:00:00:00:00:01")))
      Assert.isFalse(NetAddress.isMacUniversallyAdministered(mac("02:00:00:00:00:01")))
      Assert.isTrue(NetAddress.isMacUniversallyAdministered(mac("00:00:5e:00:53:01")))
    })
  })

  it("classifies documented address ranges at their boundaries", () => {
    const ip = (text: string) => success(NetAddress.ipFromString(text))
    Assert.isTrue(NetAddress.isUnspecified(ip("0.0.0.0")))
    Assert.isTrue(NetAddress.isUnspecified(ip("::")))
    Assert.isTrue(NetAddress.isLoopback(ip("127.255.255.255")))
    Assert.isFalse(NetAddress.isLoopback(ip("128.0.0.0")))
    Assert.isTrue(NetAddress.isMulticast(ip("224.0.0.0")))
    Assert.isFalse(NetAddress.isMulticast(ip("223.255.255.255")))
    Assert.isTrue(NetAddress.isMulticast(ip("ff00::")))
    Assert.isTrue(NetAddress.isBroadcast(NetAddress.ipv4Broadcast))
    Assert.isFalse(NetAddress.isBroadcast(success(NetAddress.ipv4FromString("255.255.255.254"))))
    Assert.isTrue(NetAddress.isLinkLocal(ip("169.254.255.255")))
    Assert.isFalse(NetAddress.isLinkLocal(ip("169.255.0.0")))
    Assert.isTrue(NetAddress.isLinkLocal(ip("febf::")))
    Assert.isFalse(NetAddress.isLinkLocal(ip("fec0::")))
    Assert.isTrue(NetAddress.isPrivate(success(NetAddress.ipv4FromString("10.255.255.255"))))
    Assert.isTrue(NetAddress.isPrivate(success(NetAddress.ipv4FromString("172.31.255.255"))))
    Assert.isTrue(NetAddress.isPrivate(success(NetAddress.ipv4FromString("192.168.0.0"))))
    Assert.isFalse(NetAddress.isPrivate(success(NetAddress.ipv4FromString("172.32.0.0"))))
    Assert.isTrue(NetAddress.isUniqueLocal(success(NetAddress.ipv6FromString("fc00::"))))
    Assert.isTrue(
      NetAddress.isUniqueLocal(success(NetAddress.ipv6FromString("fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff")))
    )
    Assert.isFalse(NetAddress.isUniqueLocal(success(NetAddress.ipv6FromString("fe00::"))))
    Assert.isTrue(Equal.equals(NetAddress.ipv4Unspecified, ip("0.0.0.0")))
    Assert.isTrue(Equal.equals(NetAddress.ipv6Unspecified, ip("::")))
  })

  describe("branded classifications", () => {
    const ip = NetAddress.ipFromStringUnsafe
    const ipv4 = (text: string) => success(NetAddress.ipv4FromString(text))
    const ipv6 = (text: string) => success(NetAddress.ipv6FromString(text))
    const mac = NetAddress.macAddressFromStringUnsafe

    it("classifies IP boundaries without claiming reachability", () => {
      for (const text of ["1.2.3.4", "127.0.0.1", "169.254.1.1", "240.0.0.1", "::1", "fe80::1"]) {
        Assert.isTrue(NetAddress.isUnicast(ip(text)), text)
      }
      for (const text of ["0.0.0.0", "224.0.0.0", "255.255.255.255", "::", "ff00::"]) {
        Assert.isFalse(NetAddress.isUnicast(ip(text)), text)
      }
      Assert.isTrue(NetAddress.isLoopback(ip("127.0.0.0")))
      Assert.isTrue(NetAddress.isLoopback(ip("127.255.255.255")))
      Assert.isFalse(NetAddress.isLoopback(ip("128.0.0.0")))
      Assert.isTrue(NetAddress.isLoopback(ip("::1")))
      Assert.isFalse(NetAddress.isLoopback(ip("::2")))
      Assert.isFalse(NetAddress.isLoopback(ip("::ffff:127.0.0.1")))
      Assert.isFalse(NetAddress.isMulticast(ip("::ffff:224.0.0.1")))
      Assert.isTrue(NetAddress.isLinkLocal(ip("169.254.0.0")))
      Assert.isTrue(NetAddress.isLinkLocal(ip("169.254.255.255")))
      Assert.isFalse(NetAddress.isLinkLocal(ip("169.255.0.0")))
      Assert.isTrue(NetAddress.isLinkLocal(ip("fe80::")))
      Assert.isTrue(NetAddress.isLinkLocal(ip("febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff")))
      Assert.isFalse(NetAddress.isLinkLocal(ip("fec0::")))
      for (const text of ["10.0.0.0", "10.255.255.255", "172.16.0.0", "172.31.255.255", "192.168.0.0"]) {
        Assert.isTrue(NetAddress.isPrivate(ipv4(text)), text)
      }
      for (const text of ["9.255.255.255", "172.15.255.255", "172.32.0.0", "192.169.0.0", "100.64.0.1"]) {
        Assert.isFalse(NetAddress.isPrivate(ipv4(text)), text)
      }
      Assert.isTrue(NetAddress.isUniqueLocal(ipv6("fc00::")))
      Assert.isTrue(NetAddress.isUniqueLocal(ipv6("fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff")))
      Assert.isFalse(NetAddress.isUniqueLocal(ipv6("fe00::")))
    })

    it("classifies the independent MAC group and administration bits", () => {
      const cases = [
        ["00:00:5e:00:53:01", false, false],
        ["01:00:5e:00:00:01", true, false],
        ["02:00:00:00:00:01", false, true],
        ["03:00:00:00:00:01", true, true],
        ["ff:ff:ff:ff:ff:ff", true, true]
      ] as const
      for (const [text, multicast, local] of cases) {
        const address = mac(text)
        Assert.strictEquals(NetAddress.isMulticast(address), multicast)
        Assert.strictEquals(NetAddress.isMacMulticast(address), multicast)
        Assert.strictEquals(NetAddress.isUnicast(address), !multicast)
        Assert.strictEquals(NetAddress.isMacUnicast(address), !multicast)
        Assert.strictEquals(NetAddress.isMacLocallyAdministered(address), local)
        Assert.strictEquals(NetAddress.isMacUniversallyAdministered(address), !local)
      }
      const broadcast = mac("ff:ff:ff:ff:ff:ff")
      Assert.isTrue(NetAddress.isBroadcast(broadcast))
      Assert.isTrue(NetAddress.isMacBroadcast(broadcast))
      Assert.isTrue(NetAddress.isMulticast(broadcast))
      Assert.isFalse(NetAddress.isBroadcast(mac("01:00:5e:00:00:01")))
      Assert.isTrue(NetAddress.isBroadcast(NetAddress.ipv4Broadcast))
      Assert.isFalse(NetAddress.isMulticast(NetAddress.ipv4Broadcast))
    })
  })

  it("serializes and inspects canonical strings without private bytes", () => {
    const cases = [
      [NetAddress.ipv4Loopback, "127.0.0.1"],
      [NetAddress.ipv6Loopback, "::1"],
      [NetAddress.macAddressFromStringUnsafe("02:0A:0B:0C:0D:0E"), "02:0a:0b:0c:0d:0e"],
      [NetAddress.inetAddressFromStringUnsafe("127.0.0.1:80"), "127.0.0.1:80"],
      [NetAddress.inetAddressFromStringUnsafe("[fe80::1%2]:80"), "[fe80::1%2]:80"],
      [NetAddress.unixPathAddress("./run/../server.sock"), "./run/../server.sock"]
    ] as const
    for (const [address, expected] of cases) {
      Assert.strictEquals(address.toJSON(), expected)
      Assert.strictEquals(JSON.stringify(address), JSON.stringify(expected))
      Assert.strictEquals(JSON.stringify({ address }), JSON.stringify({ address: expected }))
      Assert.strictEquals(inspect(address), expected)
    }
  })

  it("preserves the input rejected by the failing operation", () => {
    const cases = [
      [NetAddress.ipv4FromString, "01.2.3.4", "01.2.3.4"],
      [NetAddress.ipv6FromString, "::ffff:192.000.2.1", "192.000.2.1"],
      [NetAddress.macAddressFromString, "00-11-22-33-44-55", "00-11-22-33-44-55"],
      [NetAddress.inetAddressFromString, "localhost:80", "localhost"],
      [NetAddress.inetAddressFromString, "[::ffff:999.0.0.1]:80", "999.0.0.1"],
      [NetAddress.inetAddressFromString, "[fe80::1%bad]:80", "[fe80::1%bad]:80"]
    ] as const
    for (const [parse, input, rejected] of cases) {
      Assert.strictEquals(failure(parse(input)).input, rejected)
    }
    Assert.equals(failure(NetAddress.inetAddressFromString("127.0.0.1:65536")).input, NetAddress.ipv4Loopback)
    Assert.strictEquals(
      failure(NetAddress.socketAddressFromInput({ address: "localhost", port: 80 })).input,
      "localhost"
    )
    Assert.strictEquals(failure(NetAddress.inetAddressFromIpString("localhost", 80)).input, "localhost")
    const octets = [256, 0, 0, 1] as const
    Assert.strictEquals(failure(NetAddress.ipv4FromOctets(octets)).input, octets)
  })

  it("retains the address supplied to checked socket constructors", () => {
    const ipv4 = NetAddress.ipv4Loopback
    const ipv6 = NetAddress.ipv6Loopback
    Assert.strictEquals(failure(NetAddress.inetAddressV4(ipv4, -1)).input, ipv4)
    Assert.strictEquals(failure(NetAddress.inetAddressV6(ipv6, -1)).input, ipv6)
    Assert.strictEquals(failure(NetAddress.inetAddressV6(ipv6, 80, { scopeId: -1 })).input, ipv6)
  })

  it("converts internet addresses to normalized URL values", () => {
    for (
      const [input, scheme, expected] of [
        ["[::]:3000", "https", "https://[::]:3000/"],
        ["0.0.0.0:3000", "http", "http://0.0.0.0:3000/"],
        ["[::1]:3000", "ws", "ws://[::1]:3000/"],
        ["192.0.2.1:80", "http", "http://192.0.2.1/"],
        ["[::1]:443", "HTTPS", "https://[::1]/"],
        ["[::1]:0", "http", "http://[::1]:0/"],
        ["192.0.2.1:65535", "http", "http://192.0.2.1:65535/"]
      ]
    ) {
      const address = NetAddress.inetAddressFromStringUnsafe(input)
      const url = success(NetAddress.toUrl(address, scheme))
      Assert.instanceOf(url, URL)
      Assert.strictEquals(url.href, expected)
    }
    const address = NetAddress.inetAddressFromStringUnsafe("[::]:3000")
    const url = success(NetAddress.toUrl(address))
    Assert.strictEquals(url.href, "http://[::]:3000/")
    url.hostname = "127.0.0.1"
    Assert.strictEquals(url.origin, "http://127.0.0.1:3000")
    Assert.strictEquals(success(NetAddress.toUrl(address, undefined)).hostname, "[::]")
  })

  it("converts bare IP addresses without adding an explicit port", () => {
    for (
      const [input, expected] of [
        ["127.0.0.1", "http://127.0.0.1/"],
        ["::1", "http://[::1]/"],
        ["0.0.0.0", "http://0.0.0.0/"],
        ["::", "http://[::]/"]
      ]
    ) {
      const url = success(NetAddress.toUrl(NetAddress.ipFromStringUnsafe(input)))
      Assert.strictEquals(url.href, expected)
      Assert.strictEquals(url.port, "")
    }
    Assert.strictEquals(success(NetAddress.toUrl(NetAddress.ipv6Loopback, "https")).href, "https://[::1]/")
  })

  it("formats URL strings without trailing slashes or default ports", () => {
    Assert.strictEquals(success(NetAddress.formatUrl(NetAddress.ipv4Loopback)), "http://127.0.0.1")
    Assert.strictEquals(success(NetAddress.formatUrl(NetAddress.ipv6Loopback, "https")), "https://[::1]")
    Assert.strictEquals(NetAddress.formatUrlUnsafe(NetAddress.ipv4Loopback), "http://127.0.0.1")
    Assert.strictEquals(NetAddress.formatUrlUnsafe(NetAddress.ipv6Loopback, "https"), "https://[::1]")
    for (
      const [input, scheme, expected] of [
        ["192.0.2.1:80", "http", "http://192.0.2.1"],
        ["[::1]:443", "HTTPS", "https://[::1]"],
        ["[::]:3000", "http", "http://[::]:3000"],
        ["[::1]:0", "http", "http://[::1]:0"],
        ["127.0.0.1:80", "tcp", "tcp://127.0.0.1:80"]
      ]
    ) {
      Assert.strictEquals(
        success(NetAddress.formatUrl(NetAddress.inetAddressFromStringUnsafe(input), scheme)),
        expected
      )
    }
    const scoped = NetAddress.inetAddressFromStringUnsafe("[fe80::1%2]:3000")
    const scopedError = failure(NetAddress.formatUrl(scoped))
    Assert.strictEquals(scopedError.input, scoped)
    Assert.includes(scopedError.message, "scoped IPv6")
    const schemeError = failure(NetAddress.formatUrl(NetAddress.ipv4Loopback, "1http"))
    Assert.strictEquals(schemeError.input, NetAddress.ipv4Loopback)
    Assert.instanceOf(schemeError.cause, TypeError)
    Assert.includes(
      Assert.throws(() => NetAddress.formatUrlUnsafe(scoped), NetAddress.NetAddressError).message,
      "scoped IPv6"
    )
    Assert.throws(() => NetAddress.formatUrlUnsafe(NetAddress.ipv4Loopback, "1http"), NetAddress.NetAddressError)
  })

  it("formats Unix socket paths without encoding or normalizing them", () => {
    for (
      const [path, expected] of [
        ["/tmp/server.sock", "unix:///tmp/server.sock"],
        ["./run/../server.sock", "unix://./run/../server.sock"],
        ["/tmp/socket?#%20", "unix:///tmp/socket?#%20"],
        ["/tmp/socket with spaces.sock", "unix:///tmp/socket with spaces.sock"],
        ["", "unix://"]
      ]
    ) {
      const address = NetAddress.unixPathAddress(path)
      Assert.strictEquals(NetAddress.formatUnixPath(address), expected)
      Assert.strictEquals(success(NetAddress.formatUrl(address)), expected)
      Assert.strictEquals(NetAddress.formatUrlUnsafe(address, "https"), expected)
    }
  })

  it("returns URL conversion errors for scopes and rejected URLs", () => {
    for (const input of ["[fe80::1%2]:3000", "[::%2]:3000"]) {
      const scoped = NetAddress.inetAddressFromStringUnsafe(input)
      const error = failure(NetAddress.toUrl(scoped, "http"))
      Assert.instanceOf(error, NetAddress.NetAddressError)
      Assert.strictEquals(error.input, scoped)
      Assert.includes(error.message, "scoped IPv6")
      Assert.isUndefined(error.cause)
    }
    const address = NetAddress.inetAddressFromStringUnsafe("127.0.0.1:80")
    for (const scheme of ["", "1http", "file"]) {
      const error = failure(NetAddress.toUrl(address, scheme))
      Assert.instanceOf(error, NetAddress.NetAddressError)
      Assert.strictEquals(error.input, address)
      Assert.strictEquals(error.message, "failed to construct URL")
      Assert.instanceOf(error.cause, TypeError)
    }
  })

  it("canonicalizes mapped internet addresses while retaining their port", () => {
    const ipv4 = success(NetAddress.ipv4FromString("192.0.2.128"))
    const expected = success(NetAddress.inetAddressV4(ipv4, 4567))
    for (const scopeId of [0, 7]) {
      const mapped = success(NetAddress.inetAddressV6(NetAddress.toIpv4Mapped(ipv4), 4567, { scopeId }))
      const canonical: NetAddress.InetAddress = NetAddress.toCanonical(mapped)
      Assert.isTrue(NetAddress.isInetAddressV4(canonical))
      Assert.isTrue(Equal.equals(canonical, expected))
      Assert.strictEquals(Hash.hash(canonical), Hash.hash(expected))
      Assert.strictEquals(NetAddress.toCanonical(canonical), canonical)
    }
  })

  it("retains identity and scope for internet addresses that need no canonicalization", () => {
    const scoped = success(NetAddress.inetAddressFromInput({ address: "fe80::1", port: 1234, scopeId: 3 }))
    for (const address of [success(NetAddress.inetAddressV4(NetAddress.ipv4Loopback, 1234)), scoped]) {
      Assert.strictEquals(NetAddress.toCanonical(address), address)
    }
    Assert.strictEquals(NetAddress.toCanonical(scoped.address), scoped.address)
  })

  it("constructs immutable address values", () => {
    const ipv4 = success(NetAddress.ipv4FromString("127.0.0.1"))
    const ipv6 = success(NetAddress.ipv6FromString("::1"))
    const inet4 = success(NetAddress.inetAddressV4(ipv4, 80))
    const inet6 = success(NetAddress.inetAddressV6(ipv6, 80, { scopeId: 2 }))
    const mac = success(NetAddress.macAddressFromString("00:00:5e:00:53:01"))
    const unix = NetAddress.unixPathAddress("server.sock")

    for (const address of [ipv4, ipv6, inet4, inet6, mac, unix]) {
      Assert.isTrue(Object.isFrozen(address))
    }
  })

  it("copies byte constructor inputs", () => {
    const ipv4Bytes = new Uint8Array([127, 0, 0, 1])
    const ipv6Bytes = new Uint8Array(16)
    ipv6Bytes[15] = 1
    const ipv4 = NetAddress.ipv4FromBytesUnsafe(ipv4Bytes)
    const ipv6 = NetAddress.ipv6FromBytesUnsafe(ipv6Bytes)
    const ipv4Hash = Hash.hash(ipv4)
    const ipv6Hash = Hash.hash(ipv6)

    ipv4Bytes[0] = 1
    ipv6Bytes[15] = 2

    Assert.strictEquals(NetAddress.formatIp(ipv4), "127.0.0.1")
    Assert.strictEquals(NetAddress.formatIp(ipv6), "::1")
    Assert.strictEquals(Hash.hash(ipv4), ipv4Hash)
    Assert.strictEquals(Hash.hash(ipv6), ipv6Hash)
  })

  it("copies Buffer constructor inputs", () => {
    const ipv4Bytes = Buffer.from([127, 0, 0, 1])
    const ipv6Bytes = Buffer.alloc(16)
    ipv6Bytes[15] = 1
    const ipv4 = NetAddress.ipv4FromBytesUnsafe(ipv4Bytes)
    const ipv6 = NetAddress.ipv6FromBytesUnsafe(ipv6Bytes)
    const ipv4Hash = Hash.hash(ipv4)
    const ipv6Hash = Hash.hash(ipv6)

    ipv4Bytes[0] = 1
    ipv6Bytes[15] = 2

    Assert.strictEquals(NetAddress.formatIp(ipv4), "127.0.0.1")
    Assert.strictEquals(NetAddress.formatIp(ipv6), "::1")
    Assert.strictEquals(Hash.hash(ipv4), ipv4Hash)
    Assert.strictEquals(Hash.hash(ipv6), ipv6Hash)
    Assert.isTrue(Equal.equals(ipv4, NetAddress.ipv4Loopback))
    Assert.isTrue(Equal.equals(ipv6, NetAddress.ipv6Loopback))
  })

  it("discriminates addresses sharing the common type id", () => {
    Assert.isTrue(NetAddress.isIpv4Address(NetAddress.ipv4Loopback))
    Assert.isFalse(NetAddress.isIpv6Address(NetAddress.ipv4Loopback))
    Assert.isFalse(NetAddress.isMacAddress(NetAddress.ipv4Loopback))
  })

  it("returns NetAddressError from checked operations", () => {
    const result = NetAddress.ipFromString("localhost")
    Assert.isFailure(result, "expected Failure")
    Assert.instanceOf(result.failure, NetAddress.NetAddressError)
    Assert.strictEquals(result.failure.message, "expected exactly four decimal octets")
    Assert.strictEquals(result.failure.input, "localhost")
  })

  describe("socket addresses", () => {
    it("constructs socket addresses from input", () => {
      const inet = NetAddress.inetAddressFromStringUnsafe("127.0.0.1:8080")
      Assert.strictEquals(success(NetAddress.socketAddressFromInput(inet)), inet)
      Assert.strictEquals(
        NetAddress.formatSocketAddress(success(NetAddress.socketAddressFromInput("127.0.0.1:3000"))),
        "127.0.0.1:3000"
      )
      Assert.strictEquals(
        NetAddress.formatSocketAddress(success(NetAddress.socketAddressFromInput("[::1]:3000"))),
        "[::1]:3000"
      )
      Assert.strictEquals(
        NetAddress.formatSocketAddress(success(NetAddress.socketAddressFromInput({
          address: "::1",
          port: 8080
        }))),
        "[::1]:8080"
      )
      Assert.strictEquals(
        NetAddress.formatSocketAddress(success(NetAddress.socketAddressFromInput({
          address: NetAddress.ipv4Loopback,
          port: 8080
        }))),
        "127.0.0.1:8080"
      )
      Assert.strictEquals(
        NetAddress.formatSocketAddress(success(NetAddress.socketAddressFromInput({ path: "server.sock" }))),
        "server.sock"
      )
      failure(NetAddress.socketAddressFromInput({ address: "localhost", port: 8080 }))
      failure(NetAddress.socketAddressFromInput({ address: "127.0.0.1", port: 65536 }))
      failure(NetAddress.socketAddressFromInput("localhost:8080"))
      Assert.throws(() => NetAddress.socketAddressFromInputUnsafe({ address: "localhost", port: 8080 }))
    })

    it("parses and formats bracketed numeric addresses", () => {
      Assert.strictEquals(
        NetAddress.formatInet(success(NetAddress.inetAddressFromString("127.0.0.1:8080"))),
        "127.0.0.1:8080"
      )
      Assert.strictEquals(
        NetAddress.formatInet(success(NetAddress.inetAddressFromString("[0:0:0:0:0:0:0:1]:8080"))),
        "[::1]:8080"
      )
      Assert.strictEquals(NetAddress.formatInet(success(NetAddress.inetAddressFromIpString("::1", 8080))), "[::1]:8080")
      Assert.strictEquals(NetAddress.formatUrlHost(success(NetAddress.ipv6FromString("::1"))), "[::1]")
    })

    it("constructs frozen native addresses matching checked parsing", () => {
      for (const host of ["127.0.0.1", "2001:db8::1", "::ffff:192.0.2.128"]) {
        const actual = NetAddress.inetAddressFromNativeUnsafe(host, 4567)
        Assert.equals(actual, success(NetAddress.inetAddressFromIpString(host, 4567)))
        Assert.isTrue(Object.isFrozen(actual))
        Assert.isTrue(Object.isFrozen(actual.address))
      }
    })

    it("resolves native IPv6 zones and rejects unknown interfaces", () => {
      const scopeIds = new Map([["eth0", 7]])
      for (const host of ["fe80::1%7", "fe80::1%eth0"]) {
        Assert.equals(
          NetAddress.inetAddressFromNativeUnsafe(host, 4567, scopeIds),
          NetAddress.inetAddressFromStringUnsafe("[fe80::1%7]:4567")
        )
      }
      Assert.match(
        Assert.throws(() => NetAddress.inetAddressFromNativeUnsafe("fe80::1%missing", 4567, scopeIds), Error).message,
        /unknown IPv6 interface: missing/
      )
    })

    it("formats separate socket hosts while preserving IPv6 scope", () => {
      for (
        const [input, expected] of [
          ["127.0.0.1:8080", "127.0.0.1"],
          ["[0:0:0:0:0:0:0:1]:8080", "::1"],
          ["[fe80::1%7]:4567", "fe80::1%7"],
          ["[fe80::1%0]:4567", "fe80::1"]
        ]
      ) {
        const address = NetAddress.inetAddressFromStringUnsafe(input)
        const host = NetAddress.formatHost(address)
        Assert.strictEquals(host, expected)
        Assert.equals(success(NetAddress.inetAddressFromHostString(host, address.port)), address)
      }
    })

    it("formats native hosts using the supplied platform and interface names", () => {
      const scopeIds = NetAddress.scopeIdsFromInterfaces([
        ["en0", [{ family: "IPv6", scopeid: 7 }]],
        ["en1", [{ family: "IPv6", scopeid: 7 }]]
      ])
      for (const platform of ["win32", "linux", "darwin", undefined]) {
        for (
          const [input, expected] of [
            ["127.0.0.1:8080", "127.0.0.1"],
            ["[0:0:0:0:0:0:0:1]:8080", "::1"],
            ["[fe80::1%0]:4567", "fe80::1"],
            ["[fe80::1%7]:4567", platform === "win32" ? "fe80::1%7" : "fe80::1%en0"],
            ["[fe80::1%9]:4567", "fe80::1%9"]
          ]
        ) {
          const address = NetAddress.inetAddressFromStringUnsafe(input)
          const host = NetAddress.formatNativeHost(address, scopeIds, platform)
          Assert.strictEquals(host, expected)
          Assert.equals(success(NetAddress.inetAddressFromHostString(host, address.port, scopeIds)), address)
        }
      }
      const address = NetAddress.inetAddressFromStringUnsafe("[fe80::1%7]:4567")
      Assert.strictEquals(NetAddress.formatNativeHost(address, scopeIds), "fe80::1%en0")
      Assert.strictEquals(NetAddress.formatNativeHost(address, new Map(), "linux"), "fe80::1%7")
      Assert.strictEquals(NetAddress.formatNativeHost(address, new Map([["eth0", 7]]), "linux"), "fe80::1%eth0")
    })

    it("formats multicast interfaces using the supplied platform and scope map", () => {
      const scopeIds = NetAddress.scopeIdsFromInterfaces([
        ["en0", [{ family: "IPv6", scopeid: 7 }]],
        ["en1", [{ family: "IPv6", scopeid: 7 }]]
      ])
      for (const platform of ["win32", "linux", "darwin", undefined]) {
        Assert.strictEquals(
          NetAddress.formatMulticastInterface(NetAddress.ipv4Loopback, scopeIds, platform),
          "127.0.0.1"
        )
        Assert.strictEquals(NetAddress.formatMulticastInterface(0, scopeIds, platform), "::")
        Assert.strictEquals(
          NetAddress.formatMulticastInterface(7, scopeIds, platform),
          platform === "win32" ? "::%7" : "::%en0"
        )
        Assert.strictEquals(NetAddress.formatMulticastInterface(9, scopeIds, platform), "::%9")
      }
      Assert.strictEquals(NetAddress.formatMulticastInterface(7, scopeIds), "::%en0")
      Assert.strictEquals(NetAddress.formatMulticastInterface(7, new Map(), "linux"), "::%7")
      Assert.strictEquals(NetAddress.formatMulticastInterface(7, new Map([["eth0", 7]]), "linux"), "::%eth0")
    })

    it("resolves named IPv6 zones only through the supplied scope map", () => {
      for (const scopeId of [7, 9]) {
        const scopeIds = new Map([["en0", scopeId]])
        const address = success(NetAddress.inetAddressFromHostString("fe80::1%en0", 4567, scopeIds))
        Assert.equals(address, NetAddress.inetAddressFromStringUnsafe(`[fe80::1%${scopeId}]:4567`))
      }
      const unknown = failure(NetAddress.inetAddressFromHostString("fe80::1%en0", 4567, new Map([["en1", 7]])))
      Assert.strictEquals(unknown.input, "fe80::1%en0")
      failure(NetAddress.inetAddressFromHostString("fe80::1%en0", 4567))
    })

    it("snapshots the first positive IPv6 scope ID from each interface", () => {
      const linkLocal: { family: "IPv6"; scopeid: number } = { family: "IPv6", scopeid: 7 }
      const interfaces: Record<string, ReadonlyArray<NetAddress.NetworkInterfaceAddress> | undefined> = {
        en0: [
          { family: "IPv4", scopeid: 99 },
          { family: "IPv6" },
          { family: "IPv6", scopeid: 0 },
          { family: "IPv6", scopeid: -1 },
          linkLocal,
          { family: "IPv6", scopeid: 9 }
        ],
        en1: undefined,
        en2: [{ family: "IPv4" }, { family: "IPv6", scopeid: 0 }, { family: "IPv6", scopeid: null }],
        en3: [{ family: "IPv6", scopeid: 11 }]
      }
      const scopeIds = NetAddress.scopeIdsFromInterfaces(Object.entries(interfaces))
      linkLocal.scopeid = 12
      Assert.equals(scopeIds, new Map([["en0", 7], ["en3", 11]]))
      Assert.equals(NetAddress.scopeIdsFromInterfaces([]), new Map())
      Assert.some(NetAddress.scopeIdFromInterface(interfaces.en0), 12)
      Assert.isNone(NetAddress.scopeIdFromInterface(interfaces.en2))
    })

    it("provides throwing counterparts for trusted construction", () => {
      const ip = NetAddress.ipFromStringUnsafe("::1")
      Assert.strictEquals(NetAddress.formatIp(ip), "::1")
      Assert.strictEquals(NetAddress.formatInet(NetAddress.inetAddressUnsafe(ip, 8080)), "[::1]:8080")
      Assert.strictEquals(
        NetAddress.formatInet(NetAddress.inetAddressFromStringUnsafe("127.0.0.1:8080")),
        "127.0.0.1:8080"
      )
      Assert.throws(() => NetAddress.ipFromStringUnsafe("localhost"))
      Assert.throws(() => NetAddress.inetAddressUnsafe(ip, -1))
      Assert.throws(() => NetAddress.inetAddressFromStringUnsafe("localhost:8080"))
    })

    it("checks port boundaries and rejects ambiguous input", () => {
      for (const port of [0, 1, 65535]) {
        Assert.strictEquals(success(NetAddress.inetAddressFromString(`127.0.0.1:${port}`)).port, port)
      }
      for (
        const input of [
          "127.0.0.1:-1",
          "127.0.0.1:65536",
          "127.0.0.1:1.5",
          "127.0.0.1:00",
          "127.0.0.1:080",
          "localhost:80",
          "::1:80",
          "[::1]80",
          "[127.0.0.1]:80",
          "[fe80::1%]:80",
          "[fe80::1%-1]:80",
          "[fe80::1%1.5]:80",
          "[fe80::1%en0]:80",
          "[fe80::1%1%2]:80",
          "[fe80::1%4294967296]:80"
        ]
      ) {
        failure(NetAddress.inetAddressFromString(input))
      }
      const invalidPort = NetAddress.inetAddressFromString("127.0.0.1:65536")
      Assert.isFailure(invalidPort, "expected Failure")
      Assert.strictEquals(invalidPort.failure.message, "port must be an integer from 0 through 65535")

      const missingPort = NetAddress.inetAddressFromString("127.0.0.1")
      Assert.isFailure(missingPort, "expected Failure")
      Assert.strictEquals(missingPort.failure.message, "expected host:port or [IPv6]:port")
    })

    it("preserves IPv6 scope metadata in equality and hashing", () => {
      const address = success(NetAddress.ipv6FromString("fe80::1"))
      const first = success(NetAddress.inetAddressV6(address, 80, { scopeId: 3 }))
      const second = success(NetAddress.inetAddressV6(address, 80, { scopeId: 3 }))
      const otherScope = success(NetAddress.inetAddressV6(address, 80, { scopeId: 4 }))
      Assert.isTrue(Equal.equals(first, second))
      Assert.strictEquals(Hash.hash(first), Hash.hash(second))
      Assert.isFalse(Equal.equals(first, otherScope))
    })

    it("round trips numeric IPv6 scope identifiers", () => {
      const scoped = success(NetAddress.inetAddressFromString("[fe80::1%4294967295]:65535"))
      if (!NetAddress.isInetAddressV6(scoped)) Assert.fail("expected InetAddressV6")
      Assert.strictEquals(scoped.scopeId, 0xffffffff)
      Assert.strictEquals(NetAddress.formatInet(scoped), "[fe80::1%4294967295]:65535")
      Assert.strictEquals(
        NetAddress.formatInet(success(NetAddress.inetAddressFromString("[fe80::1%0]:80"))),
        "[fe80::1]:80"
      )
    })

    it("keeps Unix paths opaque", () => {
      const address = NetAddress.unixPathAddress("./run/../server.sock")
      Assert.strictEquals(address.path, "./run/../server.sock")
      Assert.strictEquals(NetAddress.formatSocketAddress(address), "./run/../server.sock")
      Assert.isTrue(Equal.equals(address, NetAddress.unixPathAddress("./run/../server.sock")))
    })
  })

  it("normalizes scoped IPv6 literals", () => {
    Assert.strictEquals(success(NetAddress.scopedIpv6LiteralFromString("FE80::1%01")), "fe80::1%1")
    failure(NetAddress.scopedIpv6LiteralFromString("fe80::1%4294967296"))
    Assert.isFalse(NetAddress.isScopedIpv6Literal("FE80::1%eth0"))
  })

  it("validates ports", () => {
    Assert.strictEquals(Schema.decodeUnknownSync(Schema.Port)(65535), 65535)
    Assert.throws(() => Schema.decodeUnknownSync(Schema.Port)(65536))
    Assert.throws(() => Schema.decodeUnknownSync(Schema.Port)(1.5))
  })

  it("decodes and canonically encodes schemas", () => {
    Assert.strictEquals(Schema.resolveAnnotations(Schema.IpAddress)?.identifier, "IpAddress")
    Assert.strictEquals(Schema.resolveAnnotations(Schema.IpAddressFromString)?.identifier, "IpAddressFromString")
    const mac = Schema.decodeUnknownSync(Schema.MacAddressFromString)("02:0A:0b:0C:0d:0E")
    Assert.strictEquals(Schema.encodeSync(Schema.MacAddressFromString)(mac), "02:0a:0b:0c:0d:0e")
    const ipv6 = Schema.decodeUnknownSync(Schema.Ipv6AddressFromString)("2001:0DB8:0:0:0:0:0:1")
    Assert.strictEquals(Schema.encodeSync(Schema.Ipv6AddressFromString)(ipv6), "2001:db8::1")
    const inet = Schema.decodeUnknownSync(Schema.InetAddressFromString)("[0:0:0:0:0:0:0:1]:0")
    Assert.strictEquals(Schema.encodeSync(Schema.InetAddressFromString)(inet), "[::1]:0")
    const scoped = Schema.decodeUnknownSync(Schema.InetAddressFromString)("[fe80::1%3]:80")
    Assert.strictEquals(Schema.encodeSync(Schema.InetAddressFromString)(scoped), "[fe80::1%3]:80")
    const unix = Schema.decodeUnknownSync(Schema.UnixPathAddressFromString)("../opaque.sock")
    Assert.strictEquals(Schema.encodeSync(Schema.UnixPathAddressFromString)(unix), "../opaque.sock")
    Assert.throws(() => Schema.decodeUnknownSync(Schema.MacAddressFromString)("00-11-22-33-44-55"))
    Assert.throws(() => Schema.decodeUnknownSync(Schema.Ipv4AddressFromString)("999.0.0.1"))
    const ip = Schema.decodeUnknownSync(Schema.IpAddressFromString)("2001:DB8::1")
    Assert.strictEquals(Schema.encodeSync(Schema.IpAddressFromString)(ip), "2001:db8::1")
  })

  it("validates branded address schemas on decode and encode", () => {
    const multicastIp = Schema.decodeUnknownSync(Schema.IpMulticastAddressFromString)("239.255.0.1")
    const multicastMac = Schema.decodeUnknownSync(Schema.MacMulticastAddressFromString)("01:00:5E:00:00:01")
    const broadcastMac = Schema.decodeUnknownSync(Schema.MacBroadcastAddressFromString)("FF:FF:FF:FF:FF:FF")
    Assert.strictEquals(Schema.encodeSync(Schema.IpMulticastAddressFromString)(multicastIp), "239.255.0.1")
    Assert.strictEquals(
      Schema.encodeSync(Schema.MacMulticastAddressFromString)(multicastMac),
      "01:00:5e:00:00:01"
    )
    Assert.isTrue(NetAddress.isMulticast(multicastIp))
    Assert.isTrue(NetAddress.isMulticast(multicastMac))
    Assert.isTrue(NetAddress.isMulticast(broadcastMac))

    Assert.isTrue(NetAddress.isUnicast(Schema.decodeUnknownSync(Schema.IpUnicastAddressFromString)("192.0.2.1")))
    Assert.isTrue(
      NetAddress.isMacUnicast(Schema.decodeUnknownSync(Schema.MacUnicastAddressFromString)("00:00:5e:00:53:01"))
    )
    Assert.isTrue(
      NetAddress.isBroadcast(Schema.decodeUnknownSync(Schema.Ipv4BroadcastAddressFromString)("255.255.255.255"))
    )
    Assert.isTrue(NetAddress.isLoopback(Schema.decodeUnknownSync(Schema.IpLoopbackAddressFromString)("::1")))
    Assert.isTrue(NetAddress.isLinkLocal(Schema.decodeUnknownSync(Schema.IpLinkLocalAddressFromString)("fe80::1")))
    Assert.isTrue(NetAddress.isUnspecified(Schema.decodeUnknownSync(Schema.IpUnspecifiedAddressFromString)("::")))
    Assert.isTrue(NetAddress.isPrivate(Schema.decodeUnknownSync(Schema.Ipv4PrivateAddressFromString)("10.0.0.1")))
    Assert.isTrue(
      NetAddress.isUniqueLocal(Schema.decodeUnknownSync(Schema.Ipv6UniqueLocalAddressFromString)("fd00::1"))
    )
    Assert.isTrue(
      NetAddress.isMacLocallyAdministered(
        Schema.decodeUnknownSync(Schema.MacLocallyAdministeredAddressFromString)("02:00:00:00:00:01")
      )
    )
    Assert.isTrue(
      NetAddress.isMacUniversallyAdministered(
        Schema.decodeUnknownSync(Schema.MacUniversallyAdministeredAddressFromString)("00:00:5e:00:53:01")
      )
    )

    const loopback = NetAddress.ipv4Loopback
    const decodedLoopback: NetAddress.IpAddress = Schema.decodeUnknownSync(Schema.IpLoopbackAddress)(loopback)
    Assert.strictEquals(decodedLoopback, loopback)
    Assert.isTrue(Schema.is(Schema.IpLoopbackAddress)(loopback))
    Assert.isFalse(Schema.is(Schema.IpMulticastAddress)(loopback))
    Assert.match(
      Assert.throws(() => Schema.decodeUnknownSync(Schema.IpMulticastAddressFromString)("127.0.0.1"), Error).message,
      /Expected a multicast address/
    )
    Assert.match(
      Assert.throws(() => Schema.decodeUnknownSync(Schema.IpMulticastAddressFromString)("localhost"), Error).message,
      /expected exactly four decimal octets/
    )
    Assert.match(
      Assert.throws(() => Schema.encodeUnknownSync(Schema.IpMulticastAddressFromString)(loopback), Error).message,
      /Expected a multicast address/
    )
  })
})

describe("fromInput", () => {
  it("parses strings and returns values unchanged", () => {
    const ipv4 = success(NetAddress.ipv4FromString("192.0.2.1"))
    const ipv6 = success(NetAddress.ipv6FromString("2001:db8::1"))
    const mac = success(NetAddress.macAddressFromString("00:11:22:33:44:55"))
    const inet = success(NetAddress.inetAddressFromString("[2001:db8::1]:443"))

    Assert.isTrue(Equal.equals(success(NetAddress.ipFromInput("192.0.2.1")), ipv4))
    Assert.isTrue(Equal.equals(success(NetAddress.ipv4FromInput("192.0.2.1")), ipv4))
    Assert.isTrue(Equal.equals(success(NetAddress.ipv6FromInput("2001:DB8::1")), ipv6))
    Assert.isTrue(Equal.equals(success(NetAddress.macAddressFromInput("00:11:22:33:44:55")), mac))
    Assert.isTrue(Equal.equals(success(NetAddress.inetAddressFromInput("[2001:db8::1]:443")), inet))
    Assert.strictEquals(success(NetAddress.scopedIpv6LiteralFromInput("FE80::1%eth0")), "fe80::1%eth0")

    Assert.strictEquals(success(NetAddress.ipFromInput(ipv6)), ipv6)
    Assert.strictEquals(success(NetAddress.ipv4FromInput(ipv4)), ipv4)
    Assert.strictEquals(success(NetAddress.ipv6FromInput(ipv6)), ipv6)
    Assert.strictEquals(success(NetAddress.macAddressFromInput(mac)), mac)
    Assert.strictEquals(success(NetAddress.inetAddressFromInput(inet)), inet)

    failure(NetAddress.ipFromInput("example.com"))
    failure(NetAddress.ipv4FromInput("2001:db8::1"))
    failure(NetAddress.ipv6FromInput("192.0.2.1"))
    failure(NetAddress.macAddressFromInput("00:11:22:33:44"))
    failure(NetAddress.inetAddressFromInput("192.0.2.1"))
    failure(NetAddress.scopedIpv6LiteralFromInput("fe80::1"))
  })

  it("converts octets, segments, bytes, and parts", () => {
    const ipv4 = success(NetAddress.ipv4FromString("192.0.2.1"))
    const ipv6 = success(NetAddress.ipv6FromString("2001:db8::1"))
    const ipv6Bytes = new Uint8Array([0x20, 0x01, 0x0d, 0xb8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1])

    Assert.isTrue(Equal.equals(success(NetAddress.ipFromInput([192, 0, 2, 1])), ipv4))
    Assert.isTrue(Equal.equals(success(NetAddress.ipFromInput(new Uint8Array([192, 0, 2, 1]))), ipv4))
    Assert.isTrue(Equal.equals(success(NetAddress.ipFromInput([0x2001, 0xdb8, 0, 0, 0, 0, 0, 1])), ipv6))
    Assert.isTrue(Equal.equals(success(NetAddress.ipFromInput(ipv6Bytes)), ipv6))
    Assert.isTrue(Equal.equals(success(NetAddress.ipv4FromInput(Buffer.from([192, 0, 2, 1]))), ipv4))
    Assert.isTrue(Equal.equals(success(NetAddress.ipv6FromInput([0x2001, 0xdb8, 0, 0, 0, 0, 0, 1])), ipv6))
    Assert.isTrue(Equal.equals(success(NetAddress.ipv6FromInput(ipv6Bytes)), ipv6))
    Assert.isTrue(Equal.equals(
      success(NetAddress.macAddressFromInput([0, 0x11, 0x22, 0x33, 0x44, 0x55])),
      success(NetAddress.macAddressFromString("00:11:22:33:44:55"))
    ))
    Assert.isTrue(Equal.equals(
      success(NetAddress.inetAddressFromInput({ address: [192, 0, 2, 1], port: 53 })),
      success(NetAddress.inetAddressFromString("192.0.2.1:53"))
    ))
    Assert.isTrue(Equal.equals(
      success(NetAddress.inetAddressFromInput({ address: "fe80::1", port: 80, scopeId: 3 })),
      success(NetAddress.inetAddressFromString("[fe80::1%3]:80"))
    ))
    Assert.isTrue(Equal.equals(
      success(NetAddress.socketAddressFromInput({ address: ipv6Bytes, port: 443 })),
      success(NetAddress.inetAddressFromString("[2001:db8::1]:443"))
    ))
    Assert.isTrue(Equal.equals(
      success(NetAddress.inetAddressFromInput({ address: "192.0.2.1", port: 53, scopeId: 0 })),
      success(NetAddress.inetAddressFromString("192.0.2.1:53"))
    ))

    failure(NetAddress.ipFromInput(new Uint8Array(5)))
    failure(NetAddress.ipFromInput([1, 2, 3] as unknown as NetAddress.IpAddressInput))
    failure(NetAddress.ipv4FromInput([256, 0, 0, 1]))
    failure(NetAddress.ipv4FromInput(new Uint8Array(16)))
    failure(NetAddress.ipv6FromInput(new Uint8Array(4)))
    failure(NetAddress.ipv6FromInput([0, 0, 0, 0, 0, 0, 0, 0x10000]))
    failure(NetAddress.macAddressFromInput([0, 0, 0, 0, 0, 256]))
    failure(NetAddress.ipFromInput(new Array(4) as unknown as NetAddress.IpAddressInput))
    failure(
      NetAddress.ipv6FromInput(
        Object.assign(new Array(8), { 0: 0x2001, 7: 1 }) as unknown as NetAddress.Ipv6AddressInput
      )
    )
    failure(NetAddress.macAddressFromInput(new Array(6) as unknown as NetAddress.MacAddressInput))
    failure(NetAddress.inetAddressFromInput({ address: "192.0.2.1", port: 65536 }))
    failure(NetAddress.inetAddressFromInput({ address: "192.0.2.1", port: 53, scopeId: 1 }))
    failure(NetAddress.socketAddressFromInput({ address: null, port: 80 } as unknown as NetAddress.SocketAddress.Input))
  })

  it("has unsafe variants that throw on failure", () => {
    const ip = NetAddress.ipFromStringUnsafe("192.0.2.1")
    Assert.strictEquals(NetAddress.ipFromInputUnsafe(ip), ip)
    Assert.isTrue(Equal.equals(NetAddress.ipFromInputUnsafe("192.0.2.1"), ip))
    Assert.isTrue(Equal.equals(
      NetAddress.macAddressFromInputUnsafe("00:11:22:33:44:55"),
      NetAddress.macAddressFromStringUnsafe("00:11:22:33:44:55")
    ))
    Assert.isTrue(Equal.equals(
      NetAddress.inetAddressFromInputUnsafe("192.0.2.1:53"),
      NetAddress.inetAddressFromStringUnsafe("192.0.2.1:53")
    ))
    Assert.throws(() => NetAddress.ipFromInputUnsafe("example.com"))
    Assert.throws(() => NetAddress.macAddressFromInputUnsafe("00:11"))
    Assert.throws(() => NetAddress.inetAddressFromInputUnsafe("192.0.2.1"))
  })
})
