import { describe, it } from "@effect/vitest"
import { Equal, Hash, type Result, Schema } from "effect"
import * as IpInterface from "effect/net/IpInterface"
import * as IpNetwork from "effect/net/IpNetwork"
import * as NetAddress from "effect/net/NetAddress"
import { Assert } from "effect/testing"
import * as fc from "fast-check"
import { inspect } from "node:util"

const success = <A>(result: Result.Result<A, unknown>): A => {
  Assert.isSuccess(result, "expected Success")
  return result.success
}

const failure = <E>(result: Result.Result<unknown, E>): E => {
  Assert.isFailure(result, "expected Failure")
  return result.failure
}

const ip = (input: string): NetAddress.IpAddress => success(NetAddress.ipFromString(input))
const network = (input: string): IpNetwork.IpNetwork => success(IpNetwork.fromString(input))

describe("IpNetwork", () => {
  it("serializes and inspects canonical strings", () => {
    for (const expected of ["192.0.2.0/24", "2001:db8::/32"]) {
      const address = IpNetwork.fromStringUnsafe(expected)
      Assert.strictEquals(address.toJSON(), expected)
      Assert.strictEquals(JSON.stringify(address), JSON.stringify(expected))
      Assert.strictEquals(inspect(address), expected)
    }
  })

  it("retains the address supplied to checked constructors", () => {
    const address = NetAddress.ipv4Loopback
    Assert.strictEquals(failure(IpNetwork.make(address, 33)).input, address)
    Assert.strictEquals(failure(IpNetwork.make(address, 8)).input, address)
    Assert.strictEquals(failure(IpNetwork.fromAddress(address, 33)).input, address)
  })

  it("forwards errors from address and prefix validation", () => {
    for (const parse of [IpNetwork.fromString, IpNetwork.ipv4FromString]) {
      Assert.strictEquals(failure(parse("1.2.3.4/+24")).input, "1.2.3.4/+24")
      Assert.strictEquals(failure(parse("010.2.3.4/24")).input, "010.2.3.4")
      Assert.equals(failure(parse("1.2.3.4/33")).input, ip("1.2.3.4"))
    }
    for (const parse of [IpNetwork.fromString, IpNetwork.ipv6FromString]) {
      Assert.strictEquals(failure(parse("::ffff:192.000.2.1/128")).input, "192.000.2.1")
    }
  })

  it("constructs immutable canonical networks and preserves family identity", () => {
    const ipv4 = IpNetwork.makeUnsafe(NetAddress.ipv4Unspecified, 0)
    const ipv6 = IpNetwork.makeUnsafe(NetAddress.ipv6Unspecified, 0)
    Assert.isTrue(Object.isFrozen(ipv4))
    Assert.isTrue(Object.isFrozen(ipv6))
    Assert.isTrue(IpNetwork.isIpv4Network(ipv4))
    Assert.isTrue(IpNetwork.isIpv6Network(ipv6))
    Assert.strictEquals(ipv4._tag, "IpNetwork")
    Assert.strictEquals(ipv6._tag, "IpNetwork")
    Assert.isFalse(IpNetwork.isIpv4Network(ipv6))
    Assert.isFalse(IpNetwork.isIpv6Network(ipv4))
    Assert.isTrue(IpNetwork.isIpNetwork(ipv4))
    Assert.isFalse(Equal.equals(ipv4, ipv6))
    Assert.strictEquals(ipv4.toString(), "0.0.0.0/0")
    Assert.strictEquals(ipv6.toString(), "::/0")
  })

  it("rejects invalid prefix lengths and host bits", () => {
    const ipv4 = ip("10.1.2.3")
    const ipv6 = ip("2001:db8::1")
    for (const prefix of [1.5, Number.NaN, Number.POSITIVE_INFINITY, 33]) {
      failure(IpNetwork.make(ipv4, prefix))
      failure(IpNetwork.fromAddress(ipv4, prefix))
    }
    failure(IpNetwork.make(ipv6, 129))
    Assert.equals(failure(IpNetwork.fromString("10.1.2.3/8")).input, ipv4)
    failure(IpNetwork.make(ipv4, 8))
    failure(IpNetwork.make(ipv6, 32))

    const error = failure(IpNetwork.make(ipv4, -1))
    Assert.strictEquals(error._tag, "NetAddressError")
    Assert.strictEquals(error.message, "prefix length must be an integer from 0 through 32")
  })

  it("explicitly truncates byte-aligned and partial-byte host addresses", () => {
    Assert.strictEquals(IpNetwork.format(success(IpNetwork.fromAddress(ip("10.1.2.3"), 8))), "10.0.0.0/8")
    Assert.strictEquals(IpNetwork.format(success(IpNetwork.fromAddress(ip("192.0.2.255"), 25))), "192.0.2.128/25")
    Assert.strictEquals(
      IpNetwork.format(success(IpNetwork.fromAddress(ip("2001:db8:0:1:ffff::1"), 63))),
      "2001:db8::/63"
    )
    Assert.strictEquals(
      IpNetwork.format(success(IpNetwork.fromAddress(ip("2001:db8:0:1:ffff::1"), 65))),
      "2001:db8:0:1:8000::/65"
    )
  })

  it("requires derived addresses to revalidate refinements", () => {
    const multicast = NetAddress.ipv4FromBytesUnsafe(new Uint8Array([224, 0, 0, 1]))
    if (!NetAddress.isMulticast(multicast)) throw new Error("expected multicast test address")
    const direct = IpNetwork.fromAddressUnsafe(multicast, 0)
    const viaInterface = IpNetwork.fromInterface(IpInterface.makeUnsafe(multicast, 0))
    for (const derived of [direct, viaInterface]) {
      Assert.strictEquals(NetAddress.formatIp(derived.address), "0.0.0.0")
      Assert.isFalse(NetAddress.isMulticast(derived.address))
      const last = IpNetwork.lastAddress(derived)
      Assert.strictEquals(NetAddress.formatIp(last), "255.255.255.255")
      Assert.isFalse(NetAddress.isMulticast(last))
    }

    const unspecifiedNetwork = IpNetwork.makeUnsafe(NetAddress.ipv4Unspecified, 0)
    const broadcast = IpNetwork.lastAddress(unspecifiedNetwork)
    Assert.isFalse(NetAddress.isUnspecified(broadcast))
    Assert.isTrue(NetAddress.isBroadcast(broadcast))

    const loopback = ip("::1")
    Assert.isTrue(NetAddress.isLoopback(loopback))
    if (NetAddress.isLoopback(loopback)) {
      const directLoopback = IpNetwork.fromAddressUnsafe(loopback, 64)
      const interfaceLoopback = IpNetwork.fromInterface(IpInterface.makeUnsafe(loopback, 64))
      for (const derived of [directLoopback, interfaceLoopback]) {
        Assert.strictEquals(NetAddress.formatIp(derived.address), "::")
        Assert.isFalse(NetAddress.isLoopback(derived.address))
        Assert.isTrue(NetAddress.isUnspecified(derived.address))
      }
    }
  })

  it("parses strict CIDR and formats canonical address text", () => {
    Assert.strictEquals(IpNetwork.format(network("192.0.2.0/24")), "192.0.2.0/24")
    Assert.strictEquals(
      IpNetwork.format(network("2001:0DB8:0000:0000:0000:0000:0000:0000/32")),
      "2001:db8::/32"
    )
    Assert.strictEquals(IpNetwork.format(network("::ffff:192.0.2.0/120")), "::ffff:192.0.2.0/120")
  })

  it("rejects malformed and non-network CIDR input", () => {
    for (
      const input of [
        "1.2.3.4",
        "1.2.3.4/",
        "/24",
        "1.2.3.4/24/1",
        "1.2.3.4/+24",
        "1.2.3.4/024",
        "1.2.3.4/24 ",
        "1.2.3.4/1e1",
        "1.2.3.4/33",
        "10.1.2.3/8",
        "2001:db8::1/32"
      ]
    ) {
      failure(IpNetwork.fromString(input))
    }
    const parseError = failure(IpNetwork.fromString("1.2.3.4/+24"))
    Assert.strictEquals(parseError.message, "prefix length must be an unpadded ASCII decimal integer")
    failure(IpNetwork.ipv4FromString("::/0"))
    failure(IpNetwork.ipv6FromString("0.0.0.0/0"))
  })

  it("uses numeric equality and matching hashes", () => {
    const first = network("2001:0DB8:0:0:0:0:0:0/32")
    const second = network("2001:db8::/32")
    Assert.isTrue(Equal.equals(first, second))
    Assert.strictEquals(Hash.hash(first), Hash.hash(second))
    Assert.isFalse(Equal.equals(first, network("2001:db8::/33")))
  })

  it("computes first, last, and exact address counts", () => {
    const ipv4All = network("0.0.0.0/0")
    const ipv6All = network("::/0")
    Assert.strictEquals(NetAddress.formatIp(IpNetwork.firstAddress(ipv4All)), "0.0.0.0")
    Assert.strictEquals(NetAddress.formatIp(IpNetwork.lastAddress(ipv4All)), "255.255.255.255")
    Assert.strictEquals(IpNetwork.addressCount(ipv4All), BigInt(1) << BigInt(32))
    Assert.strictEquals(NetAddress.formatIp(IpNetwork.lastAddress(ipv6All)), "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff")
    Assert.strictEquals(IpNetwork.addressCount(ipv6All), BigInt(1) << BigInt(128))

    const ipv4Pair = network("192.0.2.0/31")
    Assert.strictEquals(NetAddress.formatIp(IpNetwork.lastAddress(ipv4Pair)), "192.0.2.1")
    Assert.strictEquals(IpNetwork.addressCount(ipv4Pair), BigInt(2))
    Assert.strictEquals(NetAddress.formatIp(IpNetwork.lastAddress(network("192.0.2.128/25"))), "192.0.2.255")
    const ipv6Pair = network("2001:db8::/127")
    Assert.strictEquals(NetAddress.formatIp(IpNetwork.lastAddress(ipv6Pair)), "2001:db8::1")
    Assert.strictEquals(IpNetwork.addressCount(ipv6Pair), BigInt(2))
    Assert.strictEquals(
      NetAddress.formatIp(IpNetwork.lastAddress(network("2001:db8:0:1:8000::/65"))),
      "2001:db8:0:1:ffff:ffff:ffff:ffff"
    )

    const ipv4Host = network("255.255.255.255/32")
    Assert.strictEquals(NetAddress.formatIp(IpNetwork.lastAddress(ipv4Host)), "255.255.255.255")
    Assert.strictEquals(IpNetwork.addressCount(ipv4Host), BigInt(1))
  })

  it("checks address containment in data-first and data-last forms", () => {
    const self = network("192.0.2.0/25")
    Assert.isTrue(IpNetwork.contains(self, ip("192.0.2.0")))
    Assert.isTrue(IpNetwork.contains(self, ip("192.0.2.64")))
    Assert.isTrue(IpNetwork.contains(ip("192.0.2.127"))(self))
    Assert.isFalse(IpNetwork.contains(self, ip("192.0.1.255")))
    Assert.isFalse(IpNetwork.contains(self, ip("192.0.2.128")))
    Assert.isFalse(IpNetwork.contains(self, ip("::ffff:192.0.2.1")))
  })

  it("checks network containment and overlap", () => {
    const parent = network("2001:db8::/63")
    const child = network("2001:db8:0:1:8000::/65")
    const sibling = network("2001:db8:0:1::/65")
    const disjoint = network("2001:db8:0:2::/63")
    Assert.isTrue(IpNetwork.containsNetwork(parent, parent))
    Assert.isTrue(IpNetwork.containsNetwork(child)(parent))
    Assert.isFalse(IpNetwork.containsNetwork(child, parent))
    Assert.isTrue(IpNetwork.overlaps(parent, child))
    Assert.isTrue(IpNetwork.overlaps(child, parent))
    Assert.isFalse(IpNetwork.overlaps(child, sibling))
    Assert.isFalse(IpNetwork.overlaps(parent, disjoint))
    Assert.isFalse(IpNetwork.overlaps(parent, network("0.0.0.0/0")))
  })

  it("provides checked unsafe wrappers", () => {
    Assert.strictEquals(IpNetwork.format(IpNetwork.fromAddressUnsafe(ip("10.1.2.3"), 8)), "10.0.0.0/8")
    Assert.strictEquals(IpNetwork.format(IpNetwork.fromStringUnsafe("10.0.0.0/8")), "10.0.0.0/8")
    Assert.throws(() => IpNetwork.makeUnsafe(ip("10.1.2.3"), 8))
    Assert.throws(() => IpNetwork.fromAddressUnsafe(ip("10.1.2.3"), 33))
    Assert.throws(() => IpNetwork.fromStringUnsafe("10.1.2.3/8"))
  })

  it("decodes declarations and canonically encodes Schema strings", () => {
    const ipv6 = Schema.decodeUnknownSync(Schema.Ipv6NetworkFromString)(
      "2001:0DB8:0000:0000:0000:0000:0000:0000/32"
    )
    Assert.strictEquals(Schema.encodeSync(Schema.Ipv6NetworkFromString)(ipv6), "2001:db8::/32")
    Assert.strictEquals(
      IpNetwork.format(Schema.decodeUnknownSync(Schema.IpNetworkFromString)("192.0.2.0/24")),
      "192.0.2.0/24"
    )
    Assert.throws(() => Schema.decodeUnknownSync(Schema.IpNetworkFromString)("192.0.2.1/24"))
    Assert.throws(() =>
      Schema.decodeUnknownSync(Schema.IpNetwork)({ _tag: "IpNetwork", address: ip("192.0.2.0"), prefixLength: 24 })
    )
  })

  it("matches independent range models for generated networks", () => {
    fc.assert(fc.property(
      fc.tuple(
        fc.integer({ min: 0, max: 255 }),
        fc.integer({ min: 0, max: 255 }),
        fc.integer({ min: 0, max: 255 }),
        fc.integer({ min: 0, max: 255 }),
        fc.integer({ min: 0, max: 32 })
      ),
      ([a, b, c, d, prefix]) => {
        const address = success(NetAddress.ipv4FromOctets([a, b, c, d]))
        const value = success(IpNetwork.fromAddress(address, prefix))
        const input = (((a * 256 + b) * 256 + c) * 256 + d) >>> 0
        const hostBits = 32 - prefix
        const hostMask = hostBits === 32 ? 0xffffffff : 2 ** hostBits - 1
        const first = (input & ~hostMask) >>> 0
        const last = (first | hostMask) >>> 0
        const parsed = success(IpNetwork.fromString(IpNetwork.format(value)))
        const firstAddress = IpNetwork.firstAddress(value)
        const lastAddress = IpNetwork.lastAddress(value)
        if (!NetAddress.isIpv4Address(firstAddress) || !NetAddress.isIpv4Address(lastAddress)) {
          Assert.fail("expected IPv4 bounds")
        }
        Assert.isTrue(Equal.equals(parsed, value))
        Assert.equals(NetAddress.ipv4ToOctets(firstAddress), [
          first >>> 24,
          (first >>> 16) & 0xff,
          (first >>> 8) & 0xff,
          first & 0xff
        ])
        Assert.equals(NetAddress.ipv4ToOctets(lastAddress), [
          last >>> 24,
          (last >>> 16) & 0xff,
          (last >>> 8) & 0xff,
          last & 0xff
        ])
        Assert.strictEquals(IpNetwork.addressCount(value), BigInt(2) ** BigInt(hostBits))
        Assert.isTrue(IpNetwork.contains(value, address))
      }
    ))

    fc.assert(fc.property(
      fc.tuple(
        fc.array(fc.integer({ min: 0, max: 0xffff }), { minLength: 8, maxLength: 8 }),
        fc.integer({ min: 0, max: 128 })
      ),
      ([segments, prefix]) => {
        const address = success(NetAddress.ipv6FromSegments(
          segments as [number, number, number, number, number, number, number, number]
        ))
        const value = success(IpNetwork.fromAddress(address, prefix))
        const input = segments.reduce((value, segment) => (value << BigInt(16)) | BigInt(segment), BigInt(0))
        const hostBits = BigInt(128 - prefix)
        const hostMask = (BigInt(1) << hostBits) - BigInt(1)
        const toBigInt = (address: NetAddress.Ipv6Address) =>
          NetAddress.ipv6ToSegments(address).reduce(
            (value, segment) => (value << BigInt(16)) | BigInt(segment),
            BigInt(0)
          )
        const firstAddress = IpNetwork.firstAddress(value)
        const lastAddress = IpNetwork.lastAddress(value)
        if (!NetAddress.isIpv6Address(firstAddress) || !NetAddress.isIpv6Address(lastAddress)) {
          Assert.fail("expected IPv6 bounds")
        }
        Assert.isTrue(Equal.equals(success(IpNetwork.fromString(IpNetwork.format(value))), value))
        Assert.strictEquals(toBigInt(firstAddress), input & ~hostMask)
        Assert.strictEquals(toBigInt(lastAddress), input | hostMask)
        Assert.strictEquals(IpNetwork.addressCount(value), BigInt(1) << hostBits)
        Assert.isTrue(IpNetwork.contains(value, address))
      }
    ))
  })
})

describe("fromInput", () => {
  it("parses strings and returns values unchanged", () => {
    const ipv4 = network("192.0.2.0/24") as IpNetwork.Ipv4Network
    const ipv6 = network("2001:db8::/32") as IpNetwork.Ipv6Network

    Assert.isTrue(Equal.equals(success(IpNetwork.fromInput("192.0.2.0/24")), ipv4))
    Assert.isTrue(Equal.equals(success(IpNetwork.ipv4FromInput("192.0.2.0/24")), ipv4))
    Assert.isTrue(Equal.equals(success(IpNetwork.ipv6FromInput("2001:DB8::/32")), ipv6))

    Assert.strictEquals(success(IpNetwork.fromInput(ipv6)), ipv6)
    Assert.strictEquals(success(IpNetwork.ipv4FromInput(ipv4)), ipv4)
    Assert.strictEquals(success(IpNetwork.ipv6FromInput(ipv6)), ipv6)

    failure(IpNetwork.fromInput("192.0.2.1/24"))
    failure(IpNetwork.ipv4FromInput("2001:db8::/32"))
    failure(IpNetwork.ipv6FromInput("192.0.2.0/24"))
  })

  it("converts an address and prefix length", () => {
    const ipv4 = network("192.0.2.0/24")
    const ipv6 = network("2001:db8::/32")

    Assert.isTrue(Equal.equals(success(IpNetwork.fromInput({ address: [192, 0, 2, 0], prefixLength: 24 })), ipv4))
    Assert.isTrue(Equal.equals(success(IpNetwork.ipv4FromInput({ address: "192.0.2.0", prefixLength: 24 })), ipv4))
    Assert.isTrue(Equal.equals(success(IpNetwork.ipv6FromInput({ address: "2001:db8::", prefixLength: 32 })), ipv6))

    failure(IpNetwork.fromInput({ address: "192.0.2.1", prefixLength: 24 }))
    failure(IpNetwork.ipv4FromInput({ address: "2001:db8::", prefixLength: 32 }))
    failure(IpNetwork.ipv6FromInput({ address: "192.0.2.0", prefixLength: 24 }))
  })

  it("has an unsafe variant that throws on failure", () => {
    const prefix = network("192.0.2.0/24")
    Assert.strictEquals(IpNetwork.fromInputUnsafe(prefix), prefix)
    Assert.isTrue(Equal.equals(IpNetwork.fromInputUnsafe("192.0.2.0/24"), prefix))
    Assert.throws(() => IpNetwork.fromInputUnsafe("192.0.2.1/24"))
  })
})
