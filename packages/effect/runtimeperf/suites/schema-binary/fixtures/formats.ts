import assert from "node:assert/strict"
import { blobCases, cases } from "./data.ts"
import { prepare } from "./prepare.ts"

const fixtures = [...cases, ...blobCases]
const textEncoder = new TextEncoder()
const formatCase = (index: number, formatName: string, operation: "encode" | "decode") => () => {
  const fixture = fixtures[index]
  const format = prepare(fixture.schema, fixture.value, fixture.protobuf).formats.find((f) => f.name === formatName)!
  return {
    run: format[operation],
    validate: (result: unknown) =>
      assert.deepStrictEqual(
        typeof result === "string" ? textEncoder.encode(result) : result,
        operation === "encode" ? format.encoded : fixture.value
      )
  }
}

export const smallRecordBinaryEncode = formatCase(0, "SchemaBinary", "encode")
export const smallRecordBinaryDecode = formatCase(0, "SchemaBinary", "decode")
export const smallRecordFingerprintEncode = formatCase(0, "SchemaBinary fingerprint", "encode")
export const smallRecordFingerprintDecode = formatCase(0, "SchemaBinary fingerprint", "decode")
export const smallRecordJsonEncode = formatCase(0, "JSON", "encode")
export const smallRecordJsonDecode = formatCase(0, "JSON", "decode")
export const smallRecordProtobufEncode = formatCase(0, "Protobuf", "encode")
export const smallRecordProtobufDecode = formatCase(0, "Protobuf", "decode")
export const nestedPayloadBinaryEncode = formatCase(1, "SchemaBinary", "encode")
export const nestedPayloadBinaryDecode = formatCase(1, "SchemaBinary", "decode")
export const nestedPayloadFingerprintEncode = formatCase(1, "SchemaBinary fingerprint", "encode")
export const nestedPayloadFingerprintDecode = formatCase(1, "SchemaBinary fingerprint", "decode")
export const nestedPayloadJsonEncode = formatCase(1, "JSON", "encode")
export const nestedPayloadJsonDecode = formatCase(1, "JSON", "decode")
export const nestedPayloadProtobufEncode = formatCase(1, "Protobuf", "encode")
export const nestedPayloadProtobufDecode = formatCase(1, "Protobuf", "decode")
export const collectionsBinaryEncode = formatCase(2, "SchemaBinary", "encode")
export const collectionsBinaryDecode = formatCase(2, "SchemaBinary", "decode")
export const collectionsFingerprintEncode = formatCase(2, "SchemaBinary fingerprint", "encode")
export const collectionsFingerprintDecode = formatCase(2, "SchemaBinary fingerprint", "decode")
export const collectionsJsonEncode = formatCase(2, "JSON", "encode")
export const collectionsJsonDecode = formatCase(2, "JSON", "decode")
export const collectionsProtobufEncode = formatCase(2, "Protobuf", "encode")
export const collectionsProtobufDecode = formatCase(2, "Protobuf", "decode")
export const record128BinaryEncode = formatCase(3, "SchemaBinary", "encode")
export const record128BinaryDecode = formatCase(3, "SchemaBinary", "decode")
export const record128FingerprintEncode = formatCase(3, "SchemaBinary fingerprint", "encode")
export const record128FingerprintDecode = formatCase(3, "SchemaBinary fingerprint", "decode")
export const record128JsonEncode = formatCase(3, "JSON", "encode")
export const record128JsonDecode = formatCase(3, "JSON", "decode")
export const record128ProtobufEncode = formatCase(3, "Protobuf", "encode")
export const record128ProtobufDecode = formatCase(3, "Protobuf", "decode")
export const record512BinaryEncode = formatCase(4, "SchemaBinary", "encode")
export const record512BinaryDecode = formatCase(4, "SchemaBinary", "decode")
export const record512FingerprintEncode = formatCase(4, "SchemaBinary fingerprint", "encode")
export const record512FingerprintDecode = formatCase(4, "SchemaBinary fingerprint", "decode")
export const record512JsonEncode = formatCase(4, "JSON", "encode")
export const record512JsonDecode = formatCase(4, "JSON", "decode")
export const record512ProtobufEncode = formatCase(4, "Protobuf", "encode")
export const record512ProtobufDecode = formatCase(4, "Protobuf", "decode")
export const rows200BinaryEncode = formatCase(5, "SchemaBinary", "encode")
export const rows200BinaryDecode = formatCase(5, "SchemaBinary", "decode")
export const rows200FingerprintEncode = formatCase(5, "SchemaBinary fingerprint", "encode")
export const rows200FingerprintDecode = formatCase(5, "SchemaBinary fingerprint", "decode")
export const rows200JsonEncode = formatCase(5, "JSON", "encode")
export const rows200JsonDecode = formatCase(5, "JSON", "decode")
export const rows200ProtobufEncode = formatCase(5, "Protobuf", "encode")
export const rows200ProtobufDecode = formatCase(5, "Protobuf", "decode")
export const blob256KBinaryEncode = formatCase(6, "SchemaBinary", "encode")
export const blob256KBinaryDecode = formatCase(6, "SchemaBinary", "decode")
export const blob256KFingerprintEncode = formatCase(6, "SchemaBinary fingerprint", "encode")
export const blob256KFingerprintDecode = formatCase(6, "SchemaBinary fingerprint", "decode")
export const blob256KJsonEncode = formatCase(6, "JSON", "encode")
export const blob256KJsonDecode = formatCase(6, "JSON", "decode")
export const blob256KProtobufEncode = formatCase(6, "Protobuf", "encode")
export const blob256KProtobufDecode = formatCase(6, "Protobuf", "decode")
