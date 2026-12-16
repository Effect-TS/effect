import { describe, it } from "@effect/vitest"
import { Equal, Hash, type Result, Schema } from "effect"
import * as IpInterface from "effect/net/IpInterface"
import * as IpNetwork from "effect/net/IpNetwork"
import * as NetAddress from "effect/net/NetAddress"
import { Assert } from "effect/testing"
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
const interfaceAddress = (input: string): IpInterface.IpInterface => success(IpInterface.fromString(input))

describe("IpInterface", () => {
  it("serializes and inspects canonical strings", () => {
    for (const expected of ["192.0.2.1/24", "2001:db8::1/64"]) {
      const address = IpInterface.fromStringUnsafe(expected)
      Assert.strictEquals(address.toJSON(), expected)
      Assert.strictEquals(JSON.stringify(address), JSON.stringify(expected))
      Assert.strictEquals(inspect(address), expected)
    }
  })

  it("retains the address supplied to checked constructors", () => {
    const address = NetAddress.ipv4Loopback
    Assert.strictEquals(failure(IpInterface.make(address, 33)).input, address)
  })

  it("forwards errors from address and prefix validation", () => {
    for (const parse of [IpInterface.fromString, IpInterface.ipv4FromString]) {
      Assert.strictEquals(failure(parse("1.2.3.4/+24")).input, "1.2.3.4/+24")
      Assert.strictEquals(failure(parse("010.2.3.4/24")).input, "010.2.3.4")
      Assert.equals(failure(parse("1.2.3.4/33")).input, ip("1.2.3.4"))
    }
    for (const parse of [IpInterface.fromString, IpInterface.ipv6FromString]) {
      Assert.strictEquals(failure(parse("::ffff:192.000.2.1/128")).input, "192.000.2.1")
    }
  })

  it("constructs one generic runtime representation", () => {
    const ipv4 = IpInterface.makeUnsafe(NetAddress.ipv4Unspecified, 0)
    const ipv6 = IpInterface.makeUnsafe(NetAddress.ipv6Unspecified, 0)
    Assert.isTrue(Object.isFrozen(ipv4))
    Assert.isTrue(Object.isFrozen(ipv6))
    Assert.strictEquals(ipv4._tag, "IpInterface")
    Assert.strictEquals(ipv6._tag, "IpInterface")
    Assert.isTrue(IpInterface.isIpv4Interface(ipv4))
    Assert.isTrue(IpInterface.isIpv6Interface(ipv6))
    Assert.isTrue(IpInterface.isIpInterface(ipv4))
  })

  it("defaults bare addresses to full-width prefixes", () => {
    Assert.strictEquals(IpInterface.format(interfaceAddress("192.0.2.1")), "192.0.2.1/32")
    Assert.strictEquals(IpInterface.format(interfaceAddress("2001:db8::1")), "2001:db8::1/128")
  })

  it("parses prefixes and preserves host bits", () => {
    Assert.strictEquals(IpInterface.format(interfaceAddress("192.0.2.1/24")), "192.0.2.1/24")
    Assert.strictEquals(
      IpInterface.format(interfaceAddress("2001:0DB8:0000:0000:0000:0000:0000:0001/64")),
      "2001:db8::1/64"
    )
  })

  it("rejects invalid prefixes and malformed input", () => {
    const address = ip("10.1.2.3")
    for (const prefix of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 33]) {
      failure(IpInterface.make(address, prefix))
    }
    Assert.strictEquals(failure(IpInterface.make(address, -1))._tag, "NetAddressError")
    Assert.strictEquals(
      failure(IpInterface.fromString("1.2.3.4/+24")).message,
      "prefix length must be an unpadded ASCII decimal integer"
    )
    failure(IpInterface.fromString("1.2.3.4", { prefix: "required" }))
    failure(IpInterface.ipv4FromString("::1/128"))
    failure(IpInterface.ipv6FromString("127.0.0.1/32"))
  })

  it("uses address and prefix equality with matching hashes", () => {
    const first = interfaceAddress("2001:0DB8:0:0:0:0:0:1/64")
    const second = interfaceAddress("2001:db8::1/64")
    Assert.isTrue(Equal.equals(first, second))
    Assert.strictEquals(Hash.hash(first), Hash.hash(second))
    Assert.isFalse(Equal.equals(first, interfaceAddress("2001:db8::1/65")))
  })

  it("converts to the canonical containing network", () => {
    Assert.strictEquals(IpNetwork.format(IpNetwork.fromInterface(interfaceAddress("10.1.2.3/8"))), "10.0.0.0/8")
  })

  it("provides throwing counterparts", () => {
    Assert.strictEquals(IpInterface.format(IpInterface.fromStringUnsafe("10.1.2.3/8")), "10.1.2.3/8")
    Assert.throws(() => IpInterface.makeUnsafe(ip("10.1.2.3"), 33))
  })

  it("decodes and canonically encodes schemas", () => {
    const value = Schema.decodeUnknownSync(Schema.IpInterfaceFromString)("192.0.2.1/24")
    Assert.strictEquals(Schema.encodeSync(Schema.IpInterfaceFromString)(value), "192.0.2.1/24")
  })
})

describe("fromInput", () => {
  it("parses strings with options and returns values unchanged", () => {
    const ipv4 = interfaceAddress("192.0.2.1/24") as IpInterface.Ipv4Interface
    const ipv6 = interfaceAddress("2001:db8::1/64") as IpInterface.Ipv6Interface

    Assert.isTrue(Equal.equals(success(IpInterface.fromInput("192.0.2.1/24")), ipv4))
    Assert.isTrue(Equal.equals(success(IpInterface.ipv4FromInput("192.0.2.1/24")), ipv4))
    Assert.isTrue(Equal.equals(success(IpInterface.ipv6FromInput("2001:DB8::1/64")), ipv6))
    Assert.strictEquals(success(IpInterface.fromInput("192.0.2.1")).prefixLength, 32)

    Assert.strictEquals(success(IpInterface.fromInput(ipv6)), ipv6)
    Assert.strictEquals(success(IpInterface.ipv4FromInput(ipv4)), ipv4)
    Assert.strictEquals(success(IpInterface.ipv6FromInput(ipv6)), ipv6)

    failure(IpInterface.fromInput("192.0.2.1", { prefix: "required" }))
    failure(IpInterface.ipv4FromInput("2001:db8::1/64"))
    failure(IpInterface.ipv6FromInput("192.0.2.1/24"))
  })

  it("converts an address and prefix length", () => {
    const ipv4 = interfaceAddress("192.0.2.1/24")
    const ipv6 = interfaceAddress("2001:db8::1/64")

    Assert.isTrue(Equal.equals(success(IpInterface.fromInput({ address: [192, 0, 2, 1], prefixLength: 24 })), ipv4))
    Assert.isTrue(Equal.equals(success(IpInterface.ipv4FromInput({ address: "192.0.2.1", prefixLength: 24 })), ipv4))
    Assert.isTrue(
      Equal.equals(
        success(IpInterface.ipv6FromInput({ address: ip("2001:db8::1") as NetAddress.Ipv6Address, prefixLength: 64 })),
        ipv6
      )
    )

    failure(IpInterface.fromInput({ address: "192.0.2.1", prefixLength: 33 }))
    failure(IpInterface.ipv4FromInput({ address: "2001:db8::1", prefixLength: 64 }))
    failure(IpInterface.ipv6FromInput({ address: "192.0.2.1", prefixLength: 24 }))
  })

  it("has an unsafe variant that throws on failure", () => {
    const address = interfaceAddress("192.0.2.1/24")
    Assert.strictEquals(IpInterface.fromInputUnsafe(address), address)
    Assert.strictEquals(IpInterface.fromInputUnsafe("192.0.2.1").prefixLength, 32)
    Assert.throws(() => IpInterface.fromInputUnsafe("192.0.2.1", { prefix: "required" }))
  })
})
